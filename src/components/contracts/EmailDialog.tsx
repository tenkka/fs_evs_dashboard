"use client";

import { useEffect, useState } from "react";
import { authedFetch } from "@/lib/authedFetch";
import { useAuthedUser } from "@/lib/UserContext";
import { MAIL_MAX_RECIPIENTS, mailtoLink, parseRecipients, type NoteSummary } from "@/lib/contracts/notes";
import { downloadNoteSummaryPdf, errorText, NotesError, recordEmailed, renderNoteSummaryPdf } from "@/lib/contracts/notesStore";
import { Modal } from "./TaskDialog";
import { button, inputClass, primary } from "./TermFields";

async function toBase64(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function EmailDialog({ contractId, client, text, summary, onClose }: {
  contractId: string; client: string; text: string; summary: NoteSummary | null; onClose: () => void;
}) {
  const { persona } = useAuthedUser();
  const [mail, setMail] = useState<{ available: boolean; allowedDomains: string[] } | null>(null);
  const [to, setTo] = useState("");
  const [subject, setSubject] = useState(`${summary ? "Contract notes summary" : "Contract notes"}: ${client}`.slice(0, 200));
  const [body, setBody] = useState(text);
  const [attach, setAttach] = useState(!!summary);
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    authedFetch("/api/contracts/notes-email", { signal: controller.signal })
      .then((r) => r.ok ? r.json() : null)
      .then((data) => setMail({ available: !!data?.available, allowedDomains: data?.allowedDomains ?? [] }))
      .catch(() => { if (!controller.signal.aborted) setMail({ available: false, allowedDomains: [] }); });
    return () => controller.abort();
  }, []);

  const recipients = parseRecipients(to);
  const domains = mail?.allowedDomains ?? [];
  const blocked = domains.length ? recipients.list.filter((a) => !domains.includes(a.split("@").pop()!)) : [];
  const problem = recipients.invalid.length ? `Check these addresses: ${recipients.invalid.join(", ")}`
    : recipients.tooMany ? `Use at most ${MAIL_MAX_RECIPIENTS} recipients.`
    : blocked.length ? `These addresses are not allowed: ${blocked.join(", ")}` : "";
  const ready = !problem && !!subject.trim() && !!body.trim();

  async function run(action: () => Promise<void>, fallback: string) {
    setBusy(true);
    setError("");
    try { await action(); } catch (e) { setError(errorText(e, fallback)); } finally { setBusy(false); }
  }
  const send = () => run(async () => {
    let attachment;
    if (attach && summary) {
      const file = await renderNoteSummaryPdf(persona, summary, client);
      attachment = { name: file.name, base64: await toBase64(file.blob) };
    }
    const response = await authedFetch("/api/contracts/notes-email", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contractId, to: recipients.list, subject, text: body, attachment }),
    });
    if (!response.ok) throw new NotesError((await response.json().catch(() => null))?.error ?? "Could not send the email.");
    await recordEmailed(persona, contractId, recipients.list.length).catch(() => {});
    onClose();
  }, "Could not send the email. Retry.");

  return (
    <Modal title={reviewing ? "Review email" : "Email"} busy={busy} onClose={onClose}>
      <div className="space-y-4">
        {mail && !mail.available && (
          <p className="rounded-md bg-surface-2 p-3 text-text-secondary">
            Email sending is not connected yet. Open this in your email app{summary ? " and attach the PDF yourself" : ""}.
          </p>
        )}
        {reviewing ? (
          <div className="space-y-2 rounded-md border border-border-hairline p-3">
            <p><span className="font-medium">To:</span> {recipients.list.join(", ")}</p>
            <p><span className="font-medium">Subject:</span> {subject}</p>
            {attach && summary && <p><span className="font-medium">Attachment:</span> Summary PDF</p>}
            <p className="max-h-72 overflow-y-auto whitespace-pre-wrap break-words">{body}</p>
          </div>
        ) : <>
          <label className="block space-y-1">
            <span className="font-medium">To</span>
            <input className={inputClass} placeholder="name@example.com, other@example.com" value={to} onChange={(e) => setTo(e.target.value)} />
            {problem && <span className="block text-xs text-status-critical">{problem}</span>}
          </label>
          <label className="block space-y-1">
            <span className="font-medium">Subject</span>
            <input className={inputClass} maxLength={200} value={subject} onChange={(e) => setSubject(e.target.value)} />
          </label>
          <label className="block space-y-1">
            <span className="font-medium">Message</span>
            <textarea className={inputClass} rows={10} value={body} onChange={(e) => setBody(e.target.value)} />
          </label>
          {mail?.available && summary && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={attach} onChange={(e) => setAttach(e.target.checked)} /> Attach the summary PDF
            </label>
          )}
        </>}
        {error && <p role="alert" className="text-status-critical">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          {reviewing ? <>
            <button type="button" className={button} disabled={busy} onClick={() => setReviewing(false)}>Back</button>
            <button type="button" className={primary} disabled={busy} onClick={send}>{busy ? "Sending…" : "Send email"}</button>
          </> : mail?.available ? (
            <button type="button" className={primary} disabled={!ready || !recipients.list.length} onClick={() => setReviewing(true)}>Review</button>
          ) : <>
            <button type="button" className={button} onClick={() => navigator.clipboard.writeText(body).then(() => setCopied(true), () => setError("Could not copy."))}>
              {copied ? "Copied" : "Copy text"}
            </button>
            {summary && <button type="button" className={button} disabled={busy}
              onClick={() => run(() => downloadNoteSummaryPdf(persona, summary, client), "Could not create the PDF. Retry.")}>
              {busy ? "Creating PDF…" : "Download PDF"}
            </button>}
            <button type="button" className={primary} disabled={!mail || !ready}
              onClick={() => { window.location.href = mailtoLink(recipients.list, subject, body); }}>Open in email app</button>
          </>}
        </div>
      </div>
    </Modal>
  );
}
