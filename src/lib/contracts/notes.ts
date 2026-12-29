import { Timestamp } from "firebase/firestore";
import { z } from "zod";
import { isValidISODate } from "./dates";
import type { ContractRecord } from "./transactions";
import { agreementChain, documentKind, effective } from "./versions";

export const NOTE_MAX_CHARS = 10_000;
export const TASK_MAX_PARTICIPANTS = 10;
export const TASK_MAX_DOCUMENTS = 10;
export const TASK_TITLE_MAX = 150;
export const PREVIEW_MAX = 160;
export const MAIL_MAX_RECIPIENTS = 10;

const timestamp = z.instanceof(Timestamp).transform((value) => value.toDate());
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const name = z.string().max(200);
const date = z.string().refine(isValidISODate).nullable();

export const noteBody = z.string().max(NOTE_MAX_CHARS, `Notes are limited to ${NOTE_MAX_CHARS.toLocaleString("en-US")} characters.`);

export const noteDocument = z.object({
  authorUid: id,
  authorName: name,
  body: noteBody,
  revision: z.int().positive(),
  createdAt: timestamp,
  updatedAt: timestamp,
});
export type ContractNote = z.output<typeof noteDocument>;
export type StoredNote = ContractNote & { contractId: string };

export const pointStatuses = ["supported", "conflicts", "not_in_contract", "action"] as const;
export type PointStatus = typeof pointStatuses[number];
export const statusLabels: Record<PointStatus, string> = {
  supported: "Supported", conflicts: "Conflicts", not_in_contract: "Not in contract", action: "Action",
};

export const summaryContent = z.object({
  contractSummary: z.string().max(8000),
  admins: z.array(z.object({
    authorUid: id,
    authorName: name,
    points: z.array(z.object({
      note: z.string().max(2000),
      contractCheck: z.string().max(2000),
      status: z.enum(pointStatuses),
      source: z.object({ contractId: id, page: z.int().positive().nullable() }).nullable(),
    })).max(30),
  })).max(50),
  documentsUsed: z.array(z.object({ contractId: id, label: z.string().max(200), fullPdf: z.boolean() })).max(50),
  inputsKey: z.string().max(100),
  includesRevenue: z.boolean(),
  model: z.string().max(100),
});
export type NoteSummaryContent = z.output<typeof summaryContent>;

export const summaryDocument = summaryContent.extend({
  generatedByUid: id,
  generatedByName: name,
  generatedAt: timestamp,
});
export type NoteSummary = z.output<typeof summaryDocument>;

export const taskDocumentRef = z.object({
  contractId: id,
  label: z.string().max(200),
  effectiveDate: date,
  viewerPath: z.string().max(500),
});
export type TaskDocument = z.output<typeof taskDocumentRef>;

const participant = z.object({
  name,
  addedAt: timestamp,
  addedByUid: id,
  lastReadAt: timestamp.nullable(),
  finishedAt: timestamp.nullable(),
});

export const taskDocument = z.object({
  contractId: id,
  contractTitle: z.string().max(300),
  title: z.string().min(1).max(TASK_TITLE_MAX),
  source: z.enum(["note", "summary"]),
  createdByUid: id,
  createdByName: name,
  participantUids: z.array(id).min(1).max(TASK_MAX_PARTICIPANTS),
  participants: z.record(z.string(), participant),
  documents: z.array(taskDocumentRef).max(TASK_MAX_DOCUMENTS),
  dueDate: date,
  status: z.enum(["open", "closed"]),
  lastMessageAt: timestamp,
  lastMessageByUid: id,
  lastMessagePreview: z.string().max(PREVIEW_MAX),
  createdAt: timestamp,
  closedAt: timestamp.nullable(),
});
export type ContractTask = z.output<typeof taskDocument>;
export type TaskRecord = ContractTask & { id: string };

export const messageKinds = ["message", "participant_added", "participant_removed", "closed", "reopened"] as const;
export const messageDocument = z.object({
  kind: z.enum(messageKinds),
  authorUid: id,
  authorName: name,
  body: noteBody,
  createdAt: timestamp,
});
export type TaskMessage = z.output<typeof messageDocument>;

export const accessDocument = z.object({
  contractId: id,
  uid: id,
  viewerFile: z.string().regex(/^[^/]+$/),
  taskIds: z.array(id).min(1),
});
export type ContractTaskAccess = z.output<typeof accessDocument>;

/** Confirmed documents of the agreement, oldest first. Notes follow this chain. */
export function notesChain<T extends ContractRecord>(docs: T[], anchor: T): T[] {
  const all = docs.some((d) => d.id === anchor.id) ? docs : [...docs, anchor];
  return agreementChain(all, anchor)
    .filter((d) => d.id === anchor.id || (d.confirmedTerms && !d.deleting && !d.uploadPending))
    .sort((a, b) => (effective(a) ?? "").localeCompare(effective(b) ?? "") || a.uploadedAt.getTime() - b.uploadedAt.getTime()
      || a.id.localeCompare(b.id));
}

export function documentLabel(c: ContractRecord) {
  const when = effective(c);
  return when ? `${documentKind(c)} · ${when}` : documentKind(c);
}

/**
 * One notepad per admin. If two agreements were later linked and the same admin
 * wrote on both, the newest note is kept as the one to edit and the others are
 * folded into its text.
 */
export function mergeNotes(notes: StoredNote[]) {
  const byAuthor = new Map<string, StoredNote[]>();
  for (const note of notes) byAuthor.set(note.authorUid, [...(byAuthor.get(note.authorUid) ?? []), note]);
  return [...byAuthor.values()].map((group) => {
    const sorted = [...group].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || a.contractId.localeCompare(b.contractId));
    const [primary, ...duplicates] = sorted;
    const body = [primary, ...duplicates].map((n) => n.body).filter((text) => text.trim()).join("\n\n");
    return { ...primary, body, duplicates };
  }).sort((a, b) => a.authorName.localeCompare(b.authorName) || a.authorUid.localeCompare(b.authorUid));
}
export type MergedNote = ReturnType<typeof mergeNotes>[number];

export const hasText = (note: { body: string } | null | undefined) => !!note?.body.trim();

export function sourceLabel(source: { contractId: string; page: number | null } | null, docs: NoteSummaryContent["documentsUsed"]) {
  if (!source) return "";
  const label = docs.find((d) => d.contractId === source.contractId)?.label ?? "Contract";
  return source.page ? `${label}, p. ${source.page}` : label;
}

export function summaryText(summary: NoteSummaryContent) {
  const lines = ["Summary of Contract:", summary.contractSummary.trim()];
  for (const admin of summary.admins) {
    lines.push("", `Admin (${admin.authorName}):`, "Notes on it:");
    for (const point of admin.points) {
      const where = sourceLabel(point.source, summary.documentsUsed);
      lines.push(`• Note: ${point.note}`, `  Contract: ${point.contractCheck}${where ? ` (${where})` : ""}`,
        `  Status: ${statusLabels[point.status]}`);
    }
  }
  return lines.join("\n");
}

export function preview(body: string) {
  const flat = body.replace(/\s+/g, " ").trim();
  return flat.length > PREVIEW_MAX ? `${flat.slice(0, PREVIEW_MAX - 1)}…` : flat;
}

export function taskDocuments(chain: ContractRecord[]): TaskDocument[] {
  const usable = chain.filter((c) => c.viewerPath && c.viewerPath.startsWith(`contracts/${c.id}/`));
  // Keep the original agreement and the most recent versions when the chain is long.
  const kept = usable.length > TASK_MAX_DOCUMENTS ? [usable[0], ...usable.slice(-(TASK_MAX_DOCUMENTS - 1))] : usable;
  return kept.map((c) => ({
    contractId: c.id, label: documentKind(c), effectiveDate: effective(c) ?? null, viewerPath: c.viewerPath!,
  }));
}

export const accessId = (contractId: string, uid: string) => `${contractId}_${uid}`;

export function grantAccess(current: ContractTaskAccess | null, doc: TaskDocument, uid: string, taskId: string): ContractTaskAccess {
  const viewerFile = doc.viewerPath.split("/")[2];
  const taskIds = [...new Set([...(current?.taskIds ?? []), taskId])];
  return { contractId: doc.contractId, uid, viewerFile, taskIds };
}

/** Returns null when no open task still needs this grant. */
export function revokeAccess(current: ContractTaskAccess | null, taskId: string): ContractTaskAccess | null {
  if (!current) return null;
  const taskIds = current.taskIds.filter((t) => t !== taskId);
  return taskIds.length ? { ...current, taskIds } : null;
}

type Membership = Pick<ContractTask, "participantUids" | "documents" | "status">;

/** Which (document, user) grants must be added or removed between two task states. */
export function accessChanges(before: Membership | null, after: Membership | null) {
  const pairs = (task: Membership | null) => {
    const map = new Map<string, { doc: TaskDocument; uid: string }>();
    if (task?.status !== "open") return map;
    for (const doc of task.documents) for (const uid of task.participantUids) map.set(accessId(doc.contractId, uid), { doc, uid });
    return map;
  };
  const old = pairs(before);
  const next = pairs(after);
  const grant = [...next].filter(([key, value]) => old.get(key)?.doc.viewerPath !== value.doc.viewerPath).map(([key, value]) => ({ key, ...value }));
  const revoke = [...old].filter(([key]) => !next.has(key)).map(([key, value]) => ({ key, ...value }));
  return { grant, revoke };
}

export function addParticipants<P>(task: { participantUids: string[]; participants: Record<string, P> }, people: { uid: string; entry: P }[]) {
  const participantUids = [...task.participantUids];
  const participants = { ...task.participants };
  const added: string[] = [];
  for (const person of people) {
    if (participantUids.includes(person.uid)) continue;
    participantUids.push(person.uid);
    participants[person.uid] = person.entry;
    added.push(person.uid);
  }
  if (participantUids.length > TASK_MAX_PARTICIPANTS) throw new Error(`A task can have at most ${TASK_MAX_PARTICIPANTS} participants.`);
  return { participantUids, participants, added };
}

export function removeParticipant<P>(task: { createdByUid: string; participantUids: string[]; participants: Record<string, P> }, uid: string) {
  if (uid === task.createdByUid) throw new Error("The person who created the task cannot be removed.");
  if (!task.participantUids.includes(uid)) throw new Error("That person is no longer on this task.");
  const participants = { ...task.participants };
  delete participants[uid];
  return { participantUids: task.participantUids.filter((p) => p !== uid), participants };
}

export function isUnread(task: ContractTask, uid: string) {
  const me = task.participants[uid];
  if (!me || task.status !== "open" || task.lastMessageByUid === uid) return false;
  return !me.lastReadAt || me.lastReadAt.getTime() < task.lastMessageAt.getTime();
}

export const unreadCount = (tasks: ContractTask[], uid: string) => tasks.filter((t) => isUnread(t, uid)).length;

export type TaskFilter = "assigned" | "created" | "closed";
export function filterTasks<T extends ContractTask>(tasks: T[], uid: string, filter: TaskFilter) {
  return tasks.filter((t) => filter === "closed" ? t.status === "closed"
    : t.status === "open" && (filter === "created" ? t.createdByUid === uid : t.participantUids.includes(uid)))
    .sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime());
}

export const emailAddress = z.email().max(254);
export function parseRecipients(raw: string) {
  const list = [...new Set(raw.split(/[\s,;]+/).map((v) => v.trim().toLowerCase()).filter(Boolean))];
  const invalid = list.filter((v) => !emailAddress.safeParse(v).success);
  return { list, invalid, tooMany: list.length > MAIL_MAX_RECIPIENTS };
}

export function mailtoLink(to: string[], subject: string, body: string) {
  const limit = 1800;
  const text = body.length > limit ? `${body.slice(0, limit)}\n\n[Shortened. Paste the rest or attach the PDF.]` : body;
  return `mailto:${to.map(encodeURIComponent).join(",")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
}
