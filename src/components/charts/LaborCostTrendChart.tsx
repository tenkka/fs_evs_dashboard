"use client";

import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";

export type LaborCostTrendPoint = { name: string; value: number };

function formatCompactCurrency(v: number): string {
  return v >= 1000 ? `$${Math.round(v / 1000)}k` : `$${v}`;
}

/** Actual labor cost (gross pay from UKG payrolls) across trailing period instances. */
export function LaborCostTrendChart({
  data,
  onBarClick,
}: {
  data: LaborCostTrendPoint[];
  onBarClick?: (index: number) => void;
}) {
  return (
    <ResponsiveContainer width="100%" height={260}>
      <BarChart data={data} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
        <CartesianGrid stroke="var(--gridline)" vertical={false} />
        <XAxis dataKey="name" tick={{ fill: "var(--text-secondary)", fontSize: 12 }} axisLine={false} tickLine={false} />
        <YAxis
          tick={{ fill: "var(--text-muted)", fontSize: 12 }}
          axisLine={false}
          tickLine={false}
          tickFormatter={formatCompactCurrency}
          width={44}
        />
        <Tooltip
          cursor={{ fill: "var(--gridline)", opacity: 0.4 }}
          contentStyle={{
            background: "var(--surface-2)",
            border: "1px solid var(--border-hairline)",
            borderRadius: 8,
            fontSize: 13,
          }}
          formatter={(value, name) => [Number(value).toLocaleString("en-US", { style: "currency", currency: "USD" }), name]}
        />
        <Bar
          dataKey="value"
          name="Labor cost"
          fill="var(--series-5)"
          radius={[3, 3, 0, 0]}
          maxBarSize={40}
          style={{ cursor: onBarClick ? "pointer" : undefined }}
          onClick={(_, index) => onBarClick?.(index)}
        />
      </BarChart>
    </ResponsiveContainer>
  );
}
