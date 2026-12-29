"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  LayoutDashboard,
  Clock,
  ClipboardList,
  CalendarRange,
  Gauge,
  Users,
  UtensilsCrossed,
  DollarSign,
  BookOpen,
  IdCard,
  PiggyBank,
  Bot,
  FolderOpen,
  FileSignature,
  ListChecks,
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";
import clsx from "clsx";
import { useAuthedUser } from "@/lib/UserContext";
import { useContractAttentionCount } from "@/lib/contracts/contractsStore";
import { useUnreadTaskCount } from "@/lib/contracts/tasks";
import type { Role } from "@/lib/auth";
import { AccountMenu } from "./AccountMenu";

// Remembered per-browser so a wide page (e.g. Finance's charts) doesn't force horizontal
// scrolling every time the sidebar comes back after a reload.
const COLLAPSED_KEY = "fs-evs-sidebar-collapsed";

const navItems: { href: string; label: string; employeeLabel?: string; icon: typeof LayoutDashboard; roles: Role[] }[] = [
  { href: "/", label: "Overview", icon: LayoutDashboard, roles: ["manager", "admin"] },
  { href: "/file-manager", label: "File Manager", icon: FolderOpen, roles: ["admin"] },
  { href: "/contracts", label: "Contract Management System", icon: FileSignature, roles: ["admin"] },
  { href: "/tasks", label: "Tasks", icon: ListChecks, roles: ["employee", "manager", "admin"] },
  { href: "/employees", label: "Employees", icon: Users, roles: ["manager", "admin"] },
  { href: "/timesheet", label: "Timesheet", icon: Clock, roles: ["employee", "manager", "admin"] },
  { href: "/scheduling", label: "Scheduling", icon: CalendarRange, roles: ["employee", "manager", "admin"] },
  { href: "/facility-forms", label: "Facility Forms", icon: ClipboardList, roles: ["employee", "manager", "admin"] },
  { href: "/kpis", label: "KPIs", icon: Gauge, roles: ["manager", "admin"] },
  { href: "/finance", label: "Finance", icon: DollarSign, roles: ["manager", "admin"] },
  { href: "/budget", label: "Budget", icon: PiggyBank, roles: ["admin"] },
  { href: "/manuals", label: "Manuals", icon: BookOpen, roles: ["employee", "manager", "admin"] },
  { href: "/profile", label: "My Profile", icon: IdCard, roles: ["employee", "manager", "admin"] },
  { href: "/assistant", label: "Assistant", icon: Bot, roles: ["employee", "manager", "admin"] },
];

export function Sidebar() {
  const pathname = usePathname();
  const { persona } = useAuthedUser();
  const attention = useContractAttentionCount(persona.role === "admin");
  const unreadTasks = useUnreadTaskCount();
  const visibleItems = navItems.filter((item) => item.roles.includes(persona.role));
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    try {
      const stored = localStorage.getItem(COLLAPSED_KEY) === "1";
      // Reading a persisted preference on mount — SSR has no localStorage, so this can only
      // happen client-side after the (always-expanded) first render, not in a render loop.
      // eslint-disable-next-line react-hooks/set-state-in-effect -- syncing from an external store (localStorage), not derived from render state
      setCollapsed(stored);
    } catch {
      // localStorage unavailable (private browsing, etc.) — just stay expanded.
    }
  }, []);

  const toggle = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(COLLAPSED_KEY, next ? "1" : "0");
      } catch {
        // Won't persist across reloads, but the toggle itself still works.
      }
      return next;
    });
  };

  if (collapsed) {
    return (
      <div className="relative hidden h-full md:block">
        <button
          onClick={toggle}
          aria-label="Show sidebar"
          title="Show sidebar"
          className="absolute left-2 top-4 z-10 flex h-8 w-8 items-center justify-center rounded-md border border-border-hairline bg-surface-1 text-text-secondary shadow-sm hover:bg-surface-2 hover:text-text-primary"
        >
          <PanelLeftOpen className="h-4 w-4" />
        </button>
      </div>
    );
  }

  return (
    <aside className="hidden h-full overflow-y-auto md:flex md:w-60 md:flex-col md:shrink-0 border-r border-border-hairline bg-surface-1">
      <div className="flex items-center gap-2 px-5 h-16 border-b border-border-hairline">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-series-1 text-white">
          <UtensilsCrossed className="h-4 w-4" />
        </div>
        <div className="flex-1 leading-tight">
          <p className="text-sm font-semibold text-text-primary">FS &amp; EVS</p>
          <p className="text-xs text-text-muted">Operations Dashboard</p>
        </div>
        <button
          onClick={toggle}
          aria-label="Hide sidebar"
          title="Hide sidebar"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-muted hover:bg-surface-2 hover:text-text-primary"
        >
          <PanelLeftClose className="h-4 w-4" />
        </button>
      </div>

      <nav className="flex-1 px-3 py-4 space-y-1">
        {visibleItems.map((item) => {
          const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
          const Icon = item.icon;
          const label = persona.role === "employee" && item.employeeLabel ? item.employeeLabel : item.label;
          return (
            <Link
              key={item.href}
              href={item.href}
              className={clsx(
                "flex items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors",
                active
                  ? "bg-series-1/10 text-series-1 font-medium"
                  : "text-text-secondary hover:bg-surface-2 hover:text-text-primary"
              )}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span className="min-w-0 flex-1 leading-tight">{label}</span>
              {item.href === "/contracts" && attention > 0 && (
                <span className="shrink-0 rounded-full bg-status-critical px-2 py-0.5 text-xs font-medium text-white">
                  {attention}
                </span>
              )}
              {item.href === "/tasks" && unreadTasks > 0 && (
                <span aria-label={`${unreadTasks} unread`} className="shrink-0 rounded-full bg-series-1 px-2 py-0.5 text-xs font-medium text-white">
                  {unreadTasks}
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      <AccountMenu />
    </aside>
  );
}
