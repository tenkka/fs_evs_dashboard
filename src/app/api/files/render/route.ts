import { z } from "zod";
import HTMLtoDOCX from "@turbodocx/html-to-docx";
import { GENERATED_CONTENT_TYPES, parseGenerateFileInput } from "@/lib/assistant/fileSchemas";
import { HttpError, errorResponse, requireUser } from "@/lib/server/firebaseAuth";
import { buildDocxHtml, buildReportHtml, buildWorkbook, launchBrowser, sanitizeReportHtml } from "@/lib/server/reports";

export const runtime = "nodejs";
export const maxDuration = 120;

// Renders generate_file output to bytes. The browser then uploads them to Storage itself, so the
// Firebase rules apply as the signed-in user. This route never touches Firebase.

/** Vercel's response limit is 4.5 MB. */
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const preparedForSchema = z.string().trim().min(1).max(100);

const PDF_FOOTER = `<div style="font-size:8px;width:100%;padding:0 0.6in;color:#6b7280;display:flex;justify-content:space-between;"><span>FS &amp; EVS Operations · Confidential</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`;

async function renderPdf(fullHtml: string): Promise<Uint8Array> {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setJavaScriptEnabled(false);
    // Only the inline document itself may load — no network requests from model-written content.
    await page.setRequestInterception(true);
    page.on("request", (r) => (r.url().startsWith("data:") || r.url() === "about:blank" ? r.continue() : r.abort()));
    await page.setContent(fullHtml, { waitUntil: "load" });
    return await page.pdf({
      format: "Letter",
      printBackground: true,
      displayHeaderFooter: true,
      margin: { top: "0.7in", bottom: "0.7in", left: "0.6in", right: "0.6in" },
      headerTemplate: "<div></div>",
      footerTemplate: PDF_FOOTER,
    });
  } finally {
    await browser.close();
  }
}

async function toBuffer(out: ArrayBuffer | Blob | Buffer): Promise<Buffer> {
  if (Buffer.isBuffer(out)) return out;
  if (out instanceof ArrayBuffer) return Buffer.from(out);
  return Buffer.from(await out.arrayBuffer());
}

export async function POST(request: Request) {
  try {
    await requireUser(request);
  } catch (err) {
    return errorResponse(err);
  }

  let body: { input?: unknown; preparedFor?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return Response.json({ error: "Invalid request body." }, { status: 400 });
  }
  const parsed = parseGenerateFileInput(body.input);
  if (!parsed.success) return Response.json({ error: `INVALID_INPUT: ${parsed.issues}` }, { status: 400 });
  const input = parsed.data;
  const pf = preparedForSchema.safeParse(body.preparedFor);
  const preparedFor = pf.success ? pf.data : "Dashboard user";

  let bytes: Buffer;
  try {
    if (input.format === "pdf") {
      const html = buildReportHtml(input.title, sanitizeReportHtml(input.html, "pdf"), preparedFor);
      bytes = Buffer.from(await renderPdf(html));
    } else if (input.format === "docx") {
      const html = buildDocxHtml(input.title, sanitizeReportHtml(input.html, "docx"), preparedFor);
      const out = await HTMLtoDOCX(html, null, {
        title: input.title,
        creator: "FS & EVS Dashboard Assistant",
        pageSize: { width: 12240, height: 15840 }, // US Letter, in twips
        margins: { top: 1440, right: 1440, bottom: 1440, left: 1440 }, // 1 inch
        table: { row: { cantSplit: true } },
        font: "Arial",
      });
      bytes = await toBuffer(out);
    } else {
      bytes = Buffer.from(await buildWorkbook(input).xlsx.writeBuffer());
    }
  } catch (err) {
    if (err instanceof HttpError) return errorResponse(err);
    console.error("generate_file render failed:", err);
    return Response.json({ error: "Couldn't create the file — try again." }, { status: 500 });
  }

  if (bytes.length > MAX_OUTPUT_BYTES) {
    return Response.json({ error: "Generated file is too large — ask for a shorter report or fewer rows." }, { status: 413 });
  }
  return new Response(new Uint8Array(bytes), {
    headers: { "Content-Type": GENERATED_CONTENT_TYPES[input.format], "Cache-Control": "no-store" },
  });
}
