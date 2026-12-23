import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { AMENDED_SUMMARY_PROMPT } from "@/lib/contracts/prompt";
import { toStrictJsonSchema } from "@/lib/contracts/jsonSchema";
import { CLAUDE_MODEL, lastText } from "@/lib/server/claude";
import { contractError, contractErrorResponse } from "@/lib/server/contractsGuard";
import { contractExtractionError } from "@/lib/server/contractExtractionError";
import { getDocAsUser, getServerProfile, HttpError, requireUser } from "@/lib/server/firebaseAuth";

export const runtime = "nodejs";
export const maxDuration = 120;

const summaries = z.object({
  summary: z.string().max(4000),
  revenueSummary: z.string().max(3000),
  escalationSummary: z.string().max(3000),
  terminationSummary: z.string().max(3000),
});
const body = z.object({
  contractId: z.string().regex(/^[A-Za-z0-9]{1,40}$/),
  previousId: z.string().regex(/^[A-Za-z0-9]{1,40}$/),
  amendmentFields: z.array(z.string().max(40)).max(40),
  previous: summaries,
  amendment: summaries.extend({
    extractionSummary: z.string().max(4000),
    extractionRevenue: z.string().max(3000),
    extractionEscalation: z.string().max(3000),
    extractionTermination: z.string().max(3000),
  }),
  applied: z.record(z.string(), z.unknown()),
});
const output = {
  type: "json_schema" as const,
  schema: toStrictJsonSchema(summaries),
};

export async function POST(request: Request) {
  try {
    if (!process.env.ANTHROPIC_API_KEY) return contractError(503, "The AI isn't configured on the server.", true);
    const user = await requireUser(request);
    if ((await getServerProfile(user)).role !== "admin") throw new HttpError(403, "Administrator access required.");
    const parsed = body.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return contractError(400, "Invalid summary rewrite request.", false);
    const current = await getDocAsUser(user, `contracts/${parsed.data.contractId}`);
    const previous = await getDocAsUser(user, `contracts/${parsed.data.previousId}`);
    if (!current || !previous) throw new HttpError(404, "Contract not found.");
    const client = new Anthropic({ maxRetries: 0 });
    const stream = client.beta.messages.stream({
      model: CLAUDE_MODEL, max_tokens: 8000,
      betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
      output_config: { effort: "high", format: output },
      system: AMENDED_SUMMARY_PROMPT,
      messages: [{ role: "user", content: JSON.stringify({
        approvedChanges: parsed.data.amendmentFields,
        previousSummaries: parsed.data.previous,
        amendmentSummaries: parsed.data.amendment,
        appliedTerms: parsed.data.applied,
      }) }],
    }, { signal: request.signal });
    const result = await stream.finalMessage();
    if (result.stop_reason === "refusal") return contractError(422, "The AI declined to rewrite the summaries.", false);
    if (result.stop_reason === "max_tokens") return contractError(502, "The AI response was cut off — retry.", true);
    if (result.stop_reason === "model_context_window_exceeded") {
      return contractError(422, "The request exceeds the AI model’s context limit.", false);
    }
    if (String(result.stop_reason) === "schema_enforcement_failed") {
      return contractError(502, "The AI returned an unexpected format — retry.", true);
    }
    if (result.stop_reason !== "end_turn") return contractError(502, `AI stopped (${result.stop_reason}) — retry.`, true);
    return Response.json(summaries.parse(JSON.parse(lastText(result.content))), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (request.signal.aborted || error instanceof Anthropic.APIUserAbortError) return new Response(null, { status: 499 });
    if (error instanceof Anthropic.APIError) {
      const { status, message, retryable } = contractExtractionError(error);
      return contractError(status, message, retryable);
    }
    return contractErrorResponse(error);
  }
}
