"use client";

import { useState } from "react";
import Link from "next/link";
import { useAuthedUser } from "@/lib/UserContext";
import { todayLocal } from "@/lib/contracts/dates";
import { filterTasks, isUnread, type TaskFilter } from "@/lib/contracts/notes";
import { useMyTasks } from "@/lib/contracts/tasks";

const filters: { id: TaskFilter; label: string }[] = [
  { id: "assigned", label: "Assigned to me" },
  { id: "created", label: "Created by me" },
  { id: "closed", label: "Closed" },
];

export function TaskList() {
  const { persona } = useAuthedUser();
  const { tasks, error } = useMyTasks();
  const [filter, setFilter] = useState<TaskFilter>("assigned");
  const visible = persona.role === "admin" ? filters : filters.filter((f) => f.id !== "created");
  const rows = filterTasks(tasks ?? [], persona.id, filter);
  const today = todayLocal();

  return (
    <main className="w-0 min-w-full flex-1 text-sm text-text-primary [contain:inline-size]">
      <header className="border-b border-border-hairline bg-surface-1 px-5 py-4">
        <h1 className="text-lg font-semibold">Tasks</h1>
      </header>
      <section className="space-y-4 p-5">
        <nav aria-label="Task filters" className="flex flex-wrap gap-2">
          {visible.map((f) => (
            <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}
              className={`border-b-2 px-3 py-2 font-medium ${filter === f.id ? "border-series-1 text-series-1" : "border-transparent text-text-secondary"}`}>
              {f.label}{tasks ? ` (${filterTasks(tasks, persona.id, f.id).length})` : ""}
            </button>
          ))}
        </nav>
        {error ? <p role="alert" className="text-status-critical">{error}</p>
          : !tasks ? <p role="status" className="text-text-secondary">Loading tasks…</p>
          : !rows.length ? <p className="rounded-lg border border-border-hairline bg-surface-1 p-5 text-text-secondary">
            {filter === "closed" ? "No closed tasks." : persona.role === "admin"
              ? "No open tasks. Assign one from a contract’s Attach Notes tab." : "No open tasks."}
          </p>
          : <ul className="divide-y divide-border-hairline overflow-hidden rounded-lg border border-border-hairline bg-surface-1">
            {rows.map((t) => {
              const unread = isUnread(t, persona.id);
              const overdue = t.status === "open" && !!t.dueDate && t.dueDate < today;
              const sender = t.participants[t.lastMessageByUid]?.name ?? "Someone";
              return (
                <li key={t.id}>
                  <Link href={`/tasks/${t.id}`} className="flex flex-col gap-2 p-4 hover:bg-surface-2 md:flex-row md:items-start md:justify-between">
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="flex items-center gap-2">
                        {unread && <span className="h-2 w-2 shrink-0 rounded-full bg-series-1" aria-label="Unread" />}
                        <span className={`break-words ${unread ? "font-semibold" : "font-medium"}`}>{t.title}</span>
                      </p>
                      <p className="text-text-secondary">{t.contractTitle}</p>
                      <p className="truncate text-text-secondary">
                        {t.lastMessagePreview.startsWith(`${sender} `) ? t.lastMessagePreview : `${sender}: ${t.lastMessagePreview}`}
                      </p>
                      <p className="text-xs text-text-muted">
                        {t.participantUids.map((uid) => t.participants[uid]?.name).filter(Boolean).join(", ")}
                      </p>
                    </div>
                    <div className="shrink-0 text-xs text-text-secondary md:text-right">
                      <p>{t.lastMessageAt.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</p>
                      {t.dueDate && <p className={overdue ? "font-medium text-status-critical" : ""}>Due {t.dueDate}</p>}
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>}
      </section>
    </main>
  );
}
