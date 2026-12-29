"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { onAuthStateChanged } from "firebase/auth";
import {
  collection, doc, FieldPath, getDocs, onSnapshot, orderBy, query, runTransaction, serverTimestamp, updateDoc, where,
  type DocumentData, type Firestore, type Transaction,
} from "firebase/firestore";
import type { Persona } from "../auth";
import { auth, db } from "../firebase";
import { useAuthedUser } from "../UserContext";
import { isValidISODate } from "./dates";
import { CONTRACT_COLLECTIONS as C } from "./firebaseSafety";
import {
  accessChanges, accessDocument, addParticipants, grantAccess, messageDocument, NOTE_MAX_CHARS, preview, removeParticipant,
  revokeAccess, TASK_MAX_DOCUMENTS, TASK_TITLE_MAX, taskDocument, unreadCount, type ContractTask, type TaskDocument,
  type TaskMessage, type TaskRecord,
} from "./notes";
import { historyEvent, historyRef, liveContract, NotesError, signedIn } from "./notesStore";

const taskRef = (firestore: Firestore, id: string) => doc(firestore, C.tasks, id);
const messagesOf = (firestore: Firestore, id: string) => collection(taskRef(firestore, id), C.messages);
const accessRef = (firestore: Firestore, key: string) => doc(firestore, C.taskAccess, key);
const nameOf = (p: Persona) => (p.name || p.email || "User").slice(0, 200);

function message(actor: Persona, kind: TaskMessage["kind"], body: string) {
  return { kind, authorUid: actor.id, authorName: nameOf(actor), body, createdAt: serverTimestamp() };
}
function lastMessage(actor: Persona, body: string) {
  return { lastMessageAt: serverTimestamp(), lastMessageByUid: actor.id, lastMessagePreview: preview(body) };
}
function entry(actor: Persona, person: Persona, read = false) {
  return { name: nameOf(person), addedAt: serverTimestamp(), addedByUid: actor.id, lastReadAt: read ? serverTimestamp() : null, finishedAt: null };
}
function cleanBody(body: string) {
  const text = body.trim();
  if (!text) throw new NotesError("Write a message first.");
  if (text.length > NOTE_MAX_CHARS) throw new NotesError("The message is too long.");
  return text;
}
function wrap<T>(fn: () => T): T {
  try { return fn(); } catch (error) { throw new NotesError(error instanceof Error ? error.message : "Invalid change."); }
}

type Membership = Pick<ContractTask, "participantUids" | "documents" | "status">;

/** Reads the affected grants. Call before any write in the transaction, then run the returned function. */
async function planAccess(tx: Transaction, firestore: Firestore, taskId: string, before: Membership | null, after: Membership | null) {
  const { grant, revoke } = accessChanges(before, after);
  const keys = [...grant, ...revoke].map((g) => g.key);
  const snaps = await Promise.all(keys.map((key) => tx.get(accessRef(firestore, key))));
  const current = new Map(snaps.map((snap, i) => [keys[i], snap.exists() ? accessDocument.parse(snap.data()) : null]));
  return () => {
    for (const g of grant) tx.set(accessRef(firestore, g.key), grantAccess(current.get(g.key) ?? null, g.doc, g.uid, taskId));
    for (const r of revoke) {
      const existing = current.get(r.key);
      if (!existing) continue;
      const next = revokeAccess(existing, taskId);
      if (next) tx.set(accessRef(firestore, r.key), next);
      else tx.delete(accessRef(firestore, r.key));
    }
  };
}

async function readTask(tx: Transaction, firestore: Firestore, id: string) {
  const snap = await tx.get(taskRef(firestore, id));
  if (!snap.exists()) throw new NotesError("This task no longer exists.");
  const raw = snap.data();
  return { raw, task: taskDocument.parse(raw) };
}

export async function createTask(actor: Persona, input: {
  contractId: string; contractTitle: string; title: string; source: ContractTask["source"];
  assignees: Persona[]; body: string; dueDate: string | null; documents: TaskDocument[];
}) {
  const firestore = signedIn(actor);
  const title = input.title.trim();
  if (!title || title.length > TASK_TITLE_MAX) throw new NotesError("Enter a title.");
  const body = cleanBody(input.body);
  if (input.dueDate && !isValidISODate(input.dueDate)) throw new NotesError("Enter a valid due date.");
  const assignees = input.assignees.filter((p) => p.id !== actor.id);
  if (!assignees.length) throw new NotesError("Choose at least one person.");
  const { participantUids, participants } = wrap(() => addParticipants<DocumentData>(
    { participantUids: [actor.id], participants: { [actor.id]: entry(actor, actor, true) } },
    assignees.map((p) => ({ uid: p.id, entry: entry(actor, p) })),
  ));
  const documents = input.documents.slice(0, TASK_MAX_DOCUMENTS);
  const ref = doc(collection(firestore, C.tasks));
  await runTransaction(firestore, async (tx) => {
    await liveContract(tx, firestore, input.contractId);
    const apply = await planAccess(tx, firestore, ref.id, null, { participantUids, documents, status: "open" });
    tx.set(ref, {
      contractId: input.contractId, contractTitle: input.contractTitle.slice(0, 300), title, source: input.source,
      createdByUid: actor.id, createdByName: nameOf(actor), participantUids, participants, documents,
      dueDate: input.dueDate || null, status: "open", ...lastMessage(actor, body), createdAt: serverTimestamp(), closedAt: null,
    });
    tx.set(doc(messagesOf(firestore, ref.id)), message(actor, "message", body));
    apply();
    tx.set(historyRef(firestore, input.contractId), historyEvent(actor, "task_assigned", assignees.map(nameOf).join(", ")));
  });
  return ref.id;
}

export async function sendMessage(actor: Persona, id: string, text: string) {
  const firestore = signedIn(actor, false);
  const body = cleanBody(text);
  await runTransaction(firestore, async (tx) => {
    const { task } = await readTask(tx, firestore, id);
    if (task.status !== "open") throw new NotesError("This task is closed.");
    if (!task.participantUids.includes(actor.id)) throw new NotesError("Join this task before replying.");
    tx.set(doc(messagesOf(firestore, id)), message(actor, "message", body));
    tx.update(taskRef(firestore, id), new FieldPath("participants", actor.id, "lastReadAt"), serverTimestamp(),
      "lastMessageAt", serverTimestamp(), "lastMessageByUid", actor.id, "lastMessagePreview", preview(body));
  });
}

export async function markRead(actor: Persona, id: string) {
  const firestore = signedIn(actor, false);
  await updateDoc(taskRef(firestore, id), new FieldPath("participants", actor.id, "lastReadAt"), serverTimestamp());
}

export async function setFinished(actor: Persona, id: string, finished: boolean) {
  const firestore = signedIn(actor, false);
  await updateDoc(taskRef(firestore, id), new FieldPath("participants", actor.id, "finishedAt"), finished ? serverTimestamp() : null);
}

export async function addTaskParticipants(actor: Persona, id: string, people: Persona[]) {
  const firestore = signedIn(actor);
  await runTransaction(firestore, async (tx) => {
    const { raw, task } = await readTask(tx, firestore, id);
    if (task.status !== "open") throw new NotesError("Reopen this task before adding people.");
    await liveContract(tx, firestore, task.contractId);
    const next = wrap(() => addParticipants<DocumentData>(
      { participantUids: task.participantUids, participants: raw.participants },
      people.map((p) => ({ uid: p.id, entry: entry(actor, p, p.id === actor.id) })),
    ));
    if (!next.added.length) return;
    const names = people.filter((p) => next.added.includes(p.id)).map(nameOf).join(", ");
    const body = `${nameOf(actor)} added ${names}`;
    const apply = await planAccess(tx, firestore, id, task, { ...task, participantUids: next.participantUids });
    tx.update(taskRef(firestore, id), { participantUids: next.participantUids, participants: next.participants, ...lastMessage(actor, body) });
    tx.set(doc(messagesOf(firestore, id)), message(actor, "participant_added", body));
    apply();
    tx.set(historyRef(firestore, task.contractId), historyEvent(actor, "task_participant_added", names));
  });
}

export async function removeTaskParticipant(actor: Persona, id: string, uid: string) {
  const firestore = signedIn(actor);
  await runTransaction(firestore, async (tx) => {
    const { raw, task } = await readTask(tx, firestore, id);
    await liveContract(tx, firestore, task.contractId);
    const next = wrap(() => removeParticipant<DocumentData>(
      { createdByUid: task.createdByUid, participantUids: task.participantUids, participants: raw.participants }, uid));
    const who = task.participants[uid]?.name ?? "a participant";
    const body = `${nameOf(actor)} removed ${who}`;
    const apply = await planAccess(tx, firestore, id, task, { ...task, participantUids: next.participantUids });
    tx.update(taskRef(firestore, id), { ...next, ...lastMessage(actor, body) });
    tx.set(doc(messagesOf(firestore, id)), message(actor, "participant_removed", body));
    apply();
    tx.set(historyRef(firestore, task.contractId), historyEvent(actor, "task_participant_removed", who));
  });
}

export async function setTaskStatus(actor: Persona, id: string, status: ContractTask["status"]) {
  const firestore = signedIn(actor);
  await runTransaction(firestore, async (tx) => {
    const { task } = await readTask(tx, firestore, id);
    if (task.status === status) return;
    await liveContract(tx, firestore, task.contractId);
    const closing = status === "closed";
    const body = `${nameOf(actor)} ${closing ? "closed" : "reopened"} this task`;
    const apply = await planAccess(tx, firestore, id, task, { ...task, status });
    tx.update(taskRef(firestore, id), { status, closedAt: closing ? serverTimestamp() : null, ...lastMessage(actor, body) });
    tx.set(doc(messagesOf(firestore, id)), message(actor, closing ? "closed" : "reopened", body));
    apply();
    if (closing) tx.set(historyRef(firestore, task.contractId), historyEvent(actor, "task_closed"));
  });
}

export async function refreshTaskDocuments(actor: Persona, id: string, documents: TaskDocument[]) {
  const firestore = signedIn(actor);
  await runTransaction(firestore, async (tx) => {
    const { task } = await readTask(tx, firestore, id);
    await liveContract(tx, firestore, task.contractId);
    const next = documents.slice(0, TASK_MAX_DOCUMENTS);
    const apply = await planAccess(tx, firestore, id, task, { ...task, documents: next });
    tx.update(taskRef(firestore, id), { documents: next });
    apply();
  });
}

function parseTasks(docs: { id: string; data: (o: { serverTimestamps: "estimate" }) => DocumentData }[]) {
  return docs.flatMap((d) => {
    const parsed = taskDocument.safeParse(d.data({ serverTimestamps: "estimate" }));
    return parsed.success ? [{ ...parsed.data, id: d.id }] : [];
  });
}

type Store = { uid: string | null; tasks: TaskRecord[] | null; error: string | null };
const empty: Store = { uid: null, tasks: null, error: null };
let state = empty;
const subscribers = new Set<() => void>();
let stop: (() => void) | undefined;
function publish(next: Store) {
  state = next;
  subscribers.forEach((notify) => notify());
}

function subscribe(uid: string, notify: () => void) {
  if (!auth || !db || auth.currentUser?.uid !== uid) return () => {};
  if (state.uid !== uid) {
    stop?.();
    publish({ ...empty, uid });
    const off = onSnapshot(query(collection(db, C.tasks), where("participantUids", "array-contains", uid)),
      { includeMetadataChanges: true }, (snap) => {
        if (state.uid !== uid || auth?.currentUser?.uid !== uid) return;
        if (snap.metadata.fromCache && !state.tasks) return;
        publish({ uid, tasks: parseTasks(snap.docs), error: null });
      }, (error) => {
        if (state.uid !== uid) return;
        publish({ uid, tasks: null, error: error.code === "permission-denied"
          ? "Tasks are not available yet. The contract notes rules need to be published." : "Could not load tasks. Check your connection." });
      });
    const unwatch = onAuthStateChanged(auth, (user) => {
      if (state.uid === uid && user?.uid !== uid) { off(); publish(empty); }
    });
    stop = () => { off(); unwatch(); };
  }
  subscribers.add(notify);
  return () => {
    subscribers.delete(notify);
    if (!subscribers.size) { stop?.(); stop = undefined; state = empty; }
  };
}

export function useMyTasks() {
  const uid = useAuthedUser().persona.id;
  const sub = useCallback((notify: () => void) => subscribe(uid, notify), [uid]);
  return useSyncExternalStore(sub, () => state.uid === uid ? state : empty, () => empty);
}

export function useUnreadTaskCount() {
  const uid = useAuthedUser().persona.id;
  return unreadCount(useMyTasks().tasks ?? [], uid);
}

/** Admin view of every task on an agreement. */
export function useContractTasks(chainIds: string[]) {
  const key = chainIds.slice(0, 30).join(",");
  const [result, setResult] = useState<{ key: string; tasks: TaskRecord[] } | null>(null);
  useEffect(() => {
    if (!db || !key) return;
    return onSnapshot(query(collection(db, C.tasks), where("contractId", "in", key.split(","))), (snap) => {
      setResult({ key, tasks: parseTasks(snap.docs).sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime()) });
    }, () => setResult({ key, tasks: [] }));
  }, [key]);
  return result?.key === key ? result.tasks : null;
}

export function useTask(id: string) {
  const uid = useAuthedUser().persona.id;
  const key = `${uid}:${id}`;
  const [result, setResult] = useState<{ key: string; task: TaskRecord | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!db || !id) return;
    const missing = "This task was not found or you no longer have access to it.";
    return onSnapshot(taskRef(db, id), { includeMetadataChanges: true }, (snap) => {
      if (snap.metadata.fromCache) return;
      const parsed = snap.exists() ? taskDocument.safeParse(snap.data({ serverTimestamps: "estimate" })) : null;
      setResult(parsed?.success ? { key, task: { ...parsed.data, id }, error: null } : { key, task: null, error: missing });
    }, () => setResult({ key, task: null, error: missing }));
  }, [id, key]);
  return result?.key === key ? result : null;
}

export function useTaskMessages(id: string, enabled: boolean) {
  const uid = useAuthedUser().persona.id;
  const key = `${uid}:${id}`;
  const [result, setResult] = useState<{ key: string; messages: (TaskMessage & { id: string })[] } | null>(null);
  useEffect(() => {
    if (!db || !enabled) return;
    return onSnapshot(query(messagesOf(db, id), orderBy("createdAt", "asc")), (snap) => {
      setResult({ key, messages: snap.docs.flatMap((d) => {
        const parsed = messageDocument.safeParse(d.data({ serverTimestamps: "estimate" }));
        return parsed.success ? [{ ...parsed.data, id: d.id }] : [];
      }) });
    }, () => setResult({ key, messages: [] }));
  }, [id, key, enabled]);
  return enabled && result?.key === key ? result.messages : null;
}

/** Removes one task with its messages and grants. Used while its contract is being deleted. */
export async function purgeTask(firestore: Firestore, id: string) {
  const messages = [...(await getDocs(messagesOf(firestore, id))).docs];
  while (messages.length) {
    const chunk = messages.splice(0, 400);
    await runTransaction(firestore, async (tx) => { for (const m of chunk) tx.delete(m.ref); });
  }
  await runTransaction(firestore, async (tx) => {
    const snap = await tx.get(taskRef(firestore, id));
    if (!snap.exists()) return;
    const data = snap.data();
    const apply = await planAccess(tx, firestore, id, {
      participantUids: data.participantUids ?? [], documents: data.documents ?? [], status: "open",
    }, null);
    apply();
    tx.delete(snap.ref);
  });
}
