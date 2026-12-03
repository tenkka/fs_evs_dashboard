"use client";

import { useMemo } from "react";
import { useFacilityUsers } from "./firestoreUsers";
import { useAllShifts, shiftDurationMinutes } from "./shifts";
import { useSpendingEntries } from "./weeklySpending";
import { useActualLaborCostSeries } from "./budgetActuals";
import { currentWeekDates, toDateKey } from "./timeFormat";
import { roleLabels } from "./auth";
import { type PeriodType, type DateRangeKeys, periodsInRange, clampToRecentBuckets } from "./periods";

export type DashboardMetrics = {
  ranges: DateRangeKeys[];
  truncated: boolean;
  totalStaff: number;
  roleData: { role: string; count: number }[];
  shiftsThisWeek: number;
  laborData: { day: string; hours: number }[];
  currentSpend: number;
  spendDelta: number | undefined;
  currentLaborCost: number | null;
  laborCostDelta: number | undefined;
  laborCostLoading: boolean;
  laborCostError: string | null;
  loading: boolean;
  error: string | null;
};

/**
 * Staffing, spend, and UKG labor cost for a facility scope and date-range breakdown — the
 * Overview page's own numbers. Shared between the Overview page (which lets the viewer pick
 * periodType/range interactively) and the Dashboard Assistant page (which just wants a sensible
 * default to ground answers in, since its own tool can fetch any other facility/period on demand).
 */
export function useDashboardMetrics(
  facilityScope: string,
  periodType: PeriodType,
  range: { start: Date; end: Date }
): DashboardMetrics {
  const { users, error: usersError } = useFacilityUsers(facilityScope);
  const { shifts, error: shiftsError } = useAllShifts();
  const { entries: spendingEntries, error: spendingError } = useSpendingEntries(facilityScope);

  // Admins aren't part of the schedulable/working roster shown here.
  const staff = useMemo(() => (users ?? []).filter((u) => u.role === "employee" || u.role === "manager"), [users]);
  const staffIds = useMemo(() => new Set(staff.map((u) => u.id)), [staff]);
  const scopedShifts = useMemo(() => (shifts ?? []).filter((s) => staffIds.has(s.uid)), [shifts, staffIds]);
  const week = useMemo(() => currentWeekDates(), []);

  const { ranges, truncated } = useMemo(
    () => clampToRecentBuckets(periodsInRange(periodType, range.start, range.end)),
    [periodType, range]
  );

  const { series: laborCostSeries, loading: laborCostLoading, error: laborCostError } = useActualLaborCostSeries(
    facilityScope,
    ranges,
    true
  );

  // Total spend per trailing period instance, for the "this period vs. last period" delta.
  const spendSeries = useMemo(() => {
    return ranges.map((r) => {
      const total = (spendingEntries ?? [])
        .filter((e) => {
          const key = toDateKey(e.createdAt);
          return key >= r.start && key <= r.end;
        })
        .reduce((sum, e) => sum + e.amount, 0);
      return Math.round(total * 100) / 100;
    });
  }, [spendingEntries, ranges]);

  const currentSpend = spendSeries[spendSeries.length - 1] ?? 0;
  const previousSpend = spendSeries[spendSeries.length - 2];
  const spendDelta = previousSpend === undefined ? undefined : Math.round(currentSpend - previousSpend);

  const currentLaborCost = laborCostSeries?.[laborCostSeries.length - 1]?.value ?? null;
  const previousLaborCost = laborCostSeries?.[laborCostSeries.length - 2]?.value;
  const laborCostDelta =
    currentLaborCost === null || previousLaborCost === undefined ? undefined : Math.round(currentLaborCost - previousLaborCost);

  const laborData = useMemo(
    () =>
      ranges.map((r) => {
        const minutes = scopedShifts
          .filter((s) => s.date >= r.start && s.date <= r.end)
          .reduce((sum, s) => sum + shiftDurationMinutes(s.start, s.end), 0);
        return { day: r.axisLabel, hours: Math.round((minutes / 60) * 10) / 10 };
      }),
    [scopedShifts, ranges]
  );

  const roleData = useMemo(
    () => [
      { role: roleLabels.employee, count: staff.filter((u) => u.role === "employee").length },
      { role: roleLabels.manager, count: staff.filter((u) => u.role === "manager").length },
    ],
    [staff]
  );

  const totalStaff = staff.length;
  const weekDateKeys = useMemo(() => new Set(week.map((d) => d.date)), [week]);
  const shiftsThisWeek = useMemo(() => scopedShifts.filter((s) => weekDateKeys.has(s.date)).length, [scopedShifts, weekDateKeys]);

  const error = usersError ?? shiftsError ?? spendingError;
  const loading = !error && (users === null || shifts === null || spendingEntries === null);

  return {
    ranges,
    truncated,
    totalStaff,
    roleData,
    shiftsThisWeek,
    laborData,
    currentSpend,
    spendDelta,
    currentLaborCost,
    laborCostDelta,
    laborCostLoading,
    laborCostError,
    loading,
    error,
  };
}
