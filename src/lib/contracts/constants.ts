export const CONTRACT_MAX_BYTES = 20 * 1024 * 1024;
export const BULK_MAX_FILES = 50;
export const QUEUE_CONCURRENCY = 2;
export const LEASE_MINUTES = 10;
export const LEASE_CHECK_SECONDS = 30;
export const ALERT_MONTHS = 6;
/** Steve: also surface a three-month milestone inside the six-month window. */
export const ALERT_SOON_MONTHS = 3;
/** Steve: start the one-month action window (~35 days to make changes). */
export const ALERT_ONE_MONTH_DAYS = 35;
/** Steve: at ~30 days the UI turns red / urgent. */
export const ALERT_CRITICAL_DAYS = 30;
export const LEGACY_YEARS = 3; // Provisional until confirmed with Jim.
export const CONVERTED_PDF_MAX_BYTES = 4 * 1024 * 1024;
export const MIN_CONVERTED_TEXT_CHARS = 500;
export const CONTENT_TYPES = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
} as const;
export const ACCEPT = ".pdf,.docx";
