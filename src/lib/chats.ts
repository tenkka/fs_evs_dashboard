"use client";

import { useEffect, useState } from "react";
import {
  setDoc,
  collection,
  deleteDoc,
  doc,
  getDocs,
  increment,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type FirestoreError,
} from "firebase/firestore";
import { db } from "./firebase";
import { NEW_COLLECTIONS } from "./assistant/firebaseSafety";
import type { AttachmentRef, ContentBlock } from "./assistant/types";

// Per-user Assistant chat history (T1). Writes go ONLY to assistantChats/{chatId} and its messages
// subcollection (NEW_COLLECTIONS.chats); the security rules make each chat readable by its owner only.

export type TitleSource = "placeholder" | "llm" | "user";

export type ChatSummary = {
  id: string;
  ownerUid: string;
  title: string;
  titleSource: TitleSource;
  createdAt: Date;
  updatedAt: Date;
  lastMessagePreview: string;
  messageCount: number;
};

export type MessageDisplay = { text: string; attachments: AttachmentRef[] };

export type ChatMessageDoc = {
  id: string;
  seq: number;
  role: "user" | "assistant";
  apiContent: string;
  display: MessageDisplay | null;
  createdAt: Date;
};

export type NewChatMessage = { role: "user" | "assistant"; content: ContentBlock[]; display: MessageDisplay | null };

/** Firestore's hard limit is 1 MiB per document; stay well under it so the batch never fails half-way. */
const MAX_API_CONTENT_CHARS = 900_000;
const BATCH_LIMIT = 400;

// A pending serverTimestamp() reads back as null on the local snapshot — show "now" until it lands.
function toDate(ts: { toDate?: () => Date } | null | undefined): Date {
  return ts?.toDate?.() ?? new Date();
}

function requireDb() {
  if (!db) throw new Error("Firestore isn't configured.");
  return db;
}

function chatFromData(id: string, data: DocumentData): ChatSummary {
  return {
    id,
    ownerUid: data.ownerUid ?? "",
    title: data.title || "New chat",
    titleSource: data.titleSource ?? "placeholder",
    createdAt: toDate(data.createdAt),
    updatedAt: toDate(data.updatedAt),
    lastMessagePreview: data.lastMessagePreview ?? "",
    messageCount: data.messageCount ?? 0,
  };
}

function messageFromData(id: string, data: DocumentData): ChatMessageDoc {
  const display = data.display as { text?: unknown; attachments?: unknown } | null | undefined;
  return {
    id,
    seq: typeof data.seq === "number" ? data.seq : 0,
    role: data.role === "assistant" ? "assistant" : "user",
    apiContent: typeof data.apiContent === "string" ? data.apiContent : "[]",
    display: display
      ? {
          text: typeof display.text === "string" ? display.text : "",
          attachments: Array.isArray(display.attachments) ? (display.attachments as AttachmentRef[]) : [],
        }
      : null,
    createdAt: toDate(data.createdAt),
  };
}

export function placeholderTitle(firstText: string): string {
  const t = firstText.replace(/\s+/g, " ").trim();
  if (!t) return "New chat";
  return t.length > 50 ? `${t.slice(0, 50)}…` : t;
}

type ChatsState = { uid: string; chats: ChatSummary[] } | { uid: string; error: string };

/** The signed-in user's own chats, newest first (sorted here — no composite index needed). */
export function useChats(uid: string): { chats: ChatSummary[] | null; error: string | null } {
  const [state, setState] = useState<ChatsState | null>(null);

  useEffect(() => {
    if (!db || !uid) return;
    return onSnapshot(
      query(collection(db, NEW_COLLECTIONS.chats), where("ownerUid", "==", uid)),
      (snap) => {
        const chats = snap.docs
          .map((d) => chatFromData(d.id, d.data({ serverTimestamps: "estimate" })))
          .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
        setState({ uid, chats });
      },
      (err: FirestoreError) => setState({ uid, error: err.code })
    );
  }, [uid]);

  const current = state?.uid === uid ? state : null;
  return {
    chats: current && "chats" in current ? current.chats : null,
    error: current && "error" in current ? current.error : null,
  };
}

type MessagesState = {
  chatId: string;
  chat: ChatSummary | null;
  chatLoaded: boolean;
  notFound: boolean;
  messages: ChatMessageDoc[] | null;
  error: string | null;
};

// Last known state per chat, for this browser tab only. A freshly mounted ChatView (e.g. the
// /assistant/<id> page right after a new chat's first message) renders from this immediately instead of
// flashing a spinner while its own subscription spins up. The subscription still replaces it at once.
const messagesCache = new Map<string, MessagesState>();

/** Live chat doc + its messages ordered by seq. State is tagged with chatId so a stale chat never shows. */
export function useChatMessages(chatId: string | null): {
  chat: ChatSummary | null;
  messages: ChatMessageDoc[] | null;
  notFound: boolean;
  error: string | null;
} {
  const [state, setState] = useState<MessagesState | null>(() => (chatId ? (messagesCache.get(chatId) ?? null) : null));

  useEffect(() => {
    if (!db || !chatId) return;
    const base: MessagesState = messagesCache.get(chatId) ?? {
      chatId,
      chat: null,
      chatLoaded: false,
      notFound: false,
      messages: null,
      error: null,
    };
    const patch = (p: Partial<MessagesState>) =>
      setState((prev) => {
        const next = { ...(prev?.chatId === chatId ? prev : base), ...p };
        if (next.notFound || next.error) messagesCache.delete(chatId);
        else messagesCache.set(chatId, next);
        return next;
      });

    const unsubChat = onSnapshot(
      doc(db, NEW_COLLECTIONS.chats, chatId),
      (snap) => {
        if (!snap.exists()) patch({ chat: null, chatLoaded: true, notFound: true });
        else patch({ chat: chatFromData(snap.id, snap.data({ serverTimestamps: "estimate" })), chatLoaded: true, notFound: false });
      },
      // The rules deny reading a chat that isn't yours — or no longer exists — so both mean "not found".
      () => patch({ chat: null, chatLoaded: true, notFound: true })
    );
    const unsubMessages = onSnapshot(
      query(collection(db, NEW_COLLECTIONS.chats, chatId, "messages"), orderBy("seq", "asc")),
      (snap) => patch({ messages: snap.docs.map((d) => messageFromData(d.id, d.data({ serverTimestamps: "estimate" }))) }),
      (err: FirestoreError) =>
        err.code === "permission-denied" ? patch({ messages: [], notFound: true }) : patch({ error: err.code, messages: [] })
    );
    return () => {
      unsubChat();
      unsubMessages();
    };
  }, [chatId]);

  const current = chatId && state?.chatId === chatId ? state : null;
  return {
    chat: current?.chat ?? null,
    messages: current ? current.messages : null,
    notFound: current?.notFound ?? false,
    error: current?.error ?? null,
  };
}

/** One-time read used by the run controller (the subscription may not have loaded yet). */
export async function loadChatMessages(chatId: string): Promise<ChatMessageDoc[]> {
  const fdb = requireDb();
  const snap = await getDocs(query(collection(fdb, NEW_COLLECTIONS.chats, chatId, "messages"), orderBy("seq", "asc")));
  return snap.docs.map((d) => messageFromData(d.id, d.data({ serverTimestamps: "estimate" })));
}

/** A new chat id, known before anything is written — so a send that fails or is stopped while the
 * create is still in flight can always clean the chat up. */
export function reserveChatId(): string {
  return doc(collection(requireDb(), NEW_COLLECTIONS.chats)).id;
}

export async function createChat(uid: string, firstText: string, chatId: string = reserveChatId()): Promise<string> {
  const fdb = requireDb();
  await setDoc(doc(fdb, NEW_COLLECTIONS.chats, chatId), {
    ownerUid: uid,
    title: placeholderTitle(firstText),
    titleSource: "placeholder",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    lastMessagePreview: "",
    messageCount: 0,
  });
  return chatId;
}

/** Appends messages (seq = startSeq + i) and bumps the chat summary — all in one batch, so a tool
 * round (tool_use + tool_result) is saved together or not at all. */
export async function appendMessages(
  chatId: string,
  startSeq: number,
  msgs: NewChatMessage[],
  /** Called with the new message doc ids BEFORE the commit. Firestore shows a local write in onSnapshot
   * right away but only resolves commit() after the server confirms, so the UI uses these ids to swap its
   * live bubble for the saved one at the exact moment the saved one appears. */
  onPrepared?: (ids: string[]) => void
): Promise<void> {
  const fdb = requireDb();
  const prepared = msgs.map((m) => ({ ...m, apiContent: JSON.stringify(m.content) }));
  if (prepared.some((m) => m.apiContent.length > MAX_API_CONTENT_CHARS)) {
    throw new Error("This message is too large to save");
  }
  const batch = writeBatch(fdb);
  const messagesCol = collection(fdb, NEW_COLLECTIONS.chats, chatId, "messages");
  const refs = prepared.map(() => doc(messagesCol));
  onPrepared?.(refs.map((r) => r.id));
  prepared.forEach((m, i) => {
    batch.set(refs[i], {
      seq: startSeq + i,
      role: m.role,
      apiContent: m.apiContent,
      display: m.display ? { text: m.display.text, attachments: m.display.attachments.map(cleanAttachment) } : null,
      createdAt: serverTimestamp(),
    });
  });
  const lastText = [...prepared].reverse().find((m) => m.display?.text?.trim())?.display?.text.trim();
  batch.update(doc(fdb, NEW_COLLECTIONS.chats, chatId), {
    updatedAt: serverTimestamp(),
    messageCount: increment(prepared.length),
    ...(lastText ? { lastMessagePreview: lastText.replace(/\s+/g, " ").slice(0, 120) } : {}),
  });
  await batch.commit();
}

// Firestore rejects `undefined` fields — copy only the known keys.
function cleanAttachment(a: AttachmentRef): AttachmentRef {
  return { fileId: a.fileId, name: a.name, contentType: a.contentType, sizeBytes: a.sizeBytes, storagePath: a.storagePath };
}

/** "llm" only replaces a placeholder (never a user's rename); "user" always wins. */
export async function setChatTitle(chatId: string, title: string, source: "llm" | "user"): Promise<void> {
  const fdb = requireDb();
  const clean = title.trim().slice(0, 80);
  if (!clean) throw new Error("Title can't be empty.");
  const ref = doc(fdb, NEW_COLLECTIONS.chats, chatId);
  if (source === "user") {
    await updateDoc(ref, { title: clean, titleSource: "user" });
    return;
  }
  await runTransaction(fdb, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists() || snap.data().titleSource !== "placeholder") return;
    tx.update(ref, { title: clean, titleSource: "llm" });
  });
}

/** Deletes the messages (in batches), then the chat. Files are NOT deleted — they stay in the File Manager. */
export async function deleteChat(chatId: string): Promise<void> {
  const fdb = requireDb();
  const messagesCol = collection(fdb, NEW_COLLECTIONS.chats, chatId, "messages");
  for (;;) {
    const snap = await getDocs(query(messagesCol, limit(BATCH_LIMIT)));
    if (snap.empty) break;
    const batch = writeBatch(fdb);
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
    if (snap.size < BATCH_LIMIT) break;
  }
  await deleteDoc(doc(fdb, NEW_COLLECTIONS.chats, chatId));
  messagesCache.delete(chatId);
}
