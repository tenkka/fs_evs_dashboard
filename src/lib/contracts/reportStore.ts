"use client";

import { collection, deleteDoc, doc, onSnapshot, orderBy, query, serverTimestamp, setDoc, Timestamp } from "firebase/firestore";
import { ref, uploadBytes } from "firebase/storage";
import { z } from "zod";
import { GENERATED_CONTENT_TYPES } from "../assistant/fileSchemas";
import { safeStorageName } from "../assistant/fileTypes";
import { authedFetch } from "../authedFetch";
import type { Persona } from "../auth";
import { auth, db, storage } from "../firebase";
import { assertContractStoragePath, CONTRACT_COLLECTIONS, deleteOwnObject } from "./firebaseSafety";
import { downloadBlob } from "./contracts";
import { todayLocal } from "./dates";
import type { ContractView } from "./list";
import { buildContractReport } from "./reports";
import type { ContractReportDoc } from "./types";

const reportSchema = z.object({
  kind: z.enum(["renewals", "legacy", "register", "revenue", "segments"]),
  format: z.enum(["pdf", "xlsx"]), name: z.string(), storagePath: z.string(),
  contentType: z.string(), sizeBytes: z.int().positive(), params: z.object({ windowMonths: z.number().optional() }),
  createdByUid: z.string(), createdByName: z.string(), createdAt: z.instanceof(Timestamp).transform((value) => value.toDate()),
});
export type SavedReport = ContractReportDoc & { id: string };

export async function generateReport(actor: Persona, contracts: ContractView[], kind: ContractReportDoc["kind"],
  format: ContractReportDoc["format"], months: 6 | 12) {
  if (!db || !storage || actor.role !== "admin" || auth?.currentUser?.uid !== actor.id) throw new Error("Sign in again.");
  const input = buildContractReport(contracts, kind, format, todayLocal(), months);
  const contentType = GENERATED_CONTENT_TYPES[format];
  const response = await authedFetch("/api/files/render", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ input, preparedFor: actor.name }),
  });
  if (!response.ok || response.headers.get("Content-Type")?.split(";")[0] !== contentType) throw new Error("Report generation failed.");
  const file = await response.blob();
  if (auth.currentUser?.uid !== actor.id || !file.size) throw new Error("Report unavailable.");
  const report = doc(collection(db, CONTRACT_COLLECTIONS.reports));
  const name = safeStorageName(`${input.filename}.${format}`);
  const storagePath = `${CONTRACT_COLLECTIONS.reports}/${report.id}/${name}`;
  assertContractStoragePath(storagePath);
  await uploadBytes(ref(storage, storagePath), file, { contentType, customMetadata: { uploadedByUid: actor.id } });
  try {
    if (auth.currentUser?.uid !== actor.id) throw new Error("Sign in again.");
    await setDoc(report, {
      name, storagePath, kind, format, contentType, sizeBytes: file.size,
      params: kind === "renewals" ? { windowMonths: months } : {},
      createdByUid: actor.id, createdByName: actor.name, createdAt: serverTimestamp(),
    });
  } catch (error) {
    await deleteOwnObject(storagePath).catch(() => {});
    throw error;
  }
  downloadBlob(file, name);
}

export function subscribeReports(uid: string, receive: (reports: SavedReport[]) => void, fail: () => void) {
  if (!db) return;
  return onSnapshot(query(collection(db, CONTRACT_COLLECTIONS.reports), orderBy("createdAt", "desc")),
    { includeMetadataChanges: true }, (snapshot) => {
      if (snapshot.metadata.fromCache || auth?.currentUser?.uid !== uid) return;
      const reports: SavedReport[] = [];
      for (const item of snapshot.docs) {
        const parsed = reportSchema.safeParse(item.data({ serverTimestamps: "estimate" }));
        if (!parsed.success || parsed.data.storagePath !== `${CONTRACT_COLLECTIONS.reports}/${item.id}/${parsed.data.name}`) return fail();
        reports.push({ ...parsed.data, id: item.id });
      }
      receive(reports);
    }, fail);
}

export async function deleteReport(report: SavedReport) {
  if (!db || report.storagePath !== `${CONTRACT_COLLECTIONS.reports}/${report.id}/${report.name}`) throw new Error("Invalid report.");
  await deleteOwnObject(report.storagePath);
  await deleteDoc(doc(db, CONTRACT_COLLECTIONS.reports, report.id));
}
