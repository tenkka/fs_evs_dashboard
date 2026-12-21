import { RequireRole } from "@/components/auth/RequireRole";
import { ContractQueueMount } from "@/components/contracts/QueueBanner";

export default function ContractsLayout({ children }: { children: React.ReactNode }) {
  return <RequireRole roles={["admin"]}><ContractQueueMount />{children}</RequireRole>;
}
