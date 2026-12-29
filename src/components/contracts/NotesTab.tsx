"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAppDialog } from "@/components/AppDialog";
import { useAuthedUser } from "@/lib/UserContext";
import { hasText, mergeNotes, notesChain, type ContractTask } from "@/lib/contracts/notes";
import { isOutOfDate } from "@/lib/contracts/noteSummary";
import { errorText, generateNoteSummary, saveNote, useContractNotes } from "@/lib/contracts/notesStore";
import { useContractTasks } from "@/lib/contracts/tasks";
import type { ContractRecord } from "@/lib/contracts/transactions";
import { EmailDialog } from "./EmailDialog";
import { NotesEditor } from "./NotesEditor";
import { NoteSummaryView } from "./NoteSummaryView";
import { TaskDialog } from "./TaskDialog";
import { button } from "./TermFields";

type Share = { kind: "task" | "email"; source: ContractTask["source"]; text: string };

export function NotesTab({ contract, contracts, onDirty, onOpenDocument }: {
  contract: ContractRecord;
  contracts: ContractRecord[];
  onDirty: (dirty: boolean) => void;
  onOpenDocument: (contractId: string, page: number | null) => void;
}) {
  const { persona } = useAuthedUser();
  const { confirm } = useAppDialog();
  const router = useRouter();
  const chain = useMemo(() => notesChain(contracts, contract), [contracts, contract]);
  const ids = chain.map((c) => c.id);
  const data = useContractNotes(persona.id, ids);
  const tasks = useContractTasks(ids);
  const [generating, setGenerating] = useState(false);
  const [revenue, setRevenue] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const [share, setShare] = useState<Share | null>(null);
  const [dirty, setDirty] = useState(false);
  const controller = useRef<AbortController | null>(null);

  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);

  // Guard page reloads and in-app links while notes are unsaved.
  useEffect(() => {
    if (!dirty) return;
    const unload = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    const click = (e: MouseEvent) => {
      const link = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!link || link.target === "_blank" || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin || url.pathname === window.location.pathname) return;
      e.preventDefault();
      e.stopPropagation();
      void confirm({ title: "Discard changes", message: "You have unsaved notes. Leave and discard them?", confirmLabel: "Discard", danger: true })
        .then((ok) => { if (ok) router.push(url.pathname + url.search + url.hash); });
    };
    window.addEventListener("beforeunload", unload);
    document.addEventListener("click", click, true);
    return () => {
      window.removeEventListener("beforeunload", unload);
      document.removeEventListener("click", click, true);
    };
  }, [dirty, confirm, router]);

  if (!data) return <p role="status">Loading notes…</p>;
  if (data.error) return <p role="alert" className="text-status-critical">{data.error}</p>;

  const notes = mergeNotes(data.notes);
  const mine = notes.find((n) => n.authorUid === persona.id);
  const others = notes.filter((n) => n.authorUid !== persona.id && hasText(n));
  const summary = data.summary;
  const includesRevenue = revenue ?? summary?.includesRevenue ?? true;
  const client = contract.confirmedTerms?.clientName || contract.title;

  async function generate() {
    controller.current = new AbortController();
    setGenerating(true);
    setError("");
    try {
      await generateNoteSummary(persona, contract.id, chain, includesRevenue, controller.current.signal);
    } catch (e) {
      if (!controller.current.signal.aborted) setError(errorText(e, "Could not generate the summary. Retry."));
    } finally {
      setGenerating(false);
    }
  }

  return (
    <div className="space-y-6">
      <NotesEditor note={mine} generating={generating} onDirty={setDirty} onGenerate={generate}
        includesRevenue={includesRevenue} setIncludesRevenue={setRevenue}
        onSave={(body, expected) => saveNote(persona, contract.id, ids, body, expected)}>
        {mine && hasText(mine) && (
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button} onClick={() => setShare({ kind: "task", source: "note", text: mine.body })}>Assign as task</button>
            <button type="button" className={button} onClick={() => setShare({ kind: "email", source: "note", text: mine.body })}>Email</button>
          </div>
        )}
      </NotesEditor>
      {generating && <p role="status" className="text-text-secondary">Reading the agreement and its linked documents. This can take a minute or two.</p>}
      {error && <p role="alert" className="text-status-critical">{error}</p>}

      {others.length > 0 && (
        <section className="space-y-2">
          <h3 className="font-semibold">Other admins’ notes</h3>
          {others.map((n) => (
            <details key={n.authorUid} className="rounded-md bg-surface-2 p-3">
              <summary className="cursor-pointer">
                <span className="font-medium">{n.authorName}</span>
                <span className="text-text-secondary"> · {n.updatedAt.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</span>
              </summary>
              <p className="mt-2 whitespace-pre-wrap break-words">{n.body}</p>
            </details>
          ))}
        </section>
      )}

      {summary && (
        <NoteSummaryView summary={summary} client={client} stale={isOutOfDate(summary, chain, data.notes)}
          onAssign={(text) => setShare({ kind: "task", source: "summary", text })}
          onEmail={(text) => setShare({ kind: "email", source: "summary", text })}
          onOpen={onOpenDocument} />
      )}

      <section className="space-y-2">
        <h3 className="font-semibold">Tasks on this contract</h3>
        {!tasks ? <p className="text-text-secondary">Loading tasks…</p>
          : !tasks.length ? <p className="text-text-secondary">No tasks yet.</p>
          : <ul className="divide-y divide-border-hairline rounded-md border border-border-hairline">
            {tasks.map((t) => (
              <li key={t.id}>
                <Link href={`/tasks/${t.id}`} className="flex flex-wrap items-center justify-between gap-2 p-3 hover:bg-surface-2">
                  <span className="min-w-0">
                    <span className="block break-words font-medium text-series-1">{t.title}</span>
                    <span className="block text-xs text-text-secondary">
                      {t.participantUids.map((uid) => t.participants[uid]?.name).filter(Boolean).join(", ")}
                    </span>
                  </span>
                  <span className="text-xs text-text-secondary">
                    {t.status === "closed" ? "Closed" : t.dueDate ? `Due ${t.dueDate}` : "Open"}
                  </span>
                </Link>
              </li>
            ))}
          </ul>}
      </section>

      {share?.kind === "task" && <TaskDialog contract={contract} contracts={contracts} source={share.source} text={share.text} onClose={() => setShare(null)} />}
      {share?.kind === "email" && <EmailDialog contractId={contract.id} client={client} text={share.text}
        summary={share.source === "summary" ? summary : null} onClose={() => setShare(null)} />}
    </div>
  );
}
