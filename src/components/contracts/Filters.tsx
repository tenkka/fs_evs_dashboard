import { Search } from "lucide-react";
import { alerts, emptyFilters, models, segments, type ContractFilters } from "@/lib/contracts/list";
import type { FacilityDoc } from "@/lib/firestoreFacilities";

export function Filters({ filters, onChange, facilities }: {
  filters: ContractFilters;
  onChange: (value: ContractFilters) => void;
  facilities: FacilityDoc[];
}) {
  const menus: [keyof ContractFilters, string, Record<string, string>][] = [
    ["status", "Status", {
      tracked: "Tracked", active: "Active", needs_review: "Needs review", queue: "In queue",
      failed: "Failed", scheduled: "Scheduled", archived: "Archived", all: "All statuses",
    }],
    ["alert", "Alert", { action: "Needs action", ...alerts }],
    ["legacy", "Legacy", { yes: "Legacy: Yes", no: "Legacy: No" }],
    ["segment", "Segment", segments],
    ["model", "Revenue model", models],
    ["facility", "Facility", Object.fromEntries(facilities.map((f) => [f.id, f.name]))],
  ];
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {menus.map(([key, label, choices]) => (
        <select key={key} aria-label={label} value={filters[key]}
          onChange={(event) => onChange({ ...filters, [key]: event.target.value })}
          className="max-w-full rounded-md border border-border-hairline bg-surface-1 px-2 py-2 text-text-secondary">
          <option value="">{label}</option>
          {Object.entries(choices).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select>
      ))}
      <label className="flex min-w-40 flex-1 items-center gap-2 rounded-md border border-border-hairline bg-surface-1 px-3 focus-within:border-series-1">
        <Search className="h-4 w-4 shrink-0 text-text-muted" />
        <input type="search" aria-label="Search contracts" placeholder="Search contracts…" value={filters.search}
          onChange={(e) => onChange({ ...filters, search: e.target.value })}
          className="min-w-0 flex-1 bg-transparent py-2 text-text-primary outline-none" />
      </label>
      <button className="px-2 py-2 font-medium text-series-1 hover:underline" onClick={() => onChange(emptyFilters)}>Clear</button>
    </div>
  );
}
