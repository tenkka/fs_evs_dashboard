"use client";

import { useState } from "react";
import { useAuthedUser } from "@/lib/UserContext";
import { getFacilityPeriodData } from "@/lib/assistantTools";
import { estimateRevenue, FRINGE_LABEL, revenueFromTerms } from "@/lib/contracts/compute";
import { saveRevenueEstimate } from "@/lib/contracts/contracts";
import { addDays, addMonths, todayLocal } from "@/lib/contracts/dates";
import type { ContractView } from "@/lib/contracts/list";
import { primary } from "./TermFields";

const money = (value: number) => value.toLocaleString("en-US", { style: "currency", currency: "USD" });

export function RevenueTab({ contract: c }: { contract: ContractView }) {
  const { persona } = useAuthedUser();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const terms = c.confirmedTerms!;
  const live = revenueFromTerms(terms);
  if (!live.applicable) return <p>{live.note}</p>;
  const estimate = c.revenueEstimate;
  const stale = estimate && estimate.inputsKey !== live.inputsKey;

  async function calculate() {
    if (!terms.facilityId) return;
    setBusy(true);
    setError("");
    try {
      const anchor = `${todayLocal().slice(0, 7)}-01`;
      const months = [];
      let employeeCount = 0;
      for (let offset = -3; offset < 0; offset++) {
        const start = addMonths(anchor, offset);
        const end = addDays(addMonths(start, 1), -1);
        const data = await getFacilityPeriodData(terms.facilityId, start, end);
        if (!data.employeeCount) {
          setError("No employees are linked to this facility in the dashboard, so wages can't be calculated.");
          return;
        }
        if (data.laborCostError || data.laborCost == null) {
          setError(data.laborCostError || "No wage data returned.");
          return;
        }
        employeeCount = data.employeeCount;
        months.push({ month: start.slice(0, 7), grossWages: data.laborCost });
      }
      await saveRevenueEstimate(c, estimateRevenue(terms, months, employeeCount, new Date()), persona);
    } catch {
      setError("Could not save the estimate. Check the contract and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="max-w-3xl space-y-4">
      <h2 className="font-semibold">{terms.revenueModel === "fixed_price" ? "Annual contract price" : "Annual management fee"}</h2>
      {live.flatAnnual != null && <p>{money(live.flatAnnual)} · {money(terms.managementFeeFlat!)}
        {terms.managementFeeFlatPeriod === "monthly" ? " per month × 12" : " per year"}</p>}
      {live.flatAnnual == null && terms.revenueModel === "fixed_price" && terms.managementFeeFlat != null && (
        <p>{money(terms.managementFeeFlat)} · period not monthly/annual (not annualized)</p>
      )}
      {live.wagePct != null && <p>{live.wagePct}% of annualized gross wages</p>}
      {!!live.missing.length && <p className="text-status-critical">{live.missing.join(" · ")}</p>}
      <h2 className="font-semibold">{FRINGE_LABEL}</h2>
      {live.flatFringeAnnual != null && <p>{money(live.flatFringeAnnual)} per year in fixed fringe charges</p>}
      {live.wageFringe != null && <p>{live.wageFringe}% of annualized gross wages</p>}
      {live.perEmployeeFringeMonthly != null && <p>{money(live.perEmployeeFringeMonthly)} × employee count × 12</p>}
      {!!terms.fringePct && <p>Combined rate used. Itemized amounts in Overview are not added again.</p>}
      {!live.wageFringe && !live.perEmployeeFringeMonthly && live.flatFringeAnnual == null && <p>No billed fringe amount specified.</p>}
      {(live.needsWages || estimate) && (
        <div className="space-y-3 border-t border-border-hairline pt-4">
          <h2 className="font-semibold">UKG estimate</h2>
          {stale && <p className="text-status-critical">Out of date — terms changed. Recalculate.</p>}
          {estimate && <>
            <p>Calculated {estimate.computedAt.toLocaleDateString()} · {estimate.employeeCount} linked employees</p>
            <ul>{estimate.months.map((month) => <li key={month.month}>{month.month}: {money(month.grossWages)}</li>)}</ul>
            <p>Annualized wages: {money(estimate.grossWages3m)} × 4 = {money(estimate.grossWages3m * 4)}</p>
            {estimate.managementFeeAnnual != null && <p>Annual management fee from wages: {money(estimate.managementFeeAnnual)}</p>}
            {estimate.fringeBilledAnnual != null && <p>{FRINGE_LABEL}: {money(estimate.fringeBilledAnnual)} per year from UKG</p>}
          </>}
          <p className="text-text-secondary">UKG labor cost is gross pay by pay date for employees linked to this facility in Firestore. The last three full calendar months are multiplied by four.</p>
          {live.needsWages && c.status !== "archived" && c.status !== "scheduled" && (terms.facilityId
            ? <button className={primary} disabled={busy} onClick={calculate}>{busy ? "Calculating…" : "Calculate from UKG"}</button>
            : <p>Link a facility first.</p>)}
          {error && <p role="alert" className="text-status-critical">{error}</p>}
        </div>
      )}
    </section>
  );
}
