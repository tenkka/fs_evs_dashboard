import { ALERT_MONTHS, LEGACY_YEARS } from "./constants";
import { addMonths, monthsBetween } from "./dates";
import { historyLabel, initialHistory } from "./healthcare";
import { billsHealthcare, healthcareLabel } from "./terms";
import type { AlertState, ContractTerms, KeyDates } from "./types";

export type Insight = {
  reason: string;
  action: string;
  fields: (keyof ContractTerms)[];
};

// Explain the decision already made by alertState. Do not run a second
// date calculation or treat a calculated anniversary as a written end date.
export function explainAlert(t: ContractTerms, dates: KeyDates, state: AlertState): Insight {
  const { kind, date, alertDate, noticeDeadline } = dates;
  const event = kind === "anniversary" ? "anniversary" : kind === "renewal" ? "renewal" : "expiration";
  const period = t.renewalTermMonths;
  const interval = period === 1 ? "every month" : `every ${period} months`;
  const fields: Insight["fields"] = [kind === "anniversary" ? "startDate" : "endDate", "renewalType"];
  if (kind === "renewal" || dates.rolling) fields.push("renewalTermMonths");
  if (noticeDeadline) fields.push("nonRenewalNoticeDays");
  const notice = noticeDeadline ? ` The ${t.nonRenewalNoticeDays}-day notice deadline is ${noticeDeadline}.` : "";
  const window = `${ALERT_MONTHS}-month review window`;
  switch (state) {
    case "expired":
      return { fields, reason: `The end date was ${date}. No automatic renewal is recorded.`,
        action: "Check for a renewal or replacement before archiving this agreement." };
    case "overdue":
      return { fields, reason: `The ${t.nonRenewalNoticeDays}-day notice deadline passed on ${noticeDeadline} for the ${date} ${event}.`,
        action: "Check whether notice was sent and review the available options with the client." };
    case "due":
      return { fields, reason: `The ${window} for the ${date} ${event} opened on ${alertDate}.${notice}`,
        action: "Review pricing and start the client conversation now." };
    case "upcoming":
      return { fields, reason: `The ${event} is on ${date}. The ${window} opens on ${alertDate}.${notice}`,
        action: `Plan the review before ${noticeDeadline && noticeDeadline < alertDate! ? noticeDeadline : alertDate}.` };
    case "rolling":
      return { fields, reason: `The contract renews ${interval}, more often than the ${window}. Next ${event}: ${date}.${notice}`,
        action: "Track this agreement in the renewals report." };
    case "unknown":
      return { fields: [], reason: "The confirmed terms do not establish an end date or a calculable renewal date.",
        action: "Check the original agreement and update the term dates or renewal details." };
  }
}

export function legacyInsights(t: ContractTerms, today: string, history = initialHistory(t)): Insight[] {
  const flags: Insight[] = [];
  if (t.escalationPresent === false || t.escalationType === "none") {
    flags.push({ reason: "No escalation clause is recorded", fields: ["escalationPresent", "escalationType"],
      action: "Discuss adding a price adjustment clause at the next negotiation." });
  }
  if (t.escalationPresent === null) {
    flags.push({ reason: "Escalation not confirmed — check the contract", fields: [],
      action: "Verify whether the original agreement allows price increases." });
  }
  if (t.escalationType === "renegotiation_required") {
    flags.push({ reason: "Increases need renegotiation", fields: ["escalationType"],
      action: "Prepare proposed rates for the client instead of applying an automatic increase." });
  }
  if (!billsHealthcare(t)) return flags;

  const since = history.lastIncrease ?? history.baseline;
  const fields: Insight["fields"] = t.fringeHealthcare ? ["fringeHealthcare"] : ["fringeIncludes", "fringePct"];
  if (!since || history.source === "incomplete") {
    flags.push({ reason: historyLabel(history), fields,
      action: "Check earlier versions for a comparable healthcare rate or enter a verified increase date." });
  } else if (addMonths(since, LEGACY_YEARS * 12) <= today) {
    const years = Math.floor(monthsBetween(since, today) / 12);
    const label = history.lastIncrease ? "Last verified healthcare increase" : "No documented healthcare increase since";
    flags.push({ reason: `${label} ${since} · ${years} years (current: ${healthcareLabel(t)})`, fields,
      action: `Review rates after at least ${LEGACY_YEARS} years without a documented increase. Compare rates before negotiating an adjustment.` });
  }
  if (!t.escalationAppliesTo.some((key) => key === "healthcare" || key === "fringe")) {
    const scope = t.escalationAppliesTo.map((key) => key.replaceAll("_", " ")).join(", ");
    flags.push({ reason: scope ? `Recorded escalation covers ${scope}, not healthcare or fringe`
      : "Healthcare escalation coverage is not confirmed",
      fields: ["escalationAppliesTo", ...fields],
      action: "Check whether healthcare costs can be passed through or need a separate agreement." });
  }
  return flags;
}
