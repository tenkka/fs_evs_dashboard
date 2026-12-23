import assert from "node:assert/strict";
import test from "node:test";
import { amendmentAmountChange, amendmentFieldsAfterEdit, applyAmendment, compareTerms, consolidateTerms, detectAmendmentChanges, fallbackCurrentSummaries, versionChangeCount } from "./comparison";
import { termsDraftZod, type ContractTerms } from "./terms";

function terms(overrides: Partial<ContractTerms> = {}): ContractTerms {
  const empty = Object.fromEntries(termsDraftZod.keyof().options.map((key) => [key, null]));
  return termsDraftZod.parse({
    ...empty, clientName: "Example", documentType: "master_agreement", executionStatus: "signed",
    startDate: "2020-01-01", endDate: "2027-12-31", revenueModel: "pass_through_with_fee",
    managementFeeFlat: 1000, managementFeeFlatPeriod: "monthly", managementFeePct: 5,
    fringePct: 30, fringeIncludes: ["healthcare", "wage_tax"],
    fringeHealthcare: { basis: "pct_of_wages", value: 4.5 },
    escalationPresent: true, escalationType: "annual_capped", escalationCapPct: 2,
    escalationAppliesTo: ["wages"], ...overrides,
  });
}

function compare(changes: Partial<ContractTerms>, previous = terms()) {
  const rows = compareTerms(previous, { ...previous, ...changes });
  return (field: keyof ContractTerms) => {
    const row = rows.find((r) => r.field === field);
    assert.ok(row);
    return row;
  };
}

test("annual fee comparison preserves both billing periods and treats zero as a value", () => {
  const same = compare({ managementFeeFlat: 12000, managementFeeFlatPeriod: "annual" });
  assert.match(same("managementFeeFlat").before, /\$1,000\.00\/month.*\$12,000\.00\/year/);
  assert.match(same("managementFeeFlat").after, /\$12,000\.00\/year/);
  assert.equal(same("managementFeeFlat").change, "Unchanged");
  assert.equal(same("managementFeeFlatPeriod").change, "Changed");
  assert.match(compare({ managementFeeFlat: 1100 })("managementFeeFlat").change, /Increased.*\+\$1,200\.00 \/ year/);
  assert.match(compare({ managementFeeFlat: 0 })("managementFeeFlat").change, /Decreased.*-\$12,000/);
  for (const managementFeeFlatPeriod of [null, "other"] as const) {
    assert.match(compare({ managementFeeFlatPeriod })("managementFeeFlat").change, /Needs review/);
  }
});

test("only like rates compare, independently of combined fringe or permitted escalation", () => {
  const changes = compare({
    fringeHealthcare: { basis: "pct_of_wages", value: 6.5 },
    managementFeePct: 4, fringePct: 30.1, escalationCapPct: 4,
  });
  assert.equal(changes("fringeHealthcare").change, "Increased · +2 percentage points");
  assert.equal(changes("managementFeePct").change, "Decreased · -1 percentage point");
  assert.equal(changes("fringePct").change, "Increased · +0.1 percentage points");
  assert.equal(changes("escalationCapPct").change, "Increased · +2 percentage points");
  assert.equal(compare({ fringePct: 40, escalationAppliesTo: ["healthcare"] })("fringeHealthcare").change, "Unchanged");
  const basis = "per_employee_monthly";
  const flat = terms({ fringeHealthcare: { basis, value: 40 } });
  assert.match(compare({ fringeHealthcare: { basis, value: 45 } }, flat)("fringeHealthcare").change, /\+\$5.00 per employee \/ month/);
  assert.match(compare({ fringeHealthcare: flat.fringeHealthcare })("fringeHealthcare").change, /Needs review/);
});

test("missing fields, incompatible bases, invalid drafts and contradictory escalation need review", () => {
  for (const fringeHealthcare of [null, { basis: "other", value: 10 }, { basis: "pct_of_wages", value: NaN }] as const) {
    assert.match(compare({ fringeHealthcare })("fringeHealthcare").change, /Needs review/);
  }
  assert.match(compare({})("fringeWageTax").change, /Needs review/);
  assert.match(compare({ escalationPresent: false })("escalationType").change, /Needs review/);
  assert.match(compare({ escalationType: "renegotiation_required", escalationCapPct: null })("escalationType").after, /Renegotiation required/);
  assert.equal(compare({ fringeIncludes: ["wage_tax", "healthcare"] })("fringeIncludes").change, "Unchanged");
  assert.equal(compare({ fringeIncludes: ["workers_comp", "wage_tax"] })("fringeIncludes").change, "Added: Workers’ compensation · Removed: Healthcare");
});

test("a fee amendment inherits every unselected clause, never document metadata or healthcare history", () => {
  const prior = terms({ facilityId: "facility", lastHealthcareIncreaseDate: "2020-04-01", summary: "Original" });
  const draft = termsDraftZod.parse({
    ...Object.fromEntries(termsDraftZod.keyof().options.map((key) => [key, null])),
    documentType: "amendment", executionStatus: "draft", summary: "New fee", managementFeeFlat: 1200,
  });
  const result = consolidateTerms(prior, draft, ["managementFeeFlat"]);
  assert.deepEqual(result, {
    ...prior, managementFeeFlat: 1200, documentType: "amendment", executionStatus: "draft",
    summary: "New fee", lastHealthcareIncreaseDate: null, signedDate: draft.signedDate,
  });
  assert.equal(prior.managementFeeFlat, 1000);
  assert.equal(draft.fringeHealthcare, null);
});

test("explicit removals survive as null, false and empty lists; unselected values stay inherited", () => {
  const prior = terms({ signedDate: "2024-05-28" });
  const draft = terms({
    signedDate: "2025-01-23", managementFeePct: 0, escalationPresent: false, escalationType: "none",
    escalationCapPct: null, escalationAppliesTo: [],
  });
  assert.deepEqual(consolidateTerms(prior, draft, []), { ...prior, signedDate: "2025-01-23" });
  assert.deepEqual(consolidateTerms(prior, draft, [
    "managementFeePct", "escalationPresent", "escalationType", "escalationCapPct", "escalationAppliesTo",
  ]), draft);
  assert.equal(compare(draft)("escalationPresent").change, "Removed");
  assert.equal(compare(draft)("escalationCapPct").missingAfter, true);
});

test("amendment detection ignores omitted clauses and applies every approved change plus summaries", () => {
  const prior = terms({
    revenueSummary: "Management fee $1,000.00 per month. Contract amount not to exceed $600,000.00.",
    summary: "Original food service agreement.",
  });
  const amendment = termsDraftZod.parse({
    ...Object.fromEntries(termsDraftZod.keyof().options.map((key) => [key, null])),
    documentType: "amendment", executionStatus: "signed",
    revenueSummary: "Amendment 1 increases the contract amount by $1,000,000.00, for a new total not to exceed $1,600,000.00.",
    summary: "PO increase only.",
  });
  assert.deepEqual(detectAmendmentChanges(prior, amendment), ["revenueSummary"]);
  assert.deepEqual(amendmentAmountChange(prior, amendment), { before: 600000, after: 1600000 });
  assert.deepEqual(amendmentAmountChange({ ...prior, revenueSummary: "Management fee only." }, amendment), {
    before: null, after: 1600000,
  });
  assert.equal(amendmentAmountChange(prior, {
    ...amendment, revenueSummary: "The amendment only raises the contract not-to-exceed amount by $1,000,000 to a new total of $1,600,000.",
  })?.after, 1600000);
  const applied = applyAmendment(prior, amendment, ["revenueSummary"]);
  assert.equal(applied.managementFeeFlat, 1000);
  assert.equal(applied.revenueModel, prior.revenueModel);
  assert.match(applied.revenueSummary, /\$1,000\.00 per month/);
  assert.match(applied.revenueSummary, /not to exceed \$1,600,000\.00/);
  assert.match(applied.summary, /Original food service agreement/);
  assert.match(applied.summary, /PO increase only/);

  const feeOnly = termsDraftZod.parse({
    ...Object.fromEntries(termsDraftZod.keyof().options.map((key) => [key, null])),
    documentType: "amendment", managementFeeFlat: 1200,
  });
  assert.deepEqual(detectAmendmentChanges(prior, feeOnly), ["managementFeeFlat"]);
  const feeApplied = applyAmendment(prior, feeOnly, ["managementFeeFlat"]);
  assert.equal(feeApplied.managementFeeFlat, 1200);
  assert.match(feeApplied.revenueSummary, /Flat management fee changed from/);
  assert.match(feeApplied.revenueSummary, /\$1,200\.00\/month/);
});

test("human amendment edits keep detected changes and add the corrected field", () => {
  assert.deepEqual(amendmentFieldsAfterEdit([], ["revenueSummary"], ["managementFeeFlat"]), ["revenueSummary", "managementFeeFlat"]);
  assert.deepEqual(amendmentFieldsAfterEdit(["revenueSummary"], ["managementFeeFlat"], ["endDate"]), ["revenueSummary", "endDate"]);
});

test("an amendment keeps its own signed date instead of inheriting the original", () => {
  const prior = terms({ signedDate: "2024-05-28" });
  const amendment = terms({ documentType: "amendment", signedDate: "2025-01-23", managementFeeFlat: 1000 });
  assert.equal(detectAmendmentChanges(prior, amendment).includes("signedDate"), false);
  const applied = applyAmendment(prior, amendment, []);
  assert.equal(applied.signedDate, "2025-01-23");
  assert.equal(applied.managementFeeFlat, prior.managementFeeFlat);
});

test("fallback summaries keep inherited terms and drop original-not-included language", () => {
  const prior = terms({
    revenueSummary: "Management fee $4,790.63 per month. Payment due in 45 days.",
    escalationSummary: "Annual fee increases are capped at 3% or CPI, whichever is greater.",
    terminationSummary: "Either party may terminate without cause on 90 days' notice.",
    summary: "Original food service agreement through 2029.",
  });
  const amendment = termsDraftZod.parse({
    ...Object.fromEntries(termsDraftZod.keyof().options.map((key) => [key, null])),
    documentType: "amendment",
    revenueSummary: "Amendment #1 only raises the contract amount by $1,000,000.00, to a new not-to-exceed total of $1,600,000.00. The pricing model is in the original agreement, which is not included.",
    escalationSummary: "Not addressed in this amendment. Any escalation terms would be in the original agreement, which is not included.",
    terminationSummary: "Not addressed in this amendment. Termination terms are in original Agreement CN 99883.8, which is not included.",
    summary: "Amendment #1 raises the contract amount. Term and pricing must be taken from the original agreement.",
  });
  const applied = applyAmendment(prior, amendment, ["revenueSummary", "escalationSummary", "terminationSummary"]);
  const current = fallbackCurrentSummaries(prior, applied, amendment);
  assert.match(current.revenueSummary, /\$4,790\.63 per month/);
  assert.match(current.revenueSummary, /\$1,600,000/);
  assert.doesNotMatch(current.revenueSummary, /not included/i);
  assert.equal(current.escalationSummary, prior.escalationSummary);
  assert.equal(current.terminationSummary, prior.terminationSummary);
  assert.doesNotMatch(current.summary, /must be taken from the original/i);
  const rewritten = {
    ...amendment,
    revenueSummary: "Management fee $4,790.63 per month. Payment due in 45 days. Cap is $1,600,000.",
    summary: "Original food service agreement through 2029. Amendment 1 raises the cap to $1,600,000.",
  };
  const again = fallbackCurrentSummaries(prior, applied, rewritten);
  assert.equal(again.revenueSummary.includes("Management fee $4,790.63 per month. Payment due in 45 days.\n\n"), false);
  assert.match(again.revenueSummary, /\$4,790\.63 per month/);
  assert.match(again.revenueSummary, /\$1,600,000/);
  assert.equal(again.summary, rewritten.summary);
});

test("version history counts approved amendment fields rather than signature and document-type drift", () => {
  const previous = terms({ documentType: "master_agreement", signedDate: "2024-05-28", summary: "Original" });
  const current = terms({
    documentType: "amendment", signedDate: "2025-01-23", summary: "Amended",
    revenueSummary: "NTE $1,600,000",
  });
  assert.equal(versionChangeCount(previous, current, {
    relationship: "amendment", amendmentFields: ["revenueSummary", "escalationSummary", "terminationSummary"],
  }), 3);
  assert.ok(versionChangeCount(previous, current, { relationship: "renewal" }) > 3);
});
