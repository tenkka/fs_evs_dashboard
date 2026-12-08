import type { ApiMessage, ContentBlock } from "./types";

// Pure history helpers shared by the browser (rebuilding a saved chat) and the server (trimming
// before each Claude call). They only reshape arrays — nothing here touches Firestore.

const MAX_TURNS = 30;
const MAX_HISTORY_JSON_CHARS = 1_500_000;

function isToolResult(b: ContentBlock): boolean {
  return b.type === "tool_result";
}

function toolUseIds(m: ApiMessage): string[] {
  return m.content.filter((b) => b.type === "tool_use" && typeof b.id === "string").map((b) => b.id as string);
}

/** Rebuilds API history from saved message docs (sorted by seq). Document blocks whose file_id is not in
 * `liveAnthropicFileIds` (file deleted) become { type: "text", text: `[Attached file "${title}" was deleted]` }. */
export function buildApiHistory(
  docs: { role: "user" | "assistant"; apiContent: string }[],
  liveAnthropicFileIds: Set<string>
): ApiMessage[] {
  const out: ApiMessage[] = [];
  for (const d of docs) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(d.apiContent);
    } catch {
      // A corrupt doc can't be sent to the API; sanitizeHistory repairs whatever gap this leaves.
      continue;
    }
    if (!Array.isArray(parsed)) continue;
    const content: ContentBlock[] = (parsed as ContentBlock[])
      .filter((b) => b && typeof b === "object" && typeof b.type === "string")
      .map((b) => {
        if (b.type !== "document") return b;
        const source = b.source as { type?: string; file_id?: string } | undefined;
        if (source?.type === "file" && (!source.file_id || !liveAnthropicFileIds.has(source.file_id))) {
          const title = typeof b.title === "string" && b.title ? b.title : "file";
          return { type: "text", text: `[Attached file "${title}" was deleted]` };
        }
        return b;
      });
    out.push({ role: d.role, content });
  }
  return out;
}

function dropEmpty(messages: ApiMessage[]): ApiMessage[] {
  return messages.filter((m) => m.content.length > 0);
}

function dropLeadingAssistant(messages: ApiMessage[]): ApiMessage[] {
  let i = 0;
  while (i < messages.length && messages[i].role === "assistant") i++;
  return messages.slice(i);
}

function mergeSameRole(messages: ApiMessage[]): ApiMessage[] {
  const out: ApiMessage[] = [];
  for (const m of messages) {
    const prev = out[out.length - 1];
    if (prev && prev.role === m.role) {
      out[out.length - 1] = { role: m.role, content: [...prev.content, ...m.content] };
    } else {
      out.push({ role: m.role, content: [...m.content] });
    }
  }
  return out;
}

/** Step 4: every tool_use gets exactly one matching tool_result in the very next message. */
function pairToolUses(messages: ApiMessage[]): ApiMessage[] {
  const out = messages.map((m) => ({ role: m.role, content: [...m.content] }));
  for (let i = 0; i < out.length; i++) {
    const m = out[i];
    if (m.role !== "assistant") continue;
    const ids = toolUseIds(m);
    if (ids.length === 0) continue;
    if (i === out.length - 1) {
      // A trailing tool_use has no result yet — the round never finished, so it can't be sent.
      out.pop();
      break;
    }
    const next = out[i + 1];
    const idSet = new Set(ids);
    const kept = next.content.filter((b) => !isToolResult(b) || idSet.has(String(b.tool_use_id)));
    const have = new Set(kept.filter(isToolResult).map((b) => String(b.tool_use_id)));
    const missing: ContentBlock[] = ids
      .filter((id) => !have.has(id))
      .map((id) => ({ type: "tool_result", tool_use_id: id, is_error: true, content: "Tool result unavailable." }));
    // The API wants tool_result blocks before any other block in that user message.
    next.content = [...missing, ...kept.filter(isToolResult), ...kept.filter((b) => !isToolResult(b))];
  }
  return out;
}

/** Step 5: a tool_result is only valid right after an assistant message that has tool_use blocks. */
function dropOrphanResults(messages: ApiMessage[]): ApiMessage[] {
  return messages.map((m, i) => {
    if (m.role !== "user") return m;
    const prev = messages[i - 1];
    if (prev && prev.role === "assistant" && toolUseIds(prev).length > 0) return m;
    return { role: m.role, content: m.content.filter((b) => !isToolResult(b)) };
  });
}

function sanitizeOnce(messages: ApiMessage[]): ApiMessage[] {
  let h = dropEmpty(messages); // 1
  h = dropLeadingAssistant(h); // 2
  h = mergeSameRole(h); // 3
  h = pairToolUses(h); // 4
  h = dropOrphanResults(h); // 5
  h = dropEmpty(h); // 6: step 1 …
  h = dropLeadingAssistant(h);
  h = mergeSameRole(h); // … then step 3
  return h;
}

/** Makes any history valid for the Messages API, in this order:
 * 1. drop messages with empty content;
 * 2. drop leading assistant messages;
 * 3. merge consecutive same-role messages (concatenate content arrays);
 * 4. for each assistant message with tool_use blocks:
 *    - if it is the LAST message → drop it;
 *    - else in the next (user) message: remove tool_result blocks whose tool_use_id doesn't match, and
 *      prepend { type:"tool_result", tool_use_id, is_error:true, content:"Tool result unavailable." } for each id without a result;
 * 5. remove tool_result blocks in user messages that don't directly follow an assistant tool_use message;
 * 6. repeat step 1, then step 3.
 * Steps 1–6 are re-run until nothing changes (bounded), because removing a now-empty message in step 6 can
 * create a new adjacency that steps 4–5 must check again. */
export function sanitizeHistory(messages: ApiMessage[]): ApiMessage[] {
  let current = messages;
  let serialized = JSON.stringify(current);
  for (let i = 0; i < 5; i++) {
    const next = sanitizeOnce(current);
    const nextSerialized = JSON.stringify(next);
    current = next;
    if (nextSerialized === serialized) break;
    serialized = nextSerialized;
  }
  return current;
}

function isTurnStart(m: ApiMessage): boolean {
  return m.role === "user" && m.content.some((b) => !isToolResult(b));
}

/** Server-side trim. A "turn start" = a user message with at least one non-tool_result block. Keep messages from
 * the 30th-last turn start; then, while JSON.stringify(result).length > 1_500_000 and more than one turn remains,
 * drop the oldest turn. Return sanitizeHistory(result). Never cut inside a turn. */
export function trimHistory(messages: ApiMessage[]): ApiMessage[] {
  const starts: number[] = [];
  messages.forEach((m, i) => {
    if (isTurnStart(m)) starts.push(i);
  });
  if (starts.length === 0) return sanitizeHistory(messages);

  let turnIdx = Math.max(0, starts.length - MAX_TURNS);
  let result = messages.slice(starts[turnIdx]);
  while (JSON.stringify(result).length > MAX_HISTORY_JSON_CHARS && starts.length - turnIdx > 1) {
    turnIdx++;
    result = messages.slice(starts[turnIdx]);
  }
  return sanitizeHistory(result);
}
