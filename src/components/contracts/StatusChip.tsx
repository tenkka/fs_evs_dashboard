import { statusColors, statusLabel } from "@/lib/contracts/status";
import type { ContractDoc } from "@/lib/contracts/types";

export function StatusChip({ contract }: { contract: ContractDoc }) {
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-1 text-xs font-medium ${statusColors[contract.status]}`}>
      <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-current" />
      {statusLabel(contract)}
    </span>
  );
}
