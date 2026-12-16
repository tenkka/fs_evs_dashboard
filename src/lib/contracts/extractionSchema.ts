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
    executionStatus: z.enum(["signed", "unsigned", "draft", "unknown"]),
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
    model: sourced(z.enum(["flat_management_fee", "pct_gross_wages", "pass_through_with_fee", "profit_and_loss", "other"])),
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
    type: sourced(z.enum(["annual_automatic", "annual_capped", "cpi_indexed", "renegotiation_required", "none"])),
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
  return x;
}
