"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Flag, TriangleAlert } from "lucide-react";
import { alertLabel, type ContractView } from "@/lib/contracts/list";

// Native popovers live in the top layer, outside the scrollable table's
// clipping boundary. Hover previews the reason; a click/tap keeps it open.
function Explanation({ label, className, children }: {
  label: ReactNode; className: string; children: ReactNode;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLSpanElement>(null);
  const pinned = useRef(false);
  const [open, setOpen] = useState(false);
  function position() {
    const popup = panel.current;
    const anchor = trigger.current?.getBoundingClientRect();
    if (!popup || !anchor) return;
    const gap = 8;
    const above = anchor.top - gap;
    const below = window.innerHeight - anchor.bottom - gap;
    if (above < 0 || below < 0 || anchor.right <= 0 || anchor.left >= window.innerWidth) {
      popup.hidePopover();
      return;
    }
    popup.style.maxHeight = `${Math.max(above, below)}px`;
    const top = popup.offsetHeight <= below || below >= above ? anchor.bottom : anchor.top - popup.offsetHeight;
    popup.style.top = `${top}px`;
    popup.style.left = `${Math.max(gap, Math.min(anchor.left, window.innerWidth - popup.offsetWidth - gap))}px`;
  }
  function show() {
    const popup = panel.current;
    if (!popup) return;
    if (!popup.matches(":popover-open")) popup.showPopover();
    position();
  }
  function close() {
    pinned.current = false;
    panel.current?.hidePopover();
  }
  useEffect(() => {
    if (!open) return;
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [open]);
  return (
    <span className="inline-flex" onPointerEnter={(e) => { if (e.pointerType === "mouse") show(); }}
      onPointerLeave={(e) => { if (e.pointerType === "mouse" && !pinned.current) close(); }}>
      <button ref={trigger} type="button" aria-describedby={id} aria-expanded={open} popoverTarget={id}
        className={`inline-flex min-h-7 items-center gap-1 rounded-md px-2 text-xs font-medium hover:underline focus-visible:outline-2 focus-visible:outline-series-1 ${className}`}
        onFocus={show} onBlur={close}
        onClick={(e) => {
          e.preventDefault();
          if (pinned.current) close();
          else { pinned.current = true; show(); }
        }}>{label}</button>
      <span ref={panel} id={id} role="tooltip" popover="auto"
        onToggle={(e) => {
          const visible = e.currentTarget.matches(":popover-open");
          if (!visible) pinned.current = false;
          setOpen(visible);
        }}
        className="fixed inset-auto m-0 w-[min(21rem,calc(100vw-1rem))] cursor-auto overflow-y-auto rounded-lg border border-border-hairline bg-surface-1 p-3 text-left text-sm leading-5 whitespace-normal text-text-primary shadow-lg">
        {children}
      </span>
    </span>
  );
}

function alertClass(c: ContractView): string {
  const urgency = c.urgency;
  const state = c.alertState;
  if (urgency === "critical" || state === "expired" || state === "overdue") {
    return "contract-alert-critical bg-status-critical/15 text-status-critical ring-1 ring-status-critical/40";
  }
  if (urgency === "one_month") return "bg-orange-100 text-orange-950 ring-1 ring-orange-300/60";
  if (urgency === "three_month" || state === "due") return "bg-amber-100 text-amber-900";
  return "bg-surface-2 text-text-secondary";
}

export function AlertChip({ contract }: { contract: ContractView }) {
  const { alertState: state, alertInsight, urgency } = contract;
  if (!state || !alertInsight) return <>—</>;
  const label = alertLabel(contract);
  const loud = urgency === "critical" || state === "expired" || state === "overdue" || state === "due";
  return (
    <Explanation className={alertClass(contract)}
      label={<>{loud && <TriangleAlert aria-hidden size={14} />}{label}</>}>
      <strong className="mb-1 block">{label}</strong>
      {alertInsight.reason}
      <span className="mt-2 block text-text-secondary">{alertInsight.action}</span>
    </Explanation>
  );
}

export function LegacyChip({ contract }: { contract: ContractView }) {
  const legacy = contract.legacyReasons;
  const data = contract.dataReasons;
  if (!legacy.length && !data.length) {
    return contract.alertState ? <span className="pl-2 text-xs">No flags</span> : <>—</>;
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {!!legacy.length && (
        <Explanation className="bg-amber-50 text-amber-900"
          label={<><Flag aria-hidden size={13} />Legacy ({legacy.length})</>}>
          <strong className="block">Legacy — rates or escalation may need negotiation</strong>
          {legacy.map((reason, i) => <span className="mt-2 block" key={reason}>{i + 1}. {reason}</span>)}
        </Explanation>
      )}
      {!!data.length && (
        <Explanation className="bg-sky-50 text-sky-950"
          label={<><Flag aria-hidden size={13} />Check data ({data.length})</>}>
          <strong className="block">Check data — confirm missing or unclear terms</strong>
          {data.map((reason, i) => <span className="mt-2 block" key={reason}>{i + 1}. {reason}</span>)}
        </Explanation>
      )}
    </span>
  );
}
