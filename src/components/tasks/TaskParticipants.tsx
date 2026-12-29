"use client";

import { useState } from "react";
import { Check, Plus, X } from "lucide-react";
import { useAppDialog } from "@/components/AppDialog";
import { Modal, PeoplePicker } from "@/components/contracts/TaskDialog";
import { button, primary } from "@/components/contracts/TermFields";
import type { Persona } from "@/lib/auth";
import { useAuthedUser } from "@/lib/UserContext";
import { TASK_MAX_PARTICIPANTS, type TaskRecord } from "@/lib/contracts/notes";
import { errorText } from "@/lib/contracts/notesStore";
import { addTaskParticipants, removeTaskParticipant } from "@/lib/contracts/tasks";

export function TaskParticipants({ task }: { task: TaskRecord }) {
  const { persona } = useAuthedUser();
  const { confirm } = useAppDialog();
  const [adding, setAdding] = useState(false);
  const [people, setPeople] = useState<Persona[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const admin = persona.role === "admin";
  const room = TASK_MAX_PARTICIPANTS - task.participantUids.length;

  async function run(action: () => Promise<void>, fallback: string) {
    setBusy(true);
    setError("");
    try { await action(); return true; } catch (e) { setError(errorText(e, fallback)); return false; } finally { setBusy(false); }
  }
  async function remove(uid: string) {
    const who = task.participants[uid]?.name ?? "this person";
    if (!await confirm({ title: "Remove person", message: `Remove ${who}? They will lose access to this thread and the contract PDF.`, confirmLabel: "Remove", danger: true })) return;
    await run(() => removeTaskParticipant(persona, task.id, uid), "Could not remove this person.");
  }
  async function add() {
    if (await run(() => addTaskParticipants(persona, task.id, people), "Could not add people.")) {
      setAdding(false);
      setPeople([]);
    }
  }

  return (
    <div className="space-y-2">
      <ul className="flex flex-wrap items-center gap-2" aria-label="Participants">
        {task.participantUids.map((uid) => {
          const p = task.participants[uid];
          return (
            <li key={uid} className="flex items-center gap-1.5 rounded-full border border-border-hairline px-2.5 py-1 text-xs">
              {p?.finishedAt && <Check className="h-3 w-3 text-status-good" aria-label="Finished" />}
              <span>{p?.name ?? "Unknown"}{uid === task.createdByUid && <span className="text-text-muted"> · creator</span>}</span>
              {admin && uid !== task.createdByUid && (
                <button type="button" aria-label={`Remove ${p?.name ?? "person"}`} disabled={busy} onClick={() => remove(uid)}
                  className="rounded-full text-text-muted hover:text-status-critical"><X className="h-3 w-3" /></button>
              )}
            </li>
          );
        })}
        {admin && task.status === "open" && room > 0 && (
          <li>
            <button type="button" onClick={() => { setError(""); setAdding(true); }}
              className="flex items-center gap-1 rounded-full border border-dashed border-border-hairline px-2.5 py-1 text-xs text-series-1 hover:bg-surface-2">
              <Plus className="h-3 w-3" /> Add people
            </button>
          </li>
        )}
      </ul>
      {error && !adding && <p role="alert" className="text-status-critical">{error}</p>}
      {adding && (
        <Modal title="Add people" busy={busy} onClose={() => { setAdding(false); setPeople([]); setError(""); }}>
          <div className="space-y-4">
            <PeoplePicker exclude={task.participantUids} selected={people} onChange={setPeople} limit={room} />
            {error && <p role="alert" className="text-status-critical">{error}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" className={button} disabled={busy} onClick={() => { setAdding(false); setPeople([]); setError(""); }}>Cancel</button>
              <button type="button" className={primary} disabled={busy || !people.length} onClick={add}>{busy ? "Adding…" : "Add"}</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
