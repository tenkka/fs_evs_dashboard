import type { AssistantDashboardData } from "@/lib/assistant/types";

// Tool-step labels, shared by the live run (runTool) and by saved history (turns.ts), so a step reads
// exactly the same while it runs and after it has been saved — no text change when the turn completes.

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const RENDER_LABELS = { pdf: "Generating PDF report…", docx: "Generating Word document…", xlsx: "Building Excel file…" } as const;
export const WRITING_REPORT_LABEL = "Writing report…";

/** "Aug 1 – 31, 2026", "Aug 1 – Sep 30, 2026", "Dec 1, 2025 – Jan 31, 2026". */
export function formatRange(start: string, end: string): string {
  if (!DATE_RE.test(start) || !DATE_RE.test(end)) return `${start} – ${end}`;
  const [sy, sm, sd] = start.split("-").map(Number);
  const [ey, em, ed] = end.split("-").map(Number);
  if (sy === ey && sm === em) return `${MONTHS[sm - 1]} ${sd} – ${ed}, ${sy}`;
  if (sy === ey) return `${MONTHS[sm - 1]} ${sd} – ${MONTHS[em - 1]} ${ed}, ${sy}`;
  return `${MONTHS[sm - 1]} ${sd}, ${sy} – ${MONTHS[em - 1]} ${ed}, ${ey}`;
}

export function facilityLabel(facility: string, context: AssistantDashboardData | undefined): string {
  if (facility === "all") return "All facilities";
  const list = Array.isArray(context?.facilities) ? (context.facilities as { id?: unknown; name?: unknown }[]) : [];
  const match = list.find((f) => f && f.id === facility);
  return typeof match?.name === "string" && match.name ? match.name : facility;
}

export function lookupLabel(facility: string, start: string, end: string, context: AssistantDashboardData | undefined): string {
  return `Looking up ${facilityLabel(facility, context)} · ${formatRange(start, end)}…`;
}

export function createdLabel(fileName: string): string {
  return `Created ${fileName}`;
}

/** A finished step drops its trailing "…" ("Looking up Ardmore · Aug 1 – 31, 2026"). */
export function settledLabel(label: string, running: boolean): string {
  return running ? label : label.replace(/…$/, "");
}
