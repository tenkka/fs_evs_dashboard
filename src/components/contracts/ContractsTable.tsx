"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { compareContracts, models, segments, sortValues, type ContractView, type SortColumn } from "@/lib/contracts/list";
import { AlertChip, LegacyChip } from "./AlertChip";
import { StatusChip } from "./StatusChip";

export function ContractsTable({ rows }: { rows: ContractView[] }) {
  const router = useRouter();
  const [sort, setSort] = useState<{ column: SortColumn; descending: boolean }>();
  const sorted = [...rows].sort((a, b) => compareContracts(a, b, sort?.column) * (sort?.descending ? -1 : 1));
  return (
    <div className="overflow-x-auto rounded-lg border border-border-hairline bg-surface-1">
      <table className="w-full whitespace-nowrap text-left text-sm text-text-secondary">
        <thead className="bg-surface-2 text-xs">
          <tr>
            {(Object.keys(sortValues) as SortColumn[]).map((column) => {
              const active = sort?.column === column;
              const Icon = !active ? ArrowUpDown : sort.descending ? ArrowDown : ArrowUp;
              return (
                <th key={column} scope="col" aria-sort={active ? (sort.descending ? "descending" : "ascending") : "none"}>
                  <button className="flex items-center gap-1 px-4 py-3 font-medium hover:text-series-1"
                    onClick={() => setSort({ column, descending: active && !sort.descending })}>
                    {column}<Icon className="h-3 w-3" />
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-border-hairline">
          {sorted.map((c) => {
            const t = c.confirmedTerms ?? c.terms;
            const href = `/contracts/${encodeURIComponent(c.id)}`;
            return (
              <tr className="cursor-pointer hover:bg-surface-2" key={c.id}
                onClick={(e) => { if (!(e.target as Element).closest("a,button,[popover]")) router.push(href); }}>
                <td className="max-w-64 truncate px-4 py-3">
                  <Link className="font-medium text-text-primary hover:text-series-1 hover:underline" href={href} title={c.title}>
                    {c.title}
                  </Link>
                </td>
                <td className="px-4 py-3">{t?.segment ? segments[t.segment] : "—"}</td>
                <td className="px-4 py-3">
                  {t?.revenueModel === "pct_gross_wages" && t.managementFeePct != null
                    ? `${t.managementFeePct}% of wages` : t?.revenueModel ? models[t.revenueModel] : "—"}
                </td>
                <td className="px-4 py-3 tabular-nums">
                  {c.keyDates?.date ? `${c.keyDates.date} · ${c.keyDates.kind}` : "—"}
                </td>
                <td className="px-4 py-3"><AlertChip contract={c} /></td>
                <td className="px-4 py-3"><LegacyChip contract={c} /></td>
                <td className="px-4 py-3"><StatusChip contract={c} /></td>
                <td className="px-4 py-3">{c.uploadedAt.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
