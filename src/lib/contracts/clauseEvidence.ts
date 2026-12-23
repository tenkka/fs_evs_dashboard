import { termSources } from "./extractionSchema";
import type { ContractRecord } from "./transactions";
import type { ContractTerms } from "./types";

type Field = keyof ContractTerms;

// Each inherited clause can originate in a different version.
export function origin<T extends ContractRecord>(previous: T, field: Field, records: Map<string, T>) {
  let record: T | undefined = previous;
  const visited = new Set<string>();
  while (record?.relationship === "amendment" && field !== "signedDate" && !record.amendmentFields?.includes(field)) {
    if (!record.previousVersionId || visited.has(record.id)) return undefined;
    visited.add(record.id);
    record = records.get(record.previousVersionId);
  }
  return record;
}

export function evidence(record: ContractRecord | undefined, field: Field, terms: ContractTerms) {
  const extraction = record?.extraction;
  const sources = extraction && termSources(extraction);
  const source = sources?.[field as keyof ReturnType<typeof termSources>];
  const value = terms[field];
  let issue = "";
  if (!record) issue = "Source version unavailable";
  else if (field === "facilityId" || field.endsWith("Summary")) return { record, source, issue };
  else if (!source?.found) issue = "No supporting extraction";
  else if (source.confidence === "low") issue = "Low confidence";
  else {
    // Document-wide notes, such as duplicated section numbers, are not a
    // conflict on every inherited clause. Conflicting extraction is already
    // recorded as low confidence on the field itself.
    const matches = "basis" in source
      ? value && typeof value === "object" && "basis" in value && value.basis === source.basis && value.value === source.value
      : Array.isArray(value) && Array.isArray(source.value)
        ? [...value].sort().join() === [...source.value].sort().join()
        : source.value === value;
    if (!matches) issue = "Differs from extraction";
  }
  return { record, source, issue };
}

export function clausePages<T extends ContractRecord>(current: T, records: Map<string, T>, fields: Field[]) {
  const pages = new Map<string, { record: T; page: number; fields: Field[] }>();
  const terms = current.confirmedTerms;
  if (!terms) return [];
  for (const field of fields) {
    const record = origin(current, field, records);
    if (!record?.confirmedTerms || !record.viewerPath || !record.extraction || record.status === "needs_review" ||
        (field === "fringeHealthcare" && record.manualRate)) continue;
    const { issue, source } = evidence(record, field, terms);
    if (issue || !source || source.page < 1 || source.page > record.extraction.document.pageCount) continue;
    const key = `${record.id}:${source.page}`;
    const existing = pages.get(key);
    if (existing) existing.fields.push(field);
    else pages.set(key, { record, page: source.page, fields: [field] });
  }
  return [...pages.values()];
}
