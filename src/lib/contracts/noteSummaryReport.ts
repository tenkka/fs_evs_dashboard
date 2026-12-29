import { parseGenerateFileInput } from "../assistant/fileSchemas";
import { sourceLabel, statusLabels, type NoteSummary } from "./notes";

export function escapeHtml(text: string) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const lines = (text: string) => escapeHtml(text).replace(/\r?\n/g, "<br>");

export function noteSummaryReport(summary: NoteSummary, client: string) {
  const generated = summary.generatedAt.toLocaleString("en-US", { dateStyle: "long", timeStyle: "short" });
  const admins = summary.admins.map((admin) => `
<h3>Admin (${escapeHtml(admin.authorName)}):</h3>
<p><strong>Notes on it:</strong></p>
<ul>${admin.points.map((point) => {
    const where = sourceLabel(point.source, summary.documentsUsed);
    return `<li><strong>Note:</strong> ${lines(point.note)}<br><strong>Contract:</strong> ${lines(point.contractCheck)}${
      where ? ` (${escapeHtml(where)})` : ""}<br><strong>Status:</strong> ${statusLabels[point.status]}</li>`;
  }).join("")}</ul>`).join("");
  const html = `
<p class="note">${escapeHtml(client)} · Generated ${escapeHtml(generated)} by ${escapeHtml(summary.generatedByName)}${
    summary.includesRevenue ? "" : " · Revenue details left out"}</p>
<h2>Summary of Contract:</h2>
<div class="summary"><p>${lines(summary.contractSummary)}</p></div>
${admins}
<h3>Documents used</h3>
<ul>${summary.documentsUsed.map((d) => `<li>${escapeHtml(d.label)} · ${d.fullPdf ? "Full PDF read" : "Extracted terms only"}</li>`).join("")}</ul>`;
  const parsed = parseGenerateFileInput({
    format: "pdf",
    title: `Contract notes summary - ${client}`.slice(0, 120),
    filename: `Contract notes summary ${client}`.slice(0, 200),
    html,
  });
  if (!parsed.success) throw new Error("This summary is too large to export.");
  return parsed.data;
}
