"use client";

import { collection, getDocs, query, where } from "firebase/firestore";
import { db } from "./firebase";
import { toDateKey } from "./timeFormat";

export type FacilityPeriodData = {
  facility: string;
  start: string;
  end: string;
  employeeCount: number;
  spend: number;
  laborCost: number | null;
  laborCostError: string | null;
};

async function facilityEmployeeCodes(facility: string): Promise<string[]> {
  if (!db) return [];
  const usersCollection = collection(db, "users");
  const q = facility === "all" ? usersCollection : query(usersCollection, where("facility", "==", facility));
  const snap = await getDocs(q);
  return snap.docs
    .map((d) => (d.data().employee_id as string | undefined)?.trim())
    .filter((code): code is string => Boolean(code));
}

async function spendInRange(facility: string, start: string, end: string): Promise<number> {
  if (!db) return 0;
  const spendingCollection = collection(db, "weeklySpending");
  const q = facility === "all" ? spendingCollection : query(spendingCollection, where("facility", "==", facility));
  const snap = await getDocs(q);
  const total = snap.docs.reduce((sum, d) => {
    const data = d.data();
    const createdAt: Date = data.createdAt?.toDate?.() ?? new Date(0);
    const key = toDateKey(createdAt);
    if (key < start || key > end) return sum;
    return sum + (typeof data.amount === "number" ? data.amount : 0);
  }, 0);
  return Math.round(total * 100) / 100;
}

/**
 * Real spend + UKG payroll labor cost for a facility/date range the viewer doesn't currently
 * have selected on screen — this is what gives the Dashboard Assistant's `get_facility_period_data`
 * tool its answer, run client-side since Firestore access in this app is client-side only.
 */
export async function getFacilityPeriodData(facility: string, start: string, end: string): Promise<FacilityPeriodData> {
  const [codes, spend] = await Promise.all([facilityEmployeeCodes(facility), spendInRange(facility, start, end)]);

  let laborCost: number | null = null;
  let laborCostError: string | null = null;
  if (codes.length === 0) {
    laborCost = 0;
  } else {
    try {
      const res = await fetch(`/api/ukg/labor-cost?codes=${encodeURIComponent(codes.join(","))}&start=${start}&end=${end}`);
      const json = (await res.json()) as { laborCost?: number; error?: string };
      if (!res.ok) throw new Error(json.error ?? "Something went wrong.");
      laborCost = json.laborCost ?? 0;
    } catch (err) {
      laborCostError = err instanceof Error ? err.message : "Couldn't reach the server.";
    }
  }

  return { facility, start, end, employeeCount: codes.length, spend, laborCost, laborCostError };
}
