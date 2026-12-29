"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";
import { roleLabels, type Persona } from "@/lib/auth";
import { useFacilityUsers } from "@/lib/firestoreUsers";
import { useAuthedUser } from "@/lib/UserContext";
import { NOTE_MAX_CHARS, notesChain, TASK_MAX_PARTICIPANTS, TASK_TITLE_MAX, taskDocuments, type ContractTask } from "@/lib/contracts/notes";
import { errorText } from "@/lib/contracts/notesStore";
import { createTask } from "@/lib/contracts/tasks";
import type { ContractRecord } from "@/lib/contracts/transactions";
import { button, inputClass, primary } from "./TermFields";

export function Modal({ title, busy, onClose, children }: { title: string; busy?: boolean; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const element = ref.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return (
    <dialog ref={ref} aria-labelledby={titleId} onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }}
      className="m-auto max-h-[90dvh] w-[min(40rem,94vw)] overflow-y-auto rounded-xl bg-surface-1 p-5 text-sm text-text-primary shadow-xl backdrop:bg-black/40">
      <div className="mb-4 flex items-center justify-between">
        <h2 id={titleId} className="text-lg font-semibold">{title}</h2>
        <button type="button" aria-label="Close" className="rounded p-1 hover:bg-surface-2 disabled:opacity-40" disabled={busy} onClick={onClose}>
          <X className="h-5 w-5" />
        </button>
      </div>
      {children}
    </dialog>
  );
}

export function PeoplePicker({ exclude, selected, onChange, limit }: {
  exclude: string[]; selected: Persona[]; onChange: (people: Persona[]) => void; limit: number;
}) {
  const { users, error } = useFacilityUsers("all");
  const [search, setSearch] = useState("");
  const q = search.trim().toLowerCase();
  const rank = { admin: 0, manager: 1, employee: 2 };
  const list = (users ?? []).filter((u) => !exclude.includes(u.id) &&
    (!q || u.name.toLowerCase().includes(q) || (u.email ?? "").toLowerCase().includes(q)))
    .sort((a, b) => rank[a.role] - rank[b.role]);
  const chosen = new Set(selected.map((p) => p.id));
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 font-medium">People {selected.length > 0 && `(${selected.length} selected)`}</legend>
      <input className={inputClass} placeholder="Search by name or email" aria-label="Search people" value={search} onChange={(e) => setSearch(e.target.value)} />
      <div className="max-h-48 overflow-y-auto rounded-md border border-border-hairline">
        {error ? <p className="p-3 text-status-critical">Could not load users.</p>
          : !users ? <p className="p-3 text-text-secondary">Loading users…</p>
          : !list.length ? <p className="p-3 text-text-secondary">No matching users.</p>
          : list.map((u) => {
            const on = chosen.has(u.id);
            return (
              <label key={u.id} className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-surface-2">
                <input type="checkbox" checked={on} disabled={!on && selected.length >= limit}
                  onChange={() => onChange(on ? selected.filter((p) => p.id !== u.id) : [...selected, u])} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{u.name}</span>
                  <span className="block truncate text-xs text-text-secondary">{u.email}</span>
                </span>
                <span className="text-xs text-text-secondary">{roleLabels[u.role]}</span>
              </label>
            );
          })}
      </div>
      {selected.some((p) => p.role !== "admin") && (
        <p role="note" className="rounded-md bg-status-warning/15 p-3">
          People who are not admins will see the full contract PDF, including pricing, and the whole thread.
        </p>
      )}
    </fieldset>
  );
}

export function TaskDialog({ contract, contracts, source, text, onClose }: {
  contract: ContractRecord; contracts: ContractRecord[]; source: ContractTask["source"]; text: string; onClose: () => void;
}) {
  const { persona } = useAuthedUser();
  const router = useRouter();
  const [people, setPeople] = useState<Persona[]>([]);
  const [title, setTitle] = useState(`Follow up: ${contract.title}`.slice(0, TASK_TITLE_MAX));
  const [body, setBody] = useState(text.slice(0, NOTE_MAX_CHARS));
  const [dueDate, setDueDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const id = await createTask(persona, {
        contractId: contract.id, contractTitle: contract.title, title, source, assignees: people, body,
        dueDate: dueDate || null, documents: taskDocuments(notesChain(contracts, contract)),
      });
      onClose();
      router.push(`/tasks/${id}`);
    } catch (err) {
      setError(errorText(err, "Could not create the task. Retry."));
      setBusy(false);
    }
  }

  return (
    <Modal title="Assign as task" busy={busy} onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        <PeoplePicker exclude={[persona.id]} selected={people} onChange={setPeople} limit={TASK_MAX_PARTICIPANTS - 1} />
        <label className="block space-y-1">
          <span className="font-medium">Title</span>
          <input className={inputClass} required maxLength={TASK_TITLE_MAX} value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="block space-y-1">
          <span className="font-medium">Opening message</span>
          <textarea className={inputClass} rows={8} required maxLength={NOTE_MAX_CHARS} value={body} onChange={(e) => setBody(e.target.value)} />
          {text.length > NOTE_MAX_CHARS && <span className="block text-xs text-text-secondary">The text was shortened to fit the message limit.</span>}
        </label>
        <label className="block space-y-1">
          <span className="font-medium">Due date (optional)</span>
          <input type="date" className={inputClass} value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        </label>
        {error && <p role="alert" className="text-status-critical">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className={button} disabled={busy} onClick={onClose}>Cancel</button>
          <button type="submit" className={primary} disabled={busy || !people.length || !title.trim() || !body.trim()}>
            {busy ? "Assigning…" : "Assign task"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
