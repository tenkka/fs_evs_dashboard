"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Bot } from "lucide-react";

/** Floating launcher for the Dashboard Assistant, shown on every authenticated page except its own (/assistant and every /assistant/<chatId>). */
export function AssistantFab() {
  const pathname = usePathname();
  if (pathname.startsWith("/assistant")) return null;

  return (
    <Link
      href="/assistant"
      aria-label="Open Dashboard Assistant"
      className="group fixed bottom-5 right-5 z-50 flex h-14 w-14 items-center justify-center rounded-full bg-series-1 text-white shadow-lg transition-transform hover:scale-105"
    >
      <Bot className="h-6 w-6" />
      <span className="pointer-events-none absolute right-16 whitespace-nowrap rounded-md bg-surface-2 px-2.5 py-1.5 text-xs font-medium text-text-primary opacity-0 shadow-md transition-opacity group-hover:opacity-100">
        Dashboard Assistant
      </span>
    </Link>
  );
}
