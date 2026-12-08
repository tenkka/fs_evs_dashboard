"use client";

import { useEffect, useMemo, useRef } from "react";
import { useAuthedUser } from "@/lib/UserContext";
import { facilityScopeName } from "@/lib/facilities";
import { useFacilityDocs } from "@/lib/firestoreFacilities";
import { useDashboardMetrics } from "@/lib/dashboardSnapshot";
import { defaultRangeFor } from "@/lib/periods";
import type { AssistantDashboardData } from "@/lib/assistant/types";

const PERIOD_TYPE = "weekly" as const;
const DEFAULT_RANGE = defaultRangeFor(PERIOD_TYPE);

/** Builds the DASHBOARD DATA snapshot (the code that used to live in the assistant page). Only mounted for
 * managers and admins, so employees never run useDashboardMetrics — no Firestore or UKG calls for them. */
export function DashboardContextLoader({ onChange }: { onChange: (data: AssistantDashboardData) => void }) {
  const { facilityScope } = useAuthedUser();
  const facilityDocs = useFacilityDocs();
  const metrics = useDashboardMetrics(facilityScope, PERIOD_TYPE, DEFAULT_RANGE);

  const data: AssistantDashboardData = useMemo(
    () => ({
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
    }),
    [facilityScope, facilityDocs, metrics]
  );

  // useDashboardMetrics returns a fresh object on every render, so `data` is a new object each time even
  // when nothing changed. Passing that up (a setState in the layout) re-renders this component and loops
  // forever — so only report the snapshot when its CONTENT changes.
  const json = JSON.stringify(data);
  const lastSentRef = useRef<string | null>(null);
  useEffect(() => {
    if (json === lastSentRef.current) return;
    lastSentRef.current = json;
    onChange(data);
  }, [json, data, onChange]);

  return null;
}
