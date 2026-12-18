"use client";

import { useEffect, useRef, useState, type DragEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FolderUp, Upload, X } from "lucide-react";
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
const buttonClass = "rounded-md border border-border-hairline bg-surface-1 px-3 py-2 text-sm font-medium hover:bg-surface-2 disabled:opacity-50";

function isContractFile(name: string) {
  const lower = name.toLowerCase();
  return lower.endsWith(".pdf") || lower.endsWith(".docx");
}

function readEntries(reader: FileSystemDirectoryReader) {
  return new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
}

function readFileEntry(entry: FileSystemFileEntry) {
  return new Promise<File>((resolve, reject) => entry.file(resolve, reject));
}

/** Collect PDF/DOCX from a dropped folder tree (Chrome / Edge / Safari). */
async function filesFromDirectoryEntry(entry: FileSystemDirectoryEntry, out: File[]) {
  const reader = entry.createReader();
  let batch = await readEntries(reader);
  while (batch.length) {
    for (const child of batch) {
      if (child.isFile) {
        const file = await readFileEntry(child as FileSystemFileEntry);
        if (isContractFile(file.name)) out.push(file);
      } else if (child.isDirectory) {
        await filesFromDirectoryEntry(child as FileSystemDirectoryEntry, out);
      }
    }
    batch = await readEntries(reader);
  }
}

async function filesFromDataTransfer(data: DataTransfer): Promise<File[]> {
  const items = data.items;
  if (!items?.length) return Array.from(data.files).filter((file) => isContractFile(file.name));
  const files: File[] = [];
  const entries: FileSystemEntry[] = [];
  for (let i = 0; i < items.length; i++) {
    const entry = items[i].webkitGetAsEntry?.();
    if (entry) entries.push(entry);
  }
  if (!entries.length) return Array.from(data.files).filter((file) => isContractFile(file.name));
  for (const entry of entries) {
    if (entry.isFile) {
      const file = await readFileEntry(entry as FileSystemFileEntry);
      if (isContractFile(file.name)) files.push(file);
    } else if (entry.isDirectory) {
      await filesFromDirectoryEntry(entry as FileSystemDirectoryEntry, files);
    }
  }
  return files;
}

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
  const filesInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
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

  async function ingest(list: FileList | File[]) {
    const all = Array.from(list);
    const contractsOnly = all.filter((file) => isContractFile(file.name));
    if (!contractsOnly.length) {
      setLimitMessage(all.length
        ? "No PDF or DOCX files found in that selection."
        : "");
      setChecking(false);
      return;
    }
    const previous = bulk ? rows : [];
    const available = (bulk ? BULK_MAX_FILES : 1) - previous.length;
    if (available <= 0) {
      setLimitMessage(bulk ? "Only 50 files per upload — add the rest in another batch." : "Only one file can be uploaded here.");
      setChecking(false);
      return;
    }
    const picked = contractsOnly.slice(0, available);
    const skippedOther = all.length - contractsOnly.length;
    const skippedCap = contractsOnly.length - picked.length;
    const parts = [
      skippedCap > 0 ? (bulk ? `Only 50 files per upload — ${skippedCap} left for another batch.` : "Only one file can be uploaded here.") : "",
      skippedOther > 0 ? `${skippedOther} non-PDF/DOCX file${skippedOther === 1 ? "" : "s"} skipped.` : "",
    ].filter(Boolean);
    setLimitMessage(parts.join(" "));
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

  async function pick(list: FileList | File[]) {
    if (checking || busy) return;
    await ingest(list);
  }

  async function onDrop(event: DragEvent) {
    event.preventDefault();
    if (checking || busy) return;
    setChecking(true);
    try {
      const files = bulk
        ? await filesFromDataTransfer(event.dataTransfer)
        : Array.from(event.dataTransfer.files);
      await ingest(files);
    } catch {
      setLimitMessage("Could not read that drop. Try Browse files or Choose folder.");
      setChecking(false);
    }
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
      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => void onDrop(e)}
        className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border-hairline bg-surface-2 px-4 py-6 text-center"
      >
        <Upload className="h-5 w-5 text-series-1" />
        <div>
          <p className="font-medium">
            {checking
              ? "Checking for duplicates…"
              : bulk
                ? "Drop files or a folder here"
                : "Drop a file here or browse"}
          </p>
          <p className="mt-1 text-xs text-text-muted">
            PDF or DOCX · Up to 20 MB each{bulk ? " · 50 files per batch · nested folders OK" : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            className={buttonClass}
            disabled={busy || checking}
            onClick={() => filesInput.current?.click()}
          >
            Browse files
          </button>
          {bulk && (
            <button
              type="button"
              className={buttonClass}
              disabled={busy || checking}
              onClick={() => folderInput.current?.click()}
            >
              <span className="inline-flex items-center gap-1.5">
                <FolderUp className="h-4 w-4" />
                Choose folder
              </span>
            </button>
          )}
        </div>
        <input
          ref={filesInput}
          className="sr-only"
          type="file"
          multiple={bulk}
          accept={ACCEPT}
          disabled={busy || checking}
          onChange={(event) => {
            if (event.target.files) void pick(event.target.files);
            event.target.value = "";
          }}
        />
        {bulk && (
          <input
            ref={(el) => {
              folderInput.current = el;
              if (el) el.setAttribute("webkitdirectory", "");
            }}
            className="sr-only"
            type="file"
            multiple
            disabled={busy || checking}
            onChange={(event) => {
              if (event.target.files) void pick(event.target.files);
              event.target.value = "";
            }}
          />
        )}
      </div>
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
