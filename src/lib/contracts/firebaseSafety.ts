import { deleteObject, ref } from "firebase/storage";
import { storage } from "../firebase";

export const CONTRACT_COLLECTIONS = {
  contracts: "contracts",
  history: "history",
  reports: "contractReports",
  notes: "notes",
  noteSummaries: "noteSummaries",
  tasks: "contractTasks",
  messages: "messages",
  taskAccess: "contractTaskAccess",
} as const;
export const CONTRACT_STORAGE_ROOTS = ["contracts/", "contractReports/"] as const;

export function assertContractStoragePath(path: string): void {
  const parts = path.split("/");
  if (!CONTRACT_STORAGE_ROOTS.some((root) => path.startsWith(root)) ||
      parts.length !== 3 || parts.some((part) => !part || part === "." || part === "..")) {
    throw new Error("Invalid contract or report storage path.");
  }
}

export async function deleteOwnObject(path: string): Promise<void> {
  assertContractStoragePath(path);
  if (!storage) throw new Error("Storage is unavailable.");
  try {
    await deleteObject(ref(storage, path));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "storage/object-not-found") return;
    throw error;
  }
}
