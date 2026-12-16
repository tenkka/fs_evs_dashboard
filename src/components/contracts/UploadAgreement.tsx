"use client";

import { useState } from "react";
import type { ContractView } from "@/lib/contracts/list";
import type { VersionDraft } from "@/lib/contracts/types";
import { matchClients, normalizedName } from "@/lib/contracts/versions";
import type { FacilityDoc } from "@/lib/firestoreFacilities";
import { StatusChip } from "./StatusChip";

const services = { food_service: "Food service", evs: "EVS", other: "Other" };
const inputClass = "mt-1 block w-full rounded-md border border-border-hairline bg-surface-1 px-3 py-2";

export function UploadAgreement({ contracts, facilities, clientName, facilityId, draft, onChange }: {
  contracts: ContractView[];
  facilities: FacilityDoc[];
  clientName: string;
  facilityId: string;
  draft: VersionDraft;
  onChange: (value: VersionDraft) => void;
}) {
  const [search, setSearch] = useState("");
  const names = new Map(facilities.map((f) => [f.id, f.name]));
  const suggested = matchClients(contracts, clientName.trim() || null, facilityId || null);
  const key = normalizedName(search);
  const needsTarget = !!draft.relationship && draft.relationship !== "independent";
  const needsConfirmed = needsTarget && draft.relationship !== "duplicate";
  const candidates = key ? contracts.filter((c) => {
    const t = c.confirmedTerms ?? c.terms;
    const facility = names.get(t?.facilityId ?? c.pendingFacilityId ?? "");
    return [c.title, c.fileName, t?.clientName, facility].some((s) => normalizedName(s).includes(key));
  }) : suggested.length || !needsTarget ? suggested : contracts;

  return (
    <div className="space-y-3 border-t border-border-hairline pt-3">
      <label className="block font-medium">How does this document relate to the existing agreement?
        <select className={`${inputClass} font-normal`} value={draft.relationship ?? ""} onChange={(e) => {
          const relationship = (e.target.value || null) as VersionDraft["relationship"];
          const target = contracts.find((c) => c.id === draft.targetId);
          const keepTarget = relationship === "duplicate" || (relationship && relationship !== "independent" && target?.confirmedTerms);
          onChange({ relationship, targetId: keepTarget ? draft.targetId : null, effectiveDate: null });
        }}>
          <option value="">Decide during review</option>
          <option value="duplicate">Already ingested document</option>
          <option value="independent">New independent agreement</option>
          <option value="renewal">Renewal</option>
          <option value="amendment">Amendment</option>
          <option value="replacement">Replacement agreement</option>
        </select>
      </label>
      {draft.relationship === "duplicate" && (
        <p className="text-text-secondary">For a rescan or re-export, select the original below. Nothing will be uploaded.</p>
      )}
      {needsConfirmed && <p className="text-text-secondary">Choose a confirmed agreement. You’ll verify this link and its effective date during review.</p>}
      {draft.relationship !== "independent" && (
        <fieldset>
          <legend>{needsTarget ? "Select the existing agreement" : "Possible agreements"}</legend>
          <input className={inputClass} type="search" aria-label="Search agreements" placeholder="Search by client, facility, title or filename"
            value={search} onChange={(e) => {
              setSearch(e.target.value);
              onChange({ ...draft, targetId: null });
            }} />
          {!candidates.length && (key || clientName.trim() || facilityId) && (
            <p className="mt-2 text-text-secondary">No matches found. Try another name or title.</p>
          )}
          <div className="max-h-48 divide-y divide-border-hairline overflow-auto">
            {candidates.map((c) => {
              const t = c.confirmedTerms ?? c.terms;
              const site = t?.facilityId ?? c.pendingFacilityId;
              return (
                <label key={c.id} className="flex cursor-pointer gap-2 py-2">
                  <input type="radio" name="existing-agreement" className="mt-1 self-start" checked={draft.targetId === c.id}
                    disabled={needsConfirmed && !c.confirmedTerms}
                    onChange={() => onChange({ ...draft, targetId: c.id })} />
                  <span className="min-w-0 flex-1 break-words">
                    <span className="font-medium">{c.title}</span>{" "}<StatusChip contract={c} />
                    <span className="block text-text-secondary">
                      {t?.clientName || (c.titleEdited && c.title) || "Client unknown"} · {site ? names.get(site) ?? site : "No facility"}
                    </span>
                    <span className="block text-xs text-text-secondary">
                      {t?.serviceLines.map((line) => services[line]).join(", ") || "Services unknown"} · {t?.startDate ?? "Start unknown"} – {t?.endDate ?? "End unknown"}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
      )}
    </div>
  );
}
