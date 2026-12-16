"use client";

import { onAuthStateChanged } from "firebase/auth";
import { serverTimestamp } from "firebase/firestore";
import { getDownloadURL, ref, uploadBytes } from "firebase/storage";
import { z } from "zod";
import type { Persona } from "../auth";
import { auth, storage } from "../firebase";
import { authedFetch } from "../authedFetch";
import { contractSnapshot, subscribeContracts } from "./contractsStore";
import { CONTENT_TYPES, LEASE_CHECK_SECONDS, QUEUE_CONCURRENCY } from "./constants";
import { assertContractStoragePath, CONTRACT_COLLECTIONS } from "./firebaseSafety";
import { ContractExtractionSchema } from "./extractionSchema";
import { extractedDraft } from "./terms";
import { changeContract } from "./transactions";
import { runnable } from "./status";

const success = z.object({
  extraction: ContractExtractionSchema, model: z.string(),
  usage: z.object({ inputTokens: z.int().nonnegative(), outputTokens: z.int().nonnegative(), durationMs: z.int().nonnegative() }),
});
const failure = z.object({ error: z.string().max(300), retryable: z.boolean() });
class JobError extends Error {
  constructor(message: string, readonly retryable: boolean) { super(message); }
}
class SignedOut extends Error {}
const clearLease = { leaseId: null, processingByUid: null, processingStartedAt: null, processingStage: null };
const running = new Set<string>();
const listeners = new Set<() => void>();
let pausedUid: string | null = null;
let admin: Persona | null = null;
let dispose: (() => void) | undefined;

function pause(uid: string | null) {
  pausedUid = uid;
  listeners.forEach((notify) => notify());
}

function signedOut(error: unknown) {
  return error instanceof SignedOut || (error instanceof Error && "code" in error &&
    ["permission-denied", "unauthenticated", "storage/unauthenticated", "auth/user-token-expired"].includes(String(error.code)));
}

async function callRoute(actor: Persona, id: string, path: string, route: "convert" | "extract") {
  if (!storage || auth?.currentUser?.uid !== actor.id) throw new SignedOut();
  assertContractStoragePath(path);
  if (path.split("/")[1] !== id || !path.startsWith(`${CONTRACT_COLLECTIONS.contracts}/`)) throw new JobError("Invalid file location.", false);
  const downloadUrl = await getDownloadURL(ref(storage, path));
  const response = await authedFetch(`/api/contracts/${route}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ contractId: id, downloadUrl }),
  });
  if (response.status === 401) throw new SignedOut();
  if (!response.ok) {
    const parsed = failure.safeParse(await response.json().catch(() => null));
    if (parsed.success) throw new JobError(parsed.data.error, parsed.data.retryable);
    throw new JobError("Processing timed out or was interrupted. Retry.", true);
  }
  return response;
}

async function runJob(id: string, actor: Persona) {
  const leaseId = crypto.randomUUID();
  const claimed = await changeContract(id, actor, (c) => ({
    data: { status: "processing", leaseId, processingByUid: actor.id, processingStage: null,
      processingStartedAt: serverTimestamp(), attempts: c.attempts + 1 },
    event: { type: "processing_started" },
  }), { claim: true });
  if (!claimed) return;
  const write = (decide: Parameters<typeof changeContract>[2]) => changeContract(id, actor, decide, { leaseId });
  try {
    let viewerPath = claimed.viewerPath;
    if (claimed.kind === "docx" && !viewerPath) {
      if (!await write(() => ({ data: { processingStage: "converting" } }))) return;
      const response = await callRoute(actor, id, claimed.storagePath, "convert");
      const bytes = await response.blob();
      if (bytes.type !== CONTENT_TYPES.pdf || !bytes.size) throw new JobError("Conversion failed. Retry.", true);
      const path = `${CONTRACT_COLLECTIONS.contracts}/${id}/converted.pdf`;
      if (!storage || auth?.currentUser?.uid !== actor.id) throw new SignedOut();
      assertContractStoragePath(path);
      const target = ref(storage, path);
      // Storage is create-only. A previous tab can have uploaded the PDF
      // just before losing its lease, without recording the viewer path.
      try {
        await uploadBytes(target, bytes, { contentType: CONTENT_TYPES.pdf, customMetadata: { uploadedByUid: actor.id } });
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "storage/unauthorized")) throw error;
        await getDownloadURL(target);
      }
      if (!await write(() => ({ data: { viewerPath: path }, event: { type: "converted" } }))) return;
      viewerPath = path;
    }
    if (!viewerPath) throw new JobError("No PDF is available. Upload a different file.", false);
    if (!await write(() => ({ data: { processingStage: "extracting" } }))) return;
    const response = await callRoute(actor, id, viewerPath, "extract");
    const { extraction, model, usage } = success.parse(await response.json());
    await write((current) => ({
      data: {
        ...clearLease, ...extractedDraft(current, extraction), status: "needs_review", processingError: null, errorRetryable: true,
        extraction, extractedAt: serverTimestamp(), extractionModel: model, extractionUsage: usage,
      },
      event: { type: "extracted", note: `${model} · ${usage.durationMs} ms · ${usage.inputTokens} in / ${usage.outputTokens} out` },
    }));
  } catch (error) {
    if (signedOut(error) || auth?.currentUser?.uid !== actor.id) {
      if (admin?.id === actor.id) pause(actor.id);
      await write(() => ({ data: { ...clearLease, status: "queued" }, event: { type: "processing_released" } }));
      return;
    }
    const problem = error instanceof JobError ? error : new JobError("Processing failed. Check your connection and retry.", true);
    await write(() => ({
      data: { ...clearLease, status: "failed", processingError: problem.message, errorRetryable: problem.retryable },
      event: { type: "processing_failed" },
    }));
  }
}

function beforeUnload(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = true;
}

function tick() {
  const actor = admin;
  if (!actor || pausedUid === actor.id || auth?.currentUser?.uid !== actor.id) return;
  const docs = contractSnapshot(actor.id).docs ?? [];
  const now = Date.now();
  const jobs = docs.filter((c) => !running.has(c.id) && runnable(c, now))
    .sort((a, b) => a.uploadedAt.getTime() - b.uploadedAt.getTime());
  for (const { id } of jobs) {
    if (running.size >= QUEUE_CONCURRENCY) break;
    running.add(id);
    window.addEventListener("beforeunload", beforeUnload);
    void runJob(id, actor).catch((error) => {
      // No session means even lease release can fail. A future admin can reclaim it.
      if (admin?.id === actor.id && (signedOut(error) || auth?.currentUser?.uid !== actor.id)) pause(actor.id);
    }).finally(() => {
      running.delete(id);
      if (!running.size) window.removeEventListener("beforeunload", beforeUnload);
      // A stale local snapshot must not cause an immediate claim loop.
      if (!contractSnapshot(actor.id).docs?.some((doc) => doc.id === id && runnable(doc, Date.now()))) tick();
    });
  }
}

export const queueRunner = {
  subscribe(notify: () => void) { listeners.add(notify); return () => { listeners.delete(notify); }; },
  paused: () => pausedUid,
  start(actor: Persona) {
    dispose?.();
    if (!auth || actor.role !== "admin") return;
    admin = actor;
    const unwatch = onAuthStateChanged(auth, (user) => {
      pause(user?.uid === actor.id ? null : actor.id);
      tick();
    });
    const unsubscribe = subscribeContracts(actor.id, tick);
    const timer = window.setInterval(tick, LEASE_CHECK_SECONDS * 1000);
    dispose = () => { admin = null; unsubscribe(); unwatch(); window.clearInterval(timer); };
    tick();
  },
  stop() { dispose?.(); dispose = undefined; },
};
