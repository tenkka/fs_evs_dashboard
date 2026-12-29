import { z } from "zod";
import { termSources } from "./extractionSchema";
import { contractView } from "./list";
import { documentLabel, hasText, mergeNotes, pointStatuses, summaryContent, type NoteSummaryContent, type StoredNote } from "./notes";
import { isTracked } from "./status";
import { diffTerms, type ContractTerms } from "./terms";
import type { ContractRecord } from "./transactions";
import { effective } from "./versions";

export const PDF_BUDGET_BYTES = 15 * 1024 * 1024;
export const PDF_BUDGET_PAGES = 200;

const revenueFields = new Set<keyof ContractTerms>([
  "revenueModel", "managementFeeFlat", "managementFeeFlatPeriod", "managementFeePct", "fringePct", "fringeIncludes",
  "fringeWageTax", "fringeWorkersComp", "fringeHealthcare", "wagesPassedThrough", "paymentTermsDays", "revenueSummary",
  "escalationPresent", "escalationType", "escalationCapPct", "escalationAppliesTo", "escalationSummary",
  "lastHealthcareIncreaseDate",
]);

/** Hides amounts in free text when revenue details are left out. */
export function redactAmounts(text: string) {
  return text
    .replace(/(?:US)?\$\s?\d[\d,]*(?:\.\d+)?(?:\s?(?:million|thousand|k|m)\b)?/gi, "[amount hidden]")
    .replace(/\d[\d,]*(?:\.\d+)?\s?(?:%|percent\b|per cent\b)/gi, "[rate hidden]")
    .replace(/\d[\d,]*(?:\.\d+)?\s?(?:USD|dollars)\b/gi, "[amount hidden]");
}

function canonical(value: unknown): string {
  if (value instanceof Date) return JSON.stringify(value.getTime());
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function hash(text: string) {
  let a = 0x811c9dc5, b = 0x01000193, c = 0x9e3779b9, d = 0x85ebca6b;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    a = Math.imul(a ^ ch, 0x01000193);
    b = Math.imul(b ^ ch, 0x85ebca6b);
    c = Math.imul(c ^ ch, 0xc2b2ae35);
    d = Math.imul(d ^ ch, 0x27d4eb2f);
  }
  return [a, b, c, d].map((n) => (n >>> 0).toString(16).padStart(8, "0")).join("");
}

/** Same value in the browser and on the server for the same notes and contract versions. */
export function inputsKey(chain: ContractRecord[], notes: StoredNote[], includesRevenue: boolean) {
  return hash(canonical({
    includesRevenue,
    docs: [...chain].sort((x, y) => x.id.localeCompare(y.id)).map((c) => ({
      id: c.id, sha256: c.sha256, viewerPath: c.viewerPath, terms: c.confirmedTerms, extractedAt: c.extractedAt,
      relationship: c.relationship ?? null, effectiveDate: effective(c) ?? null, amendmentFields: c.amendmentFields ?? [],
      healthcareHistory: c.healthcareHistory ?? null,
    })),
    notes: mergeNotes(notes).filter(hasText).map((n) => ({ uid: n.authorUid, body: n.body })),
  }));
}

export const isOutOfDate = (summary: NoteSummaryContent, chain: ContractRecord[], notes: StoredNote[]) =>
  summary.inputsKey !== inputsKey(chain, notes, summary.includesRevenue);

/** Newest document first, then the original agreement, then the rest from newest to oldest. */
export function pdfOrder<T>(chain: T[]): T[] {
  if (chain.length <= 2) return [...chain].reverse();
  return [chain[chain.length - 1], chain[0], ...chain.slice(1, -1).reverse()];
}

export function selectPdfs<T extends { id: string; bytes: number; pages: number }>(ordered: T[], budget = PDF_BUDGET_BYTES, pageBudget = PDF_BUDGET_PAGES) {
  const chosen: T[] = [];
  let bytes = 0, pages = 0;
  for (const item of ordered) {
    if (bytes + item.bytes > budget || pages + item.pages > pageBudget) continue;
    bytes += item.bytes;
    pages += item.pages;
    chosen.push(item);
  }
  return chosen;
}

export function currentVersion(chain: ContractRecord[]) {
  return chain.find(isTracked) ?? [...chain].reverse().find((c) => c.status !== "scheduled") ?? chain[chain.length - 1];
}

export function buildSummaryInput(chain: ContractRecord[], notes: StoredNote[], includesRevenue: boolean, today: string, attached: Set<string>) {
  const clean = (text: string) => includesRevenue ? text : redactAmounts(text);
  const keep = (field: string) => includesRevenue || !revenueFields.has(field as keyof ContractTerms);
  const current = currentVersion(chain);
  const documents = chain.map((c, index) => {
    const terms = c.confirmedTerms!;
    const view = contractView(c, today);
    const previous = chain[index - 1]?.confirmedTerms;
    const sources = c.extraction ? termSources(c.extraction) : null;
    return {
      contractId: c.id,
      label: documentLabel(c),
      relationship: c.relationship ?? "independent",
      effectiveDate: effective(c),
      status: c.status,
      archivedReason: c.archivedReason,
      isCurrent: c.id === current.id,
      fullPdfAttached: attached.has(c.id),
      confirmedTerms: Object.fromEntries(Object.entries(terms)
        .filter(([field, value]) => keep(field) && field !== "facilityId" && value !== null && value !== "" && !(Array.isArray(value) && !value.length))
        .map(([field, value]) => [field, typeof value === "string" ? clean(value) : value])),
      approvedAmendmentChanges: (c.amendmentFields ?? []).filter(keep),
      changesFromPrevious: previous ? diffTerms(previous, terms).filter((d) => keep(d.field) && d.field !== "facilityId" && !/summary/i.test(d.field)) : [],
      evidence: sources ? Object.entries(sources).filter(([field, s]) => keep(field) && s.found && s.quote)
        .map(([field, s]) => ({ field, page: s.page || null, quote: clean(s.quote), confidence: s.confidence })) : [],
      attentionNotes: (c.extraction?.attentionNotes ?? []).map(clean),
      signals: {
        alert: view.alertState, urgency: view.urgency, nextDate: view.keyDates?.date ?? null, nextDateKind: view.keyDates?.kind ?? null,
        noticeDeadline: view.keyDates?.noticeDeadline ?? null, alertExplanation: view.alertInsight ? clean(view.alertInsight.reason) : null,
        legacy: view.legacyReasons.map(clean), checkData: view.dataReasons.map(clean),
        ...(includesRevenue ? { healthcareHistory: c.healthcareHistory ?? null } : {}),
      },
    };
  });
  return {
    today,
    includesRevenue,
    currentContractId: current.id,
    documents,
    notes: mergeNotes(notes).filter(hasText).map((n) => ({
      authorUid: n.authorUid, authorName: n.authorName, updatedAt: n.updatedAt.toISOString(), body: n.body,
    })),
  };
}

/** Model output has no nullable fields; empty string and 0 mean "none". */
export const modelSummary = z.object({
  contractSummary: z.string().describe("Plain-English overview of the agreement as it stands today."),
  admins: z.array(z.object({
    authorUid: z.string().describe("The authorUid given with this admin's notes."),
    points: z.array(z.object({
      note: z.string().describe("What the admin said."),
      contractCheck: z.string().describe("What the contract says about it."),
      status: z.enum(pointStatuses),
      sourceContractId: z.string().describe("contractId of the cited document, or '' if none."),
      sourcePage: z.int().describe("Page number in that document, or 0 if unknown."),
    })),
  })),
});

export function finishSummary(raw: z.infer<typeof modelSummary>, chain: ContractRecord[], notes: StoredNote[],
  includesRevenue: boolean, attached: Set<string>, model: string): NoteSummaryContent {
  const docs = new Map(chain.map((c) => [c.id, c]));
  const clip = (text: string, max: number) => text.trim().slice(0, max);
  const admins = mergeNotes(notes).filter(hasText).slice(0, 50).map((n) => {
    const points = raw.admins.filter((a) => a.authorUid === n.authorUid).flatMap((a) => a.points)
      .filter((p) => p.note.trim()).slice(0, 30).map((p) => {
        const doc = docs.get(p.sourceContractId);
        const pages = doc?.extraction?.document.pageCount ?? 0;
        const page = p.sourcePage >= 1 && (!pages || p.sourcePage <= pages) ? p.sourcePage : null;
        return {
          note: clip(p.note, 2000), contractCheck: clip(p.contractCheck, 2000), status: p.status,
          source: doc ? { contractId: doc.id, page } : null,
        };
      });
    return { authorUid: n.authorUid, authorName: n.authorName, points };
  });
  if (admins.some((a) => !a.points.length)) throw new Error("Missing admin notes.");
  return summaryContent.parse({
    contractSummary: clip(raw.contractSummary, 8000),
    admins,
    documentsUsed: chain.map((c) => ({ contractId: c.id, label: documentLabel(c), fullPdf: attached.has(c.id) })),
    inputsKey: inputsKey(chain, notes, includesRevenue),
    includesRevenue,
    model,
  });
}
