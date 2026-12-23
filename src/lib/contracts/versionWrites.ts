"use client";

import { collection, doc, runTransaction, serverTimestamp, type Transaction } from "firebase/firestore";
import type { Persona } from "../auth";
import { auth, db } from "../firebase";
import { todayLocal } from "./dates";
import { contractDocument, versionDraftSchema } from "./documents";
import { CONTRACT_COLLECTIONS } from "./firebaseSafety";
import { fringeApplies, historyDiff, termsDraftZod } from "./terms";
import type { ContractRecord } from "./transactions";
import type { ContractHistoryEvent, ContractTerms, VersionDraft } from "./types";
import { planVersions, resolveVersions, reviewContext, VersionError } from "./versions";

function contractRef(id: string) {
  if (!db) throw new Error("Database unavailable.");
  return doc(db, CONTRACT_COLLECTIONS.contracts, id);
}

function audit(tx: Transaction, id: string, actor: Persona, event: Pick<ContractHistoryEvent, "type" | "changes" | "note">) {
  tx.set(doc(collection(contractRef(id), CONTRACT_COLLECTIONS.history)), {
    ...event, byUid: actor.id, byName: actor.name, at: serverTimestamp(),
  });
}

async function readReviewed(tx: Transaction, expected: ContractRecord) {
  const snap = await tx.get(contractRef(expected.id));
  const actual = snap.exists() && contractDocument.parse(snap.data());
  if (!actual || actual.deleting || actual.uploadPending || actual.status !== expected.status ||
      actual.updatedAt.getTime() !== expected.updatedAt.getTime() ||
      actual.previousVersionId !== expected.previousVersionId || actual.supersededById !== expected.supersededById) {
    throw new VersionError("This agreement changed. Refresh and review the comparison again.");
  }
  return { ...actual, id: expected.id };
}

function snapshot(c: ContractRecord) {
  return {
    status: c.status, archivedReason: c.archivedReason, clientId: c.clientId, agreementId: c.agreementId,
    previousVersionId: c.previousVersionId, supersededById: c.supersededById, effectiveDate: c.effectiveDate,
    relationship: c.relationship, amendmentFields: c.amendmentFields ?? [],
    manualDate: c.manualDate ?? null, manualRate: !!c.manualRate, manualReason: c.manualReason ?? "",
    healthcareHistory: c.healthcareHistory, terms: c.terms, confirmedTerms: c.confirmedTerms,
  };
}

export async function confirmVersion(
  c: ContractRecord, draft: ContractTerms, title: { title: string; titleEdited: boolean },
  actor: Persona, choice: VersionDraft, records: ContractRecord[],
) {
  if (!db || actor.role !== "admin" || auth?.currentUser?.uid !== actor.id) throw new Error("Sign in again.");
  const version = versionDraftSchema.parse(choice);
  const terms = termsDraftZod.parse(draft);
  const { others, target } = reviewContext(records, c, version);
  const expected = [c, ...others];
  if (target && !others.includes(target)) expected.push(target);
  return runTransaction(db, async (tx) => {
    // Reading every affected link before any write makes competing insertions
    // retry against the reviewed revision, never against a different predecessor.
    const fresh = await Promise.all(expected.map((d) => readReviewed(tx, d)));
    const plan = planVersions(fresh, fresh[0], terms, version, todayLocal());
    const now = serverTimestamp();
    for (const next of plan) {
      const old = fresh.find((item) => item.id === next.id)!;
      const edited = next.id === c.id;
      const data = snapshot(next);
      const titleSame = title.title === old.title && !!title.titleEdited === !!old.titleEdited;
      const unchanged = JSON.stringify(snapshot(old)) === JSON.stringify(data);
      if (!edited && unchanged) continue;
      if (edited && old.confirmedTerms && titleSame && unchanged) continue;
      tx.update(contractRef(next.id), {
        ...data, updatedAt: now,
        ...(edited ? {
          ...title, versionDraft: null, confirmedAt: now, confirmedByUid: actor.id, confirmedByName: actor.name,
          processingError: null, errorRetryable: true,
        } : {}),
      });
      const changes: NonNullable<ContractHistoryEvent["changes"]> = historyDiff(old.confirmedTerms ?? old.terms, next.confirmedTerms!);
      for (const field of ["previousVersionId", "supersededById", "relationship", "effectiveDate", "manualDate"] as const) {
        if ((old[field] ?? null) !== (next[field] ?? null)) changes.push({ field, from: old[field] ?? null, to: next[field] ?? null });
      }
      if (!!old.manualRate !== !!next.manualRate) changes.push({ field: "manualRate", from: String(!!old.manualRate), to: String(!!next.manualRate) });
      if (edited && !titleSame) changes.push({ field: "title", from: null, to: null });
      const manual = fringeApplies(next.confirmedTerms!) && (next.manualDate || next.manualRate);
      audit(tx, next.id, actor, {
        type: next.status === "archived" && old.status !== "archived" ? "superseded"
          : !edited ? "version_linked" : next.status === "scheduled" ? "scheduled" : old.confirmedTerms ? "edited" : "confirmed",
        note: `${next.relationship} · ${next.effectiveDate ?? "date not recorded"}${manual ? " · Manual healthcare correction" : ""}`,
        changes,
      });
    }
  });
}

export async function activateDue(chain: ContractRecord[], actor: Persona, today: string) {
  if (!db || actor.role !== "admin" || auth?.currentUser?.uid !== actor.id) return;
  await runTransaction(db, async (tx) => {
    const fresh = await Promise.all(chain.map((d) => readReviewed(tx, d)));
    const resolved = resolveVersions(fresh, today);
    resolved.forEach((item, i) => {
      if (item.status === fresh[i].status) return;
      tx.update(contractRef(item.id), { status: item.status, archivedReason: item.archivedReason, updatedAt: serverTimestamp() });
      audit(tx, item.id, actor, { type: item.status === "active" ? "activated" : "superseded" });
    });
  });
}
