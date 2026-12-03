"use client";

import { useState } from "react";
import clsx from "clsx";
import { Users, DollarSign, Banknote, CalendarClock, TriangleAlert, Loader2 } from "lucide-react";
import { Header } from "@/components/layout/Header";
import { RequireRole } from "@/components/auth/RequireRole";
import { StatTile } from "@/components/ui/StatTile";
import { LaborHoursChart } from "@/components/charts/LaborHoursChart";
import { StaffByRoleChart } from "@/components/charts/StaffByRoleChart";
import { useAuthedUser } from "@/lib/UserContext";
import { facilityScopeName } from "@/lib/facilities";
import { PERIOD_TYPES, type PeriodType, defaultRangeFor } from "@/lib/periods";
import { DateRangePicker } from "@/components/ui/DateRangePicker";
import { useDashboardMetrics } from "@/lib/dashboardSnapshot";

function formatMoney(amount: number): string {
  return amount.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}

export default function OverviewPage() {
  const { facilityScope } = useAuthedUser();

  const [periodType, setPeriodType] = useState<PeriodType>("weekly");
  const [range, setRange] = useState(defaultRangeFor("weekly"));

  const {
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
  } = useDashboardMetrics(facilityScope, periodType, range);

  return (
    <>
      <Header title="Overview" description={`Today at a glance — ${facilityScopeName(facilityScope)}`} />

      <RequireRole roles={["manager", "admin"]}>
        <main className="flex-1 space-y-6 p-5">
          {error ? (
            <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border-hairline bg-surface-1 px-6 py-16 text-center">
              <TriangleAlert className="h-6 w-6 text-[#8a5a00]" />
              <p className="text-sm font-medium text-text-primary">Couldn&apos;t load the dashboard</p>
              <p className="max-w-sm text-sm text-text-muted">
                {error === "permission-denied"
                  ? "Firestore denied reading the users, shifts, or spending collection. Make sure each allows read access to signed-in users."
                  : `Error: ${error}`}
              </p>
            </div>
          ) : loading ? (
            <div className="flex items-center justify-center rounded-lg border border-border-hairline bg-surface-1 px-6 py-16">
              <Loader2 className="h-5 w-5 animate-spin text-text-muted" />
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <StatTile label="Total Staff" value={String(totalStaff)} icon={Users} />
                <StatTile
                  label={`Spend — ${ranges[ranges.length - 1]?.label ?? "this period"}`}
                  value={formatMoney(currentSpend)}
                  icon={DollarSign}
                  delta={spendDelta}
                  deltaLabel="vs. last period"
                  goodDirection="down"
                />
                <StatTile
                  label={`Labor Cost — ${ranges[ranges.length - 1]?.label ?? "this period"}`}
                  value={laborCostError ? "—" : laborCostLoading || currentLaborCost === null ? "…" : formatMoney(currentLaborCost)}
                  icon={Banknote}
                  delta={laborCostError ? undefined : laborCostDelta}
                  deltaLabel="vs. last period"
                  goodDirection="down"
                />
                <StatTile label="Shifts This Week" value={String(shiftsThisWeek)} icon={CalendarClock} />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-sm font-medium text-text-primary">Trends</h2>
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

              {truncated && (
                <p className="text-xs text-text-muted">
                  Showing the most recent {ranges.length} periods — narrow the range or pick a coarser breakdown to see more.
                </p>
              )}

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                <div className="rounded-lg border border-border-hairline bg-surface-1 p-4 lg:col-span-2">
                  <div className="mb-1">
                    <h2 className="text-sm font-medium text-text-primary">Scheduled labor hours</h2>
                    <p className="text-xs text-text-muted">Planned hours from the schedule, per {periodType.replace("ly", "")}</p>
                  </div>
                  <LaborHoursChart data={laborData} />
                </div>

                <div className="rounded-lg border border-border-hairline bg-surface-1 p-4">
                  <div className="mb-1">
                    <h2 className="text-sm font-medium text-text-primary">Staff by role</h2>
                    <p className="text-xs text-text-muted">Headcount, {facilityScopeName(facilityScope)}</p>
                  </div>
                  <StaffByRoleChart data={roleData} />
                </div>
              </div>
            </>
          )}
        </main>
      </RequireRole>
    </>
  );
}
