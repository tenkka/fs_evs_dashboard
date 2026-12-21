"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import clsx from "clsx";
import { Loader2, MessageSquare, Pencil, SquarePen, Trash2 } from "lucide-react";
import { useAppDialog } from "@/components/AppDialog";
import { useAuthedUser } from "@/lib/UserContext";
import { deleteChat, setChatTitle, useChats, type ChatSummary } from "@/lib/chats";
import { useAssistantRun } from "./AssistantRunProvider";

const GROUPS = ["Today", "Yesterday", "Previous 7 days", "Older"] as const;

function groupOf(d: Date, now: Date): (typeof GROUPS)[number] {
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const t = d.getTime();
  if (t >= startOfToday) return "Today";
  if (t >= startOfToday - 86_400_000) return "Yesterday";
  if (t >= startOfToday - 7 * 86_400_000) return "Previous 7 days";
  return "Older";
}

export function ChatList({ onNavigate }: { onNavigate?: () => void }) {
  const { persona } = useAuthedUser();
  const { confirm } = useAppDialog();
  const { chats, error } = useChats(persona.id);
  const { run } = useAssistantRun();
  const pathname = usePathname();
  const router = useRouter();
  const activeId = pathname.startsWith("/assistant/") ? pathname.slice("/assistant/".length) : null;

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const grouped = useMemo(() => {
    const now = new Date();
    const out = new Map<(typeof GROUPS)[number], ChatSummary[]>();
    for (const c of chats ?? []) {
      const g = groupOf(c.updatedAt, now);
      out.set(g, [...(out.get(g) ?? []), c]);
    }
    return out;
  }, [chats]);

  const startRename = (c: ChatSummary) => {
    setRenamingId(c.id);
    setRenameValue(c.title);
    setActionError(null);
  };

  const saveRename = async (c: ChatSummary) => {
    const title = renameValue.trim();
    setRenamingId(null);
    if (!title || title === c.title) return;
    if (title.length > 80) {
      setActionError("Titles can be at most 80 characters.");
      return;
    }
    try {
      await setChatTitle(c.id, title, "user");
    } catch {
      setActionError("Couldn't rename the chat.");
    }
  };

  const remove = async (c: ChatSummary) => {
    if (!await confirm({
      title: "Delete chat",
      message: "Delete this chat? This can't be undone. Its files stay saved.",
      confirmLabel: "Delete",
      danger: true,
    })) return;
    setBusyId(c.id);
    setActionError(null);
    try {
      await deleteChat(c.id);
      if (activeId === c.id) {
        router.push("/assistant");
        onNavigate?.();
      }
    } catch {
      setActionError("Couldn't delete the chat.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="flex flex-col gap-3 p-3">
      <button
        onClick={() => {
          router.push("/assistant");
          onNavigate?.();
        }}
        className="flex items-center gap-2 rounded-md border border-border-hairline bg-surface-2 px-3 py-2 text-sm font-medium text-text-primary hover:bg-surface-1"
      >
        <SquarePen className="h-4 w-4" />
        New chat
      </button>

      {actionError && <p className="px-1 text-xs text-status-critical">{actionError}</p>}

      {error ? (
        <p className="px-1 text-xs text-status-critical">Couldn&apos;t load chats</p>
      ) : chats === null ? (
        <div className="flex justify-center py-6">
          <Loader2 className="h-4 w-4 animate-spin text-text-muted" />
        </div>
      ) : chats.length === 0 ? (
        <p className="px-1 text-xs text-text-muted">No chats yet</p>
      ) : (
        GROUPS.filter((g) => grouped.has(g)).map((g) => (
          <div key={g}>
            <p className="mb-1 px-2 text-[11px] font-medium uppercase tracking-wide text-text-muted">{g}</p>
            <ul className="space-y-0.5">
              {grouped.get(g)!.map((c) => {
                const active = c.id === activeId;
                const running = run?.chatId === c.id;
                return (
                  <li key={c.id} className="group relative">
                    {renamingId === c.id ? (
                      <input
                        autoFocus
                        value={renameValue}
                        maxLength={80}
                        onChange={(e) => setRenameValue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void saveRename(c);
                          if (e.key === "Escape") setRenamingId(null);
                        }}
                        onBlur={() => setRenamingId(null)}
                        aria-label="Chat title"
                        className="w-full rounded-md border border-border-hairline bg-surface-2 px-2 py-1.5 text-sm text-text-primary"
                      />
                    ) : (
                      <>
                        <Link
                          href={`/assistant/${c.id}`}
                          onClick={() => onNavigate?.()}
                          className={clsx(
                            "flex items-center gap-2 rounded-md px-2 py-1.5 pr-14 text-sm",
                            active ? "bg-series-1/10 font-medium text-series-1" : "text-text-secondary hover:bg-surface-2 hover:text-text-primary"
                          )}
                          title={c.title}
                        >
                          {running ? (
                            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                          ) : (
                            <MessageSquare className="h-3.5 w-3.5 shrink-0" />
                          )}
                          <span className="truncate">{c.title}</span>
                        </Link>
                        <div className="absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                          <button
                            onClick={() => startRename(c)}
                            aria-label="Rename chat"
                            title="Rename"
                            className="flex h-6 w-6 items-center justify-center rounded text-text-muted hover:bg-surface-1 hover:text-text-primary"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            onClick={() => void remove(c)}
                            disabled={running || busyId === c.id}
                            aria-label="Delete chat"
                            title={running ? "The assistant is answering in this chat" : "Delete"}
                            className="flex h-6 w-6 items-center justify-center rounded text-text-muted hover:bg-surface-1 hover:text-status-critical disabled:opacity-40"
                          >
                            {busyId === c.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                          </button>
                        </div>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))
      )}
    </div>
  );
}
