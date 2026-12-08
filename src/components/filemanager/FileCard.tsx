"use client";

import { useState } from "react";
import { Download, ExternalLink, File as FileIcon, FileSpreadsheet, FileText, Loader2 } from "lucide-react";
import { useAuthedUser } from "@/lib/UserContext";
import { downloadFile, formatBytes, openFile, useMyFiles } from "@/lib/fileManager";
import { chatKindOf } from "@/lib/assistant/fileTypes";
import type { AttachmentRef } from "@/lib/assistant/types";

export function FileTypeIcon({ name, className }: { name: string; className?: string }) {
  const kind = chatKindOf(name);
  if (kind === "pdf" || kind === "docx") return <FileText className={className} />;
  if (kind === "xlsx" || kind === "csv") return <FileSpreadsheet className={className} />;
  return <FileIcon className={className} />;
}

function describe(e: unknown, fallback: string): string {
  const code = (e as { code?: string } | null)?.code;
  if (code === "storage/unauthorized") return "You don't have permission to open this file.";
  if (code === "storage/object-not-found") return "This file no longer exists.";
  if (e instanceof Error && e.message) return e.message;
  return fallback;
}

/** A chat attachment / generated file with Open and Download. Shows "Deleted" only once the user's own
 * files have LOADED and this one isn't among them — never as a flash while loading. */
export function FileCard({ file }: { file: AttachmentRef }) {
  const { persona } = useAuthedUser();
  const { files } = useMyFiles(persona.id);
  // Prefer the live File Manager record over the copy stored inside the chat message — the same record
  // (storagePath, name) the File Manager page opens, so both places behave identically.
  const live = files?.find((f) => f.id === file.fileId) ?? null;
  const deleted = files !== null && !live;
  const target = { storagePath: live?.storagePath || file.storagePath, name: live?.name || file.name };
  const [busy, setBusy] = useState<"open" | "download" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onOpen = () => {
    if (deleted || busy) return;
    setError(null);
    setBusy("open");
    // openFile opens the new tab synchronously inside this click handler, before any await, so it is
    // never popup-blocked.
    openFile(target)
      .catch((e) => setError(describe(e, "Couldn't open this file.")))
      .finally(() => setBusy(null));
  };
  const onDownload = async () => {
    if (deleted || busy) return;
    setError(null);
    setBusy("download");
    try {
      await downloadFile(target);
    } catch (e) {
      setError(describe(e, "Couldn't download this file."));
    } finally {
      setBusy(null);
    }
  };

  const buttonClass =
    "flex h-7 shrink-0 items-center gap-1 rounded-md border border-border-hairline px-2 text-xs font-medium text-text-secondary hover:bg-surface-2 hover:text-text-primary disabled:opacity-40";

  return (
    <div className="w-full max-w-md text-left">
      <div className="flex items-center gap-2.5 rounded-md border border-border-hairline bg-surface-1 px-2.5 py-2 text-text-primary">
        <button
          type="button"
          onClick={onOpen}
          disabled={deleted}
          title={deleted ? undefined : `Open ${target.name}`}
          className="flex min-w-0 flex-1 items-center gap-2.5 text-left disabled:cursor-default"
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-series-1/10 text-series-1">
            <FileTypeIcon name={target.name} className="h-4 w-4" />
          </span>
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium hover:underline">{target.name}</span>
            <span className="block text-xs text-text-muted">{deleted ? "Deleted" : formatBytes(file.sizeBytes)}</span>
          </span>
        </button>
        <button type="button" onClick={onOpen} disabled={deleted || busy !== null} className={buttonClass}>
          {busy === "open" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ExternalLink className="h-3.5 w-3.5" />}
          Open
        </button>
        <button type="button" onClick={onDownload} disabled={deleted || busy !== null} className={buttonClass}>
          {busy === "download" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
          Download
        </button>
      </div>
      {error && <p className="mt-1 text-xs text-status-critical">{error}</p>}
    </div>
  );
}
