import { parseGenerateFileInput, type GenerateFileInput } from "../assistant/fileSchemas";
import { inRenewalWindow, needsAction, revenueFromTerms, reviewWindowStart } from "./compute";
import { alerts, compareContracts, contractView, models, segments, type ContractView } from "./list";
import { isTracked } from "./status";
import { billsHealthcare, fringeFields, healthcareLabel, relevantFields } from "./terms";
import { historyLabel, initialHistory } from "./healthcare";
import { resolveVersions } from "./versions";
import type { ContractReportDoc, ContractTerms } from "./types";

type Kind = ContractReportDoc["kind"];
type Sheet = Extract<GenerateFileInput, { format: "xlsx" }>["sheets"][number];
type Cell = string | number | null;
type Format = Sheet["columns"][number]["format"];
type Column = string | [string, Format];
export const reportNames: Record<Kind, string> = {
  renewals: "Renewals & expirations", legacy: "Legacy contracts", register: "Contract register",
  revenue: "Revenue summary", segments: "Contracts by segment",
};

function sheet(name: string, columns: Column[], rows: Cell[][]): Sheet {
  return { name, rows, columns: columns.map((column) => typeof column === "string"
    ? { header: column, format: "text" } : { header: column[0], format: column[1] }) };
}
const percent = (n: number | null) => n == null ? null : n / 100;
const total = (values: (number | null)[]) => values.reduce<number | null>((sum, value) =>
  value == null ? sum : (sum ?? 0) + value, null);

function reportRow(c: ContractView, t: ContractTerms) {
  const live = revenueFromTerms(t);
  const estimate = live.applicable && live.needsWages ? c.revenueEstimate : null;
  const stale = !!estimate && live.applicable && estimate.inputsKey !== live.inputsKey;
  const status = !live.applicable || !live.needsWages ? "n/a" : !estimate ? "not calculated" : stale ? "out of date" : "current";
  const current = status === "current" ? estimate : null;
  // Don't present just the fixed portion as the total for mixed fringe.
  const payrollFringe = live.applicable && (live.wageFringe != null || live.perEmployeeFringeMonthly != null);
  const visible = relevantFields(t);
  const key = t.segment ?? "other";
  return {
    t, visible, c, key, segment: segments[key], client: c.titleEdited ? c.title : t.clientName || c.fileName,
    model: t.revenueModel ? models[t.revenueModel] : "—", healthcare: healthcareLabel(t),
    lastIncrease: visible.has("lastHealthcareIncreaseDate") ? t.lastHealthcareIncreaseDate : null,
    history: billsHealthcare(t) ? historyLabel(c.healthcareHistory ?? initialHistory(t)) : "—",
    alert: c.alertState ? alerts[c.alertState] : "—", legacy: c.legacyReasons.join("; "),
    flat: live.applicable ? live.flatAnnual : null, wages: current?.managementFeeAnnual ?? null,
    fringe: !live.applicable || (payrollFringe && current?.fringeBilledAnnual == null)
      ? null : total([live.flatFringeAnnual, current?.fringeBilledAnnual ?? null]),
    status, missing: !live.applicable || (live.needsWages ? !current : live.flatAnnual == null && live.flatFringeAnnual == null),
  };
}
type Row = ReturnType<typeof reportRow>;

function segmentSummary(rows: Row[], today: string) {
  function summary(name: string, group: Row[]) {
    const counts = new Map<string, number>();
    for (const row of group) counts.set(row.model, (counts.get(row.model) ?? 0) + 1);
    return [
      name, group.length, group.filter(({ c }) => c.alertState && needsAction(c.alertState, c.urgency)).length,
      // Count actual renewals only, not later renewals with an early notice deadline.
      group.filter(({ c: { keyDates } }) => keyDates?.kind === "renewal" && keyDates.date &&
        keyDates.date >= today && today >= reviewWindowStart(keyDates.date)).length,
      group.filter((row) => row.legacy).length, [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "—",
      total(group.map((row) => row.flat)), total(group.map((row) => row.wages)),
      group.filter((row) => row.missing).length,
    ];
  }
  return sheet("Summary", ["Segment", ["Tracked", "number"], ["Needs action", "number"], ["Renewals in 6 months", "number"],
    ["Legacy flags", "number"], "Most common model", ["Annual flat fees", "currency"],
    ["Annual fees from wages (current estimates)", "currency"], ["No current estimate", "number"]], [
    ...Object.entries(segments).map(([key, label]) => summary(label, rows.filter((row) => row.key === key))),
    summary("Total", rows),
  ]);
}

function register(rows: Row[]) {
  // The renderer accepts 50 columns per sheet. Split fringe by basis so money
  // and percentage values never share an Excel column.
  const components: Column[] = [];
  for (const label of ["Wage tax", "Workers’ comp", "Healthcare"]) {
    components.push(`${label} basis`, [`${label} %`, "percent"], [`${label} amount`, "currency"]);
  }
  return sheet("Register", [
    "Title", "Client", "ISSI entity", "State", "Segment", "Services", "Document", "Execution",
    ["Signed", "date"], ["Start", "date"], ["End", "date"], ["Term months", "number"], "Renewal",
    ["Renewal months", "number"], ["Notice days", "number"], ["Notice max days", "number"], "For cause", ["Cure days", "number"],
    "Without cause", ["Termination notice days", "number"], "Termination summary", "Model",
    ["Flat fee", "currency"], "Period", ["Fee %", "percent"], ["Fringe %", "percent"],
    "Fringe includes", ...components, "Wages passed through", ["Payment days", "number"], "Revenue summary",
    "Escalation present", "Escalation type", ["Cap %", "percent"], "Applies to", "Escalation summary",
    "Facility", ["Last healthcare increase", "date"], "Summary", ["Next date", "date"], "Alert", "Legacy",
  ], rows.map(({ c, client, t, visible, model, segment, alert, legacy, lastIncrease }) => {
    const yesNo = (v: boolean | null) => v == null ? null : v ? "Yes" : "No";
    return [
      client, t.clientName, t.issiEntityName, t.clientState, segment, t.serviceLines.join(", "), t.documentType, t.executionStatus,
      t.signedDate, t.startDate, t.endDate, t.initialTermMonths, t.renewalType,
      visible.has("renewalTermMonths") ? t.renewalTermMonths : null, visible.has("nonRenewalNoticeDays") ? t.nonRenewalNoticeDays : null,
      visible.has("nonRenewalNoticeMaxDays") ? t.nonRenewalNoticeMaxDays : null,
      yesNo(t.forCauseAllowed), visible.has("forCauseCureDays") ? t.forCauseCureDays : null, yesNo(t.withoutCauseAllowed),
      visible.has("withoutCauseNoticeDays") ? t.withoutCauseNoticeDays : null, t.terminationSummary, model,
      visible.has("managementFeeFlat") ? t.managementFeeFlat : null, visible.has("managementFeeFlat") ? t.managementFeeFlatPeriod : null,
      visible.has("managementFeePct") ? percent(t.managementFeePct) : null, visible.has("fringePct") ? percent(t.fringePct) : null,
      visible.has("fringeIncludes") ? t.fringeIncludes.join(", ") : null,
      ...fringeFields.flatMap((key) => {
        const item = visible.has(key) ? t[key] : null;
        return [item?.basis ?? null, item?.basis === "pct_of_wages" ? percent(item.value) : null,
          item && item.basis !== "pct_of_wages" ? item.value : null];
      }),
      yesNo(t.wagesPassedThrough), t.paymentTermsDays, t.revenueSummary, yesNo(t.escalationPresent), t.escalationType,
      visible.has("escalationCapPct") ? percent(t.escalationCapPct) : null, t.escalationAppliesTo.join(", "), t.escalationSummary,
      t.facilityId, lastIncrease, t.summary, c.keyDates?.date ?? null, alert, legacy,
    ];
  }));
}

function escape(value: Cell) {
  return String(value ?? "—").replace(/(\S{14})(?=\S)/gu, "$1\u200b")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function table(headers: string[], rows: Cell[][]) {
  return `<table><thead><tr>${headers.map((s) => `<th>${escape(s)}</th>`).join("")}</tr></thead><tbody>${
    rows.map((row) => `<tr>${row.map((value) => `<td>${escape(value)}</td>`).join("")}</tr>`).join("")
  }</tbody></table>`;
}

function pdfBody(kind: Kind, rows: Row[], today: string, windowMonths: number) {
  const intro = `<p>As of ${escape(today)} · ${kind === "renewals" ? `Next ${windowMonths} months, including expired, overdue and rolling contracts` : "Confirmed, non-archived contracts"}</p>`;
  if (kind === "segments") {
    const summary = segmentSummary(rows, today).rows;
    const dollars = (n: Cell) => typeof n === "number" ? n.toLocaleString("en-US", { style: "currency", currency: "USD" }) : null;
    return intro + table(["Segment", "Tracked", "Action", "Renews in 6 mo", "Legacy", "No estimate"],
      summary.map((r) => [r[0], r[1], r[2], r[3], r[4], r[8]])) +
      table(["Segment", "Top model", "Flat fees / year", "Fees from wages / year"], summary.map((r) => [r[0], r[5], dollars(r[6]), dollars(r[7])])) +
      "<p>Only current wage estimates are included. Missing estimates are not counted as zero.</p>";
  }
  if (!rows.length) return intro + "<p>No matching contracts.</p>";
  return intro + Object.entries(segments).map(([key, label]) => {
    const group = rows.filter((r) => r.key === key);
    if (!group.length) return "";
    return `<h2>${escape(label)}</h2>` + (kind === "legacy"
      ? table(["Client", "Start", "Healthcare", "Rate history", "Escalation", "Reasons"], group.map((r) => [
        r.client, r.t.startDate, r.healthcare, r.history, r.t.escalationType?.replaceAll("_", " ") ?? null, r.legacy,
      ]))
      : table(["Client", "Next date", "Kind", "Alert", "Notice by", "Legacy"], group.map(({ c, client, alert, legacy }) => [
        client, c.keyDates?.date ?? null, c.keyDates?.kind ?? null, alert, c.keyDates?.noticeDeadline ?? null, legacy ? "Yes" : "No",
      ])));
  }).join("");
}

export function buildContractReport(contracts: ContractView[], kind: Kind, format: "pdf" | "xlsx", today: string, windowMonths: 6 | 12 = 6) {
  const rows = resolveVersions(contracts, today).filter(isTracked).map((c) => contractView(c, today))
    .filter((c) => kind === "renewals" ? !!c.keyDates && inRenewalWindow(c.keyDates, today, windowMonths)
      : kind !== "legacy" || c.legacyReasons.length > 0)
    .sort((a, b) => compareContracts(a, b)).map((c) => reportRow(c, c.confirmedTerms!));
  const title = reportNames[kind] + (kind === "renewals" ? ` - ${windowMonths} months` : "");
  const filename = `${title} ${today}`;
  const sheets: Sheet[] = [];
  if (format === "xlsx") {
    switch (kind) {
      case "segments":
        sheets.push(segmentSummary(rows, today), sheet("Contracts",
          ["Segment", "Client", "Model", ["Next date", "date"], "Alert", "Healthcare rate", "Legacy"],
          rows.sort((a, b) => a.segment.localeCompare(b.segment)).map((r) =>
            [r.segment, r.client, r.model, r.c.keyDates?.date ?? null, r.alert, r.healthcare, r.legacy])));
        break;
      case "register": sheets.push(register(rows)); break;
      case "legacy":
        sheets.push(sheet("Legacy", ["Client", "Segment", ["Start", "date"], "Healthcare rate", ["Last healthcare increase", "date"], "Rate history", "Escalation", "Reasons"],
          rows.map((r) => [r.client, r.segment, r.t.startDate, r.healthcare, r.lastIncrease, r.history, r.t.escalationType, r.legacy])));
        break;
      case "renewals":
        sheets.push(sheet("Renewals", ["Client", "Segment", ["Next date", "date"], "Kind", "Alert", ["Notice deadline", "date"], "Legacy"],
          rows.map(({ c, client, segment, alert, legacy }) => [client, segment, c.keyDates?.date ?? null, c.keyDates?.kind ?? null,
            alert, c.keyDates?.noticeDeadline ?? null, legacy])));
        break;
      case "revenue":
        sheets.push(sheet("Revenue", ["Client", "Segment", "Model", ["Flat fee", "currency"], "Fee period", ["Flat fee per year", "currency"],
          ["Fee %", "percent"], ["Fringe %", "percent"], "Healthcare rate", ["Management fee per year from wages", "currency"],
          ["Fringe billed/year", "currency"], "Estimate status"],
        rows.map(({ t, visible, client, segment, model, flat, healthcare, wages, fringe, status }) => [
          client, segment, model, visible.has("managementFeeFlat") ? t.managementFeeFlat : null,
          visible.has("managementFeeFlat") ? t.managementFeeFlatPeriod : null, flat,
          visible.has("managementFeePct") ? percent(t.managementFeePct) : null, visible.has("fringePct") ? percent(t.fringePct) : null,
          healthcare, wages, fringe, status,
        ])));
    }
  } else if (kind === "revenue" || kind === "register") throw new Error("This report requires Excel.");
  const parsed = parseGenerateFileInput(format === "pdf"
    ? { format, title, filename, html: pdfBody(kind, rows, today, windowMonths) }
    : { format, title, filename, sheets });
  if (!parsed.success) throw new Error("Report exceeds the supported size or format.");
  return parsed.data;
}
