import { z } from "zod";

// Validates generate_file tool input. Used by the browser (before running the tool — eager input
// streaming can deliver a truncated input) and again by /api/files/render (never trust the browser).

// Strip the extension FIRST, then sanitize, then fall back, so ".pdf" or "..." never becomes an empty name.
const filename = z
  .string()
  .max(200)
  .transform(
    (s) =>
      s
        .trim()
        .replace(/\.(pdf|docx|xlsx)$/i, "")
        .replace(/[^A-Za-z0-9 ._-]/g, "_")
        .replace(/^[.\s]+|[.\s]+$/g, "")
        .slice(0, 80) || "Report"
  );
const column = z.object({
  header: z.string().min(1).max(60),
  format: z.enum(["text", "number", "currency", "percent", "date"]).default("text"),
});
const sheet = z.object({
  name: z
    .string()
    .min(1)
    .max(31)
    .transform((s) => s.replace(/[\\/?*[\]:]/g, "_")),
  columns: z.array(column).min(1).max(50),
  rows: z.array(z.array(z.union([z.string(), z.number(), z.null()]))).max(20_000),
});

export const generateFileInput = z.discriminatedUnion("format", [
  z.object({ format: z.literal("pdf"), filename, title: z.string().min(1).max(120), html: z.string().min(1).max(300_000) }),
  z.object({ format: z.literal("docx"), filename, title: z.string().min(1).max(120), html: z.string().min(1).max(300_000) }),
  z.object({ format: z.literal("xlsx"), filename, title: z.string().min(1).max(120), sheets: z.array(sheet).min(1).max(10) }),
]);
export type GenerateFileInput = z.infer<typeof generateFileInput>;

/** After parsing: every sheet row is padded with null / cut to exactly columns.length cells. */
export function normalizeGenerateFileInput(input: GenerateFileInput): GenerateFileInput {
  if (input.format !== "xlsx") return input;
  return {
    ...input,
    sheets: input.sheets.map((s) => ({
      ...s,
      rows: s.rows.map((r) =>
        r.length >= s.columns.length ? r.slice(0, s.columns.length) : [...r, ...Array(s.columns.length - r.length).fill(null)]
      ),
    })),
  };
}

/** Parses and normalizes; returns the zod result shape so callers can report issues. */
export function parseGenerateFileInput(
  raw: unknown
): { success: true; data: GenerateFileInput } | { success: false; issues: string } {
  const parsed = generateFileInput.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
    return { success: false, issues: issues.slice(0, 500) };
  }
  return { success: true, data: normalizeGenerateFileInput(parsed.data) };
}

export const GENERATED_CONTENT_TYPES = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
} as const;
