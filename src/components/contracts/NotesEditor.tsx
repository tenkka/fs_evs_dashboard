"use client";

import { useEffect, useState } from "react";
import { useAppDialog } from "@/components/AppDialog";
import { hasText, NOTE_MAX_CHARS, type MergedNote } from "@/lib/contracts/notes";
import { errorText } from "@/lib/contracts/notesStore";
import { button, inputClass, primary } from "./TermFields";

type Draft = { body: string; expected: Record<string, number>; base: string };

const revisions = (note: MergedNote | undefined) =>
  note ? Object.fromEntries([note, ...note.duplicates].map((n) => [n.contractId, n.revision])) : {};

export function NotesEditor({ note, generating, onSave, onGenerate, onDirty, includesRevenue, setIncludesRevenue, children }: {
  note: MergedNote | undefined;
  generating: boolean;
  onSave: (body: string, expected: Record<string, number>) => Promise<void>;
  onGenerate: () => void;
  onDirty: (dirty: boolean) => void;
  includesRevenue: boolean;
  setIncludesRevenue: (value: boolean) => void;
  children?: React.ReactNode;
}) {
  const { confirm } = useAppDialog();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const saved = note?.body ?? "";
  const fresh = !hasText(note);
  const editing = !!draft || fresh;
  const value = draft?.body ?? saved;
  const dirty = !!draft && draft.body !== draft.base && (fresh ? !!draft.body.trim() : true);
  const tooLong = value.length > NOTE_MAX_CHARS;

  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);

  const start = (body: string) => setDraft({ body, expected: revisions(note), base: saved });
  function change(body: string) {
    if (draft) setDraft({ ...draft, body });
    else start(body);
  }
  async function save() {
    if (!draft) return;
    setSaving(true);
    setError("");
    try {
      await onSave(draft.body, draft.expected);
      setDraft(null);
    } catch (e) {
      setError(errorText(e, "Could not save your notes. Retry."));
    } finally {
      setSaving(false);
    }
  }
  async function cancel() {
    if (dirty && !await confirm({ title: "Discard changes", message: "Discard your unsaved changes to these notes?", confirmLabel: "Discard", danger: true })) return;
    setDraft(null);
    setError("");
  }

  const locked = saving || generating;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <label htmlFor="my-notes" className="text-base font-semibold">My notes</label>
        <span className="text-xs text-text-secondary" role="status">
          {dirty ? "Unsaved changes" : note && !fresh ? `Saved ${note.updatedAt.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : "No notes yet"}
        </span>
      </div>
      <textarea id="my-notes" rows={12} value={value} readOnly={!editing || locked}
        maxLength={Math.max(NOTE_MAX_CHARS, value.length)}
        placeholder="Write your notes about this contract…"
        onChange={(e) => change(e.target.value)}
        className={`${inputClass} resize-y leading-relaxed ${editing ? "" : "opacity-90"}`} />
      {(value.length > NOTE_MAX_CHARS * 0.8 || tooLong) && (
        <p className={`text-right text-xs ${tooLong ? "text-status-critical" : "text-text-secondary"}`}>
          {value.length.toLocaleString("en-US")} / {NOTE_MAX_CHARS.toLocaleString("en-US")}
        </p>
      )}
      {error && <p role="alert" className="text-status-critical">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={editing ? primary : button} disabled={!dirty || tooLong || locked} onClick={save}>
          {saving ? "Saving…" : "Save"}
        </button>
        <button type="button" className={button} disabled={editing || locked} onClick={() => start(saved)}>Edit</button>
        {draft && !fresh && <button type="button" className={button} disabled={locked} onClick={cancel}>Cancel</button>}
        <button type="button" className={editing ? button : primary} disabled={editing || locked} onClick={onGenerate}
          title={editing ? "Save your notes first" : undefined}>
          {generating ? "Generating…" : "Generate AI summary of notes"}
        </button>
        <label className="flex items-center gap-2 text-text-secondary">
          <input type="checkbox" checked={includesRevenue} disabled={locked} onChange={(e) => setIncludesRevenue(e.target.checked)} />
          Include revenue details
        </label>
      </div>
      {!editing && children}
    </div>
  );
}
