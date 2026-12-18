"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useAppDialog } from "@/components/AppDialog";
import { useAuthedUser } from "@/lib/UserContext";
import { downloadObject } from "@/lib/contracts/contracts";
import { deleteReport, subscribeReports, type SavedReport } from "@/lib/contracts/reportStore";
import { button } from "@/components/contracts/TermFields";

export default function ReportsPage() {
  const { persona } = useAuthedUser();
  return <SavedReports key={persona.id} uid={persona.id} />;
}

function SavedReports({ uid }: { uid: string }) {
  const { confirm } = useAppDialog();
  const [reports, setReports] = useState<SavedReport[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => subscribeReports(uid, setReports, () => {
    setReports(null);
    setError("Unable to load saved reports.");
  }), [uid]);
  async function action(report: SavedReport, remove = false) {
    if (remove && !await confirm({
      title: "Delete report",
      message: `Delete ${report.name}?`,
      confirmLabel: "Delete",
      danger: true,
    })) return;
    setBusy(true);
    setError("");
    try {
      if (remove) await deleteReport(report);
      else await downloadObject(report.storagePath, report.name);
    } catch {
      setError("Could not complete this action. Try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="space-y-5 p-5 text-sm text-text-primary">
      <Link href="/contracts" className="text-series-1 hover:underline">← Contract Management System</Link>
      <h1 className="text-lg font-semibold">Saved reports</h1>
      {error && <p role="alert" className="text-status-critical">{error}</p>}
      {!error && !reports && <p role="status">Loading reports…</p>}
      {reports?.length === 0 && <p>No reports saved yet.</p>}
      <ul className="divide-y divide-border-hairline rounded-lg bg-surface-1">
        {reports?.map((report) => <li key={report.id} className="flex flex-wrap items-center gap-3 p-4">
          <div className="min-w-0 flex-1">
            <p className="break-words font-medium">{report.name}</p>
            <p className="text-xs text-text-secondary">{report.createdByName} · {report.createdAt.toLocaleString()}</p>
          </div>
          <button className={button} disabled={busy} onClick={() => action(report)}>Download</button>
          <button className={`${button} text-status-critical`} disabled={busy} onClick={() => action(report, true)}>Delete</button>
        </li>)}
      </ul>
    </main>
  );
}
