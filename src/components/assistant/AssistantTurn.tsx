"use client";

import { useState } from "react";
import clsx from "clsx";
import { AlertCircle, Bot, Check, ChevronDown, Loader2, User, Wrench } from "lucide-react";
import type { AttachmentRef } from "@/lib/assistant/types";
import { FileCard } from "@/components/filemanager/FileCard";
import type { RunPhase } from "./AssistantRunProvider";
import { Markdown } from "./Markdown";
import { StatusIndicator } from "./StatusIndicator";
import { settledLabel } from "./toolLabels";
import type { GroupItem, Turn } from "./turns";

function Avatar({ role }: { role: "user" | "assistant" }) {
  return (
    <span
      className={clsx(
        "flex h-7 w-7 shrink-0 items-center justify-center rounded-full",
        role === "user" ? "bg-surface-2 text-text-secondary" : "bg-series-1/10 text-series-1"
      )}
    >
      {role === "user" ? <User className="h-3.5 w-3.5" /> : <Bot className="h-3.5 w-3.5" />}
    </span>
  );
}

function AttachmentList({ attachments }: { attachments: AttachmentRef[] }) {
  if (!attachments.length) return null;
  return (
    <div className="flex flex-col gap-1.5">
      {attachments.map((a) => (
        <FileCard key={a.fileId} file={a} />
      ))}
    </div>
  );
}

/** All tool calls of a turn in one collapsible group. Open while the turn runs; when it finishes the group
 * collapses with a height animation — the same element, never remounted. */
function ToolGroup({ items, running }: { items: GroupItem[]; running: boolean }) {
  const [open, setOpen] = useState(running);
  // Follow the run: open while it runs, collapse once when it finishes (state adjusted during render, the
  // React-recommended way — no effect, no extra frame). The user can still toggle it either way.
  const [prevRunning, setPrevRunning] = useState(running);
  if (prevRunning !== running) {
    setPrevRunning(running);
    setOpen(running);
  }

  const tools = items.filter((i) => i.kind === "tool");
  const failed = tools.filter((i) => i.state === "error").length;
  const active = running || tools.some((i) => i.state === "running");
  const summary = active
    ? "Working…"
    : `Used ${tools.length} tool${tools.length === 1 ? "" : "s"}${failed ? ` · ${failed} failed` : ""}`;

  return (
    <div className="rounded-md border border-border-hairline bg-surface-1">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs text-text-secondary hover:text-text-primary"
      >
        {active ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
        ) : failed ? (
          <AlertCircle className="h-3.5 w-3.5 shrink-0 text-status-critical" />
        ) : (
          <Wrench className="h-3.5 w-3.5 shrink-0" />
        )}
        <span className="flex-1">{summary}</span>
        <ChevronDown className={clsx("h-3.5 w-3.5 shrink-0 transition-transform duration-300", open && "rotate-180")} />
      </button>
      {/* grid-rows 0fr ↔ 1fr animates to the content's real height. */}
      <div
        className={clsx(
          "grid transition-[grid-template-rows] duration-300 ease-out",
          open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
        )}
      >
        <div className="min-h-0 overflow-hidden">
          <ul className="space-y-1.5 border-t border-border-hairline px-2.5 py-2">
            {items.map((item) =>
              item.kind === "tool" ? (
                <li key={item.id} className="flex items-start gap-2 text-xs text-text-secondary">
                  {item.state === "running" ? (
                    <Loader2 className="mt-0.5 h-3 w-3 shrink-0 animate-spin" />
                  ) : item.state === "done" ? (
                    <Check className="mt-0.5 h-3 w-3 shrink-0 text-status-good" />
                  ) : (
                    <AlertCircle className="mt-0.5 h-3 w-3 shrink-0 text-status-critical" />
                  )}
                  <span>{settledLabel(item.label, item.state === "running")}</span>
                </li>
              ) : (
                <li key={item.key} className="text-sm text-text-secondary">
                  <Markdown text={item.text} />
                </li>
              )
            )}
          </ul>
        </div>
      </div>
    </div>
  );
}

/** One turn: the user's message, then a single assistant box whose slots always keep this order —
 * lead text, tool group, final answer, generated files, live status. */
export function AssistantTurn({ turn, status }: { turn: Turn; status: { phase: RunPhase; label: string } | null }) {
  return (
    <div className="flex flex-col gap-4">
      {turn.user && (
        <div className="flex flex-row-reverse items-start gap-2">
          <Avatar role="user" />
          <div className="min-w-0 max-w-[80%] space-y-2 whitespace-pre-wrap rounded-lg bg-series-1 px-3 py-2 text-sm text-white">
            {turn.user.text}
            <AttachmentList attachments={turn.user.attachments} />
          </div>
        </div>
      )}

      {turn.hasAssistant && (
        <div className="flex items-start gap-2">
          <Avatar role="assistant" />
          <div className="min-w-0 max-w-[90%] flex-1 space-y-2.5 rounded-lg bg-surface-2 px-3 py-2 text-sm text-text-primary">
            {turn.lead && <Markdown text={turn.lead} />}
            {turn.group.length > 0 && <ToolGroup items={turn.group} running={turn.running} />}
            {turn.final && <Markdown text={turn.final} />}
            <AttachmentList attachments={turn.attachments} />
            {turn.running && status && <StatusIndicator phase={status.phase} label={status.label} />}
          </div>
        </div>
      )}
    </div>
  );
}
