import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { contractDocument } from "@/lib/contracts/documents";
import { toStrictJsonSchema } from "@/lib/contracts/jsonSchema";
import { documentLabel, hasText, noteDocument, notesChain, type StoredNote } from "@/lib/contracts/notes";
import { buildSummaryInput, finishSummary, modelSummary, PDF_BUDGET_BYTES, pdfOrder, selectPdfs } from "@/lib/contracts/noteSummary";
import { NOTES_SUMMARY_PROMPT } from "@/lib/contracts/prompt";
import type { ContractRecord } from "@/lib/contracts/transactions";
import { agreementChain, resolveVersions } from "@/lib/contracts/versions";
import { CLAUDE_MODEL, lastText } from "@/lib/server/claude";
import { checkContractURL, contractError, contractErrorResponse, fetchContractFile } from "@/lib/server/contractsGuard";
import { contractExtractionError } from "@/lib/server/contractExtractionError";
import { getServerProfile, HttpError, requireUser } from "@/lib/server/firebaseAuth";
import { listDocsAsUser, readDocAsUser } from "@/lib/server/firestoreRest";

export const runtime = "nodejs";
export const maxDuration = 300;

const contractId = z.string().regex(/^[A-Za-z0-9]{1,40}$/);
const body = z.object({
  contractId,
  documents: z.array(z.object({ contractId, downloadUrl: z.string().max(4096).nullable() })).min(1).max(50),
  includesRevenue: z.boolean(),
});
const output = { type: "json_schema" as const, schema: toStrictJsonSchema(modelSummary) };

function today() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Phoenix" }).format(new Date());
}

export async function POST(request: Request) {
  try {
    if (!process.env.ANTHROPIC_API_KEY) return contractError(503, "The AI isn't configured on the server.", true);
    const user = await requireUser(request);
    if ((await getServerProfile(user)).role !== "admin") throw new HttpError(403, "Administrator access required.");
    const parsed = body.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return contractError(400, "Invalid notes summary request.", false);
    const { includesRevenue, documents } = parsed.data;
    const urls = new Map(documents.map((d) => [d.contractId, d.downloadUrl]));
    if (urls.size !== documents.length || !urls.has(parsed.data.contractId)) return contractError(400, "Invalid notes summary request.", false);
    const bucket = process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET;
    if (!bucket) throw new HttpError(503, "Storage is not configured.");

    const loaded = await Promise.all(documents.map(async ({ contractId: id }) => {
      const [data, notes] = await Promise.all([
        readDocAsUser(user, `contracts/${id}`, request.signal),
        listDocsAsUser(user, `contracts/${id}/notes`, request.signal),
      ]);
      if (!data) throw new HttpError(404, "Contract not found.");
      const contract = contractDocument.safeParse(data);
      if (!contract.success || !contract.data.confirmedTerms || contract.data.deleting || contract.data.uploadPending) {
        throw new HttpError(409, "This contract changed. Refresh and retry.");
      }
      const stored: StoredNote[] = notes.map((n) => {
        const note = noteDocument.safeParse(n.data);
        if (!note.success || note.data.authorUid !== n.id) throw new HttpError(409, "A note has invalid data.");
        return { ...note.data, contractId: id };
      });
      return { record: { ...contract.data, id } as ContractRecord, notes: stored };
    }));

    const day = today();
    const records = resolveVersions(loaded.map((l) => l.record), day);
    const anchor = records.find((r) => r.id === parsed.data.contractId)!;
    if (agreementChain(records, anchor).length !== records.length) {
      return contractError(400, "These documents are not part of the same agreement.", false);
    }
    if (records.some((r) => (r.previousVersionId && !urls.has(r.previousVersionId)) || (r.supersededById && !urls.has(r.supersededById)))) {
      return contractError(409, "The agreement's documents changed. Refresh and retry.", false);
    }
    const chain = notesChain(records, anchor);
    const notes = loaded.flatMap((l) => l.notes);
    if (!notes.some(hasText)) return contractError(400, "Save some notes first.", false);

    for (const c of chain) {
      const url = urls.get(c.id);
      if (url) {
        if (!c.viewerPath) throw new HttpError(400, "Invalid contract location.");
        checkContractURL(url, bucket, c.id, c.viewerPath);
      }
    }

    const candidates = pdfOrder(chain).filter((c) => urls.get(c.id)).map((record) => ({
      id: record.id, record, bytes: record.sizeBytes, pages: record.extraction?.document.pageCount ?? 0,
    }));
    const pdfs: { record: ContractRecord; bytes: Buffer }[] = [];
    let size = 0;
    for (const { id, record } of selectPdfs(candidates)) {
      const bytes = await fetchContractFile(urls.get(id)!, request.signal);
      if (!bytes.subarray(0, 1024).includes("%PDF-") || size + bytes.length > PDF_BUDGET_BYTES) continue;
      size += bytes.length;
      pdfs.push({ record, bytes });
    }

    const client = new Anthropic({ maxRetries: 0 });
    const run = (files: typeof pdfs) => {
      const attached = new Set(files.map((f) => f.record.id));
      const input = buildSummaryInput(chain, notes, includesRevenue, day, attached);
      return client.beta.messages.stream({
        model: CLAUDE_MODEL, max_tokens: 16000,
        betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
        output_config: { effort: "high", format: output },
        system: NOTES_SUMMARY_PROMPT,
        messages: [{ role: "user", content: [
          ...files.flatMap((f) => [
            { type: "text" as const, text: `Attached PDF for contractId ${f.record.id}: ${documentLabel(f.record)}` },
            { type: "document" as const, source: { type: "base64" as const, media_type: "application/pdf" as const, data: f.bytes.toString("base64") } },
          ]),
          { type: "text" as const, text: JSON.stringify(input) },
        ] }],
      }, { signal: request.signal }).finalMessage();
    };

    let files = pdfs;
    let result;
    try {
      result = await run(files);
      if (result.stop_reason === "model_context_window_exceeded" && files.length) {
        files = [];
        result = await run(files);
      }
    } catch (error) {
      const tooLarge = error instanceof Anthropic.APIError && (error.status === 413 ||
        (error.status === 400 && /too long|too large|context|pages|pdf/i.test(error.message)));
      if (!tooLarge || !files.length) throw error;
      files = [];
      result = await run(files);
    }

    if (result.stop_reason === "refusal") return contractError(422, "The AI declined to summarize these notes.", false);
    if (result.stop_reason === "max_tokens") return contractError(502, "The AI response was cut off — retry.", true);
    if (result.stop_reason === "model_context_window_exceeded") {
      return contractError(422, "The request exceeds the AI model’s context limit.", false);
    }
    if (String(result.stop_reason) === "schema_enforcement_failed") {
      return contractError(502, "The AI returned an unexpected format — retry.", true);
    }
    if (result.stop_reason !== "end_turn") return contractError(502, `AI stopped (${result.stop_reason}) — retry.`, true);
    try {
      const raw = modelSummary.parse(JSON.parse(lastText(result.content)));
      const summary = finishSummary(raw, chain, notes, includesRevenue, new Set(files.map((f) => f.record.id)), result.model);
      return Response.json(summary, { headers: { "Cache-Control": "no-store" } });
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
