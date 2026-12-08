"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useAuthedUser } from "@/lib/UserContext";
import { authedFetch } from "@/lib/authedFetch";
import {
  appendMessages,
  createChat,
  deleteChat,
  loadChatMessages,
  reserveChatId,
  setChatTitle,
  type NewChatMessage,
} from "@/lib/chats";
import {
  formatBytes,
  loadMyFiles,
  setFilesChat,
  toAttachmentRef,
  useMyFiles,
  type ManagedFile,
} from "@/lib/fileManager";
import { buildApiHistory, sanitizeHistory } from "@/lib/assistant/history";
import { readSse } from "@/lib/assistant/sse";
import { kindLabelFor } from "@/lib/assistant/fileTypes";
import type { ApiMessage, AssistantDashboardData, AttachmentRef, ContentBlock } from "@/lib/assistant/types";
import { initialStepLabel, runTool, type ToolContext } from "./runTool";
import { WRITING_REPORT_LABEL } from "./toolLabels";

// The ONLY agent loop (one run at a time). It lives in the assistant layout, so it survives the
// router.replace("/assistant" → "/assistant/<id>") after the first message. Kept in one module so it
// can move server-side later without touching the UI.

/** run.chatId while a brand-new chat is being created; ChatView(chatId=null) matches it. */
export const NEW_CHAT = "__new__";
const MAX_TOOL_ROUNDS = 8;

export type RunStep = { id: string; label: string; state: "running" | "done" | "error" };
export type RunPhase = "thinking" | "writing" | "tool" | "generating_file" | "saving_file";
export type RunState = {
  chatId: string;
  phase: RunPhase;
  statusLabel: string;
  /** Text streamed in the CURRENT round only (cleared once that round is saved). */
  liveText: string;
  /** Tool steps of the current user turn (not persisted). */
  steps: RunStep[];
  /** The message just sent, shown at once — until its saved doc (userMsgId) arrives through onSnapshot. */
  pendingUser: { text: string; attachments: AttachmentRef[] } | null;
  userMsgId: string | null;
  /** Ids of the docs being written for the current round. As soon as one of them is in the chat's
   * messages, the saved copy is on screen, so the live text must go — otherwise it shows twice. */
  savedIds: string[];
  /** True once the round being saved is the final answer (then the whole live bubble goes). */
  finished: boolean;
} | null;

type SendArgs = { chatId: string | null; text: string; attachments: ManagedFile[] };
type SendOpts = {
  /** The user message is in Firestore: the Composer may clear its draft now. */
  onSaved?: () => void;
  /** This send created chat `id`. The view that sent it switches to that id right away, so it keeps
   * showing the run while the URL changes to /assistant/<id> (no flash of the empty new-chat screen). */
  onChatCreated?: (id: string) => void;
};

type AssistantRunContextValue = {
  run: RunState;
  error: { chatId: string; message: string } | null;
  send: (args: SendArgs, opts?: SendOpts) => Promise<void>;
  retry: (chatId: string) => Promise<void>;
  stop: () => void;
  context: AssistantDashboardData | undefined;
};

const AssistantRunContext = createContext<AssistantRunContextValue | null>(null);

export function useAssistantRun(): AssistantRunContextValue {
  const ctx = useContext(AssistantRunContext);
  if (!ctx) throw new Error("useAssistantRun must be used inside AssistantRunProvider");
  return ctx;
}

/** Lets Stop interrupt an await that can't be cancelled itself (Firestore writes wait for the server). */
function untilAborted<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      }
    );
  });
}

function errorMessage(e: unknown): string {
  return e instanceof Error && e.message ? e.message : "Something went wrong.";
}

export function AssistantRunProvider({ context, children }: { context: AssistantDashboardData | undefined; children: ReactNode }) {
  const router = useRouter();
  const { persona } = useAuthedUser();
  const uid = persona.id;
  const { files: myFiles } = useMyFiles(uid);

  const [run, setRun] = useState<RunState>(null);
  const [error, setError] = useState<{ chatId: string; message: string } | null>(null);

  // A synchronous lock: state updates aren't visible until the next render, so a fast double Enter
  // would otherwise start two runs.
  const inFlightRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  // Latest values for the long-running async loop (it must not capture stale props).
  const myFilesRef = useRef(myFiles);
  const contextRef = useRef(context);
  const personaRef = useRef(persona);
  useEffect(() => {
    myFilesRef.current = myFiles;
    contextRef.current = context;
    personaRef.current = persona;
  }, [myFiles, context, persona]);

  // Streamed text is batched into one state update per animation frame instead of one per token.
  const liveTextRef = useRef("");
  const rafRef = useRef<number | null>(null);
  const flushLiveText = useCallback(() => {
    rafRef.current = null;
    const text = liveTextRef.current;
    setRun((r) => (r ? { ...r, liveText: text } : r));
  }, []);
  const appendLiveText = useCallback(
    (delta: string) => {
      liveTextRef.current += delta;
      if (rafRef.current === null) rafRef.current = requestAnimationFrame(flushLiveText);
    },
    [flushLiveText]
  );
  const resetLiveText = useCallback(() => {
    liveTextRef.current = "";
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      // Leaving the assistant stops the run; after an abort nothing more is saved.
      abortRef.current?.abort();
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const patchRun = useCallback((p: Partial<NonNullable<RunState>>) => setRun((r) => (r ? { ...r, ...p } : r)), []);
  /** Adds a step, or updates the one with the same id (a tool_use id) in place. */
  const upsertStep = useCallback(
    (step: RunStep) =>
      setRun((r) => {
        if (!r) return r;
        const i = r.steps.findIndex((s) => s.id === step.id);
        const steps = i === -1 ? [...r.steps, step] : r.steps.map((s, j) => (j === i ? { ...s, ...step } : s));
        return { ...r, steps };
      }),
    []
  );

  /** Anthropic ids of own files that are still live. Never treats "still loading" as "no files" — that would
   * replace every earlier attachment with the "deleted" placeholder. */
  const getLiveFileIds = useCallback(async (): Promise<Set<string>> => {
    const files = myFilesRef.current ?? (await loadMyFiles(uid));
    return new Set(files.filter((f) => f.processing === "ready" && f.anthropicFileId).map((f) => f.anthropicFileId as string));
  }, [uid]);

  const requestTitle = useCallback(async (chatId: string, text: string) => {
    try {
      const res = await authedFetch("/api/assistant/title", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text }),
      });
      if (!res.ok) return;
      const { title } = (await res.json()) as { title?: string };
      if (title) await setChatTitle(chatId, title, "llm");
    } catch {
      /* keep the placeholder title — this must never reject */
    }
  }, []);

  const runLoop = useCallback(
    async (chatId: string, initialHistory: ApiMessage[], startSeq: number, abort: AbortController) => {
      let history = initialHistory;
      let seq = startSeq;
      const toolNames = new Map<string, string>();

      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        const res = await authedFetch("/api/assistant", {
          method: "POST",
          signal: abort.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ history, context: contextRef.current }),
        });
        if (!res.ok || !(res.headers.get("content-type") ?? "").startsWith("text/event-stream")) {
          const json = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(json.error ?? "Something went wrong.");
        }

        let final: { stopReason: string | null; content: ContentBlock[] } | null = null;
        for await (const { event, data } of readSse(res)) {
          const d = data as Record<string, unknown>;
          if (event === "status") {
            if (d.phase === "thinking") patchRun({ phase: "thinking", statusLabel: "Thinking…" });
            else if (d.phase === "writing") patchRun({ phase: "writing", statusLabel: "Generating response…" });
          } else if (event === "text") {
            appendLiveText(String(d.delta ?? ""));
            patchRun({ phase: "writing", statusLabel: "Generating response…" });
          } else if (event === "tool_start") {
            const name = String(d.name ?? "");
            const id = String(d.id ?? "");
            toolNames.set(id, name);
            // The step chip appears now, in its final place in the tool group, and is updated in place
            // (same id) by runTool — it never moves or remounts.
            upsertStep({ id, label: initialStepLabel(name), state: "running" });
            if (name === "generate_file") patchRun({ phase: "generating_file", statusLabel: WRITING_REPORT_LABEL });
            else patchRun({ phase: "tool", statusLabel: "Using a tool…" });
          } else if (event === "tool_progress") {
            if (d.name === "generate_file") {
              const label = `${WRITING_REPORT_LABEL} (${Math.round(Number(d.chars ?? 0) / 1024)} KB)`;
              upsertStep({ id: String(d.id ?? ""), label, state: "running" });
              patchRun({ statusLabel: label });
            }
          } else if (event === "done") {
            final = d as unknown as { stopReason: string | null; content: ContentBlock[] };
          } else if (event === "error") {
            throw new Error(String(d.message ?? "Something went wrong."));
          }
        }
        if (abort.signal.aborted) return;
        if (!final) throw new Error("The connection dropped — try again.");

        const content = final.content;
        const toolUses = content.filter((b) => b.type === "tool_use");
        const assistantText = content
          .filter((b) => b.type === "text")
          .map((b) => String(b.text ?? ""))
          .join("\n\n")
          .trim();

        if (final.stopReason === "refusal") {
          await appendMessages(
            chatId,
            seq,
            [{ role: "assistant", content, display: { text: assistantText || "I can't help with that request.", attachments: [] } }],
            (ids) => patchRun({ savedIds: ids, finished: true })
          );
          return;
        }
        if (final.stopReason === "max_tokens" && toolUses.length) {
          // Nothing saved: a truncated tool input would only fail again.
          throw new Error("The response got too long (the report was cut off). Ask for a shorter report.");
        }

        if (!toolUses.length) {
          // Final answer. The saved doc appears through onSnapshot as soon as Firestore applies the write
          // locally — well before commit() resolves — and ChatView drops the live bubble at that same moment.
          await appendMessages(
            chatId,
            seq,
            [{ role: "assistant", content, display: assistantText ? { text: assistantText, attachments: [] } : null }],
            (ids) => patchRun({ savedIds: ids, finished: true })
          );
          return;
        }

        const toolCtx: ToolContext = {
          chatId,
          persona: personaRef.current,
          context: contextRef.current,
          signal: abort.signal,
          upsertStep,
          setStatus: (phase, statusLabel) => patchRun({ phase, statusLabel }),
        };
        const results = await Promise.all(toolUses.map((tu) => runTool(tu, toolCtx)));
        if (abort.signal.aborted) return; // Stop/unmount during a tool: save nothing for this round

        const generated = results.flatMap((r) => r.attachments);
        const toolResultMsg: ApiMessage = {
          role: "user",
          content: results.map((r) => ({
            type: "tool_result",
            tool_use_id: r.id,
            content: r.content,
            ...(r.isError ? { is_error: true } : {}),
          })),
        };
        const roundMsgs: NewChatMessage[] = [
          {
            role: "assistant",
            content,
            display: assistantText || generated.length ? { text: assistantText, attachments: generated } : null,
          },
          { ...toolResultMsg, display: null },
        ];
        // ChatView hides this round's live text once the saved doc is visible (savedIds); it is reset here.
        await appendMessages(chatId, seq, roundMsgs, (ids) => patchRun({ savedIds: ids }));
        seq += 2;
        history = [...history, { role: "assistant", content }, toolResultMsg];
        resetLiveText();
        patchRun({ liveText: "", savedIds: [], phase: "thinking", statusLabel: "Thinking…" });
      }
      throw new Error("That needed more steps than allowed — try a narrower question.");
    },
    [appendLiveText, patchRun, resetLiveText, upsertStep]
  );

  const send = useCallback(
    async ({ chatId: initialChatId, text: rawText, attachments }: SendArgs, opts?: SendOpts) => {
      if (inFlightRef.current) return;
      let text = rawText.trim();
      if (!text && !attachments.length) return;
      if (attachments.some((a) => !a.anthropicFileId)) {
        setError({ chatId: initialChatId ?? NEW_CHAT, message: "A file isn't ready yet." });
        return;
      }
      if (!text) text = "Please review the attached file(s).";
      // Firestore doesn't fail writes offline — it queues them — so an offline send would hang on
      // "Thinking…" with a half-created chat. Refuse up front; the draft stays in the Composer.
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        setError({ chatId: initialChatId ?? NEW_CHAT, message: "You're offline — check your connection and try again." });
        return;
      }

      inFlightRef.current = true;
      const abort = new AbortController();
      abortRef.current = abort; // Stop works from this moment on
      let chatId = initialChatId;
      let viewKey = chatId ?? NEW_CHAT; // which ChatView shows the run/error right now
      resetLiveText();
      setRun({
        chatId: viewKey,
        phase: "thinking",
        statusLabel: "Thinking…",
        liveText: "",
        steps: [],
        // Show the sent message immediately, before Firestore has it.
        pendingUser: { text, attachments: attachments.map(toAttachmentRef) },
        userMsgId: null,
        savedIds: [],
        finished: false,
      });
      setError(null);
      let createdChatId: string | null = null; // set only if THIS send created the chat
      let userSaved = false;

      try {
        if (chatId === null) {
          // The id is reserved first, so the ghost can be cleaned up even if the create never confirms.
          createdChatId = chatId = reserveChatId();
          await untilAborted(createChat(uid, text, chatId), abort.signal);
        }
        if (attachments.length) await untilAborted(setFilesChat(attachments.map((a) => a.id), chatId), abort.signal);

        const existing = await untilAborted(loadChatMessages(chatId), abort.signal);
        let seq = existing.length;
        const liveIds = await untilAborted(getLiveFileIds(), abort.signal);
        const userContent: ContentBlock[] = [
          ...attachments.map((a) => ({
            type: "document",
            source: { type: "file", file_id: a.anthropicFileId },
            title: a.name,
            context: `File uploaded by the user (${kindLabelFor(a.name, a.contentType)}, ${formatBytes(a.sizeBytes)}).`,
          })),
          { type: "text", text },
        ];
        if (abort.signal.aborted) return; // finally{} removes the empty new chat
        await untilAborted(
          appendMessages(
            chatId,
            seq,
            [{ role: "user", content: userContent, display: { text, attachments: attachments.map(toAttachmentRef) } }],
            (ids) => patchRun({ userMsgId: ids[0] })
          ),
          abort.signal
        );
        seq += 1;
        userSaved = true;
        opts?.onSaved?.();

        if (createdChatId) {
          // Switch the URL only now: the chat has content.
          viewKey = chatId;
          const id = chatId;
          // Same render: the sending view adopts the id AND the run moves to it, so that view never loses
          // the run while the router swaps in the /assistant/<id> page.
          opts?.onChatCreated?.(id);
          setRun((r) => (r ? { ...r, chatId: id } : r));
          router.replace(`/assistant/${chatId}`);
          void requestTitle(chatId, text);
        }

        const history = sanitizeHistory([...buildApiHistory(existing, liveIds), { role: "user", content: userContent }]);
        await runLoop(chatId, history, seq, abort);
      } catch (e) {
        if (!abort.signal.aborted) setError({ chatId: viewKey, message: errorMessage(e) });
      } finally {
        // A chat created by this send that never got its user message is an empty "ghost": delete it.
        // Not awaited: Firestore applies the delete locally at once (the chat leaves the list immediately),
        // and a slow network must not keep the composer locked.
        if (createdChatId && !userSaved) void deleteChat(createdChatId).catch(() => {});
        resetLiveText();
        setRun(null);
        inFlightRef.current = false;
        abortRef.current = null;
      }
    },
    [uid, getLiveFileIds, patchRun, requestTitle, resetLiveText, router, runLoop]
  );

  const retry = useCallback(
    async (chatId: string) => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      const abort = new AbortController();
      abortRef.current = abort;
      resetLiveText();
      setRun({
        chatId,
        phase: "thinking",
        statusLabel: "Thinking…",
        liveText: "",
        steps: [],
        pendingUser: null,
        userMsgId: null,
        savedIds: [],
        finished: false,
      });
      setError(null);
      try {
        const existing = await loadChatMessages(chatId);
        const history = sanitizeHistory(buildApiHistory(existing, await getLiveFileIds()));
        if (!history.length || history[history.length - 1].role !== "user") return;
        await runLoop(chatId, history, existing.length, abort);
      } catch (e) {
        if (!abort.signal.aborted) setError({ chatId, message: errorMessage(e) });
      } finally {
        resetLiveText();
        setRun(null);
        inFlightRef.current = false;
        abortRef.current = null;
      }
    },
    [getLiveFileIds, resetLiveText, runLoop]
  );

  const stop = useCallback(() => abortRef.current?.abort(), []);

  const value = useMemo<AssistantRunContextValue>(
    () => ({ run, error, send, retry, stop, context }),
    [run, error, send, retry, stop, context]
  );

  return <AssistantRunContext.Provider value={value}>{children}</AssistantRunContext.Provider>;
}
