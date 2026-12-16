"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { useContracts } from "@/lib/contracts/contractsStore";
import type { ContractView } from "@/lib/contracts/list";
import { StatusChip } from "@/components/contracts/StatusChip";
import { AlertChip, LegacyChip } from "@/components/contracts/AlertChip";
import { ContractActions } from "@/components/contracts/ContractActions";
import { ContractOverview } from "@/components/contracts/ContractOverview";
import { ContractViewer, useViewer } from "@/components/contracts/ContractViewer";
import { ReviewForm } from "@/components/contracts/ReviewForm";

function Processing({ contract }: { contract: ContractView }) {
  const viewer = useViewer(contract);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const started = contract.processingStartedAt;
  return (
    <>
      <div role="status" className="rounded-md bg-surface-2 p-4">
        {contract.status === "queued" && "Queued for AI processing."}
        {contract.status === "processing" && (contract.processingStage === "converting"
          ? "Converting Word file…" : "Reading contract with AI…")}
        {started && ` Started ${Math.max(0, Math.floor((now - started.getTime()) / 60000))}m ago.`}
        {contract.status === "failed" && <span className="text-status-critical">{contract.processingError}</span>}
      </div>
      <ContractActions contract={contract} />
      {contract.viewerPath && <ContractViewer viewer={viewer} scanned={contract.extraction?.document.scanned} />}
    </>
  );
}

export default function ContractPage() {
  const { contractId } = useParams<{ contractId: string }>();
  const { contracts, error } = useContracts();
  const contract = contracts?.find((c) => c.id === contractId);
  const reviews = (contracts ?? []).filter((c) => c.status === "needs_review")
    .sort((a, b) => a.uploadedAt.getTime() - b.uploadedAt.getTime());
  return (
    <main className="flex-1 space-y-5 p-5 text-sm text-text-primary [contain:inline-size]">
      <Link href="/contracts" className="inline-flex items-center gap-2 text-series-1 hover:underline">
        <ArrowLeft className="h-4 w-4" /> Contract Management System
      </Link>
      {error ? <p role="alert" className="text-status-critical">{error}</p>
        : !contract ? <p role="status">{!contracts ? "Loading contract…" : "Contract not found."}</p> : (
        <section key={contract.id} className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="break-all text-lg font-semibold">{contract.title}</h1>
            <StatusChip contract={contract} />
            {contract.alertState && <AlertChip contract={contract} />}
            {contract.legacyReasons.length > 0 && <LegacyChip contract={contract} />}
          </div>
          <p className="break-all text-text-secondary">
            {contract.fileName} · Uploaded by {contract.uploadedByName} on {contract.uploadedAt.toLocaleDateString("en-US")}
          </p>
          {contract.status === "needs_review" && contract.terms
            ? <ReviewForm contract={contract} initial={contract.terms} reviews={reviews} />
            : contract.confirmedTerms ? <ContractOverview contract={contract} /> : <Processing contract={contract} />}
        </section>
      )}
    </main>
  );
}
