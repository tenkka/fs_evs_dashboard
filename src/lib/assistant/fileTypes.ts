// File-type and size rules for chat uploads (T2.1) and File Manager manual uploads (T3).
// The same numbers are enforced in the browser, the server routes and the Storage rules snippet
// (docs/firebase-rules/storage.rules.snippet) — change them in all three places together.

export type ChatFileKind = "pdf" | "docx" | "xlsx" | "csv" | "txt";

export const MB = 1024 * 1024;
export const CHAT_MAX_BYTES = 20 * MB;
export const CHAT_MAX_FILES = 5;
export const MANUAL_MAX_BYTES = 50 * MB;

export const CHAT_FILE_TYPES: Record<ChatFileKind, { ext: string; contentType: string; label: string }> = {
  pdf: { ext: ".pdf", contentType: "application/pdf", label: "PDF" },
  docx: {
    ext: ".docx",
    contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    label: "Word",
  },
  xlsx: {
    ext: ".xlsx",
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    label: "Excel",
  },
  csv: { ext: ".csv", contentType: "text/csv", label: "CSV" },
  txt: { ext: ".txt", contentType: "text/plain", label: "Text" },
};

export const CHAT_ACCEPT = ".pdf,.docx,.xlsx,.csv,.txt";

export function extensionOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i).toLowerCase() : "";
}

/** Detects the chat kind by extension only — browsers report inconsistent MIME types for Office files. */
export function chatKindOf(name: string): ChatFileKind | null {
  const ext = extensionOf(name);
  for (const [kind, t] of Object.entries(CHAT_FILE_TYPES) as [ChatFileKind, (typeof CHAT_FILE_TYPES)[ChatFileKind]][]) {
    if (t.ext === ext) return kind;
  }
  return null;
}

/** Returns an error message, or null when the file may be uploaded in chat. */
export function validateChatFile(file: { name: string; size: number }): string | null {
  const ext = extensionOf(file.name);
  if (ext === ".doc") return "Legacy .doc isn't supported — open it in Word and Save As .docx";
  if (ext === ".xls") return "Legacy .xls isn't supported — Save As .xlsx";
  if (!chatKindOf(file.name)) return "Only PDF, Word (.docx), Excel (.xlsx), CSV and TXT files can be attached.";
  if (file.size <= 0) return "This file is empty.";
  if (file.size > CHAT_MAX_BYTES) return "This file is larger than 20 MB.";
  return null;
}

/** Returns an error message, or null when the file may be uploaded to the File Manager. */
export function validateManualFile(file: { size: number }): string | null {
  if (file.size <= 0) return "This file is empty.";
  if (file.size > MANUAL_MAX_BYTES) return "This file is larger than 50 MB.";
  return null;
}

export function manualContentType(file: { type: string }): string {
  return file.type || "application/octet-stream";
}

/** Storage-safe object name: [A-Za-z0-9._ -] only, ≤ 120 chars, extension kept, never a dot segment. */
export function safeStorageName(name: string): string {
  const ext = extensionOf(name).replace(/[^A-Za-z0-9.]/g, "_").slice(0, 20);
  const base = (ext ? name.slice(0, name.length - ext.length) : name).replace(/[^A-Za-z0-9._ -]/g, "_");
  let trimmedBase = base.slice(0, Math.max(1, 120 - ext.length));
  if (trimmedBase === "" || trimmedBase === "." || trimmedBase === ".." || /^\.+$/.test(trimmedBase)) trimmedBase = "file";
  return `${trimmedBase}${ext}`;
}

/** "PDF", "Word", "Excel", … for any content type / name. */
export function kindLabelFor(name: string, contentType: string): string {
  const kind = chatKindOf(name);
  if (kind) return CHAT_FILE_TYPES[kind].label;
  if (contentType.startsWith("image/")) return "Image";
  const ext = extensionOf(name).replace(".", "").toUpperCase();
  return ext || "File";
}
