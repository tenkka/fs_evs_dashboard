import { applyAmendment } from "./comparison";
import { isValidISODate } from "./dates";
import { suggestedEffectiveDate } from "./effectiveDate";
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

/** Every document in the same agreement, including superseded originals, amendments, renewals and replacements. */
export function agreementChain<T extends ContractRecord>(docs: T[], anchor: T): T[] {
  const ids = new Set<string>([anchor.id]);
  const queue = [anchor];
  while (queue.length) {
    const current = queue.pop()!;
    const key = agreement(current);
    for (const doc of docs) {
      if (ids.has(doc.id)) continue;
      const related = agreement(doc) === key
        || doc.previousVersionId === current.id || doc.supersededById === current.id
        || current.previousVersionId === doc.id || current.supersededById === doc.id;
      if (!related) continue;
      ids.add(doc.id);
      queue.push(doc);
    }
  }
  return docs.filter((doc) => ids.has(doc.id));
}
export function timeline<T extends ContractRecord>(docs: T[], anchor: ContractRecord) {
  return docs.filter((d) => d.confirmedTerms && agreement(d) === agreement(anchor))
    .sort((a, b) => (effective(a) ?? "").localeCompare(effective(b) ?? ""));
}

type LinkChoice = ContractRecord["relationship"] | "duplicate" | null | undefined;

/** Every document tied to this agreement or to the relationship chosen in review. */
export function linkedDocuments<T extends ContractRecord>(
  docs: T[],
  current: T,
  relatedId?: string | null,
  relationship?: LinkChoice,
): T[] {
  const rel = relationship ?? current.relationship ?? null;
  const related = relatedId ? docs.find((d) => d.id === relatedId && d.id !== current.id) : undefined;
  const byId = new Map<string, T>();
  if (current.confirmedTerms || current.agreementId) {
    for (const item of timeline(docs, current)) byId.set(item.id, item);
  }
  // Review can link a renewal, amendment, replacement, duplicate, or optional same-client file.
  if (related && rel) {
    if (related.confirmedTerms) {
      for (const item of timeline(docs, related)) byId.set(item.id, item);
    }
    byId.set(related.id, related);
  }
  byId.set(current.id, current);
  return [...byId.values()].sort((a, b) => {
    const left = effective(a) ?? "";
    const right = effective(b) ?? "";
    if (!left && right) return 1;
    if (left && !right) return -1;
    return left.localeCompare(right) || a.uploadedAt.getTime() - b.uploadedAt.getTime();
  });
}

export function documentKind(c: Pick<ContractRecord, "relationship" | "terms" | "confirmedTerms">) {
  if (c.relationship === "amendment") return "Amendment";
  if (c.relationship === "renewal") return "Renewal";
  if (c.relationship === "replacement") return "Replacement agreement";
  if (c.relationship === "independent") return "Original agreement";
  const type = c.confirmedTerms?.documentType ?? c.terms?.documentType;
  if (type === "amendment") return "Amendment";
  if (type === "renewal") return "Renewal";
  if (type === "proposal") return "Proposal";
  return "Original agreement";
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
    if (["queued", "processing", "needs_review", "failed"].includes(c.status)) return c;
    if (current.get(agreement(c)) !== c) return { ...c, status: "archived", archivedReason: "superseded" };
    return c.status === "scheduled" ? { ...c, status: "active" } : c;
  });
}

export function initialVersion(c: ContractRecord, terms: ContractTerms): VersionDraft {
  const draft = c.versionDraft;
  const relationship = draft?.relationship ?? c.relationship ?? (c.confirmedTerms ? "independent" : null);
  return {
    relationship: c.relationship ?? (c.confirmedTerms ? "independent" : null),
    targetId: c.previousVersionId ?? null,
    manualRate: c.manualRate ?? false,
    manualDate: c.healthcareHistory ? c.manualDate ?? null : terms.lastHealthcareIncreaseDate,
    manualReason: c.manualReason ?? "",
    amendmentFields: c.amendmentFields ?? [],
    changesApproved: !!(c.confirmedTerms && c.relationship === "amendment"),
    summariesRewritten: !!(c.confirmedTerms && c.relationship === "amendment" && c.status !== "needs_review"),
    ...draft,
    effectiveDate: draft?.effectiveDate || (c.confirmedTerms ? effective(c) : suggestedEffectiveDate(c.extraction, terms, relationship)),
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
  const applied = draft.relationship === "amendment" && previous?.confirmedTerms
    ? applyAmendment(previous.confirmedTerms, raw, draft.amendmentFields ?? []) : { ...raw };
  const terms = draft.summariesRewritten && draft.relationship === "amendment"
    ? { ...applied, summary: raw.summary, revenueSummary: raw.revenueSummary,
      escalationSummary: raw.escalationSummary, terminationSummary: raw.terminationSummary }
    : applied;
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
  if (relationship === "amendment" && (!previous || (!c.confirmedTerms && !draft.changesApproved))) {
    throw new VersionError("Confirm the amendment change list before confirming.");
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
      summariesRewritten: item.id === c.id ? !!draft.summariesRewritten : !!(existing && kind === "amendment"),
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
