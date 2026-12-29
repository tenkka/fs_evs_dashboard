"use client";

import { useState } from "react";
import { ContractViewer, useViewer } from "@/components/contracts/ContractViewer";
import { button } from "@/components/contracts/TermFields";
import { useAuthedUser } from "@/lib/UserContext";
import { useContracts } from "@/lib/contracts/contractsStore";
import { notesChain, taskDocuments, type TaskDocument, type TaskRecord } from "@/lib/contracts/notes";
import { errorText } from "@/lib/contracts/notesStore";
import { refreshTaskDocuments } from "@/lib/contracts/tasks";

function Pdf({ doc }: { doc: TaskDocument }) {
  const viewer = useViewer({ id: doc.contractId, viewerPath: doc.viewerPath }, 1, true);
  return <ContractViewer viewer={viewer} />;
}

function Refresh({ task }: { task: TaskRecord }) {
  const { persona } = useAuthedUser();
  const { contracts } = useContracts();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const anchor = contracts?.find((c) => c.id === task.contractId);
  if (!contracts || !anchor) return null;
  const latest = taskDocuments(notesChain(contracts, anchor));
  const key = (docs: TaskDocument[]) => docs.map((d) => `${d.contractId}|${d.viewerPath}|${d.label}|${d.effectiveDate}`).join(",");
  if (key(latest) === key(task.documents)) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-status-warning/15 p-3">
      <span>This agreement’s documents have changed.</span>
      <button type="button" className={button} disabled={busy} onClick={async () => {
        setBusy(true);
        setError("");
        try { await refreshTaskDocuments(persona, task.id, latest); }
        catch (e) { setError(errorText(e, "Could not refresh the documents.")); }
        finally { setBusy(false); }
      }}>{busy ? "Refreshing…" : "Refresh documents"}</button>
      {error && <p role="alert" className="w-full text-status-critical">{error}</p>}
    </div>
  );
}

export function TaskViewer({ task }: { task: TaskRecord }) {
  const { persona } = useAuthedUser();
  const [selectedId, setSelectedId] = useState(task.contractId);
  const admin = persona.role === "admin";
  if (task.status === "closed" && !admin) {
    return <p className="rounded-lg border border-border-hairline bg-surface-1 p-5 text-text-secondary">The contract PDF is no longer available because this task is closed.</p>;
  }
  const selected = task.documents.find((d) => d.contractId === selectedId) ?? task.documents[0];
  return (
    <div className="min-w-0 space-y-3">
      {admin && task.status === "open" && <Refresh task={task} />}
      {task.documents.length > 1 && (
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Contract documents">
          {task.documents.map((d) => {
            const active = d.contractId === selected?.contractId;
            return (
              <button key={d.contractId} type="button" role="tab" aria-selected={active} onClick={() => setSelectedId(d.contractId)}
                className={`rounded-md border px-2.5 py-1.5 text-left text-xs ${active
                  ? "border-series-1 bg-series-1/10 text-series-1" : "border-border-hairline text-text-secondary hover:bg-surface-1"}`}>
                <span className="block font-medium">{d.label}</span>
                <span className="block">{d.effectiveDate ?? "Date unknown"}</span>
              </button>
            );
          })}
        </div>
      )}
      {selected ? <Pdf key={`${selected.contractId}:${selected.viewerPath}`} doc={selected} />
        : <p className="rounded-lg border border-border-hairline bg-surface-1 p-5 text-text-secondary">No PDF is available for this contract.</p>}
    </div>
  );
}
