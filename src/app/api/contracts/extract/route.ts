import Anthropic from "@anthropic-ai/sdk";
import { COMPACT_OUTPUT_FORMAT, parseCompactExtraction } from "@/lib/contracts/jsonSchema";
import { sanitizeExtraction } from "@/lib/contracts/extractionSchema";
import { EXTRACTION_SYSTEM_PROMPT, EXTRACTION_USER_PROMPT } from "@/lib/contracts/prompt";
import { CLAUDE_MODEL, lastText } from "@/lib/server/claude";
import { contractError, contractErrorResponse, contractRequest, fetchContractFile } from "@/lib/server/contractsGuard";
import { contractExtractionError } from "@/lib/server/contractExtractionError";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(request: Request) {
  try {
    if (!process.env.ANTHROPIC_API_KEY) return contractError(503, "The AI isn't configured on the server.", true);
    const { downloadUrl } = await contractRequest(request, "viewer");
    const pdf = await fetchContractFile(downloadUrl, request.signal);
    if (!pdf.subarray(0, 1024).includes("%PDF-")) return contractError(422, "Upload a valid PDF.", false);
    const client = new Anthropic({ maxRetries: 0 });
    const started = Date.now();
    const stream = client.beta.messages.stream({
      model: CLAUDE_MODEL, max_tokens: 32000,
      betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
      output_config: { effort: "high", format: COMPACT_OUTPUT_FORMAT },
      system: EXTRACTION_SYSTEM_PROMPT,
      messages: [{ role: "user", content: [
        { type: "document", source: { type: "base64", media_type: "application/pdf", data: pdf.toString("base64") } },
        { type: "text", text: `${EXTRACTION_USER_PROMPT}
For every sourced field include exactly one entry in sources with its dotted field path, found, page, quote and confidence.
Use placeholders (empty, zero, false or an allowed enum) for missing values and found=false. Express percentages as 20 for 20%.` },
      ] }],
    }, { signal: request.signal });
    const result = await stream.finalMessage();
    if (result.stop_reason === "refusal") return contractError(422, "The AI declined to process this document.", false);
    if (result.stop_reason === "max_tokens") return contractError(502, "The AI response was cut off — retry.", true);
    if (result.stop_reason === "model_context_window_exceeded") {
      return contractError(422, "The request exceeds the AI model’s context limit.", false);
    }
    if (String(result.stop_reason) === "schema_enforcement_failed") {
      return contractError(502, "The AI returned an unexpected format — retry.", true);
    }
    if (result.stop_reason !== "end_turn") return contractError(502, `AI stopped (${result.stop_reason}) — retry.`, true);
    try {
      const extraction = sanitizeExtraction(parseCompactExtraction(JSON.parse(lastText(result.content))));
      return Response.json({
        extraction, model: result.model,
        usage: { inputTokens: result.usage.input_tokens, outputTokens: result.usage.output_tokens, durationMs: Date.now() - started },
      }, { headers: { "Cache-Control": "no-store" } });
    } catch {
      return contractError(502, "The AI returned an unexpected format — retry.", true);
    }
  } catch (error) {
    if (request.signal.aborted || error instanceof Anthropic.APIUserAbortError) return new Response(null, { status: 499 });
    if (error instanceof Anthropic.APIError) {
      const { status, message, retryable } = contractExtractionError(error);
      return contractError(status, message, retryable);
    }
    return contractErrorResponse(error);
  }
}
