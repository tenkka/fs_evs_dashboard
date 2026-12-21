"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAppDialog } from "@/components/AppDialog";
import { useAuthedUser } from "@/lib/UserContext";
import { deleteContract, saveDraft, syncTitle } from "@/lib/contracts/contracts";
import { confirmVersion } from "@/lib/contracts/versionWrites";
import { initialVersion, linked, planVersions, reviewContext, reviewedTerms, VersionError } from "@/lib/contracts/versions";
import { computeKeyDates, legacyReasons } from "@/lib/contracts/compute";
import { useContracts, useToday } from "@/lib/contracts/contractsStore";
import { attentionFields, confirmIssues, termsDraftZod } from "@/lib/contracts/terms";
import type { ContractView } from "@/lib/contracts/list";
import type { ContractTerms } from "@/lib/contracts/types";
import { ContractActions } from "./ContractActions";
import { ContractViewer, useViewer } from "./ContractViewer";
import { TermFields, button, inputClass, primary, human } from "./TermFields";
import { VersionReview } from "./VersionReview";

export function ReviewForm({ contract: c, initial, reviews = [], onClose, focusField }: {
  contract: ContractView; initial: ContractTerms; reviews?: ContractView[]; onClose?: () => void;
  focusField?: "general" | "rate" | "date";
}) {
  const editing = !!onClose;
  const router = useRouter();
  const { persona } = useAuthedUser();
  const { confirm } = useAppDialog();
  const viewer = useViewer(c);
  const today = useToday();
  const { contracts } = useContracts();
  const records = contracts ?? [];
  const [choice, setChoice] = useState(() => initialVersion(c, initial));
  const [terms, setTerms] = useState(initial);
  const [title, setTitle] = useState(c.title);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [baseline, setBaseline] = useState(c);
  const position = reviews.findIndex((item) => item.id === c.id);
  const next = reviews[position + 1];
  const previous = reviews[position - 1];
  const context = reviewContext(records, baseline, choice);
  const { terms: consolidated, history } = reviewedTerms(context.previous, terms, choice);
  const amendmentFields = choice.relationship === "amendment" && context.previous ? choice.amendmentFields ?? [] : undefined;
  const attention = c.extraction ? attentionFields(consolidated, c.extraction)
    .filter((field) => !amendmentFields || amendmentFields.includes(field)).length : 0;
  const duplicate = choice.relationship === "duplicate";
  const issues = confirmIssues(consolidated);
  const parsed = termsDraftZod.safeParse(terms);
  const dates = parsed.success ? computeKeyDates(consolidated, today) : null;
  const legacy = parsed.success ? legacyReasons(consolidated, today, history) : [];
  function editTerms(edited: ContractTerms) {
    const changed = termsDraftZod.keyof().options.filter((key) => edited[key] !== consolidated[key]);
    setTerms({ ...terms, ...Object.fromEntries(changed.map((key) => [key, edited[key]])) });
    setChoice({
      ...choice,
      ...(changed.includes("fringeHealthcare") && { manualRate: true }),
      ...(changed.includes("startDate") && !linked(baseline) && choice.effectiveDate === terms.startDate &&
        { effectiveDate: edited.startDate }),
      ...(choice.relationship === "amendment" && { amendmentFields: [...new Set([...(choice.amendmentFields ?? []), ...changed])] }),
    });
  }
  async function persist(confirming: boolean) {
    if (confirming && duplicate) {
      const original = context.target;
      if (!original || baseline.confirmedTerms) { setMessage("Select the original document first."); return; }
      if (!await confirm({
        title: "Discard upload",
        message: `Discard only this unconfirmed upload and open ${original.title}?`,
        confirmLabel: "Discard",
        danger: true,
      })) return;
      setBusy(true);
      try {
        await deleteContract(baseline, original);
        router.replace(`/contracts/${original.id}`);
      } catch { setMessage("Could not discard the upload. Refresh to check the original."); }
      finally { setBusy(false); }
      return;
    }
    if (!parsed.success) {
      setMessage(`Check: ${parsed.error.issues.map((issue) => human(issue.path.join("."))).join(", ")}`);
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      if (confirming) {
        planVersions(records, baseline, parsed.data, choice, today);
        const prompts = [...issues.warnings];
        if (context.previous && !linked(baseline)) {
          prompts.push(`Confirm and supersede ${context.previous.title} effective ${choice.effectiveDate}?`);
        }
        if (context.next && !linked(baseline)) prompts.push(`Insert before ${context.next.title} and recalculate the later versions?`);
        if (context.others.length) prompts.push("Confirm that you checked the source terms, missing fields and rate basis.");
        if (prompts.length && !await confirm({
          title: "Confirm contract",
          message: prompts.join("\n\n"),
          confirmLabel: "Confirm",
        })) return;
        const target = next?.id ?? previous?.id;
        await confirmVersion(baseline, parsed.data, syncTitle(baseline, consolidated, title), persona, choice, records);
        if (onClose) onClose();
        else router.push(target ? `/contracts/${target}` : "/contracts");
      } else {
        await saveDraft(baseline, parsed.data, title, persona, choice);
        setMessage("Draft saved.");
      }
    } catch (error) {
      setMessage(error instanceof VersionError ? error.message : "Could not save. Refresh to check whether the contract changed.");
    } finally {
      setBusy(false);
    }
  }
  // Adopt the new revision only after our own successful draft save.
  if (message === "Draft saved." && c.updatedAt.getTime() !== baseline.updatedAt.getTime()) {
    setBaseline(c);
    setTitle(c.title);
    setMessage("Saved.");
  }
  return (
    <>
      {!editing && <nav className="flex items-center justify-end gap-3">
        {previous && <Link className={button} href={`/contracts/${previous.id}`}>← Prev</Link>}
        <span>{position + 1} of {reviews.length}</span>
        {next && <Link className={button} href={`/contracts/${next.id}`}>Next →</Link>}
      </nav>}
      {!duplicate && !!issues.warnings.length && <div className="rounded-md bg-amber-50 p-3 text-amber-900">{issues.warnings.join(" · ")}</div>}
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <div className="lg:sticky lg:top-3"><ContractViewer viewer={viewer} scanned={c.extraction?.document.scanned} /></div>
        <section className="min-w-0 rounded-lg border border-border-hairline bg-surface-1 px-4 pt-4">
          <h2 className="mb-3 font-semibold">{editing ? "Edit contract" : `Extracted by AI — please check · ${attention} fields need attention`}</h2>
          <fieldset disabled={busy} className="min-w-0">
            <label className="mb-4 block text-xs font-medium">Title
              <input className={`${inputClass} mt-1`} value={title} onChange={(event) => setTitle(event.target.value)} />
            </label>
            <VersionReview current={baseline} raw={terms} choice={choice} records={records} update={setChoice} focusDate={focusField === "date"}
              restoreRate={(fringeHealthcare) => setTerms({ ...terms, fringeHealthcare })} />
            {!duplicate && <TermFields terms={consolidated} onChange={editTerms} extraction={c.extraction} jump={viewer.jump}
              focusRate={focusField === "rate"} amendmentFields={amendmentFields} previous={editing ? null : c.confirmedTerms} />}
          </fieldset>
          {!!c.extraction?.attentionNotes.length && <details className="mb-4">
            <summary className="cursor-pointer font-medium">AI notes</summary>
            <ul className="list-disc space-y-1 pl-5">{c.extraction.attentionNotes.map((note, i) => <li key={i}>{note}</li>)}</ul>
          </details>}
          {!duplicate && <div className="rounded-md bg-surface-2 p-3">
            Preview: {dates?.date ? `${human(dates.kind)} ${dates.date}` : "No end date"}
            {dates?.alertDate && ` · Alert from ${dates.alertDate}`}
            {dates?.noticeDeadline && ` · Notice by ${dates.noticeDeadline}`}
            {!!legacy.length && <p>Legacy: {legacy.join(" · ")}</p>}
          </div>}
          <div className="sticky bottom-0 mt-3 space-y-2 border-t border-border-hairline bg-surface-1 py-3">
            {message && <p role="status">{message}</p>}
            <div className="flex flex-wrap items-center justify-between gap-2">
              {editing ? <button className={button} disabled={busy} onClick={onClose}>Cancel</button>
                : <ContractActions contract={c} disabled={busy} />}
              <div className="flex gap-2">
                {!editing && <button disabled={busy} className={button} onClick={() => persist(false)}>Save draft</button>}
                <button disabled={busy} className={primary} onClick={() => persist(true)}>{duplicate ? "Discard duplicate" : editing ? "Confirm changes" : "Confirm"}</button>
              </div>
            </div>
          </div>
        </section>
      </div>
    </>
  );
}
