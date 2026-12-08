"use client";

import { createContext, useContext, useEffect, type ReactNode } from "react";
import { X } from "lucide-react";
import { ChatList } from "./ChatList";

// Below `md` the chat list lives in an overlay drawer; its open state is owned by the assistant layout
// and handed to ChatView (which has the "Chats" button) through this small context.

type ChatDrawerValue = { open: boolean; setOpen: (open: boolean) => void };
const ChatDrawerContext = createContext<ChatDrawerValue>({ open: false, setOpen: () => {} });

export function ChatDrawerProvider({ value, children }: { value: ChatDrawerValue; children: ReactNode }) {
  return <ChatDrawerContext.Provider value={value}>{children}</ChatDrawerContext.Provider>;
}

export function useChatDrawer(): ChatDrawerValue {
  return useContext(ChatDrawerContext);
}

/** Mounted only while open; closes on backdrop click, Escape, or after choosing a chat. */
export function MobileChatDrawer({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-40 md:hidden" role="dialog" aria-modal="true" aria-label="Chats">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="absolute inset-y-0 left-0 flex w-72 flex-col border-r border-border-hairline bg-surface-1 shadow-xl">
        <div className="flex items-center justify-between border-b border-border-hairline px-3 py-2">
          <span className="text-sm font-medium text-text-primary">Chats</span>
          <button
            onClick={onClose}
            aria-label="Close chats"
            className="flex h-7 w-7 items-center justify-center rounded-md text-text-muted hover:bg-surface-2 hover:text-text-primary"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <ChatList onNavigate={onClose} />
        </div>
      </div>
    </div>
  );
}
