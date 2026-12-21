import { fringeLabel, type ContractTerms } from "./terms";

type Field = keyof ContractTerms;
type Clause = Exclude<Field, "documentType" | "executionStatus" | "summary" | "lastHealthcareIncreaseDate">;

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
  nonRenewalNoticeDays: "Non-renewal notice",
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
