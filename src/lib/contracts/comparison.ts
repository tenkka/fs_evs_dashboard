import { termSources, type ContractExtraction } from "./extractionSchema";
import { fringeLabel, historyDiff, type ContractTerms } from "./terms";

type Field = keyof ContractTerms;
type Clause = Exclude<Field, "documentType" | "executionStatus" | "summary" | "lastHealthcareIncreaseDate">;
type SummaryField = "revenueSummary" | "escalationSummary" | "terminationSummary";
export const reviewSummaryFields = ["summary", "revenueSummary", "escalationSummary", "terminationSummary"] as const;
export type ReviewSummaryField = typeof reviewSummaryFields[number];

// The amendment picker and the snapshot use the same list, including fields
// that the raw amendment's revenue model might hide in the editor.
const labels = {
  revenueModel: "Revenue model",
  managementFeeFlat: "Flat management fee",
  managementFeeFlatPeriod: "Fee period",
  managementFeePct: "Management fee",
  fringeHealthcare: "Benefits (incl. healthcare)",
  fringePct: "Combined fringe",
  fringeIncludes: "Included benefits",
  fringeWageTax: "Wage tax",
  fringeWorkersComp: "Workers’ compensation",
  escalationPresent: "Escalation clause",
  escalationType: "Escalation type / renegotiation",
  escalationCapPct: "Cap / minimum %",
  escalationAppliesTo: "Escalation applies to",
  wagesPassedThrough: "Wages passed through",
  paymentTermsDays: "Payment terms",
  revenueSummary: "Revenue summary",
  escalationSummary: "Escalation summary",
  clientName: "Client name",
  issiEntityName: "ISSI entity",
  clientState: "Client state",
  segment: "Segment",
  serviceLines: "Service lines",
  facilityId: "Facility",
  signedDate: "Signed date",
  startDate: "Start date",
  endDate: "End date",
  initialTermMonths: "Initial term",
  renewalType: "Renewal type",
  renewalTermMonths: "Renewal term",
  nonRenewalNoticeDays: "Notice days (minimum)",
  nonRenewalNoticeMaxDays: "Notice days (maximum)",
  forCauseAllowed: "Termination for cause",
  forCauseCureDays: "Cure period",
  withoutCauseAllowed: "Termination without cause",
  withoutCauseNoticeDays: "Notice without cause",
  terminationSummary: "Termination summary",
} satisfies Record<Clause, string>;
const clauses = Object.keys(labels) as Clause[];

export function consolidateTerms(previous: ContractTerms, proposed: ContractTerms, changedFields: Field[]): ContractTerms {
  const result = { ...proposed };
  // An explicit selection can replace a clause with false, zero, null or [].
  // The healthcare history date belongs to the reviewer's separate calculation.
  function inherit<K extends Clause>(field: K) {
    result[field] = previous[field];
  }
  for (const field of clauses) {
    // Signature dates belong to this file. Inheriting the prior version's date
    // overwrites a correctly extracted amendment signature date.
    if (field === "signedDate") continue;
    if (!changedFields.includes(field)) inherit(field);
  }
  return result;
}

export type TermComparisonRow = {
  field: Clause;
  label: string;
  before: string;
  after: string;
  change: string;
  missingBefore: boolean;
  missingAfter: boolean;
};

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 8 });
const itemNames: Record<string, string> = {
  pct_gross_wages: "% of gross wages", evs: "EVS", cpi_indexed: "CPI indexed", workers_comp: "Workers’ compensation",
};
function name(value: string) {
  return itemNames[value] ?? value.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());
}

function missing(value: ContractTerms[Field]) {
  return value == null || (Array.isArray(value) && !value.length) || (typeof value === "string" && !value.trim());
}

function annual(t: ContractTerms) {
  if (t.managementFeeFlat == null) return null;
  if (t.managementFeeFlatPeriod === "annual") return t.managementFeeFlat;
  if (t.managementFeeFlatPeriod === "monthly") return Number((t.managementFeeFlat * 12).toPrecision(15));
  return null;
}

function display(t: ContractTerms, field: Clause): string {
  const value = t[field];
  if (value == null || missing(value)) return "Not stated";
  if (Array.isArray(value)) return value.map(name).join(", ");
  if (typeof value === "object") return Number.isFinite(value.value) ? fringeLabel(value) : "Invalid amount";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "Invalid amount";
    if (field === "managementFeeFlat") {
      const yearly = annual(t);
      const amount = dollars.format(value);
      if (yearly == null) return `${amount} (check period)`;
      return t.managementFeeFlatPeriod === "monthly" ? `${amount}/month (${dollars.format(yearly)}/year)` : `${amount}/year`;
    }
    if (field === "managementFeePct") return `${value}% of gross wages`;
    if (field === "fringePct") return `${value}% of wages`;
    if (field === "escalationCapPct") return `${value}%`;
    return `${value} ${field.endsWith("Days") ? "day" : "month"}${value === 1 ? "" : "s"}`;
  }
  if (field === "escalationType" && value !== "none" && value !== "renegotiation_required") {
    return `${name(value)} · Renegotiation not indicated`;
  }
  return ["revenueModel", "managementFeeFlatPeriod", "escalationType", "segment", "renewalType"].includes(field)
    ? name(value) : value;
}

function delta(before: number, after: number, unit: string) {
  const percent = unit === "percentage point";
  if (![before, after].every((n) => Number.isFinite(n) && n >= 0 && (!percent || n <= 100))) return "Needs review";
  if (before === after) return "Unchanged";
  const amount = Number(Math.abs(after - before).toFixed(10));
  if (!amount) return "Needs review";
  const value = unit.startsWith("/") || unit.startsWith("per ")
    ? `${dollars.format(amount)} ${unit}` : `${amount} ${unit}${amount === 1 ? "" : "s"}`;
  return `${after > before ? "Increased · +" : "Decreased · -"}${value}`;
}

function escalationConflict(t: ContractTerms) {
  if (t.escalationPresent === true && t.escalationType === "none") return true;
  if (t.escalationPresent === false && t.escalationType && t.escalationType !== "none") return true;
  return (t.escalationPresent === false || t.escalationType === "none")
    && (t.escalationCapPct != null || t.escalationAppliesTo.length > 0);
}

function difference(a: ContractTerms, b: ContractTerms, field: Clause): string {
  const from = a[field];
  const to = b[field];
  if (missing(from) || missing(to) || from === "unknown" || to === "unknown") return "Needs review";
  if (field.startsWith("escalation") && (escalationConflict(a) || escalationConflict(b))) return "Needs review · Conflicting clauses";
  if (field === "managementFeeFlat") {
    const oldFee = annual(a);
    const newFee = annual(b);
    return oldFee == null || newFee == null ? "Needs review · Check fee period" : delta(oldFee, newFee, "/ year");
  }
  if (field === "managementFeeFlatPeriod" && (from === "other" || to === "other")) return "Needs review";
  if (Array.isArray(from) && Array.isArray(to)) {
    const prior = new Set<string>(from);
    const next = new Set<string>(to);
    const added = [...next].filter((item) => !prior.has(item));
    const removed = [...prior].filter((item) => !next.has(item));
    return [added.length && `Added: ${added.map(name).join(", ")}`, removed.length && `Removed: ${removed.map(name).join(", ")}`]
      .filter(Boolean).join(" · ") || "Unchanged";
  }
  if (from && to && typeof from === "object" && typeof to === "object" && "basis" in from && "basis" in to) {
    if (from.basis === "other" || from.basis !== to.basis) return "Needs review · Check basis";
    const units = { pct_of_wages: "percentage point", flat_monthly: "/ month", flat_annual: "/ year", per_employee_monthly: "per employee / month" };
    return delta(from.value, to.value, units[from.basis]);
  }
  if (typeof from === "number" && typeof to === "number") {
    return delta(from, to, field.endsWith("Pct") ? "percentage point" : field.endsWith("Days") ? "day" : "month");
  }
  if (from === to) return "Unchanged";
  if (typeof to === "boolean") return to ? "Added" : "Removed";
  if (from === "none") return "Added";
  if (to === "none") return "Removed";
  return "Changed";
}

export function compareTerms(previous: ContractTerms, proposed: ContractTerms): TermComparisonRow[] {
  return clauses.map((field) => ({
    field, label: labels[field],
    before: display(previous, field), after: display(proposed, field),
    change: difference(previous, proposed, field),
    missingBefore: missing(previous[field]), missingAfter: missing(proposed[field]),
  }));
}

const summaryFields = ["revenueSummary", "escalationSummary", "terminationSummary"] as const;
const revenueFields = new Set<Clause>([
  "revenueModel", "managementFeeFlat", "managementFeeFlatPeriod", "managementFeePct",
  "fringeHealthcare", "fringePct", "fringeIncludes", "fringeWageTax", "fringeWorkersComp",
  "wagesPassedThrough", "paymentTermsDays", "revenueSummary",
]);
const escalationFields = new Set<Clause>([
  "escalationPresent", "escalationType", "escalationCapPct", "escalationAppliesTo", "escalationSummary",
]);
const terminationFields = new Set<Clause>([
  "forCauseAllowed", "forCauseCureDays", "withoutCauseAllowed", "withoutCauseNoticeDays", "terminationSummary",
]);
// Amendment signature dates and facility links belong to this file or review, not a silent rewrite of the deal.
const ignoredDetect = new Set<Clause>(["signedDate", "facilityId"]);

function sameValue(left: ContractTerms[Field], right: ContractTerms[Field]) {
  if (Array.isArray(left) && Array.isArray(right)) return [...left].sort().join() === [...right].sort().join();
  if (left && right && typeof left === "object" && typeof right === "object") return JSON.stringify(left) === JSON.stringify(right);
  return left === right;
}

function isSummary(field: Clause): field is SummaryField {
  return summaryFields.includes(field as SummaryField);
}

export function mergeSummary(previous: string, amendment: string) {
  const oldText = previous.trim();
  const next = amendment.trim();
  if (!next) return oldText;
  if (!oldText) return next;
  if (oldText.includes(next)) return oldText;
  if (next.includes(oldText)) return next;
  return `${oldText}\n\n${next}`;
}

function lastAmount(text: string, pattern: RegExp) {
  let last: number | null = null;
  for (const match of text.matchAll(pattern)) {
    const value = Number(match[1].replaceAll(",", ""));
    if (Number.isFinite(value)) last = value;
  }
  return last;
}

function nteAmount(text: string) {
  let last: number | null = null;
  for (const match of text.matchAll(/not[-\s]+to[-\s]+exceed[^.]{0,140}/gi)) {
    const dollars = [...match[0].matchAll(/\$\s*([\d,]+(?:\.\d{1,2})?)/g)];
    const value = dollars.length ? Number(dollars.at(-1)![1].replaceAll(",", "")) : NaN;
    if (Number.isFinite(value)) last = value;
  }
  return last;
}

export function statedContractAmount(text: string) {
  return nteAmount(text)
    ?? lastAmount(text, /(?:new total|total contract(?: amount)?|n\.?\s*t\.?\s*e\.?)\D{0,30}\$\s*([\d,]+(?:\.\d{1,2})?)/gi)
    ?? lastAmount(text, /contract amount\D{0,30}\$\s*([\d,]+(?:\.\d{1,2})?)/gi);
}

function amendmentFound(extraction: ContractExtraction | null | undefined, field: Clause, proposed: ContractTerms) {
  if (ignoredDetect.has(field)) return false;
  if (isSummary(field)) return !!String(proposed[field] ?? "").trim();
  if (!extraction) return !missing(proposed[field]);
  const source = termSources(extraction)[field as keyof ReturnType<typeof termSources>];
  return !!source?.found;
}

/** Fields the amendment actually states and that differ from the previous confirmed agreement. */
export function detectAmendmentChanges(
  previous: ContractTerms, proposed: ContractTerms, extraction?: ContractExtraction | null,
): Clause[] {
  return clauses.filter((field) => {
    if (!amendmentFound(extraction, field, proposed)) return false;
    if (isSummary(field)) return String(proposed[field]).trim() !== String(previous[field] ?? "").trim();
    return !sameValue(previous[field], proposed[field]);
  });
}

/** Keep AI-detected changes unless the reviewer already edited the list, then add human corrections. */
export function amendmentFieldsAfterEdit(current: Field[], detected: Field[], changed: Field[]): Field[] {
  return [...new Set([...(current.length ? current : detected), ...changed])];
}

function changeNotes(previous: ContractTerms, applied: ContractTerms, fields: Clause[], group: Set<Clause>) {
  const rows = compareTerms(previous, applied).filter((row) =>
    fields.includes(row.field) && group.has(row.field) && !isSummary(row.field) && row.change !== "Unchanged");
  if (!rows.length) return "";
  return `Amendment update: ${rows.map((row) => `${row.label} changed from ${row.before} to ${row.after}`).join("; ")}.`;
}

function withNote(summary: string, note: string) {
  if (!note || summary.includes(note)) return summary;
  return summary ? `${summary}\n\n${note}` : note;
}

/** Inherit every unstated clause, then apply approved changes and refresh the matching summaries. */
export function applyAmendment(previous: ContractTerms, proposed: ContractTerms, changedFields: Field[]): ContractTerms {
  const selected = clauses.filter((field) => changedFields.includes(field));
  const result = consolidateTerms(previous, proposed, selected);
  const revenueChanged = selected.some((field) => revenueFields.has(field));
  const escalationChanged = selected.some((field) => escalationFields.has(field));
  const terminationChanged = selected.some((field) => terminationFields.has(field));
  result.revenueSummary = revenueChanged || selected.includes("revenueSummary")
    ? mergeSummary(previous.revenueSummary, selected.includes("revenueSummary") ? proposed.revenueSummary : "")
    : previous.revenueSummary;
  result.escalationSummary = escalationChanged || selected.includes("escalationSummary")
    ? mergeSummary(previous.escalationSummary, selected.includes("escalationSummary") ? proposed.escalationSummary : "")
    : previous.escalationSummary;
  result.terminationSummary = terminationChanged || selected.includes("terminationSummary")
    ? mergeSummary(previous.terminationSummary, selected.includes("terminationSummary") ? proposed.terminationSummary : "")
    : previous.terminationSummary;
  result.revenueSummary = withNote(result.revenueSummary, changeNotes(previous, result, selected, revenueFields));
  result.escalationSummary = withNote(result.escalationSummary, changeNotes(previous, result, selected, escalationFields));
  result.terminationSummary = withNote(result.terminationSummary, changeNotes(previous, result, selected, terminationFields));
  const other = new Set(selected.filter((field) =>
    !revenueFields.has(field) && !escalationFields.has(field) && !terminationFields.has(field)));
  result.summary = selected.length ? mergeSummary(previous.summary, proposed.summary) : previous.summary;
  result.summary = withNote(result.summary, changeNotes(previous, result, selected, other));
  return result;
}

export function appliedAmendmentFields(previous: ContractTerms, proposed: ContractTerms, selected: Field[]): Field[] {
  const applied = applyAmendment(previous, proposed, selected);
  const extra = clauses.filter((field) => isSummary(field) && previous[field] !== applied[field]);
  return [...new Set([...selected.filter((field) => clauses.includes(field as Clause)), ...extra])];
}

export function amendmentAmountChange(previous: ContractTerms, proposed: ContractTerms) {
  const before = statedContractAmount(`${previous.revenueSummary}\n${previous.summary}`);
  const after = statedContractAmount(`${proposed.revenueSummary}\n${proposed.summary}`);
  if (after == null || before === after) return null;
  return { before, after };
}

const missingFromFile = /not (addressed|included)|must be taken from the original|which is not included|are in original agreement/i;

export type CurrentSummaries = Pick<ContractTerms, "summary" | "revenueSummary" | "escalationSummary" | "terminationSummary">;

function currentClause(previous: string, amendment: string) {
  const prior = previous.trim();
  const next = amendment.trim();
  if (!next || missingFromFile.test(next)) return prior;
  if (!prior) return next;
  if (next.includes(prior) || prior.includes(next)) return next.includes(prior) ? next : prior;
  const inheritedCue = prior.match(/\$[\d,.]+|\b20\d{2}-\d{2}-\d{2}\b/);
  // A prior rewrite already restates inherited terms. Concatenating would duplicate them.
  if (inheritedCue && next.includes(inheritedCue[0])) return next;
  return `${prior}\n\n${next}`;
}

/** Keep the inherited deal and drop amendment-only "original not included" language. */
export function fallbackCurrentSummaries(previous: ContractTerms, applied: ContractTerms, amendment: ContractTerms): CurrentSummaries {
  const amount = amendmentAmountChange(previous, amendment);
  const amountNote = amount
    ? `Amendment update: contract amount ${amount.before == null ? "not stated" : `$${amount.before.toLocaleString("en-US")}`} to a new not-to-exceed total of $${amount.after.toLocaleString("en-US")}.`
    : "";
  return {
    revenueSummary: withNote(currentClause(previous.revenueSummary, amendment.revenueSummary), amountNote),
    escalationSummary: currentClause(previous.escalationSummary, amendment.escalationSummary),
    terminationSummary: currentClause(previous.terminationSummary, amendment.terminationSummary),
    summary: currentClause(previous.summary, amendment.summary),
  };
}

export function summariesOf(terms: ContractTerms): CurrentSummaries {
  return {
    summary: terms.summary, revenueSummary: terms.revenueSummary,
    escalationSummary: terms.escalationSummary, terminationSummary: terms.terminationSummary,
  };
}

// Version history should count the approved amendment list, not signature-date
// or document-type differences that every linked file carries.
export function versionChangeCount(
  before: ContractTerms | null, after: ContractTerms,
  version: { relationship?: string | null; amendmentFields?: readonly (keyof ContractTerms)[] | null },
) {
  if (version.relationship === "amendment" && version.amendmentFields?.length) return version.amendmentFields.length;
  return historyDiff(before, after).length;
}
