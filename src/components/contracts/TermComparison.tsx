"use client";

import { applyAmendment, compareTerms, reviewSummaryFields, type ReviewSummaryField, type TermComparisonRow } from "@/lib/contracts/comparison";
import { origin, evidence } from "@/lib/contracts/clauseEvidence";
import type { ContractTerms } from "@/lib/contracts/terms";
import type { ContractRecord } from "@/lib/contracts/transactions";
import { inputClass } from "./TermFields";

type Field = keyof ContractTerms;
export type TermComparisonProps = {
  previous: ContractRecord;
  current: ContractRecord;
  proposed: ContractTerms;
  effectiveDate: string | null;
  amendment: boolean;
  changedFields: Field[];
  onFieldsChange?: (fields: Field[]) => void;
  onSummaryChange?: (field: ReviewSummaryField, value: string) => void;
  records: ContractRecord[];
};

function Evidence({ side, item }: { side: string; item: ReturnType<typeof evidence> }) {
  const { record, source, issue } = item;
  return (
    <div className="mt-1">
      <span className="font-medium">{side}:</span> {record?.title}
      {record?.effectiveDate && ` · Effective ${record.effectiveDate}`}
      {source && source.page > 0 && ` · p.${source.page}`}
      {issue && <span className="text-amber-900"> · {issue}</span>}
      {source?.quote && <blockquote className="mt-1 border-l-2 border-border-hairline pl-2">{source.quote}</blockquote>}
    </div>
  );
}

const primary = new Set<Field>([
  "revenueModel", "managementFeeFlat", "managementFeeFlatPeriod", "managementFeePct",
  "fringeHealthcare", "fringePct", "fringeIncludes", "fringeWageTax", "fringeWorkersComp",
  "escalationPresent", "escalationType", "escalationCapPct", "escalationAppliesTo",
]);

function isSummaryField(field: string): field is ReviewSummaryField {
  return (reviewSummaryFields as readonly string[]).includes(field);
}

export function TermComparison({
  previous, current, proposed, effectiveDate, amendment, changedFields, onFieldsChange, onSummaryChange, records,
}: TermComparisonProps) {
  if (!previous.confirmedTerms) return <p className="text-amber-900">Needs review · Previous version has no confirmed terms.</p>;
  const before = previous.confirmedTerms;
  // Confirmed amendment terms are already the current agreement. Re-applying
  // would concatenate the previous summaries onto the rewritten current text.
  const after = amendment && !current.confirmedTerms ? applyAmendment(before, proposed, changedFields) : proposed;
  const rows = compareTerms(before, after);
  const drafts = new Map(amendment ? compareTerms(before, proposed).map((row) => [row.field, row]) : []);
  const byId = new Map(records.map((record) => [record.id, record]));
  const secondary = rows.filter(({ field }) => !primary.has(field));
  const selected = secondary.filter(({ field }) => changedFields.includes(field));

  function compare(row: TermComparisonRow) {
    const { field, label, change } = row;
    const apply = changedFields.includes(field);
    const inherited = amendment && !apply && field !== "signedDate";
    const draft = drafts.get(field);
    const remove = draft?.missingAfter && !row.missingBefore;
    const old = evidence(origin(previous, field, byId), field, before);
    const next = evidence(current, field, proposed);
    const issues = [old.issue, !inherited && next.issue];
    // Annual comparisons depend on both the amount and its (independently
    // selectable) billing period, potentially from separate source documents.
    if (field === "managementFeeFlat") {
      const period = "managementFeeFlatPeriod";
      issues.push(evidence(origin(previous, period, byId), period, before).issue);
      if (!amendment || changedFields.includes(period)) issues.push(evidence(current, period, proposed).issue);
    }
    const issue = issues.find(Boolean);
    const review = issue || change.startsWith("Needs review");
    const result = remove && apply ? "Removed · Needs review"
      : issue ? `Needs review · ${issue}` : change;
    // Preserve the arithmetic while the reviewer corrects a misread value,
    // without presenting an unsupported increase as established.
    const provisional = issue && /^(Increased|Decreased) · /.test(change) && change.split(" · ")[1];
    return (
      <div key={field} className="space-y-1 border-t border-border-hairline py-2 break-words">
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          {amendment && onFieldsChange ? (
            <label className="flex cursor-pointer items-center gap-2 font-medium">
              <input type="checkbox" className="accent-series-1" checked={apply}
                onChange={(event) => onFieldsChange(event.target.checked
                  ? [...changedFields, field] : changedFields.filter((key) => key !== field))} />
              {remove ? `Remove ${label}` : label}
            </label>
          ) : <span className="font-medium">{label}</span>}
          <span className={review ? "font-medium text-amber-900" : "text-text-secondary"}>{result}</span>
        </div>
        <div className="grid grid-cols-[1fr_auto_1fr] gap-2 tabular-nums">
          <span className="min-w-0 text-text-secondary">{row.before}</span>
          <span aria-hidden="true" className="text-text-muted">→</span>
          {onSummaryChange && isSummaryField(field) && change !== "Unchanged"
            ? <textarea aria-label={`${label} after`} className={`${inputClass} min-w-0`} rows={6}
              value={String(after[field] ?? "")}
              onChange={(event) => onSummaryChange(field as ReviewSummaryField, event.target.value)} />
            : <span className="min-w-0">{row.after}{inherited && <span className="text-text-secondary"> · Inherited</span>}</span>}
        </div>
        {provisional && <p className="text-text-secondary">Unverified difference: {provisional}</p>}
        {inherited && draft && !draft.missingAfter && draft.after !== row.after &&
          <p className="text-series-1">Amendment draft: {draft.after}</p>}
        <details className="text-text-secondary">
          <summary className="cursor-pointer">
            {inherited ? `Inherited from ${old.record?.title ?? "unknown version"}` : "Sources"}
            {old.source && old.source.page > 0 && ` · p.${old.source.page}`}
            {!inherited && next.source && next.source.page > 0 && ` → p.${next.source.page}`}
          </summary>
          <Evidence side={inherited ? "Previous and proposed" : "Previous"} item={old} />
          {(!inherited || next.source?.found) && <Evidence side={inherited ? "Unselected draft" : "Proposed"} item={next} />}
        </details>
      </div>
    );
  }

  return (
    <section className="mb-4 min-w-0 rounded-md border border-border-hairline bg-surface-2 px-3 py-2 text-xs">
      <h3 className="text-sm font-semibold">Previous → Proposed</h3>
      <div className="my-2 grid grid-cols-2 gap-3 break-words text-text-secondary">
        <p>{previous.title}<br />Effective {previous.effectiveDate || before.startDate || "date not verified"}</p>
        <p>{current.title}<br />Effective {effectiveDate || "date not verified"}</p>
      </div>
      {amendment && <p className="mb-2">
        Unchanged terms keep their previous values and sources. Approved changes update the old values and summaries.
      </p>}
      <p className="mb-2 text-text-secondary">A fringe increase or permission to escalate does not establish a healthcare increase.</p>
      {rows.filter(({ field }) => primary.has(field)).map(compare)}
      <details className="border-t border-border-hairline pt-2">
        <summary className="cursor-pointer font-medium">
          Dates, parties and other terms{amendment && ` · ${selected.length} selected`}
        </summary>
        {secondary.map(compare)}
      </details>
      {onSummaryChange && before.summary.trim() !== after.summary.trim() &&
        <div className="space-y-1 border-t border-border-hairline py-2 break-words">
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <span className="font-medium">Summary</span>
            <span className="text-text-secondary">Changed</span>
          </div>
          <div className="grid grid-cols-[1fr_auto_1fr] gap-2">
            <span className="min-w-0 text-text-secondary">{before.summary || "Not stated"}</span>
            <span aria-hidden="true" className="text-text-muted">→</span>
            <textarea aria-label="Summary after" className={`${inputClass} min-w-0`} rows={6}
              value={after.summary} onChange={(event) => onSummaryChange("summary", event.target.value)} />
          </div>
        </div>}
    </section>
  );
}
