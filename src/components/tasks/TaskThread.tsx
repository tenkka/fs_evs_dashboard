"use client";

import { useEffect, useRef, useState } from "react";
import { useAuthedUser } from "@/lib/UserContext";
import { NOTE_MAX_CHARS, type TaskRecord } from "@/lib/contracts/notes";
import { errorText } from "@/lib/contracts/notesStore";
import { addTaskParticipants, sendMessage, useTaskMessages } from "@/lib/contracts/tasks";
import { button, inputClass, primary } from "@/components/contracts/TermFields";

export function TaskThread({ task }: { task: TaskRecord }) {
  const { persona } = useAuthedUser();
  const messages = useTaskMessages(task.id, true);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const list = useRef<HTMLOListElement>(null);
  const member = task.participantUids.includes(persona.id);

  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages?.length]);

  async function run(action: () => Promise<void>, fallback: string) {
    setBusy(true);
    setError("");
    try { await action(); } catch (e) { setError(errorText(e, fallback)); } finally { setBusy(false); }
  }
  const send = () => {
    if (!text.trim() || busy) return;
    void run(async () => { await sendMessage(persona, task.id, text); setText(""); }, "Could not send your reply. Retry.");
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ol ref={list} className="max-h-[60vh] min-h-48 flex-1 space-y-3 overflow-y-auto p-4 lg:max-h-none" aria-live="polite">
        {!messages && <li className="text-text-secondary">Loading messages…</li>}
        {messages?.map((m) => {
          if (m.kind !== "message") return (
            <li key={m.id} className="text-center text-xs text-text-muted">
              {m.body} · {m.createdAt.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
            </li>
          );
          const own = m.authorUid === persona.id;
          return (
            <li key={m.id} className={`flex ${own ? "justify-end" : "justify-start"}`}>
              <div className={`max-w-[90%] rounded-lg px-3 py-2 ${own ? "bg-series-1/10" : "border border-border-hairline bg-surface-2"}`}>
                <p className="mb-1 text-xs text-text-secondary">
                  <span className="font-medium text-text-primary">{m.authorName}</span> · {m.createdAt.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                </p>
                <p className="whitespace-pre-wrap break-words">{m.body}</p>
              </div>
            </li>
          );
        })}
      </ol>
      <div className="space-y-2 border-t border-border-hairline p-3">
        {error && <p role="alert" className="text-status-critical">{error}</p>}
        {task.status === "closed" ? <p className="text-text-secondary">This task is closed.</p>
          : !member ? (persona.role === "admin" && (
            <button type="button" className={button} disabled={busy}
              onClick={() => run(() => addTaskParticipants(persona, task.id, [persona]), "Could not join this task.")}>Join this task to reply</button>
          ))
          : <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); send(); }}>
            <textarea className={`${inputClass} resize-none`} rows={2} placeholder="Write a reply" aria-label="Write a reply"
              maxLength={NOTE_MAX_CHARS} value={text} onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } }} />
            <button type="submit" className={primary} disabled={busy || !text.trim()}>{busy ? "Sending…" : "Send"}</button>
          </form>}
      </div>
    </div>
  );
}
