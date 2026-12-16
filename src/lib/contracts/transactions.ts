"use client";

import { collection, doc, runTransaction, serverTimestamp, type WithFieldValue } from "firebase/firestore";
import { auth, db } from "../firebase";
import type { Persona } from "../auth";
import { contractDocument } from "./documents";
import { CONTRACT_COLLECTIONS } from "./firebaseSafety";
import { canTransition, ownsLease, runnable } from "./status";
import type { ContractDoc, ContractHistoryEvent } from "./types";

type Change = {
  data: Partial<WithFieldValue<ContractDoc>>;
  event?: Pick<ContractHistoryEvent, "type" | "note" | "changes">;
};
export type ContractRecord = ContractDoc & { id: string };

// Firestore retries this callback on contention. No network work or UI side
// effects belong inside it. A lost lease/deleted contract returns null.
export async function changeContract(
  id: string, actor: Persona, decide: (current: ContractDoc) => Change | null,
  queue?: { claim: true } | { leaseId: string },
) {
  if (!db || actor.role !== "admin" || auth?.currentUser?.uid !== actor.id) throw new Error("Sign in again.");
  const ref = doc(db, CONTRACT_COLLECTIONS.contracts, id);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return null;
    const current = contractDocument.parse(snap.data());
    if (current.uploadPending || current.deleting) return null;
    if (queue && "claim" in queue && !runnable(current, Date.now())) return null;
    const holdsLease = !!queue && "leaseId" in queue && ownsLease(current, queue.leaseId);
    if (queue && "leaseId" in queue && !holdsLease) return null;
    const change = decide(current);
    if (!change) return null;
    const { data, event } = change;
    if (data.status && (typeof data.status !== "string" || !canTransition(current.status, data.status, {
      holdsLease, leaseExpired: !!queue && "claim" in queue && current.status === "processing",
      hasConfirmedTerms: !!(data.confirmedTerms ?? current.confirmedTerms),
    }))) throw new Error("Invalid status change.");
    if (!event && (data.status || data.terms || data.confirmedTerms)) throw new Error("Missing history event.");
    const now = serverTimestamp();
    tx.update(ref, { ...data, updatedAt: now });
    if (event) tx.set(doc(collection(ref, CONTRACT_COLLECTIONS.history)), {
      ...event, byUid: queue ? null : actor.id, byName: queue ? "AI (queue)" : actor.name, at: now,
    });
    return current;
  });
}

export async function userChange(c: ContractRecord, actor: Persona, decide: (current: ContractDoc) => Change | null) {
  const previous = await changeContract(c.id, actor, (current) => {
    if (current.status !== c.status || current.updatedAt.getTime() !== c.updatedAt.getTime()) return null;
    return decide(current);
  });
  if (!previous) throw new Error("Contract changed. Reload before continuing.");
}
