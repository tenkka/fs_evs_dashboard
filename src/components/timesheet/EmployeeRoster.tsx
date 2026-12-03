"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Loader2, TriangleAlert, Users, Clock } from "lucide-react";
import { useAuthedUser } from "@/lib/UserContext";
import { useFacilityUsers } from "@/lib/firestoreUsers";
import { useFacilityDocs } from "@/lib/firestoreFacilities";
import { facilityScopeName } from "@/lib/facilities";

type UkgEmployee = { id: string; name: string; employeeId: string };
type LoadState = { employees: UkgEmployee[] } | { error: string } | null;

const PAGE_SIZE = 10;

/** The facility's active UKG Ready employees, each linking to their timesheet. Manager/admin view. */
export function EmployeeRoster() {
  const [state, setState] = useState<LoadState>(null);
  const [page, setPage] = useState(0);
  const { facilityScope } = useAuthedUser();
  const { users, error: usersError } = useFacilityUsers(facilityScope);
  const facilityDocs = useFacilityDocs();

  useEffect(() => {
    let cancelled = false;
    fetch("/api/ukg/employees")
      .then(async (res) => {
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          setState({ error: data.error ?? "Something went wrong." });
          return;
        }
        setState({ employees: data.employees });
      })
      .catch(() => {
        if (!cancelled) setState({ error: "Couldn't reach the server." });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // UKG has no notion of our facilities, so the roster is scoped by cross-referencing against
  // the matching Firestore user docs (same employee code, each tagged with its own facility) —
  // the same admin-selectable scope used by every other page via the Header's facility picker.
  const facilityByCode = useMemo(() => {
    const map = new Map<string, string>();
    for (const u of users ?? []) {
      if (u.employeeId) map.set(u.employeeId, u.facility);
    }
    return map;
  }, [users]);

  const employees = useMemo(() => {
    if (state === null || "error" in state) return [];
    return state.employees.filter((e) => facilityByCode.has(e.employeeId));
  }, [state, facilityByCode]);

  const showFacilityColumn = facilityScope === "all";
  const pageCount = Math.max(1, Math.ceil(employees.length / PAGE_SIZE));
  const pagedEmployees = useMemo(() => employees.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE), [employees, page]);

  useEffect(() => {
    Promise.resolve().then(() => setPage(0));
  }, [facilityScope]);

  const error = state && "error" in state ? state.error : usersError ? "Firestore denied reading the users collection." : null;
  const loading = state === null || users === null;

  return (
    <div className="rounded-lg border border-border-hairline bg-surface-1">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-hairline p-4">
        <div className="flex items-center gap-2">
          <Users className="h-4 w-4 text-series-1" />
          <h2 className="text-sm font-medium text-text-primary">Employees</h2>
        </div>
        <p className="text-xs text-text-muted">{facilityScopeName(facilityScope)}</p>
      </div>

      {error ? (
        <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
          <TriangleAlert className="h-6 w-6 text-[#8a5a00]" />
          <p className="text-sm font-medium text-text-primary">Couldn&apos;t load employees</p>
          <p className="max-w-md text-sm text-text-muted">{error}</p>
        </div>
      ) : loading ? (
        <div className="flex items-center justify-center py-10">
          <Loader2 className="h-5 w-5 animate-spin text-text-muted" />
        </div>
      ) : employees.length === 0 ? (
        <p className="py-4 text-center text-sm text-text-muted">No employees in this facility.</p>
      ) : (
        <>
          <div className="overflow-x-auto px-4">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border-hairline text-left text-xs text-text-muted">
                  <th className="py-2 font-medium">Name</th>
                  <th className="py-2 font-medium">Employee ID</th>
                  {showFacilityColumn && <th className="py-2 font-medium">Facility</th>}
                  <th className="w-20 py-2 font-medium">Time</th>
                </tr>
              </thead>
              <tbody>
                {pagedEmployees.map((employee) => (
                  <tr key={employee.id} className="border-b border-border-hairline last:border-0">
                    <td className="py-2 text-text-primary">{employee.name}</td>
                    <td className="py-2 text-text-secondary">{employee.employeeId}</td>
                    {showFacilityColumn && (
                      <td className="py-2 text-text-secondary">
                        {facilityDocs?.[facilityByCode.get(employee.employeeId) ?? ""]?.name ??
                          facilityScopeName(facilityByCode.get(employee.employeeId) ?? "")}
                      </td>
                    )}
                    <td className="py-2">
                      <Link
                        href={`/timesheet/${encodeURIComponent(employee.employeeId)}`}
                        className="inline-flex items-center gap-1 text-series-1 hover:underline"
                      >
                        <Clock className="h-3.5 w-3.5" />
                        View
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between gap-3 border-t border-border-hairline p-3">
            <p className="text-xs text-text-muted">
              Page {page + 1} of {pageCount} · {employees.length} employee{employees.length === 1 ? "" : "s"}
            </p>
            <div className="flex gap-2">
              <button
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                disabled={page <= 0}
                className="flex items-center gap-1 rounded-md border border-border-hairline px-2.5 py-1.5 text-xs font-medium text-text-secondary hover:bg-surface-2 disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Previous
              </button>
              <button
                onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
                disabled={page >= pageCount - 1}
                className="flex items-center gap-1 rounded-md border border-border-hairline px-2.5 py-1.5 text-xs font-medium text-text-secondary hover:bg-surface-2 disabled:opacity-40"
              >
                Next
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
