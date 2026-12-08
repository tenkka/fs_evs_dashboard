import type { ChatMessageDoc } from "@/lib/chats";
import type { AssistantDashboardData, AttachmentRef } from "@/lib/assistant/types";
import type { RunState } from "./AssistantRunProvider";
import { RENDER_LABELS, WRITING_REPORT_LABEL, createdLabel, lookupLabel } from "./toolLabels";

// One user turn = the user's message + ONE assistant answer, laid out in fixed slots:
//
//   lead   — text written before the first tool call (or the whole answer when no tools ran)
//   group  — every tool call of the turn, in order, with any text written between tool rounds
//   final  — the closing answer text, then every file the turn generated
//
// Saved docs and the live run feed the SAME slots, so a part never moves to another box when its round
// is saved, and the generated PDF only ever appears under the final answer.

export type ToolItem = { kind: "tool"; id: string; label: string; state: "running" | "done" | "error" };
export type NoteItem = { kind: "note"; key: string; text: string };
export type GroupItem = ToolItem | NoteItem;

export type Turn = {
  key: string;
  user: { text: string; attachments: AttachmentRef[] } | null;
  lead: string;
  group: GroupItem[];
  final: string;
  attachments: AttachmentRef[];
  /** The live run belongs to this turn and hasn't finished. */
  running: boolean;
  /** Something assistant-side to show (text, tools, files, or a run in progress). */
  hasAssistant: boolean;
};

type ToolUse = { id: string; name: string; input: Record<string, unknown> };
type Round = { id: string; text: string; tools: ToolUse[]; attachments: AttachmentRef[] };
type ToolResultInfo = { content: string; isError: boolean };
export type SavedTurn = {
  key: string;
  user: Turn["user"];
  rounds: Round[];
  results: Map<string, ToolResultInfo>;
};

function parseBlocks(apiContent: string): Record<string, unknown>[] {
  try {
    const v = JSON.parse(apiContent);
    return Array.isArray(v) ? v.filter((b) => b && typeof b === "object") : [];
  } catch {
    return [];
  }
}

/** Groups saved docs into turns. Parses apiContent, so it is memoized on `messages` only (reports are big). */
export function groupSavedTurns(messages: ChatMessageDoc[]): SavedTurn[] {
  const turns: SavedTurn[] = [];
  let cur: SavedTurn | null = null;
  for (const m of messages) {
    if (m.role === "user" && m.display) {
      cur = { key: m.id, user: { text: m.display.text, attachments: m.display.attachments }, rounds: [], results: new Map() };
      turns.push(cur);
      continue;
    }
    if (!cur) {
      // An assistant doc with no user message before it (shouldn't happen) still gets shown.
      cur = { key: m.id, user: null, rounds: [], results: new Map() };
      turns.push(cur);
    }
    const blocks = parseBlocks(m.apiContent);
    if (m.role === "user") {
      for (const b of blocks) {
        if (b.type !== "tool_result") continue;
        const content = typeof b.content === "string" ? b.content : JSON.stringify(b.content ?? "");
        cur.results.set(String(b.tool_use_id ?? ""), { content, isError: b.is_error === true });
      }
      continue;
    }
    const tools: ToolUse[] = blocks
      .filter((b) => b.type === "tool_use")
      .map((b) => ({
        id: String(b.id ?? ""),
        name: String(b.name ?? ""),
        input: (b.input && typeof b.input === "object" ? b.input : {}) as Record<string, unknown>,
      }));
    const text =
      m.display?.text ??
      blocks
        .filter((b) => b.type === "text")
        .map((b) => String(b.text ?? ""))
        .join("\n\n");
    cur.rounds.push({ id: m.id, text: text.trim(), tools, attachments: m.display?.attachments ?? [] });
  }
  return turns;
}

function savedToolLabel(t: ToolUse, result: ToolResultInfo | undefined, context: AssistantDashboardData | undefined): string {
  if (t.name === "get_facility_period_data") {
    return lookupLabel(String(t.input.facility ?? ""), String(t.input.start ?? ""), String(t.input.end ?? ""), context);
  }
  if (t.name === "generate_file") {
    if (result && !result.isError) {
      try {
        const parsed = JSON.parse(result.content) as { filename?: unknown };
        if (typeof parsed.filename === "string" && parsed.filename) return createdLabel(parsed.filename);
      } catch {
        /* fall through */
      }
    }
    const format = String(t.input.format ?? "") as keyof typeof RENDER_LABELS;
    return RENDER_LABELS[format] ?? WRITING_REPORT_LABEL;
  }
  return t.name;
}

function join(...parts: string[]): string {
  return parts.filter((p) => p.trim()).join("\n\n");
}

/** Saved turns + (optionally) the live run of THIS chat → the turns to render. */
export function buildTurns(
  saved: SavedTurn[],
  live: NonNullable<RunState> | null,
  messageIds: Set<string>,
  context: AssistantDashboardData | undefined
): Turn[] {
  const list = [...saved];
  let liveIndex = -1;
  if (live) {
    const userSaved = live.userMsgId !== null && messageIds.has(live.userMsgId);
    if (live.pendingUser && !userSaved) {
      // The message just sent, before Firestore has it. Its key is already the doc id it will be saved
      // under (known before the commit), so the turn doesn't remount when the saved doc arrives.
      list.push({ key: live.userMsgId ?? "__pending__", user: live.pendingUser, rounds: [], results: new Map() });
    }
    if (!list.length) list.push({ key: "__live__", user: null, rounds: [], results: new Map() });
    liveIndex = list.length - 1;
  }

  return list.map((t, i) => {
    const isLive = i === liveIndex && live !== null;
    const steps = new Map((isLive ? live.steps : []).map((s) => [s.id, s]));
    // Once one of the docs being written for the current round is in `messages`, that round is shown from
    // the saved copy — the live copy is dropped in the same render (no duplicate, no gap).
    const roundSaved = isLive && live.savedIds.some((id) => messageIds.has(id));
    const running = isLive && !(live.finished && roundSaved);
    const liveText = isLive && !roundSaved ? live.liveText : "";

    const toolItem = (tu: ToolUse): ToolItem => {
      const result = t.results.get(tu.id);
      const step = steps.get(tu.id);
      return {
        kind: "tool",
        id: tu.id,
        label: step?.label ?? savedToolLabel(tu, result, context),
        state: result ? (result.isError ? "error" : "done") : (step?.state ?? "running"),
      };
    };

    const savedToolIds = new Set(t.rounds.flatMap((r) => r.tools.map((x) => x.id)));
    const liveTools: ToolItem[] = isLive
      ? live.steps.filter((s) => !savedToolIds.has(s.id)).map((s) => ({ kind: "tool", id: s.id, label: s.label, state: s.state }))
      : [];

    let lead = "";
    let final = "";
    const group: GroupItem[] = [];
    const firstToolRound = t.rounds.findIndex((r) => r.tools.length > 0);

    if (firstToolRound === -1) {
      lead = join(...t.rounds.map((r) => r.text));
      // Round 1 still streaming: its text is the lead either way (preamble if tools follow, else the answer).
      lead = join(lead, liveText);
      group.push(...liveTools);
    } else {
      lead = join(...t.rounds.slice(0, firstToolRound + 1).map((r) => r.text));
      group.push(...t.rounds[firstToolRound].tools.map(toolItem));
      for (const r of t.rounds.slice(firstToolRound + 1)) {
        if (r.tools.length) {
          if (r.text) group.push({ kind: "note", key: `${r.id}-note`, text: r.text });
          group.push(...r.tools.map(toolItem));
        } else {
          final = join(final, r.text);
        }
      }
      if (liveTools.length) {
        // A later round that turned out to call tools: its text belongs between the tool calls.
        if (liveText) group.push({ kind: "note", key: "live-note", text: liveText });
        group.push(...liveTools);
      } else {
        final = join(final, liveText);
      }
    }

    const seen = new Set<string>();
    const attachments = t.rounds
      .flatMap((r) => r.attachments)
      .filter((a) => (seen.has(a.fileId) ? false : (seen.add(a.fileId), true)));

    return {
      key: t.key,
      user: t.user,
      lead,
      group,
      final,
      attachments,
      running,
      hasAssistant: running || Boolean(lead || final) || group.length > 0 || attachments.length > 0,
    };
  });
}
