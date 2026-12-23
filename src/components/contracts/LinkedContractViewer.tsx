"use client";

import { useState } from "react";
import { downloadObject } from "@/lib/contracts/contracts";
import type { ContractView } from "@/lib/contracts/list";
import { documentKind, effective } from "@/lib/contracts/versions";
import { ContractViewer, useViewer } from "./ContractViewer";
import { button } from "./TermFields";

export function LinkedContractViewer({ documents, currentId, page = 1, downloads = false }: {
  documents: ContractView[];
  currentId: string;
  page?: number;
  downloads?: boolean;
}) {
  const stamp = `${currentId}:${page}`;
  const [selection, setSelection] = useState({ stamp, selectedId: currentId });
  if (selection.stamp !== stamp) setSelection({ stamp, selectedId: currentId });
  const selectedId = selection.stamp === stamp ? selection.selectedId : currentId;
  const setSelectedId = (next: string) => setSelection({ stamp, selectedId: next });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const selected = documents.find((item) => item.id === selectedId) ?? documents.find((item) => item.id === currentId) ?? documents[0];
  const viewer = useViewer(selected ?? documents[0], selected?.id === currentId ? page : 1);
  if (!selected) return null;
  async function download(path: string, name: string) {
    setBusy(true);
    setError(false);
    try { await downloadObject(path, name); } catch { setError(true); } finally { setBusy(false); }
  }
  return (
    <div className="space-y-3">
      {documents.length > 1 && (
        <div className="rounded-md border border-border-hairline bg-surface-2 p-3">
          <p className="mb-2 text-xs font-medium text-text-secondary">Linked documents · original, renewal, amendment, replacement</p>
          <div className="flex flex-wrap gap-2" role="tablist" aria-label="Linked contract documents">
            {documents.map((item) => {
              const active = item.id === selected.id;
              return (
                <button key={item.id} type="button" role="tab" aria-selected={active}
                  onClick={() => setSelectedId(item.id)}
                  className={`rounded-md border px-2.5 py-1.5 text-left text-xs ${active
                    ? "border-series-1 bg-series-1/10 text-series-1"
                    : "border-border-hairline text-text-secondary hover:bg-surface-1"}`}>
                  <span className="block font-medium">{documentKind(item)}</span>
                  <span className="block">{effective(item) ?? "Date unknown"}</span>
                </button>
              );
            })}
          </div>
          <p className="mt-2 break-all text-xs text-text-secondary">{selected.fileName}</p>
        </div>
      )}
      {downloads && (
        <div className="flex flex-wrap gap-2">
          <button className={button} disabled={busy} onClick={() => download(selected.storagePath, selected.fileName)}>Download original</button>
          {selected.kind === "docx" && selected.viewerPath && (
            <button className={button} disabled={busy} onClick={() => download(selected.viewerPath!, "converted.pdf")}>Download converted PDF</button>
          )}
        </div>
      )}
      {error && <p role="alert" className="text-status-critical">Could not download this document. Refresh and retry.</p>}
      <ContractViewer viewer={viewer} scanned={selected.extraction?.document.scanned} />
    </div>
  );
}
