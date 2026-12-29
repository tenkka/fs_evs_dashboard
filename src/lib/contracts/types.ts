import type { ContractExtraction } from "./extractionSchema";
import type { ContractTerms } from "./terms";

export type { ContractTerms, FringeTerm } from "./terms";
export type { ContractExtraction } from "./extractionSchema";

export type ContractStatus = "queued" | "processing" | "needs_review" | "active" | "scheduled" | "failed" | "archived";
export type Relationship = "independent" | "renewal" | "amendment" | "replacement";
export type VersionDraft = {
  relationship: Relationship | "duplicate" | null;
  targetId: string | null;
  effectiveDate: string | null;
  amendmentFields?: (keyof ContractTerms)[];
  changesApproved?: boolean;
  summariesRewritten?: boolean;
  manualRate?: boolean;
  manualDate?: string | null;
  manualReason?: string;
};
export type HealthcareHistory = {
  baseline: string | null;
  lastIncrease: string | null;
  source: "manual" | "comparison" | "baseline" | "incomplete";
};
export type AlertState = "unknown" | "expired" | "overdue" | "due" | "rolling" | "upcoming";
/** Display / badge urgency on top of alertState (Steve 6 / 3 / ~35-day / ≤30-day critical). */
export type UrgencyLevel = "none" | "six_month" | "three_month" | "one_month" | "critical";
export type KeyDates = {
  date: string | null;
  kind: "unknown" | "expiration" | "renewal" | "anniversary" | "expired";
  rolling: boolean;
  alertDate: string | null;
  noticeDeadline: string | null;
  timeLeft: string | null;
  /** Whole days from today to date when a future (or today) event exists; null if unknown/expired. */
  daysLeft: number | null;
};

export type RevenueEstimate = {
  basis: "ukg_wages";
  months: { month: string; grossWages: number }[];
  grossWages3m: number;
  managementFeeAnnual: number | null;
  fringeBilledAnnual: number | null;
  employeeCount: number;
  inputsKey: string;
  computedAt: Date;
};

export type ContractDoc = {
  uploadPending?: boolean;
  deleting?: boolean;
  versionDraft?: VersionDraft | null;
  clientId?: string;
  agreementId?: string;
  relationship?: Relationship;
  previousVersionId?: string | null;
  supersededById?: string | null;
  effectiveDate?: string | null;
  amendmentFields?: (keyof ContractTerms)[];
  manualRate?: boolean;
  manualDate?: string | null;
  manualReason?: string;
  healthcareHistory?: HealthcareHistory;
  title: string;
  titleEdited: boolean;
  fileName: string;
  kind: "pdf" | "docx";
  contentType: string;
  sizeBytes: number;
  sha256: string;
  storagePath: string;
  viewerPath: string | null;
  uploadMode: "single" | "bulk";
  uploadBatchId: string | null;
  pendingFacilityId: string | null;
  uploadedByUid: string;
  uploadedByName: string;
  uploadedAt: Date;
  status: ContractStatus;
  attempts: number;
  leaseId: string | null;
  processingStage: "converting" | "extracting" | null;
  processingStartedAt: Date | null;
  processingByUid: string | null;
  processingError: string | null;
  errorRetryable: boolean;
  extraction: ContractExtraction | null;
  extractedAt: Date | null;
  extractionModel: string | null;
  extractionUsage: { inputTokens: number; outputTokens: number; durationMs: number } | null;
  terms: ContractTerms | null;
  confirmedTerms: ContractTerms | null;
  confirmedByUid: string | null;
  confirmedByName: string | null;
  confirmedAt: Date | null;
  archivedReason: "expired" | "terminated" | "superseded" | "other" | null;
  revenueEstimate: RevenueEstimate | null;
  updatedAt: Date;
};

export type ContractHistoryEvent = {
  type: "uploaded" | "processing_started" | "processing_released" | "converted" | "extracted" | "processing_failed" | "draft_saved" | "confirmed" | "edited"
    | "rerun_ai" | "rerun_discarded" | "retried" | "archived" | "unarchived" | "revenue_calculated"
    | "version_linked" | "superseded" | "scheduled" | "activated"
    | "note_saved" | "note_summary_generated" | "task_assigned" | "task_participant_added"
    | "task_participant_removed" | "task_closed" | "note_emailed";
  byUid: string | null;
  byName: string;
  at: Date;
  changes?: { field: string; from: string | null; to: string | null }[];
  note?: string;
};

export type ContractReportDoc = {
  kind: "renewals" | "legacy" | "register" | "revenue" | "segments";
  format: "pdf" | "xlsx";
  name: string;
  storagePath: string;
  contentType: string;
  sizeBytes: number;
  params: { windowMonths?: number };
  createdByUid: string;
  createdByName: string;
  createdAt: Date;
};
