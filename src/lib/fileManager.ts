"use client";

import { useEffect, useState } from "react";
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type FirestoreError,
} from "firebase/firestore";
import {
  deleteObject,
  getBlob,
  getDownloadURL,
  ref,
  uploadBytesResumable,
  type FirebaseStorage,
  type UploadMetadata,
} from "firebase/storage";
import type { Persona } from "./auth";
import { authedFetch } from "./authedFetch";
import { db, storage } from "./firebase";
import { NEW_COLLECTIONS, STORAGE_ROOT, assertOwnStoragePath } from "./assistant/firebaseSafety";
import {
  CHAT_FILE_TYPES,
  chatKindOf,
  manualContentType,
  safeStorageName,
  validateChatFile,
  validateManualFile,
} from "./assistant/fileTypes";
import type { AttachmentRef } from "./assistant/types";

// File Manager data layer (T2.1 chat uploads, T2.2 generated files, T3 admin File Manager).
// Files live in Storage under fileManager/{folderId}/{fileId}/{safeName}; Firestore holds only a pointer
// doc in fileManagerFiles. Every write goes through NEW_COLLECTIONS.* and every Storage write/delete
// through assertOwnStoragePath() — nothing outside our own collections/prefix is ever touched.

export const ROOT_FOLDER = "root";
export const SYSTEM_FOLDERS = [
  { id: "chat-uploads", name: "Chat uploads", source: "chat_upload" },
  { id: "ai-generated", name: "AI generated", source: "ai_generated" },
] as const;
export type SystemFolderId = (typeof SYSTEM_FOLDERS)[number]["id"];

export function isSystemFolder(id: string): id is SystemFolderId {
  return SYSTEM_FOLDERS.some((f) => f.id === id);
}

export type FileSource = "manual" | "chat_upload" | "ai_generated";
export type ProcessingState = "pending" | "ready" | "failed";

export type ManagedFile = {
  id: string;
  name: string;
  folderId: string;
  source: FileSource;
  storagePath: string;
  contentType: string;
  sizeBytes: number;
  ownerUid: string;
  ownerName: string;
  chatId: string | null;
  anthropicFileId: string | null;
  processing: ProcessingState;
  processingError: string | null;
  createdAt: Date;
};

function toDate(ts: { toDate?: () => Date } | null | undefined): Date {
  return ts?.toDate?.() ?? new Date();
}

export function fileFromData(id: string, data: DocumentData): ManagedFile {
  return {
    id,
    name: data.name ?? "file",
    folderId: data.folderId ?? ROOT_FOLDER,
    source: data.source ?? "manual",
    storagePath: data.storagePath ?? "",
    contentType: data.contentType ?? "application/octet-stream",
    sizeBytes: data.sizeBytes ?? 0,
    ownerUid: data.ownerUid ?? "",
    ownerName: data.ownerName ?? "",
    chatId: data.chatId ?? null,
    anthropicFileId: data.anthropicFileId ?? null,
    processing: data.processing ?? "ready",
    processingError: data.processingError ?? null,
    createdAt: toDate(data.createdAt),
  };
}

export function toAttachmentRef(f: ManagedFile): AttachmentRef {
  return { fileId: f.id, name: f.name, contentType: f.contentType, sizeBytes: f.sizeBytes, storagePath: f.storagePath };
}

export function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

type MyFilesState = { uid: string; files: ManagedFile[] } | { uid: string; error: string };

/** The signed-in user's own files (any folder). `files === null` means STILL LOADING — never an empty list. */
export function useMyFiles(uid: string): { files: ManagedFile[] | null; error: string | null } {
  const [state, setState] = useState<MyFilesState | null>(null);

  useEffect(() => {
    if (!db || !uid) return;
    return onSnapshot(
      query(collection(db, NEW_COLLECTIONS.files), where("ownerUid", "==", uid)),
      (snap) => setState({ uid, files: snap.docs.map((d) => fileFromData(d.id, d.data({ serverTimestamps: "estimate" }))) }),
      (err: FirestoreError) => setState({ uid, error: err.code })
    );
  }, [uid]);

  const current = state?.uid === uid ? state : null;
  return {
    files: current && "files" in current ? current.files : null,
    error: current && "error" in current ? current.error : null,
  };
}

/** One-time read of the same query, for the run controller when useMyFiles hasn't loaded yet. */
export async function loadMyFiles(uid: string): Promise<ManagedFile[]> {
  if (!db) throw new Error("Firestore isn't configured.");
  const snap = await getDocs(query(collection(db, NEW_COLLECTIONS.files), where("ownerUid", "==", uid)));
  return snap.docs.map((d) => fileFromData(d.id, d.data({ serverTimestamps: "estimate" })));
}

/** Links freshly uploaded chat files to the chat they were sent in (the "Open chat" link in the File Manager). */
export async function setFilesChat(fileIds: string[], chatId: string): Promise<void> {
  if (!db) throw new Error("Firestore isn't configured.");
  if (!fileIds.length) return;
  const batch = writeBatch(db);
  for (const id of fileIds) batch.update(doc(db, NEW_COLLECTIONS.files, id), { chatId });
  await batch.commit();
}

// ── Storage + pointer-doc plumbing ─────────────────────────────────────────────────────────────────

function requireFirebase(): { fdb: NonNullable<typeof db>; fstorage: FirebaseStorage } {
  if (!db || !storage) throw new Error("Firebase isn't configured.");
  return { fdb: db, fstorage: storage };
}

/** fileId is created BEFORE the upload so the Storage path and the doc id match (the rules check this). */
function newFileId(): string {
  const { fdb } = requireFirebase();
  return doc(collection(fdb, NEW_COLLECTIONS.files)).id;
}

function storagePathFor(folderId: string, fileId: string, name: string): string {
  const path = `${STORAGE_ROOT}${folderId}/${fileId}/${safeStorageName(name)}`;
  assertOwnStoragePath(path);
  return path;
}

function uploadMetadata(contentType: string, name: string, uid: string): UploadMetadata {
  return {
    contentType,
    // inline: "Open" shows the file in the browser tab; the filename* keeps the real name for downloads.
    contentDisposition: `inline; filename*=UTF-8''${encodeURIComponent(name)}`,
    customMetadata: { ownerUid: uid },
  };
}

class UploadCancelled extends Error {
  constructor() {
    super("Upload cancelled.");
  }
}

function uploadResumable(
  path: string,
  data: Blob,
  metadata: UploadMetadata,
  onProgress?: (pct: number) => void,
  signal?: AbortSignal
): Promise<void> {
  const { fstorage } = requireFirebase();
  assertOwnStoragePath(path);
  if (signal?.aborted) return Promise.reject(new UploadCancelled());
  const task = uploadBytesResumable(ref(fstorage, path), data, metadata);
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => task.cancel();
    signal?.addEventListener("abort", onAbort, { once: true });
    task.on(
      "state_changed",
      (snap) => onProgress?.(snap.totalBytes ? Math.round((snap.bytesTransferred / snap.totalBytes) * 100) : 0),
      (err) => {
        signal?.removeEventListener("abort", onAbort);
        reject(signal?.aborted || err.code === "storage/canceled" ? new UploadCancelled() : err);
      },
      () => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }
    );
  });
}

/** Removes a Storage object of ours, ignoring "already gone". */
async function deleteOwnObject(path: string): Promise<void> {
  assertOwnStoragePath(path); // a tampered doc pointing at manuals/... must never delete a manual
  const { fstorage } = requireFirebase();
  try {
    await deleteObject(ref(fstorage, path));
  } catch (err) {
    if ((err as { code?: string }).code !== "storage/object-not-found") throw err;
  }
}

type NewFileFields = {
  name: string;
  folderId: string;
  source: FileSource;
  contentType: string;
  sizeBytes: number;
  chatId: string | null;
  processing: ProcessingState;
};

/** Upload first, then write the pointer doc. If the doc write fails, the object is removed again. */
async function storeFile(
  data: Blob,
  fields: NewFileFields,
  persona: Persona,
  onProgress?: (pct: number) => void,
  signal?: AbortSignal
): Promise<ManagedFile> {
  const { fdb } = requireFirebase();
  const id = newFileId();
  const storagePath = storagePathFor(fields.folderId, id, fields.name);
  await uploadResumable(storagePath, data, uploadMetadata(fields.contentType, fields.name, persona.id), onProgress, signal);
  if (signal?.aborted) {
    await deleteOwnObject(storagePath).catch(() => {});
    throw new UploadCancelled();
  }
  const docData = {
    ...fields,
    storagePath,
    ownerUid: persona.id,
    ownerName: persona.name,
    anthropicFileId: null,
    processingError: null,
    createdAt: serverTimestamp(),
  };
  try {
    await setDoc(doc(fdb, NEW_COLLECTIONS.files, id), docData);
  } catch (err) {
    await deleteOwnObject(storagePath).catch(() => {});
    throw err;
  }
  return { ...docData, id, createdAt: new Date() };
}

// ── Chat uploads (any role) ────────────────────────────────────────────────────────────────────────

/** Uploads into the "Chat uploads" system folder. Returns the new ManagedFile (anthropicFileId still null). */
export async function uploadChatFile(
  file: File,
  persona: Persona,
  onProgress: (pct: number) => void,
  signal: AbortSignal
): Promise<ManagedFile> {
  const problem = validateChatFile(file);
  if (problem) throw new Error(problem);
  const kind = chatKindOf(file.name)!;
  return storeFile(
    file,
    {
      name: file.name,
      folderId: "chat-uploads",
      source: "chat_upload",
      contentType: CHAT_FILE_TYPES[kind].contentType, // always the canonical type, whatever the browser said
      sizeBytes: file.size,
      chatId: null,
      processing: "pending",
    },
    persona,
    onProgress,
    signal
  );
}

/** Has the server hand the file to Claude (Files API). Returns the UPDATED file — the one with anthropicFileId. */
export async function processUpload(f: ManagedFile, signal: AbortSignal): Promise<ManagedFile> {
  const { fdb, fstorage } = requireFirebase();
  const fileRef = doc(fdb, NEW_COLLECTIONS.files, f.id);
  try {
    const downloadUrl = await getDownloadURL(ref(fstorage, f.storagePath));
    const res = await authedFetch("/api/assistant/attachments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ downloadUrl, name: f.name }),
      signal,
    });
    const json = (await res.json().catch(() => ({}))) as { anthropicFileId?: string; error?: string };
    if (!res.ok) throw new Error(json.error ?? "Couldn't read this file.");
    const anthropicFileId = json.anthropicFileId ?? "";
    if (!anthropicFileId) throw new Error("Couldn't read this file.");
    await updateDoc(fileRef, { anthropicFileId, processing: "ready", processingError: null });
    return { ...f, anthropicFileId, processing: "ready", processingError: null };
  } catch (err) {
    // A removed chip deletes the doc right after; don't race it with a "failed" update.
    if (signal.aborted) throw new UploadCancelled();
    const message = err instanceof Error && err.message ? err.message : "Couldn't read this file.";
    await updateDoc(fileRef, { processing: "failed", processingError: message.slice(0, 300) }).catch(() => {});
    throw new Error(message);
  }
}

// ── Any file ───────────────────────────────────────────────────────────────────────────────────────

/** Storage object → Anthropic copy → pointer doc, in that order (the server reads the doc to check ownership). */
export async function deleteManagedFile(f: ManagedFile): Promise<void> {
  // 0. Throws — deleting NOTHING — if the doc points outside fileManager/.
  assertOwnStoragePath(f.storagePath);
  const { fdb } = requireFirebase();
  // 1.
  await deleteOwnObject(f.storagePath);
  // 2. The local copy can be stale (processed after it was read), so ask the server for every chat upload;
  //    it reads the id from the doc itself and answers ok when there is none.
  if (f.anthropicFileId || f.source === "chat_upload") {
    await authedFetch(`/api/assistant/attachments?fileId=${encodeURIComponent(f.id)}`, { method: "DELETE" }).catch(() => {});
  }
  // 3.
  await deleteDoc(doc(fdb, NEW_COLLECTIONS.files, f.id));
}

/** Call directly from the click handler: browsers block window.open after an await, so open the tab first. */
export async function openFile(f: Pick<ManagedFile, "storagePath">): Promise<void> {
  const { fstorage } = requireFirebase();
  const w = window.open("about:blank", "_blank");
  try {
    const url = await getDownloadURL(ref(fstorage, f.storagePath));
    if (w) {
      w.opener = null;
      w.location.href = url;
    } else {
      window.location.assign(url);
    }
  } catch (err) {
    w?.close();
    throw err;
  }
}

/** Saves under the real name. Needs bucket CORS for getBlob; without it the UI tells the user to use Open. */
export async function downloadFile(f: Pick<ManagedFile, "storagePath" | "name">): Promise<void> {
  const { fstorage } = requireFirebase();
  let blob: Blob;
  try {
    blob = await getBlob(ref(fstorage, f.storagePath));
  } catch {
    throw new Error("Download isn't set up yet (bucket CORS). Use Open instead.");
  }
  const u = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = u;
  a.download = f.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoking immediately can cancel the download.
  setTimeout(() => URL.revokeObjectURL(u), 10_000);
}

// ── Generated files (any role) ─────────────────────────────────────────────────────────────────────

/** Saves a generate_file result into the "AI generated" system folder. The browser uploads it (not the
 * server), so the Storage/Firestore rules apply as the signed-in user. */
export async function saveGeneratedFile(
  blob: Blob,
  meta: { name: string; contentType: string; chatId: string | null },
  persona: Persona
): Promise<ManagedFile> {
  return storeFile(
    blob,
    {
      name: meta.name,
      folderId: "ai-generated",
      source: "ai_generated",
      contentType: meta.contentType,
      sizeBytes: blob.size,
      chatId: meta.chatId,
      processing: "ready",
    },
    persona
  );
}

// ── Folders + manual uploads (admin only; the rules enforce it) ────────────────────────────────────

export type ManagedFolder = {
  id: string;
  name: string;
  parentId: string;
  createdByUid: string;
  createdByName: string;
  createdAt: Date;
  updatedAt: Date;
};

function folderFromData(id: string, data: DocumentData): ManagedFolder {
  return {
    id,
    name: data.name ?? "Untitled",
    parentId: data.parentId ?? ROOT_FOLDER,
    createdByUid: data.createdByUid ?? "",
    createdByName: data.createdByName ?? "",
    createdAt: toDate(data.createdAt),
    updatedAt: toDate(data.updatedAt),
  };
}

/** The whole (small) folder collection; the tree is built in the client — no index needed. */
export function useFolders(): { folders: ManagedFolder[] | null; error: string | null } {
  const [state, setState] = useState<{ folders: ManagedFolder[] } | { error: string } | null>(null);

  useEffect(() => {
    if (!db) return;
    return onSnapshot(
      collection(db, NEW_COLLECTIONS.folders),
      (snap) =>
        setState({
          folders: snap.docs
            .map((d) => folderFromData(d.id, d.data({ serverTimestamps: "estimate" })))
            .sort((a, b) => a.name.localeCompare(b.name)),
        }),
      (err: FirestoreError) => setState({ error: err.code })
    );
  }, []);

  return {
    folders: state && "folders" in state ? state.folders : null,
    error: state && "error" in state ? state.error : null,
  };
}

type FolderFilesState = { folderId: string; files: ManagedFile[] } | { folderId: string; error: string };

export function useFolderFiles(folderId: string): { files: ManagedFile[] | null; error: string | null } {
  const [state, setState] = useState<FolderFilesState | null>(null);

  useEffect(() => {
    if (!db) return;
    return onSnapshot(
      query(collection(db, NEW_COLLECTIONS.files), where("folderId", "==", folderId)),
      (snap) =>
        setState({
          folderId,
          files: snap.docs
            .map((d) => fileFromData(d.id, d.data({ serverTimestamps: "estimate" })))
            .sort((a, b) => a.name.localeCompare(b.name)),
        }),
      (err: FirestoreError) => setState({ folderId, error: err.code })
    );
  }, [folderId]);

  const current = state?.folderId === folderId ? state : null;
  return {
    files: current && "files" in current ? current.files : null,
    error: current && "error" in current ? current.error : null,
  };
}

/** A fresh read (not the subscription), so decisions are made on the latest tree. */
async function readAllFolders(): Promise<ManagedFolder[]> {
  const { fdb } = requireFirebase();
  const snap = await getDocs(collection(fdb, NEW_COLLECTIONS.folders));
  return snap.docs.map((d) => folderFromData(d.id, d.data({ serverTimestamps: "estimate" })));
}

function validateFolderName(name: string, parentId: string, all: ManagedFolder[], selfId?: string): string {
  const clean = name.trim();
  if (clean.length < 1 || clean.length > 80) throw new Error("Folder names must be 1–80 characters.");
  if (isSystemFolder(parentId)) throw new Error("Folders can't be created inside a system folder.");
  if (parentId !== ROOT_FOLDER && !all.some((f) => f.id === parentId)) throw new Error("The parent folder no longer exists.");
  const lower = clean.toLowerCase();
  if (all.some((f) => f.parentId === parentId && f.id !== selfId && f.name.trim().toLowerCase() === lower)) {
    throw new Error(`A folder named "${clean}" already exists here.`);
  }
  return clean;
}

export async function createFolder(name: string, parentId: string, persona: Persona): Promise<string> {
  const { fdb } = requireFirebase();
  const clean = validateFolderName(name, parentId, await readAllFolders());
  const ref = await addDoc(collection(fdb, NEW_COLLECTIONS.folders), {
    name: clean,
    parentId,
    createdByUid: persona.id,
    createdByName: persona.name,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  return ref.id;
}

export async function renameFolder(folderId: string, name: string): Promise<void> {
  const { fdb } = requireFirebase();
  if (folderId === ROOT_FOLDER || isSystemFolder(folderId)) throw new Error("This folder can't be renamed.");
  const all = await readAllFolders();
  const self = all.find((f) => f.id === folderId);
  if (!self) throw new Error("This folder no longer exists.");
  const clean = validateFolderName(name, self.parentId, all, folderId);
  await updateDoc(doc(fdb, NEW_COLLECTIONS.folders, folderId), { name: clean, updatedAt: serverTimestamp() });
}

/** The folder and every descendant, ordered deepest first (safe deletion order). */
function collectSubtree(folderId: string, all: ManagedFolder[]): string[] {
  const byParent = new Map<string, string[]>();
  for (const f of all) byParent.set(f.parentId, [...(byParent.get(f.parentId) ?? []), f.id]);
  const ordered: { id: string; depth: number }[] = [];
  const seen = new Set<string>();
  const walk = (id: string, depth: number) => {
    if (seen.has(id)) return; // defends against a cyclic parentId
    seen.add(id);
    ordered.push({ id, depth });
    for (const child of byParent.get(id) ?? []) walk(child, depth + 1);
  };
  walk(folderId, 0);
  return ordered.sort((a, b) => b.depth - a.depth).map((o) => o.id);
}

export async function countFolderContents(folderId: string): Promise<{ files: number; subfolders: number }> {
  const { fdb } = requireFirebase();
  const ids = collectSubtree(folderId, await readAllFolders());
  let files = 0;
  for (let i = 0; i < ids.length; i += 30) {
    const snap = await getDocs(query(collection(fdb, NEW_COLLECTIONS.files), where("folderId", "in", ids.slice(i, i + 30))));
    files += snap.size;
  }
  return { files, subfolders: ids.length - 1 };
}

/** Deletes every file (Storage + doc, via deleteManagedFile and its path check), then the folder docs, deepest first. */
export async function deleteFolderRecursive(folderId: string): Promise<void> {
  const { fdb } = requireFirebase();
  if (folderId === ROOT_FOLDER || isSystemFolder(folderId)) throw new Error("This folder can't be deleted.");
  // Re-read so subfolders created meanwhile aren't orphaned.
  const ids = collectSubtree(folderId, await readAllFolders());
  for (const id of ids) {
    const snap = await getDocs(query(collection(fdb, NEW_COLLECTIONS.files), where("folderId", "==", id)));
    for (const d of snap.docs) await deleteManagedFile(fileFromData(d.id, d.data()));
  }
  for (const id of ids) await deleteDoc(doc(fdb, NEW_COLLECTIONS.folders, id));
}

/** Manual upload by an admin: any type, max 50 MB. If the upload fails, nothing is written. */
export async function uploadToFolder(
  folderId: string,
  file: File,
  persona: Persona,
  onProgress: (pct: number) => void
): Promise<ManagedFile> {
  if (isSystemFolder(folderId)) throw new Error("System folders are filled automatically by the Assistant.");
  const problem = validateManualFile(file);
  if (problem) throw new Error(problem);
  return storeFile(
    file,
    {
      name: file.name,
      folderId,
      source: "manual",
      contentType: manualContentType(file),
      sizeBytes: file.size,
      chatId: null,
      processing: "ready",
    },
    persona,
    onProgress
  );
}

/** Breadcrumb trail from the top (root excluded) down to folderId. */
export function folderPath(folderId: string, folders: ManagedFolder[]): { id: string; name: string }[] {
  const sys = SYSTEM_FOLDERS.find((f) => f.id === folderId);
  if (sys) return [{ id: sys.id, name: sys.name }];
  const byId = new Map(folders.map((f) => [f.id, f]));
  const trail: { id: string; name: string }[] = [];
  const seen = new Set<string>();
  let cur = byId.get(folderId);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    trail.unshift({ id: cur.id, name: cur.name });
    cur = cur.parentId === ROOT_FOLDER ? undefined : byId.get(cur.parentId);
  }
  return trail;
}
