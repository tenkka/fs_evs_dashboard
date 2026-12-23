"use client";

import { authedFetch } from "../authedFetch";
import { applyAmendment, fallbackCurrentSummaries, summariesOf, type CurrentSummaries } from "./comparison";
import type { ContractTerms } from "./terms";
import type { ContractRecord } from "./transactions";

const failure = { error: "Could not rewrite the summaries. Check them before confirming." };

function amendmentSummaries(current: ContractRecord, raw: ContractTerms, preferDraft: boolean): CurrentSummaries {
  const extracted = {
    summary: current.extraction?.summary ?? raw.summary,
    revenueSummary: current.extraction?.revenue.summary ?? raw.revenueSummary,
    escalationSummary: current.extraction?.escalation.summary ?? raw.escalationSummary,
    terminationSummary: current.extraction?.termination.summary ?? raw.terminationSummary,
  };
  if (!preferDraft) return extracted;
  return {
    summary: raw.summary.trim() || extracted.summary,
    revenueSummary: raw.revenueSummary.trim() || extracted.revenueSummary,
    escalationSummary: raw.escalationSummary.trim() || extracted.escalationSummary,
    terminationSummary: raw.terminationSummary.trim() || extracted.terminationSummary,
  };
}

export async function rewriteAmendedSummaries(
  current: ContractRecord, previous: ContractRecord, raw: ContractTerms, amendmentFields: (keyof ContractTerms)[],
  preferDraft = false,
): Promise<{ summaries: CurrentSummaries; usedFallback: boolean }> {
  if (!previous.confirmedTerms) throw new Error("Previous version has no confirmed terms.");
  const applied = applyAmendment(previous.confirmedTerms, raw, amendmentFields);
  const amendment = amendmentSummaries(current, raw, preferDraft);
  try {
    const response = await authedFetch("/api/contracts/summarize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contractId: current.id,
        previousId: previous.id,
        amendmentFields,
        previous: summariesOf(previous.confirmedTerms),
        amendment: {
          ...amendment,
          extractionSummary: amendment.summary,
          extractionRevenue: amendment.revenueSummary,
          extractionEscalation: amendment.escalationSummary,
          extractionTermination: amendment.terminationSummary,
        },
        applied: {
          clientName: applied.clientName, startDate: applied.startDate, endDate: applied.endDate,
          revenueModel: applied.revenueModel, managementFeeFlat: applied.managementFeeFlat,
          managementFeeFlatPeriod: applied.managementFeeFlatPeriod, paymentTermsDays: applied.paymentTermsDays,
          fringeHealthcare: applied.fringeHealthcare, fringeWageTax: applied.fringeWageTax,
          fringeWorkersComp: applied.fringeWorkersComp, escalationType: applied.escalationType,
          escalationCapPct: applied.escalationCapPct, signedDate: applied.signedDate,
          nonRenewalNoticeDays: applied.nonRenewalNoticeDays, nonRenewalNoticeMaxDays: applied.nonRenewalNoticeMaxDays,
        },
      }),
    });
    const body = await response.json().catch(() => null) as CurrentSummaries & { error?: string } | null;
    if (!response.ok || !body?.summary || !body.revenueSummary) throw new Error(body?.error ?? failure.error);
    const fallback = fallbackCurrentSummaries(previous.confirmedTerms, applied, { ...raw, ...amendment });
    return {
      summaries: {
        summary: body.summary, revenueSummary: body.revenueSummary,
        escalationSummary: body.escalationSummary?.trim() || fallback.escalationSummary,
        terminationSummary: body.terminationSummary?.trim() || fallback.terminationSummary,
      },
      usedFallback: false,
    };
  } catch {
    return { summaries: fallbackCurrentSummaries(previous.confirmedTerms, applied, { ...raw, ...amendment }), usedFallback: true };
  }
}
