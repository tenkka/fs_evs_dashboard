"use client";

import { useState } from "react";
import { Files, FileSignature, Upload } from "lucide-react";
import { ContractsTable } from "@/components/contracts/ContractsTable";
import { Filters } from "@/components/contracts/Filters";
import { SummaryCards } from "@/components/contracts/SummaryCards";
import { QueueBanner } from "@/components/contracts/QueueBanner";
import { ReportsMenu } from "@/components/contracts/ReportsMenu";
import { UploadDialog } from "@/components/contracts/UploadDialog";
import { useContracts } from "@/lib/contracts/contractsStore";
import { emptyFilters, matches } from "@/lib/contracts/list";
import { useFacilityDocs } from "@/lib/firestoreFacilities";

export default function ContractsPage() {
  const { contracts, error } = useContracts();
  const facilities = Object.values(useFacilityDocs() ?? {}).sort((a, b) => a.name.localeCompare(b.name));
  const [filters, setFilters] = useState(emptyFilters);
  const [upload, setUpload] = useState<"single" | "bulk" | null>(null);
  const rows = contracts?.filter((c) => matches(c, filters)) ?? [];

  return (
    <main className="w-0 min-w-full flex-1 text-text-primary [contain:inline-size]">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border-hairline bg-surface-1 px-5 py-4">
        <h1 className="text-lg font-semibold">Contract Management System</h1>
        <div className="flex flex-wrap gap-2 text-sm font-medium">
          <button disabled={!contracts} onClick={() => setUpload("single")}
            className="flex items-center gap-2 rounded-md bg-series-1 px-3 py-2 text-white hover:opacity-90 disabled:opacity-50">
            <Upload className="h-4 w-4" /> Upload contract
          </button>
          <button disabled={!contracts} onClick={() => setUpload("bulk")}
            className="flex items-center gap-2 rounded-md border border-border-hairline px-3 py-2 hover:bg-surface-2 disabled:opacity-50">
            <Files className="h-4 w-4" /> Bulk upload
          </button>
          <ReportsMenu contracts={contracts} />
        </div>
      </header>
      <section className="space-y-5 p-5">
        {error ? <p role="alert" className="text-sm text-status-critical">{error}</p>
          : !contracts ? <p role="status" className="text-sm text-text-muted">Loading contracts…</p> : (
          <>
            <SummaryCards contracts={contracts} filters={filters} onChange={setFilters} />
            <QueueBanner contracts={contracts} />
            <Filters filters={filters} onChange={setFilters} facilities={facilities} />
            {rows.length ? <ContractsTable rows={rows} /> : (
              <div className="flex flex-col items-center gap-3 rounded-lg border border-border-hairline bg-surface-1 px-4 py-16 text-center text-sm text-text-secondary">
                <FileSignature className="h-7 w-7 text-text-muted" />
                {contracts.length ? "No contracts match your filters." : "No contracts yet. Upload one contract or use Bulk upload to add many at once."}
              </div>
            )}
            {upload && <UploadDialog mode={upload} facilities={facilities} contracts={contracts} onClose={() => setUpload(null)} />}
          </>
        )}
      </section>
    </main>
  );
}
