import assert from "node:assert/strict";
import test from "node:test";
import { compareTerms, consolidateTerms } from "./comparison";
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
    summary: "New fee", lastHealthcareIncreaseDate: null,
  });
  assert.equal(prior.managementFeeFlat, 1000);
  assert.equal(draft.fringeHealthcare, null);
});

test("explicit removals survive as null, false and empty lists; unselected values stay inherited", () => {
  const prior = terms();
  const draft = terms({ managementFeePct: 0, escalationPresent: false, escalationType: "none", escalationCapPct: null, escalationAppliesTo: [] });
  assert.deepEqual(consolidateTerms(prior, draft, []), prior);
  assert.deepEqual(consolidateTerms(prior, draft, [
    "managementFeePct", "escalationPresent", "escalationType", "escalationCapPct", "escalationAppliesTo",
  ]), draft);
  assert.equal(compare(draft)("escalationPresent").change, "Removed");
  assert.equal(compare(draft)("escalationCapPct").missingAfter, true);
});
