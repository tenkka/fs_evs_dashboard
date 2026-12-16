import clsx from "clsx";
import { emptyFilters, matches, summaryCards, type ContractFilters, type ContractView } from "@/lib/contracts/list";

export function SummaryCards({ contracts, filters, onChange }: {
  contracts: ContractView[];
  filters: ContractFilters;
  onChange: (value: ContractFilters) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
      {summaryCards.map(({ label, filter }) => {
        const active = Object.entries(filter).every(([key, value]) => filters[key as keyof ContractFilters] === value);
        const count = contracts.filter((c) => matches(c, filter)).length;
        return (
          <button key={label} aria-pressed={active} onClick={() => onChange(active ? emptyFilters : { ...emptyFilters, ...filter })}
            className={clsx("rounded-lg border px-4 py-3 text-left transition-colors hover:border-series-1",
              active ? "border-series-1 bg-series-1/5" : "border-border-hairline bg-surface-1")}>
            <span className="block text-xs font-medium text-text-secondary">{label}</span>
            <span className={clsx("mt-1 block text-2xl font-semibold tabular-nums",
              count && (label === "Failed" || label === "Needs action") ? "text-status-critical" : "text-text-primary")}>
              {count}
            </span>
          </button>
        );
      })}
    </div>
  );
}
