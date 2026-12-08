"use client";

import { FileText, Loader2 } from "lucide-react";
import type { RunPhase } from "./AssistantRunProvider";

/** The live C3 status pill ("Thinking…", "Generating PDF report…", …). */
export function StatusIndicator({ phase, label }: { phase: RunPhase; label: string }) {
  const fileWork = phase === "generating_file" || phase === "saving_file";
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-surface-2 px-2.5 py-1 text-xs text-text-muted" role="status" aria-live="polite">
      {fileWork ? <FileText className="h-3.5 w-3.5 animate-pulse" /> : <Loader2 className="h-3.5 w-3.5 animate-spin" />}
      {label}
    </span>
  );
}
