"use client";

import { useState, type ReactNode } from "react";
import { Header } from "@/components/layout/Header";
import { useAuthedUser } from "@/lib/UserContext";
import type { AssistantDashboardData } from "@/lib/assistant/types";
import { AssistantRunProvider } from "@/components/assistant/AssistantRunProvider";
import { ChatList } from "@/components/assistant/ChatList";
import { ChatDrawerProvider, MobileChatDrawer } from "@/components/assistant/ChatDrawer";
import { DashboardContextLoader } from "@/components/assistant/DashboardContextLoader";

// Shared by /assistant and /assistant/[chatId]. A layout persists across those navigations, so the run
// controller here keeps going through the router.replace() after a new chat's first message.
export default function AssistantLayout({ children }: { children: ReactNode }) {
  const { persona } = useAuthedUser();
  // Spend/labor cost are restricted to the Finance/Budget pages by role elsewhere in the app —
  // only compute and hand over that snapshot for the roles that can already see it there.
  const canSeeFinancials = persona.role === "manager" || persona.role === "admin";
  const [data, setData] = useState<AssistantDashboardData>();
  const [drawerOpen, setDrawerOpen] = useState(false);

  return (
    // Bounded height: AppShell's column grows with its content, so without h-dvh the message list would
    // grow the page instead of scrolling inside itself.
    <div className="flex h-dvh min-h-0 flex-col overflow-hidden">
      {canSeeFinancials && <DashboardContextLoader onChange={setData} />}
      <AssistantRunProvider context={canSeeFinancials ? data : undefined}>
        <ChatDrawerProvider value={{ open: drawerOpen, setOpen: setDrawerOpen }}>
          <div className="shrink-0">
            <Header title="Dashboard Assistant" description="Ask about this dashboard or the company's FS & EVS operations" />
          </div>
          <div className="flex min-h-0 flex-1 overflow-hidden">
            <aside className="hidden overflow-y-auto border-r border-border-hairline bg-surface-1 md:flex md:w-64 md:shrink-0 md:flex-col">
              <ChatList />
            </aside>
            {drawerOpen && <MobileChatDrawer onClose={() => setDrawerOpen(false)} />}
            {children}
          </div>
        </ChatDrawerProvider>
      </AssistantRunProvider>
    </div>
  );
}
