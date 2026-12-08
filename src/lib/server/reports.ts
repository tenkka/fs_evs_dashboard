import sanitizeHtml from "sanitize-html";
import ExcelJS from "exceljs";
import puppeteer, { type Browser } from "puppeteer-core";
import type { GenerateFileInput } from "@/lib/assistant/fileSchemas";
import { HttpError } from "./firebaseAuth";

// Server-only helpers for the generate_file tool (T2.2): the model's HTML is untrusted, so it is always
// sanitized to a small tag/class allow-list before it reaches Chromium or the DOCX converter.

const ALLOWED_TAGS = [
  "h2", "h3", "h4", "p", "strong", "em", "ul", "ol", "li", "table", "thead", "tbody", "tr", "th", "td",
  "div", "span", "br", "hr", "blockquote", "small",
];
const ALLOWED_CLASSES = [
  "summary", "kpi-grid", "kpi", "label", "value", "delta", "num", "total", "positive", "negative", "callout", "note", "page-break",
];

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function generatedDate(): string {
  return new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/Phoenix" });
}

// ── DOCX inline styles (html-to-docx ignores stylesheet classes) ────────────────────────────────────

const BORDER = "1px solid #d1d5db";

function docxStyleFor(tag: string, classes: Set<string>): string {
  const s: string[] = [];
  const num = classes.has("num");
  if (tag === "table") s.push("border-collapse:collapse;width:100%");
  if (tag === "th") s.push(`background-color:#1f3a5f;color:#ffffff;font-weight:bold;padding:4pt;border:${BORDER}`);
  if (tag === "td") s.push(`padding:4pt;border:${BORDER}`);
  if ((tag === "th" || tag === "td") && num) s.push("text-align:right");
  if (tag === "td" && classes.has("total")) s.push("font-weight:bold;border-top:2px solid #1f3a5f");
  if (tag === "div") {
    if (classes.has("summary")) s.push("background-color:#f3f6fa;padding:6pt;border-left:3pt solid #1f3a5f");
    if (classes.has("callout")) s.push(`background-color:#fffbeb;padding:6pt;border:1px solid #fcd34d`);
    if (classes.has("kpi")) s.push("border:1px solid #e5e7eb;padding:6pt");
    if (classes.has("label")) s.push("color:#6b7280;font-size:8pt");
    if (classes.has("value")) s.push("font-weight:bold;font-size:14pt");
    if (classes.has("page-break")) s.push("page-break-before:always");
  }
  if (classes.has("positive")) s.push("color:#047857");
  if (classes.has("negative")) s.push("color:#b91c1c");
  if (classes.has("note")) s.push("color:#6b7280;font-size:9pt");
  return s.join(";");
}

const ANY = [/.*/];
const DOCX_ALLOWED_STYLES = {
  "*": {
    color: ANY,
    "background-color": ANY,
    "font-weight": ANY,
    "font-size": ANY,
    "text-align": ANY,
    padding: ANY,
    border: ANY,
    "border-top": ANY,
    "border-left": ANY,
    "border-collapse": ANY,
    width: ANY,
    "page-break-before": ANY,
  },
};

/** transformTags sees one element at a time, so first copy each <tr class="total"> class onto its cells. */
function markTotalRowCells(html: string): string {
  return html.replace(/<tr\b([^>]*)>([\s\S]*?)<\/tr>/g, (whole, trAttrs: string, inner: string) => {
    const cls = /\bclass="([^"]*)"/.exec(trAttrs)?.[1] ?? "";
    if (!cls.split(/\s+/).includes("total")) return whole;
    const cells = inner.replace(/<(td|th)\b([^>]*)>/g, (_m, tag: string, attrs: string) => {
      if (/\bclass="/.test(attrs)) return `<${tag}${attrs.replace(/\bclass="([^"]*)"/, 'class="$1 total"')}>`;
      return `<${tag}${attrs} class="total">`;
    });
    return `<tr${trAttrs}>${cells}</tr>`;
  });
}

/** Pass 1 (both modes): tags + classes only — never a `style` from the model. Pass 2 (docx only): classes are
 * REPLACED by the fixed inline styles above, restricted to a small set of CSS properties. */
export function sanitizeReportHtml(html: string, mode: "pdf" | "docx"): string {
  const pass1 = sanitizeHtml(html, {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: { "*": ["class"], td: ["class", "colspan", "rowspan"], th: ["class", "colspan", "rowspan"] },
    allowedClasses: { "*": ALLOWED_CLASSES },
    disallowedTagsMode: "discard",
  });
  if (mode === "pdf") return pass1;

  return sanitizeHtml(markTotalRowCells(pass1), {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: { "*": ["style"], td: ["style", "colspan", "rowspan"], th: ["style", "colspan", "rowspan"] },
    allowedStyles: DOCX_ALLOWED_STYLES,
    disallowedTagsMode: "discard",
    transformTags: {
      "*": (tagName, attribs) => {
        const classes = new Set((attribs.class ?? "").split(/\s+/).filter(Boolean));
        const next: Record<string, string> = {};
        if (attribs.colspan) next.colspan = attribs.colspan;
        if (attribs.rowspan) next.rowspan = attribs.rowspan;
        const style = docxStyleFor(tagName, classes);
        if (style) next.style = style;
        return { tagName, attribs: next };
      },
    },
  });
}

// ── PDF ─────────────────────────────────────────────────────────────────────────────────────────────

const REPORT_CSS = `
  * { box-sizing: border-box; }
  body { font-family: "Inter", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; color: #1f2937; font-size: 10.5pt; line-height: 1.5; margin: 0; }
  .report-header { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 3px solid #1f3a5f; padding-bottom: 12px; margin-bottom: 18px; }
  .report-header .brand { font-size: 8.5pt; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: #1f3a5f; }
  .report-header h1 { font-size: 20pt; line-height: 1.2; margin: 4px 0 0; color: #111827; }
  .report-header .meta { font-size: 8.5pt; color: #6b7280; text-align: right; white-space: nowrap; }
  h2 { font-size: 13pt; color: #1f3a5f; margin: 22px 0 8px; padding-bottom: 4px; border-bottom: 1px solid #e5e7eb; page-break-after: avoid; }
  h3 { font-size: 11pt; color: #111827; margin: 16px 0 6px; page-break-after: avoid; }
  h4 { font-size: 10pt; color: #374151; margin: 12px 0 4px; }
  p { margin: 0 0 8px; }
  ul, ol { margin: 0 0 10px 18px; padding: 0; }
  .summary { background: #f3f6fa; border-left: 4px solid #1f3a5f; padding: 10px 14px; margin: 0 0 16px; }
  .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; margin: 8px 0 16px; }
  .kpi { border: 1px solid #e5e7eb; border-radius: 6px; padding: 10px 12px; page-break-inside: avoid; }
  .kpi .label { font-size: 8pt; text-transform: uppercase; letter-spacing: .05em; color: #6b7280; }
  .kpi .value { font-size: 15pt; font-weight: 700; color: #111827; margin-top: 2px; }
  .kpi .delta { font-size: 8.5pt; margin-top: 2px; }
  table { width: 100%; border-collapse: collapse; margin: 6px 0 14px; font-size: 9.5pt; }
  thead { display: table-header-group; }
  tr { page-break-inside: avoid; }
  th { background: #1f3a5f; color: #fff; text-align: left; font-weight: 600; padding: 6px 8px; }
  td { padding: 5px 8px; border-bottom: 1px solid #e5e7eb; vertical-align: top; }
  tbody tr:nth-child(even) td { background: #f9fafb; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  tr.total td { font-weight: 700; border-top: 2px solid #1f3a5f; background: #fff; }
  .positive { color: #047857; } .negative { color: #b91c1c; }
  .callout { border: 1px solid #fcd34d; background: #fffbeb; border-radius: 6px; padding: 8px 12px; margin: 8px 0 14px; }
  .note { font-size: 8.5pt; color: #6b7280; }
  .page-break { page-break-before: always; }
`;

/** bodyHtml must already be sanitized. */
export function buildReportHtml(title: string, bodyHtml: string, preparedFor: string): string {
  const t = escapeHtml(title);
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${t}</title><style>${REPORT_CSS}</style></head><body>
  <header class="report-header">
    <div><div class="brand">FS &amp; EVS Operations</div><h1>${t}</h1></div>
    <div class="meta">Prepared for ${escapeHtml(preparedFor)}<br>Generated ${generatedDate()}</div>
  </header>
  <main>${bodyHtml}</main>
</body></html>`;
}

/** bodyHtml must already be sanitized (docx mode). */
export function buildDocxHtml(title: string, bodyHtml: string, preparedFor: string): string {
  return `<h1>${escapeHtml(title)}</h1><p style="color:#6b7280">Prepared for ${escapeHtml(preparedFor)} · Generated ${generatedDate()}</p>${bodyHtml}`;
}

/** Local dev uses the machine's Chrome; on Vercel, @sparticuz/chromium (options per its README for v143). */
export async function launchBrowser(): Promise<Browser> {
  if (process.env.VERCEL) {
    const chromium = (await import("@sparticuz/chromium")).default;
    return puppeteer.launch({
      args: puppeteer.defaultArgs({ args: chromium.args, headless: "shell" }),
      executablePath: await chromium.executablePath(),
      headless: "shell",
    });
  }
  const executablePath = process.env.CHROME_EXECUTABLE_PATH;
  if (!executablePath) throw new HttpError(503, "Set CHROME_EXECUTABLE_PATH in .env.local to render PDFs locally.");
  return puppeteer.launch({ executablePath, headless: true });
}

// ── XLSX ────────────────────────────────────────────────────────────────────────────────────────────

type XlsxInput = Extract<GenerateFileInput, { format: "xlsx" }>;
type ColumnFormat = XlsxInput["sheets"][number]["columns"][number]["format"];

const NUM_FMT: Partial<Record<ColumnFormat, string>> = {
  number: "#,##0.##",
  currency: '"$"#,##0.00',
  percent: "0.0%",
  date: "yyyy-mm-dd",
};

function convertCell(v: string | number | null, format: ColumnFormat): string | number | Date | null {
  if (v === null) return null;
  if (format === "number" || format === "currency" || format === "percent") {
    const n = Number(v);
    return typeof v === "string" && v.trim() === "" ? v : Number.isNaN(n) ? v : n;
  }
  if (format === "date") {
    const m = typeof v === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(v) : null;
    if (!m) return v;
    // UTC: ExcelJS stores dates by their UTC value; a local-time Date shows the previous day east of UTC.
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    return Number.isNaN(d.getTime()) ? v : d;
  }
  return String(v);
}

function displayLength(v: string | number | Date | null): number {
  if (v === null) return 0;
  if (v instanceof Date) return 10;
  return String(v).length;
}

export function buildWorkbook(input: XlsxInput): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = "FS & EVS Dashboard Assistant";
  wb.title = input.title;
  const usedNames = new Set<string>();

  for (const sheet of input.sheets) {
    // Excel rejects duplicate sheet names (case-insensitive).
    let name = sheet.name;
    for (let i = 2; usedNames.has(name.toLowerCase()); i++) name = `${sheet.name.slice(0, 27)} (${i})`;
    usedNames.add(name.toLowerCase());

    const ws = wb.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
    const cols = sheet.columns;
    const header = ws.addRow(cols.map((c) => c.header));
    header.font = { bold: true, color: { argb: "FFFFFFFF" } };
    header.eachCell((cell) => {
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F3A5F" } };
    });

    const widths = cols.map((c) => c.header.length);
    for (const row of sheet.rows) {
      const values = cols.map((c, i) => convertCell(row[i] ?? null, c.format));
      const r = ws.addRow(values);
      values.forEach((v, i) => {
        widths[i] = Math.max(widths[i], displayLength(v));
        const fmt = NUM_FMT[cols[i].format];
        // Only typed values get the number format; a kept-as-string fallback stays plain text.
        if (fmt && (typeof v === "number" || v instanceof Date)) r.getCell(i + 1).numFmt = fmt;
      });
    }
    cols.forEach((_, i) => {
      ws.getColumn(i + 1).width = Math.min(widths[i] + 2, 50);
    });
    // Numeric columns so more than 26 columns work.
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  }
  return wb;
}
