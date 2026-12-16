import { useContractHistory } from "@/lib/contracts/contractsStore";
import { human } from "./TermFields";

export function HistoryTab({ id }: { id: string }) {
  const result = useContractHistory(id);
  if (!result) return <p role="status">Loading history…</p>;
  if (result.error) return <p role="alert">{result.error}</p>;
  if (!result.events.length) return <p>No history recorded.</p>;
  return (
    <ol className="space-y-5 border-l border-border-hairline pl-5">
      {result.events.map((event, index) => (
        <li key={index} className="relative">
          <span className="absolute -left-6 top-1.5 h-2 w-2 rounded-full bg-series-1" />
          <span className="font-medium">{human(event.type)}</span> · {event.byName}
          <time className="ml-2 text-xs text-text-muted">{event.at.toLocaleString()}</time>
          {event.note && <p className="text-text-secondary">{event.note}</p>}
          <ul className="mt-1 text-text-secondary">
            {event.changes?.map(({ field, from, to }) => <li key={field}>
              {human(field)}{from == null && to == null ? " changed" : `: ${from || "—"} → ${to || "—"}`}
            </li>)}
          </ul>
        </li>
      ))}
    </ol>
  );
}
