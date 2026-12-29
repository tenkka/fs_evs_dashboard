"use client";

import { useState } from "react";
import { useAuthedUser } from "@/lib/UserContext";
import { sourceLabel, statusLabels, summaryText, type NoteSummary, type PointStatus } from "@/lib/contracts/notes";
import { downloadNoteSummaryPdf, errorText } from "@/lib/contracts/notesStore";
import { button } from "./TermFields";

const tone: Record<PointStatus, string> = {
  supported: "bg-status-good/15 text-status-good",
  conflicts: "bg-status-critical/15 text-status-critical",
  not_in_contract: "bg-surface-2 text-text-secondary border border-border-hairline",
  action: "bg-series-1/10 text-series-1",
};

export function NoteSummaryView({ summary, client, stale, onAssign, onEmail, onOpen }: {
  summary: NoteSummary;
  client: string;
  stale: boolean;
  onAssign: (text: string) => void;
  onEmail: (text: string) => void;
  onOpen: (contractId: string, page: number | null) => void;
}) {
  const { persona } = useAuthedUser();
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const text = summaryText(summary);

  async function pdf() {
    setBusy(true);
    setError("");
    try { await downloadNoteSummaryPdf(persona, summary, client); }
    catch (e) { setError(errorText(e, "Could not create the PDF. Retry.")); }
    finally { setBusy(false); }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch { setError("Could not copy the summary."); }
  }

  return (
    <section className="space-y-4 rounded-lg border border-border-hairline p-4" aria-labelledby="note-summary-title">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="note-summary-title" className="text-base font-semibold">AI summary of notes</h3>
        <span className="text-xs text-text-secondary">
          Generated {summary.generatedAt.toLocaleString("en-US")} by {summary.generatedByName}
          {!summary.includesRevenue && " · Revenue details left out"}
        </span>
      </div>
      {stale && (
        <p role="status" className="rounded-md bg-status-warning/15 p-3">
          <strong>Out of date.</strong> The notes or contract terms changed after this summary was generated. Generate it again.
        </p>
      )}
      <div>
        <p className="font-semibold">Summary of Contract:</p>
        <p className="mt-1 whitespace-pre-wrap break-words leading-relaxed">{summary.contractSummary}</p>
      </div>
      {summary.admins.map((admin) => (
        <div key={admin.authorUid} className="space-y-2">
          <p className="font-semibold">Admin ({admin.authorName}):</p>
          <p className="text-text-secondary">Notes on it:</p>
          <ul className="space-y-2">
            {admin.points.map((point, i) => (
              <li key={i} className="space-y-1 rounded-md bg-surface-2 p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="min-w-0 flex-1 break-words"><span className="font-medium">Note:</span> {point.note}</p>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${tone[point.status]}`}>{statusLabels[point.status]}</span>
                </div>
                <p className="break-words text-text-secondary">
                  <span className="font-medium text-text-primary">Contract:</span> {point.contractCheck}
                  {point.source && <>{" "}
                    <button type="button" className="text-series-1 hover:underline" onClick={() => onOpen(point.source!.contractId, point.source!.page)}>
                      ({sourceLabel(point.source, summary.documentsUsed)})
                    </button>
                  </>}
                </p>
              </li>
            ))}
          </ul>
        </div>
      ))}
      <div className="text-xs text-text-secondary">
        <p className="font-medium">Documents used</p>
        <ul className="mt-1 space-y-0.5">
          {summary.documentsUsed.map((d) => <li key={d.contractId}>{d.label} · {d.fullPdf ? "Full PDF read" : "Extracted terms only"}</li>)}
        </ul>
      </div>
      {error && <p role="alert" className="text-status-critical">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={busy} onClick={pdf}>{busy ? "Creating PDF…" : "Download PDF"}</button>
        <button type="button" className={button} onClick={copy}>{copied ? "Copied" : "Copy text"}</button>
        <button type="button" className={button} onClick={() => onAssign(text)}>Assign as task</button>
        <button type="button" className={button} onClick={() => onEmail(text)}>Email</button>
      </div>
    </section>
  );
}
