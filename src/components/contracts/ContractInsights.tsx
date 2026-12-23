"use client";

import { useState } from "react";
import { CalendarClock, FileText, Flag } from "lucide-react";
import { clausePages } from "@/lib/contracts/clauseEvidence";
import { historyLabel, initialHistory } from "@/lib/contracts/healthcare";
import { alertLabel, type ContractView } from "@/lib/contracts/list";
import { billsHealthcare, healthcareLabel, relevantFields, termHeadline } from "@/lib/contracts/terms";
import { effective } from "@/lib/contracts/versions";
import type { Insight } from "@/lib/contracts/insights";
import { ContractViewer, useViewer } from "./ContractViewer";
import { button, human } from "./TermFields";

type Page = { record: ContractView; page: number };

// Load the original PDF only if the reviewer requests an inherited clause.
function InheritedPage({ record, page, dismiss }: Page & { dismiss: () => void }) {
  const viewer = useViewer(record, page);
  return (
    <dialog aria-label="Original clause" ref={(node) => { if (node && !node.open) node.showModal(); }}
      onClose={dismiss} className="m-auto w-[min(60rem,95vw)] rounded-lg bg-surface-1 p-4 text-text-primary backdrop:bg-black/40">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 className="break-words font-semibold">{record.title} · {effective(record)} · p. {page}</h3>
        <button type="button" className={button} onClick={(event) => event.currentTarget.closest("dialog")?.close()}>Close</button>
      </div>
      <ContractViewer viewer={viewer} scanned={record.extraction?.document.scanned} />
    </dialog>
  );
}

export function ContractInsights({ contract: c, versions, jump, edit, disabled }: {
  contract: ContractView; versions: ContractView[]; jump: (page: number) => void;
  edit: (field: "rate" | "date") => void; disabled: boolean;
}) {
  const [inherited, setInherited] = useState<Page | null>(null);
  const { confirmedTerms: t, keyDates: dates, alertInsight, alertState: state,
    legacyInsights: allFlags, dataInsights } = c;
  const legacyFlags = allFlags.filter((flag) => flag.kind === "legacy");
  const dataFlags = dataInsights.length ? dataInsights : allFlags.filter((flag) => flag.kind === "data");
  if (!t || !dates || !alertInsight || !state) return null;
  const records = new Map(versions.map((v) => [v.id, v]));
  const previous = c.previousVersionId ? records.get(c.previousVersionId) : null;
  const history = c.healthcareHistory ?? initialHistory(t);
  const critical = c.urgency === "critical" || state === "expired" || state === "overdue";
  const headline = termHeadline(t);
  function explain(insight: Insight) {
    const pages = clausePages(c, records, insight.fields);
    return <>
      <p className="font-medium">{insight.reason}</p>
      <p className="mt-1 text-text-secondary">{insight.action}</p>
      {!!pages.length && <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
        {pages.map(({ record, page, fields }) => (
          <button type="button" key={`${record.id}:${page}`}
            className="inline-flex items-center gap-1 text-left text-xs font-medium text-series-1 hover:underline"
            onClick={() => record.id === c.id ? jump(page) : setInherited({ record, page })}>
            <FileText aria-hidden size={14} />
            {fields.map(human).join(", ")} · {record.id !== c.id && `Version ${effective(record)} · `}p. {page}
          </button>
        ))}
      </div>}
    </>;
  }
  return (
    <section aria-label="Alerts & Insights" className="mb-5 space-y-4">
      <h2 className="text-base font-semibold">Alerts &amp; Insights</h2>
      {headline && <p className="rounded-md border border-amber-300 bg-amber-100 px-3 py-2 text-sm font-semibold text-amber-950">
        {headline}
      </p>}
      <div className={`rounded-md border p-4 ${critical
        ? "contract-alert-critical border-status-critical/50 bg-status-critical/5"
        : c.urgency === "one_month" ? "border-orange-300 bg-orange-50/60"
          : "border-border-hairline"}`}>
        <h3 className={`mb-2 flex items-center gap-2 font-semibold ${critical ? "text-status-critical" : state === "due" || c.urgency === "three_month" || c.urgency === "one_month" ? "text-amber-900" : ""}`}>
          <CalendarClock aria-hidden size={17} />
          {alertLabel(c)}
          {dates.timeLeft && c.urgency !== "critical" && ` · ${dates.timeLeft === "0 days" ? "Today" : `${dates.timeLeft} left`}`}
        </h3>
        {explain(alertInsight)}
        <dl className="mt-3 grid gap-3 border-t border-border-hairline pt-3 text-xs sm:grid-cols-2 lg:grid-cols-3">
          {[
            [dates.kind === "expired" || dates.kind === "unknown" ? "End date" : human(dates.kind), dates.date ?? "Not recorded"],
            ["Renewal terms", `${human(t.renewalType ?? "unknown")}${t.renewalType !== "none" && t.renewalTermMonths
              ? ` · ${t.renewalTermMonths} mo` : ""}`],
            ["Signed", t.signedDate ? `${t.signedDate}${t.executionStatus ? ` · ${human(t.executionStatus)}` : ""}`
              : (t.executionStatus ? human(t.executionStatus) : "Not recorded")],
            ["Alert from", dates.alertDate ?? (dates.rolling ? "Rolling term" : "Not calculated")],
            [t.renewalType === "option_to_renew" ? "Option exercise deadline" : "Notice deadline", dates.noticeDeadline
              ? `${dates.noticeDeadline} · ${t.nonRenewalNoticeMaxDays && t.nonRenewalNoticeDays && t.nonRenewalNoticeMaxDays > t.nonRenewalNoticeDays
                ? `${t.nonRenewalNoticeDays}–${t.nonRenewalNoticeMaxDays}` : t.nonRenewalNoticeDays} days`
              : "Not calculated"],
          ].map(([key, value]) => <div key={key}>
            <dt className="text-text-secondary">{key}</dt>
            <dd className="mt-1 font-medium tabular-nums">{value}</dd>
          </div>)}
        </dl>
      </div>
      {legacyFlags.length > 0 && <div className="rounded-md border border-amber-200 bg-amber-50/50 px-4">
        <h3 className="flex items-center gap-2 pt-3 font-semibold text-amber-900">
          <Flag aria-hidden size={16} />Legacy — rates or escalation may need negotiation ({legacyFlags.length})
        </h3>
        <ol className="list-decimal divide-y divide-amber-200 pl-5 marker:font-medium marker:text-amber-900">
          {legacyFlags.map((flag) => <li className="py-3" key={flag.reason}>{explain(flag)}</li>)}
        </ol>
      </div>}
      {dataFlags.length > 0 && <div className="rounded-md border border-sky-200 bg-sky-50/50 px-4">
        <h3 className="flex items-center gap-2 pt-3 font-semibold text-sky-950">
          <Flag aria-hidden size={16} />Check data — confirm missing or unclear terms ({dataFlags.length})
        </h3>
        <ol className="list-decimal divide-y divide-sky-200 pl-5 marker:font-medium marker:text-sky-950">
          {dataFlags.map((flag) => <li className="py-3" key={flag.reason}>{explain(flag)}</li>)}
        </ol>
      </div>}
      {billsHealthcare(t) && <div className="space-y-2 rounded-md bg-surface-2 p-4">
        <h3 className="font-semibold">Healthcare rate history</h3>
        <p>Current: {healthcareLabel(t)}{c.manualRate && " · Manual rate"}</p>
        {previous?.confirmedTerms && <p>Previous ({effective(previous)}): {healthcareLabel(previous.confirmedTerms)}</p>}
        <p className="text-text-secondary">{history.lastIncrease && "Last increase · "}{historyLabel(history)}</p>
        {c.manualReason && <p className="break-words">Manual correction: {c.manualReason}</p>}
        <div className="flex flex-wrap gap-2 pt-1">
          {relevantFields(t).has("fringeHealthcare") &&
            <button disabled={disabled} className={button} onClick={() => edit("rate")}>Update healthcare rate</button>}
          <button disabled={disabled} className={button} onClick={() => edit("date")}>Correct last increase date</button>
        </div>
      </div>}
      {inherited && <InheritedPage {...inherited} dismiss={() => setInherited(null)} />}
    </section>
  );
}
