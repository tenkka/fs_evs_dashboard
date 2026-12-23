"use client";

import { FileText } from "lucide-react";
import { ContractExtractionSchema, termSources, type ContractExtraction } from "@/lib/contracts/extractionSchema";
import { attentionFields, diffTerms, fringeFields, fringeLabel, relevantFields } from "@/lib/contracts/terms";
import type { ContractTerms, FringeTerm } from "@/lib/contracts/types";
import { useFacilityDocs } from "@/lib/firestoreFacilities";

type Key = keyof ContractTerms;
const groups: [string, Key[]][] = [
  ["Document", ["documentType", "executionStatus", "signedDate"]],
  ["Parties", ["clientName", "issiEntityName", "clientState"]],
  ["Category", ["segment", "serviceLines"]],
  ["Term", ["startDate", "endDate", "initialTermMonths", "renewalType", "renewalTermMonths", "nonRenewalNoticeDays", "nonRenewalNoticeMaxDays"]],
  ["Termination", ["forCauseAllowed", "forCauseCureDays", "withoutCauseAllowed", "withoutCauseNoticeDays", "terminationSummary"]],
  ["Revenue", ["revenueModel", "managementFeeFlat", "managementFeeFlatPeriod", "managementFeePct", "fringePct", "fringeIncludes",
    ...fringeFields, "wagesPassedThrough", "paymentTermsDays", "revenueSummary"]],
  ["Escalation", ["escalationPresent", "escalationType", "escalationCapPct", "escalationAppliesTo", "escalationSummary"]],
  ["Links", ["facilityId", "lastHealthcareIncreaseDate"]],
  ["Summary", ["summary"]],
];
const schema = ContractExtractionSchema.shape;
const revenue = schema.revenue.shape;
const choices: Partial<Record<Key, string[]>> = {
  documentType: schema.document.shape.documentType.options,
  executionStatus: schema.document.shape.executionStatus.options,
  segment: schema.segment.shape.value.options,
  serviceLines: schema.serviceLines.shape.value.element.options,
  renewalType: schema.renewal.shape.type.shape.value.options,
  revenueModel: revenue.model.shape.value.options,
  managementFeeFlatPeriod: revenue.managementFeeFlatPeriod.shape.value.options,
  fringeIncludes: revenue.fringeIncludes.shape.value.element.options,
  escalationType: schema.escalation.shape.type.shape.value.options,
  escalationAppliesTo: schema.escalation.shape.appliesTo.shape.value.element.options,
};
const names: Partial<Record<Key, string>> = {
  executionStatus: "Document status", signedDate: "Signed date", issiEntityName: "ISSI entity", facilityId: "Facility",
  managementFeeFlat: "Flat fee ($)", managementFeeFlatPeriod: "Fee period", managementFeePct: "Management fee (%)",
  fringePct: "Combined fringe (%)", fringeWorkersComp: "Workers’ compensation", fringeWageTax: "Wage tax",
  fringeHealthcare: "Benefits (incl. healthcare)",
  lastHealthcareIncreaseDate: "Last benefits / healthcare increase",
  nonRenewalNoticeDays: "Notice days (minimum)",
  nonRenewalNoticeMaxDays: "Notice days (maximum)",
};
function escalationPctLabel(type: ContractTerms["escalationType"]) {
  if (type === "cpi_with_minimum") return "Minimum %";
  if (type === "annual_capped") return "Cap %";
  return "Escalation cap / minimum (%)";
}
export const inputClass = "w-full rounded-md border border-border-hairline bg-surface-1 px-2.5 py-2 text-sm text-text-primary focus:border-series-1";
export const button = "rounded-md border border-border-hairline bg-surface-1 px-3 py-2 text-sm font-medium hover:bg-surface-2 disabled:opacity-50";
export const primary = "rounded-md bg-series-1 px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50";
export function human(value: string) {
  return value.replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll("_", " ").replace(/\bpct\b/gi, "%")
    .replace(/^./, (letter) => letter.toUpperCase()).replace(/\bevs\b/i, "EVS").replace(/\bcpi\b/i, "CPI");
}

function FringeInput({ label, value, update, focus }: {
  focus?: boolean;
  label: string; value: FringeTerm | null; update: (item: FringeTerm | null) => void;
}) {
  return (
    <div className="flex gap-2">
      <select autoFocus={focus && !value} className={inputClass} aria-label={`${label} basis`} value={value?.basis ?? ""}
        onChange={(e) => update(e.target.value ? { basis: e.target.value as FringeTerm["basis"], value: value?.value ?? 0 } : null)}>
        <option value="">Not stated</option>
        {revenue.fringeHealthcare.shape.basis.options.map((option) => <option key={option} value={option}>{human(option)}</option>)}
      </select>
      {value && <input autoFocus={focus} type="number" aria-label={`${label} amount`} min="0" step="any" max={value.basis === "pct_of_wages" ? 100 : undefined}
        className={`${inputClass} max-w-28`} value={Number.isNaN(value.value) ? "" : value.value}
        onChange={(e) => update({ ...value, value: e.target.valueAsNumber })} />}
    </div>
  );
}

type Source = { page: number; quote: string; confidence: string };
function SourceInfo({ source, jump }: { source: Source; jump: (page: number) => void }) {
  return (
    <span className="inline-flex items-center gap-1 text-xs font-normal">
      {source.page > 0 && <button type="button" className="inline-flex items-center gap-1 rounded bg-series-1/10 px-1.5 py-0.5 text-series-1"
        onClick={() => jump(source.page)}><FileText size={12} />p.{source.page}</button>}
      <span className={`h-2 w-2 rounded-full ${source.confidence === "high" ? "bg-emerald-600" : source.confidence === "medium" ? "bg-amber-500" : "bg-red-600"}`} />
      {source.confidence}
    </span>
  );
}

export function TermFields({ terms, extraction, previous, onChange, jump, amendmentFields, focusRate, showAll }: {
  focusRate?: boolean;
  terms: ContractTerms; extraction: ContractExtraction | null; previous?: ContractTerms | null;
  amendmentFields?: Key[];
  showAll?: boolean;
  onChange?: (terms: ContractTerms) => void; jump: (page: number) => void;
}) {
  const facilities = useFacilityDocs();
  const sources = extraction ? termSources(extraction) : null;
  const attention: Set<Key> = new Set(extraction && onChange ? attentionFields(terms, extraction) : []);
  const visible = showAll ? new Set<Key>(groups.flatMap(([, keys]) => keys)) : relevantFields(terms);
  // VersionReview displays the manual fallback beside the calculated date.
  if (onChange) visible.delete("lastHealthcareIncreaseDate");
  const changes = previous ? diffTerms(previous, terms) : [];

  function control(key: Key, label: string) {
    const value = terms[key];
    const update = (next: ContractTerms[Key]) => onChange?.({ ...terms, [key]: next });
    const options = choices[key];
    const flag = /Allowed$|^wagesPassedThrough$|^escalationPresent$/.test(key);
    const facility = key === "facilityId";
    if (!onChange) {
      if (value == null || value === "") return "—";
      if (Array.isArray(value)) return value.map(human).join(", ") || "—";
      if (typeof value === "object") return fringeLabel(value);
      if (typeof value === "boolean") return value ? "Yes" : "No";
      if (facility) return facilities?.[String(value)]?.name ?? String(value);
      return options ? human(String(value)) : String(value);
    }
    if (fringeFields.some((name) => name === key)) {
      return <FringeInput label={label} value={value as FringeTerm | null} update={update} focus={focusRate && key === "fringeHealthcare"} />;
    }
    if (Array.isArray(value)) {
      const items: string[] = value;
      return <div className="flex flex-wrap gap-3">{options?.map((option) => (
        <label key={option} className="flex items-center gap-1.5">
          <input type="checkbox" checked={items.includes(option)} onChange={(e) =>
            update((e.target.checked ? [...items, option] : items.filter((v) => v !== option)) as typeof value)} />
          {human(option)}
        </label>
      ))}</div>;
    }
    if (options || flag || facility) {
      const values = facility ? Object.keys(facilities ?? {}) : options ?? ["true", "false"];
      return (
        <select className={inputClass} aria-label={label} value={String(value ?? "")}
          onChange={(e) => update(!e.target.value ? null : flag ? e.target.value === "true" : e.target.value)}>
          {key !== "documentType" && key !== "executionStatus" && <option value="">{facility ? "No facility" : "Not stated"}</option>}
          {values.map((v) => <option key={v} value={v}>{facility ? facilities?.[v].name : flag ? v === "true" ? "Yes" : "No" : human(v)}</option>)}
        </select>
      );
    }
    if (/summary$/i.test(key)) return <textarea aria-label={label} className={inputClass} rows={4}
      value={String(value ?? "")} onChange={(e) => update(e.target.value)} />;
    const type = key.endsWith("Date") ? "date" : /Days$|Pct$|Months$|Flat$/.test(key) ? "number" : "text";
    return <input aria-label={label} className={inputClass} type={type} min={type === "number" ? 0 : undefined}
      step={/Days$|Months$/.test(key) ? 1 : "any"} max={key.endsWith("Pct") ? 100 : undefined}
      value={String(value ?? "")} onChange={(e) => update(!e.target.value ? null : type === "number" ? e.target.valueAsNumber : e.target.value)} />;
  }

  return (
    <>
      {groups.map(([title, keys]) => (
        <section key={title} className="space-y-3 border-t border-border-hairline py-4">
          <h3 className="font-semibold">{title}</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            {keys.filter((key) => visible.has(key)).map((key) => {
              const label = key === "escalationCapPct" ? escalationPctLabel(terms.escalationType) : (names[key] ?? human(key));
              const inherited = amendmentFields && !amendmentFields.includes(key) &&
                !["summary", "documentType", "executionStatus", "lastHealthcareIncreaseDate", "signedDate"].includes(key);
              const source = inherited ? null : sources?.[key as keyof typeof sources];
              const changed = changes.find((change) => change.field === key);
              return (
                <div key={key} className={`min-w-0 space-y-1 ${/summary|fringe|serviceLines|appliesTo/i.test(key) ? "sm:col-span-2" : ""}
                  ${!inherited && attention.has(key) ? "rounded-md border-l-2 border-amber-500 bg-amber-50/60 p-2" : ""}`}>
                  <div className="flex flex-wrap items-center justify-between gap-1 text-xs font-medium text-text-secondary">
                    <span>{label}</span>{source && <SourceInfo source={source} jump={jump} />}
                    {inherited && <span className="font-normal">Inherited · see comparison</span>}
                  </div>
                  <div className="whitespace-pre-line break-words">{control(key, label)}</div>
                  {source?.quote && <details className="text-xs text-text-secondary"><summary className="cursor-pointer">Source quote</summary>
                    <blockquote className="mt-1 border-l-2 border-border-hairline pl-2">{source.quote}</blockquote></details>}
                  {changed && <p className="break-words rounded bg-amber-100 px-2 py-1 text-xs text-amber-900">Changed by re-run — was: {changed.from || "—"}</p>}
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </>
  );
}
