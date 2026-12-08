// The ONLY Firestore collections and Storage prefix this feature may write to. This work runs
// against the client's live Firebase project, so every write in the assistant / File Manager code
// must go through these constants — everything else in the project is read-only for us.
export const NEW_COLLECTIONS = { chats: "assistantChats", folders: "fileManagerFolders", files: "fileManagerFiles" } as const;
export const STORAGE_ROOT = "fileManager/";

/** Throws unless the Storage path is inside our own prefix. Call before EVERY uploadBytes/uploadBytesResumable/deleteObject. */
export function assertOwnStoragePath(path: string): void {
  if (!path.startsWith(STORAGE_ROOT) || path.split("/").some((s) => s === "" || s === "." || s === "..")) {
    throw new Error(`Refusing to touch Storage path outside ${STORAGE_ROOT}: ${path}`);
  }
}
