"use client";

import { useState } from "react";
import clsx from "clsx";
import { Loader2, TriangleAlert, Banknote } from "lucide-react";
import { useActualLaborCostSeries, type DateRangeKeys } from "@/lib/budgetActuals";
import { PERIOD_TYPES, type PeriodType, periodsInRange, defaultRangeFor, clampToRecentBuckets } from "@/lib/periods";
import { StatTile } from "@/components/ui/StatTile";
import { LaborCostTrendChart } from "@/components/charts/LaborCostTrendChart";
import { BudgetBarDetail } from "@/components/budget/BudgetBarDetail";
import { DateRangePicker } from "@/components/ui/DateRangePicker";

function formatMoney(amount: number): string {
  return amount.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/** Actual labor cost — gross pay pulled live from UKG payrolls, not logged/self-reported data. Broken down weekly/monthly/quarterly/yearly across a viewer-picked date range. */
export function LaborCostAnalytics({ facilityScope }: { facilityScope: string }) {
  const [periodType, setPeriodType] = useState<PeriodType>("monthly");
  const [range, setRange] = useState(defaultRangeFor("monthly"));
  const [detailRange, setDetailRange] = useState<DateRangeKeys | null>(null);

  const rawRanges = periodsInRange(periodType, range.start, range.end);
  const { ranges, truncated } = clampToRecentBuckets(rawRanges);

  const { series, loading, error } = useActualLaborCostSeries(facilityScope, ranges, true);

  const total = series?.reduce((sum, p) => sum + p.value, 0) ?? null;
  const chartData = ranges.map((r, i) => ({ name: r.axisLabel, value: series?.[i]?.value ?? 0 }));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-medium text-text-primary">Labor Cost</h2>
          <p className="text-xs text-text-muted">Gross pay from UKG payrolls — not logged spending</p>
        </div>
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

      <StatTile label="Total Labor Cost" value={total === null ? "—" : formatMoney(total)} icon={Banknote} />

      <div className="rounded-lg border border-border-hairline bg-surface-1 p-4">
        {error ? (
          <div className="flex flex-col items-center gap-2 py-16 text-center">
            <TriangleAlert className="h-6 w-6 text-[#8a5a00]" />
            <p className="text-sm font-medium text-text-primary">Couldn&apos;t load labor cost from UKG</p>
            <p className="max-w-sm text-sm text-text-muted">{error}</p>
          </div>
        ) : loading || !series ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-5 w-5 animate-spin text-text-muted" />
          </div>
        ) : (
          <LaborCostTrendChart data={chartData} onBarClick={(i) => setDetailRange(ranges[i])} />
        )}
      </div>

      {detailRange && (
        <BudgetBarDetail
          key={detailRange.start}
          facility={facilityScope}
          section="labor"
          range={detailRange}
          onClose={() => setDetailRange(null)}
        />
      )}
    </div>
  );
}
