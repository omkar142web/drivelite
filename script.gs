const CONFIG = {
  ROOT_FOLDER_ID: "PASTE_YOUR_DRIVE_FOLDER_ID",
  SECRET: "PASTE_A_LONG_SECRET_CODE",
  PAGE_SIZE: 30,
  MAX_UPLOAD_BYTES: 10 * 1024 * 1024,
  MAX_EDIT_BYTES: 2 * 1024 * 1024
};

function test() {
  const folder = DriveApp.getFolderById(CONFIG.ROOT_FOLDER_ID);
  Logger.log("Connected to: " + folder.getName());
}

function doGet() {
  return json({ ok: true, message: "Drive Manager API is running" });
}

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents || "{}");

    if (body.key !== CONFIG.SECRET) {
      throw new Error("Invalid secret code");
    }

    const root = DriveApp.getFolderById(CONFIG.ROOT_FOLDER_ID);

    switch (body.action) {
      case "list":
        return listItems(root, body.folderId, body.offset, body.sort);
      case "mkdir":
        return createFolder(root, body.folderId, body.name);
      case "upload":
        return uploadFile(root, body);
      case "rename":
        return renameItem(root, body.id, body.name);
      case "delete":
        return deleteItem(root, body.id);
      case "read":
        return readFile(root, body.id);
      case "save":
        return saveFile(root, body.id, body.content);
      case "thumb":
        return getThumbnail(root, body.id);
      default:
        throw new Error("Unknown action");
    }
  } catch (err) {
    return json({ ok: false, error: String(err.message || err) });
  }
}

// ---------- FOLDER LISTING ----------

function listItems(root, folderId, offset, sort) {
  const folder = folderId ? getAuthorizedFolder(root, folderId) : root;

  const items = [];
  const folders = folder.getFolders();

  while (folders.hasNext()) {
    const f = folders.next();

    items.push({
      id: f.getId(),
      name: f.getName(),
      type: "folder",
      size: 0,
      date: f.getLastUpdated().getTime()
    });
  }

  const files = folder.getFiles();

  while (files.hasNext()) {
    const f = files.next();

    items.push({
      id: f.getId(),
      name: f.getName(),
      type: f.getMimeType(),
      size: f.getSize(),
      date: f.getLastUpdated().getTime(),
      url: f.getUrl()
    });
  }

  sortItems(items, sort || "date-desc");

  const start = Math.max(0, Number(offset) || 0);
  const page = items.slice(start, start + CONFIG.PAGE_SIZE);

  return json({
    ok: true,
    folder: { id: folder.getId(), name: folder.getName() },
    parentId: getParentId(root, folder),
    breadcrumbs: getBreadcrumbs(root, folder),
    items: page,
    total: items.length,
    offset: start,
    hasMore: start + CONFIG.PAGE_SIZE < items.length
  });
}

function sortItems(items, mode) {
  items.sort((a, b) => {
    const aFolder = a.type === "folder";
    const bFolder = b.type === "folder";

    if (aFolder !== bFolder) {
      return aFolder ? -1 : 1;
    }

    let result = 0;

    if (mode.startsWith("name")) {
      result = a.name.localeCompare(b.name);
    } else if (mode.startsWith("date")) {
      result = a.date - b.date;
    } else if (mode.startsWith("size")) {
      result = a.size - b.size;
    } else if (mode.startsWith("type")) {
      result = String(a.type).localeCompare(String(b.type));
    }

    return mode.endsWith("desc") ? -result : result;
  });
}

function getAuthorizedFolder(root, id) {
  const folder = DriveApp.getFolderById(id);

  if (!isInsideRoot(root, folder)) {
    throw new Error("Folder is outside the authorized root");
  }

  return folder;
}

function isInsideRoot(root, folder) {
  let current = folder;

  while (current) {
    if (current.getId() === root.getId()) {
      return true;
    }

    const parents = current.getParents();

    if (!parents.hasNext()) {
      return false;
    }

    current = parents.next();
  }

  return false;
}

function getParentId(root, folder) {
  if (folder.getId() === root.getId()) {
    return null;
  }

  const parents = folder.getParents();

  if (parents.hasNext()) {
    const parent = parents.next();

    if (isInsideRoot(root, parent)) {
      return parent.getId();
    }
  }

  return null;
}

function getBreadcrumbs(root, folder) {
  const path = [];
  let current = folder;

  while (current) {
    path.unshift({ id: current.getId(), name: current.getName() });

    if (current.getId() === root.getId()) {
      break;
    }

    const parents = current.getParents();

    if (!parents.hasNext()) {
      break;
    }

    current = parents.next();
  }

  return path;
}

// ---------- ITEM SECURITY ----------

function getAuthorizedItem(root, id) {
  try {
    const file = DriveApp.getFileById(id);
    const parents = file.getParents();

    while (parents.hasNext()) {
      if (isInsideRoot(root, parents.next())) {
        return { kind: "file", object: file };
      }
    }
  } catch (e) {
    // Continue and try folder lookup
  }

  const folder = DriveApp.getFolderById(id);

  if (folder.getId() === root.getId()) {
    throw new Error("Root folder cannot be renamed or deleted");
  }

  if (!isInsideRoot(root, folder)) {
    throw new Error("Folder is outside the authorized root");
  }

  return { kind: "folder", object: folder };
}

// ---------- UPLOAD ----------

function uploadFile(root, body) {
  const folder = getAuthorizedFolder(root, body.folderId);

  if (!body.name || typeof body.content !== "string") {
    throw new Error("Missing file data");
  }

  const decoded = Utilities.base64Decode(body.content);

  if (decoded.length > CONFIG.MAX_UPLOAD_BYTES) {
    throw new Error("Maximum upload size is 10 MB");
  }

  const blob = Utilities.newBlob(
    decoded,
    body.type || "application/octet-stream",
    body.name
  );

  const file = folder.createFile(blob);

  return json({
    ok: true,
    item: {
      id: file.getId(),
      name: file.getName(),
      type: file.getMimeType(),
      size: file.getSize(),
      date: file.getLastUpdated().getTime(),
      url: file.getUrl()
    }
  });
}

// ---------- NEW FOLDER ----------

function createFolder(root, parentId, folderName) {
  const name = String(folderName || "").trim();

  if (!name) {
    throw new Error("Name cannot be empty");
  }

  if (name.length > 200) {
    throw new Error("Name is too long");
  }

  const parent = parentId ? getAuthorizedFolder(root, parentId) : root;
  const folder = parent.createFolder(name);

  return json({
    ok: true,
    item: {
      id: folder.getId(),
      name: folder.getName(),
      type: "folder",
      size: 0,
      date: folder.getLastUpdated().getTime()
    }
  });
}

// ---------- RENAME ----------

function renameItem(root, id, newName) {
  const name = String(newName || "").trim();

  if (!name) {
    throw new Error("Name cannot be empty");
  }

  if (name.length > 200) {
    throw new Error("Name is too long");
  }

  const item = getAuthorizedItem(root, id);
  item.object.setName(name);

  return json({ ok: true, message: "Renamed successfully" });
}

// ---------- DELETE ----------

function deleteItem(root, id) {
  const item = getAuthorizedItem(root, id);
  item.object.setTrashed(true);

  return json({ ok: true, message: "Moved to Google Drive trash" });
}

// ---------- TEXT FILE EDITING ----------

function isEditable(file) {
  const mime = file.getMimeType();

  // Google Docs, Sheets, etc. cannot be edited as plain text.
  if (mime.startsWith("application/vnd.google-apps")) {
    return false;
  }

  return mime.startsWith("text/") ||
    ["application/json", "application/javascript",
      "application/x-javascript", "application/xml"].includes(mime) ||
    /\.(txt|html|css|js|json|csv|md|xml)$/i.test(file.getName());
}

function readFile(root, id) {
  const item = getAuthorizedItem(root, id);

  if (item.kind !== "file") {
    throw new Error("Cannot edit a folder");
  }

  const file = item.object;

  if (!isEditable(file)) {
    throw new Error("This file type cannot be edited as text");
  }

  if (file.getSize() > CONFIG.MAX_EDIT_BYTES) {
    throw new Error("File exceeds 2 MB edit limit");
  }

  return json({
    ok: true,
    id: file.getId(),
    name: file.getName(),
    content: file.getBlob().getDataAsString("UTF-8")
  });
}

function saveFile(root, id, content) {
  const item = getAuthorizedItem(root, id);

  if (item.kind !== "file") {
    throw new Error("Cannot edit a folder");
  }

  const file = item.object;

  if (!isEditable(file)) {
    throw new Error("This file type cannot be edited");
  }

  if (typeof content !== "string") {
    throw new Error("Missing content");
  }

  if (Utilities.newBlob(content).getBytes().length > CONFIG.MAX_EDIT_BYTES) {
    throw new Error("Content exceeds 2 MB");
  }

  file.setContent(content);

  return json({ ok: true, message: "File saved successfully" });
}

// ---------- THUMBNAIL ----------

function getThumbnail(root, id) {
  const item = getAuthorizedItem(root, id);

  if (item.kind !== "file") {
    throw new Error("Folder has no thumbnail");
  }

  const file = item.object;
  let blob = file.getThumbnail();

  if (!blob && file.getSize() <= 2 * 1024 * 1024) {
    blob = file.getBlob();
  }

  if (!blob) {
    throw new Error("Preview unavailable");
  }

  return json({
    ok: true,
    type: blob.getContentType(),
    content: Utilities.base64Encode(blob.getBytes())
  });
}

// ---------- JSON RESPONSE ----------

function json(data) {
  return ContentService
    .createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}