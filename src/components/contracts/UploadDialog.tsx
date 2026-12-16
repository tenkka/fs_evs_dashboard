"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Upload, X } from "lucide-react";
import { useAuthedUser } from "@/lib/UserContext";
import { ACCEPT, BULK_MAX_FILES } from "@/lib/contracts/constants";
import { contractHash, findDuplicates, uploadContract, validateContractFile } from "@/lib/contracts/contracts";
import type { ContractView } from "@/lib/contracts/list";
import { statusLabel } from "@/lib/contracts/status";
import type { ContractRecord } from "@/lib/contracts/transactions";
import type { VersionDraft } from "@/lib/contracts/types";
import { DuplicateContractError } from "@/lib/contracts/uploadReservation";
import type { FacilityDoc } from "@/lib/firestoreFacilities";
import { UploadAgreement } from "./UploadAgreement";

type Row = {
  file: File;
  selected: boolean;
  hash: string;
  duplicateOf?: number;
  existing?: ContractRecord;
  progress: number;
  stage: "ready" | "invalid" | "uploading" | "failed" | "queued" | "skipped";
  message?: string;
};
const emptyDraft: VersionDraft = { relationship: null, targetId: null, effectiveDate: null };
const inputClass = "mt-1 block w-full rounded-md border border-border-hairline bg-surface-1 px-3 py-2";
const actionClass = "rounded-md bg-series-1 px-4 py-2 font-medium text-white hover:opacity-90 disabled:opacity-50";

function DuplicateDetails({ contract }: { contract: ContractRecord }) {
  return (
    <span className="block break-words">
      <strong>{contract.title}</strong> · {contract.uploadPending ? "Uploading…" : statusLabel(contract)} · Uploaded{" "}
      {contract.uploadedAt.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
    </span>
  );
}

export function UploadDialog({ mode, contracts, facilities, onClose }: {
  mode: "single" | "bulk";
  contracts: ContractView[];
  facilities: FacilityDoc[];
  onClose: () => void;
}) {
  const bulk = mode === "bulk";
  const { persona } = useAuthedUser();
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const controller = useRef<AbortController | null>(null);
  const batchId = useRef("");
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [clientName, setClientName] = useState("");
  const [facilityId, setFacilityId] = useState("");
  const [draft, setDraft] = useState(emptyDraft);
  const [notice, setNotice] = useState("");
  const [limitMessage, setLimitMessage] = useState("");
  // Continue checking the live list until each transfer starts. A concurrent
  // reservation may not be visible here until its upload finishes.
  const matches = rows.map((row) => row.hash && row.stage !== "uploading" && row.stage !== "queued"
    ? findDuplicates(row.hash, contracts)[0] ?? row.existing : undefined);
  const existing = bulk ? undefined : matches[0];
  const selected = rows.filter((row, i) => row.selected && !matches[i] &&
    (row.stage === "ready" || (!bulk && row.stage === "failed")));
  const target = contracts.find((c) => c.id === draft.targetId);
  const needsTarget = !!draft.relationship && draft.relationship !== "independent";
  const rescan = draft.relationship === "duplicate";
  const missingTarget = needsTarget && (!target || (!rescan && !target.confirmedTerms));

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => {
      controller.current?.abort();
      element.close();
    };
  }, []);

  async function pick(files: FileList) {
    if (checking || busy || !files.length) return;
    const previous = bulk ? rows : [];
    const available = (bulk ? BULK_MAX_FILES : 1) - previous.length;
    const picked = Array.from(files).slice(0, available);
    setLimitMessage(files.length > available
      ? bulk ? "Only 50 files per upload — add the rest in another batch." : "Only one file can be uploaded here."
      : "");
    setNotice("");
    setDraft(emptyDraft);
    setChecking(true);
    const next = [...previous];
    // Hash sequentially: reading fifty 20 MB files at once could allocate a gigabyte.
    for (const file of picked) {
      const row: Row = { file, hash: "", selected: false, progress: 0, stage: "invalid" };
      const problem = validateContractFile(file);
      if (problem) row.message = problem;
      else {
        try {
          row.hash = await contractHash(file);
          const prior = next.findIndex((entry) => entry.hash === row.hash);
          if (prior >= 0) {
            row.stage = "skipped";
            row.duplicateOf = prior;
          } else {
            row.selected = true;
            row.stage = "ready";
          }
        } catch {
          row.message = "Could not read this file. Select it again.";
        }
      }
      next.push(row);
    }
    setRows(next);
    setChecking(false);
  }

  function update(index: number, changes: Partial<Row>) {
    setRows((current) => current.map((row, i) => i === index ? { ...row, ...changes } : row));
  }

  async function transfer(items: Row[]) {
    if (busy || checking || !items.length || missingTarget || rescan) return;
    setBusy(true);
    setNotice("");
    const abort = new AbortController();
    controller.current = abort;
    if (bulk && !batchId.current) batchId.current = crypto.randomUUID();
    const pending = items.map((item) => rows.indexOf(item));
    let count = 0;
    async function worker() {
      while (pending.length && !abort.signal.aborted) {
        const index = pending.shift()!;
        update(index, { stage: "uploading", message: undefined, progress: 0 });
        try {
          const id = await uploadContract(rows[index].file, persona, {
            ...(bulk ? { mode: "bulk" as const, batchId: batchId.current } : {
              mode: "single" as const, clientName, facilityId,
              versionDraft: draft.relationship || target ? draft : null,
            }),
            signal: abort.signal,
            onProgress: (progress) => update(index, { progress }),
          });
          count++;
          update(index, { stage: "queued", selected: false, progress: 100 });
          if (!bulk) router.push(`/contracts/${id}`);
        } catch (error) {
          if (error instanceof DuplicateContractError) {
            update(index, { stage: "skipped", selected: false, existing: error.existing });
          } else {
            update(index, { stage: "failed", message: abort.signal.aborted ? "Transfer cancelled." : "Upload failed." });
          }
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(3, pending.length) }, worker));
    if (bulk && count) setNotice(`${count} contract${count === 1 ? "" : "s"} queued for AI. Keep Contract Manager open while they're processed.`);
    setBusy(false);
  }

  const content = existing ? (
    <div role="alert">
      <DuplicateDetails contract={existing} />
      {existing.uploadPending && <p className="mt-2 text-text-secondary">Open the existing contract when its upload finishes.</p>}
      <div className="mt-5 flex justify-end gap-3">
        <button className="px-2 py-2 text-text-secondary" onClick={onClose}>Cancel</button>
        {existing.uploadPending ? <button disabled className={actionClass}>Open existing</button> :
          <Link className={actionClass} href={`/contracts/${existing.id}`}>Open existing</Link>}
      </div>
    </div>
  ) : (
    <>
      <label onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void pick(e.dataTransfer.files); }}
        className="flex cursor-pointer flex-col items-center gap-1 rounded-lg border border-dashed border-border-hairline bg-surface-2 px-4 py-6 text-center focus-within:ring-2 focus-within:ring-series-1">
        <Upload className="mb-1 h-5 w-5 text-series-1" />
        <span className="font-medium">{checking ? "Checking for duplicates…" : `Drop ${bulk ? "files" : "a file"} here or browse`}</span>
        <span className="text-xs text-text-muted">PDF or DOCX · Up to 20 MB each{bulk ? " · 50 files per batch" : ""}</span>
        <input className="sr-only" type="file" multiple={bulk} accept={ACCEPT} disabled={busy || checking}
          onChange={(event) => { if (event.target.files) void pick(event.target.files); event.target.value = ""; }} />
      </label>
      {limitMessage && <p role="alert" className="mt-2 text-status-critical">{limitMessage}</p>}
      <ul className="mt-3 max-h-64 divide-y divide-border-hairline overflow-auto">
        {rows.map((row, i) => (
          <li key={i} className="flex items-start gap-3 py-2">
            {bulk && <input aria-label={`Select ${row.file.name}`} type="checkbox" className="mt-1" checked={row.selected && !matches[i]}
              disabled={checking || busy || !!matches[i] || row.stage !== "ready"} onChange={(e) => update(i, { selected: e.target.checked })} />}
            <div className="min-w-0 flex-1 break-words">
              <span className="font-medium">{row.file.name}</span>
              {bulk && matches[i] && (
                <div className="text-xs text-text-secondary">
                  Contract already present · Skipped
                  <DuplicateDetails contract={matches[i]} />
                  {!matches[i].uploadPending && <Link className="text-series-1 underline" target="_blank" rel="noopener noreferrer"
                    href={`/contracts/${matches[i].id}`}>Open existing</Link>}
                </div>
              )}
              {bulk && !matches[i] && row.duplicateOf != null && (
                <p className="text-xs text-text-secondary">Skipped · Same file as row {row.duplicateOf + 1} ({rows[row.duplicateOf].file.name})</p>
              )}
              {!matches[i] && row.message && <p role="alert" className="text-status-critical">{row.message}</p>}
              {row.stage === "uploading" && <progress aria-label="Upload progress" value={row.progress} max={100} className="block w-full accent-series-1" />}
            </div>
            {row.stage === "queued" && <span className="text-status-good">Queued</span>}
            {bulk && row.stage === "failed" && !matches[i] && <button disabled={busy || checking} className="text-series-1" onClick={() => transfer([row])}>Retry</button>}
          </li>
        ))}
      </ul>
      {bulk && rows.length > 0 && <p className="mt-2 text-text-secondary">Choose the relationship for each contract during review.</p>}
      {!bulk && (
        <fieldset disabled={busy || checking} className="mt-3 space-y-3">
          <label className="block">Client name (optional)
            <input className={inputClass} value={clientName} onChange={(e) => { setClientName(e.target.value); setDraft(emptyDraft); }} />
          </label>
          <label className="block">Facility (optional)
            <select className={inputClass} value={facilityId} onChange={(e) => { setFacilityId(e.target.value); setDraft(emptyDraft); }}>
              <option value="">No facility</option>
              {facilities.map((f) => <option value={f.id} key={f.id}>{f.name}</option>)}
            </select>
          </label>
          {!checking && rows[0]?.hash && (contracts.length > 0 || needsTarget) && (
            <UploadAgreement key={`${facilityId}:${clientName}`} contracts={contracts} facilities={facilities} clientName={clientName} facilityId={facilityId}
              draft={draft} onChange={setDraft} />
          )}
        </fieldset>
      )}
      {notice && <p role="status" className="mt-3 rounded-md bg-series-1/10 p-3">{notice}</p>}
      <div className="mt-5 flex justify-end gap-3">
        <button className="px-2 py-2 text-text-secondary" onClick={() => busy ? controller.current?.abort() : onClose()}>
          {busy ? "Cancel transfers" : "Close"}
        </button>
        {rescan && target ? <Link className={actionClass} href={`/contracts/${target.id}`}>Open existing</Link> :
          <button className={actionClass} disabled={busy || checking || missingTarget || !selected.length}
            onClick={() => transfer(selected)}>
            {busy ? "Uploading…" : bulk ? `Upload ${selected.length} contract${selected.length === 1 ? "" : "s"}`
              : rescan ? "Open existing" : rows[0]?.stage === "failed" ? "Retry" : "Upload & analyze"}
          </button>}
      </div>
    </>
  );

  return (
    <dialog ref={dialog} aria-labelledby="upload-title" onCancel={(event) => {
      event.preventDefault();
      if (busy) controller.current?.abort();
      else onClose();
    }} className="m-auto max-h-[90dvh] w-[min(36rem,94vw)] rounded-xl bg-surface-1 p-5 text-sm text-text-primary shadow-xl backdrop:bg-black/40">
      <div className="mb-4 flex items-center justify-between">
        <h2 id="upload-title" className="text-lg font-semibold" aria-live="polite">
          {existing ? "Contract already present" : bulk ? "Bulk upload" : "Upload contract"}
        </h2>
        <button aria-label="Close" className="rounded p-1 hover:bg-surface-2 disabled:opacity-40" disabled={busy} onClick={onClose}>
          <X className="h-5 w-5" />
        </button>
      </div>
      {content}
    </dialog>
  );
}
