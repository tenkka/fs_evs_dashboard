"use client";

import {
  collection, doc, getDocsFromServer, limit, query, runTransaction, serverTimestamp, where,
  type DocumentReference, type WithFieldValue,
} from "firebase/firestore";
import { auth } from "../firebase";
import { contractDocument } from "./documents";
import { CONTRACT_COLLECTIONS, deleteOwnObject } from "./firebaseSafety";
import type { ContractRecord } from "./transactions";
import type { ContractDoc, ContractHistoryEvent } from "./types";

export class DuplicateContractError extends Error {
  constructor(readonly existing: ContractRecord) {
    super("Contract already present");
  }
}

type Reservation = WithFieldValue<ContractDoc> & {
  sha256: string;
  storagePath: string;
  uploadedByUid: string;
  uploadPending: true;
};

export async function reserveUpload(contract: DocumentReference, data: Reservation, signal?: AbortSignal) {
  if (contract.parent.path !== CONTRACT_COLLECTIONS.contracts || !data.storagePath.startsWith(`${contract.path}/`)) {
    throw new Error("Invalid upload location.");
  }
  function checkUser() {
    if (auth?.currentUser?.uid !== data.uploadedByUid) throw new Error("Sign in again.");
  }
  function sameAttempt(current: ContractDoc) {
    return current.storagePath === data.storagePath && current.uploadedByUid === data.uploadedByUid &&
      current.sha256 === data.sha256;
  }

  // V1 IDs were random. Query the server, without a status filter, even if
  // the local list is stale. New uploads also contend on the same document.
  checkUser();
  signal?.throwIfAborted();
  const matches = await getDocsFromServer(query(contract.parent, where("sha256", "==", data.sha256), limit(1)));
  const match = matches.docs[0];
  if (match) {
    const existing = { id: match.id, ...contractDocument.parse(match.data()) };
    // A closed tab can leave a reservation with no transfer behind it.
    // Only an unpublished attempt can expire, never an ingested contract.
    if (existing.id !== contract.id || !existing.uploadPending || existing.confirmedTerms ||
        existing.status !== "queued" || Date.now() - existing.uploadedAt.getTime() < 60 * 60_000 ||
        !existing.storagePath.startsWith(`${contract.path}/`)) throw new DuplicateContractError(existing);
    await runTransaction(contract.firestore, async (tx) => {
      const snap = await tx.get(contract);
      checkUser();
      if (!snap.exists()) return;
      const current = contractDocument.parse(snap.data());
      if (!current.uploadPending || current.storagePath !== existing.storagePath || current.confirmedTerms ||
          current.status !== "queued") throw new DuplicateContractError({ id: snap.id, ...current });
      tx.delete(contract);
    });
    await deleteOwnObject(existing.storagePath).catch(() => {});
  }

  // Only this attempt can publish or release its reservation. A failed
  // commit may have reached the server, so recheck before cleaning up.
  function settle(event: WithFieldValue<ContractHistoryEvent> | null) {
    return runTransaction(contract.firestore, async (tx) => {
      const snap = await tx.get(contract);
      checkUser();
      const current = contractDocument.parse(snap.data());
      if (!sameAttempt(current)) throw new Error("Upload reservation changed.");
      if (!current.uploadPending) return "published";
      if (!event) {
        tx.delete(contract);
        return "released";
      }
      signal?.throwIfAborted();
      tx.update(contract, { uploadPending: false, updatedAt: serverTimestamp() });
      tx.set(doc(collection(contract, CONTRACT_COLLECTIONS.history)), event);
      return "published";
    });
  }

  try {
    await runTransaction(contract.firestore, async (tx) => {
      const snap = await tx.get(contract);
      checkUser();
      signal?.throwIfAborted();
      if (snap.exists()) {
        const current = contractDocument.parse(snap.data());
        if (current.sha256 !== data.sha256) throw new Error("Contract ID conflict.");
        if (current.uploadPending && sameAttempt(current)) return;
        throw new DuplicateContractError({ id: snap.id, ...current });
      }
      tx.set(contract, data);
    });
  } catch (error) {
    if (!(error instanceof DuplicateContractError)) await settle(null).catch(() => {});
    throw error;
  }
  return settle;
}
