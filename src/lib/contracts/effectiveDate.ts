import { isValidISODate } from "./dates";
import type { ContractExtraction } from "./extractionSchema";
import type { VersionDraft } from "./types";

const months: Record<string, number> = {
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4,
  may: 5, june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8, september: 9,
  sep: 9, sept: 9, october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12,
};
const monthName = "January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec";
const markers = [/made and entered into/i, /effective as of/i, /effective date/i, /entered into/i];

function isoDate(year: number, month: number, day: number) {
  const value = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return isValidISODate(value) ? value : null;
}

function firstDate(text: string) {
  const iso = text.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (iso && isValidISODate(iso[1])) return iso[1];
  const dayOf = text.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+day of\\s+(${monthName}),?\\s+(20\\d{2})\\b`, "i"));
  if (dayOf) return isoDate(Number(dayOf[3]), months[dayOf[2].toLowerCase()], Number(dayOf[1]));
  const monthFirst = text.match(new RegExp(`\\b(${monthName})\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(20\\d{2})\\b`, "i"));
  if (monthFirst) return isoDate(Number(monthFirst[3]), months[monthFirst[1].toLowerCase()], Number(monthFirst[2]));
  const dayFirst = text.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${monthName}),?\\s+(20\\d{2})\\b`, "i"));
  if (dayFirst) return isoDate(Number(dayFirst[3]), months[dayFirst[2].toLowerCase()], Number(dayFirst[1]));
  return null;
}

function recoveredFromText(text: string) {
  for (const marker of markers) {
    const match = marker.exec(text);
    if (!match) continue;
    const value = firstDate(text.slice(match.index, match.index + 120));
    if (value) return { value, quote: text.slice(0, 300) };
  }
  return null;
}

/** Recover a missed effective date from the extraction notes or summary. */
export function recoveredEffectiveDate(extraction?: ContractExtraction | null) {
  if (!extraction) return null;
  const texts = [extraction.dates.effectiveDate.quote, ...extraction.attentionNotes, extraction.summary];
  for (const text of texts) {
    const recovered = recoveredFromText(text);
    if (!recovered) continue;
    return {
      found: true, value: recovered.value, page: extraction.dates.effectiveDate.page || 1,
      quote: recovered.quote, confidence: "medium" as const,
    };
  }
  return null;
}

export function extractedEffectiveDate(extraction?: ContractExtraction | null) {
  const field = extraction?.dates.effectiveDate;
  if (field?.found && isValidISODate(field.value)) return field;
  return recoveredEffectiveDate(extraction);
}

/** Prefill the review date. Amendments never inherit the original start date. */
export function suggestedEffectiveDate(
  extraction: ContractExtraction | null | undefined,
  terms: { startDate: string | null; signedDate: string | null; documentType: string },
  relationship?: VersionDraft["relationship"] | null,
) {
  const extracted = extractedEffectiveDate(extraction);
  if (extracted) return extracted.value;
  const amendment = relationship === "amendment" || terms.documentType === "amendment"
    || extraction?.document.documentType === "amendment";
  if (amendment) return terms.signedDate;
  return terms.startDate;
}
