import { z } from "zod";
import { isValidISODate } from "./dates";
import { ContractExtractionSchema, sanitizeExtraction, termSources, type ContractExtraction } from "./extractionSchema";
import { suggestedEffectiveDate } from "./effectiveDate";
import type { ContractDoc } from "./types";

const fields = ContractExtractionSchema.shape;
const revenue = fields.revenue.shape;
const escalation = fields.escalation.shape;
const date = z.string().refine(isValidISODate, "Enter a valid calendar date.").nullable();
const text = z.string().trim().nullable();
const summary = z.string().nullable().transform((value) => value ?? "");
const count = z.int().nonnegative().nullable();
const percent = z.number().min(0).max(100).nullable();
const flag = z.boolean().nullable();
const fringe = z.object({
  basis: revenue.fringeHealthcare.shape.basis,
  value: z.number().nonnegative(),
}).refine((item) => item.basis !== "pct_of_wages" || item.value <= 100, "Percentage cannot exceed 100.");
export type FringeTerm = z.infer<typeof fringe>;

// Normalize null list/summary inputs once so review and calculations can use
// the same shape for partial drafts and confirmed terms.
export const termsDraftZod = z.object({
  documentType: fields.document.shape.documentType.nullable().transform((v) => v ?? "other"),
  executionStatus: fields.document.shape.executionStatus.nullable().transform((v) => v ?? "unknown"),
  clientName: text,
  issiEntityName: text,
  clientState: text,
  segment: fields.segment.shape.value.nullable(),
  serviceLines: fields.serviceLines.shape.value.nullable().transform((v) => v ?? []),
  signedDate: date,
  startDate: date,
  endDate: date,
  initialTermMonths: count,
  renewalType: fields.renewal.shape.type.shape.value.nullable(),
  renewalTermMonths: count,
  nonRenewalNoticeDays: count,
  nonRenewalNoticeMaxDays: count.optional().transform((value) => value ?? null),
  forCauseAllowed: flag,
  forCauseCureDays: count,
  withoutCauseAllowed: flag,
  withoutCauseNoticeDays: count,
  terminationSummary: summary,
  revenueModel: revenue.model.shape.value.nullable(),
  managementFeeFlat: z.number().nonnegative().nullable(),
  managementFeeFlatPeriod: revenue.managementFeeFlatPeriod.shape.value.nullable(),
  managementFeePct: percent,
  fringePct: percent,
  fringeIncludes: revenue.fringeIncludes.shape.value.nullable().transform((v) => v ?? []),
  fringeWageTax: fringe.nullable(),
  fringeWorkersComp: fringe.nullable(),
  fringeHealthcare: fringe.nullable(),
  wagesPassedThrough: flag,
  paymentTermsDays: count,
  revenueSummary: summary,
  escalationPresent: flag,
  escalationType: escalation.type.shape.value.nullable(),
  escalationCapPct: percent,
  escalationAppliesTo: escalation.appliesTo.shape.value.nullable().transform((v) => v ?? []),
  escalationSummary: summary,
  summary,
  facilityId: text,
  lastHealthcareIncreaseDate: date,
});
export type ContractTerms = z.output<typeof termsDraftZod>;
type Field = keyof ContractTerms;

export function toTerms(x: ContractExtraction, keep?: ContractTerms | null): ContractTerms {
  x = sanitizeExtraction(x);
  const values = Object.entries(termSources(x)).map(([key, item]) => {
    if (!item.found) return [key, null];
    return [key, "basis" in item ? { basis: item.basis, value: item.value } : item.value];
  });
  return termsDraftZod.parse({
    ...Object.fromEntries(values),
    documentType: x.document.documentType,
    executionStatus: x.document.executionStatus,
    terminationSummary: x.termination.summary,
    revenueSummary: x.revenue.summary,
    escalationSummary: x.escalation.summary,
    summary: x.summary,
    facilityId: keep?.facilityId ?? null,
    lastHealthcareIncreaseDate: keep?.lastHealthcareIncreaseDate ?? null,
  });
}

export function extractedDraft(current: ContractDoc, extraction: ContractExtraction) {
  const terms = toTerms(extraction, current.terms ?? current.confirmedTerms);
  // Before versioning there was no manualRate marker. Preserve an existing
  // confirmed correction when it differs from the old AI result.
  const source = current.extraction?.revenue.fringeHealthcare;
  const rate = current.confirmedTerms?.fringeHealthcare;
  const legacyCorrection = current.manualRate == null && !!current.confirmedTerms && !!source &&
    (source.found ? source.value !== rate?.value || source.basis !== rate?.basis : !!rate);
  if (current.versionDraft?.manualRate ?? (current.manualRate || legacyCorrection)) {
    terms.fringeHealthcare = (current.versionDraft?.manualRate ? current.terms : current.confirmedTerms)?.fringeHealthcare ?? null;
  }
  // A reviewer may have deliberately cleared the facility after the first run.
  if (!current.extractedAt) terms.facilityId ??= current.pendingFacilityId;
  return {
    terms, pendingFacilityId: null,
    ...(!current.extractedAt && current.versionDraft && {
      versionDraft: {
        ...current.versionDraft,
        effectiveDate: current.versionDraft.effectiveDate
          ?? suggestedEffectiveDate(extraction, terms, current.versionDraft.relationship),
      },
    }),
    ...(legacyCorrection && { manualRate: true, manualReason: "Previously confirmed rate differs from extraction" }),
    title: current.titleEdited ? current.title : terms.clientName || current.fileName,
  };
}

export function fringeApplies(t: ContractTerms): boolean {
  return t.revenueModel !== "profit_and_loss" && t.revenueModel !== "other" && t.revenueModel !== "fixed_price";
}

export function billsHealthcare(t: ContractTerms): boolean {
  return fringeApplies(t) && (t.fringeHealthcare != null || t.fringeIncludes.includes("healthcare"));
}

export function fringeLabel(item: FringeTerm): string {
  if (item.basis === "pct_of_wages") return `${item.value}% of wages`;
  const amount = item.value.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 0 });
  const unit = {
    flat_monthly: " / month",
    flat_annual: " / year",
    per_employee_monthly: " per employee / month",
    other: " (check basis)",
  }[item.basis];
  return amount + unit;
}

export function healthcareLabel(t: ContractTerms): string {
  if (!billsHealthcare(t)) return "—";
  if (t.fringeHealthcare) return fringeLabel(t.fringeHealthcare);
  return t.fringePct == null ? "Included in fringe" : `included in ${t.fringePct}% fringe`;
}

function displayValue(value: ContractTerms[Field]): string | null {
  if (value == null) return null;
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "object") return fringeLabel(value);
  return String(value);
}

export function diffTerms(a: ContractTerms, b: ContractTerms) {
  return termsDraftZod.keyof().options.flatMap((field) => {
    const from = displayValue(a[field]);
    const to = displayValue(b[field]);
    return from === to ? [] : [{ field, from, to }];
  });
}

export function historyDiff(a: ContractTerms | null, b: ContractTerms) {
  // Never copy contract text, client names or source quotes into the audit log.
  return a ? diffTerms(a, b).map((change) =>
    /summary|name|clientState/i.test(change.field) ? { field: change.field, from: null, to: null } : change) : [];
}

export const fringeFields = ["fringeWageTax", "fringeWorkersComp", "fringeHealthcare"] as const;

// A list of covered benefits alone doesn't establish an amount ISSI can bill.
export function hasPassThroughBilling(t: ContractTerms): boolean {
  if (t.managementFeeFlat != null || t.managementFeePct != null || t.fringePct != null) return true;
  return fringeFields.some((key) => {
    const item = t[key];
    return item != null && item.basis !== "other" && fringe.safeParse(item).success;
  });
}

export function relevantFields(t: ContractTerms): Set<Field> {
  const visible = new Set<Field>(termsDraftZod.keyof().options);
  const hide = (...keys: Field[]) => keys.forEach((key) => visible.delete(key));
  if (t.renewalType === "none") hide("renewalTermMonths", "nonRenewalNoticeDays", "nonRenewalNoticeMaxDays");
  if (t.nonRenewalNoticeMaxDays == null || (t.nonRenewalNoticeDays != null && t.nonRenewalNoticeMaxDays <= t.nonRenewalNoticeDays)) {
    hide("nonRenewalNoticeMaxDays");
  }
  if (t.escalationType !== "annual_capped" && t.escalationType !== "cpi_with_minimum") hide("escalationCapPct");
  if (t.forCauseAllowed === false) hide("forCauseCureDays");
  if (t.withoutCauseAllowed === false) hide("withoutCauseNoticeDays");
  const model = t.revenueModel;
  if (model !== "flat_management_fee" && model !== "pass_through_with_fee" && model !== "fixed_price") {
    hide("managementFeeFlat", "managementFeeFlatPeriod");
  }
  if (model !== "pct_gross_wages" && model !== "pass_through_with_fee") hide("managementFeePct");
  if (!fringeApplies(t)) hide("fringePct", "fringeIncludes", ...fringeFields);
  if (!billsHealthcare(t)) hide("lastHealthcareIncreaseDate");
  return visible;
}

export function attentionFields(t: ContractTerms, extraction: ContractExtraction) {
  const visible = relevantFields(t);
  const sources = termSources(extraction);
  return (Object.keys(sources) as (keyof typeof sources)[]).filter((key) => {
    if (!visible.has(key) || (t.fringePct != null && fringeFields.some((field) => field === key))) return false;
    return !sources[key].found || sources[key].confidence === "low";
  });
}

/** One-line Overview headline for Steve: term length, renewal, status, signed date. */
export function termHeadline(t: ContractTerms): string {
  const parts: string[] = [];
  if (t.initialTermMonths && t.initialTermMonths > 0) {
    parts.push(`${t.initialTermMonths}-month term`);
  } else if (t.startDate && t.endDate) {
    parts.push(`${t.startDate} → ${t.endDate}`);
  } else if (t.endDate) {
    parts.push(`Ends ${t.endDate}`);
  }
  if (t.renewalType) {
    parts.push(t.renewalType === "none" ? "No automatic renewal"
      : t.renewalTermMonths ? `${humanRenewal(t.renewalType)} · ${t.renewalTermMonths} mo`
        : humanRenewal(t.renewalType));
  }
  if (t.executionStatus === "signed" && t.signedDate) parts.push(`Signed ${t.signedDate}`);
  else {
    if (t.executionStatus) parts.push(humanRenewal(t.executionStatus));
    if (t.signedDate) parts.push(`Signed ${t.signedDate}`);
  }
  return parts.join(" · ");
}

function humanRenewal(value: string) {
  return value.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());
}

export function confirmIssues(t: ContractTerms) {
  const blocking: string[] = [];
  const warnings: string[] = [];
  const visible = relevantFields(t);
  if (!t.clientName?.trim()) blocking.push("Enter a client name.");
  if (!t.segment) blocking.push("Select a segment.");
  if (!t.revenueModel) blocking.push("Select a revenue model.");
  if (!t.startDate && !t.endDate) blocking.push("Enter a start or end date.");
  if (!t.endDate) warnings.push("End date missing.");
  if (t.executionStatus === "draft") {
    warnings.push("This document is marked as a draft / not executed. Confirm only if you intend to track it.");
  } else if (t.executionStatus === "partly_signed") {
    warnings.push("This document is only partly signed (not fully countersigned). Confirm only if you intend to track it.");
  } else if (t.executionStatus !== "signed") {
    warnings.push("The document is not confirmed as signed.");
  }
  if (
    visible.has("nonRenewalNoticeDays") &&
    (t.renewalType === "automatic" || t.renewalType === "evergreen" || t.renewalType === "option_to_renew") &&
    t.nonRenewalNoticeDays == null
  ) {
    warnings.push("Non-renewal notice days are missing — renewal alerts will not use a notice deadline.");
  }

  const flat = visible.has("managementFeeFlat") ? t.managementFeeFlat : null;
  const pct = visible.has("managementFeePct") ? t.managementFeePct : null;
  if (flat != null && t.managementFeeFlatPeriod !== "monthly" && t.managementFeeFlatPeriod !== "annual") {
    if (t.revenueModel === "fixed_price") {
      warnings.push("Fee period is not monthly or annual — annual contract price cannot be calculated (e.g. per-visit rates).");
    } else {
      blocking.push("Choose a monthly or annual fee period.");
    }
  }
  if (t.revenueModel === "flat_management_fee" && flat == null) blocking.push("Enter the flat fee.");
  if (t.revenueModel === "fixed_price" && flat == null) {
    warnings.push("No fixed price amount recorded — confirm if rates are per visit / unit only.");
  }
  if (t.revenueModel === "pct_gross_wages" && pct == null) blocking.push("Enter the management fee percentage.");
  if (t.revenueModel === "pass_through_with_fee") {
    if (!hasPassThroughBilling(t)) blocking.push("Enter a management fee, combined fringe % or itemized fringe charge with a known basis.");
    else if (!flat && !pct) warnings.push("No positive management fee is recorded. Confirm that ISSI bills only fringe in addition to pass-through costs.");
    if (flat != null && pct != null) warnings.push("Both a flat fee and a fee % are set — does ISSI earn both?");
  }
  return { blocking, warnings };
}
