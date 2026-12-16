import { consolidateTerms } from "./comparison";
import { isValidISODate } from "./dates";
import { rateHistory } from "./healthcare";
import { billsHealthcare, confirmIssues, fringeApplies, termsDraftZod } from "./terms";
import type { ContractRecord } from "./transactions";
import type { ContractTerms, VersionDraft } from "./types";

export function normalizedName(value?: string | null) {
  return (value ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

export function matchClients<T extends ContractRecord>(docs: T[], name: string | null, facilityId: string | null): T[] {
  const key = normalizedName(name);
  return docs.filter((doc) => {
    const t = doc.confirmedTerms ?? doc.terms;
    return !!(key && normalizedName(t?.clientName ?? (doc.titleEdited ? doc.title : "")) === key)
      || !!(facilityId && (t?.facilityId ?? doc.pendingFacilityId) === facilityId);
  });
}

export const agreement = (c: ContractRecord) => c.agreementId ?? c.id;
export const effective = (c: ContractRecord) => c.effectiveDate === undefined ? c.confirmedTerms?.startDate ?? null : c.effectiveDate;
export const linked = (c: ContractRecord) => !!(c.previousVersionId || c.supersededById);
export function timeline<T extends ContractRecord>(docs: T[], anchor: ContractRecord) {
  return docs.filter((d) => d.confirmedTerms && agreement(d) === agreement(anchor))
    .sort((a, b) => (effective(a) ?? "").localeCompare(effective(b) ?? ""));
}

// Projection is synchronous: even if no admin was signed in at midnight,
// neither today's reports nor a badge can briefly count both versions.
export function resolveVersions(records: ContractRecord[], today: string): ContractRecord[] {
  const current = new Map<string, ContractRecord>();
  for (const c of records) {
    if (!c.confirmedTerms || c.status === "archived" || (c.status === "scheduled" && (!c.effectiveDate || c.effectiveDate > today))) continue;
    const old = current.get(agreement(c));
    if (!old || (effective(c) ?? "") > (effective(old) ?? "")) current.set(agreement(c), c);
  }
  return records.map((c) => {
    if (c.status === "archived" || !c.confirmedTerms || (c.status === "scheduled" && (!c.effectiveDate || c.effectiveDate > today))) return c;
    if (current.get(agreement(c)) !== c) return { ...c, status: "archived", archivedReason: "superseded" };
    return c.status === "scheduled" ? { ...c, status: "active" } : c;
  });
}

export function initialVersion(c: ContractRecord, terms: ContractTerms): VersionDraft {
  const draft = c.versionDraft;
  return {
    relationship: c.relationship ?? (c.confirmedTerms ? "independent" : null),
    targetId: c.previousVersionId ?? null,
    manualRate: c.manualRate ?? false,
    manualDate: c.healthcareHistory ? c.manualDate ?? null : terms.lastHealthcareIncreaseDate,
    manualReason: c.manualReason ?? "",
    amendmentFields: c.amendmentFields ?? [],
    ...draft,
    effectiveDate: draft ? draft.effectiveDate : c.confirmedTerms ? effective(c) : terms.startDate,
  };
}

export class VersionError extends Error {}

// Select only the agreement the reviewer chose. A client match by itself
// never changes any existing record.
export function reviewContext(records: ContractRecord[], c: ContractRecord, draft: VersionDraft) {
  const target = records.find((d) => d.id === draft.targetId && d.id !== c.id);
  const independent = draft.relationship === "independent";
  const anchor = linked(c) || independent ? c : target;
  const others = anchor ? timeline(records, anchor).filter((d) => d.id !== c.id) : [];
  const previous = others.filter((d) => (effective(d) ?? "") < (draft.effectiveDate ?? "")).at(-1);
  const next = others.find((d) => (effective(d) ?? "") >= (draft.effectiveDate ?? ""));
  return { target, others, previous, next };
}

export function reviewedTerms(previous: ContractRecord | undefined, raw: ContractTerms, draft: VersionDraft) {
  const terms = draft.relationship === "amendment" && previous?.confirmedTerms
    ? consolidateTerms(previous.confirmedTerms, raw, draft.amendmentFields ?? []) : { ...raw };
  const history = rateHistory(previous, terms, draft.effectiveDate, draft.manualDate ?? null);
  return { terms: { ...terms, lastHealthcareIncreaseDate: history.lastIncrease }, history };
}

/** Pure planning shared by review, offline tests and the transaction retry. */
export function planVersions(records: ContractRecord[], c: ContractRecord, raw: ContractTerms, draft: VersionDraft, today: string) {
  const { relationship, effectiveDate } = draft;
  if (!relationship || relationship === "duplicate") throw new VersionError("Choose how this document relates to an agreement.");
  if (c.deleting || c.uploadPending || !(c.status === "needs_review" ||
      (c.confirmedTerms && ["active", "failed", "scheduled"].includes(c.status)))) {
    throw new VersionError("This version is no longer editable. Refresh the page.");
  }
  const { target, others, previous, next } = reviewContext(records, c, draft);
  const chain = new Set([...others.map((d) => d.id), c.id]);
  if (others.some((d) => (d.previousVersionId && !chain.has(d.previousVersionId)) ||
      (d.supersededById && !chain.has(d.supersededById)))) throw new VersionError("Incomplete version history. Refresh before linking.");
  if (linked(c) && (c.relationship !== relationship || effectiveDate !== effective(c) ||
      (c.previousVersionId ?? null) !== draft.targetId)) throw new VersionError("An existing link cannot be moved during editing.");
  if (relationship !== "independent" && (!target?.confirmedTerms || !others.length)) {
    throw new VersionError("Select the agreement to link.");
  }
  if (others.some((d) => d.deleting || !["active", "archived", "scheduled"].includes(d.status) ||
      (d.status === "archived" && (d.archivedReason !== "superseded" || !d.supersededById)))) {
    throw new VersionError("Finish pending reviews or restore the archived agreement before linking.");
  }
  if (others.length && (!effectiveDate || others.some((d) => !effective(d)))) {
    throw new VersionError("Verify the effective date of each version before linking.");
  }
  if (effectiveDate && (!isValidISODate(effectiveDate) || others.some((d) => effective(d) === effectiveDate))) {
    throw new VersionError("Enter a valid, distinct effective date for this version.");
  }
  if (previous && previous.id !== draft.targetId) throw new VersionError("Select the immediately preceding version shown in the comparison.");
  if (!previous && next && !linked(c) && next.id !== draft.targetId) throw new VersionError("Select the earliest version to insert an older original.");
  if (relationship === "amendment" && (!previous || !draft.amendmentFields?.length)) {
    throw new VersionError("Select the previous agreement and the clauses this amendment changes.");
  }
  // An amendment can inherit its model. When controls are hidden, retain only
  // previously confirmed evidence, not an unfinished correction from the form.
  const reviewed = reviewedTerms(previous, raw, draft).terms;
  const applicable = fringeApplies(reviewed);
  const { manualDate, manualRate, manualReason } = applicable ? draft : {
    manualDate: c.manualDate ?? (!c.healthcareHistory ? c.confirmedTerms?.lastHealthcareIncreaseDate : null),
    manualRate: c.manualRate, manualReason: c.manualReason,
  };
  if (applicable) {
    if (manualDate && (!isValidISODate(manualDate) || manualDate > today || (next && manualDate >= effective(next)!))) {
      throw new VersionError("Enter a verified increase date no later than today and before the following version.");
    }
    if (manualDate && !billsHealthcare(reviewed)) {
      throw new VersionError("Provide a healthcare rate or confirm healthcare is included in fringe before recording an increase.");
    }
    if ((manualRate || manualDate) && !manualReason?.trim() &&
        !(manualDate && manualDate === c.confirmedTerms?.lastHealthcareIncreaseDate && !manualRate)) {
      throw new VersionError("Enter a reason for the manual healthcare correction.");
    }
  }
  const id = others.length ? agreement(others[0]) : agreement(c);
  const clientId = others[0]?.clientId ?? (others.length ? id : target?.clientId ?? target?.id ?? c.clientId ?? c.id);
  const position = previous ? others.indexOf(previous) + 1 : 0;
  const ordered = [...others];
  ordered.splice(position, 0, {
    ...c, effectiveDate, relationship: previous ? relationship : "independent",
    manualDate: manualDate ?? null, manualRate: !!manualRate,
    manualReason: manualDate || manualRate ? manualReason?.trim() ?? "" : "",
    amendmentFields: relationship === "amendment" ? draft.amendmentFields : [],
  });
  const planned: ContractRecord[] = [];
  for (const [index, item] of ordered.entries()) {
    const prior = planned.at(-1);
    const following = ordered[index + 1];
    const start = item.id === c.id ? effectiveDate : effective(item);
    const scheduled = !!start && start > today;
    const superseded = !!following && effective(following)! <= today;
    const existing = item.confirmedTerms;
    const input = item.id === c.id ? raw : existing!;
    const kind = index === 1 && !position && !linked(c) && item.id !== c.id ? relationship : item.relationship ?? "independent";
    const override = item.manualDate ?? (!item.healthcareHistory && item.id !== c.id ? existing?.lastHealthcareIncreaseDate ?? null : null);
    const { terms, history } = reviewedTerms(prior, input, {
      relationship: kind, targetId: prior?.id ?? null, effectiveDate: start,
      amendmentFields: item.amendmentFields ?? [], manualDate: override,
    });
    const confirmedTerms = termsDraftZod.parse(terms);
    const issues = confirmIssues(confirmedTerms);
    if (issues.blocking.length) throw new VersionError(issues.blocking.join(" "));
    planned.push({
      ...item, agreementId: id, clientId, relationship: kind, effectiveDate: start,
      previousVersionId: prior?.id ?? null, supersededById: following?.id ?? null,
      status: scheduled ? "scheduled" : superseded ? "archived" : "active",
      archivedReason: superseded ? "superseded" : null, manualDate: override,
      healthcareHistory: history, terms: confirmedTerms, confirmedTerms, versionDraft: null,
    });
  }
  return planned;
}
