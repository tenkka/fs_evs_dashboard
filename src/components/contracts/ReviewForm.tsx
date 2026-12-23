"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAppDialog } from "@/components/AppDialog";
import { useAuthedUser } from "@/lib/UserContext";
import { deleteContract, saveDraft, syncTitle } from "@/lib/contracts/contracts";
import { confirmVersion } from "@/lib/contracts/versionWrites";
import { initialVersion, linked, linkedDocuments, planVersions, reviewContext, reviewedTerms, VersionError } from "@/lib/contracts/versions";
import { computeKeyDates, legacyReasons } from "@/lib/contracts/compute";
import { useContracts, useToday } from "@/lib/contracts/contractsStore";
import { amendmentFieldsAfterEdit, detectAmendmentChanges, type ReviewSummaryField } from "@/lib/contracts/comparison";
import { attentionFields, confirmIssues, termsDraftZod, toTerms } from "@/lib/contracts/terms";
import type { ContractExtraction } from "@/lib/contracts/extractionSchema";
import { rewriteAmendedSummaries } from "@/lib/contracts/summarize";
import type { ContractView } from "@/lib/contracts/list";
import type { ContractTerms } from "@/lib/contracts/types";
import { ContractActions } from "./ContractActions";
import { LinkedContractViewer } from "./LinkedContractViewer";
import { TermFields, button, inputClass, primary, human } from "./TermFields";
import { VersionReview } from "./VersionReview";

function withExtractedNoticeWindow(terms: ContractTerms, extraction: ContractExtraction | null) {
  if (!extraction || terms.nonRenewalNoticeMaxDays != null) return terms;
  const extracted = toTerms(extraction);
  if (extracted.nonRenewalNoticeMaxDays == null) return terms;
  return {
    ...terms,
    nonRenewalNoticeDays: terms.nonRenewalNoticeDays ?? extracted.nonRenewalNoticeDays,
    nonRenewalNoticeMaxDays: extracted.nonRenewalNoticeMaxDays,
  };
}

export function ReviewForm({ contract: c, initial, reviews = [], onClose, focusField, fill }: {
  contract: ContractView; initial: ContractTerms; reviews?: ContractView[]; onClose?: () => void;
  focusField?: "general" | "rate" | "date";
  fill?: boolean;
}) {
  const editing = !!onClose;
  const router = useRouter();
  const { persona } = useAuthedUser();
  const { confirm } = useAppDialog();
  const today = useToday();
  const { contracts } = useContracts();
  const records = useMemo(() => contracts ?? [], [contracts]);
  const [choice, setChoice] = useState(() => initialVersion(c, initial));
  const documents = linkedDocuments(records, c, choice.targetId, choice.relationship);
  const [docPage, setDocPage] = useState(1);
  const [terms, setTerms] = useState(() => withExtractedNoticeWindow(initial, c.extraction));
  const [title, setTitle] = useState(c.title);
  const [busy, setBusy] = useState(false);
  const [rewriting, setRewriting] = useState(false);
  const [message, setMessage] = useState("");
  const [baseline, setBaseline] = useState(c);
  const position = reviews.findIndex((item) => item.id === c.id);
  const next = reviews[position + 1];
  const previous = reviews[position - 1];
  const context = reviewContext(records, baseline, choice);
  const pendingAmendment = choice.relationship === "amendment" && !choice.changesApproved && !baseline.confirmedTerms;
  const awaitingRewrite = choice.relationship === "amendment" && !!choice.changesApproved && !choice.summariesRewritten
    && !!context.previous?.confirmedTerms;
  const reviewChoice = pendingAmendment ? { ...choice, amendmentFields: [] } : choice;
  const { terms: consolidated, history } = reviewedTerms(context.previous, terms, reviewChoice);
  const amendmentFields = choice.relationship === "amendment" && context.previous && !pendingAmendment
    ? choice.amendmentFields ?? [] : undefined;
  const detectedAmendmentFields = choice.relationship === "amendment" && context.previous?.confirmedTerms
    ? detectAmendmentChanges(context.previous.confirmedTerms, terms, c.extraction) : [];
  const displayedTerms = pendingAmendment ? terms : consolidated;
  const attention = c.extraction ? attentionFields(displayedTerms, c.extraction)
    .filter((field) => pendingAmendment || !amendmentFields || amendmentFields.includes(field)).length : 0;
  const duplicate = choice.relationship === "duplicate";
  const issues = confirmIssues(consolidated);
  const parsed = termsDraftZod.safeParse(terms);
  const dates = parsed.success ? computeKeyDates(consolidated, today) : null;
  const legacy = parsed.success ? legacyReasons(consolidated, today, history) : [];
  const rewriteSummaries = useCallback(async (nextChoice = choice, fields = nextChoice.amendmentFields ?? []) => {
    const previous = reviewContext(records, baseline, nextChoice).previous;
    if (!previous?.confirmedTerms) return { choice: nextChoice, terms };
    setRewriting(true);
    setMessage("");
    try {
      const { summaries, usedFallback } = await rewriteAmendedSummaries(
        baseline, previous, terms, fields, !nextChoice.summariesRewritten,
      );
      const nextTerms = { ...terms, ...summaries };
      setTerms(nextTerms);
      const rewritten = { ...nextChoice, amendmentFields: fields, changesApproved: true, summariesRewritten: true };
      setChoice(rewritten);
      if (usedFallback) setMessage("Summaries were rebuilt from the original agreement. Check them before confirming.");
      return { choice: rewritten, terms: nextTerms };
    } finally {
      setRewriting(false);
    }
  }, [baseline, choice, records, terms]);
  const rewriteOnce = useRef<string | null>(null);
  useEffect(() => {
    if (!baseline.confirmedTerms || !awaitingRewrite) return;
    const key = `${baseline.id}:${baseline.updatedAt.getTime()}`;
    if (rewriteOnce.current === key) return;
    rewriteOnce.current = key;
    void rewriteSummaries(choice, choice.amendmentFields ?? []);
  }, [awaitingRewrite, baseline, choice, rewriteSummaries]);
  function editTerms(edited: ContractTerms) {
    const changed = termsDraftZod.keyof().options.filter((key) => edited[key] !== displayedTerms[key]);
    if (!changed.length) return;
    setTerms({ ...terms, ...Object.fromEntries(changed.map((key) => [key, edited[key]])) });
    setChoice({
      ...choice,
      ...(changed.includes("fringeHealthcare") && { manualRate: true }),
      ...(changed.includes("startDate") && !linked(baseline) && choice.effectiveDate === terms.startDate &&
        { effectiveDate: edited.startDate }),
      ...(choice.relationship === "amendment" && {
        amendmentFields: amendmentFieldsAfterEdit(choice.amendmentFields ?? [], detectedAmendmentFields, changed),
        summariesRewritten: pendingAmendment ? false : choice.summariesRewritten || changed.some((field) =>
          field === "summary" || field === "revenueSummary" || field === "escalationSummary" || field === "terminationSummary"),
      }),
    });
  }
  function editSummary(field: ReviewSummaryField, value: string) {
    editTerms({ ...displayedTerms, [field]: value });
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
        let review = choice;
        let draft = parsed.data;
        if (choice.relationship === "amendment" && context.previous?.confirmedTerms && !choice.summariesRewritten) {
          const rewritten = await rewriteSummaries(choice, choice.amendmentFields ?? []);
          review = rewritten.choice;
          draft = rewritten.terms;
        }
        planVersions(records, baseline, draft, review, today);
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
        await confirmVersion(baseline, draft, syncTitle(baseline, reviewedTerms(context.previous, draft, review).terms, title), persona, review, records);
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
    <div className={fill ? "flex min-h-0 flex-1 flex-col gap-4 overflow-hidden" : undefined}>
      {!editing && <nav className="flex items-center justify-end gap-3">
        {previous && <Link className={button} href={`/contracts/${previous.id}`}>← Prev</Link>}
        <span>{position + 1} of {reviews.length}</span>
        {next && <Link className={button} href={`/contracts/${next.id}`}>Next →</Link>}
      </nav>}
      {!duplicate && !!issues.warnings.length && <div className="rounded-md bg-amber-50 p-3 text-amber-900">{issues.warnings.join(" · ")}</div>}
      <div className={`grid gap-4 lg:grid-cols-2 ${fill ? "min-h-0 flex-1 items-stretch overflow-hidden max-lg:grid-rows-[minmax(14rem,38vh)_minmax(0,1fr)]" : "items-start"}`}>
        <div className={fill ? "min-h-0 h-full overflow-auto" : "lg:sticky lg:top-3"}>
          <LinkedContractViewer documents={documents} currentId={c.id} page={docPage} />
        </div>
        <section className={`min-w-0 rounded-lg border border-border-hairline bg-surface-1 px-4 pt-4 ${fill ? "min-h-0 h-full overflow-y-auto" : ""}`}>
          <h2 className="mb-3 font-semibold">{editing ? "Edit contract" : `Extracted by AI — please check · ${attention} fields need attention`}</h2>
          {!duplicate && <p className="mb-3 text-sm text-text-secondary">
            {pendingAmendment
              ? "AI extracted knowledge from this document only. Edit any field if the AI is wrong, then approve the change list."
              : "AI extracted this document. Edit any field if the AI is wrong, then confirm."}
          </p>}
          <fieldset disabled={busy || rewriting} className="min-w-0">
            <label className="mb-4 block text-xs font-medium">Title
              <input className={`${inputClass} mt-1`} value={title} onChange={(event) => setTitle(event.target.value)} />
            </label>
            <VersionReview current={baseline} raw={terms} choice={choice} records={records} update={setChoice} focusDate={focusField === "date"}
              restoreRate={(fringeHealthcare) => setTerms({ ...terms, fringeHealthcare })} rewriting={rewriting}
              onApproveAmendment={(fields) => {
                const next = { ...choice, changesApproved: true, amendmentFields: fields, summariesRewritten: false,
                  manualRate: !!choice.manualRate && fields.includes("fringeHealthcare") };
                setChoice(next);
                void rewriteSummaries(next, fields);
              }}
              onEditAmendment={() => {
                if (c.extraction) setTerms({
                  ...terms, summary: c.extraction.summary, revenueSummary: c.extraction.revenue.summary,
                  escalationSummary: c.extraction.escalation.summary, terminationSummary: c.extraction.termination.summary,
                });
                setChoice({ ...choice, changesApproved: false, summariesRewritten: false });
              }}
              onSummaryChange={editSummary} />
            {!duplicate && !awaitingRewrite && !rewriting && <TermFields terms={displayedTerms} onChange={editTerms} extraction={c.extraction} jump={setDocPage}
              focusRate={focusField === "rate"} amendmentFields={amendmentFields} previous={editing ? null : c.confirmedTerms}
              showAll={pendingAmendment} />}
            {(awaitingRewrite || rewriting) && <p className="mb-4 text-sm text-text-secondary">
              Rewriting the current summaries from the original agreement and this amendment…
            </p>}
            {choice.relationship === "amendment" && context.previous?.confirmedTerms && baseline.confirmedTerms &&
              <button type="button" className={`${button} mb-4`} disabled={busy || rewriting}
                onClick={() => void rewriteSummaries(choice, choice.amendmentFields ?? [])}>
                Rewrite summaries
              </button>}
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
                <button disabled={busy || rewriting || pendingAmendment || awaitingRewrite} className={primary} onClick={() => persist(true)}>{duplicate ? "Discard duplicate" : editing ? "Confirm changes" : "Confirm"}</button>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
