"use client";

import { useEffect, useMemo, useState } from "react";
import { toDateKey } from "./timeFormat";
import { useSpendingEntries } from "./weeklySpending";
import { useFacilityUsers } from "./firestoreUsers";
import { periodSeriesRanges, SERIES_LENGTH, type DateRangeKeys } from "./periods";

export { periodSeriesRanges, SERIES_LENGTH };
export type { DateRangeKeys };

export type LaborBreakdownEntry = {
  employeeCode: string;
  employeeName: string;
  payrollId: string;
  payrollName: string;
  payDate: string;
  periodStart: string;
  periodEnd: string;
  grossPay: number;
};

export type HoursBreakdownEntry = { employeeCode: string; employeeName: string; totalMinutes: number };

/** On-demand per-employee/per-payroll detail behind one Labor total — fetched only when a UI asks to drill into a specific bar/point. */
export async function fetchLaborCostBreakdown(codes: string[], start: string, end: string): Promise<LaborBreakdownEntry[]> {
  if (codes.length === 0) return [];
  const res = await fetch(`/api/ukg/labor-cost?codes=${encodeURIComponent(codes.join(","))}&start=${start}&end=${end}`);
  const data = (await res.json()) as { breakdown?: LaborBreakdownEntry[]; error?: string };
  if (!res.ok) throw new Error(data.error ?? "Something went wrong.");
  return data.breakdown ?? [];
}

/** On-demand per-employee detail behind one Hours total — fetched only when a UI asks to drill into a specific bar/point. */
export async function fetchHoursBreakdown(codes: string[], start: string, end: string): Promise<HoursBreakdownEntry[]> {
  if (codes.length === 0) return [];
  const res = await fetch(`/api/ukg/hours?codes=${encodeURIComponent(codes.join(","))}&start=${start}&end=${end}`);
  const data = (await res.json()) as { breakdown?: HoursBreakdownEntry[]; error?: string };
  if (!res.ok) throw new Error(data.error ?? "Something went wrong.");
  return data.breakdown ?? [];
}

/** Runs async work over items with at most `limit` in flight at once. */
async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function sumMoneyInRange(entries: { createdAt: Date; amount: number }[], start: string, end: string): number {
  const total = entries
    .filter((e) => {
      const key = toDateKey(e.createdAt);
      return key >= start && key <= end;
    })
    .reduce((sum, e) => sum + e.amount, 0);
  return Math.round(total * 100) / 100;
}

export type SeriesPoint = { value: number; label: string; axisLabel: string };

function rangesKeyOf(ranges: DateRangeKeys[]): string {
  return ranges.map((r) => `${r.start}:${r.end}`).join(",");
}

/** Actual money spent per bucket of a caller-supplied date-range breakdown — no network call, derived client-side. */
export function useActualMoneySeries(facility: string, ranges: DateRangeKeys[]): SeriesPoint[] | null {
  const { entries } = useSpendingEntries(facility);
  const rangeKey = rangesKeyOf(ranges);
  return useMemo(() => {
    if (!entries) return null;
    return ranges.map((range) => ({
      value: sumMoneyInRange(entries, range.start, range.end),
      label: range.label,
      axisLabel: range.axisLabel,
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- rangeKey captures what `ranges` would otherwise unstably re-trigger on
  }, [entries, rangeKey]);
}

function facilityEmployeeCodes(users: { employeeId?: string | null }[] | null): string[] {
  return (users ?? []).filter((u) => u.employeeId).map((u) => u.employeeId as string);
}

/** Actual hours worked per bucket of a caller-supplied date-range breakdown — one `/api/ukg/hours` call per bucket. */
export function useActualHoursSeries(
  facility: string,
  ranges: DateRangeKeys[],
  enabled: boolean
): { series: SeriesPoint[] | null; loading: boolean; error: string | null } {
  const { users, error: usersError } = useFacilityUsers(facility);
  const [series, setSeries] = useState<SeriesPoint[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const rangeKey = rangesKeyOf(ranges);

  useEffect(() => {
    if (!enabled || !users) return;
    let cancelled = false;

    Promise.resolve().then(() => {
      if (!cancelled) {
        setLoading(true);
        setFetchError(null);
      }
    });

    const codes = facilityEmployeeCodes(users);

    (codes.length === 0
      ? Promise.resolve(ranges.map(() => 0))
      : mapWithConcurrency(ranges, 4, async (range) => {
          const res = await fetch(`/api/ukg/hours?codes=${encodeURIComponent(codes.join(","))}&start=${range.start}&end=${range.end}`);
          const data = (await res.json()) as { totalMinutes?: number; error?: string };
          if (!res.ok) throw new Error(data.error ?? "Something went wrong.");
          return Math.round(((data.totalMinutes ?? 0) / 60) * 10) / 10;
        })
    )
      .then((values) => {
        if (cancelled) return;
        setSeries(ranges.map((r, i) => ({ value: values[i], label: r.label, axisLabel: r.axisLabel })));
      })
      .catch((err) => {
        if (!cancelled) setFetchError(err instanceof Error ? err.message : "Couldn't reach the server.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- rangeKey captures what `ranges` would otherwise unstably re-trigger on
  }, [enabled, users, rangeKey]);

  return { series, loading, error: usersError ?? fetchError };
}

/** Actual labor cost per bucket of a caller-supplied date-range breakdown — one `/api/ukg/labor-cost` call per bucket. */
export function useActualLaborCostSeries(
  facility: string,
  ranges: DateRangeKeys[],
  enabled: boolean
): { series: SeriesPoint[] | null; loading: boolean; error: string | null } {
  const { users, error: usersError } = useFacilityUsers(facility);
  const [series, setSeries] = useState<SeriesPoint[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const rangeKey = rangesKeyOf(ranges);

  useEffect(() => {
    if (!enabled || !users) return;
    let cancelled = false;

    Promise.resolve().then(() => {
      if (!cancelled) {
        setLoading(true);
        setFetchError(null);
      }
    });

    const codes = facilityEmployeeCodes(users);

    (codes.length === 0
      ? Promise.resolve(ranges.map(() => 0))
      // Low concurrency here — each range's request already fans out into many UKG calls
      // server-side (one per employee per overlapping payroll), so firing several ranges at
      // once multiplies that fan-out and is what was tripping UKG's rate limiter.
      : mapWithConcurrency(ranges, 2, async (range) => {
          const res = await fetch(`/api/ukg/labor-cost?codes=${encodeURIComponent(codes.join(","))}&start=${range.start}&end=${range.end}`);
          const data = (await res.json()) as { laborCost?: number; error?: string };
          if (!res.ok) throw new Error(data.error ?? "Something went wrong.");
          return data.laborCost ?? 0;
        })
    )
      .then((values) => {
        if (cancelled) return;
        setSeries(ranges.map((r, i) => ({ value: values[i], label: r.label, axisLabel: r.axisLabel })));
      })
      .catch((err) => {
        if (!cancelled) setFetchError(err instanceof Error ? err.message : "Couldn't reach the server.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- rangeKey captures what `ranges` would otherwise unstably re-trigger on
  }, [enabled, users, rangeKey]);

  return { series, loading, error: usersError ?? fetchError };
}
