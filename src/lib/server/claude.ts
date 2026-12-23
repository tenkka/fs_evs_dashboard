/** Claude Opus 5.6 is the model for extraction, summary rewrite, and assistant chat. */
export const CLAUDE_MODEL = "claude-opus-5-6";
/** Chat titles stay on Haiku. */
export const CLAUDE_TITLE_MODEL = "claude-haiku-5-5";

export function lastText(content: { type: string; text?: string }[]) {
  for (let i = content.length - 1; i >= 0; i--) {
    const part = content[i];
    if (part.type === "text" && part.text) return part.text;
  }
  return "";
}
