import assert from "node:assert/strict";
import test from "node:test";
import { Timestamp } from "firebase/firestore";
import { decodeFields } from "../server/firestoreRest";
import { blockedRecipients } from "../server/mail";
import { contractDocument, historyDocument } from "./documents";
import { toStrictJsonSchema } from "./jsonSchema";
import {
  accessChanges, addParticipants, filterTasks, grantAccess, mailtoLink, mergeNotes, NOTE_MAX_CHARS, noteBody, noteDocument,
  notesChain, parseRecipients, removeParticipant, revokeAccess, summaryText, taskDocuments, unreadCount,
  type ContractTask, type NoteSummary, type StoredNote,
} from "./notes";
import { buildSummaryInput, finishSummary, inputsKey, isOutOfDate, modelSummary, pdfOrder, redactAmounts, selectPdfs } from "./noteSummary";
import { noteSummaryReport } from "./noteSummaryReport";
import { termsDraftZod, type ContractTerms } from "./terms";
import type { ContractRecord } from "./transactions";

function terms(overrides: Partial<ContractTerms> = {}): ContractTerms {
  const empty = Object.fromEntries(termsDraftZod.keyof().options.map((key) => [key, null]));
  return termsDraftZod.parse({
    ...empty, clientName: "Example", executionStatus: "signed", segment: "education", startDate: "2025-01-01",
    endDate: "2027-06-30", revenueModel: "flat_management_fee", managementFeeFlatPeriod: "annual",
    managementFeeFlat: 12345, summary: "Fee is $12,345 per year.", ...overrides,
  });
}

function record(id: string, overrides: Partial<ContractRecord> = {}): ContractRecord {
  const timestamp = Timestamp.fromMillis(1);
  const base = contractDocument.parse({
    title: "Example", titleEdited: false, fileName: "original.pdf", kind: "pdf", contentType: "application/pdf",
    sizeBytes: 3, sha256: "0".repeat(64), storagePath: `contracts/${id}/original.pdf`, viewerPath: `contracts/${id}/original.pdf`,
    uploadMode: "single", uploadBatchId: null, pendingFacilityId: null, uploadedByUid: "u", uploadedByName: "Admin",
    uploadedAt: timestamp, status: "active", attempts: 0, leaseId: null, processingStage: null, processingStartedAt: null,
    processingByUid: null, processingError: null, errorRetryable: true, extraction: null, extractedAt: null,
    extractionModel: null, extractionUsage: null, terms: null, confirmedTerms: terms(), confirmedByUid: "u",
    confirmedByName: "Admin", confirmedAt: timestamp, archivedReason: null, revenueEstimate: null, updatedAt: timestamp,
  });
  return { ...base, id, ...overrides };
}

const original = record("a", { agreementId: "a", relationship: "independent", effectiveDate: "2025-01-01", supersededById: "b", status: "archived", archivedReason: "superseded" });
const amendment = record("b", { agreementId: "a", relationship: "amendment", effectiveDate: "2026-01-01", previousVersionId: "a",
  amendmentFields: ["managementFeeFlat"], confirmedTerms: terms({ managementFeeFlat: 20000 }) });
const other = record("z");

function note(authorUid: string, body: string, contractId = "a", at = 10): StoredNote {
  return { authorUid, authorName: authorUid.toUpperCase(), body, revision: 1, createdAt: new Date(at), updatedAt: new Date(at), contractId };
}

function task(overrides: Partial<ContractTask> = {}): ContractTask {
  const p = (lastReadAt: Date | null) => ({ name: "P", addedAt: new Date(0), addedByUid: "admin", lastReadAt, finishedAt: null });
  return {
    contractId: "a", contractTitle: "Example", title: "Check", source: "note", createdByUid: "admin", createdByName: "Admin",
    participantUids: ["admin", "dan"], participants: { admin: p(new Date(5)), dan: p(null) },
    documents: taskDocuments([original, amendment]), dueDate: null, status: "open",
    lastMessageAt: new Date(5), lastMessageByUid: "admin", lastMessagePreview: "Hi", createdAt: new Date(0), closedAt: null,
    ...overrides,
  };
}

test("note validation and character limit", () => {
  assert.ok(noteBody.safeParse("x".repeat(NOTE_MAX_CHARS)).success);
  assert.equal(noteBody.safeParse("x".repeat(NOTE_MAX_CHARS + 1)).success, false);
  const t = Timestamp.fromMillis(1);
  assert.ok(noteDocument.safeParse({ authorUid: "u", authorName: "U", body: "hi", revision: 1, createdAt: t, updatedAt: t }).success);
  assert.equal(noteDocument.safeParse({ authorUid: "u", authorName: "U", body: "hi", revision: 0, createdAt: t, updatedAt: t }).success, false);
  assert.ok(historyDocument.safeParse({ type: "task_closed", byUid: "u", byName: "U", at: t }).success);
});

test("notes follow the agreement chain", () => {
  const chain = notesChain([amendment, other, original], amendment);
  assert.deepEqual(chain.map((c) => c.id), ["a", "b"]);
  const merged = mergeNotes([note("jim", "old", "a", 1), note("jim", "new", "b", 2), note("ann", "x", "b")]);
  assert.equal(merged.length, 2);
  const jim = merged.find((n) => n.authorUid === "jim")!;
  assert.equal(jim.contractId, "b");
  assert.equal(jim.body, "new\n\nold");
  assert.equal(jim.duplicates.length, 1);
});

test("PDFs are attached newest first, then the original, within budget", () => {
  assert.deepEqual(pdfOrder(["o", "m1", "m2", "new"]), ["new", "o", "m2", "m1"]);
  assert.deepEqual(pdfOrder(["o", "new"]), ["new", "o"]);
  const items = [{ id: "1", bytes: 6, pages: 1 }, { id: "2", bytes: 6, pages: 1 }, { id: "3", bytes: 3, pages: 1 }];
  assert.deepEqual(selectPdfs(items, 10).map((i) => i.id), ["1", "3"]);
  assert.deepEqual(selectPdfs(items, 100, 2).map((i) => i.id), ["1", "2"]);
});

test("AI input includes the chain and can leave out revenue", () => {
  const chain = [original, amendment];
  const notes = [note("jim", "Raise the fee"), note("empty", "  ")];
  const full = buildSummaryInput(chain, notes, true, "2026-06-01", new Set(["b"]));
  assert.equal(full.currentContractId, "b");
  assert.equal(full.notes.length, 1);
  assert.equal(full.documents[1].fullPdfAttached, true);
  assert.equal(full.documents[1].confirmedTerms.managementFeeFlat, 20000);
  assert.ok(full.documents[1].changesFromPrevious.some((c) => c.field === "managementFeeFlat"));
  const hidden = buildSummaryInput(chain, notes, false, "2026-06-01", new Set());
  const json = JSON.stringify(hidden.documents);
  assert.ok(!json.includes("managementFeeFlat"));
  assert.ok(!json.includes("12,345") && !json.includes("20000"));
  assert.equal(redactAmounts("Pay $1,200.50 and 3% more"), "Pay [amount hidden] and [rate hidden] more");
});

test("model output is normalized and stale summaries are detected", () => {
  assert.ok(toStrictJsonSchema(modelSummary));
  const chain = [original, amendment];
  const notes = [note("jim", "Raise the fee")];
  const summary = finishSummary({ contractSummary: "Overview", admins: [{ authorUid: "jim", points: [
    { note: "Raise fee", contractCheck: "Fee is fixed", status: "conflicts", sourceContractId: "b", sourcePage: 4 },
    { note: "Other", contractCheck: "None", status: "not_in_contract", sourceContractId: "nope", sourcePage: 0 },
  ] }] }, chain, notes, true, new Set(["b"]), "model");
  assert.deepEqual(summary.admins[0].points[0].source, { contractId: "b", page: 4 });
  assert.equal(summary.admins[0].points[1].source, null);
  assert.equal(summary.admins[0].authorName, "JIM");
  assert.equal(isOutOfDate(summary, [...chain].reverse(), notes), false);
  assert.equal(isOutOfDate(summary, chain, [note("jim", "Changed")]), true);
  assert.equal(isOutOfDate(summary, [original, { ...amendment, confirmedTerms: terms({ endDate: "2028-01-01" }) }], notes), true);
  assert.equal(inputsKey(chain, notes, true), summary.inputsKey);
  assert.throws(() => finishSummary({ contractSummary: "x", admins: [] }, chain, notes, true, new Set(), "m"));
  assert.match(summaryText(summary), /^Summary of Contract:\nOverview\n\nAdmin \(JIM\):\nNotes on it:/);
});

test("PDF HTML escapes text", () => {
  const summary: NoteSummary = {
    contractSummary: "<script>alert(1)</script>", inputsKey: "k", includesRevenue: true, model: "m",
    admins: [{ authorUid: "u", authorName: "A & B", points: [{ note: "<b>x</b>", contractCheck: "\"q\"", status: "action", source: null }] }],
    documentsUsed: [{ contractId: "a", label: "Original agreement", fullPdf: true }],
    generatedByUid: "u", generatedByName: "Jim", generatedAt: new Date(0),
  };
  const report = noteSummaryReport(summary, "Client <Co>");
  assert.ok(report.format === "pdf");
  assert.ok(!report.html.includes("<script>"));
  assert.ok(report.html.includes("&lt;script&gt;") && report.html.includes("A &amp; B") && report.html.includes("Client &lt;Co&gt;"));
});

test("participants can be added and removed", () => {
  const base = { createdByUid: "admin", participantUids: ["admin"], participants: { admin: 1 } as Record<string, number> };
  const added = addParticipants(base, [{ uid: "dan", entry: 2 }, { uid: "admin", entry: 3 }]);
  assert.deepEqual(added.participantUids, ["admin", "dan"]);
  assert.deepEqual(added.added, ["dan"]);
  assert.equal(added.participants.admin, 1);
  const removed = removeParticipant({ ...base, ...added }, "dan");
  assert.deepEqual(removed.participantUids, ["admin"]);
  assert.equal("dan" in removed.participants, false);
  assert.throws(() => removeParticipant(base, "admin"));
  assert.throws(() => addParticipants(base, Array.from({ length: 10 }, (_, i) => ({ uid: `u${i}`, entry: i }))));
});

test("access grants survive while another task still needs them", () => {
  const [doc] = taskDocuments([original]);
  const one = grantAccess(null, doc, "dan", "t1");
  const two = grantAccess(one, doc, "dan", "t2");
  assert.equal(two.viewerFile, "original.pdf");
  const left = revokeAccess(two, "t1");
  assert.deepEqual(left?.taskIds, ["t2"]);
  assert.equal(revokeAccess(left, "t2"), null);

  const open = task();
  assert.equal(accessChanges(null, open).grant.length, 4);
  assert.equal(accessChanges(open, { ...open, status: "closed" }).revoke.length, 4);
  const fewer = accessChanges(open, { ...open, participantUids: ["admin"] });
  assert.deepEqual(fewer.revoke.map((r) => r.key), ["a_dan", "b_dan"]);
  assert.equal(fewer.grant.length, 0);
});

test("unread counts and task filters", () => {
  const tasks = [task(), task({ lastMessageByUid: "dan" }), task({ status: "closed" })];
  assert.equal(unreadCount(tasks, "dan"), 1);
  assert.equal(unreadCount(tasks, "admin"), 0);
  const later = task({ lastMessageByUid: "dan", lastMessageAt: new Date(9) });
  assert.equal(unreadCount([later], "admin"), 1);
  assert.equal(filterTasks(tasks, "dan", "assigned").length, 2);
  assert.equal(filterTasks(tasks, "dan", "created").length, 0);
  assert.equal(filterTasks(tasks, "admin", "created").length, 2);
  assert.equal(filterTasks(tasks, "dan", "closed").length, 1);
});

test("Firestore REST values decode", () => {
  const value = decodeFields({
    s: { stringValue: "x" }, i: { integerValue: "3" }, d: { doubleValue: 1.5 }, b: { booleanValue: false }, n: { nullValue: null },
    t: { timestampValue: "2026-12-29T10:00:00.123456Z" }, a: { arrayValue: {} },
    m: { mapValue: { fields: { list: { arrayValue: { values: [{ stringValue: "y" }] } } } } },
  });
  assert.equal(value.i, 3);
  assert.equal(value.b, false);
  assert.equal(value.n, null);
  assert.deepEqual(value.a, []);
  assert.deepEqual(value.m, { list: ["y"] });
  assert.equal((value.t as Timestamp).toDate().getTime(), Date.parse("2026-12-29T10:00:00.123Z"));
});

test("email recipients", () => {
  const parsed = parseRecipients("A@x.com, a@x.com; bad");
  assert.deepEqual(parsed.list, ["a@x.com", "bad"]);
  assert.deepEqual(parsed.invalid, ["bad"]);
  assert.deepEqual(blockedRecipients(["a@issi.com", "b@x.com"], ["issi.com"]), ["b@x.com"]);
  assert.ok(mailtoLink(["a@x.com"], "Hi there", "Body").startsWith("mailto:a%40x.com?subject=Hi%20there"));
});
