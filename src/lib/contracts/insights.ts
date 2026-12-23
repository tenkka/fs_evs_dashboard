import { ALERT_CRITICAL_DAYS, ALERT_MONTHS, ALERT_ONE_MONTH_DAYS, ALERT_SOON_MONTHS, LEGACY_YEARS } from "./constants";
import { addMonths, monthsBetween } from "./dates";
import { historyLabel, initialHistory } from "./healthcare";
import { billsHealthcare, healthcareLabel } from "./terms";
import type { AlertState, ContractTerms, KeyDates, UrgencyLevel } from "./types";

export type InsightKind = "legacy" | "data";

export type Insight = {
  reason: string;
  action: string;
  fields: (keyof ContractTerms)[];
  kind: InsightKind;
};

function milestoneNote(urgency: UrgencyLevel, daysLeft: number | null): string {
  if (urgency === "critical" && daysLeft != null) {
    return ` Critical action window: ${daysLeft} day${daysLeft === 1 ? "" : "s"} left (≤${ALERT_CRITICAL_DAYS}-day red alert).`;
  }
  if (urgency === "one_month") {
    return ` Inside the ${ALERT_ONE_MONTH_DAYS}-day action window — finish changes before the ≤${ALERT_CRITICAL_DAYS}-day red alert.`;
  }
  if (urgency === "three_month") return ` Inside the ${ALERT_SOON_MONTHS}-month milestone.`;
  if (urgency === "six_month") return ` Inside the ${ALERT_MONTHS}-month review window.`;
  return "";
}

// Explain the decision already made by alertState. Do not run a second
// date calculation or treat a calculated anniversary as a written end date.
export function explainAlert(
  t: ContractTerms, dates: KeyDates, state: AlertState, urgency: UrgencyLevel = "none",
): Insight {
  const { kind, date, alertDate, noticeDeadline, daysLeft } = dates;
  const event = kind === "anniversary" ? "anniversary" : kind === "renewal" ? "renewal" : "expiration";
  const period = t.renewalTermMonths;
  const interval = period === 1 ? "every month" : `every ${period} months`;
  const fields: Insight["fields"] = [kind === "anniversary" ? "startDate" : "endDate", "renewalType"];
  if (kind === "renewal" || dates.rolling) fields.push("renewalTermMonths");
  if (noticeDeadline) fields.push("nonRenewalNoticeDays");
  if (noticeDeadline && t.nonRenewalNoticeMaxDays && t.nonRenewalNoticeDays && t.nonRenewalNoticeMaxDays > t.nonRenewalNoticeDays) {
    fields.push("nonRenewalNoticeMaxDays");
  }
  const option = t.renewalType === "option_to_renew";
  const window = t.nonRenewalNoticeMaxDays && t.nonRenewalNoticeDays && t.nonRenewalNoticeMaxDays > t.nonRenewalNoticeDays;
  const notice = noticeDeadline
    ? option
      ? window
        ? ` The renewal option may be exercised with ${t.nonRenewalNoticeDays}–${t.nonRenewalNoticeMaxDays} days' notice before ${date}. The latest exercise date is ${noticeDeadline}.`
        : ` The renewal option must be exercised by ${noticeDeadline}.`
      : window
        ? ` Notice must be given ${t.nonRenewalNoticeDays}–${t.nonRenewalNoticeMaxDays} days before ${date}. The ${t.nonRenewalNoticeDays}-day notice deadline is ${noticeDeadline}.`
        : ` The ${t.nonRenewalNoticeDays}-day notice deadline is ${noticeDeadline}.`
    : "";
  const reviewWindow = `${ALERT_MONTHS}-month review window`;
  const milestone = milestoneNote(urgency, daysLeft);
  const alertKind = "legacy" as const; // unused for alerts; shape shared
  switch (state) {
    case "expired":
      return { kind: alertKind, fields, reason: `The end date was ${date}. No automatic renewal is recorded.`,
        action: "Check for a renewal or replacement before archiving this agreement." };
    case "overdue":
      return { kind: alertKind, fields, reason: option
        ? `The latest date to exercise the renewal option passed on ${noticeDeadline} for the ${date} ${event}.`
        : `The ${t.nonRenewalNoticeDays}-day notice deadline passed on ${noticeDeadline} for the ${date} ${event}.`,
        action: option
          ? "Check whether the renewal option was exercised and review the available options with the client."
          : "Check whether notice was sent and review the available options with the client." };
    case "due":
      return { kind: alertKind, fields, reason: `The ${reviewWindow} for the ${date} ${event} opened on ${alertDate}.${notice}${milestone}`,
        action: urgency === "critical"
          ? "Act now — changes typically need about a month of lead time."
          : "Review pricing and start the client conversation now." };
    case "upcoming":
      return { kind: alertKind, fields, reason: `The ${event} is on ${date}. The ${reviewWindow} opens on ${alertDate}.${notice}${milestone}`,
        action: `Plan the review before ${noticeDeadline && noticeDeadline < alertDate! ? noticeDeadline : alertDate}.` };
    case "rolling":
      return { kind: alertKind, fields, reason: `The contract renews ${interval}, more often than the ${reviewWindow}. Next ${event}: ${date}.${notice}${milestone}`,
        action: "Track this agreement in the renewals report." };
    case "unknown":
      return { kind: alertKind, fields: [], reason: "The confirmed terms do not establish an end date or a calculable renewal date.",
        action: "Check the original agreement and update the term dates or renewal details." };
  }
}

function flag(kind: InsightKind, reason: string, fields: Insight["fields"], action: string): Insight {
  return { kind, reason, fields, action };
}

export function legacyInsights(t: ContractTerms, today: string, history = initialHistory(t)): Insight[] {
  const flags: Insight[] = [];
  if (t.escalationPresent === false || t.escalationType === "none") {
    flags.push(flag("legacy", "No escalation clause is recorded", ["escalationPresent", "escalationType"],
      "Discuss adding a price adjustment clause at the next negotiation."));
  }
  if (t.escalationPresent === null) {
    flags.push(flag("data", "Escalation not confirmed — check the contract", [],
      "Verify whether the original agreement allows price increases."));
  }
  if (t.escalationType === "renegotiation_required") {
    flags.push(flag("legacy", "Increases need renegotiation", ["escalationType"],
      "Prepare proposed rates for the client instead of applying an automatic increase."));
  }
  if (!billsHealthcare(t)) return flags;

  const since = history.lastIncrease ?? history.baseline;
  const fields: Insight["fields"] = t.fringeHealthcare ? ["fringeHealthcare"] : ["fringeIncludes", "fringePct"];
  if (!since || history.source === "incomplete") {
    flags.push(flag("data", historyLabel(history), fields,
      "Check earlier versions for a comparable benefits rate or enter a verified increase date."));
  } else if (addMonths(since, LEGACY_YEARS * 12) <= today) {
    const years = Math.floor(monthsBetween(since, today) / 12);
    const label = history.lastIncrease ? "Last verified benefits / healthcare increase" : "No documented benefits / healthcare increase since";
    flags.push(flag("legacy", `${label} ${since} · ${years} years (current: ${healthcareLabel(t)})`, fields,
      `Review rates after at least ${LEGACY_YEARS} years without a documented increase. Compare rates before negotiating an adjustment.`));
  }
  if (!t.escalationAppliesTo.some((key) => key === "healthcare" || key === "fringe")) {
    const scope = t.escalationAppliesTo.map((key) => key.replaceAll("_", " ")).join(", ");
    flags.push(flag("data", scope ? `Recorded escalation covers ${scope}, not healthcare or fringe`
      : "Healthcare escalation coverage is not confirmed",
      ["escalationAppliesTo", ...fields],
      "Check whether benefits / healthcare costs can be passed through or need a separate agreement."));
  }
  return flags;
}

export function legacyOnly(flags: Insight[]) {
  return flags.filter((flag) => flag.kind === "legacy");
}

export function dataQualityOnly(flags: Insight[]) {
  return flags.filter((flag) => flag.kind === "data");
}
