"use client";

import { toDateKey } from "@/lib/timeFormat";

const inputClass = "rounded-md border border-border-hairline bg-surface-1 px-2.5 py-1.5 text-sm text-text-primary";

/** Lets the viewer pick an explicit start/end date span — the time span a trend chart's breakdown buckets. */
export function DateRangePicker({
  start,
  end,
  onChange,
}: {
  start: Date;
  end: Date;
  onChange: (next: { start: Date; end: Date }) => void;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <input
        type="date"
        value={toDateKey(start)}
        max={toDateKey(end)}
        onChange={(e) => onChange({ start: new Date(`${e.target.value}T00:00:00`), end })}
        className={inputClass}
      />
      <span className="text-xs text-text-muted">to</span>
      <input
        type="date"
        value={toDateKey(end)}
        min={toDateKey(start)}
        onChange={(e) => onChange({ start, end: new Date(`${e.target.value}T00:00:00`) })}
        className={inputClass}
      />
    </div>
  );
}
