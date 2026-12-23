"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useAppDialog } from "@/components/AppDialog";
import { useAuthedUser } from "@/lib/UserContext";
import { deleteContract, discardRerun, requestRerun, retryContract } from "@/lib/contracts/contracts";
import type { ContractView } from "@/lib/contracts/list";
import { useContracts } from "@/lib/contracts/contractsStore";
import { agreementChain, linked } from "@/lib/contracts/versions";
import { button } from "./TermFields";

export function ContractActions({ contract: c, disabled }: { contract: ContractView; disabled?: boolean }) {
  const { persona } = useAuthedUser();
  const { confirm, prompt } = useAppDialog();
  const router = useRouter();
  const { contracts } = useContracts();
  const chain = contracts ? agreementChain(contracts, c) : [c];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const running = c.status === "queued" || c.status === "processing";
  const canRerun = ["needs_review", "active"].includes(c.status)
    || (running && !!c.confirmedTerms)
    || (c.status === "archived" && !!c.supersededById && !!c.confirmedTerms);
  async function execute(operation: () => Promise<void>) {
    setBusy(true);
    setError(false);
    try { await operation(); } catch { setError(true); } finally { setBusy(false); }
  }
  async function rerun() {
    const ok = await confirm({
      title: "Re-run AI",
      message: c.confirmedTerms
        ? "Run the AI again? Your confirmed terms stay in effect until you confirm the new result."
        : "Run the AI again? This replaces the current draft values.",
      confirmLabel: "Re-run AI",
    });
    if (ok) void execute(() => requestRerun(c, persona));
  }
  async function remove() {
    const typed = await prompt({
      title: "Delete contract",
      message: linked(c) || chain.length > 1
        ? `Permanently delete this agreement and all ${chain.length} linked documents, including their files and history? Type DELETE to continue.`
        : "Permanently delete this contract, its files and history? Type DELETE to continue.",
      placeholder: "DELETE",
      match: "DELETE",
      confirmLabel: "Delete",
    });
    if (typed !== "DELETE") return;
    void execute(async () => { await deleteContract(c); router.replace("/contracts"); });
  }
  return (
    <fieldset disabled={disabled || busy} className="flex flex-wrap items-center gap-2">
      {canRerun &&
        <button className={button} disabled={running} title={running ? "Wait for the AI re-run to finish" : undefined}
          onClick={() => void rerun()}>Re-run AI</button>}
      {c.status === "failed" && (c.errorRetryable
        ? <button className={button} onClick={() => execute(() => retryContract(c, persona))}>Retry</button>
        : <details><summary className="cursor-pointer">Retry options</summary>
          <button className={button} onClick={() => execute(() => retryContract(c, persona))}>Retry anyway</button></details>)}
      {c.confirmedTerms && (c.status === "failed" || c.status === "needs_review") &&
        <button className={button} onClick={() => execute(() => discardRerun(c, persona))}>Discard re-run</button>}
      <button className={`${button} text-status-critical`} onClick={() => void remove()}>{c.deleting ? "Retry deletion" : "Delete"}</button>
      {error && <span role="alert" className="text-status-critical">Action failed. Refresh and try again.</span>}
    </fieldset>
  );
}
