"use client";

import Link from "next/link";
import { useState } from "react";
import { appliedAmendmentFields, detectAmendmentChanges, type ReviewSummaryField } from "@/lib/contracts/comparison";
import { extractedEffectiveDate, suggestedEffectiveDate } from "@/lib/contracts/effectiveDate";
import { historyLabel } from "@/lib/contracts/healthcare";
import { statusLabel } from "@/lib/contracts/status";
import { billsHealthcare, fringeApplies, healthcareLabel, toTerms } from "@/lib/contracts/terms";
import type { ContractRecord } from "@/lib/contracts/transactions";
import type { ContractTerms, VersionDraft } from "@/lib/contracts/types";
import { effective, linked, matchClients, normalizedName, reviewContext, reviewedTerms } from "@/lib/contracts/versions";
import { useFacilityDocs } from "@/lib/firestoreFacilities";
import { AmendmentChanges } from "./AmendmentChanges";
import { TermComparison } from "./TermComparison";
import { button, human, inputClass } from "./TermFields";

type Props = {
  focusDate?: boolean;
  current: ContractRecord;
  records: ContractRecord[];
  raw: ContractTerms;
  choice: VersionDraft;
  update: (choice: VersionDraft) => void;
  restoreRate: (rate: ContractTerms["fringeHealthcare"]) => void;
  rewriting?: boolean;
  onApproveAmendment: (fields: (keyof ContractTerms)[]) => void;
  onEditAmendment: () => void;
  onSummaryChange?: (field: ReviewSummaryField, value: string) => void;
};

export function VersionReview({
  current, records, raw, choice, update, restoreRate, focusDate, rewriting, onApproveAmendment, onEditAmendment, onSummaryChange,
}: Props) {
  const facilities = useFacilityDocs();
  const [query, setQuery] = useState("");
  const [touched, setTouched] = useState(false);
  const fixed = linked(current);
  const duplicate = choice.relationship === "duplicate";
  const independent = choice.relationship === "independent";
  const amendment = choice.relationship === "amendment";
  const { previous, next, target } = reviewContext(records, current, choice);
  const options = records.filter((d) => d.id !== current.id && !d.deleting && (duplicate || d.confirmedTerms));
  const matches = matchClients(options, raw.clientName, raw.facilityId);
  function describe(d: ContractRecord) {
    const t = d.confirmedTerms ?? d.terms;
    const facility = t?.facilityId ?? d.pendingFacilityId;
    return [d.title, t?.clientName !== d.title && t?.clientName,
      facility && (facilities?.[facility]?.name ?? facility), t?.serviceLines.map(human).join(", "),
      `${effective(d) ?? "?"} – ${t?.endDate ?? "?"}`, statusLabel(d), d.fileName].filter(Boolean).join(" · ");
  }
  const visible = options.filter((d) => d.id === choice.targetId || normalizedName(describe(d)).includes(normalizedName(query)))
    .sort((a, b) => Number(matches.includes(b)) - Number(matches.includes(a)));
  const pendingAmendment = amendment && !!previous?.confirmedTerms && !choice.changesApproved && !current.confirmedTerms;
  const reviewChoice = pendingAmendment ? { ...choice, amendmentFields: [] } : choice;
  const { terms, history } = reviewedTerms(previous, raw, { ...reviewChoice, manualDate: null });
  const extracted = current.extraction ? toTerms(current.extraction).fringeHealthcare : null;
  const detected = amendment && previous?.confirmedTerms && choice.effectiveDate && !current.confirmedTerms
    ? detectAmendmentChanges(previous.confirmedTerms, raw, current.extraction) : [];
  const selected = amendment && !touched && !choice.changesApproved && !current.confirmedTerms && !(choice.amendmentFields?.length)
    ? detected : (choice.amendmentFields ?? []);

  function resetLink(next: VersionDraft) {
    const dated = { ...next, effectiveDate: next.effectiveDate || suggestedEffectiveDate(current.extraction, raw, next.relationship) };
    const context = reviewContext(records, current, dated);
    const fields = dated.relationship === "amendment" && context.previous?.confirmedTerms && dated.effectiveDate && !current.confirmedTerms
      ? detectAmendmentChanges(context.previous.confirmedTerms, raw, current.extraction) : [];
    setTouched(false);
    update({ ...dated, amendmentFields: fields, changesApproved: false, summariesRewritten: false });
  }
  const extractedDate = extractedEffectiveDate(current.extraction);

  return (
    <section className="mb-4 space-y-3 rounded-md bg-surface-2 p-3">
      <h3 className="font-semibold">Agreement &amp; version</h3>
      {!fixed && <p className="text-xs text-text-secondary">{matches.length
        ? `${matches.length} possible client match${matches.length === 1 ? "" : "es"}. Check the facility and service before linking.`
        : "No automatic match. You can search for a different client or agreement."}</p>}
      <label className="block text-xs font-medium">How does this document relate to the existing agreement?
        <select className={`${inputClass} mt-1`} disabled={fixed} value={choice.relationship ?? ""}
          onChange={(e) => resetLink({ ...choice, relationship: e.target.value as VersionDraft["relationship"], targetId: null })}>
          <option value="" disabled>Choose a relationship</option>
          {!current.confirmedTerms && <option value="duplicate">Already ingested document</option>}
          <option value="independent">New independent agreement</option>
          <option value="renewal">Renewal</option>
          <option value="amendment">Amendment</option>
          <option value="replacement">Replacement agreement</option>
        </select>
      </label>
      {!fixed && choice.relationship && (!!options.length || !independent) && <>
        <input type="search" aria-label="Search existing contracts" placeholder="Search client, facility, file or service…"
          className={inputClass} value={query} onChange={(e) => setQuery(e.target.value)} />
        <label className="block text-xs font-medium">{independent ? "Same client as (optional, histories stay separate)" : duplicate ? "Existing document" : "Agreement to link"}
          <select className={`${inputClass} mt-1`} value={choice.targetId ?? ""}
            onChange={(e) => resetLink({ ...choice, targetId: e.target.value || null })}>
            <option value="">{independent ? "Separate client" : "Choose the exact document"}</option>
            {visible.map((d) => <option key={d.id} value={d.id}>{matches.includes(d) ? "Suggested · " : ""}{describe(d)}</option>)}
          </select>
        </label>
      </>}
      {target && <Link className="block break-words text-series-1 hover:underline" href={`/contracts/${target.id}`} target="_blank">
        Open existing: {describe(target)} ↗
      </Link>}
      {duplicate ? <p>Only this unconfirmed upload will be discarded. The existing document stays unchanged.</p> : <>
        <label className="block text-xs font-medium">Verified effective date of these terms
          <input type="date" disabled={fixed} className={`${inputClass} mt-1`} value={choice.effectiveDate ?? ""}
            onChange={(e) => resetLink({ ...choice, effectiveDate: e.target.value || null })} />
        </label>
        {extractedDate && <p className="text-xs text-text-secondary">
          AI date {extractedDate.value} from p.{extractedDate.page || "?"}: {extractedDate.quote || "extracted from this document"}
          {choice.effectiveDate === extractedDate.value ? " Confirm or edit it." : ` Current version date is ${choice.effectiveDate}.`}
        </p>}
        {!extractedDate && amendment && choice.effectiveDate && choice.effectiveDate === raw.signedDate &&
          <p className="text-xs text-text-secondary">
            No separate effective date was extracted. This uses the signed date {raw.signedDate}. Confirm or edit it.
          </p>}
        {amendment && !choice.effectiveDate && <p className="text-xs text-text-secondary">
          Confirm this is an amendment, choose the existing agreement, then confirm the effective date.
        </p>}
        {previous && amendment && choice.effectiveDate && previous.confirmedTerms &&
          <AmendmentChanges previous={previous} current={current} proposed={raw}
            selected={selected} approved={!!choice.changesApproved || !!current.confirmedTerms}
            onSelectedChange={(amendmentFields) => {
              setTouched(true);
              update({ ...choice, amendmentFields, changesApproved: false });
            }}
            rewriting={rewriting}
            rewritten={!!choice.summariesRewritten}
            onApprove={() => onApproveAmendment(appliedAmendmentFields(previous.confirmedTerms!, raw, selected))}
            onEdit={onEditAmendment}
            onSummaryChange={onSummaryChange} />}
        {previous && !amendment && <TermComparison previous={previous} current={current} proposed={raw}
          effectiveDate={choice.effectiveDate} amendment={false} changedFields={[]} records={records}
          onSummaryChange={onSummaryChange} />}
        {next && !fixed && <p className="text-amber-800">This version precedes {next.title} ({effective(next)}).
          {!previous && " It will become the original agreement. The selected relationship applies to the following document."}
          {" "}Later comparisons will be recalculated.</p>}
        {next?.confirmedTerms && !fixed && <details>
          <summary className="cursor-pointer">Compare with the following version</summary>
          <TermComparison previous={{ ...current, confirmedTerms: terms, effectiveDate: choice.effectiveDate }}
            current={next} proposed={next.confirmedTerms} effectiveDate={effective(next)}
            amendment={next.relationship === "amendment"} changedFields={next.amendmentFields ?? []} records={records} />
        </details>}
        {!pendingAmendment && fringeApplies(terms) && (billsHealthcare(terms) || choice.manualDate || choice.manualRate ||
          (previous?.confirmedTerms && billsHealthcare(previous.confirmedTerms))) &&
          <div className="space-y-2 border-t border-border-hairline pt-3">
            <p>Healthcare: {healthcareLabel(terms)} {choice.manualRate && "· Manual rate"}</p>
            <p className="text-xs">Calculated history: {historyLabel(history)}</p>
            {choice.manualDate && history.lastIncrease && choice.manualDate < history.lastIncrease &&
              <p className="text-amber-800">The later verified increase on {history.lastIncrease} takes precedence.</p>}
            <label className="block text-xs font-medium">Last healthcare increase (manual fallback)
              <input type="date" autoFocus={focusDate} className={`${inputClass} mt-1`} value={choice.manualDate ?? ""}
                onChange={(e) => update({ ...choice, manualDate: e.target.value || null })} />
            </label>
            {(choice.manualDate || choice.manualRate) && <>
              <label className="block text-xs font-medium">Reason for manual correction
                <input className={`${inputClass} mt-1`} maxLength={300} value={choice.manualReason ?? ""}
                  onChange={(e) => update({ ...choice, manualReason: e.target.value })} />
              </label>
              {choice.manualDate && <button type="button" className={button} onClick={() =>
                update({ ...choice, manualDate: null, manualReason: choice.manualRate ? choice.manualReason : "" })
              }>Use calculated history</button>}
              {choice.manualRate && <button type="button" className={button} onClick={() => {
                restoreRate(extracted);
                update({ ...choice, manualRate: false, manualReason: choice.manualDate ? choice.manualReason : "" });
              }}>Restore extracted rate: {healthcareLabel({ ...raw, fringeHealthcare: extracted })}</button>}
            </>}
          </div>}
      </>}
    </section>
  );
}
