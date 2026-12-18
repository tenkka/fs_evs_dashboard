import { ALERT_CRITICAL_DAYS, ALERT_MONTHS, ALERT_ONE_MONTH_DAYS, ALERT_SOON_MONTHS } from "./constants";
import { addDays, addMonths, diffDays, isValidISODate, monthsBetween } from "./dates";
import { fringeApplies, fringeFields, hasPassThroughBilling, relevantFields } from "./terms";
import { legacyInsights } from "./insights";
import type { AlertState, ContractTerms, HealthcareHistory, KeyDates, RevenueEstimate, UrgencyLevel } from "./types";

function nextOccurrence(anchor: string, step: number, today: string): string | null {
  // Completed months give the last possible occurrence. At most one more
  // step is needed. Always anchor to the original day (Jan 31 → Feb 28 → Mar 31).
  const k = Math.max(1, Math.floor(monthsBetween(anchor, today) / step));
  const candidate = addMonths(anchor, k * step);
  const date = candidate >= today ? candidate : addMonths(anchor, (k + 1) * step);
  return isValidISODate(date) ? date : null;
}

// Month-end clamping isn't reversible: Aug 31 − 6 months is Feb 28,
// but Feb 28 + 6 months is Aug 28. Always anchor to the event.
export function reviewWindowStart(eventDate: string, months: 6 | 12 = ALERT_MONTHS): string {
  return addMonths(eventDate, -months);
}

function inInitialFixedTerm(t: ContractTerms, today: string): boolean {
  if (!t.endDate || t.endDate < today) return false;
  if (t.initialTermMonths && t.initialTermMonths > 0) return t.initialTermMonths >= ALERT_MONTHS;
  // Include the last day of the term (Jan 1–Jun 30 is six months).
  // Without a start or duration, don't suppress a known first deadline.
  return !t.startDate || addMonths(t.startDate, ALERT_MONTHS) <= addDays(t.endDate, 1);
}

export function computeKeyDates(t: ContractTerms, today: string): KeyDates {
  const renews = t.renewalType === "automatic" || t.renewalType === "evergreen";
  const step = t.renewalTermMonths && t.renewalTermMonths > 0 ? t.renewalTermMonths : 12;
  let date = t.endDate;
  let kind: KeyDates["kind"] = "unknown";
  if (!date) {
    if (t.renewalType === "evergreen" && t.startDate) {
      date = nextOccurrence(t.startDate, 12, today);
      kind = "anniversary";
    }
  } else if (date >= today) {
    kind = renews ? "renewal" : "expiration";
  } else if (renews) {
    date = nextOccurrence(date, step, today);
    kind = "renewal";
  } else {
    kind = "expired";
  }
  if (!date) {
    return {
      kind: "unknown", date: null, rolling: false, alertDate: null, noticeDeadline: null, timeLeft: null, daysLeft: null,
    };
  }
  const rolling = renews && step < ALERT_MONTHS && !inInitialFixedTerm(t, today);
  const months = monthsBetween(today, date);
  const days = diffDays(today, date);
  const notice = relevantFields(t).has("nonRenewalNoticeDays") ? t.nonRenewalNoticeDays : null;
  const daysLeft = kind === "expired" || days < 0 ? null : days;
  return {
    date, kind, rolling,
    alertDate: rolling ? null : reviewWindowStart(date),
    noticeDeadline: notice && notice > 0 ? addDays(date, -notice) : null,
    timeLeft: daysLeft == null ? null : months >= 1 ? `${months} mo` : `${daysLeft} day${daysLeft === 1 ? "" : "s"}`,
    daysLeft,
  };
}

export function alertState(dates: KeyDates, today: string): AlertState {
  if (dates.kind === "unknown") return "unknown";
  if (dates.kind === "expired") return "expired";
  if (dates.noticeDeadline && today > dates.noticeDeadline) return "overdue";
  if (dates.alertDate && today >= dates.alertDate) return "due";
  return dates.rolling ? "rolling" : "upcoming";
}

/** Milestone urgency on top of alertState — does not change the six-month due calendar. */
export function urgencyLevel(state: AlertState, dates: KeyDates, today: string): UrgencyLevel {
  if (state === "expired" || state === "overdue") return "critical";
  // Short rolling renewals are always near the next date — do not hold Critical forever (§29).
  if (dates.rolling || state === "rolling") return "none";
  if (state === "unknown" || !dates.date || dates.daysLeft == null) return "none";
  if (dates.daysLeft <= ALERT_CRITICAL_DAYS) return "critical";
  if (dates.daysLeft <= ALERT_ONE_MONTH_DAYS) return "one_month";
  if (dates.date >= today && monthsBetween(today, dates.date) <= ALERT_SOON_MONTHS) return "three_month";
  if (state === "due") return "six_month";
  return "none";
}

export function needsAction(state: AlertState, urgency: UrgencyLevel = "none"): boolean {
  return state === "expired" || state === "overdue" || state === "due" || urgency === "critical";
}

export function inRenewalWindow(dates: KeyDates, today: string, months: 6 | 12): boolean {
  if (!dates.date) return false;
  return dates.rolling || today >= reviewWindowStart(dates.date, months) ||
    (dates.noticeDeadline != null && today >= reviewWindowStart(dates.noticeDeadline, months));
}

export function legacyReasons(t: ContractTerms, today: string, history?: HealthcareHistory): string[] {
  return legacyInsights(t, today, history).filter((flag) => flag.kind === "legacy").map((flag) => flag.reason);
}

export const FRINGE_LABEL = "Fringe billed (includes an ISSI margin the contract doesn't state)";

export function revenueFromTerms(t: ContractTerms) {
  if (!t.revenueModel || t.revenueModel === "profit_and_loss" || t.revenueModel === "other") {
    return { applicable: false as const, note: "Revenue depends on operations, not on a fixed fee." };
  }
  const visible = relevantFields(t);
  const missing: string[] = [];
  const flat = visible.has("managementFeeFlat") ? t.managementFeeFlat : null;
  const pct = visible.has("managementFeePct") ? t.managementFeePct : null;
  const wagePct = pct && pct > 0 ? pct : null;
  let flatAnnual: number | null = null;
  if (flat != null) {
    if (t.managementFeeFlatPeriod === "monthly") flatAnnual = flat * 12;
    else if (t.managementFeeFlatPeriod === "annual") flatAnnual = flat;
    else missing.push("Check fee period");
  }
  if ((t.revenueModel === "flat_management_fee" && flat == null) ||
      (t.revenueModel === "fixed_price" && flat == null) ||
      (t.revenueModel === "pct_gross_wages" && pct == null) ||
      (t.revenueModel === "pass_through_with_fee" && !hasPassThroughBilling(t))) missing.push("Missing fee amount");

  // A combined rate replaces, rather than supplements, the itemized amounts.
  let fringeRate = fringeApplies(t) ? (t.fringePct ?? 0) : 0;
  let flatFringeAnnual: number | null = null;
  let employeeRate = 0;
  if (fringeApplies(t) && !fringeRate) {
    for (const key of fringeFields) {
      const item = t[key];
      if (!item || !visible.has(key)) continue;
      switch (item.basis) {
        case "pct_of_wages": fringeRate += item.value; break;
        case "per_employee_monthly": employeeRate += item.value; break;
        case "flat_monthly": flatFringeAnnual = (flatFringeAnnual ?? 0) + item.value * 12; break;
        case "flat_annual": flatFringeAnnual = (flatFringeAnnual ?? 0) + item.value; break;
        case "other": if (!missing.includes("Check fringe basis")) missing.push("Check fringe basis"); break;
      }
    }
  }
  const wageFringe = fringeRate > 0 ? fringeRate : null;
  const perEmployeeFringeMonthly = employeeRate > 0 ? employeeRate : null;
  const needsWages = wagePct != null || wageFringe != null || perEmployeeFringeMonthly != null;
  const inputsKey = JSON.stringify({ facilityId: t.facilityId, wagePct, wageFringe, perEmployeeFringeMonthly });
  return {
    applicable: true as const, flatAnnual, wagePct, wageFringe, flatFringeAnnual,
    perEmployeeFringeMonthly, needsWages, inputsKey, missing,
  };
}

export function estimateRevenue(
  terms: ContractTerms, months: RevenueEstimate["months"], employeeCount: number, computedAt: Date,
): RevenueEstimate {
  const live = revenueFromTerms(terms);
  if (!terms.facilityId || !live.applicable || !live.needsWages) throw new Error("No linked wage-based calculation.");
  if (employeeCount <= 0 || months.length !== 3 || months.some((month) => !Number.isFinite(month.grossWages))) {
    throw new Error("Three months of wages and a linked employee count are required.");
  }
  const grossWages3m = months.reduce((sum, month) => sum + month.grossWages, 0);
  const annualWages = grossWages3m * 4;
  return {
    basis: "ukg_wages", months, grossWages3m, employeeCount, computedAt, inputsKey: live.inputsKey,
    managementFeeAnnual: live.wagePct == null ? null : annualWages * live.wagePct / 100,
    fringeBilledAnnual: live.wageFringe == null && live.perEmployeeFringeMonthly == null ? null
      : annualWages * (live.wageFringe ?? 0) / 100 + (live.perEmployeeFringeMonthly ?? 0) * employeeCount * 12,
  };
}
