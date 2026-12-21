import { z } from "zod";
import { isValidISODate } from "./dates";

// Structured output has no optional or nullable branches. "found" distinguishes
// an absent clause from an explicit false, zero or empty list.
const source = {
  page: z.number().int(),
  quote: z.string(),
  confidence: z.enum(["high", "medium", "low"]),
};
const sourced = <T extends z.ZodType>(value: T) => z.object({ found: z.boolean(), value, ...source });
const text = sourced(z.string());
const date = sourced(z.string().describe("YYYY-MM-DD, or '' if not found"));
const num = sourced(z.number());
const bool = sourced(z.boolean());
const fringe = z.object({
  found: z.boolean(),
  basis: z.enum(["pct_of_wages", "flat_monthly", "flat_annual", "per_employee_monthly", "other"]),
  value: z.number(),
  ...source,
});

export const ContractExtractionSchema = z.object({
  document: z.object({
    pageCount: z.number().int(),
    documentType: z.enum(["master_agreement", "amendment", "renewal", "proposal", "other"]),
    executionStatus: z.enum(["signed", "unsigned", "partly_signed", "draft", "unknown"]),
    scanned: z.boolean(),
    illegiblePages: z.array(z.number().int()),
  }),
  parties: z.object({ clientName: text, issiEntityName: text, clientState: text }),
  segment: sourced(z.enum(["healthcare", "education", "government", "other"])),
  serviceLines: sourced(z.array(z.enum(["food_service", "evs", "other"]))),
  dates: z.object({ signedDate: date, startDate: date, endDate: date, initialTermMonths: num }),
  renewal: z.object({
    type: sourced(z.enum(["none", "automatic", "evergreen", "option_to_renew", "unknown"])),
    renewalTermMonths: num,
    nonRenewalNoticeDays: num,
  }),
  termination: z.object({
    forCauseAllowed: bool,
    forCauseCureDays: num,
    withoutCauseAllowed: bool,
    withoutCauseNoticeDays: num,
    summary: z.string(),
  }),
  revenue: z.object({
    model: sourced(z.enum([
      "flat_management_fee", "pct_gross_wages", "pass_through_with_fee", "profit_and_loss", "fixed_price", "other",
    ])),
    managementFeeFlat: num,
    managementFeeFlatPeriod: sourced(z.enum(["monthly", "annual", "other"])),
    managementFeePct: num,
    fringePct: num,
    fringeIncludes: sourced(z.array(z.enum(["wage_tax", "workers_comp", "healthcare", "other"]))),
    fringeWageTax: fringe,
    fringeWorkersComp: fringe,
    fringeHealthcare: fringe,
    wagesPassedThrough: bool,
    paymentTermsDays: num,
    summary: z.string(),
  }),
  // Provisional until the client's escalation notes arrive.
  escalation: z.object({
    present: bool,
    type: sourced(z.enum([
      "annual_automatic", "annual_capped", "cpi_with_minimum", "cpi_indexed", "renegotiation_required", "none",
    ])),
    capPct: num,
    appliesTo: sourced(z.array(z.enum(["management_fee", "fringe", "healthcare", "wages", "other"]))),
    summary: z.string(),
  }),
  summary: z.string(),
  attentionNotes: z.array(z.string()),
});

export type ContractExtraction = z.infer<typeof ContractExtractionSchema>;

/** Same keys as the review form, including fields whose source has a different name. */
export function termSources(x: ContractExtraction) {
  const { termination, revenue } = x;
  return {
    ...x.parties,
    segment: x.segment,
    serviceLines: x.serviceLines,
    ...x.dates,
    renewalType: x.renewal.type,
    renewalTermMonths: x.renewal.renewalTermMonths,
    nonRenewalNoticeDays: x.renewal.nonRenewalNoticeDays,
    forCauseAllowed: termination.forCauseAllowed,
    forCauseCureDays: termination.forCauseCureDays,
    withoutCauseAllowed: termination.withoutCauseAllowed,
    withoutCauseNoticeDays: termination.withoutCauseNoticeDays,
    revenueModel: revenue.model,
    managementFeeFlat: revenue.managementFeeFlat,
    managementFeeFlatPeriod: revenue.managementFeeFlatPeriod,
    managementFeePct: revenue.managementFeePct,
    fringePct: revenue.fringePct,
    fringeIncludes: revenue.fringeIncludes,
    fringeWageTax: revenue.fringeWageTax,
    fringeWorkersComp: revenue.fringeWorkersComp,
    fringeHealthcare: revenue.fringeHealthcare,
    wagesPassedThrough: revenue.wagesPassedThrough,
    paymentTermsDays: revenue.paymentTermsDays,
    escalationPresent: x.escalation.present,
    escalationType: x.escalation.type,
    escalationCapPct: x.escalation.capPct,
    escalationAppliesTo: x.escalation.appliesTo,
  };
}

export function sanitizeExtraction(input: ContractExtraction): ContractExtraction {
  const x = structuredClone(input);
  const validPage = (page: number) => page >= 1 && page <= x.document.pageCount;
  x.document.illegiblePages = x.document.illegiblePages.filter(validPage);
  for (const [name, field] of Object.entries(termSources(x))) {
    if (!validPage(field.page)) field.page = 0;
    field.quote = field.quote.slice(0, 300);
    if (!field.found) continue;
    const percent = name.endsWith("Pct") || ("basis" in field && field.basis === "pct_of_wages");
    const count = name.endsWith("Days") || name.endsWith("Months");
    const invalidNumber = typeof field.value === "number" &&
      (field.value < 0 || (percent && field.value > 100) || (count && !Number.isSafeInteger(field.value)));
    if (invalidNumber || (name.endsWith("Date") && !isValidISODate(String(field.value)))) {
      field.found = false;
      field.confidence = "low";
    }
  }

  // A stated floor with CPI is a minimum, not a ceiling (and not a zero CPI cap).
  const esc = x.escalation;
  if (esc.type.found && esc.type.value === "cpi_indexed" && esc.capPct.found && esc.capPct.value > 0) {
    esc.type = { ...esc.type, value: "cpi_with_minimum", confidence: "medium" };
    x.attentionNotes.push(
      "Escalation recorded as CPI with minimum %: a numeric floor was stated with CPI (provisional — verify).",
    );
  }
  // True ceilings can say "more than N% or CPI, whichever is greater" — keep annual_capped.
  const escText = `${esc.summary} ${esc.type.quote} ${esc.capPct.quote}`;
  const looksLikeFloor = /greater of|whichever is greater|not less than/i.test(escText);
  const looksLikeCeiling = /more than|not to exceed|no more than|shall not exceed|will not propose/i.test(escText);
  if (esc.type.found && esc.type.value === "annual_capped" && looksLikeFloor && !looksLikeCeiling) {
    esc.type = { ...esc.type, value: "cpi_with_minimum", confidence: "medium" };
    x.attentionNotes.push(
      "Escalation reclassified from capped to CPI with minimum: wording looks like a floor, not a ceiling.",
    );
  }
  if (esc.capPct.found && esc.capPct.value === 0) {
    esc.capPct = { ...esc.capPct, found: false, confidence: "low" };
  }

  // Drop non-renewal notice invented from a mid-term without-cause period (STSH / NFW).
  const notice = x.renewal.nonRenewalNoticeDays;
  const without = x.termination.withoutCauseNoticeDays;
  const noticeText = `${notice.quote} ${x.renewal.type.quote}`;
  const talksAboutNonRenewal = /non[-\s]?renew|not renew|decline.{0,40}(option|renew)|exercis.{0,40}option|before.{0,40}(expir|end of|renewal)|elect not to renew|stop.{0,20}(auto|renew)|notice of non/i
    .test(noticeText);
  const notesSayInferred = x.attentionNotes.some((note) =>
    /nonRenewalNoticeDays.{0,80}infer|infer.{0,80}non[-\s]?renewal|infer.{0,80}without[-\s]?cause|infer.{0,80}terminat/i.test(note));
  if (notice.found && (
    notesSayInferred ||
    (without.found && notice.value === without.value && !talksAboutNonRenewal)
  )) {
    x.renewal.nonRenewalNoticeDays = { ...notice, found: false, confidence: "low" };
    x.attentionNotes.push(
      "Non-renewal notice days cleared: matched without-cause termination (or was marked inferred) without non-renewal / option wording.",
    );
  }

  // One party signed → partly_signed (not fully unsigned, not fully signed).
  if (x.document.executionStatus === "unsigned" && x.dates.signedDate.found && x.dates.signedDate.value) {
    x.document.executionStatus = "partly_signed";
    x.attentionNotes.push("Execution status set to partly signed: a signed date was found but the copy is not fully countersigned.");
  }

  x.attentionNotes = [...new Set(x.attentionNotes.map((note) => note.trim()).filter(Boolean))];
  return x;
}
