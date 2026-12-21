import { addDays } from "./dates";
import { billsHealthcare } from "./terms";
import type { ContractDoc, ContractTerms, HealthcareHistory } from "./types";

const unknown: HealthcareHistory = { baseline: null, lastIncrease: null, source: "incomplete" };

// V1 had only a reviewer-entered date. Never use the signing or upload date
// as evidence that a particular healthcare rate was in effect.
export function initialHistory(t: ContractTerms, effective = t.startDate): HealthcareHistory {
  if (!billsHealthcare(t)) return unknown;
  if (t.lastHealthcareIncreaseDate) {
    return { baseline: effective, lastIncrease: t.lastHealthcareIncreaseDate, source: "manual" };
  }
  return effective && t.fringeHealthcare && t.fringeHealthcare.basis !== "other"
    ? { baseline: effective, lastIncrease: null, source: "baseline" } : unknown;
}

export function rateHistory(
  previous: ContractDoc | undefined, terms: ContractTerms, effective: string | null, manualDate: string | null,
): HealthcareHistory {
  if (!billsHealthcare(terms)) return unknown;
  const before = previous?.confirmedTerms;
  const prior = before && billsHealthcare(before)
    ? previous?.healthcareHistory ?? initialHistory(before, previous?.effectiveDate ?? before.startDate)
    : undefined;
  const base = initialHistory({ ...terms, lastHealthcareIncreaseDate: null }, effective);
  if (manualDate) {
    // A date entered before the history was linked cannot conceal a later
    // confirmed contractual increase, including when backfilling old records.
    const calculated = rateHistory(previous, terms, effective, null);
    if (calculated.lastIncrease && calculated.lastIncrease > manualDate) return calculated;
    return { baseline: prior?.baseline ?? base.baseline, lastIncrease: manualDate, source: "manual" };
  }
  if (!before) return base;
  if (!prior) {
    // A missing clause between two rate observations isn't confirmed continuity.
    return previous?.previousVersionId ? unknown : base;
  }
  const a = before.fringeHealthcare;
  const b = terms.fringeHealthcare;
  const gap = before.endDate && effective && before.renewalType !== "automatic" &&
    before.renewalType !== "evergreen" && addDays(before.endDate, 1) < effective;
  if (gap || !effective || !a || !b || a.basis === "other" || a.basis !== b.basis) return unknown;
  if (b.value > a.value) {
    if (prior.lastIncrease && prior.lastIncrease > effective) return prior;
    return { baseline: prior.baseline ?? effective, lastIncrease: effective, source: "comparison" };
  }
  return prior;
}

export function historyLabel(h: HealthcareHistory) {
  switch (h.source) {
    case "manual": return `Manual · ${h.lastIncrease}`;
    case "comparison": return `Confirmed rate comparison · ${h.lastIncrease}`;
    case "baseline": return `Documented baseline · ${h.baseline}`;
    case "incomplete": return "Healthcare rate history incomplete — review required";
  }
}
