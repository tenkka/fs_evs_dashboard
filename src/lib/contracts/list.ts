import { alertState, computeKeyDates, needsAction, urgencyLevel } from "./compute";
import { dataQualityOnly, explainAlert, legacyInsights, legacyOnly } from "./insights";
import { isTracked, statusLabel } from "./status";
import type { AlertState, ContractDoc, ContractStatus, UrgencyLevel } from "./types";

export function contractView(doc: ContractDoc & { id: string }, today: string) {
  const terms = isTracked(doc) ? doc.confirmedTerms : null;
  const keyDates = terms ? computeKeyDates(terms, today) : null;
  const state = keyDates ? alertState(keyDates, today) : null;
  const urgency = state && keyDates ? urgencyLevel(state, keyDates, today) : "none" as UrgencyLevel;
  const flags = terms ? legacyInsights(terms, today, doc.healthcareHistory) : [];
  const legacy = legacyOnly(flags);
  const data = dataQualityOnly(flags);
  return {
    ...doc, keyDates, alertState: state, urgency,
    alertInsight: terms && keyDates && state ? explainAlert(terms, keyDates, state, urgency) : null,
    legacyInsights: flags,
    legacyReasons: legacy.map((flag) => flag.reason),
    dataInsights: data,
    dataReasons: data.map((flag) => flag.reason),
  };
}
export type ContractView = ReturnType<typeof contractView>;

export function needsAttention(c: ContractView) {
  return c.status === "needs_review" || c.status === "failed"
    || !!(c.alertState && needsAction(c.alertState, c.urgency));
}

export const segments = { healthcare: "Healthcare", education: "Education", government: "Government", other: "Other" };
export const models = {
  flat_management_fee: "Flat fee", pct_gross_wages: "% of wages", pass_through_with_fee: "Pass-through",
  profit_and_loss: "P&L", fixed_price: "Fixed price", other: "Other",
};
export const alerts = {
  expired: "Expired", overdue: "Overdue", due: "Due", upcoming: "Upcoming", rolling: "Rolling", unknown: "No end date",
};

export function alertLabel(c: ContractView): string {
  const state = c.alertState;
  if (!state) return "—";
  if (state === "overdue") return c.confirmedTerms?.renewalType === "option_to_renew" ? "Option window passed" : "Notice deadline passed";
  const base = alerts[state];
  const days = c.keyDates?.daysLeft;
  if (c.urgency === "critical" && state !== "expired") {
    return days != null ? `Critical · ${days} day${days === 1 ? "" : "s"}` : "Critical";
  }
  if (c.urgency === "one_month") return days != null ? `1 mo · ${days} days` : "1 month";
  if (c.urgency === "three_month") return c.keyDates?.timeLeft ? `Due · ${c.keyDates.timeLeft}` : "Due · 3 mo";
  if (state === "due" && c.keyDates?.timeLeft) return `Due · ${c.keyDates.timeLeft}`;
  return base;
}
export const emptyFilters = { status: "", alert: "", legacy: "", segment: "", model: "", facility: "", search: "" };
export type ContractFilters = typeof emptyFilters;
export const summaryCards: { label: string; filter: Partial<ContractFilters> }[] = [
  { label: "Tracked", filter: { status: "tracked" } },
  { label: "Needs action", filter: { alert: "action" } },
  { label: "Needs review", filter: { status: "needs_review" } },
  { label: "Legacy flags", filter: { legacy: "yes" } },
  { label: "In queue", filter: { status: "queue" } },
  { label: "Failed", filter: { status: "failed" } },
];

export function matches(c: ContractView, f: Partial<ContractFilters>) {
  const t = c.confirmedTerms ?? c.terms;
  if (f.status === "tracked") {
    if (!isTracked(c)) return false;
  } else if (f.status === "queue") {
    if (c.status !== "queued" && c.status !== "processing") return false;
  } else if (f.status && f.status !== "all") {
    if (c.status !== f.status) return false;
  } else if (!f.status && c.status === "archived") return false;
  if (f.alert === "action" ? !c.alertState || !needsAction(c.alertState, c.urgency) : f.alert && c.alertState !== f.alert) return false;
  if (f.legacy && (!isTracked(c) || (c.legacyReasons.length > 0) !== (f.legacy === "yes"))) return false;
  if (f.segment && t?.segment !== f.segment) return false;
  if (f.model && t?.revenueModel !== f.model) return false;
  if (f.facility && (t?.facilityId ?? c.pendingFacilityId) !== f.facility) return false;
  const search = f.search?.trim().toLowerCase();
  return !search || [c.title, c.fileName, c.terms?.clientName, c.confirmedTerms?.clientName]
    .some((value) => value?.toLowerCase().includes(search));
}

const alertRank: Record<AlertState, number> = { expired: 1, overdue: 2, due: 3, upcoming: 7, rolling: 8, unknown: 9 };
const statusRank: Record<ContractStatus, number> = {
  needs_review: 4, failed: 5, queued: 6, processing: 6, active: 9, scheduled: 9, archived: 10,
};
function rank(c: ContractView) {
  return Math.min(statusRank[c.status], c.alertState ? alertRank[c.alertState] : 10);
}

export const sortValues = {
  Client: (c: ContractView) => c.title,
  Segment: (c: ContractView) => (c.confirmedTerms ?? c.terms)?.segment ?? "",
  Model: (c: ContractView) => (c.confirmedTerms ?? c.terms)?.revenueModel ?? "",
  "Next date": (c: ContractView) => c.keyDates?.date ?? "9999-12-31",
  Alert: (c: ContractView) => c.alertState ? alertRank[c.alertState] : 10,
  Legacy: (c: ContractView) => c.legacyReasons.length,
  Status: (c: ContractView) => statusLabel(c),
  Uploaded: (c: ContractView) => c.uploadedAt.getTime(),
};
export type SortColumn = keyof typeof sortValues;

export function compareContracts(a: ContractView, b: ContractView, column?: SortColumn): number {
  if (!column) {
    return rank(a) - rank(b) || sortValues["Next date"](a).localeCompare(sortValues["Next date"](b))
      || a.title.localeCompare(b.title);
  }
  const left = sortValues[column](a);
  const right = sortValues[column](b);
  return typeof left === "number" && typeof right === "number" ? left - right : String(left).localeCompare(String(right));
}
