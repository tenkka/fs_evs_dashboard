import Anthropic, { toFile } from "@anthropic-ai/sdk";
import mammoth from "mammoth";
import ExcelJS from "exceljs";
import { CHAT_MAX_BYTES, chatKindOf } from "@/lib/assistant/fileTypes";
import { NEW_COLLECTIONS } from "@/lib/assistant/firebaseSafety";
import { errorResponse, getDocAsUser, requireUser } from "@/lib/server/firebaseAuth";

export const runtime = "nodejs";
export const maxDuration = 120;

// Hands a chat-uploaded file to Claude: the browser uploads to Storage (Vercel caps request bodies at
// 4.5 MB), then this route fetches it by download URL, converts it if needed, and uploads it to the
// Anthropic Files API. It never writes to Firebase.

const MAX_TEXT_CHARS = 400_000;
const MAX_DATA_ROWS = 5_000;
const MAX_SCANNED_ROWS = 50_000;
const MAX_COLS = 200;
const UNREADABLE = "Couldn't read this file — it may be corrupted or password-protected.";

class BadFile extends Error {}

function notConfigured(): Response {
  return Response.json(
    { error: "The assistant isn't configured yet — add ANTHROPIC_API_KEY to your server environment." },
    { status: 503 }
  );
}

/** SSRF guard: only our own bucket's fileManager/chat-uploads/<fileId>/<name> objects may be fetched. */
function checkDownloadUrl(downloadUrl: string, bucket: string): boolean {
  let url: URL;
  try {
    url = new URL(downloadUrl);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.host !== "firebasestorage.googleapis.com") return false;
  const prefix = `/v0/b/${bucket}/o/`;
  if (!url.pathname.startsWith(prefix)) return false;
  let objectPath: string;
  try {
    objectPath = decodeURIComponent(url.pathname.slice(prefix.length));
  } catch {
    return false;
  }
  if (!objectPath.startsWith("fileManager/chat-uploads/")) return false;
  const segments = objectPath.split("/");
  if (segments.length !== 4) return false;
  return !segments.some((s) => s === "" || s === "." || s === "..");
}

type CellLike = unknown;

/** Recursive and never "[object Object]": formulas, rich text and hyperlinks all reduce to their text. */
function cellToString(v: CellLike): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? "" : v.toISOString().slice(0, 10);
  if (typeof v === "number" || typeof v === "string" || typeof v === "boolean") return String(v);
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if ("result" in o) return cellToString(o.result);
    if (Array.isArray(o.richText)) return (o.richText as { text?: string }[]).map((p) => p.text ?? "").join("");
    if ("text" in o) return typeof o.text === "string" ? o.text : cellToString(o.text);
    if ("error" in o) return String(o.error);
  }
  return "";
}

function csvQuote(s: string): string {
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function xlsxToText(buf: Buffer): Promise<{ text: string; truncated: boolean }> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as Parameters<typeof wb.xlsx.load>[0]);
  const parts: string[] = [];
  let anyTruncated = false;
  wb.eachSheet((ws) => {
    const lines: string[] = [];
    let truncated = false;
    // A plain loop (not eachRow) so it can stop early: a formatted sheet can report 16,384 columns
    // and hundreds of thousands of styled-but-empty rows.
    const lastRow = Math.min(ws.rowCount, MAX_SCANNED_ROWS);
    for (let r = 1; r <= lastRow; r++) {
      const row = ws.getRow(r);
      const width = Math.min(row.cellCount, MAX_COLS); // this row's own width, not the sheet's
      const cells: string[] = [];
      for (let c = 1; c <= width; c++) cells.push(cellToString(row.getCell(c).value));
      while (cells.length && cells[cells.length - 1] === "") cells.pop(); // trim trailing empties
      if (cells.length === 0) continue; // formatted-but-empty row
      if (lines.length === MAX_DATA_ROWS) {
        truncated = true;
        break;
      }
      lines.push(cells.map(csvQuote).join(","));
    }
    if (truncated || ws.rowCount > MAX_SCANNED_ROWS) {
      lines.push(`… (truncated after ${lines.length} rows)`);
      anyTruncated = true;
    }
    parts.push(`### Sheet: ${ws.name}\n${lines.join("\n")}`);
  });
  return { text: parts.join("\n\n"), truncated: anyTruncated };
}

async function docxToText(buf: Buffer, name: string): Promise<string> {
  const result = await mammoth.convertToHtml(
    { buffer: buf },
    {
      // Images are dropped during conversion, so no base64 is produced.
      convertImage: mammoth.images.imgElement(async () => ({ src: "" })),
      // Never let a document reference files on the server.
      externalFileAccess: false,
    }
  );
  const html = result.value.replace(/<img\b[^>]*>/gi, "");
  return `Converted from Word document "${name}" (HTML):\n\n${html}`;
}

export async function POST(request: Request) {
  try {
    await requireUser(request);
  } catch (err) {
    return errorResponse(err);
  }
  if (!process.env.ANTHROPIC_API_KEY) return notConfigured();

  let downloadUrl = "";
  let name = "";
  try {
    const body = (await request.json()) as { downloadUrl?: unknown; name?: unknown };
    downloadUrl = typeof body.downloadUrl === "string" ? body.downloadUrl : "";
    name = typeof body.name === "string" ? body.name.slice(0, 200) : "";
  } catch {
    return Response.json({ error: "Invalid request body." }, { status: 400 });
  }

  const bucket = process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET ?? "";
  if (!bucket) return Response.json({ error: "Storage isn't configured on the server." }, { status: 503 });
  if (!checkDownloadUrl(downloadUrl, bucket)) return Response.json({ error: "That file location isn't allowed." }, { status: 403 });

  const kind = chatKindOf(name);
  if (!kind) return Response.json({ error: "This file type isn't supported." }, { status: 400 });

  let buf: Buffer;
  try {
    const res = await fetch(downloadUrl, { cache: "no-store", signal: request.signal });
    if (!res.ok) return Response.json({ error: "Couldn't fetch the uploaded file." }, { status: 502 });
    buf = Buffer.from(await res.arrayBuffer());
  } catch {
    return Response.json({ error: "Couldn't fetch the uploaded file." }, { status: 502 });
  }
  if (buf.length === 0) return Response.json({ error: "This file is empty" }, { status: 400 });
  if (buf.length > CHAT_MAX_BYTES) return Response.json({ error: "This file is larger than 20 MB." }, { status: 413 });

  const client = new Anthropic();
  let upload: Parameters<typeof client.files.upload>[0];
  let truncated = false;
  try {
    if (kind === "pdf") {
      // A PDF starts with "%PDF-" (allowing a little leading junk, as readers do).
      if (!buf.subarray(0, 1024).toString("latin1").includes("%PDF-")) throw new BadFile(UNREADABLE);
      upload = { file: await toFile(buf, name, { type: "application/pdf" }) };
    } else {
      let text: string;
      if (kind === "docx") text = await docxToText(buf, name);
      else if (kind === "xlsx") ({ text, truncated } = await xlsxToText(buf));
      else text = buf.toString("utf8");

      if (!text.trim()) throw new BadFile("This file has no readable text.");
      if (text.length > MAX_TEXT_CHARS) {
        text = `${text.slice(0, MAX_TEXT_CHARS)}\n… (truncated)`;
        truncated = true;
      }
      const baseName = name.replace(/\.[^.]+$/, "") || "file";
      upload = { file: await toFile(Buffer.from(text, "utf8"), `${baseName}.txt`, { type: "text/plain" }) };
    }
  } catch (err) {
    // Corrupt, password-protected or unreadable files are the user's problem to fix, not a server error.
    return Response.json({ error: err instanceof BadFile ? err.message : UNREADABLE }, { status: 400 });
  }

  try {
    const meta = await client.files.upload(upload);
    if (request.signal.aborted) {
      // The browser gave up (chip removed) — don't leave an orphan copy at Anthropic.
      await client.files.delete(meta.id).catch(() => {});
      return Response.json({ error: "Cancelled." }, { status: 499 });
    }
    return Response.json({ anthropicFileId: meta.id, truncated });
  } catch (err) {
    if (err instanceof Anthropic.APIError && err.status === 400) {
      return Response.json({ error: UNREADABLE }, { status: 400 });
    }
    return Response.json({ error: "Couldn't hand the file to the assistant — try again." }, { status: 502 });
  }
}

/** Deletes the Anthropic copy of a chat upload. Never trusts an Anthropic id from the browser: it reads the
 * file doc AS THE CALLER (rules allow only the owner or an admin) and uses the id stored there. */
export async function DELETE(request: Request) {
  let user;
  try {
    user = await requireUser(request);
  } catch (err) {
    return errorResponse(err);
  }
  if (!process.env.ANTHROPIC_API_KEY) return notConfigured();

  const fileId = new URL(request.url).searchParams.get("fileId") ?? "";
  if (!/^[A-Za-z0-9]{1,40}$/.test(fileId)) return Response.json({ error: "Invalid file id." }, { status: 400 });

  const doc = await getDocAsUser(user, `${NEW_COLLECTIONS.files}/${fileId}`);
  if (!doc) return Response.json({ error: "Not allowed." }, { status: 403 });

  // A null field comes back as { nullValue: null }, not stringValue, and `fields` may be missing.
  const id = doc?.fields?.anthropicFileId?.stringValue ?? "";
  if (!id) return Response.json({ ok: true });
  if (!/^file_[A-Za-z0-9_-]+$/.test(id)) return Response.json({ error: "Invalid stored file id." }, { status: 400 });

  try {
    await new Anthropic().files.delete(id);
  } catch (err) {
    if (!(err instanceof Anthropic.NotFoundError)) {
      return Response.json({ error: "Couldn't delete the assistant's copy." }, { status: 502 });
    }
  }
  return Response.json({ ok: true });
}
