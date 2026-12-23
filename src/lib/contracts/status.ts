import { LEASE_MINUTES } from "./constants";
import type { ContractDoc, ContractStatus } from "./types";

export function runnable(c: ContractDoc, now: number) {
  if (c.uploadPending || c.deleting) return false;
  return c.status === "queued" || (c.status === "processing" &&
    (!c.processingStartedAt || now - c.processingStartedAt.getTime() > LEASE_MINUTES * 60_000));
}

export function ownsLease(c: ContractDoc, leaseId: string) {
  return c.status === "processing" && c.leaseId === leaseId;
}

type TransitionContext = {
  hasConfirmedTerms?: boolean; // Includes the snapshot being written by Confirm.
  holdsLease?: boolean;
  leaseExpired?: boolean;
};

export function canTransition(from: ContractStatus, to: ContractStatus, context: TransitionContext = {}): boolean {
  switch (from) {
    case "queued": return to === "processing";
    case "processing":
      if (to === "processing") return !!context.leaseExpired;
      return !!context.holdsLease && (to === "queued" || to === "needs_review" || to === "failed");
    case "failed":
    case "needs_review":
      return to === "queued" || (to === "active" && !!context.hasConfirmedTerms);
    case "active": return to === "active" || to === "queued" || to === "archived";
    case "scheduled": return to === "active";
    case "archived":
      if (to === "queued") return !!context.hasConfirmedTerms;
      return context.hasConfirmedTerms ? to === "active" : to === "needs_review";
  }
}

type StatusFields = Pick<ContractDoc, "status" | "confirmedTerms"> & { supersededById?: string | null };
export function isTracked<T extends StatusFields>(c: T): c is T & { confirmedTerms: NonNullable<T["confirmedTerms"]> } {
  if (c.confirmedTerms == null || c.status === "archived" || c.status === "scheduled") return false;
  // A future version can point at this file before it takes effect. Keep the
  // current active agreement tracked, but do not count a superseded re-review.
  return !c.supersededById || c.status === "active";
}

export function statusLabel(c: StatusFields & Pick<ContractDoc, "processingStage">): string {
  switch (c.status) {
    case "queued": return "Queued";
    case "processing":
      if (c.processingStage === "converting") return "Converting…";
      if (c.processingStage === "extracting") return "Extracting…";
      return "Processing…";
    case "needs_review": return c.confirmedTerms ? "Re-review" : "Needs review";
    case "active": return "Active";
    case "scheduled": return "Scheduled";
    case "failed": return c.confirmedTerms ? "Re-run failed" : "Failed";
    case "archived": return "Archived";
  }
}

export const statusColors: Record<ContractStatus, string> = {
  queued: "bg-surface-2 text-text-secondary",
  processing: "bg-series-1/10 text-series-1",
  needs_review: "bg-amber-100 text-amber-900",
  active: "bg-emerald-100 text-emerald-900",
  scheduled: "bg-series-1/10 text-series-1",
  failed: "bg-status-critical/10 text-status-critical",
  archived: "bg-surface-2 text-text-muted",
};
