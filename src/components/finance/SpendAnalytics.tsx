"use client";

import { useMemo, useState } from "react";
import { DollarSign, UtensilsCrossed, SprayCan, Receipt } from "lucide-react";
import clsx from "clsx";
import { useSpendingEntries, COMMON_PLATFORMS, type SpendingEntry } from "@/lib/weeklySpending";
import { useFacilityDocs } from "@/lib/firestoreFacilities";
import { PERIOD_TYPES, type PeriodType, periodsInRange, defaultRangeFor, clampToRecentBuckets } from "@/lib/periods";
import { StatTile } from "@/components/ui/StatTile";
import { SpendTrendChart, type SpendTrendMode } from "@/components/charts/SpendTrendChart";
import { SpendByCategoryChart } from "@/components/charts/SpendByCategoryChart";
import { DateRangePicker } from "@/components/ui/DateRangePicker";
import { toDateKey } from "@/lib/timeFormat";

const trendModes: { label: string; value: SpendTrendMode }[] = [
  { label: "Total", value: "total" },
  { label: "FS / EVS", value: "department" },
];

function formatCurrency(amount: number): string {
  return amount.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

// Colors are assigned once per entity, in a fixed order, so a bar's color never
// shifts just because the current filter changes which entities are present.
const CATEGORY_COLOR_RAMP = [
  "var(--series-1)",
  "var(--series-2)",
  "var(--series-3)",
  "var(--series-4)",
  "var(--series-5)",
  "var(--series-6)",
  "var(--series-7)",
  "var(--series-8)",
];

function colorFor(name: string, fixedOrder: string[]): string {
  const i = fixedOrder.indexOf(name);
  return CATEGORY_COLOR_RAMP[i >= 0 ? i % CATEGORY_COLOR_RAMP.length : CATEGORY_COLOR_RAMP.length - 1];
}

function sumInRange(entries: SpendingEntry[], start: string, end: string): SpendingEntry[] {
  return entries.filter((e) => {
    const key = toDateKey(e.createdAt);
    return key >= start && key <= end;
  });
}

export function SpendAnalytics({ facilityScope }: { facilityScope: string }) {
  const { entries: allEntries } = useSpendingEntries(facilityScope);
  const facilityDocs = useFacilityDocs();
  const [trendMode, setTrendMode] = useState<SpendTrendMode>("department");
  const [periodType, setPeriodType] = useState<PeriodType>("weekly");
  const [range, setRange] = useState(defaultRangeFor("weekly"));

  const rawRanges = periodsInRange(periodType, range.start, range.end);
  const { ranges, truncated } = clampToRecentBuckets(rawRanges);

  const trendData = useMemo(() => {
    return ranges.map((r) => {
      const inPeriod = sumInRange(allEntries ?? [], r.start, r.end);
      const FS = Math.round(inPeriod.filter((e) => e.department === "FS").reduce((sum, e) => sum + e.amount, 0) * 100) / 100;
      const EVS = Math.round(inPeriod.filter((e) => e.department === "EVS").reduce((sum, e) => sum + e.amount, 0) * 100) / 100;
      return { period: r.axisLabel, FS, EVS, total: Math.round((FS + EVS) * 100) / 100 };
    });
  }, [allEntries, ranges]);

  // Breakdown charts (platform, facility) and stat tiles total the whole selected range — the
  // trend above is what shows the breakdown within it.
  const rangeEntries = useMemo(
    () => sumInRange(allEntries ?? [], toDateKey(range.start), toDateKey(range.end)),
    [allEntries, range]
  );

  const platformData = useMemo(() => {
    if (rangeEntries.length === 0) return [];
    const totals = new Map<string, number>();
    for (const e of rangeEntries) {
      totals.set(e.platform, (totals.get(e.platform) ?? 0) + e.amount);
    }
    return Array.from(totals.entries())
      .map(([name, amount]) => ({ name, amount: Math.round(amount * 100) / 100, color: colorFor(name, COMMON_PLATFORMS) }))
      .sort((a, b) => b.amount - a.amount);
  }, [rangeEntries]);

  const facilityOrder = useMemo(
    () => Object.values(facilityDocs ?? {}).map((f) => f.id).sort((a, b) => (facilityDocs?.[a]?.name ?? a).localeCompare(facilityDocs?.[b]?.name ?? b)),
    [facilityDocs]
  );

  const facilityData = useMemo(() => {
    if (rangeEntries.length === 0 || facilityScope !== "all") return [];
    const totals = new Map<string, number>();
    for (const e of rangeEntries) {
      totals.set(e.facility, (totals.get(e.facility) ?? 0) + e.amount);
    }
    return Array.from(totals.entries())
      .map(([id, amount]) => ({
        name: facilityDocs?.[id]?.name ?? id,
        amount: Math.round(amount * 100) / 100,
        color: colorFor(id, facilityOrder),
      }))
      .sort((a, b) => b.amount - a.amount);
  }, [rangeEntries, facilityDocs, facilityOrder, facilityScope]);

  if (!allEntries || allEntries.length === 0) return null;

  const periodTotal = rangeEntries.reduce((sum, e) => sum + e.amount, 0);
  const fsTotal = rangeEntries.filter((e) => e.department === "FS").reduce((sum, e) => sum + e.amount, 0);
  const evsTotal = rangeEntries.filter((e) => e.department === "EVS").reduce((sum, e) => sum + e.amount, 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-medium text-text-primary">Spending Analytics</h2>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex gap-1 rounded-md border border-border-hairline p-1">
            {PERIOD_TYPES.map((p) => (
              <button
                key={p.value}
                onClick={() => setPeriodType(p.value)}
                className={clsx(
                  "rounded px-2.5 py-1 text-xs font-medium transition-colors",
                  periodType === p.value ? "bg-series-1 text-white" : "text-text-secondary hover:bg-surface-2"
                )}
              >
                {p.label}
              </button>
            ))}
          </div>
          <DateRangePicker start={range.start} end={range.end} onChange={setRange} />
        </div>
      </div>

      <p className="text-xs text-text-muted">
        {ranges.length} {PERIOD_TYPES.find((p) => p.value === periodType)!.label.toLowerCase()} period{ranges.length === 1 ? "" : "s"}
        {truncated ? ` (showing the most recent ${ranges.length} — narrow the range or pick a coarser breakdown to see more)` : ""}
      </p>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="Total" value={formatCurrency(periodTotal)} icon={DollarSign} />
        <StatTile label="Food Service" value={formatCurrency(fsTotal)} icon={UtensilsCrossed} />
        <StatTile label="Environmental Services" value={formatCurrency(evsTotal)} icon={SprayCan} />
        <StatTile label="Logged Entries" value={String(rangeEntries.length)} icon={Receipt} />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="rounded-lg border border-border-hairline bg-surface-1 p-4 lg:col-span-2">
          <div className="mb-1 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-medium text-text-primary">Spend by {PERIOD_TYPES.find((p) => p.value === periodType)!.label.toLowerCase()}</h2>
              <p className="text-xs text-text-muted">
                {trendMode === "total" ? "Combined total" : "Food Service vs. Environmental Services"}, per period
              </p>
            </div>
            <div className="flex gap-1 rounded-md border border-border-hairline p-1">
              {trendModes.map((m) => (
                <button
                  key={m.value}
                  onClick={() => setTrendMode(m.value)}
                  className={clsx(
                    "rounded px-2.5 py-1 text-xs font-medium transition-colors",
                    trendMode === m.value ? "bg-series-1 text-white" : "text-text-secondary hover:bg-surface-2"
                  )}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>
          <SpendTrendChart data={trendData} mode={trendMode} />
        </div>

        <div className="rounded-lg border border-border-hairline bg-surface-1 p-4">
          <div className="mb-1">
            <h2 className="text-sm font-medium text-text-primary">Spend by platform</h2>
            <p className="text-xs text-text-muted">Across the selected range</p>
          </div>
          <SpendByCategoryChart data={platformData} />
        </div>
      </div>

      {facilityData.length > 0 && (
        <div className="rounded-lg border border-border-hairline bg-surface-1 p-4">
          <div className="mb-1">
            <h2 className="text-sm font-medium text-text-primary">Spend by facility</h2>
            <p className="text-xs text-text-muted">Across the selected range, all facilities</p>
          </div>
          <SpendByCategoryChart data={facilityData} />
        </div>
      )}
    </div>
  );
}
