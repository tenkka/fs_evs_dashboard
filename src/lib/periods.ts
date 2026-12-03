// Generic period/date-range math shared by every trend chart in the app (Budget, Finance,
// the Overview dashboard, KPI form analytics) — picking a period type (weekly/monthly/
// quarterly/yearly), a specific instance of it, and the trailing series of instances leading
// up to it. Lives here (not under a specific feature) because it has no feature-specific
// dependency and is consumed well outside Budget, where it originated.
import { toDateKey, currentWeekDates } from "./timeFormat";

export type PeriodType = "weekly" | "monthly" | "quarterly" | "yearly";

export const PERIOD_TYPES: { label: string; value: PeriodType }[] = [
  { label: "Weekly", value: "weekly" },
  { label: "Monthly", value: "monthly" },
  { label: "Quarterly", value: "quarterly" },
  { label: "Yearly", value: "yearly" },
];

export type DateRangeKeys = { start: string; end: string; label: string; axisLabel: string };

/** The calendar-aligned date range for the instance of a period type that contains `reference`. */
export function periodDateRange(period: PeriodType, reference: Date = new Date()): DateRangeKeys {
  if (period === "weekly") {
    const week = currentWeekDates(reference);
    return {
      start: week[0].date,
      end: week[6].date,
      label: `Week of ${week[0].dateLabel} – ${week[6].dateLabel}`,
      axisLabel: week[0].dateLabel,
    };
  }
  if (period === "monthly") {
    const start = new Date(reference.getFullYear(), reference.getMonth(), 1);
    const end = new Date(reference.getFullYear(), reference.getMonth() + 1, 0);
    return {
      start: toDateKey(start),
      end: toDateKey(end),
      label: start.toLocaleDateString("en-US", { month: "long", year: "numeric" }),
      axisLabel: start.toLocaleDateString("en-US", { month: "short" }),
    };
  }
  if (period === "quarterly") {
    const quarter = Math.floor(reference.getMonth() / 3);
    const start = new Date(reference.getFullYear(), quarter * 3, 1);
    const end = new Date(reference.getFullYear(), quarter * 3 + 3, 0);
    return {
      start: toDateKey(start),
      end: toDateKey(end),
      label: `Q${quarter + 1} ${reference.getFullYear()}`,
      axisLabel: `Q${quarter + 1} '${String(reference.getFullYear()).slice(-2)}`,
    };
  }
  const start = new Date(reference.getFullYear(), 0, 1);
  const end = new Date(reference.getFullYear(), 11, 31);
  return { start: toDateKey(start), end: toDateKey(end), label: String(reference.getFullYear()), axisLabel: String(reference.getFullYear()) };
}

/** A date `count` whole periods away from `reference` (negative = earlier) — day-of-month-safe. */
export function shiftByPeriods(period: PeriodType, reference: Date, count: number): Date {
  if (period === "weekly") {
    const d = new Date(reference);
    d.setDate(d.getDate() + count * 7);
    return d;
  }
  if (period === "monthly") return new Date(reference.getFullYear(), reference.getMonth() + count, 1);
  if (period === "quarterly") return new Date(reference.getFullYear(), reference.getMonth() + count * 3, 1);
  return new Date(reference.getFullYear() + count, 0, 1);
}

/** How many trailing instances of each period type a trend curve plots by default. */
export const SERIES_LENGTH: Record<PeriodType, number> = { weekly: 8, monthly: 6, quarterly: 4, yearly: 3 };

/** The date ranges for the trailing `count` instances of a period type, oldest first, ending with the current one. */
export function periodSeriesRanges(period: PeriodType, count: number, reference: Date = new Date()): DateRangeKeys[] {
  return Array.from({ length: count }, (_, i) => periodDateRange(period, shiftByPeriods(period, reference, i - (count - 1))));
}

/** Every instance of a period type that overlaps [start, end], oldest first — the bucketing for an explicit, user-picked date range. */
export function periodsInRange(period: PeriodType, start: Date, end: Date): DateRangeKeys[] {
  const ranges: DateRangeKeys[] = [];
  let reference = start;
  let guard = 0;
  while (guard < 1000) {
    const range = periodDateRange(period, reference);
    if (new Date(`${range.start}T00:00:00`) > end) break;
    ranges.push(range);
    reference = shiftByPeriods(period, reference, 1);
    guard++;
  }
  return ranges;
}

/** A sensible default [start, end] for a period type's picker — `SERIES_LENGTH[period]` trailing instances, ending today. */
export function defaultRangeFor(period: PeriodType, end: Date = new Date()): { start: Date; end: Date } {
  return { start: shiftByPeriods(period, end, -(SERIES_LENGTH[period] - 1)), end };
}

/**
 * The most buckets a trend chart will plot in one go. A wide span with a fine breakdown (e.g.
 * weekly buckets over several years) can otherwise balloon into hundreds of buckets — each a
 * separate network call for charts backed by UKG — so callers clamp to the most recent
 * `MAX_TREND_BUCKETS` and should tell the viewer when that clamp kicked in.
 */
export const MAX_TREND_BUCKETS = 60;

/** `ranges`, clamped to its most recent `MAX_TREND_BUCKETS` entries — and whether it had to clamp. */
export function clampToRecentBuckets(ranges: DateRangeKeys[]): { ranges: DateRangeKeys[]; truncated: boolean } {
  if (ranges.length <= MAX_TREND_BUCKETS) return { ranges, truncated: false };
  return { ranges: ranges.slice(-MAX_TREND_BUCKETS), truncated: true };
}
