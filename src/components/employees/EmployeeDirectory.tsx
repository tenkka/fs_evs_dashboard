"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { ChevronLeft, ChevronRight, Loader2, TriangleAlert, DollarSign } from "lucide-react";
import type { Persona, Role } from "@/lib/auth";
import { roleLabels } from "@/lib/auth";
import { facilityScopeName } from "@/lib/facilities";
import { useFacilityDocs } from "@/lib/firestoreFacilities";
import { useAuthedUser } from "@/lib/UserContext";

// Admins are filtered out before this component ever sees them (see employees/page.tsx) —
// this is a staff directory, not a system-user list — so only these two roles are selectable.
type StaffRole = Exclude<Role, "admin">;

const filters: { label: string; value: StaffRole | "All" }[] = [
  { label: "All roles", value: "All" },
  { label: "Employee", value: "employee" },
  { label: "Manager", value: "manager" },
];

const roleBadgeClass: Record<Role, string> = {
  employee: "bg-series-1/10 text-series-1",
  manager: "bg-series-3/10 text-series-3",
  admin: "bg-series-7/10 text-series-7",
};

const PAGE_SIZE = 20;

export function EmployeeDirectory({
  users,
  loading,
  error,
  facilityScope,
}: {
  users: Persona[] | null;
  loading: boolean;
  error: string | null;
  facilityScope: string;
}) {
  const [filter, setFilter] = useState<StaffRole | "All">("All");
  const [page, setPage] = useState(0);
  const facilityDocs = useFacilityDocs();
  const { persona } = useAuthedUser();
  const router = useRouter();

  const rows = useMemo(() => {
    return (users ?? []).filter((u) => filter === "All" || u.role === filter);
  }, [users, filter]);

  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));

  useEffect(() => {
    Promise.resolve().then(() => setPage(0));
  }, [filter, users]);

  const pagedRows = useMemo(() => rows.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE), [rows, page]);

  const showFacilityColumn = facilityScope === "all";
  // Pay statements are sensitive compensation data — only Admins get this column, not Managers.
  const showPayrollColumn = persona.role === "admin";

  if (error) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border-hairline bg-surface-1 px-6 py-16 text-center">
        <TriangleAlert className="h-6 w-6 text-[#8a5a00]" />
        <p className="text-sm font-medium text-text-primary">Couldn&apos;t load the staff directory</p>
        <p className="max-w-sm text-sm text-text-muted">
          {error === "permission-denied"
            ? "Firestore denied reading the users collection. Managers and Admins need broader read access than the default \"read your own doc only\" rule — see below."
            : `Error: ${error}`}
        </p>
        {error === "permission-denied" && (
          <pre className="mt-2 max-w-sm overflow-x-auto rounded-md bg-surface-2 p-3 text-left text-xs text-text-secondary">
{`match /users/{userId} {
  allow read: if request.auth != null;
}`}
          </pre>
        )}
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center rounded-lg border border-border-hairline bg-surface-1 px-6 py-16">
        <Loader2 className="h-5 w-5 animate-spin text-text-muted" />
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-border-hairline bg-surface-1">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-hairline p-4">
        <div>
          <h2 className="text-sm font-medium text-text-primary">Staff directory</h2>
          <p className="text-xs text-text-muted">{rows.length} users · from Firestore</p>
        </div>
        <div className="flex gap-1 rounded-md border border-border-hairline p-1">
          {filters.map((f) => (
            <button
              key={f.value}
              onClick={() => setFilter(f.value)}
              className={clsx(
                "rounded px-3 py-1.5 text-xs font-medium transition-colors",
                filter === f.value ? "bg-series-1 text-white" : "text-text-secondary hover:bg-surface-2"
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border-hairline text-left text-xs text-text-muted">
              <th className="px-4 py-2.5 font-medium">User</th>
              <th className="px-4 py-2.5 font-medium">Email</th>
              <th className="px-4 py-2.5 font-medium">Role</th>
              {showFacilityColumn && <th className="px-4 py-2.5 font-medium">Facility</th>}
              {showPayrollColumn && <th className="px-4 py-2.5 font-medium">Payroll</th>}
            </tr>
          </thead>
          <tbody>
            {pagedRows.map((u) => (
              <tr
                key={u.id}
                onClick={() => router.push(`/employees/${encodeURIComponent(u.id)}`)}
                className="cursor-pointer border-b border-border-hairline last:border-0 hover:bg-surface-2/60"
              >
                <td className="px-4 py-2.5">
                  <div className="flex items-center gap-2.5">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-series-1/10 text-xs font-medium text-series-1">
                      {u.initials}
                    </span>
                    <span className="text-text-primary">{u.name}</span>
                  </div>
                </td>
                <td className="px-4 py-2.5 text-text-secondary">{u.email}</td>
                <td className="px-4 py-2.5">
                  <span className={clsx("inline-flex rounded-full px-2 py-0.5 text-xs font-medium", roleBadgeClass[u.role])}>
                    {roleLabels[u.role]}
                  </span>
                </td>
                {showFacilityColumn && (
                  <td className="px-4 py-2.5 text-text-secondary">
                    {facilityDocs?.[u.facility]?.name ?? facilityScopeName(u.facility)}
                  </td>
                )}
                {showPayrollColumn && (
                  <td className="px-4 py-2.5">
                    {u.employeeId ? (
                      <Link
                        href={`/employees/${encodeURIComponent(u.id)}/payroll`}
                        onClick={(e) => e.stopPropagation()}
                        className="inline-flex items-center gap-1 text-series-1 hover:underline"
                      >
                        <DollarSign className="h-3.5 w-3.5" />
                        View
                      </Link>
                    ) : (
                      <span className="text-text-muted">—</span>
                    )}
                  </td>
                )}
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td
                  colSpan={3 + (showFacilityColumn ? 1 : 0) + (showPayrollColumn ? 1 : 0)}
                  className="px-4 py-6 text-center text-text-muted"
                >
                  No users match this filter.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {rows.length > 0 && (
        <div className="flex items-center justify-between gap-3 border-t border-border-hairline p-3">
          <p className="text-xs text-text-muted">
            Page {page + 1} of {pageCount}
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
      )}
    </div>
  );
}
