"use client";

import { useRef, useState, useEffect, type ReactNode } from "react";
import Link from "next/link";
import { Bot, Send, Loader2, User } from "lucide-react";
import { getFacilityPeriodData } from "@/lib/assistantTools";

type ChatMessage = { role: "user" | "assistant"; content: string };

// The raw Anthropic content-block shape, round-tripped as-is between client and server across
// tool_use turns — opaque to everything except the tool-call loop below.
type ContentBlock = Record<string, unknown> & { type: string };
type ApiMessage = { role: "user" | "assistant"; content: string | ContentBlock[] };

const SUGGESTIONS = [
  "Summarize this period's numbers",
  "How does labor cost compare to spend?",
  "Ardmore labor cost for last month",
];

// A tool round-trip can take a few requests (tool_use -> tool_result -> maybe another tool_use);
// this bounds it so a confused model can't loop forever against our own API.
const MAX_TOOL_ROUNDS = 4;

/** A live snapshot of whatever dashboard numbers are currently on screen — opaque to this
 * component, sent to the assistant as-is so it can ground answers and reports in real data. */
export type AssistantDashboardData = Record<string, unknown>;

// A deliberately small markdown renderer — not a general-purpose parser — scoped to exactly
// what the assistant's system prompt asks it to produce: "##"-style headers, **bold**, "-"
// bullet lists, GFM pipe tables, and in-app page links written as "[Label](/path)" (see the
// route's Pages list), which render as buttons instead of leaving raw brackets in the bubble.
const INLINE_PATTERN = /\*\*([^*]+)\*\*|\[([^\]]+)\]\((\/[\w-]*(?:\/[\w-]*)*)\)/g;

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  const pattern = new RegExp(INLINE_PATTERN);
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index));
    if (match[1] !== undefined) {
      nodes.push(
        <strong key={`${keyPrefix}-b-${key++}`} className="font-semibold">
          {match[1]}
        </strong>
      );
    } else {
      nodes.push(
        <Link
          key={`${keyPrefix}-l-${key++}`}
          href={match[3]}
          className="mx-0.5 inline-flex items-center rounded-full bg-series-2 px-3 py-1 text-xs font-medium text-white align-middle hover:opacity-90"
        >
          {match[2]}
        </Link>
      );
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes;
}

function parseTableRow(line: string): string[] {
  const cells = line.split("|").map((c) => c.trim());
  if (cells.length && cells[0] === "") cells.shift();
  if (cells.length && cells[cells.length - 1] === "") cells.pop();
  return cells;
}

function isTableSeparator(line: string): boolean {
  const t = line.trim();
  return /^\|?[:\-\s|]+\|?$/.test(t) && t.includes("-");
}

function renderAssistantContent(content: string): ReactNode {
  const lines = content.split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.trim() === "") {
      i++;
      continue;
    }

    const headerMatch = /^(#{1,3})\s+(.*)$/.exec(line);
    if (headerMatch) {
      const level = headerMatch[1].length;
      const text = headerMatch[2];
      const key = `h-${blockKey++}`;
      blocks.push(
        level === 1 ? (
          <h3 key={key} className="mt-2 mb-1 text-[0.95rem] font-semibold text-text-primary first:mt-0">
            {renderInline(text, key)}
          </h3>
        ) : level === 2 ? (
          <h4 key={key} className="mt-2 mb-1 text-sm font-semibold text-text-primary first:mt-0">
            {renderInline(text, key)}
          </h4>
        ) : (
          <h5 key={key} className="mt-2 mb-1 text-sm font-medium text-text-primary first:mt-0">
            {renderInline(text, key)}
          </h5>
        )
      );
      i++;
      continue;
    }

    if (line.trim().startsWith("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headerCells = parseTableRow(line);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        bodyRows.push(parseTableRow(lines[i]));
        i++;
      }
      const key = `t-${blockKey++}`;
      blocks.push(
        <div key={key} className="my-2 overflow-x-auto">
          <table className="min-w-full border-collapse text-xs">
            <thead>
              <tr>
                {headerCells.map((c, ci) => (
                  <th key={ci} className="border-b border-border-hairline px-2 py-1 text-left font-medium text-text-primary">
                    {renderInline(c, `${key}-h${ci}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bodyRows.map((row, ri) => (
                <tr key={ri}>
                  {row.map((c, ci) => (
                    <td key={ci} className="border-b border-border-hairline/60 px-2 py-1 align-top text-text-secondary">
                      {renderInline(c, `${key}-${ri}-${ci}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    if (/^[-*]\s+/.test(line.trim())) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ""));
        i++;
      }
      const key = `ul-${blockKey++}`;
      blocks.push(
        <ul key={key} className="my-1 list-disc space-y-0.5 pl-4">
          {items.map((it, ii) => (
            <li key={ii}>{renderInline(it, `${key}-${ii}`)}</li>
          ))}
        </ul>
      );
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^#{1,3}\s+/.test(lines[i]) &&
      !lines[i].trim().startsWith("|") &&
      !/^[-*]\s+/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    const key = `p-${blockKey++}`;
    blocks.push(
      <p key={key} className="whitespace-pre-wrap">
        {renderInline(paraLines.join("\n"), key)}
      </p>
    );
  }

  return <>{blocks}</>;
}

async function runTool(name: string, input: Record<string, unknown>): Promise<string> {
  if (name === "get_facility_period_data") {
    const facility = String(input.facility ?? "");
    const start = String(input.start ?? "");
    const end = String(input.end ?? "");
    const result = await getFacilityPeriodData(facility, start, end);
    return JSON.stringify(result);
  }
  return JSON.stringify({ error: `Unknown tool "${name}".` });
}

export function AssistantWidget({ data }: { data?: AssistantDashboardData }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const historyRef = useRef<ApiMessage[]>([]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, sending]);

  const send = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || sending) return;

    setMessages((prev) => [...prev, { role: "user", content: trimmed }]);
    setInput("");
    setSending(true);
    setError(null);

    historyRef.current = [...historyRef.current, { role: "user", content: trimmed }];

    try {
      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        const res = await fetch("/api/assistant", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ history: historyRef.current, context: data }),
        });
        const json = await res.json();
        if (!res.ok) {
          setError(json.error ?? "Something went wrong.");
          return;
        }

        if (Array.isArray(json.toolCalls) && json.toolCalls.length > 0) {
          historyRef.current = [...historyRef.current, { role: "assistant", content: json.assistantContent }];
          const toolResults = await Promise.all(
            (json.toolCalls as { id: string; name: string; input: Record<string, unknown> }[]).map(async (call) => ({
              type: "tool_result",
              tool_use_id: call.id,
              content: await runTool(call.name, call.input),
            }))
          );
          historyRef.current = [...historyRef.current, { role: "user", content: toolResults }];
          continue;
        }

        historyRef.current = [...historyRef.current, { role: "assistant", content: json.assistantContent }];
        setMessages((prev) => [...prev, { role: "assistant", content: json.reply }]);
        return;
      }
      setError("That question needed more lookups than expected — try narrowing it down.");
    } catch {
      setError("Couldn't reach the assistant — check your connection.");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="rounded-lg border border-border-hairline bg-surface-1 p-4">
      <div className="mb-3 flex items-center gap-2">
        <Bot className="h-4 w-4 text-series-1" />
        <h2 className="text-sm font-medium text-text-primary">Dashboard Assistant</h2>
      </div>

      {messages.length === 0 ? (
        <div className="mb-3 space-y-2">
          <p className="text-sm text-text-muted">
            Ask about this dashboard, the company&apos;s FS &amp; EVS operations, or the numbers on this page —
            it can also look up another facility or period, and put together a quick summary or report.
          </p>
          <div className="flex flex-wrap gap-1.5">
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                onClick={() => send(s)}
                className="rounded-full border border-border-hairline px-2.5 py-1 text-xs text-text-secondary hover:bg-surface-2"
              >
                {s}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div ref={scrollRef} className="mb-3 max-h-80 space-y-3 overflow-y-auto pr-1">
          {messages.map((m, i) => (
            <div key={i} className={`flex items-start gap-2 ${m.role === "user" ? "flex-row-reverse" : ""}`}>
              <span
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${
                  m.role === "user" ? "bg-surface-2 text-text-secondary" : "bg-series-1/10 text-series-1"
                }`}
              >
                {m.role === "user" ? <User className="h-3.5 w-3.5" /> : <Bot className="h-3.5 w-3.5" />}
              </span>
              <div
                className={`max-w-[90%] rounded-lg px-3 py-2 text-sm ${
                  m.role === "user" ? "max-w-[80%] whitespace-pre-wrap bg-series-1 text-white" : "bg-surface-2 text-text-primary"
                }`}
              >
                {m.role === "assistant" ? renderAssistantContent(m.content) : m.content}
              </div>
            </div>
          ))}
          {sending && (
            <div className="flex items-center gap-2">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-series-1/10 text-series-1">
                <Bot className="h-3.5 w-3.5" />
              </span>
              <Loader2 className="h-4 w-4 animate-spin text-text-muted" />
            </div>
          )}
        </div>
      )}

      {error && <p className="mb-2 text-xs text-status-critical">{error}</p>}

      <div className="flex items-center gap-2">
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") send(input);
          }}
          placeholder="Ask about the dashboard or the company…"
          className="flex-1 rounded-md border border-border-hairline bg-surface-1 px-2.5 py-1.5 text-sm text-text-primary"
        />
        <button
          onClick={() => send(input)}
          disabled={!input.trim() || sending}
          className="flex items-center justify-center gap-1.5 rounded-md bg-series-1 px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
        >
          {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        </button>
      </div>
    </div>
  );
}
