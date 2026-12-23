import { z } from "zod";
import { isValidISODate } from "./dates";
import { recoveredEffectiveDate } from "./effectiveDate";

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
const missingDate = { found: false, value: "", page: 0, quote: "", confidence: "low" as const };
const missingNum = { found: false, value: 0, page: 0, quote: "", confidence: "low" as const };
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
  dates: z.object({
    signedDate: date, startDate: date, endDate: date, initialTermMonths: num,
    // Older stored extractions omit this. New AI output always includes it.
    effectiveDate: date.default(missingDate),
  }),
  renewal: z.object({
    type: sourced(z.enum(["none", "automatic", "evergreen", "option_to_renew", "unknown"])),
    renewalTermMonths: num,
    nonRenewalNoticeDays: num,
    // Older stored extractions omit this. New AI output always includes it.
    nonRenewalNoticeMaxDays: num.default(missingNum),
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
    signedDate: x.dates.signedDate,
    startDate: x.dates.startDate,
    endDate: x.dates.endDate,
    initialTermMonths: x.dates.initialTermMonths,
    renewalType: x.renewal.type,
    renewalTermMonths: x.renewal.renewalTermMonths,
    nonRenewalNoticeDays: x.renewal.nonRenewalNoticeDays,
    nonRenewalNoticeMaxDays: x.renewal.nonRenewalNoticeMaxDays,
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

const NOTICE_WORDS: Record<string, string> = {
  thirty: "30", forty: "40", sixty: "60", ninety: "90",
};

function noticeWindowFromQuote(text: string) {
  const normalized = text.replace(/\b(thirty|forty|sixty|ninety)\b/gi, (word) => NOTICE_WORDS[word.toLowerCase()] ?? word);
  const moreThenLess = normalized.match(/not more than[^.]{0,48}?(\d+)[^.]{0,32}?not less than[^.]{0,48}?(\d+)/i);
  if (moreThenLess) {
    const max = Number(moreThenLess[1]);
    const min = Number(moreThenLess[2]);
    if (max > min && min > 0) return { min, max };
  }
  const lessThenMore = normalized.match(/not less than[^.]{0,48}?(\d+)[^.]{0,32}?not more than[^.]{0,48}?(\d+)/i);
  if (lessThenMore) {
    const min = Number(lessThenMore[1]);
    const max = Number(lessThenMore[2]);
    if (max > min && min > 0) return { min, max };
  }
  return null;
}

function readableDate(iso: string) {
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function amountInText(text: string, amount: string) {
  const plain = amount.replace(/,/g, "");
  return new RegExp(`\\$?\\s*${plain.replace(/(\d)(?=(\d{3})+$)/g, "$1,?")}(?:\\.0+)?`).test(text)
    || text.includes(amount) || text.includes(plain);
}

function rewriteInventedPriorAmount(note: string, corpus: string) {
  return note.replace(/from\s+\$\s*([\d,]+(?:\.\d{1,2})?)\s+to\s+\$\s*([\d,]+(?:\.\d{1,2})?)/gi, (full, from, to) => {
    if (amountInText(corpus, from)) return full;
    return `to $${to}. The prior contract amount is not stated in this file`;
  });
}

export function sanitizeExtraction(input: ContractExtraction): ContractExtraction {
  const x = structuredClone(input);
  x.dates.effectiveDate ??= { ...missingDate };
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
  const effective = x.dates.effectiveDate;
  if (!validPage(effective.page)) effective.page = 0;
  effective.quote = effective.quote.slice(0, 300);
  if (effective.found && !isValidISODate(effective.value)) {
    effective.found = false;
    effective.confidence = "low";
  }
  if (!effective.found) {
    const recovered = recoveredEffectiveDate(x);
    if (recovered) x.dates.effectiveDate = recovered;
  }

  // A stated floor with CPI is a minimum, not a ceiling (and not a zero CPI cap).
  const esc = x.escalation;
  if (esc.type.found && esc.type.value === "cpi_indexed" && esc.capPct.found && esc.capPct.value > 0) {
    esc.type = { ...esc.type, value: "cpi_with_minimum", confidence: "medium" };
    x.attentionNotes.push(
      "Escalation recorded as CPI with minimum %: a numeric floor was stated with CPI (provisional — verify).",
    );
  }
  // "Whichever is greater" / "greater of" is a floor even when the sentence also says "will not propose more than".
  const escText = `${esc.summary} ${esc.type.quote} ${esc.capPct.quote}`;
  const looksLikeFloor = /greater of|whichever is greater|not less than/i.test(escText);
  if (esc.type.found && esc.type.value === "annual_capped" && looksLikeFloor) {
    esc.type = { ...esc.type, value: "cpi_with_minimum", confidence: "medium" };
    x.attentionNotes.push(
      "Escalation reclassified from capped to CPI with minimum: wording looks like a floor, not a ceiling.",
    );
  }
  if (esc.capPct.found && esc.capPct.value === 0) {
    esc.capPct = { ...esc.capPct, found: false, confidence: "low" };
  }

  x.renewal.nonRenewalNoticeMaxDays ??= { ...missingNum };
  const noticeWindow = noticeWindowFromQuote(`${x.renewal.nonRenewalNoticeDays.quote} ${x.renewal.type.quote} ${x.renewal.nonRenewalNoticeMaxDays.quote}`);
  if (noticeWindow) {
    x.renewal.nonRenewalNoticeDays = {
      ...x.renewal.nonRenewalNoticeDays, found: true, value: noticeWindow.min, confidence: x.renewal.nonRenewalNoticeDays.confidence === "low" ? "medium" : x.renewal.nonRenewalNoticeDays.confidence,
    };
    x.renewal.nonRenewalNoticeMaxDays = {
      ...x.renewal.nonRenewalNoticeMaxDays, found: true, value: noticeWindow.max,
      page: x.renewal.nonRenewalNoticeMaxDays.page || x.renewal.nonRenewalNoticeDays.page,
      quote: x.renewal.nonRenewalNoticeMaxDays.quote || x.renewal.nonRenewalNoticeDays.quote,
      confidence: "medium",
    };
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
    x.renewal.nonRenewalNoticeMaxDays = { ...x.renewal.nonRenewalNoticeMaxDays, found: false, confidence: "low" };
    x.attentionNotes.push(
      "Non-renewal notice days cleared: matched without-cause termination (or was marked inferred) without non-renewal / option wording.",
    );
  }

  if (x.dates.startDate.found && /on or before/i.test(x.dates.startDate.quote)) {
    if (x.dates.startDate.confidence === "high") x.dates.startDate.confidence = "medium";
    x.attentionNotes.push(
      "Start date uses the latest allowed day: the agreement begins on or before that date.",
    );
    const startPattern = new RegExp(`\\b${x.dates.startDate.value}\\b|\\b${readableDate(x.dates.startDate.value)}\\b`, "i");
    for (const key of ["summary"] as const) {
      if (x[key] && !/on or before/i.test(x[key])) {
        x[key] = x[key].replace(startPattern, (match) => `on or before ${match}`);
      }
    }
    for (const summary of [x.revenue, x.escalation, x.termination]) {
      if (summary.summary && !/on or before/i.test(summary.summary)) {
        summary.summary = summary.summary.replace(startPattern, (match) => `on or before ${match}`);
      }
    }
  }

  const corpus = Object.values(termSources(x)).map((field) => field.quote).join("\n");
  x.attentionNotes = x.attentionNotes.map((note) => rewriteInventedPriorAmount(note, corpus));

  // One party signed → partly_signed (not fully unsigned, not fully signed).
  if (x.document.executionStatus === "unsigned" && x.dates.signedDate.found && x.dates.signedDate.value) {
    x.document.executionStatus = "partly_signed";
    x.attentionNotes.push("Execution status set to partly signed: a signed date was found but the copy is not fully countersigned.");
  }

  x.attentionNotes = [...new Set(x.attentionNotes.map((note) => note.trim()).filter(Boolean))];
  return x;
}
