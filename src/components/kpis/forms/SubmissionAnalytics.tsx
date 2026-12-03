"use client";

import { useMemo, useState } from "react";
import clsx from "clsx";
import { BarChart3, Loader2, TriangleAlert, FileCheck } from "lucide-react";
import { useSubmissionsForFacility, useKpiForms, type KpiForm, type FormFieldDef, type AnswerValue, type FormSubmission } from "@/lib/kpiForms";
import { StatTile } from "@/components/ui/StatTile";
import { FieldTrendChart } from "@/components/charts/FieldTrendChart";
import { FieldDistributionChart } from "@/components/charts/FieldDistributionChart";
import { PERIOD_TYPES, type PeriodType, periodsInRange, defaultRangeFor, clampToRecentBuckets } from "@/lib/periods";
import { DateRangePicker } from "@/components/ui/DateRangePicker";
import { toDateKey } from "@/lib/timeFormat";

const CHOOSABLE_TYPES = new Set<FormFieldDef["type"]>(["boolean", "compliance", "rating", "select"]);
const INDIVIDUAL_CHART_LIMIT = 8;

const COLOR_RAMP = [
  "var(--series-1)",
  "var(--series-2)",
  "var(--series-3)",
  "var(--series-4)",
  "var(--series-5)",
  "var(--series-6)",
  "var(--series-7)",
  "var(--series-8)",
];

function formatDate(d: Date): string {
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

// Fixed option order per field type, so a given answer always gets the same color/position
// regardless of how many submissions picked it.
function optionsFor(field: FormFieldDef): string[] {
  if (field.type === "boolean") return ["Yes", "No"];
  if (field.type === "compliance") return ["Compliant", "Non-Compliant", "N/A"];
  if (field.type === "rating") return ["1", "2", "3", "4", "5"];
  if (field.type === "select") return field.options ?? [];
  return [];
}

function answerLabel(field: FormFieldDef, value: AnswerValue): string {
  if (field.type === "boolean") return value ? "Yes" : "No";
  return String(value);
}

function inPeriod(s: FormSubmission, start: string, end: string): boolean {
  const key = toDateKey(s.submittedAt);
  return key >= start && key <= end;
}

export function SubmissionAnalytics({ facilityScope }: { facilityScope: string }) {
  const { submissions: allSubmissions, error } = useSubmissionsForFacility(facilityScope);
  const { forms } = useKpiForms();
  const [selectedFormId, setSelectedFormId] = useState("");
  const [periodType, setPeriodType] = useState<PeriodType>("monthly");
  const [range, setRange] = useState(defaultRangeFor("monthly"));

  const { ranges, truncated } = useMemo(
    () => clampToRecentBuckets(periodsInRange(periodType, range.start, range.end)),
    [periodType, range]
  );
  const rangeStartKey = toDateKey(range.start);
  const rangeEndKey = toDateKey(range.end);

  // The form picker's counts, and everything below it, total the whole selected range — the
  // trend chart is the only thing that breaks it down into buckets.
  const submissionsInRange = useMemo(
    () => (allSubmissions ?? []).filter((s) => inPeriod(s, rangeStartKey, rangeEndKey)),
    [allSubmissions, rangeStartKey, rangeEndKey]
  );

  const formsWithCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const sub of submissionsInRange) counts.set(sub.formId, (counts.get(sub.formId) ?? 0) + 1);
    return (forms ?? [])
      .map((form) => ({ form, count: counts.get(form.id) ?? 0 }))
      .filter((f) => f.count > 0)
      .sort((a, b) => b.count - a.count);
  }, [forms, submissionsInRange]);

  const effectiveFormId = selectedFormId || formsWithCounts[0]?.form.id || "";
  const form: KpiForm | undefined = formsWithCounts.find((f) => f.form.id === effectiveFormId)?.form;

  const formSubmissions = useMemo(
    () =>
      submissionsInRange
        .filter((s) => s.formId === effectiveFormId)
        .sort((a, b) => a.submittedAt.getTime() - b.submittedAt.getTime()),
    [submissionsInRange, effectiveFormId]
  );

  // Unlike `formSubmissions` (scoped to the selected period), the trend chart needs every
  // submission for this form across the whole trailing window, to bucket per period.
  const formSubmissionsAllHistory = useMemo(
    () => (allSubmissions ?? []).filter((s) => s.formId === effectiveFormId),
    [allSubmissions, effectiveFormId]
  );

  const numberFields = useMemo(() => (form?.fields ?? []).filter((f) => f.type === "number"), [form]);
  const choosableFields = useMemo(() => (form?.fields ?? []).filter((f) => CHOOSABLE_TYPES.has(f.type)), [form]);
  const useAggregate = choosableFields.length > INDIVIDUAL_CHART_LIMIT;

  const trendData = useMemo(() => {
    const byField = new Map<string, { label: string; value: number }[]>();
    for (const field of numberFields) {
      byField.set(
        field.id,
        ranges.map((range) => {
          const values = formSubmissionsAllHistory
            .filter((s) => inPeriod(s, range.start, range.end) && typeof s.answers[field.id] === "number")
            .map((s) => s.answers[field.id] as number);
          const avg = values.length === 0 ? 0 : values.reduce((sum, v) => sum + v, 0) / values.length;
          return { label: range.axisLabel, value: Math.round(avg * 100) / 100 };
        })
      );
    }
    return byField;
  }, [formSubmissionsAllHistory, numberFields, ranges]);

  const distributionData = useMemo(() => {
    const byField = new Map<string, { label: string; count: number; color: string }[]>();
    for (const field of choosableFields) {
      const options = optionsFor(field);
      const counts = new Map<string, number>();
      for (const sub of formSubmissions) {
        const raw = sub.answers[field.id];
        if (raw === undefined) continue;
        const key = answerLabel(field, raw);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      byField.set(
        field.id,
        options.filter((opt) => counts.has(opt)).map((opt) => ({ label: opt, count: counts.get(opt)!, color: COLOR_RAMP[options.indexOf(opt) % COLOR_RAMP.length] }))
      );
    }
    return byField;
  }, [formSubmissions, choosableFields]);

  const aggregateDistribution = useMemo(() => {
    if (!useAggregate || choosableFields.length === 0) return [];
    const options = optionsFor(choosableFields[0]);
    const counts = new Map<string, number>();
    for (const field of choosableFields) {
      for (const sub of formSubmissions) {
        const raw = sub.answers[field.id];
        if (raw === undefined) continue;
        const key = answerLabel(field, raw);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    return options
      .filter((opt) => counts.has(opt))
      .map((opt) => ({ label: opt, count: counts.get(opt)!, color: COLOR_RAMP[options.indexOf(opt) % COLOR_RAMP.length] }));
  }, [useAggregate, choosableFields, formSubmissions]);

  const loading = !error && allSubmissions === null;

  return (
    <div className="rounded-lg border border-border-hairline bg-surface-1 p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <BarChart3 className="h-4 w-4 text-series-1" />
          <h2 className="text-sm font-medium text-text-primary">Submission Insights</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {formsWithCounts.length > 0 && (
            <select
              value={effectiveFormId}
              onChange={(e) => setSelectedFormId(e.target.value)}
              className="rounded-md border border-border-hairline bg-surface-1 px-2.5 py-1.5 text-sm text-text-primary"
            >
              {formsWithCounts.map(({ form, count }) => (
                <option key={form.id} value={form.id}>
                  {form.title} ({count})
                </option>
              ))}
            </select>
          )}
          <div className="flex gap-1 rounded-md border border-border-hairline p-1">
            {PERIOD_TYPES.map((p) => (
              <button
                key={p.value}
                onClick={() => setPeriodType(p.value)}
                className={clsx(
                  "rounded px-2.5 py-1 text-xs font-medium transition-colors",
                  periodType === p.value ? "bg-series-1 text-white" : "text-text-secondary hover:bg-surface-2"
                )}
              >
                {p.label}
              </button>
            ))}
          </div>
          <DateRangePicker start={range.start} end={range.end} onChange={setRange} />
        </div>
      </div>

      <p className="mb-3 text-xs text-text-muted">
        {ranges.length} {PERIOD_TYPES.find((p) => p.value === periodType)!.label.toLowerCase()} period{ranges.length === 1 ? "" : "s"}
        {truncated ? ` (showing the most recent ${ranges.length} — narrow the range or pick a coarser breakdown to see more)` : ""}
      </p>

      {error ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border-hairline px-6 py-10 text-center">
          <TriangleAlert className="h-6 w-6 text-[#8a5a00]" />
          <p className="text-sm font-medium text-text-primary">Couldn&apos;t load submissions</p>
          <p className="max-w-sm text-sm text-text-muted">Error: {error}</p>
        </div>
      ) : loading ? (
        <div className="flex items-center justify-center py-10">
          <Loader2 className="h-5 w-5 animate-spin text-text-muted" />
        </div>
      ) : formsWithCounts.length === 0 || !form ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border-hairline px-6 py-10 text-center">
          <FileCheck className="h-6 w-6 text-text-muted" />
          <p className="text-sm font-medium text-text-primary">
            {(allSubmissions?.length ?? 0) > 0 ? "No submissions in this range" : "No submissions yet"}
          </p>
          <p className="max-w-sm text-sm text-text-muted">
            {(allSubmissions?.length ?? 0) > 0
              ? "Try a wider date range."
              : "Charts will appear here once a form has been filled out."}
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <StatTile label="Total Submissions" value={String(formSubmissions.length)} icon={FileCheck} />
            <StatTile
              label="First Submission"
              value={formSubmissions.length ? formatDate(formSubmissions[0].submittedAt) : "—"}
              icon={FileCheck}
            />
            <StatTile
              label="Most Recent"
              value={formSubmissions.length ? formatDate(formSubmissions[formSubmissions.length - 1].submittedAt) : "—"}
              icon={FileCheck}
            />
          </div>

          {numberFields.length > 0 && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {numberFields.map((field) => {
                const data = trendData.get(field.id) ?? [];
                return (
                  <div key={field.id} className="rounded-md border border-border-hairline p-3">
                    <h3 className="mb-1 text-xs font-medium text-text-primary">{field.label}</h3>
                    {data.length === 0 ? (
                      <p className="py-8 text-center text-xs text-text-muted">No data yet</p>
                    ) : (
                      <FieldTrendChart data={data} />
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {choosableFields.length > 0 &&
            (useAggregate ? (
              <div className="rounded-md border border-border-hairline p-3">
                <h3 className="mb-1 text-xs font-medium text-text-primary">
                  Overall response summary ({choosableFields.length} checklist items)
                </h3>
                <p className="mb-2 text-xs text-text-muted">Combined across all checklist items in this form</p>
                {aggregateDistribution.length === 0 ? (
                  <p className="py-8 text-center text-xs text-text-muted">No data yet</p>
                ) : (
                  <FieldDistributionChart data={aggregateDistribution} />
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {choosableFields.map((field) => {
                  const data = distributionData.get(field.id) ?? [];
                  return (
                    <div key={field.id} className="rounded-md border border-border-hairline p-3">
                      <h3 className="mb-1 text-xs font-medium text-text-primary">{field.label}</h3>
                      {data.length === 0 ? (
                        <p className="py-8 text-center text-xs text-text-muted">No data yet</p>
                      ) : (
                        <FieldDistributionChart data={data} />
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
        </div>
      )}
    </div>
  );
}
