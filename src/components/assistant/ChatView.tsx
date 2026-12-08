"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Bot, Loader2, PanelLeft, Paperclip, RotateCcw, SquarePen } from "lucide-react";
import { useChatMessages } from "@/lib/chats";
import { NEW_CHAT, useAssistantRun } from "./AssistantRunProvider";
import { AssistantTurn } from "./AssistantTurn";
import { Composer } from "./Composer";
import { useChatDrawer } from "./ChatDrawer";
import { buildTurns, groupSavedTurns } from "./turns";

const SUGGESTIONS = [
  "Summarize this period's numbers",
  "How does labor cost compare to spend?",
  "Ardmore labor cost for last month",
];

/** Don't yank the view down while the user is reading further up. */
const STICK_TO_BOTTOM_PX = 120;

export function ChatView({ chatId: routeChatId }: { chatId: string | null }) {
  const router = useRouter();
  const { run, error, retry, send, context } = useAssistantRun();
  const { setOpen: setDrawerOpen } = useChatDrawer();
  // On /assistant, the first send creates a chat and the URL then changes to /assistant/<id>. Until the
  // router has swapped pages, THIS view adopts the new id (in the same render the run moves to it), so it
  // keeps showing the conversation instead of falling back to the empty new-chat screen.
  const [adoptedId, setAdoptedId] = useState<string | null>(null);
  const chatId = routeChatId ?? adoptedId;
  const { messages, notFound, error: loadError } = useChatMessages(chatId);
  const viewKey = chatId ?? NEW_CHAT;
  const liveRun = run?.chatId === viewKey ? run : null;
  const viewError = error?.chatId === viewKey ? error.message : null;

  // Parsing saved docs is the expensive part (report HTML lives in them) — only redo it when they change,
  // not on every streamed token. Merging in the live run is cheap.
  const saved = useMemo(() => groupSavedTurns(messages ?? []), [messages]);
  const messageIds = useMemo(() => new Set((messages ?? []).map((m) => m.id)), [messages]);
  const turns = useMemo(() => buildTurns(saved, liveRun, messageIds, context), [saved, liveRun, messageIds, context]);
  const status = liveRun ? { phase: liveRun.phase, label: liveRun.statusLabel } : null;

  // The last doc OVERALL (hidden tool_result docs included): after a saved tool round the last visible doc
  // is the assistant's, but the conversation still needs a reply.
  const lastIsUser = messages !== null && messages.length > 0 && messages[messages.length - 1].role === "user";
  const showRetry = chatId !== null && !liveRun && lastIsUser;

  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_TO_BOTTOM_PX;
  };
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [turns, status?.label, viewError, showRetry]);
  // Opening a chat always starts at the bottom.
  useEffect(() => {
    stickRef.current = true;
  }, [chatId]);

  // With a run in this chat there is always something to show (the sent message, the status), so never
  // replace it with a spinner while the messages subscription starts.
  const loading = chatId !== null && messages === null && !notFound && !liveRun;
  const empty = !loading && !notFound && turns.length === 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center border-b border-border-hairline px-3 py-2 md:hidden">
        <button
          onClick={() => setDrawerOpen(true)}
          className="flex items-center gap-1.5 rounded-md px-2 py-1 text-sm text-text-secondary hover:bg-surface-2 hover:text-text-primary"
        >
          <PanelLeft className="h-4 w-4" />
          Chats
        </button>
      </div>

      <div ref={scrollRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto px-3 py-4 md:px-5">
        <div className="mx-auto flex max-w-3xl flex-col gap-4">
          {notFound ? (
            <div className="flex flex-col items-center gap-3 py-16 text-center">
              <p className="text-sm text-text-primary">This chat doesn&apos;t exist or was deleted</p>
              <button
                onClick={() => router.push("/assistant")}
                className="flex items-center gap-1.5 rounded-md bg-series-1 px-3 py-1.5 text-sm font-medium text-white hover:opacity-90"
              >
                <SquarePen className="h-4 w-4" />
                New chat
              </button>
            </div>
          ) : loading ? (
            <div className="flex justify-center py-16">
              <Loader2 className="h-5 w-5 animate-spin text-text-muted" />
            </div>
          ) : (
            <>
              {empty && (
                <div className="space-y-3 py-6">
                  <div className="flex items-center gap-2">
                    <Bot className="h-5 w-5 text-series-1" />
                    <h2 className="text-sm font-medium text-text-primary">Dashboard Assistant</h2>
                  </div>
                  <p className="text-sm text-text-muted">
                    Ask about this dashboard, the company&apos;s FS &amp; EVS operations, or the numbers on this page — it can
                    also look up another facility or period, and put together a quick summary or report.
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {SUGGESTIONS.map((s) => (
                      <button
                        key={s}
                        disabled={run !== null}
                        onClick={() => void send({ chatId, text: s, attachments: [] }, { onChatCreated: setAdoptedId })}
                        className="rounded-full border border-border-hairline px-2.5 py-1 text-xs text-text-secondary hover:bg-surface-2 disabled:opacity-50"
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                  <p className="flex items-center gap-1.5 text-xs text-text-muted">
                    <Paperclip className="h-3.5 w-3.5" />
                    Upload a file and ask me to summarize it
                  </p>
                </div>
              )}

              {turns.map((t) => (
                <AssistantTurn key={t.key} turn={t} status={t.running ? status : null} />
              ))}

              {(viewError || showRetry || loadError) && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {viewError ? (
                    <span className="text-status-critical">{viewError}</span>
                  ) : loadError ? (
                    <span className="text-status-critical">Couldn&apos;t load this chat ({loadError}).</span>
                  ) : (
                    <span className="text-text-muted">No response yet.</span>
                  )}
                  {showRetry && (
                    <button
                      onClick={() => chatId && void retry(chatId)}
                      disabled={run !== null}
                      className="flex items-center gap-1 rounded-md border border-border-hairline px-2 py-1 text-text-secondary hover:bg-surface-2 disabled:opacity-50"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Retry
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {!notFound && <Composer chatId={chatId} onChatCreated={setAdoptedId} />}
    </div>
  );
}
