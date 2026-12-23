import Anthropic from "@anthropic-ai/sdk";
import { CLAUDE_TITLE_MODEL } from "@/lib/server/claude";
import { errorResponse, requireUser } from "@/lib/server/firebaseAuth";

export const runtime = "nodejs";
export const maxDuration = 30;

const TITLE_SYSTEM =
  "You name chat conversations. Reply with ONLY a 3–6 word Title Case title that summarizes the user's first message to an operations-dashboard assistant. No quotes, no trailing punctuation.";

/** Names a new chat from its first message. The browser keeps the placeholder title if this fails. */
export async function POST(request: Request) {
  try {
    await requireUser(request);
  } catch (err) {
    return errorResponse(err);
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    return Response.json(
      { error: "The assistant isn't configured yet — add ANTHROPIC_API_KEY to your server environment." },
      { status: 503 }
    );
  }

  let message = "";
  try {
    const body = (await request.json()) as { message?: unknown };
    message = typeof body.message === "string" ? body.message.trim().slice(0, 2000) : "";
  } catch {
    // Falls through to the empty-message check below.
  }
  if (!message) return Response.json({ error: "Message is required." }, { status: 400 });

  try {
    const res = await new Anthropic().messages.create({
      model: CLAUDE_TITLE_MODEL,
      max_tokens: 30,
      thinking: { type: "disabled" },
      system: TITLE_SYSTEM,
      messages: [{ role: "user", content: message }],
    });
    const first = res.content.find((b): b is Anthropic.TextBlock => b.type === "text");
    const title = (first?.text ?? "")
      // Double quotes/backticks anywhere; single quotes only at the edges, so "Ardmore's" survives.
      .replace(/["`“”]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^['‘’]+|['‘’]+$/g, "")
      .trim()
      .slice(0, 60)
      .trim();
    if (!title) return Response.json({ error: "No title generated." }, { status: 502 });
    return Response.json({ title });
  } catch {
    return Response.json({ error: "Couldn't generate a title." }, { status: 502 });
  }
}
