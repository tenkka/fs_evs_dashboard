"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useAuthedUser } from "@/lib/UserContext";
import { queueRunner } from "@/lib/contracts/queueRunner";
import { retryContract } from "@/lib/contracts/contracts";
import type { ContractView } from "@/lib/contracts/list";

export function ContractQueueMount() {
  const { persona } = useAuthedUser();
  const paused = useSyncExternalStore(queueRunner.subscribe, queueRunner.paused, () => null);
  useEffect(() => {
    queueRunner.start(persona);
    return () => queueRunner.stop();
  }, [persona]);
  return paused === persona.id ? <p className="p-3 text-status-critical" role="alert">Sign in again to resume processing.</p> : null;
}

export function QueueBanner({ contracts }: { contracts: ContractView[] }) {
  const { persona } = useAuthedUser();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const processing = contracts.filter((c) => c.status === "processing").length;
  const waiting = contracts.filter((c) => c.status === "queued").length;
  const failed = contracts.filter((c) => c.status === "failed");
  const retries = failed.filter((c) => c.errorRetryable);
  if (!processing && !waiting && !failed.length) return null;
  async function retryAll() {
    setBusy(true);
    setError(false);
    for (const c of retries) await retryContract(c, persona).catch(() => setError(true));
    setBusy(false);
  }
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 rounded-md bg-series-1/10 px-4 py-3 text-sm">
      {processing + waiting > 0 && <span>AI is working on {processing} · {waiting} waiting · Keep Contract Manager open</span>}
      {!!failed.length && <span className="text-status-critical">{failed.length} failed</span>}
      {!!retries.length && <button disabled={busy} onClick={retryAll} className="font-medium text-series-1 underline">Retry all</button>}
      {error && <span>Some retries could not be queued. Refresh and try again.</span>}
    </div>
  );
}
