"use client";

import Link from "next/link";
import { useState } from "react";
import { historyLabel } from "@/lib/contracts/healthcare";
import { statusLabel } from "@/lib/contracts/status";
import { billsHealthcare, fringeApplies, healthcareLabel, toTerms } from "@/lib/contracts/terms";
import type { ContractRecord } from "@/lib/contracts/transactions";
import type { ContractTerms, VersionDraft } from "@/lib/contracts/types";
import { effective, linked, matchClients, normalizedName, reviewContext, reviewedTerms } from "@/lib/contracts/versions";
import { useFacilityDocs } from "@/lib/firestoreFacilities";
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
};

export function VersionReview({ current, records, raw, choice, update, restoreRate, focusDate }: Props) {
  const facilities = useFacilityDocs();
  const [query, setQuery] = useState("");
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
  const { terms, history } = reviewedTerms(previous, raw, { ...choice, manualDate: null });
  const extracted = current.extraction ? toTerms(current.extraction).fringeHealthcare : null;
  return (
    <section className="mb-4 space-y-3 rounded-md bg-surface-2 p-3">
      <h3 className="font-semibold">Agreement &amp; version</h3>
      {!fixed && <p className="text-xs text-text-secondary">{matches.length
        ? `${matches.length} possible client match${matches.length === 1 ? "" : "es"}. Check the facility and service before linking.`
        : "No automatic match. You can search for a different client or agreement."}</p>}
      <label className="block text-xs font-medium">How does this document relate to the existing agreement?
        <select className={`${inputClass} mt-1`} disabled={fixed} value={choice.relationship ?? ""}
          onChange={(e) => update({ ...choice, relationship: e.target.value as VersionDraft["relationship"],
            targetId: null, amendmentFields: [] })}>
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
            onChange={(e) => update({ ...choice, targetId: e.target.value || null, amendmentFields: [] })}>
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
            onChange={(e) => update({ ...choice, effectiveDate: e.target.value || null })} />
        </label>
        {previous && <TermComparison previous={previous} current={current} proposed={raw}
          effectiveDate={choice.effectiveDate} amendment={amendment} changedFields={choice.amendmentFields ?? []}
          records={records} onFieldsChange={(amendmentFields) => update({
            ...choice, amendmentFields, manualRate: !!choice.manualRate && amendmentFields.includes("fringeHealthcare"),
          })} />}
        {next && !fixed && <p className="text-amber-800">This version precedes {next.title} ({effective(next)}).
          {!previous && " It will become the original agreement. The selected relationship applies to the following document."}
          {" "}Later comparisons will be recalculated.</p>}
        {next?.confirmedTerms && !fixed && <details>
          <summary className="cursor-pointer">Compare with the following version</summary>
          <TermComparison previous={{ ...current, confirmedTerms: terms, effectiveDate: choice.effectiveDate }}
            current={next} proposed={next.confirmedTerms} effectiveDate={effective(next)}
            amendment={next.relationship === "amendment"} changedFields={next.amendmentFields ?? []} records={records} />
        </details>}
        {fringeApplies(terms) && (billsHealthcare(terms) || choice.manualDate || choice.manualRate ||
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
