"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { useAppDialog } from "@/components/AppDialog";
import { button } from "@/components/contracts/TermFields";
import { TaskParticipants } from "@/components/tasks/TaskParticipants";
import { TaskThread } from "@/components/tasks/TaskThread";
import { TaskViewer } from "@/components/tasks/TaskViewer";
import { useAuthedUser } from "@/lib/UserContext";
import { isUnread, type TaskRecord } from "@/lib/contracts/notes";
import { errorText } from "@/lib/contracts/notesStore";
import { markRead, setFinished, setTaskStatus, useTask } from "@/lib/contracts/tasks";

function TaskDetail({ task }: { task: TaskRecord }) {
  const { persona } = useAuthedUser();
  const { confirm } = useAppDialog();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const admin = persona.role === "admin";
  const me = task.participants[persona.id];
  const unread = isUnread(task, persona.id);
  const stamp = task.lastMessageAt.getTime();

  useEffect(() => {
    if (unread) void markRead(persona, task.id).catch(() => {});
  }, [unread, stamp, persona, task.id]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await action(); } catch (e) { setError(errorText(e, "Could not update this task. Retry.")); } finally { setBusy(false); }
  }
  async function toggleStatus() {
    if (task.status === "open") {
      if (!await confirm({ title: "Close task", message: "Close this task? The thread becomes read-only and participants lose access to the contract PDF.", confirmLabel: "Close task" })) return;
      await run(() => setTaskStatus(persona, task.id, "closed"));
    } else await run(() => setTaskStatus(persona, task.id, "open"));
  }

  return (
    <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-2">
      <section className="flex min-h-[70vh] min-w-0 flex-col overflow-hidden rounded-lg border border-border-hairline bg-surface-1 lg:h-[calc(100dvh-6rem)] lg:min-h-0">
        <header className="space-y-3 border-b border-border-hairline p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h1 className="break-words text-lg font-semibold">{task.title}</h1>
              <p className="text-text-secondary">
                {admin ? <Link href={`/contracts/${task.contractId}`} className="text-series-1 hover:underline">{task.contractTitle}</Link> : task.contractTitle}
                {task.dueDate && ` · Due ${task.dueDate}`}
                {task.status === "closed" && " · Closed"}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {me && task.status === "open" && persona.id !== task.createdByUid && (
                <button type="button" className={button} disabled={busy} onClick={() => run(() => setFinished(persona, task.id, !me.finishedAt))}>
                  {me.finishedAt ? "Mark unfinished" : "Mark my part finished"}
                </button>
              )}
              {admin && <button type="button" className={button} disabled={busy} onClick={toggleStatus}>
                {task.status === "open" ? "Close task" : "Reopen task"}
              </button>}
            </div>
          </div>
          {error && <p role="alert" className="text-status-critical">{error}</p>}
          <TaskParticipants task={task} />
        </header>
        <TaskThread task={task} />
      </section>
      <TaskViewer task={task} />
    </div>
  );
}

export default function TaskPage() {
  const { taskId } = useParams<{ taskId: string }>();
  const result = useTask(taskId);
  return (
    <main className="flex w-0 min-w-full flex-1 flex-col gap-4 p-5 text-sm text-text-primary [contain:inline-size]">
      <Link href="/tasks" className="inline-flex w-fit items-center gap-2 text-series-1 hover:underline">
        <ArrowLeft className="h-4 w-4" /> Tasks
      </Link>
      {!result ? <p role="status">Loading task…</p>
        : result.task ? <TaskDetail key={result.task.id} task={result.task} />
        : <p role="alert" className="text-status-critical">{result.error}</p>}
    </main>
  );
}
