"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { AlertCircle, Check, Loader2, Paperclip, Send, Square, X } from "lucide-react";
import { useAuthedUser } from "@/lib/UserContext";
import { deleteManagedFile, processUpload, uploadChatFile, type ManagedFile } from "@/lib/fileManager";
import { CHAT_ACCEPT, CHAT_MAX_FILES, validateChatFile } from "@/lib/assistant/fileTypes";
import { FileTypeIcon } from "@/components/filemanager/FileCard";
import { NEW_CHAT, useAssistantRun } from "./AssistantRunProvider";

const ATTACH_TOOLTIP = "Attach files — PDF, Word (.docx), Excel (.xlsx), CSV, TXT · up to 20 MB, 5 per message";

type ChipStatus = "uploading" | "reading" | "ready" | "failed";
type Chip = { key: string; name: string; status: ChipStatus; pct: number; error: string | null; file: ManagedFile | null };

// Per-chip mutable bits the async pipeline and the remove button both read synchronously, so exactly
// one of them cleans up a file that was written just as the chip was removed.
type ChipHandle = { controller: AbortController; managed: ManagedFile | null; removed: boolean };

let chipCounter = 0;

/** Message bar: [📎] [auto-growing textarea] [Send | Stop]. The draft (text + chips) is cleared only once
 * the message is saved (onSaved), so a failed send leaves it in place. */
export function Composer({ chatId, onChatCreated }: { chatId: string | null; onChatCreated?: (id: string) => void }) {
  const { persona } = useAuthedUser();
  const { run, send, stop } = useAssistantRun();
  const viewKey = chatId ?? NEW_CHAT;
  const runHere = run?.chatId === viewKey;
  const runElsewhere = run !== null && !runHere;

  const [text, setText] = useState("");
  const [chips, setChips] = useState<Chip[]>([]);
  const [rejections, setRejections] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const handles = useRef(new Map<string, ChipHandle>());

  // Auto-grow between 1 and 8 rows.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const line = parseFloat(getComputedStyle(el).lineHeight) || 20;
    el.style.height = `${Math.min(el.scrollHeight, line * 8 + 16)}px`;
  }, [text]);

  // Leaving this chat cancels uploads still in flight (their pipeline removes anything half-written).
  // Ready files stay saved in File Manager › Chat uploads, unsent (chatId: null).
  useEffect(() => {
    const map = handles.current;
    return () => {
      for (const h of map.values()) {
        h.removed = true;
        h.controller.abort();
      }
    };
  }, []);

  const patchChip = useCallback((key: string, p: Partial<Chip>) => {
    setChips((cs) => cs.map((c) => (c.key === key ? { ...c, ...p } : c)));
  }, []);

  const startPipeline = useCallback(
    async (key: string, file: File) => {
      const h = handles.current.get(key);
      if (!h) return;
      try {
        const uploaded = await uploadChatFile(file, persona, (pct) => patchChip(key, { pct }), h.controller.signal);
        if (h.removed) {
          await deleteManagedFile(uploaded).catch(() => {});
          return;
        }
        h.managed = uploaded;
        patchChip(key, { status: "reading", file: uploaded });
        // Keep THIS returned object: the one from uploadChatFile still has anthropicFileId null.
        const ready = await processUpload(uploaded, h.controller.signal);
        if (h.removed) return; // the remove handler already deleted h.managed
        h.managed = ready;
        patchChip(key, { status: "ready", file: ready });
      } catch (e) {
        if (h.removed) return;
        patchChip(key, { status: "failed", error: e instanceof Error ? e.message : "Upload failed." });
      }
    },
    [persona, patchChip]
  );

  const addFiles = (list: FileList | File[] | null) => {
    if (!list) return;
    const files = Array.from(list);
    if (!files.length) return;
    const problems: string[] = [];
    let slots = CHAT_MAX_FILES - chips.length;
    const accepted: { key: string; file: File }[] = [];
    for (const f of files) {
      const problem = validateChatFile(f);
      if (problem) {
        problems.push(`${f.name}: ${problem}`);
        continue;
      }
      if (slots <= 0) {
        problems.push(`${f.name}: You can attach up to ${CHAT_MAX_FILES} files per message.`);
        continue;
      }
      slots--;
      accepted.push({ key: `chip-${++chipCounter}`, file: f });
    }
    setRejections(problems);
    if (!accepted.length) return;
    for (const a of accepted) handles.current.set(a.key, { controller: new AbortController(), managed: null, removed: false });
    setChips((cs) => [
      ...cs,
      ...accepted.map((a) => ({ key: a.key, name: a.file.name, status: "uploading" as const, pct: 0, error: null, file: null })),
    ]);
    for (const a of accepted) void startPipeline(a.key, a.file);
  };

  const removeChip = (key: string) => {
    const h = handles.current.get(key);
    setChips((cs) => cs.filter((c) => c.key !== key));
    handles.current.delete(key);
    if (!h) return;
    h.removed = true;
    h.controller.abort(); // cancels the UploadTask / the attachments request
    if (h.managed) void deleteManagedFile(h.managed).catch(() => {});
  };

  const readyFiles = chips.filter((c) => c.status === "ready" && c.file?.anthropicFileId).map((c) => c.file as ManagedFile);
  const allReady = chips.every((c) => c.status === "ready" && c.file?.anthropicFileId);
  const canSend = !run && allReady && (text.trim().length > 0 || readyFiles.length > 0);

  const submit = () => {
    if (!canSend) return;
    void send(
      { chatId, text, attachments: readyFiles },
      {
        onSaved: () => {
          // The files are now part of the message — clear the chips WITHOUT deleting them.
          setText("");
          handles.current.clear();
          setChips([]);
          setRejections([]);
        },
        onChatCreated,
      }
    );
  };

  const chipLabel = (c: Chip) =>
    c.status === "uploading" ? `Uploading ${c.pct}%` : c.status === "reading" ? "Reading file…" : c.status === "ready" ? "Ready" : `Failed: ${c.error}`;

  return (
    <div
      className={clsx(
        "shrink-0 border-t border-border-hairline bg-surface-1 px-3 py-3 md:px-5",
        dragging && "ring-2 ring-inset ring-series-1/50"
      )}
      onDragOver={(e) => {
        if (runElsewhere || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        if (runElsewhere) return;
        e.preventDefault();
        setDragging(false);
        addFiles(e.dataTransfer.files);
      }}
    >
      <div className="mx-auto max-w-3xl">
        {runElsewhere && <p className="mb-2 text-xs text-text-muted">The assistant is answering in another chat.</p>}

        {chips.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {chips.map((c) => (
              <span
                key={c.key}
                className={clsx(
                  "inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-xs",
                  c.status === "failed" ? "border-status-critical/40 text-status-critical" : "border-border-hairline text-text-secondary"
                )}
              >
                {c.status === "uploading" || c.status === "reading" ? (
                  <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                ) : c.status === "ready" ? (
                  <Check className="h-3 w-3 shrink-0 text-status-good" />
                ) : (
                  <AlertCircle className="h-3 w-3 shrink-0" />
                )}
                <FileTypeIcon name={c.name} className="h-3 w-3 shrink-0" />
                <span className="max-w-[10rem] truncate" title={c.name}>
                  {c.name}
                </span>
                <span className="text-text-muted">· {chipLabel(c)}</span>
                <button
                  onClick={() => removeChip(c.key)}
                  aria-label={`Remove ${c.name}`}
                  className="ml-0.5 rounded text-text-muted hover:text-text-primary"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        )}

        {rejections.length > 0 && (
          <ul className="mb-2 space-y-0.5 text-xs text-status-critical">
            {rejections.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        )}

        <div className="flex items-end gap-2">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={CHAT_ACCEPT}
            className="hidden"
            onChange={(e) => {
              addFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <div className="group relative">
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={runElsewhere || chips.length >= CHAT_MAX_FILES}
              aria-label="Attach files"
              className="flex h-[38px] w-[38px] items-center justify-center rounded-md border border-border-hairline bg-surface-2 text-text-secondary hover:text-text-primary disabled:opacity-50"
            >
              <Paperclip className="h-4 w-4" />
            </button>
            <span className="pointer-events-none absolute bottom-full left-0 mb-2 whitespace-nowrap rounded-md bg-surface-2 px-2.5 py-1.5 text-xs font-medium text-text-primary opacity-0 shadow-md transition-opacity group-hover:opacity-100">
              {ATTACH_TOOLTIP}
            </span>
          </div>
          <textarea
            ref={textareaRef}
            rows={1}
            value={text}
            disabled={runElsewhere}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            placeholder="Ask about the dashboard or the company…"
            aria-label="Message"
            className="max-h-60 min-h-[38px] flex-1 resize-none rounded-md border border-border-hairline bg-surface-2 px-3 py-2 text-sm text-text-primary disabled:opacity-60"
          />
          {runHere ? (
            <button
              onClick={stop}
              aria-label="Stop"
              title="Stop"
              className="flex h-[38px] items-center justify-center gap-1.5 rounded-md border border-border-hairline bg-surface-2 px-3 text-sm font-medium text-text-primary hover:bg-surface-1"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
            </button>
          ) : (
            <button
              onClick={submit}
              disabled={!canSend}
              aria-label="Send"
              title="Send"
              className="flex h-[38px] items-center justify-center rounded-md bg-series-1 px-3 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              <Send className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
