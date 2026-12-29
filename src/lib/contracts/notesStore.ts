"use client";

import { useEffect, useState } from "react";
import { collection, doc, onSnapshot, runTransaction, serverTimestamp, setDoc, type Firestore, type Transaction } from "firebase/firestore";
import { getDownloadURL, ref } from "firebase/storage";
import { GENERATED_CONTENT_TYPES } from "../assistant/fileSchemas";
import type { Persona } from "../auth";
import { authedFetch } from "../authedFetch";
import { auth, db, storage } from "../firebase";
import { downloadBlob } from "./contracts";
import { assertContractStoragePath, CONTRACT_COLLECTIONS as C } from "./firebaseSafety";
import { noteBody, noteDocument, summaryContent, summaryDocument, type NoteSummary, type StoredNote } from "./notes";
import { noteSummaryReport } from "./noteSummaryReport";
import type { ContractRecord } from "./transactions";
import type { ContractHistoryEvent } from "./types";

export class NotesError extends Error {}

export function signedIn(actor: Persona, admin = true): Firestore {
  if (!db || auth?.currentUser?.uid !== actor.id || (admin && actor.role !== "admin")) throw new NotesError("Sign in again.");
  return db;
}

export function contractRef(firestore: Firestore, id: string) {
  return doc(firestore, C.contracts, id);
}

export function historyRef(firestore: Firestore, id: string) {
  return doc(collection(contractRef(firestore, id), C.history));
}

export function historyEvent(actor: Persona, type: ContractHistoryEvent["type"], note?: string) {
  return { type, byUid: actor.id, byName: actor.name, at: serverTimestamp(), ...(note ? { note } : {}) };
}

export async function liveContract(tx: Transaction, firestore: Firestore, id: string) {
  const data = (await tx.get(contractRef(firestore, id))).data();
  if (!data || data.deleting || data.uploadPending) throw new NotesError("This contract is no longer available.");
  return data;
}

export function errorText(error: unknown, fallback: string) {
  if (error instanceof NotesError) return error.message;
  if (error instanceof Error && "code" in error && error.code === "permission-denied") {
    return "Access denied. Check that the contract notes rules are published.";
  }
  return fallback;
}

type NotesState = { key: string; notes: StoredNote[]; summary: (NoteSummary & { contractId: string }) | null; error: string | null };

export function useContractNotes(uid: string, chainIds: string[]) {
  const key = `${uid}:${chainIds.join(",")}`;
  const [state, setState] = useState<NotesState | null>(null);
  useEffect(() => {
    if (!db) return;
    const firestore = db;
    const ids = key.slice(key.indexOf(":") + 1).split(",").filter(Boolean);
    const notes = new Map<string, StoredNote[]>();
    const summaries = new Map<string, (NoteSummary & { contractId: string }) | null>();
    let failed = false;
    const fail = (error?: { code?: string }) => {
      failed = true;
      setState({ key, notes: [], summary: null, error: error?.code === "permission-denied"
        ? "Access denied. Check that the contract notes rules are published." : "Could not load notes. Refresh and retry." });
    };
    const publish = () => {
      if (failed || notes.size < ids.length || summaries.size < ids.length || auth?.currentUser?.uid !== uid) return;
      const latest = [...summaries.values()].filter((s) => s !== null)
        .sort((a, b) => b.generatedAt.getTime() - a.generatedAt.getTime())[0] ?? null;
      setState({ key, notes: [...notes.values()].flat(), summary: latest, error: null });
    };
    const stops = ids.flatMap((id) => [
      onSnapshot(collection(contractRef(firestore, id), C.notes), { includeMetadataChanges: true }, (snap) => {
        if (snap.metadata.fromCache) return;
        const list: StoredNote[] = [];
        for (const item of snap.docs) {
          const parsed = noteDocument.safeParse(item.data({ serverTimestamps: "estimate" }));
          if (!parsed.success) return fail();
          list.push({ ...parsed.data, contractId: id });
        }
        notes.set(id, list);
        publish();
      }, fail),
      onSnapshot(doc(contractRef(firestore, id), C.noteSummaries, "latest"), { includeMetadataChanges: true }, (snap) => {
        if (snap.metadata.fromCache) return;
        if (!snap.exists()) summaries.set(id, null);
        else {
          const parsed = summaryDocument.safeParse(snap.data({ serverTimestamps: "estimate" }));
          if (!parsed.success) return fail();
          summaries.set(id, { ...parsed.data, contractId: id });
        }
        publish();
      }, fail),
    ]);
    return () => stops.forEach((stop) => stop());
  }, [key, uid]);
  return state?.key === key ? state : null;
}

/** Saves the admin's single notepad for the agreement. `expected` holds the revisions the editor started from. */
export async function saveNote(actor: Persona, openId: string, chainIds: string[], body: string, expected: Record<string, number>) {
  const firestore = signedIn(actor);
  const text = noteBody.parse(body);
  await runTransaction(firestore, async (tx) => {
    const ids = [...new Set([openId, ...chainIds])];
    const refs = ids.map((id) => doc(contractRef(firestore, id), C.notes, actor.id));
    const snaps = await Promise.all(refs.map((r) => tx.get(r)));
    const existing = snaps.flatMap((snap, i) => snap.exists() ? [{ id: ids[i], ref: refs[i], data: snap.data() }] : []);
    const stale = existing.length !== Object.keys(expected).length || existing.some((e) => expected[e.id] !== e.data.revision);
    if (stale) throw new NotesError("These notes were changed in another window. Copy your changes and refresh.");
    existing.sort((a, b) => b.data.updatedAt.toMillis() - a.data.updatedAt.toMillis() || a.id.localeCompare(b.id));
    const target = existing[0];
    const id = target?.id ?? openId;
    await liveContract(tx, firestore, id);
    const now = serverTimestamp();
    tx.set(target?.ref ?? refs[0], {
      authorUid: actor.id, authorName: actor.name.slice(0, 200), body: text,
      revision: (target?.data.revision ?? 0) + 1, createdAt: target?.data.createdAt ?? now, updatedAt: now,
    });
    for (const extra of existing.slice(1)) tx.delete(extra.ref);
    tx.set(historyRef(firestore, id), historyEvent(actor, "note_saved"));
  });
}

export async function generateNoteSummary(actor: Persona, openId: string, chain: ContractRecord[], includesRevenue: boolean, signal?: AbortSignal) {
  const firestore = signedIn(actor);
  const documents = await Promise.all(chain.map(async (c) => {
    if (!storage || !c.viewerPath) return { contractId: c.id, downloadUrl: null };
    assertContractStoragePath(c.viewerPath);
    return { contractId: c.id, downloadUrl: await getDownloadURL(ref(storage, c.viewerPath)) };
  }));
  const response = await authedFetch("/api/contracts/notes-summary", {
    method: "POST", headers: { "Content-Type": "application/json" }, signal,
    body: JSON.stringify({ contractId: openId, documents, includesRevenue }),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new NotesError(payload?.error ?? "Could not generate the summary. Retry.");
  const summary = summaryContent.parse(payload);
  signedIn(actor);
  await runTransaction(firestore, async (tx) => {
    const refs = chain.map((c) => doc(contractRef(firestore, c.id), C.noteSummaries, "latest"));
    const snaps = await Promise.all(refs.map((r) => tx.get(r)));
    const index = snaps.findIndex((s) => s.exists());
    const target = index >= 0 ? chain[index].id : openId;
    await liveContract(tx, firestore, target);
    tx.set(doc(contractRef(firestore, target), C.noteSummaries, "latest"), {
      ...summary, generatedByUid: actor.id, generatedByName: actor.name.slice(0, 200), generatedAt: serverTimestamp(),
    });
    snaps.forEach((s, i) => { if (s.exists() && chain[i].id !== target) tx.delete(refs[i]); });
    tx.set(historyRef(firestore, target), historyEvent(actor, "note_summary_generated"));
  });
}

export async function renderNoteSummaryPdf(actor: Persona, summary: NoteSummary, client: string) {
  const input = noteSummaryReport(summary, client);
  const response = await authedFetch("/api/files/render", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ input, preparedFor: actor.name }),
  });
  if (!response.ok || response.headers.get("Content-Type")?.split(";")[0] !== GENERATED_CONTENT_TYPES.pdf) {
    throw new NotesError("Could not create the PDF. Retry.");
  }
  return { blob: await response.blob(), name: `${input.filename}.pdf` };
}

export async function downloadNoteSummaryPdf(actor: Persona, summary: NoteSummary, client: string) {
  const file = await renderNoteSummaryPdf(actor, summary, client);
  downloadBlob(file.blob, file.name);
}

export async function recordEmailed(actor: Persona, contractId: string, recipients: number) {
  const firestore = signedIn(actor);
  await setDoc(historyRef(firestore, contractId), historyEvent(actor, "note_emailed", `${recipients} recipient${recipients === 1 ? "" : "s"}`));
}
