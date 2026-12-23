"use client";

import {
  amendmentAmountChange, appliedAmendmentFields, applyAmendment, compareTerms, detectAmendmentChanges,
  reviewSummaryFields, summariesOf, type ReviewSummaryField,
} from "@/lib/contracts/comparison";
import type { ContractTerms } from "@/lib/contracts/terms";
import type { ContractRecord } from "@/lib/contracts/transactions";
import { button, inputClass } from "./TermFields";

type Field = keyof ContractTerms;

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

function isSummaryField(field: string): field is ReviewSummaryField {
  return (reviewSummaryFields as readonly string[]).includes(field);
}

export function AmendmentChanges({
  previous, current, proposed, selected, approved, rewriting, rewritten, onSelectedChange, onApprove, onEdit, onSummaryChange,
}: {
  previous: ContractRecord;
  current: ContractRecord;
  proposed: ContractTerms;
  selected: Field[];
  approved: boolean;
  rewriting?: boolean;
  rewritten?: boolean;
  onSelectedChange: (fields: Field[]) => void;
  onApprove: () => void;
  onEdit: () => void;
  onSummaryChange?: (field: ReviewSummaryField, value: string) => void;
}) {
  if (!previous.confirmedTerms) return <p className="text-amber-900">Needs review · Previous version has no confirmed terms.</p>;
  const before = previous.confirmedTerms;
  const detected = detectAmendmentChanges(before, proposed, current.extraction);
  const appliedFields = appliedAmendmentFields(before, proposed, selected);
  const inherited = applyAmendment(before, proposed, selected);
  // Rewritten or already-confirmed summaries are the current agreement. Re-merging
  // would paste the previous summaries in front of that current text.
  const applied = rewritten || current.confirmedTerms ? { ...inherited, ...summariesOf(proposed) } : inherited;
  const rows = compareTerms(before, applied).filter((row) => appliedFields.includes(row.field));
  const amount = amendmentAmountChange(before, proposed);
  const extras = compareTerms(before, proposed).filter((row) =>
    detected.includes(row.field) && !appliedFields.includes(row.field));
  const summaryChanged = before.summary.trim() !== applied.summary.trim();

  return (
    <section className="mb-4 min-w-0 rounded-md border border-border-hairline bg-surface-2 px-3 py-2 text-xs">
      <h3 className="text-sm font-semibold">Old contract → Amendment</h3>
      <div className="my-2 grid grid-cols-2 gap-3 break-words text-text-secondary">
        <p>{previous.title}<br />Effective {previous.effectiveDate || before.startDate || "date not verified"}</p>
        <p>{current.title}<br />This amendment</p>
      </div>
      <p className="mb-2">
        AI extracted this amendment only. Edit any changed summary on the right if the AI is wrong, then
        approve the change list. Unchanged terms stay as they are, approved values update, and the
        summaries are rewritten as the current agreement.
      </p>
      {amount && <p className="mb-2 font-medium">
        Contract amount: {amount.before == null ? "Not stated" : dollars.format(amount.before)} → {dollars.format(amount.after)}
      </p>}
      {!detected.length && !selected.length && <p className="mb-2 text-amber-900">
        No commercial terms were found as changed. Check the amendment PDF before approving an empty list.
      </p>}
      {rows.map((row) => (
        <div key={row.field} className="space-y-1 border-t border-border-hairline py-2 break-words">
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            {!approved ? (
              <label className="flex cursor-pointer items-center gap-2 font-medium">
                <input type="checkbox" className="accent-series-1" checked
                  onChange={() => onSelectedChange(selected.filter((field) => field !== row.field))} />
                {row.label}
              </label>
            ) : <span className="font-medium">{row.label}</span>}
            <span className="text-text-secondary">{row.change}</span>
          </div>
          <div className="grid grid-cols-[1fr_auto_1fr] gap-2">
            <span className="min-w-0 text-text-secondary">{row.before}</span>
            <span aria-hidden="true" className="text-text-muted">→</span>
            {onSummaryChange && isSummaryField(row.field)
              ? <textarea aria-label={`${row.label} after`} className={`${inputClass} min-w-0`} rows={6}
                value={String(applied[row.field] ?? "")}
                onChange={(event) => onSummaryChange(row.field as ReviewSummaryField, event.target.value)} />
              : <span className="min-w-0">{row.after}</span>}
          </div>
        </div>
      ))}
      {summaryChanged && <div className="space-y-1 border-t border-border-hairline py-2 break-words">
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <span className="font-medium">Summary</span>
          <span className="text-text-secondary">Changed</span>
        </div>
        <div className="grid grid-cols-[1fr_auto_1fr] gap-2">
          <span className="min-w-0 text-text-secondary">{before.summary || "Not stated"}</span>
          <span aria-hidden="true" className="text-text-muted">→</span>
          {onSummaryChange
            ? <textarea aria-label="Summary after" className={`${inputClass} min-w-0`} rows={6}
              value={applied.summary} onChange={(event) => onSummaryChange("summary", event.target.value)} />
            : <span className="min-w-0">{applied.summary || "Not stated"}</span>}
        </div>
      </div>}
      {!approved && extras.length > 0 && <details className="border-t border-border-hairline pt-2">
        <summary className="cursor-pointer font-medium">Add a change that was not listed</summary>
        {extras.map((row) => (
          <label key={row.field} className="mt-2 flex cursor-pointer items-center gap-2">
            <input type="checkbox" className="accent-series-1" checked={false}
              onChange={() => onSelectedChange([...selected, row.field])} />
            {row.label}: {row.before} → {row.after}
          </label>
        ))}
      </details>}
      <div className="mt-3 flex flex-wrap gap-2">
        {!approved
          ? <button type="button" className={button} disabled={rewriting} onClick={onApprove}>Approve change list</button>
          : <>
            <p className="w-full text-text-secondary">{rewriting
              ? "Rewriting the current summaries from the original agreement and this amendment…"
              : rewritten
                ? "Change list approved. Summaries now describe the agreement as amended. Check them before confirming."
                : "Change list approved. Old values and summaries will update from this list."}</p>
            <button type="button" className={button} disabled={rewriting} onClick={onEdit}>Change the approved list</button>
          </>}
      </div>
    </section>
  );
}
