"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useAuthedUser } from "@/lib/UserContext";
import { generateReport } from "@/lib/contracts/reportStore";
import { reportNames } from "@/lib/contracts/reports";
import type { ContractView } from "@/lib/contracts/list";
import type { ContractReportDoc } from "@/lib/contracts/types";

type Kind = ContractReportDoc["kind"];

export function ReportsMenu({ contracts }: { contracts: ContractView[] | null }) {
  const { persona } = useAuthedUser();
  const menu = useRef<HTMLDetailsElement>(null);
  const [months, setMonths] = useState<6 | 12>(6);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function generate(kind: Kind, format: "pdf" | "xlsx") {
    if (!contracts || busy) return;
    setBusy(true);
    setMessage("Creating report…");
    try {
      await generateReport(persona, contracts, kind, format, months);
      setMessage("Report saved. Download started.");
    } catch {
      setMessage("Couldn't create or save the report. Check your connection and report permissions.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <details ref={menu} className="relative" onKeyDown={(e) => { if (e.key === "Escape") menu.current?.removeAttribute("open"); }}>
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md border border-border-hairline px-3 py-2 hover:bg-surface-2">
        Reports <ChevronDown size={16} />
      </summary>
      <div className="absolute right-0 z-20 mt-2 w-[min(22rem,90vw)] space-y-3 rounded-lg border border-border-hairline bg-surface-1 p-4 shadow-lg">
        <fieldset className="space-y-3" disabled={busy || !contracts}>
          <label className="flex items-center justify-between text-xs text-text-secondary">Renewal window
            <select className="rounded border border-border-hairline bg-surface-1 px-2 py-1" value={months}
              onChange={(event) => setMonths(event.target.value === "6" ? 6 : 12)}>
              <option value="6">Next 6 months</option><option value="12">Next 12 months</option>
            </select>
          </label>
          {(Object.keys(reportNames) as Kind[]).map((kind) => (
            <div key={kind} className="flex items-center gap-3">
              <span className="flex-1">{reportNames[kind]}</span>
              {(["pdf", "xlsx"] as const).map((format) =>
                format === "pdf" && (kind === "register" || kind === "revenue") ? null :
                  <button key={format} className="text-xs uppercase text-series-1 hover:underline disabled:opacity-50"
                    aria-label={`${reportNames[kind]} ${format}`} onClick={() => generate(kind, format)}>{format}</button>)}
            </div>
          ))}
        </fieldset>
        {message && <p role="status" className="text-xs text-text-secondary">{message}</p>}
        <Link href="/contracts/reports" className="block border-t border-border-hairline pt-3 text-series-1 hover:underline">Saved reports</Link>
      </div>
    </details>
  );
}
