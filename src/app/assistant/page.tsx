"use client";

import { useMemo } from "react";
import { Header } from "@/components/layout/Header";
import { useAuthedUser } from "@/lib/UserContext";
import { facilityScopeName } from "@/lib/facilities";
import { useFacilityDocs } from "@/lib/firestoreFacilities";
import { useDashboardMetrics } from "@/lib/dashboardSnapshot";
import { defaultRangeFor } from "@/lib/periods";
import { AssistantWidget, type AssistantDashboardData } from "@/components/assistant/AssistantWidget";

const PERIOD_TYPE = "weekly" as const;
const DEFAULT_RANGE = defaultRangeFor(PERIOD_TYPE);

export default function AssistantPage() {
  const { persona, facilityScope } = useAuthedUser();
  const facilityDocs = useFacilityDocs();
  // Spend/labor cost are restricted to the Finance/Budget pages by role elsewhere in the app —
  // only compute and hand over that snapshot for the roles that can already see it there.
  const canSeeFinancials = persona.role === "manager" || persona.role === "admin";

  const metrics = useDashboardMetrics(facilityScope, PERIOD_TYPE, DEFAULT_RANGE);

  const data: AssistantDashboardData | undefined = useMemo(() => {
    if (!canSeeFinancials) return undefined;
    return {
      facilityScope: facilityScopeName(facilityScope),
      facilities: Object.values(facilityDocs ?? {}).map((f) => ({ id: f.id, name: f.name })),
      periodType: PERIOD_TYPE,
      periodLabel: metrics.ranges[metrics.ranges.length - 1]?.label ?? null,
      totalStaff: metrics.totalStaff,
      staffByRole: metrics.roleData,
      shiftsThisWeek: metrics.shiftsThisWeek,
      spend: { amount: metrics.currentSpend, deltaVsLastPeriod: metrics.spendDelta ?? null },
      laborCost: metrics.laborCostError
        ? { error: `Couldn't load from UKG: ${metrics.laborCostError}` }
        : { amount: metrics.currentLaborCost, deltaVsLastPeriod: metrics.laborCostDelta ?? null },
      scheduledHoursByPeriod: metrics.laborData,
    };
  }, [canSeeFinancials, facilityScope, facilityDocs, metrics]);

  return (
    <>
      <Header title="Dashboard Assistant" description="Ask about this dashboard or the company's FS & EVS operations" />
      <main className="flex-1 p-5">
        <AssistantWidget data={data} />
      </main>
    </>
  );
}
