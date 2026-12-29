"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAppDialog } from "@/components/AppDialog";
import { useAuthedUser } from "@/lib/UserContext";
import { archiveContract, unarchiveContract } from "@/lib/contracts/contracts";
import { versionChangeCount } from "@/lib/contracts/comparison";
import { billsHealthcare, healthcareLabel } from "@/lib/contracts/terms";
import { historyLabel, initialHistory } from "@/lib/contracts/healthcare";
import { effective, linkedDocuments, timeline } from "@/lib/contracts/versions";
import { isTracked, statusLabel } from "@/lib/contracts/status";
import { useContracts } from "@/lib/contracts/contractsStore";
import type { ContractView } from "@/lib/contracts/list";
import { useViewer } from "./ContractViewer";
import { LinkedContractViewer } from "./LinkedContractViewer";
import { ContractActions } from "./ContractActions";
import { ContractInsights } from "./ContractInsights";
import { HistoryTab } from "./HistoryTab";
import { NotesTab } from "./NotesTab";
import { RevenueTab } from "./RevenueTab";
import { ReviewForm } from "./ReviewForm";
import { TermComparison } from "./TermComparison";
import { button, human, TermFields } from "./TermFields";

const tabs = ["Overview", "Revenue", "Document", "Version history", "Attach Notes", "History"] as const;
type Reason = NonNullable<ContractView["archivedReason"]>;

export function ContractOverview({ contract: c }: { contract: ContractView }) {
  const { persona } = useAuthedUser();
  const { confirm } = useAppDialog();
  const router = useRouter();
  const [tab, setTab] = useState<typeof tabs[number]>("Overview");
  const [notesDirty, setNotesDirty] = useState(false);
  const [editing, setEditing] = useState<"general" | "rate" | "date" | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const viewer = useViewer(c);
  const [docPage, setDocPage] = useState(1);
  const { contracts } = useContracts();
  const versions = timeline(contracts ?? [], c);
  const documents = linkedDocuments(contracts ?? [], c, c.previousVersionId, c.relationship);
  const t = c.confirmedTerms!;
  const archived = c.status === "archived";
  const running = c.status === "queued" || c.status === "processing";
  const hint = running ? "Wait for the AI re-run to finish" : undefined;
  if (editing && !running && !archived) {
    return <ReviewForm contract={c} initial={t} focusField={editing} fill
      onClose={() => { setEditing(null); setTab("Overview"); }} />;
  }
  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError(false);
    try { await action(); } catch { setError(true); } finally { setBusy(false); }
  }
  async function leaveNotes(next: () => void) {
    if (notesDirty && !await confirm({
      title: "Discard changes", message: "You have unsaved notes. Leave and discard them?", confirmLabel: "Discard", danger: true,
    })) return;
    setNotesDirty(false);
    next();
  }
  function jump(page: number) {
    viewer.jump(page);
    setDocPage(page);
    if (viewer.source?.mode !== "url") setTab("Document");
    document.querySelector("[data-app-scroll]")?.scrollTo({ top: 0 });
  }
  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
      {running && <p role="status" className="rounded-md bg-series-1/10 p-3">AI re-run in progress… Confirmed terms remain in effect.</p>}
      {c.status === "failed" && <p role="alert" className="text-status-critical">AI re-run failed: {c.processingError}</p>}
      {archived && <p>Archived: {c.archivedReason}</p>}
      {c.status === "scheduled" && <p>Scheduled for {c.effectiveDate}. Excluded from current alerts, revenue and reports.</p>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Contract details" className="flex flex-wrap gap-2">
          {tabs.map((name) => <button key={name} aria-pressed={tab === name} onClick={() => { if (name !== tab) void leaveNotes(() => setTab(name)); }}
            className={`border-b-2 px-3 py-2 font-medium ${tab === name ? "border-series-1 text-series-1" : "border-transparent text-text-secondary"}`}>
            {name}
          </button>)}
        </nav>
        <div className="flex flex-wrap items-center gap-2">
          {!archived && <button className={button} disabled={busy || running} title={hint} onClick={() => void leaveNotes(() => setEditing("general"))}>Edit</button>}
          <ContractActions contract={c} disabled={busy} />
          {!c.supersededById && c.status !== "scheduled" && (archived ? <button className={button} disabled={busy} onClick={() => perform(() => unarchiveContract(c, persona))}>Unarchive</button>
            : <select className={button} title={hint} aria-label="Archive reason" value="" disabled={busy || running || c.status === "failed"}
              onChange={(e) => {
                const reason = e.target.value as Reason;
                if (!reason) return;
                void confirm({
                  title: "Archive contract",
                  message: `Archive this contract as ${human(reason)}?`,
                  confirmLabel: "Archive",
                  danger: true,
                }).then((ok) => { if (ok) void perform(() => archiveContract(c, reason, persona)); });
              }}>
              <option value="" disabled>Archive</option>
              {["expired", "terminated", "superseded", "other"].map((reason) => <option key={reason} value={reason}>{human(reason)}</option>)}
            </select>)}
        </div>
      </div>
      {error && <p role="alert" className="text-status-critical">Could not complete the action. Refresh and retry.</p>}
      <section className="rounded-lg border border-border-hairline bg-surface-1 p-5">
        {tab === "Overview" && <>
          <p className="mb-4 text-text-secondary">{human(c.relationship ?? "independent")} · Effective {effective(c) ?? "date unknown"} ·{" "}
            <button className="text-series-1 hover:underline" onClick={() => setTab("Version history")}>Version history ({versions.length})</button></p>
          {isTracked(c) ? <ContractInsights contract={c} versions={versions} jump={jump} edit={setEditing} disabled={busy || running} />
            : billsHealthcare(t) && <div className="mb-5 space-y-2 rounded-md bg-surface-2 p-4">
            <p>Healthcare: {healthcareLabel(t)} {c.manualRate && "· Manual rate"} · Last increase: {t.lastHealthcareIncreaseDate ?? "Not recorded"}</p>
            <p>{historyLabel(c.healthcareHistory ?? initialHistory(t))}</p>
            {c.manualReason && <p className="break-words">Manual correction: {c.manualReason}</p>}
          </div>}
          <TermFields terms={t} extraction={c.extraction} jump={jump}
            amendmentFields={c.relationship === "amendment" ? c.amendmentFields : undefined} />
        </>}
        {tab === "Revenue" && <RevenueTab contract={c} />}
        {tab === "Attach Notes" && <NotesTab contract={c} contracts={contracts ?? []} onDirty={setNotesDirty}
          onOpenDocument={(id, page) => void leaveNotes(() => id === c.id ? jump(page ?? 1) : router.push(`/contracts/${id}`))} />}
        {tab === "History" && <HistoryTab id={c.id} />}
        {tab === "Version history" && <ol className="space-y-4">
          {versions.map((v, i) => {
            const before = versions[i - 1];
            return <li key={v.id} className="space-y-2 border-l-2 border-border-hairline pl-4">
              <p className="font-semibold">{effective(v) ?? "Date unknown"} · {human(v.relationship ?? "independent")} · {
                isTracked(v) ? "Current" : v.archivedReason === "superseded" ? "Superseded" : statusLabel(v)}</p>
              <Link className="break-all text-series-1 hover:underline" href={`/contracts/${v.id}`}>{v.title} · {v.fileName}</Link>
              {before && <details>
                <summary className="cursor-pointer">Compare terms · {versionChangeCount(before.confirmedTerms, v.confirmedTerms!, v)} fields changed</summary>
                <TermComparison current={v} previous={before} proposed={v.confirmedTerms!} records={versions}
                  effectiveDate={effective(v)} amendment={v.relationship === "amendment"} changedFields={v.amendmentFields ?? []} />
              </details>}
            </li>;
          })}
        </ol>}
        {tab === "Document" && <LinkedContractViewer documents={documents} currentId={c.id} page={docPage} downloads />}
      </section>
    </div>
  );
}
