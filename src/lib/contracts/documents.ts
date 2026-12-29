import { Timestamp } from "firebase/firestore";
import { z } from "zod";
import { ContractExtractionSchema } from "./extractionSchema";
import { termsDraftZod } from "./terms";
import { isValidISODate } from "./dates";
import type { ContractDoc, ContractHistoryEvent } from "./types";

const timestamp = z.instanceof(Timestamp).transform((value) => value.toDate());
const optionalString = z.string().nullable();
const count = z.int().nonnegative();
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const date = z.string().refine(isValidISODate).nullable();
const relationship = z.enum(["independent", "renewal", "amendment", "replacement"]);
const reviewFields = {
  amendmentFields: z.array(termsDraftZod.keyof()).optional(),
  changesApproved: z.boolean().optional(),
  summariesRewritten: z.boolean().optional(),
  manualRate: z.boolean().optional(),
  manualDate: date.optional(),
  manualReason: z.string().max(300).optional(),
};
export const versionDraftSchema = z.object({
  ...reviewFields, relationship: relationship.or(z.literal("duplicate")).nullable(),
  targetId: id.nullable(), effectiveDate: date,
});

export const contractDocument: z.ZodType<ContractDoc> = z.object({
  ...reviewFields,
  uploadPending: z.boolean().optional(),
  deleting: z.boolean().optional(),
  versionDraft: versionDraftSchema.nullish(),
  clientId: id.optional(),
  agreementId: id.optional(),
  previousVersionId: id.nullish(),
  supersededById: id.nullish(),
  relationship: relationship.optional(),
  effectiveDate: date.optional(),
  healthcareHistory: z.object({
    baseline: date, lastIncrease: date, source: z.enum(["manual", "comparison", "baseline", "incomplete"]),
  }).optional(),
  title: z.string().min(1),
  titleEdited: z.boolean(),
  fileName: z.string(),
  kind: z.enum(["pdf", "docx"]),
  contentType: z.string(),
  sizeBytes: count,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  storagePath: z.string(),
  viewerPath: optionalString,
  uploadMode: z.enum(["single", "bulk"]),
  uploadBatchId: optionalString,
  pendingFacilityId: optionalString,
  uploadedByUid: z.string(),
  uploadedByName: z.string(),
  uploadedAt: timestamp,
  status: z.enum(["queued", "processing", "needs_review", "active", "scheduled", "failed", "archived"]),
  attempts: count,
  leaseId: optionalString,
  processingStage: z.enum(["converting", "extracting"]).nullable(),
  processingStartedAt: timestamp.nullable(),
  processingByUid: optionalString,
  processingError: optionalString,
  errorRetryable: z.boolean(),
  extraction: ContractExtractionSchema.nullable(),
  extractedAt: timestamp.nullable(),
  extractionModel: optionalString,
  extractionUsage: z.object({ inputTokens: count, outputTokens: count, durationMs: count }).nullable(),
  terms: termsDraftZod.nullable(),
  confirmedTerms: termsDraftZod.nullable(),
  confirmedByUid: optionalString,
  confirmedByName: optionalString,
  confirmedAt: timestamp.nullable(),
  archivedReason: z.enum(["expired", "terminated", "superseded", "other"]).nullable(),
  revenueEstimate: z.object({
    basis: z.literal("ukg_wages"),
    months: z.array(z.object({ month: z.string(), grossWages: z.number() })).length(3),
    grossWages3m: z.number(),
    managementFeeAnnual: z.number().nullable(),
    fringeBilledAnnual: z.number().nullable(),
    employeeCount: count,
    inputsKey: z.string(),
    computedAt: timestamp,
  }).nullable(),
  updatedAt: timestamp,
});

export const historyDocument: z.ZodType<ContractHistoryEvent> = z.object({
  type: z.enum(["uploaded", "processing_started", "processing_released", "converted", "extracted", "processing_failed", "draft_saved", "confirmed", "edited",
    "rerun_ai", "rerun_discarded", "retried", "archived", "unarchived", "revenue_calculated",
    "version_linked", "superseded", "scheduled", "activated",
    "note_saved", "note_summary_generated", "task_assigned", "task_participant_added",
    "task_participant_removed", "task_closed", "note_emailed"]),
  byUid: optionalString,
  byName: z.string(),
  at: timestamp,
  changes: z.array(z.object({ field: z.string(), from: optionalString, to: optionalString })).optional(),
  note: z.string().optional(),
});
