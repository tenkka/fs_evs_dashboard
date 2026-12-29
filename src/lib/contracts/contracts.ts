"use client";

import { collection, doc, getDoc, getDocs, query, runTransaction, serverTimestamp, where, type WithFieldValue } from "firebase/firestore";
import { getBlob, getDownloadURL, ref, uploadBytesResumable } from "firebase/storage";
import { extensionOf, safeStorageName } from "../assistant/fileTypes";
import type { Persona } from "../auth";
import { auth, db, storage } from "../firebase";
import { CONTENT_TYPES, CONTRACT_MAX_BYTES } from "./constants";
import { assertContractStoragePath, CONTRACT_COLLECTIONS, deleteOwnObject } from "./firebaseSafety";
import type { ContractDoc, ContractHistoryEvent, ContractTerms, RevenueEstimate, VersionDraft } from "./types";
import { revenueFromTerms } from "./compute";
import { historyDiff, termsDraftZod } from "./terms";
import { contractDocument, versionDraftSchema } from "./documents";
import { isTracked } from "./status";
import { userChange, type ContractRecord } from "./transactions";
import { agreementChain } from "./versions";

export function archiveContract(c: ContractRecord, reason: NonNullable<ContractDoc["archivedReason"]>, actor: Persona) {
  return userChange(c, actor, (current) => current.status === "active" && !current.supersededById ? {
    data: { status: "archived", archivedReason: reason }, event: { type: "archived", note: reason },
  } : null);
}

export function unarchiveContract(c: ContractRecord, actor: Persona) {
  return userChange(c, actor, (current) => current.status === "archived" && !current.supersededById ? {
    data: { status: current.confirmedTerms ? "active" : "needs_review", archivedReason: null },
    event: { type: "unarchived" },
  } : null);
}

export function saveRevenueEstimate(c: ContractRecord, estimate: RevenueEstimate, actor: Persona) {
  return userChange(c, actor, (current) => {
    if (!isTracked(current)) return null;
    const live = revenueFromTerms(current.confirmedTerms);
    if (!live.applicable || !live.needsWages || live.inputsKey !== estimate.inputsKey) return null;
    return { data: { revenueEstimate: estimate }, event: { type: "revenue_calculated" } };
  });
}

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export async function downloadObject(path: string, name: string) {
  if (!storage) throw new Error("Storage is unavailable.");
  assertContractStoragePath(path);
  const target = ref(storage, path);
  try {
    downloadBlob(await getBlob(target), name);
  } catch {
    const link = document.createElement("a");
    link.href = await getDownloadURL(target);
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.click();
  }
}

export function syncTitle(c: Pick<ContractDoc, "title" | "titleEdited" | "fileName">, terms: ContractTerms, title: string) {
  const typed = title.trim();
  const titleEdited = !!typed && (typed !== c.title || c.titleEdited);
  return { titleEdited, title: titleEdited ? typed : terms.clientName?.trim() || c.fileName };
}

export function saveDraft(c: ContractRecord, draft: ContractTerms, title: string, actor: Persona, choice: VersionDraft) {
  const terms = termsDraftZod.parse(draft);
  const versionDraft = versionDraftSchema.parse(choice);
  return userChange(c, actor, (current) => current.status === "needs_review" ? {
    data: { terms, versionDraft, ...syncTitle(current, terms, title) },
    event: { type: "draft_saved", changes: historyDiff(current.terms, terms) },
  } : null);
}

export function requestRerun(c: ContractRecord, actor: Persona) {
  return userChange(c, actor, (current) => {
    const currentVersion = !current.supersededById && ["active", "needs_review"].includes(current.status);
    const supersededRerun = current.status === "archived" && !!current.supersededById && !!current.confirmedTerms;
    return currentVersion || supersededRerun ? {
      data: { status: "queued", processingError: null, errorRetryable: true }, event: { type: "rerun_ai" },
    } : null;
  });
}

export function discardRerun(c: ContractRecord, actor: Persona) {
  return userChange(c, actor, (current) => {
    if (!current.confirmedTerms || !["needs_review", "failed"].includes(current.status)) return null;
    return {
      data: {
        terms: current.confirmedTerms, versionDraft: null, ...syncTitle(current, current.confirmedTerms, current.title),
        status: current.supersededById ? "archived" : "active",
        archivedReason: current.supersededById ? "superseded" : null,
        processingError: null, errorRetryable: true,
      }, event: { type: "rerun_discarded" },
    };
  });
}

function ownedPath(c: { id: string }, path: string) {
  assertContractStoragePath(path);
  if (!path.startsWith(`${CONTRACT_COLLECTIONS.contracts}/${c.id}/`)) throw new Error("Invalid file location.");
  return path;
}

export async function getViewerSource(c: Pick<ContractRecord, "id" | "viewerPath">, blobOnly = false) {
  if (!storage || !c.viewerPath) throw new Error("No preview available.");
  const target = ref(storage, ownedPath(c, c.viewerPath));
  try {
    return { mode: "blob" as const, url: URL.createObjectURL(await getBlob(target)) };
  } catch (error) {
    // Download links outlive task access, so task viewers never fall back to them.
    if (blobOnly) throw error;
    return { mode: "url" as const, url: await getDownloadURL(target) };
  }
}

/** Notes, summaries, tasks and PDF grants that belong to a contract being deleted. */
async function purgeNotes(c: ContractRecord) {
  if (!db) throw new Error("Database unavailable.");
  const firestore = db;
  const parent = doc(firestore, CONTRACT_COLLECTIONS.contracts, c.id);
  const read = async <T,>(pending: Promise<T>) => {
    try { return await pending; } catch (error) {
      // Before the notes rules are published these collections cannot hold anything.
      if (error instanceof Error && "code" in error && error.code === "permission-denied") return null;
      throw error;
    }
  };
  const [notes, summaries, tasks] = await Promise.all([
    read(getDocs(collection(parent, CONTRACT_COLLECTIONS.notes))),
    read(getDocs(collection(parent, CONTRACT_COLLECTIONS.noteSummaries))),
    read(getDocs(query(collection(firestore, CONTRACT_COLLECTIONS.tasks), where("contractId", "==", c.id)))),
  ]);
  if (tasks?.docs.length) {
    const live = (await getDoc(parent)).data();
    if (!live?.deleting || live.storagePath !== c.storagePath) throw new Error("Contract changed.");
    const { purgeTask } = await import("./tasks");
    for (const task of tasks.docs) await purgeTask(firestore, task.id);
  }
  const grants = await read(getDocs(query(collection(firestore, CONTRACT_COLLECTIONS.taskAccess), where("contractId", "==", c.id))));
  return [...(notes?.docs ?? []), ...(summaries?.docs ?? []), ...(grants?.docs ?? [])];
}

async function purgeContract(c: ContractRecord) {
  if (!db) throw new Error("Database unavailable.");
  const parent = doc(db, CONTRACT_COLLECTIONS.contracts, c.id);
  const history = collection(parent, CONTRACT_COLLECTIONS.history);
  const original = ownedPath(c, c.storagePath);
  const related = await purgeNotes(c);
  await deleteOwnObject(original);
  if (c.kind === "docx") await deleteOwnObject(`${CONTRACT_COLLECTIONS.contracts}/${c.id}/converted.pdf`);
  const events = [...(await getDocs(history)).docs, ...related];
  // The same hash can be uploaded again after deletion. Never let an old
  // cleanup retry delete the new record or its history.
  do {
    const chunk = events.splice(0, 450);
    await runTransaction(db, async (tx) => {
      const live = (await tx.get(parent)).data();
      if (!live) return;
      if (!live.deleting || live.storagePath !== original) throw new Error("Contract changed.");
      for (const event of chunk) tx.delete(event.ref);
      if (!events.length) tx.delete(parent);
    });
  } while (events.length);
}

export async function deleteContract(c: ContractRecord, duplicateOf?: ContractRecord) {
  if (!db) throw new Error("Database unavailable.");
  const firestore = db;
  const parent = doc(firestore, CONTRACT_COLLECTIONS.contracts, c.id);
  const original = ownedPath(c, c.storagePath);
  if (duplicateOf) {
    // Lock before touching Storage. A concurrent review must not link a record
    // between the deletion check and removal of its files.
    await runTransaction(firestore, async (tx) => {
      const current = contractDocument.parse((await tx.get(parent)).data());
      if (current.previousVersionId || current.supersededById || current.uploadPending || current.storagePath !== original ||
          current.updatedAt.getTime() !== c.updatedAt.getTime()) throw new Error("Cannot delete this version.");
      const originalDoc = await tx.get(doc(parent.parent, duplicateOf.id));
      if (duplicateOf.id === c.id || current.confirmedTerms || !originalDoc.exists() ||
          originalDoc.data().deleting || originalDoc.data().uploadPending) throw new Error("Check the original document.");
      tx.update(parent, { deleting: true, updatedAt: serverTimestamp() });
    });
    await purgeContract(c);
    return;
  }
  const snapshot = await getDocs(collection(firestore, CONTRACT_COLLECTIONS.contracts));
  const records = snapshot.docs.flatMap((item) => {
    const parsed = contractDocument.safeParse(item.data());
    return parsed.success ? [{ id: item.id, ...parsed.data }] : [];
  });
  const anchor = records.find((item) => item.id === c.id);
  if (!anchor || anchor.storagePath !== original || anchor.updatedAt.getTime() !== c.updatedAt.getTime()) {
    throw new Error("Cannot delete this version.");
  }
  const chain = agreementChain(records, anchor);
  if (chain.some((item) => item.uploadPending)) throw new Error("Cannot delete this version.");
  // Mark the whole agreement first so a later version cannot be linked mid-delete.
  await runTransaction(firestore, async (tx) => {
    const live = await Promise.all(chain.map((item) => tx.get(doc(firestore, CONTRACT_COLLECTIONS.contracts, item.id))));
    for (const [index, snap] of live.entries()) {
      if (!snap.exists()) continue;
      const current = contractDocument.parse(snap.data());
      if (current.uploadPending || current.storagePath !== chain[index].storagePath) throw new Error("Cannot delete this version.");
      tx.update(snap.ref, { deleting: true, updatedAt: serverTimestamp() });
    }
  });
  for (const item of chain) await purgeContract(item);
}

export function retryContract(c: ContractRecord, actor: Persona) {
  return userChange(c, actor, (current) => current.status === "failed" ? {
    data: { status: "queued", processingError: null, errorRetryable: true }, event: { type: "retried" },
  } : null);
}

export function validateContractFile(file: Pick<File, "name" | "size">) {
  if (![".pdf", ".docx"].includes(extensionOf(file.name))) return "Choose a PDF or DOCX file.";
  if (file.size <= 0) return "This file is empty.";
  if (file.size > CONTRACT_MAX_BYTES) return "File exceeds 20 MB.";
  return null;
}

// File objects are immutable. Reuse the duplicate check's hash during upload.
const hashes = new WeakMap<File, string>();
export async function contractHash(file: File): Promise<string> {
  const cached = hashes.get(file);
  if (cached) return cached;
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  hashes.set(file, hash);
  return hash;
}

export function findDuplicates<T extends { sha256: string }>(sha256: string, contracts: T[]): T[] {
  return contracts.filter((contract) => contract.sha256 === sha256);
}

type UploadOptions = {
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
} & (
  | { mode: "single"; clientName?: string; facilityId?: string; versionDraft?: VersionDraft | null }
  | { mode: "bulk"; batchId: string }
);

export async function uploadContract(file: File, persona: Persona, opts: UploadOptions): Promise<string> {
  if (!db || !storage || persona.role !== "admin" || auth?.currentUser?.uid !== persona.id) {
    throw new Error("Sign in as an administrator.");
  }
  const problem = validateContractFile(file);
  if (problem) throw new Error(problem);
  const versionDraft = opts.mode === "single" && opts.versionDraft ? versionDraftSchema.parse(opts.versionDraft) : null;
  if (versionDraft?.relationship === "duplicate") throw new Error("Open the existing contract instead.");
  const kind = extensionOf(file.name) === ".pdf" ? "pdf" : "docx";
  const sha256 = await contractHash(file);
  opts.signal?.throwIfAborted();
  // The conversion and extraction routes accept IDs up to 40 characters.
  // The reservation compares the entire digest, not just this prefix.
  const contract = doc(db, CONTRACT_COLLECTIONS.contracts, sha256.slice(0, 40));
  // Never reuse an object path after cancellation, deletion or retry.
  const name = safeStorageName(`${crypto.randomUUID()}-${file.name}`);
  const storagePath = `${CONTRACT_COLLECTIONS.contracts}/${contract.id}/${name}`;
  const contentType = CONTENT_TYPES[kind];
  const clientName = opts.mode === "single" ? opts.clientName?.trim() : null;
  assertContractStoragePath(storagePath);
  const { reserveUpload } = await import("./uploadReservation");
  const now = serverTimestamp();
  const settle = await reserveUpload(contract, {
    title: clientName || file.name, titleEdited: !!clientName, fileName: file.name, kind,
    contentType, sizeBytes: file.size, sha256, storagePath, viewerPath: kind === "pdf" ? storagePath : null,
    uploadMode: opts.mode, uploadBatchId: opts.mode === "bulk" ? opts.batchId : null,
    pendingFacilityId: opts.mode === "single" ? opts.facilityId || null : null,
    uploadPending: true, versionDraft,
    uploadedByUid: persona.id, uploadedByName: persona.name, uploadedAt: now,
    status: "queued", attempts: 0, leaseId: null, processingStage: null, processingStartedAt: null,
    processingByUid: null, processingError: null, errorRetryable: true,
    extraction: null, extractedAt: null, extractionModel: null, extractionUsage: null,
    terms: null, confirmedTerms: null, confirmedByUid: null, confirmedByName: null, confirmedAt: null,
    archivedReason: null, revenueEstimate: null, updatedAt: now,
  } satisfies WithFieldValue<ContractDoc>, opts.signal);

  let uploaded = false;
  try {
    opts.signal?.throwIfAborted();
    if (auth.currentUser?.uid !== persona.id) throw new Error("Sign in again.");
    const task = uploadBytesResumable(ref(storage, storagePath), file, {
      contentType, customMetadata: { uploadedByUid: persona.id },
    });
    const cancel = () => task.cancel();
    opts.signal?.addEventListener("abort", cancel);
    const off = task.on("state_changed", (snap) => opts.onProgress?.(Math.round(snap.bytesTransferred * 100 / snap.totalBytes)));
    try {
      await task;
      uploaded = true;
    } finally {
      off();
      opts.signal?.removeEventListener("abort", cancel);
    }
    opts.signal?.throwIfAborted();
    const event: WithFieldValue<ContractHistoryEvent> = {
      type: "uploaded", byUid: persona.id, byName: persona.name, at: serverTimestamp(),
    };
    await settle(event);
    return contract.id;
  } catch (error) {
    const result = await settle(null).catch(() => null);
    if (result === "published") return contract.id;
    if (uploaded && result === "released") await deleteOwnObject(storagePath).catch(() => {});
    throw error;
  }
}
