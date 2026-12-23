import assert from "node:assert/strict";
import test from "node:test";
import { Timestamp } from "firebase/firestore";
import { alertState, computeKeyDates, estimateRevenue, inRenewalWindow, legacyReasons, needsAction, revenueFromTerms, urgencyLevel } from "./compute";
import { legacyInsights as allLegacyInsights } from "./insights";
import { contractHash, findDuplicates, syncTitle, validateContractFile } from "./contracts";
import { addMonths, diffDays, isValidISODate, monthsBetween } from "./dates";
import { contractDocument, versionDraftSchema } from "./documents";
import { ContractExtractionSchema, sanitizeExtraction } from "./extractionSchema";
import { assertContractStoragePath } from "./firebaseSafety";
import { CONTRACT_OUTPUT_FORMAT, COMPACT_OUTPUT_FORMAT, parseCompactExtraction } from "./jsonSchema";
import { buildContractReport, reportNames } from "./reports";
import type { ContractReportDoc } from "./types";
import { compareContracts, contractView, matches, needsAttention, summaryCards } from "./list";
import { canTransition, isTracked, ownsLease, runnable } from "./status";
import { billsHealthcare, confirmIssues, extractedDraft, healthcareLabel, relevantFields, termHeadline, termsDraftZod, toTerms, type ContractTerms } from "./terms";
import { suggestedEffectiveDate } from "./effectiveDate";
import { agreementChain, documentKind, initialVersion, linkedDocuments, matchClients, planVersions, resolveVersions, reviewedTerms, VersionError } from "./versions";
import type { ContractRecord } from "./transactions";
import { rateHistory } from "./healthcare";
import { clausePages, evidence } from "./clauseEvidence";
import { AMENDED_SUMMARY_PROMPT, EXTRACTION_SYSTEM_PROMPT } from "./prompt";

function terms(overrides: Partial<ContractTerms> = {}): ContractTerms {
  const empty = Object.fromEntries(termsDraftZod.keyof().options.map((key) => [key, null]));
  return termsDraftZod.parse({
    ...empty, clientName: "Example", executionStatus: "signed", segment: "education",
    endDate: "2027-06-30", revenueModel: "flat_management_fee", managementFeeFlatPeriod: "annual",
    managementFeeFlat: 1000, ...overrides,
  });
}

test("calendar validation, month end and short cross-year gaps", () => {
  assert.equal(isValidISODate("2026-02-31"), false);
  assert.equal(isValidISODate("2028-02-29"), true);
  assert.equal(addMonths("2024-02-29", 12), "2025-02-28");
  assert.equal(monthsBetween("2026-01-31", "2026-02-28"), 1);
  assert.equal(diffDays("2026-03-07", "2026-03-09"), 2);
  assert.equal(computeKeyDates(terms({ endDate: "2027-01-02" }), "2026-12-31").timeLeft, "2 days");
});

test("six-month window, expiration and notice priority", () => {
  const dates = computeKeyDates(terms(), "2026-12-30");
  assert.equal(dates.kind, "expiration");
  assert.equal(dates.daysLeft != null, true);
  assert.equal(alertState(dates, "2026-12-29"), "upcoming");
  assert.equal(alertState(dates, "2026-12-30"), "due");
  const notice = computeKeyDates(terms({ nonRenewalNoticeDays: 90 }), "2027-04-02");
  assert.equal(notice.noticeDeadline, "2027-04-01");
  assert.equal(alertState(notice, "2027-04-02"), "overdue");
  const expired = computeKeyDates(terms(), "2027-07-01");
  assert.equal(alertState(expired, "2027-07-01"), "expired");
  assert.equal(expired.daysLeft, null);
  assert.equal(inRenewalWindow(expired, "2027-07-01", 6), true);
});

test("urgency ladder: 6 mo → 3 mo → 35-day → 30-day critical; rolling critical needs action", () => {
  const end = "2027-06-30";
  const t = terms({ endDate: end, renewalType: "none" });
  const at = (day: string) => {
    const dates = computeKeyDates(t, day);
    const state = alertState(dates, day);
    return { dates, state, urgency: urgencyLevel(state, dates, day) };
  };
  assert.equal(at("2026-12-30").urgency, "six_month"); // opens 6-month due window
  assert.equal(at("2027-03-31").urgency, "three_month"); // within 3 months
  assert.equal(at("2027-05-28").urgency, "one_month"); // ≤35 days (33 days)
  assert.equal(at("2027-05-31").urgency, "critical"); // ≤30 days
  assert.equal(needsAction("due", "six_month"), true);
  assert.equal(needsAction("rolling", "none"), false);
  const rolling = terms({ endDate: "2026-12-01", renewalType: "automatic", renewalTermMonths: 3 });
  const soonDay = "2027-02-15";
  const soonDates = computeKeyDates(rolling, soonDay);
  const soonState = alertState(soonDates, soonDay);
  assert.equal(soonState, "rolling");
  assert.equal(urgencyLevel(soonState, soonDates, soonDay), "none");
  assert.ok(soonDates.daysLeft != null && soonDates.daysLeft <= 30);
  assert.ok(termHeadline(terms({
    initialTermMonths: 36, renewalType: "automatic", renewalTermMonths: 12,
    executionStatus: "signed", signedDate: "2024-01-25",
  })).includes("Signed 2024-01-25"));
  const fixed = revenueFromTerms(terms({
    revenueModel: "fixed_price", managementFeeFlat: 892.85, managementFeeFlatPeriod: "monthly",
  }));
  assert.equal(fixed.applicable, true);
  assert.equal(fixed.flatAnnual, 892.85 * 12);
});

test("August 31 annual renewal enters dashboard, renewal exports and segment totals on February 28", () => {
  const confirmedTerms = terms({ endDate: "2025-08-31", renewalType: "automatic", renewalTermMonths: 12 });
  for (const day of ["2026-02-27", "2026-02-28", "2026-03-01"]) {
    const due = day >= "2026-02-28";
    const view = contractView({ ...exampleDocument(), id: "eom", status: "active", confirmedTerms }, day);
    assert.equal(view.keyDates?.alertDate, "2026-02-28");
    assert.equal(view.alertState, due ? "due" : "upcoming");
    assert.equal(needsAttention(view), due);
    assert.equal(matches(view, { alert: "action" }), due);
    const pdf = buildContractReport([view], "renewals", "pdf", day);
    const workbook = buildContractReport([view], "renewals", "xlsx", day);
    const segments = buildContractReport([view], "segments", "xlsx", day);
    assert.ok(pdf.format === "pdf" && workbook.format === "xlsx" && segments.format === "xlsx");
    assert.equal(pdf.html.includes("2026-08-31"), due);
    assert.equal(workbook.sheets[0].rows.length, Number(due));
    assert.deepEqual(segments.sheets[0].rows.at(-1)?.slice(2, 4), [Number(due), Number(due)]);
  }
});

test("notice-only report matches do not inflate segment renewals; 12-month windows clamp leap days", () => {
  const day = "2026-02-28";
  const confirmedTerms = terms({ endDate: "2026-09-30", renewalType: "automatic", nonRenewalNoticeDays: 30 });
  const view = contractView({ ...exampleDocument(), id: "notice", status: "active", confirmedTerms }, day);
  assert.equal(view.keyDates?.noticeDeadline, "2026-08-31");
  assert.equal(view.alertState, "upcoming");
  assert.equal(inRenewalWindow(view.keyDates!, day, 6), true);
  const segments = buildContractReport([view], "segments", "xlsx", day);
  assert.ok(segments.format === "xlsx");
  assert.equal(segments.sheets[0].rows.at(-1)?.[3], 0);
  const leap = computeKeyDates(terms({ endDate: "2028-02-29" }), "2027-02-28");
  assert.equal(inRenewalWindow(leap, "2027-02-27", 12), false);
  assert.equal(inRenewalWindow(leap, "2027-02-28", 12), true);
});

test("a fixed first term keeps its reminder through the transition to monthly renewals", () => {
  const t = terms({ startDate: "2023-08-01", endDate: "2026-08-01", renewalType: "automatic", renewalTermMonths: 1 });
  const state = (day: string, change: Partial<ContractTerms> = {}) =>
    alertState(computeKeyDates({ ...t, ...change }, day), day);
  assert.equal(state("2026-01-31"), "upcoming");
  assert.equal(state("2026-02-01"), "due");
  assert.equal(state("2026-02-01", { startDate: null }), "due");
  assert.equal(state("2026-07-31", { nonRenewalNoticeDays: 30 }), "overdue");
  assert.equal(state("2026-08-01"), "due");
  const after = computeKeyDates(t, "2026-08-02");
  assert.equal(after.date, "2026-09-01");
  assert.equal(after.alertDate, null);
  assert.equal(alertState(after, "2026-08-02"), "rolling");
  assert.equal(inRenewalWindow(after, "2026-08-02", 6), true);
  assert.equal(state("2026-07-05", { startDate: "2026-07-01" }), "rolling");
  assert.equal(state("2026-07-05", { startDate: null, initialTermMonths: 1 }), "rolling");
});

test("renewals remain anchored, even with zero step or a leap-year start", () => {
  for (const renewalTermMonths of [0, 12]) {
    const t = terms({ renewalType: "automatic", renewalTermMonths, endDate: "2020-02-29" });
    assert.equal(computeKeyDates(t, "2027-06-15").date, "2028-02-29");
  }
  for (const [startDate, expected] of [["2020-02-29", "2028-02-29"], ["2028-01-15", "2029-01-15"]]) {
    const t = terms({ renewalType: "evergreen", endDate: null, startDate });
    const dates = computeKeyDates(t, "2027-06-15");
    assert.equal(dates.kind, "anniversary");
    assert.equal(dates.date, expected);
  }
});

test("rolling vs no date, without January 31 drift", () => {
  const t = terms({ renewalType: "automatic", endDate: "2026-01-31", renewalTermMonths: 1 });
  const today = "2026-03-01";
  const dates = computeKeyDates(t, today);
  assert.equal(dates.date, "2026-03-31");
  assert.equal(alertState(dates, today), "rolling");
  assert.equal(inRenewalWindow(dates, today, 6), true);
  const unknown = computeKeyDates({ ...t, endDate: null }, today);
  assert.equal(alertState(unknown, today), "unknown");
  assert.equal(inRenewalWindow(unknown, today, 6), false);
});

function example(node: Record<string, unknown>): unknown {
  assert.ok(!("$ref" in node || "$schema" in node || "minimum" in node || "maximum" in node));
  if (node.type === "object") {
    const props = node.properties as Record<string, Record<string, unknown>>;
    assert.equal(node.additionalProperties, false);
    assert.deepEqual(node.required, Object.keys(props));
    return Object.fromEntries(Object.entries(props).map(([name, child]) => [name, example(child)]));
  }
  if (node.type === "array") return [example(node.items as Record<string, unknown>)];
  if (node.type === "string") return Array.isArray(node.enum) ? node.enum[0] : "";
  if (node.type === "boolean") return false;
  return 0;
}

test("strict extraction schema retains enums and protects reviewer inputs", () => {
  const compact = example(COMPACT_OUTPUT_FORMAT.schema) as Record<string, unknown>;
  const fee = { field: "revenue.managementFeePct", page: 2, found: true, quote: "20%", confidence: "high" };
  compact.sources = [fee];
  Object.assign(compact.revenue as object, { managementFeePct: 20 });
  const expanded = parseCompactExtraction(structuredClone(compact));
  assert.equal(expanded.revenue.managementFeePct.value, 20);
  assert.equal(expanded.revenue.managementFeePct.page, 2);
  assert.equal(expanded.revenue.fringeHealthcare.found, false);
  assert.equal(expanded.revenue.fringeHealthcare.basis, "pct_of_wages");
  assert.equal(expanded.parties.clientName.found, false);
  const uploaded = { ...exampleDocument(), pendingFacilityId: "site" };
  const initial = extractedDraft(uploaded, expanded);
  assert.equal(initial.terms.facilityId, "site");
  assert.equal(initial.pendingFacilityId, null);
  const confirmed = { ...initial.terms, facilityId: null, lastHealthcareIncreaseDate: "2025-02-01" };
  const rerun = extractedDraft({ ...uploaded, extractedAt: new Date(), confirmedTerms: confirmed }, expanded);
  assert.equal(rerun.terms.facilityId, null);
  assert.equal(rerun.terms.lastHealthcareIncreaseDate, "2025-02-01");
  const manual = { ...confirmed, fringeHealthcare: { value: 6.5, basis: "pct_of_wages" as const } };
  const corrected = extractedDraft({ ...uploaded, extractedAt: new Date(), confirmedTerms: manual, manualRate: true }, expanded);
  assert.deepEqual(corrected.terms.fringeHealthcare, manual.fringeHealthcare);
  const legacy = extractedDraft({ ...uploaded, extraction: expanded, extractedAt: new Date(), confirmedTerms: manual }, expanded);
  assert.deepEqual(legacy.terms.fringeHealthcare, manual.fringeHealthcare);
  assert.equal(legacy.manualRate, true);
  assert.throws(() => parseCompactExtraction({ ...compact, sources: [fee, fee] }));
});

test("alert evidence follows inherited clauses and excludes unsupported page links", () => {
  const x = ContractExtractionSchema.parse(example(CONTRACT_OUTPUT_FORMAT.schema));
  x.document.pageCount = 8;
  Object.assign(x.dates.endDate, { found: true, value: "2027-06-30", page: 4, confidence: "high" });
  Object.assign(x.renewal.nonRenewalNoticeDays, { found: true, value: 90, page: 4, confidence: "high" });
  Object.assign(x.revenue.fringeHealthcare, { found: true, value: 4.5, basis: "pct_of_wages", page: 6, confidence: "high" });
  const prior: ContractRecord = { ...exampleDocument(), id: "prior", extraction: x, status: "archived",
    confirmedTerms: terms({ nonRenewalNoticeDays: 90, fringeHealthcare: { basis: "pct_of_wages", value: 4.5 } }) };
  const amendment: ContractRecord = { ...prior, id: "amendment", extraction: null, status: "active",
    relationship: "amendment", previousVersionId: prior.id, amendmentFields: ["managementFeePct"] };
  const records = new Map([[prior.id, prior], [amendment.id, amendment]]);
  const links = clausePages(amendment, records, ["endDate", "nonRenewalNoticeDays"]);
  assert.equal(links.length, 1);
  assert.equal(links[0].record.id, prior.id);
  assert.equal(links[0].page, 4);
  assert.equal(clausePages(prior, records, ["fringeHealthcare"])[0].page, 6);
  assert.deepEqual(clausePages({ ...prior, manualRate: true }, records, ["fringeHealthcare"]), []);
  assert.deepEqual(clausePages({ ...prior, status: "needs_review" }, records, ["endDate"]), []);
  assert.deepEqual(clausePages({ ...prior, confirmedTerms: terms({ endDate: "2029-01-01" }) }, records, ["endDate"]), []);
  assert.deepEqual(clausePages(amendment, new Map(), ["endDate"]), []);
  x.attentionNotes = ["Section numbering is duplicated or inconsistent."];
  const noted = { ...prior, extraction: x };
  assert.equal(evidence(noted, "endDate", noted.confirmedTerms!).issue, "");
  assert.equal(clausePages(noted, new Map([[noted.id, noted]]), ["endDate"])[0].page, 4);
});

test("invalid sources become missing without mutating input", () => {
  const x = ContractExtractionSchema.parse(example(CONTRACT_OUTPUT_FORMAT.schema));
  Object.assign(x.dates.startDate, { found: true, value: "2026-02-31", quote: "x".repeat(320), page: 8 });
  Object.assign(x.revenue.fringeHealthcare, { found: true, basis: "pct_of_wages", value: 101 });
  Object.assign(x.termination.forCauseAllowed, { found: true, value: false });
  const clean = sanitizeExtraction(x);
  assert.equal(clean.dates.startDate.page, 0);
  assert.equal(clean.dates.startDate.confidence, "low");
  assert.equal(clean.dates.startDate.quote.length, 300);
  assert.equal(x.dates.startDate.found, true);
  const t = toTerms(clean, terms({ facilityId: "abc", lastHealthcareIncreaseDate: "2026-01-01" }));
  assert.equal(t.startDate, null);
  assert.equal(t.fringeHealthcare, null);
  assert.equal(t.facilityId, "abc");
  assert.equal(t.lastHealthcareIncreaseDate, "2026-01-01");
  assert.equal(t.forCauseAllowed, false);
  assert.deepEqual(t.serviceLines, []);
});

test("sanitize maps CPI floor to cpi_with_minimum and does not copy termination into non-renewal notice", () => {
  const x = ContractExtractionSchema.parse(example(CONTRACT_OUTPUT_FORMAT.schema));
  x.document.pageCount = 5;
  Object.assign(x.escalation.type, { found: true, value: "cpi_indexed", page: 2, confidence: "high", quote: "greater of 3% or CPI" });
  Object.assign(x.escalation.capPct, { found: true, value: 3, page: 2, confidence: "high", quote: "3%" });
  Object.assign(x.escalation.present, { found: true, value: true, page: 2 });
  Object.assign(x.renewal.type, { found: true, value: "automatic", page: 1, confidence: "high" });
  Object.assign(x.renewal.nonRenewalNoticeDays, { found: false, value: 0, page: 0 });
  Object.assign(x.termination.withoutCauseNoticeDays, {
    found: true, value: 90, page: 3, quote: "90 days written notice", confidence: "high",
  });
  const clean = sanitizeExtraction(x);
  assert.equal(clean.escalation.type.value, "cpi_with_minimum");
  assert.equal(clean.escalation.capPct.value, 3);
  assert.equal(clean.escalation.capPct.found, true);
  assert.equal(clean.renewal.nonRenewalNoticeDays.found, false);
  assert.ok(clean.attentionNotes.some((note) => /minimum/i.test(note)));

  const floorFromCap = ContractExtractionSchema.parse(example(CONTRACT_OUTPUT_FORMAT.schema));
  floorFromCap.document.pageCount = 2;
  Object.assign(floorFromCap.escalation.type, {
    found: true, value: "annual_capped", page: 1, confidence: "high", quote: "greater of 3% or CPI",
  });
  Object.assign(floorFromCap.escalation.capPct, { found: true, value: 3, page: 1, quote: "3%" });
  floorFromCap.escalation.summary = "Fees increase by the greater of 3% or CPI each year.";
  assert.equal(sanitizeExtraction(floorFromCap).escalation.type.value, "cpi_with_minimum");

  // LBCC-style "more than 3% or CPI, whichever is greater" is a floor, not a hard 3% cap.
  const ceiling = ContractExtractionSchema.parse(example(CONTRACT_OUTPUT_FORMAT.schema));
  ceiling.document.pageCount = 2;
  Object.assign(ceiling.escalation.type, {
    found: true, value: "annual_capped", page: 1, confidence: "high",
    quote: "will not propose an annual increase of more than 3% or CPI, whichever is greater",
  });
  Object.assign(ceiling.escalation.capPct, { found: true, value: 3, page: 1, quote: "3%" });
  ceiling.escalation.summary = "ISSI will not propose an annual increase of more than 3% or CPI, whichever is greater.";
  const kept = sanitizeExtraction(ceiling);
  assert.equal(kept.escalation.type.value, "cpi_with_minimum");
  assert.equal(kept.escalation.capPct.value, 3);
  assert.ok(kept.attentionNotes.some((note) => /reclassified from capped/i.test(note)));

  const hardCap = ContractExtractionSchema.parse(example(CONTRACT_OUTPUT_FORMAT.schema));
  hardCap.document.pageCount = 2;
  Object.assign(hardCap.escalation.type, {
    found: true, value: "annual_capped", page: 1, confidence: "high", quote: "shall not exceed 3% per year",
  });
  Object.assign(hardCap.escalation.capPct, { found: true, value: 3, page: 1, quote: "3%" });
  hardCap.escalation.summary = "Annual increases shall not exceed 3%.";
  assert.equal(sanitizeExtraction(hardCap).escalation.type.value, "annual_capped");

  const zeroCap = ContractExtractionSchema.parse(example(CONTRACT_OUTPUT_FORMAT.schema));
  zeroCap.document.pageCount = 2;
  Object.assign(zeroCap.escalation.type, { found: true, value: "cpi_indexed", page: 1 });
  Object.assign(zeroCap.escalation.capPct, { found: true, value: 0, page: 1 });
  const cleared = sanitizeExtraction(zeroCap);
  assert.equal(cleared.escalation.type.value, "cpi_indexed");
  assert.equal(cleared.escalation.capPct.found, false);

  // STSH/NFW-style: equal days copied from without-cause without non-renewal wording → drop.
  const inferred = ContractExtractionSchema.parse(example(CONTRACT_OUTPUT_FORMAT.schema));
  inferred.document.pageCount = 3;
  Object.assign(inferred.renewal.nonRenewalNoticeDays, {
    found: true, value: 90, page: 2, confidence: "medium", quote: "unless earlier terminated by either Party",
  });
  Object.assign(inferred.termination.withoutCauseNoticeDays, {
    found: true, value: 90, page: 2, confidence: "high", quote: "90 days' written notice without cause",
  });
  const dropped = sanitizeExtraction(inferred);
  assert.equal(dropped.renewal.nonRenewalNoticeDays.found, false);
  assert.ok(dropped.attentionNotes.some((note) => /Non-renewal notice days cleared/i.test(note)));

  // Real option/non-renewal wording keeps the days even when equal to without-cause.
  const realNotice = ContractExtractionSchema.parse(example(CONTRACT_OUTPUT_FORMAT.schema));
  realNotice.document.pageCount = 2;
  Object.assign(realNotice.renewal.nonRenewalNoticeDays, {
    found: true, value: 90, page: 1, confidence: "high",
    quote: "either party may elect not to renew by giving 90 days' notice before the expiration date",
  });
  Object.assign(realNotice.termination.withoutCauseNoticeDays, {
    found: true, value: 90, page: 1, quote: "terminate without cause on 90 days' notice",
  });
  assert.equal(sanitizeExtraction(realNotice).renewal.nonRenewalNoticeDays.found, true);

  // LBCC-style option window (30) ≠ without-cause (90) → keep.
  const optionWindow = ContractExtractionSchema.parse(example(CONTRACT_OUTPUT_FORMAT.schema));
  optionWindow.document.pageCount = 2;
  Object.assign(optionWindow.renewal.nonRenewalNoticeDays, {
    found: true, value: 30, page: 1, quote: "written notice not more than 90 days and not less than 30 days before expiration to exercise the option",
  });
  Object.assign(optionWindow.termination.withoutCauseNoticeDays, {
    found: true, value: 90, page: 1, quote: "90 days without cause",
  });
  const windowed = sanitizeExtraction(optionWindow);
  assert.equal(windowed.renewal.nonRenewalNoticeDays.found, true);
  assert.equal(windowed.renewal.nonRenewalNoticeDays.value, 30);
  assert.equal(windowed.renewal.nonRenewalNoticeMaxDays.found, true);
  assert.equal(windowed.renewal.nonRenewalNoticeMaxDays.value, 90);
  const unsanitizedWindow = ContractExtractionSchema.parse(optionWindow);
  assert.equal(toTerms(unsanitizedWindow).nonRenewalNoticeMaxDays, 90);

  // Client-only signature → partly_signed.
  const partial = ContractExtractionSchema.parse(example(CONTRACT_OUTPUT_FORMAT.schema));
  partial.document.pageCount = 2;
  partial.document.executionStatus = "unsigned";
  Object.assign(partial.dates.signedDate, { found: true, value: "2024-05-09", page: 12, quote: "Client 5/9/24" });
  assert.equal(sanitizeExtraction(partial).document.executionStatus, "partly_signed");

  const wordWindow = ContractExtractionSchema.parse(example(CONTRACT_OUTPUT_FORMAT.schema));
  wordWindow.document.pageCount = 2;
  Object.assign(wordWindow.renewal.nonRenewalNoticeDays, {
    found: true, value: 30, page: 1,
    quote: "written notice not more than ninety days and not less than thirty days prior to expiration",
  });
  const words = sanitizeExtraction(wordWindow);
  assert.equal(words.renewal.nonRenewalNoticeDays.value, 30);
  assert.equal(words.renewal.nonRenewalNoticeMaxDays.value, 90);

  const lateStart = ContractExtractionSchema.parse(example(CONTRACT_OUTPUT_FORMAT.schema));
  lateStart.document.pageCount = 2;
  Object.assign(lateStart.dates.startDate, {
    found: true, value: "2024-06-01", page: 1, confidence: "high",
    quote: "The term shall commence on or before June 1, 2024",
  });
  lateStart.summary = "Services begin 2024-06-01 and end 2029-05-31.";
  const start = sanitizeExtraction(lateStart);
  assert.equal(start.dates.startDate.confidence, "medium");
  assert.match(start.summary, /on or before 2024-06-01/);
  assert.ok(start.attentionNotes.some((note) => /on or before/i.test(note)));

  const invented = ContractExtractionSchema.parse(example(CONTRACT_OUTPUT_FORMAT.schema));
  invented.document.pageCount = 2;
  invented.attentionNotes = ["Amendment raises the not-to-exceed amount from $600,000 to $1,600,000."];
  invented.revenue.summary = "Amendment increases the contract amount by $1,000,000 to a new total of $1,600,000.";
  const rewrittenNote = sanitizeExtraction(invented);
  assert.match(rewrittenNote.attentionNotes.join(" "), /prior contract amount is not stated/i);
  assert.doesNotMatch(rewrittenNote.attentionNotes.join(" "), /from \$600,000/);
});

test("confirmation distinguishes missing, zero and irrelevant fees", () => {
  assert.ok(confirmIssues(terms({ managementFeeFlatPeriod: "other" })).blocking.length);
  assert.ok(confirmIssues(terms({ revenueModel: "pct_gross_wages" })).blocking.length);
  const perVisit = confirmIssues(terms({
    revenueModel: "fixed_price", managementFeeFlat: null, managementFeeFlatPeriod: "other",
  }));
  assert.deepEqual(perVisit.blocking, []);
  assert.ok(perVisit.warnings.some((w) => /per visit|unit/i.test(w)));
  const unitRate = confirmIssues(terms({
    revenueModel: "fixed_price", managementFeeFlat: 85, managementFeeFlatPeriod: "other",
  }));
  assert.deepEqual(unitRate.blocking, []);
  assert.ok(unitRate.warnings.some((w) => /not monthly or annual/i.test(w)));
  const pass = terms({ revenueModel: "pass_through_with_fee", managementFeeFlat: null, fringePct: 20 });
  assert.deepEqual(confirmIssues(pass).blocking, []);
  assert.ok(confirmIssues(pass).warnings.length);
  assert.deepEqual(confirmIssues({ ...pass, managementFeePct: 0, fringePct: null }).blocking, []);
  const flat = revenueFromTerms(terms({ managementFeePct: 20, fringePct: 0 }));
  assert.ok(flat.applicable);
  assert.equal(flat.flatAnnual, 1000);
  assert.equal(flat.needsWages, false);
  const draft = confirmIssues(terms({ executionStatus: "draft" }));
  assert.ok(draft.warnings.some((w) => /draft/i.test(w)));
  const notice = confirmIssues(terms({
    renewalType: "automatic", renewalTermMonths: 12, nonRenewalNoticeDays: null,
  }));
  assert.ok(notice.warnings.some((w) => /Non-renewal notice/i.test(w)));
  assert.equal(relevantFields(terms({
    renewalType: "option_to_renew", nonRenewalNoticeDays: 30, nonRenewalNoticeMaxDays: 90,
  })).has("nonRenewalNoticeMaxDays"), true);
  assert.equal(relevantFields(terms({
    renewalType: "option_to_renew", nonRenewalNoticeDays: 30,
  })).has("nonRenewalNoticeMaxDays"), false);
});

test("itemized fringe-only pass-through confirms with a warning and exports billed fringe, not a fee", () => {
  const t = terms({ revenueModel: "pass_through_with_fee", managementFeeFlat: null, managementFeeFlatPeriod: null,
    fringeHealthcare: { basis: "flat_monthly", value: 150 },
    fringeWorkersComp: { basis: "flat_monthly", value: 200 },
    fringeWageTax: { basis: "flat_monthly", value: 100 } });
  assert.deepEqual(confirmIssues(t).blocking, []);
  assert.match(confirmIssues(t).warnings.join(" "), /fringe/i);
  const live = revenueFromTerms(t);
  assert.ok(live.applicable);
  assert.deepEqual(live.missing, []);
  assert.equal(live.flatAnnual, null);
  assert.equal(live.flatFringeAnnual, 5400);
  assert.equal(live.needsWages, false);
  const draft = { ...exampleDocument(), id: "fringe", terms: t, status: "needs_review" as const };
  const [confirmed] = planVersions([draft], draft, t, { relationship: "independent", targetId: null, effectiveDate: null }, today);
  const report = buildContractReport([contractView(confirmed, today)], "revenue", "xlsx", today);
  assert.ok(report.format === "xlsx");
  const sheet = report.sheets[0];
  const value = (name: string) => sheet.rows[0][sheet.columns.findIndex((c) => c.header.startsWith(name))];
  assert.equal(value("Fringe billed/year"), 5400);
  assert.equal(value("Flat fee per year"), null);
  assert.equal(value("Management fee per year"), null);
});

test("each supported fringe item can stand alone, but a label or unknown basis cannot replace a fee", () => {
  const pass = terms({ revenueModel: "pass_through_with_fee", managementFeeFlat: null, fringeIncludes: ["healthcare"] });
  assert.ok(confirmIssues(pass).blocking.length);
  assert.ok(confirmIssues({ ...pass, fringeHealthcare: { basis: "other", value: 10 } }).blocking.length);
  for (const key of ["fringeWageTax", "fringeWorkersComp", "fringeHealthcare"] as const) {
    for (const basis of ["flat_monthly", "flat_annual", "pct_of_wages", "per_employee_monthly"] as const) {
      const itemized = { ...pass, [key]: { basis, value: 10 } };
      assert.deepEqual(confirmIssues(itemized).blocking, []);
      const live = revenueFromTerms(itemized);
      assert.ok(live.applicable);
      assert.deepEqual(live.missing, []);
      assert.equal(live.needsWages, basis === "pct_of_wages" || basis === "per_employee_monthly");
      assert.ok(confirmIssues({ ...itemized, revenueModel: "flat_management_fee" }).blocking.length);
      assert.ok(confirmIssues({ ...itemized, revenueModel: "pct_gross_wages" }).blocking.length);
    }
  }
});

test("wage estimates exclude live flat amounts and never double count combined fringe", () => {
  const t = terms({
    facilityId: "a", revenueModel: "pass_through_with_fee", managementFeePct: 20,
    fringeWageTax: { basis: "pct_of_wages", value: 5 },
    fringeWorkersComp: { basis: "flat_monthly", value: 20 },
    fringeHealthcare: { basis: "per_employee_monthly", value: 300 },
  });
  const months = ["2026-09", "2026-10", "2026-11"].map((month) => ({ month, grossWages: 1000 }));
  const estimate = estimateRevenue(t, months, 2, new Date());
  assert.equal(estimate.managementFeeAnnual, 2400);
  assert.equal(estimate.fringeBilledAnnual, 7800);
  const live = revenueFromTerms({ ...t, managementFeeFlat: 1500 });
  assert.ok(live.applicable);
  assert.equal(live.inputsKey, estimate.inputsKey);
  assert.equal(live.flatFringeAnnual, 240);
  const combined = estimateRevenue({ ...t, fringePct: 32 }, months, 2, new Date());
  assert.equal(combined.fringeBilledAnnual, 3840);
  assert.notEqual(combined.inputsKey, estimate.inputsKey);
  assert.throws(() => estimateRevenue(t, months, 0, new Date()));
});

test("legacy threshold and recent healthcare increases", () => {
  const t = terms({ startDate: "2020-01-01", fringeHealthcare: { basis: "pct_of_wages", value: 4.5 } });
  const reasons = legacyReasons(t, "2026-12-15");
  const all = allLegacyInsights(t, "2026-12-15");
  assert.ok(reasons.some((s) => s.includes("6 years (current: 4.5% of wages)")));
  assert.ok(all.some((flag) => flag.kind === "data" && flag.reason.startsWith("Escalation not confirmed")));
  assert.ok(!legacyReasons({ ...t, lastHealthcareIncreaseDate: "2025-01-01" }, "2026-12-15")
    .some((s) => s.includes("years")));
  assert.ok(!legacyReasons(t, "2022-12-31").some((s) => s.includes("years")));
  assert.ok(legacyReasons(t, "2023-01-01").some((s) => /No documented benefits \/ healthcare increase since 2020-01-01/.test(s)));
  assert.ok(all.some((flag) => flag.kind === "data" && /coverage is not confirmed|not healthcare or fringe/.test(flag.reason)));
  assert.ok(allLegacyInsights({ ...t, startDate: null, signedDate: "2001-01-01" }, "2026-01-01")
    .some((flag) => flag.kind === "data" && flag.reason.includes("history incomplete")));
});

test("healthcare age enters the legacy report on the third anniversary, including leap-day increases", () => {
  const base = terms({ startDate: "2023-02-28", fringeHealthcare: { basis: "pct_of_wages", value: 4.5 },
    escalationPresent: true, escalationType: "annual_automatic", escalationAppliesTo: ["healthcare"] });
  for (const lastHealthcareIncreaseDate of [null, "2023-02-28", "2024-02-29"]) {
    const year = lastHealthcareIncreaseDate === "2024-02-29" ? "2027" : "2026";
    const confirmedTerms = { ...base, lastHealthcareIncreaseDate };
    const day = `${year}-02-28`;
    assert.deepEqual(legacyReasons(confirmedTerms, `${year}-02-27`), []);
    const view = contractView({ ...exampleDocument(), id: "age", status: "active", confirmedTerms }, day);
    assert.equal(view.legacyReasons.length, 1);
    assert.match(view.legacyReasons[0], lastHealthcareIncreaseDate ? /Last verified benefits \/ healthcare increase/ : /No documented/);
    assert.match(view.legacyReasons[0], /3 years/);
    const report = buildContractReport([view], "legacy", "xlsx", day);
    assert.ok(report.format === "xlsx");
    assert.equal(report.sheets[0].rows.length, 1);
  }
});

test("confirmed re-runs stay tracked; release requires a lease; storage paths are scoped", () => {
  assert.ok(isTracked({ status: "failed", confirmedTerms: terms() }));
  assert.ok(!isTracked({ status: "archived", confirmedTerms: terms() }));
  assert.ok(!isTracked({ status: "needs_review", confirmedTerms: terms(), supersededById: "later" }));
  assert.ok(!canTransition("processing", "queued"));
  assert.ok(canTransition("archived", "queued", { hasConfirmedTerms: true }));
  assert.ok(canTransition("processing", "queued", { holdsLease: true }));
  assert.ok(!canTransition("failed", "active"));
  assert.ok(canTransition("failed", "active", { hasConfirmedTerms: true }));
  for (const path of ["manuals/a.pdf", "contracts/../a", "contracts//a", "contracts/id/a/b"]) {
    assert.throws(() => assertContractStoragePath(path));
  }
  assertContractStoragePath("contracts/id/a.pdf");
  assertContractStoragePath("contractReports/id/a.xlsx");
});

test("upload checks use the extension, size and SHA-256, not MIME type or file name", async () => {
  const first = new File(["abc"], "example.PDF", { type: "application/octet-stream" });
  const second = new File(["abc"], "renamed.docx");
  assert.equal(validateContractFile(first), null);
  assert.equal(validateContractFile(second), null);
  assert.ok(validateContractFile({ name: "legacy.doc", size: 10 }));
  assert.ok(validateContractFile({ name: "large.docx", size: 20 * 1024 * 1024 + 1 }));
  assert.ok(validateContractFile({ name: "empty.pdf", size: 0 }));
  const sha256 = await contractHash(first);
  assert.equal(sha256, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  const archived = { sha256, status: "archived" };
  assert.deepEqual(findDuplicates(await contractHash(second), [archived]), [archived]);
});

function exampleDocument() {
  const timestamp = Timestamp.fromMillis(1);
  return contractDocument.parse({
    title: "Example", titleEdited: false, fileName: "original.pdf", kind: "pdf", contentType: "application/pdf",
    sizeBytes: 3, sha256: "0".repeat(64), storagePath: "contracts/id/original.pdf", viewerPath: "contracts/id/original.pdf",
    uploadMode: "single", uploadBatchId: null, pendingFacilityId: null, uploadedByUid: "u", uploadedByName: "Admin",
    uploadedAt: timestamp, status: "queued", attempts: 0, leaseId: null, processingStage: null, processingStartedAt: null,
    processingByUid: null, processingError: null, errorRetryable: true, extraction: null, extractedAt: null,
    extractionModel: null, extractionUsage: null, terms: null, confirmedTerms: null, confirmedByUid: null,
    confirmedByName: null, confirmedAt: null, archivedReason: null, revenueEstimate: null, updatedAt: timestamp,
  });
}

const today = "2026-12-16";
function hospital(id: string, date: string, value: number, confirmed = true): ContractRecord {
  const t = terms({ clientName: "ABC Hospital", startDate: date, endDate: "2030-01-01",
    facilityId: "main", fringeHealthcare: { basis: "pct_of_wages", value }, escalationPresent: false });
  return { ...exampleDocument(), id, terms: t, status: confirmed ? "active" : "needs_review", confirmedTerms: confirmed ? t : null };
}
const renewal = { relationship: "renewal" as const, targetId: "old", effectiveDate: "2026-07-01" };

function exportedRow(c: ContractRecord, kind: ContractReportDoc["kind"], sheetIndex = 0) {
  const report = buildContractReport([contractView(c, today)], kind, "xlsx", today);
  assert.ok(report.format === "xlsx");
  const sheet = report.sheets[sheetIndex];
  const row = sheet.name === "Summary" ? sheet.rows.find(([name]) => name === "Total") : sheet.rows[0];
  assert.ok(row);
  return Object.fromEntries(sheet.columns.map(({ header }, i) => [header, row[i]]));
}

test("setting renewal to none ignores retained notice days without losing the expiration or termination notice", () => {
  const t = terms({ endDate: "2026-12-31", renewalType: "automatic", nonRenewalNoticeDays: 90,
    withoutCauseAllowed: true, withoutCauseNoticeDays: 45 });
  const c = { ...exampleDocument(), id: "notice", status: "active" as const, terms: t, confirmedTerms: t };
  assert.equal(contractView(c, today).alertState, "overdue");
  const none = { ...t, renewalType: "none" as const };
  assert.equal(inRenewalWindow(computeKeyDates(none, "2026-05-01"), "2026-05-01", 6), false);
  const [edited] = planVersions([c], c, none, initialVersion(c, t), today);
  for (const record of [{ ...c, confirmedTerms: none }, edited]) {
    const view = contractView(record, today);
    assert.equal(view.alertState, "due");
    assert.equal(view.keyDates?.noticeDeadline, null);
    assert.doesNotMatch(view.alertInsight!.reason, /90-day|2026-10-02/);
    assert.equal(exportedRow(record, "renewals")["Notice deadline"], null);
    const pdf = buildContractReport([view], "renewals", "pdf", today);
    assert.ok(pdf.format === "pdf");
    assert.match(pdf.html, /2026-12-31.*Due/);
    assert.doesNotMatch(pdf.html, /2026-10-02/);
    assert.equal(exportedRow(record, "register")["Notice days"], null);
  assert.equal(exportedRow(record, "register")["Notice max days"], null);
    assert.equal(exportedRow(record, "register")["Termination notice days"], 45);
    assert.equal(contractView(record, "2027-01-01").alertState, "expired");
  }
  assert.equal(computeKeyDates({ ...edited.confirmedTerms!, renewalType: "automatic" }, today).noticeDeadline, "2026-10-02");
});

test("P&L and Other ignore stored healthcare, including manual dates, but keep independent escalation flags", () => {
  const t = terms({ startDate: "2020-01-01", revenueModel: "pct_gross_wages", managementFeePct: 20,
    fringeHealthcare: { basis: "pct_of_wages", value: 4.5 },
    fringeIncludes: ["healthcare"], lastHealthcareIncreaseDate: "2021-04-01",
    escalationPresent: true, escalationType: "annual_automatic", escalationAppliesTo: ["healthcare"] });
  const c: ContractRecord = { ...exampleDocument(), id: "model", status: "active", terms: t, confirmedTerms: t,
    manualDate: t.lastHealthcareIncreaseDate, manualReason: "Verified", manualRate: true,
    healthcareHistory: { baseline: t.startDate, lastIncrease: t.lastHealthcareIncreaseDate, source: "manual" } };
  assert.equal(contractView(c, today).legacyReasons.length, 1);
  for (const revenueModel of ["profit_and_loss", "other"] as const) {
    const hidden = { ...t, revenueModel };
    assert.equal(billsHealthcare(hidden), false);
    assert.equal(billsHealthcare({ ...hidden, fringeHealthcare: null }), false);
    assert.equal(relevantFields(hidden).has("lastHealthcareIncreaseDate"), false);
    assert.equal(healthcareLabel(hidden), "—");
    const [edited] = planVersions([c], c, hidden, initialVersion(c, t), today);
    assert.equal(edited.confirmedTerms?.lastHealthcareIncreaseDate, null);
    assert.equal(edited.manualDate, c.manualDate);
    const [restored] = planVersions([edited], edited, { ...edited.confirmedTerms!, revenueModel: t.revenueModel },
      initialVersion(edited, edited.terms!), today);
    assert.equal(restored.confirmedTerms?.lastHealthcareIncreaseDate, c.manualDate);
    assert.equal(restored.healthcareHistory?.source, "manual");
    for (const record of [{ ...c, confirmedTerms: hidden }, edited]) {
      const view = contractView(record, today);
      assert.deepEqual(view.legacyReasons, []);
      assert.equal(matches(view, { legacy: "yes" }), false);
      assert.equal(exportedRow(record, "revenue")["Healthcare rate"], "—");
      assert.equal(exportedRow(record, "segments", 1)["Healthcare rate"], "—");
      assert.equal(exportedRow(record, "register")["Last healthcare increase"], null);
      assert.equal(rateHistory(record, t, today, today).baseline, today);
      const flagged = { ...record, confirmedTerms: { ...hidden, escalationType: "renegotiation_required" as const } };
      const row = exportedRow(flagged, "legacy");
      assert.equal(row["Reasons"], "Increases need renegotiation");
      assert.equal(row["Last healthcare increase"], null);
      assert.equal(row["Healthcare rate"], "—");
      const pdf = buildContractReport([contractView(flagged, today)], "legacy", "pdf", today);
      assert.ok(pdf.format === "pdf");
      assert.doesNotMatch(pdf.html, /4\.5%|2021-04-01/);
    }
    const later = rateHistory(edited, { ...t, fringeHealthcare: { basis: "pct_of_wages", value: 7 } }, today, null);
    assert.equal(later.lastIncrease, null);
    assert.equal(later.baseline, today);
  }
});

test("Revenue Summary withholds stale UKG amounts until recalculated, keeping independent fixed charges", () => {
  const t = terms({ facilityId: "a", revenueModel: "pass_through_with_fee", managementFeePct: 20,
    fringeWageTax: { basis: "flat_monthly", value: 100 }, fringeHealthcare: { basis: "pct_of_wages", value: 4.5 } });
  const months = ["2026-09", "2026-10", "2026-11"].map((month) => ({ month, grossWages: 10000 }));
  const c: ContractRecord = { ...exampleDocument(), id: "ukg", status: "active", terms: t, confirmedTerms: t,
    revenueEstimate: estimateRevenue(t, months, 2, new Date()) };
  const fee = "Management fee per year from wages";
  const fringe = "Fringe billed/year";
  assert.equal(exportedRow(c, "revenue")[fee], 24000);
  assert.equal(exportedRow(c, "segments")["Annual fees from wages (current estimates)"], 24000);
  const revised = { ...t, managementFeePct: 25 };
  const [edited] = planVersions([c], c, revised, initialVersion(c, t), today);
  for (const record of [edited, { ...c, confirmedTerms: { ...t, facilityId: "b" } }]) {
    const row = exportedRow(record, "revenue");
    assert.equal(row["Estimate status"], "out of date");
    assert.equal(row["Flat fee per year"], 1000);
    assert.equal(row[fee], null);
    assert.equal(row[fringe], null);
    const summary = exportedRow(record, "segments");
    assert.equal(summary["Annual fees from wages (current estimates)"], null);
  }
  assert.equal(exportedRow(edited, "revenue")["Fee %"], 0.25);
  const fixedOnly = { ...edited, confirmedTerms: { ...revised, fringeHealthcare: null } };
  assert.equal(exportedRow(fixedOnly, "revenue")[fringe], 1200);
  const missing = exportedRow({ ...edited, revenueEstimate: null }, "revenue");
  assert.equal(missing["Estimate status"], "not calculated");
  assert.equal(missing[fringe], null);
  const fresh = exportedRow({ ...edited, revenueEstimate: estimateRevenue(revised, months, 2, new Date()) }, "revenue");
  assert.equal(fresh["Estimate status"], "current");
  assert.equal(fresh[fee], 30000);
  assert.equal(fresh[fringe], 6600);
});

test("alert explanations follow the same calendar, deadline precedence and confirmed terms as the list", () => {
  const row = hospital("test", "2020-01-01", 4.5);
  const explain = (on: string, changes: Partial<ContractTerms> = {}) => contractView({
    ...row, confirmedTerms: terms({ nonRenewalNoticeDays: 90, ...changes }),
  }, on);
  const upcoming = explain("2026-12-29");
  assert.equal(upcoming.alertState, "upcoming");
  assert.match(upcoming.alertInsight!.reason, /expiration.*2027-06-30.*2026-12-30/);
  const due = explain("2026-12-30");
  assert.equal(due.alertState, "due");
  assert.match(due.alertInsight!.reason, /6-month.*2027-06-30.*2026-12-30.*90-day.*2027-04-01/);
  assert.equal(explain("2027-04-01").alertState, "due");
  const late = explain("2027-04-02", { renewalType: "automatic" });
  assert.equal(late.alertState, "overdue");
  assert.match(late.alertInsight!.reason, /90-day.*2027-04-01.*2027-06-30 renewal/);
  const expired = explain("2027-07-01");
  assert.equal(expired.alertState, "expired");
  assert.match(expired.alertInsight!.reason, /2027-06-30.*No automatic renewal/);
  const rolling = explain("2027-07-01", { renewalType: "automatic", renewalTermMonths: 3, nonRenewalNoticeDays: null });
  assert.equal(rolling.alertState, "rolling");
  assert.match(rolling.alertInsight!.reason, /every 3 months.*2027-09-30/);
  const unknown = explain(today, { endDate: null });
  assert.equal(unknown.alertState, "unknown");
  assert.match(unknown.alertInsight!.reason, /confirmed terms/);
  assert.deepEqual(unknown.alertInsight!.fields, []);
  const anniversary = explain(today, { renewalType: "evergreen", startDate: "2020-02-01", endDate: null, nonRenewalNoticeDays: null });
  assert.match(anniversary.alertInsight!.reason, /2027-02-01 anniversary/);
  assert.ok(anniversary.alertInsight!.fields.includes("startDate"));
  const option = explain("2026-12-29", { renewalType: "option_to_renew", nonRenewalNoticeDays: 30, nonRenewalNoticeMaxDays: 90 });
  assert.match(option.alertInsight!.reason, /renewal option may be exercised with 30–90 days' notice/);
  assert.match(option.alertInsight!.reason, /latest exercise date is 2027-05-31/);
  assert.doesNotMatch(option.alertInsight!.reason, /Notice must be given/);
});

test("multiple independent legacy reasons use confirmed evidence, not draft values or scheduled versions", () => {
  const c = hospital("test", "2020-01-01", 4.5);
  const view = contractView({ ...c, status: "needs_review", terms: terms({ endDate: null, escalationPresent: true }) }, today);
  assert.equal(view.alertState, "upcoming");
  assert.equal(view.legacyInsights.length, 3);
  assert.equal(view.legacyReasons.length, 2);
  assert.equal(view.dataReasons.length, 1);
  assert.deepEqual(view.legacyReasons, legacyReasons(c.confirmedTerms!, today));
  assert.match(view.legacyInsights[1].reason, /2020-01-01.*4.5%/);
  assert.match(view.legacyInsights[1].action, /at least 3 years/);
  assert.match(view.dataReasons[0], /not confirmed|not healthcare or fringe/);
  assert.equal([view].filter((v) => matches(v, { legacy: "yes" })).length, 1);
  for (const status of ["archived", "scheduled"] as const) {
    const inactive = contractView({ ...c, status }, today);
    assert.equal(inactive.alertInsight, null);
    assert.deepEqual(inactive.legacyInsights, []);
  }
  const unconfirmed = contractView({ ...c, status: "needs_review", confirmedTerms: null }, today);
  assert.equal(unconfirmed.alertInsight, null);
  assert.deepEqual(unconfirmed.legacyInsights, []);
});

test("client suggestions never combine independent agreements or match the ISSI party", () => {
  const old = hospital("old", "2020-01-01", 4.5);
  const incoming = hospital("new", "2026-07-01", 6.5, false);
  assert.deepEqual(matchClients([old], " A.B.C.  hospital ", null), [old]);
  assert.deepEqual(matchClients([old], "ISSI", null), []);
  assert.deepEqual(matchClients([old], null, "main"), [old]);
  assert.equal(runnable({ ...exampleDocument(), uploadPending: true }, Date.now()), false);
  const draft = versionDraftSchema.parse({ ...renewal, relationship: "independent" });
  const result = planVersions([old], incoming, incoming.terms!, draft, today);
  assert.equal(result.length, 1);
  assert.equal(result[0].clientId, "old");
  assert.equal(result[0].agreementId, "new");
  assert.equal(result[0].confirmedTerms?.lastHealthcareIncreaseDate, null);
  assert.equal(old.status, "active");
  for (const relationship of [null, "duplicate"] as const) {
    assert.throws(() => planVersions([old], incoming, incoming.terms!, { ...draft, relationship }, today), VersionError);
  }
});

test("ABC Hospital: renewal, replacement and reconciliation count once and retain original evidence", () => {
  for (const relationship of ["renewal", "replacement"] as const) {
    const old = hospital("old", "2020-01-01", 4.5);
    const incoming = hospital("new", renewal.effectiveDate, 6.5, relationship === "replacement");
    const rows = planVersions([old, incoming], incoming, incoming.terms!, { ...renewal, relationship }, today);
    const [prior, active] = rows;
    assert.equal(prior.archivedReason, "superseded");
    assert.equal(prior.supersededById, active.id);
    assert.equal(active.previousVersionId, prior.id);
    assert.equal(prior.confirmedTerms?.fringeHealthcare?.value, 4.5);
    assert.equal(active.confirmedTerms?.lastHealthcareIncreaseDate, "2026-07-01");
    assert.equal(active.healthcareHistory?.source, "comparison");
    assert.equal(contractView(active, today).legacyReasons.some((s) => s.includes("years")), false);
    assert.equal(rows.filter(isTracked).length, 1);
    const report = buildContractReport(rows.map((d) => contractView(d, today)), "legacy", "xlsx", today);
    assert.ok(report.format === "xlsx");
    assert.equal(report.sheets[0].rows.length, 1);
    assert.ok(JSON.stringify(report).includes("Confirmed rate comparison"));
    assert.equal(old.status, "active");
  }
});

test("unchanged and decreased rates keep six years; a gap or incompatible units require review", () => {
  const old = hospital("old", "2020-01-01", 4.5);
  for (const value of [4.5, 3]) {
    const incoming = hospital("new", renewal.effectiveDate, value, false);
    const [, active] = planVersions([old], incoming, { ...incoming.terms!, fringePct: 40, escalationPresent: true }, renewal, today);
    assert.equal(active.confirmedTerms?.lastHealthcareIncreaseDate, null);
    assert.ok(contractView(active, today).legacyReasons.some((s) => s.includes("6 years")));
  }
  const t = old.confirmedTerms!;
  const gap = { ...old, confirmedTerms: { ...t, endDate: "2021-01-01" } };
  assert.equal(rateHistory(gap, t, renewal.effectiveDate, null).source, "incomplete");
  assert.equal(rateHistory(old, { ...t, fringeHealthcare: null, fringeIncludes: ["healthcare"] }, renewal.effectiveDate, null).source, "incomplete");
  assert.equal(rateHistory(old, { ...t, fringeHealthcare: { value: 100, basis: "flat_monthly" } }, renewal.effectiveDate, null).source, "incomplete");
});

test("amendment inherits all unselected clauses, including rates and coverage dates", () => {
  const old = hospital("old", "2020-01-01", 4.5);
  const incoming = hospital("new", renewal.effectiveDate, 6.5, false);
  const draft = terms({ startDate: null, endDate: null, clientName: null, managementFeeFlat: 2000 });
  assert.throws(() => planVersions([old], incoming, draft, {
    ...renewal, relationship: "amendment", amendmentFields: ["managementFeeFlat"],
  }, today), /change list/);
  const [, active] = planVersions([old], incoming, draft, {
    ...renewal, relationship: "amendment", amendmentFields: ["managementFeeFlat"], changesApproved: true,
  }, today);
  assert.equal(active.confirmedTerms?.managementFeeFlat, 2000);
  assert.equal(active.confirmedTerms?.fringeHealthcare?.value, 4.5);
  assert.equal(active.confirmedTerms?.startDate, "2020-01-01");
  assert.equal(active.confirmedTerms?.clientName, "ABC Hospital");
  assert.match(active.confirmedTerms?.revenueSummary ?? "", /Flat management fee changed from/);
  assert.equal(active.healthcareHistory?.baseline, "2020-01-01");
});

test("amendment review prefers the extracted effective date and rewritten current summaries", () => {
  const compact = example(COMPACT_OUTPUT_FORMAT.schema) as Record<string, unknown>;
  const expanded = parseCompactExtraction(structuredClone(compact));
  assert.equal(expanded.dates.effectiveDate.found, false);
  const stored = ContractExtractionSchema.parse({
    ...expanded,
    dates: { signedDate: expanded.dates.signedDate, startDate: expanded.dates.startDate,
      endDate: expanded.dates.endDate, initialTermMonths: expanded.dates.initialTermMonths },
    renewal: { type: expanded.renewal.type, renewalTermMonths: expanded.renewal.renewalTermMonths,
      nonRenewalNoticeDays: expanded.renewal.nonRenewalNoticeDays },
  });
  assert.equal(stored.dates.effectiveDate.found, false);
  assert.equal(stored.renewal.nonRenewalNoticeMaxDays.found, false);
  assert.equal(termsDraftZod.parse({ ...terms(), nonRenewalNoticeMaxDays: undefined }).nonRenewalNoticeMaxDays, null);
  Object.assign(expanded.document, { documentType: "amendment" });
  Object.assign(expanded.dates.signedDate, { found: true, value: "2025-01-23" });
  Object.assign(expanded.dates.effectiveDate, { found: true, value: "2025-01-10", page: 1, quote: "made and entered into this 10th day of January, 2025" });
  const amendmentTerms = toTerms(expanded);
  assert.equal(suggestedEffectiveDate(expanded, amendmentTerms, "amendment"), "2025-01-10");
  assert.equal(suggestedEffectiveDate({ ...expanded, dates: { ...expanded.dates, effectiveDate: stored.dates.effectiveDate } },
    { ...amendmentTerms, signedDate: "2025-01-23", startDate: "2024-06-01" }, "amendment"), "2025-01-23");
  const noted = {
    ...expanded,
    dates: { ...expanded.dates, effectiveDate: stored.dates.effectiveDate },
    attentionNotes: ["Effective date taken from 'made and entered into this 10th day of January, 2025'; signatures are dated Jan 13, 2025 (ISSI) and Jan 23, 2025 (LBCC)."],
  };
  assert.equal(suggestedEffectiveDate(noted, { ...amendmentTerms, signedDate: "2025-01-23", startDate: "2024-06-01" }, "amendment"), "2025-01-10");
  assert.equal(sanitizeExtraction(noted).dates.effectiveDate.value, "2025-01-10");
  assert.equal(suggestedEffectiveDate(null, { documentType: "master_agreement", startDate: "2024-06-01", signedDate: "2024-05-28" }, "independent"), "2024-06-01");
  const prior = hospital("old", "2020-01-01", 4.5);
  const rewritten = reviewedTerms(prior, {
    ...amendmentTerms, summary: "Current agreement as amended.", revenueSummary: "Fee unchanged. Cap is $1,600,000.",
    escalationSummary: prior.confirmedTerms!.escalationSummary, terminationSummary: prior.confirmedTerms!.terminationSummary,
  }, { relationship: "amendment", targetId: "old", effectiveDate: "2025-01-10", amendmentFields: ["revenueSummary"], changesApproved: true, summariesRewritten: true });
  assert.equal(rewritten.terms.summary, "Current agreement as amended.");
  assert.equal(rewritten.terms.revenueSummary, "Fee unchanged. Cap is $1,600,000.");
  assert.equal(rewritten.terms.managementFeeFlat, prior.confirmedTerms?.managementFeeFlat);
});

test("confirming, editing and later recalculating keep rewritten current-state summaries", () => {
  const originalTerms = terms({
    clientName: "ABC Hospital", startDate: "2020-01-01", endDate: "2030-01-01", facilityId: "main",
    fringeHealthcare: { basis: "pct_of_wages", value: 4.5 }, escalationPresent: false,
    summary: "Original food service agreement through 2030.",
    revenueSummary: "Management fee $1,000.00 per year.",
    escalationSummary: "No escalation.",
    terminationSummary: "90 days without cause.",
  });
  const old = { ...hospital("old", "2020-01-01", 4.5), terms: originalTerms, confirmedTerms: originalTerms };
  const incoming = hospital("new", "2025-01-10", 4.5, false);
  const rewritten = {
    ...originalTerms, documentType: "amendment" as const, signedDate: "2025-01-23",
    summary: "Current agreement as amended. Cap is $1,600,000.",
    revenueSummary: "Management fee $1,000.00 per year. Cap is $1,600,000.",
    escalationSummary: "No escalation.",
    terminationSummary: "90 days without cause.",
  };
  const review = {
    relationship: "amendment" as const, targetId: "old", effectiveDate: "2027-01-10",
    amendmentFields: ["revenueSummary" as const], changesApproved: true, summariesRewritten: true,
  };
  const chain = planVersions([old], incoming, rewritten, review, today);
  const amendment = chain[1];
  assert.equal(amendment.status, "scheduled");
  assert.equal(amendment.confirmedTerms?.summary, rewritten.summary);
  assert.equal(amendment.confirmedTerms?.revenueSummary, rewritten.revenueSummary);
  assert.equal(amendment.confirmedTerms?.signedDate, "2025-01-23");
  assert.doesNotMatch(amendment.confirmedTerms?.summary ?? "", /Original food service agreement/);
  assert.equal(initialVersion(amendment, amendment.confirmedTerms!).summariesRewritten, true);
  assert.equal(initialVersion({ ...amendment, status: "needs_review" }, rewritten).summariesRewritten, false);
  const edited = planVersions(chain, amendment, { ...amendment.confirmedTerms!, paymentTermsDays: 30 },
    initialVersion(amendment, amendment.confirmedTerms!), today);
  assert.equal(edited[1].confirmedTerms?.summary, rewritten.summary);
  assert.equal(edited[1].confirmedTerms?.revenueSummary, rewritten.revenueSummary);
  assert.doesNotMatch(edited[1].confirmedTerms?.revenueSummary ?? "", /Management fee \$1,000\.00 per year\.\n\n/);
  const recalculated = planVersions(chain, chain[0], { ...originalTerms, paymentTermsDays: 30 },
    initialVersion(chain[0], originalTerms), today);
  assert.equal(recalculated[1].confirmedTerms?.summary, rewritten.summary);
  assert.equal(recalculated[1].confirmedTerms?.revenueSummary, rewritten.revenueSummary);
  const supersededReview = resolveVersions([
    { ...chain[0], status: "needs_review" }, chain[1],
  ], today);
  assert.equal(supersededReview.find((c) => c.id === "old")?.status, "needs_review");
  assert.ok(!isTracked(supersededReview.find((c) => c.id === "old")!));
});

test("scheduled changes activate on the effective day; stale or incomplete links cannot fork", () => {
  const old = hospital("old", "2020-01-01", 4.5);
  const incoming = hospital("new", "2027-01-01", 6.5, false);
  const planned = planVersions([old], incoming, incoming.terms!, { ...renewal, effectiveDate: "2027-01-01" }, today);
  assert.deepEqual(planned.map((c) => c.status), ["active", "scheduled"]);
  assert.deepEqual(resolveVersions(planned, today).filter(isTracked).map((c) => c.id), ["old"]);
  const due = resolveVersions(planned, "2027-01-01");
  assert.deepEqual(due.filter(isTracked).map((c) => c.id), ["new"]);
  assert.deepEqual(resolveVersions(due, "2027-01-01"), due);
  const competitor = hospital("other", "2028-01-01", 7, false);
  for (const records of [planned, [planned[0]]]) {
    assert.throws(() => planVersions(records, competitor, competitor.terms!, { ...renewal, effectiveDate: "2028-01-01" }, today), VersionError);
  }
});

test("backfilled versions reorder the history without reviving old revenue", () => {
  const old = hospital("old", "2020-01-01", 4.5, false);
  const recent = hospital("new", renewal.effectiveDate, 6.5);
  const chain = planVersions([recent], old, old.terms!, { ...renewal, targetId: "new", effectiveDate: "2020-01-01" }, today);
  assert.equal(chain[1].healthcareHistory?.lastIncrease, renewal.effectiveDate);
  const middle = hospital("middle", "2023-01-01", 6.5, false);
  const inserted = planVersions(chain, middle, middle.terms!, { ...renewal, effectiveDate: "2023-01-01" }, today);
  assert.deepEqual(inserted.map((c) => c.previousVersionId), [null, "old", "middle"]);
  assert.deepEqual(inserted.filter(isTracked).map((c) => c.id), ["new"]);
  assert.equal(inserted[2].healthcareHistory?.lastIncrease, "2023-01-01");
});

test("manual corrections survive edits, can be cleared and do not mask a later verified increase", () => {
  const old = hospital("old", "2020-01-01", 4.5);
  const manual = { ...initialVersion(old, old.terms!), manualDate: "2024-02-01", manualRate: true, manualReason: "Verified" };
  assert.throws(() => planVersions([old], old, old.terms!, { ...manual, manualReason: "" }, today), VersionError);
  assert.throws(() => planVersions([old], old, old.terms!, { ...manual, manualDate: "2029-01-01" }, today), VersionError);
  const [edited] = planVersions([old], old, old.terms!, manual, today);
  assert.equal(edited.healthcareHistory?.source, "manual");
  assert.equal(initialVersion(edited, edited.terms!).manualDate, manual.manualDate);
  const [cleared] = planVersions([edited], edited, edited.terms!, { ...manual, manualDate: null, manualRate: false }, today);
  assert.equal(cleared.healthcareHistory?.source, "baseline");
  const incoming = hospital("new", renewal.effectiveDate, 6.5, false);
  const [, current] = planVersions([edited], incoming, incoming.terms!, renewal, today);
  assert.equal(current.healthcareHistory?.lastIncrease, renewal.effectiveDate);
  assert.equal(rateHistory(edited, incoming.terms!, renewal.effectiveDate, "2024-02-01").lastIncrease, renewal.effectiveDate);
});

test("linked documents include every review relationship for the PDF switcher", () => {
  const original = hospital("original", "2024-06-01", 4.5);
  original.agreementId = "lbcc";
  original.relationship = "independent";
  original.fileName = "original.pdf";
  const renewal = hospital("renewal", "2029-06-01", 4.5);
  renewal.agreementId = "lbcc";
  renewal.relationship = "renewal";
  renewal.previousVersionId = original.id;
  const amendment = hospital("amendment", "2025-01-10", 4.5);
  amendment.agreementId = "lbcc";
  amendment.relationship = "amendment";
  amendment.previousVersionId = original.id;
  const replacement = hospital("replacement", "2026-01-01", 4.5);
  replacement.agreementId = "lbcc";
  replacement.relationship = "replacement";
  replacement.previousVersionId = amendment.id;
  const draft = { ...exampleDocument(), id: "draft", fileName: "draft.pdf", terms: terms(), confirmedTerms: null };
  assert.deepEqual(
    linkedDocuments([original, renewal, amendment, replacement], replacement).map((item) => item.id),
    ["original", "amendment", "replacement", "renewal"],
  );
  for (const relationship of ["renewal", "amendment", "replacement", "duplicate", "independent"] as const) {
    assert.deepEqual(
      linkedDocuments([original, draft], draft, original.id, relationship).map((item) => item.id),
      ["original", "draft"],
    );
  }
  assert.equal(documentKind(original), "Original agreement");
  assert.equal(documentKind(renewal), "Renewal");
  assert.equal(documentKind(amendment), "Amendment");
  assert.equal(documentKind(replacement), "Replacement agreement");
  assert.deepEqual(agreementChain([original, renewal, amendment, replacement, draft], amendment).map((item) => item.id).sort(),
    ["amendment", "original", "renewal", "replacement"]);
  assert.deepEqual(agreementChain([original, draft], draft).map((item) => item.id), ["draft"]);
});

test("version metadata round-trips through the Firestore parser and links are immutable during editing", () => {
  const old = hospital("old", "2020-01-01", 4.5);
  const incoming = hospital("new", renewal.effectiveDate, 6.5, false);
  const chain = planVersions([old], incoming, incoming.terms!, renewal, today);
  const current = chain[1];
  const restored = contractDocument.parse({ ...current, uploadedAt: Timestamp.fromDate(current.uploadedAt),
    updatedAt: Timestamp.fromDate(current.updatedAt), confirmedAt: Timestamp.now() });
  assert.deepEqual(restored.healthcareHistory, current.healthcareHistory);
  assert.equal(restored.previousVersionId, old.id);
  const choice = initialVersion(current, current.terms!);
  assert.equal(choice.manualDate, null);
  assert.throws(() => planVersions(chain, current, current.terms!, { ...choice, targetId: null }, today), VersionError);
  assert.throws(() => planVersions(chain, current, current.terms!, { ...choice, effectiveDate: "2020-02-02" }, today), VersionError);
  const edited = planVersions(chain, current, { ...current.terms!, managementFeeFlat: 999 }, choice, today);
  assert.equal(edited[1].healthcareHistory?.source, "comparison");
  assert.equal(edited[0].confirmedTerms?.managementFeeFlat, 1000);
});

test("list filtering and badges use confirmed terms during a re-run and count each row once", () => {
  const base = exampleDocument();
  const today = "2027-01-01";
  const queued = contractView({ ...base, id: "1" }, today);
  const failed = contractView({
    ...base, id: "2", status: "failed", terms: terms({ endDate: "2030-01-01" }), confirmedTerms: terms(),
  }, today);
  const review = contractView({ ...base, id: "3", status: "needs_review", terms: terms() }, today);
  const archived = contractView({ ...base, id: "4", status: "archived", confirmedTerms: terms() }, today);
  const rows = [queued, review, archived, failed];
  assert.equal(failed.alertState, "due");
  assert.equal(rows.filter(needsAttention).length, 2);
  assert.equal(matches(archived, {}), false);
  assert.equal(matches(archived, { status: "all" }), true);
  assert.equal(matches(review, { search: "ORIGINAL" }), true);
  assert.equal(matches(failed, { segment: "education", model: "flat_management_fee" }), true);
  // Tracked / Needs action / Needs review / Legacy / In queue / Failed
  // failed row uses default terms (escalation null → Check data only, not Legacy)
  assert.deepEqual(summaryCards.map(({ filter }) => rows.filter((row) => matches(row, filter)).length), [1, 1, 1, 0, 1, 1]);
  assert.deepEqual(rows.sort(compareContracts).map((row) => row.id), ["2", "3", "1", "4"]);
});

test("a lease is exclusive until expiration, late completions are ignored and failures do not retry", () => {
  const queued = exampleDocument();
  const now = 1_000_000;
  assert.ok(runnable(queued, now));
  const running = { ...queued, status: "processing" as const, leaseId: "first", processingStartedAt: new Date(now) };
  assert.equal(runnable(running, now + 600_000), false);
  assert.equal(runnable(running, now + 600_001), true);
  assert.ok(ownsLease(running, "first"));
  assert.ok(!ownsLease({ ...running, leaseId: "second" }, "first"));
  assert.ok(!ownsLease({ ...running, status: "needs_review" }, "first"));
  assert.ok(!runnable({ ...running, status: "failed" }, now + 1_000_000));
  assert.ok(!canTransition("processing", "needs_review"));
  assert.ok(canTransition("processing", "needs_review", { holdsLease: true }));
  assert.ok(canTransition("processing", "processing", { leaseExpired: true }));
});

test("automatic titles follow corrections and discarded reruns; only explicit custom titles stick", () => {
  const base = exampleDocument();
  const corrected = terms({ clientName: "Corrected" });
  assert.deepEqual(syncTitle(base, corrected, base.title), { title: "Corrected", titleEdited: false });
  const custom = { ...base, ...syncTitle(base, corrected, "  My title  ") };
  assert.equal(syncTitle(custom, corrected, "My title").title, "My title");
  assert.deepEqual(syncTitle(custom, corrected, "  "), { title: "Corrected", titleEdited: false });
  assert.equal(syncTitle(custom, terms({ clientName: null }), "").title, base.fileName);
});

test("all exports use only tracked confirmed data, with fractional percentages and missing estimates", () => {
  const today = "2027-01-01";
  const base = exampleDocument();
  const confirmedTerms = terms({
    clientName: "A <B> & Co", revenueModel: "pct_gross_wages", managementFeePct: 20,
    fringePct: 32, fringeHealthcare: { basis: "pct_of_wages", value: 4.5 },
    renewalType: "automatic", escalationPresent: false,
  });
  const contracts = [
    contractView({ ...base, title: "Unconfirmed", id: "a", status: "needs_review", terms: terms({ clientName: "Unconfirmed" }), confirmedTerms }, today),
    contractView({ ...base, id: "b", status: "archived", confirmedTerms }, today),
    contractView({ ...base, id: "c", status: "needs_review", terms: confirmedTerms }, today),
  ];
  for (const kind of Object.keys(reportNames) as ContractReportDoc["kind"][]) {
    const workbook = buildContractReport(contracts, kind, "xlsx", today);
    assert.ok(workbook.format === "xlsx");
    const first = workbook.sheets[0];
    assert.equal(first.rows.length, kind === "segments" ? 5 : 1);
    assert.ok(!JSON.stringify(workbook).includes("Unconfirmed"));
    if (kind === "segments") {
      assert.equal(workbook.sheets[1].rows.length, 1);
      assert.deepEqual(first.rows.at(-1), ["Total", 1, 1, 1, 1, "% of wages", null, null, 1]);
    }
    if (kind === "revenue" || kind === "register") {
      const value = (header: string) => first.rows[0][first.columns.findIndex((column) => column.header === header)];
      assert.equal(value("Fee %"), 0.2);
      assert.equal(value("Flat fee"), null);
      if (kind === "register") assert.equal(value("Healthcare %"), 0.045);
    } else {
      const pdf = buildContractReport(contracts, kind, "pdf", today);
      assert.ok(pdf.format === "pdf");
      assert.ok(!pdf.html.includes("<B>"));
      if (kind !== "segments") {
        assert.match(pdf.html, /<h2>Education<\/h2>/);
        assert.match(pdf.html, /A &lt;B&gt; &amp; Co/);
      }
    }
  }
});

test("extraction and amendment prompts keep for-cause notice periods and approved spending caps", () => {
  assert.match(EXTRACTION_SYSTEM_PROMPT, /for-cause notice period and\s+cure period/);
  assert.match(EXTRACTION_SYSTEM_PROMPT, /monthly\s+training-cost cap/);
  assert.match(AMENDED_SUMMARY_PROMPT, /inherited for-cause notice periods and cure periods/);
  assert.match(AMENDED_SUMMARY_PROMPT, /monthly training-cost cap/);
});
