"use client";
// App sidebar (SPEC 11.3; research/wave3/topbar-design.md D1 and 7.2 to 7.4): a two-line workspace row, search with a
// New agent thread button beside it, then the nav. One pill style only (the Inbox count).
// Collapsed (UI revamp feature 3) it is a 56 px icon strip: the icons keep their place and order while the labels fade,
// group labels become thin dividers, the Inbox count becomes a dot on its icon, and search becomes an icon button (New
// agent thread shows in the peek). The labels stay in the accessibility tree, so every link keeps its name.
import Link from "next/link";
import { useAppPathname } from "@/lib/pathname";
import { useEffect, useState } from "react";
import { Plus, Search } from "lucide-react";
import { Button, Kbd, shortcutLabel } from "@weft/ui/components";
import { cn } from "@weft/ui";
import { TID, tid, W3_SHELL_TID } from "@weft/contracts";
import { activeNav, NAV, SETTINGS_ITEM, type NavItem } from "../nav";
import { usePendingCount } from "@/lib/api/hooks";
import { useCan } from "@/lib/api/access";
import { useAgent } from "../agent-context";
import { WeftMark } from "../weft-mark";
import { AGENT_PAGE_NEW_CHAT_EVENT, AGENT_PAGE_PATH } from "../../../../../../packages/contracts/src/ext/agent-page";
import { SIDEBAR_TID } from "../../../../../../packages/contracts/src/ext/ui-revamp-shell";

/** A label that fades out as the sidebar collapses to its strip (the width animation clips it; it is still read). */
const fade = (collapsed: boolean) => cn("transition-opacity duration-(--dur-sidebar) ease-(--ease-out)", collapsed && "opacity-0");

function Item({ item, active, pending, collapsed = false, onNavigate }: { item: NavItem; active: boolean; pending: number | null; collapsed?: boolean; onNavigate?: () => void }) {
  const Icon = item.icon;
  const count = item.badge === "inbox" && pending ? pending : 0;
  return (
    <Link
      href={item.href}
      data-testid={tid.nav(item.slug)}
      aria-current={active ? "page" : undefined}
      onClick={onNavigate}
      className={cn(
        "flex h-8 items-center gap-2.5 rounded-lg px-2 text-2 text-gray-12 outline-none transition-colors hover:bg-gray-a3 focus-visible:ring-2 focus-visible:ring-[var(--blue-9)]",
        active && "bg-[var(--app-item-active)] font-medium hover:bg-[var(--app-item-active)]",
      )}
    >
      <span className="relative shrink-0">
        <Icon className="size-4 text-gray-11" strokeWidth={1.5} />
        {/* On the strip the count becomes a dot on the icon; its number is still read with the link. */}
        {count && collapsed ? <span data-testid={SIDEBAR_TID.inboxDot} aria-hidden className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-accent-9 ring-2 ring-[var(--app-sidebar-bg)]" /> : null}
      </span>
      <span className={cn("min-w-0 flex-1 truncate whitespace-nowrap", fade(collapsed))}>{item.label}</span>
      {count ? (
        collapsed ? <span className="sr-only">{`${count} pending`}</span>
          : <span aria-label={`${count} pending`} className="inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-accent-9 px-1.5 text-[11px] leading-none font-semibold tabular text-white">{count}</span>
      ) : null}
    </Link>
  );
}

/** The platform's shortcut label, set after mount so the server render and the first client render agree. */
function useShortcut(key: string): string {
  const [label, setLabel] = useState(`⌘${key}`);
  useEffect(() => {
    const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
    setLabel(shortcutLabel(key, nav.userAgentData?.platform || nav.platform));
  }, [key]);
  return label;
}

/** Search field (opens the command menu) and the square New agent thread button. */
function SearchRow({ onOpenSearch, onNavigate, collapsed = false }: { onOpenSearch: () => void; onNavigate?: () => void; collapsed?: boolean }) {
  const agent = useAgent();
  const kbd = useShortcut("K");
  const pathname = useAppPathname();
  const newThread = () => {
    // On the Agent page the agent is the page itself: start a new chat there rather than opening the side panel.
    if (pathname === AGENT_PAGE_PATH || pathname.startsWith(`${AGENT_PAGE_PATH}/`)) {
      window.dispatchEvent(new Event(AGENT_PAGE_NEW_CHAT_EVENT));
      onNavigate?.();
      return;
    }
    agent.clear();
    agent.setOpen(true);
    onNavigate?.();
    // Focus the composer once the panel has rendered.
    requestAnimationFrame(() => requestAnimationFrame(() => (document.querySelector(`[data-testid="${TID.agentComposer}"]`) as HTMLElement | null)?.focus()));
  };
  // On the strip the row keeps its height, so the icons below never move: search shrinks to its icon (Ctrl or Cmd K
  // opens it either way), and New agent thread is in the peek (and the panel's own New conversation). It stays the
  // same button, so keyboard focus on it survives the strip opening into the peek and back.
  return (
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        data-testid={W3_SHELL_TID.sidebarSearch}
        onClick={onOpenSearch}
        aria-label={collapsed ? "Search" : undefined}
        aria-keyshortcuts="Meta+K Control+K"
        className={cn(
          "weft-press flex h-8 min-w-0 items-center gap-2 rounded-lg bg-card text-[13px] text-gray-9 shadow-[var(--shadow-border),var(--shadow-xs)] outline-none hover:bg-gray-2 focus-visible:ring-2 focus-visible:ring-[var(--blue-9)] focus-visible:ring-offset-1",
          collapsed ? "w-8 shrink-0 justify-center" : "flex-1 pr-1.5 pl-2.5",
        )}
      >
        <Search aria-hidden strokeWidth={1.5} className="size-4 shrink-0 text-gray-10" />
        {collapsed ? null : <span className="min-w-0 flex-1 truncate text-left">Search</span>}
        {collapsed ? null : <Kbd aria-hidden>{kbd}</Kbd>}
      </button>
      {collapsed ? null : (
        <Button variant="secondary" size="icon" data-testid={W3_SHELL_TID.newThread} data-full-menu-only="" onClick={newThread} aria-label="New agent thread">
          <Plus strokeWidth={1.5} className="text-gray-11" />
        </Button>
      )}
    </div>
  );
}

/** `collapsed`: the 56 px icon strip (the column's width and the clipping are the dock's, sidebar-dock.tsx). */
export function Sidebar({ id, onNavigate, onOpenSearch, collapsed = false }: { id?: string; onNavigate?: () => void; onOpenSearch: () => void; collapsed?: boolean }) {
  const pathname = useAppPathname();
  const active = activeNav(pathname);
  const pending = usePendingCount();
  const can = useCan();
  return (
    <nav id={id} aria-label="App" data-collapsed={collapsed ? "true" : undefined} className="flex h-full flex-col gap-1 overflow-x-hidden overflow-y-auto px-3 pt-2 pb-3">
      <div className="flex h-10 items-center gap-2.5 rounded-lg px-1">
        <span className="grid size-6 shrink-0 place-items-center rounded-md bg-gray-12 text-white"><WeftMark className="size-4" /></span>
        <span className={cn("flex min-w-0 flex-1 flex-col whitespace-nowrap", fade(collapsed))}>
          <span className="truncate text-2 leading-5 font-medium">Larkspur Robotics</span>
          <span className="truncate text-1 text-gray-11">Admin</span>
        </span>
      </div>
      <div className="mt-1 mb-2"><SearchRow collapsed={collapsed} onOpenSearch={onOpenSearch} onNavigate={onNavigate} /></div>
      {NAV.map((g, i) => (
        <div key={g.label ?? i} data-tour="nav-group" data-group={g.label ?? "Main"} className={cn(g.label && "mt-4")}>
          {g.label ? (
            // The label and the strip's divider share one row, so the icons below never move as it collapses.
            <div className="relative mb-1 h-4 px-2">
              <div className={cn("truncate text-1 leading-4 font-medium whitespace-nowrap text-gray-10", fade(collapsed))}>{g.label}</div>
              <div aria-hidden className={cn("absolute inset-x-1.5 top-1/2 h-px bg-[var(--app-border)] transition-opacity duration-(--dur-sidebar) ease-(--ease-out)", !collapsed && "opacity-0")} />
            </div>
          ) : null}
          <div className="flex flex-col gap-0.5">
            {g.items.filter((it) => !it.domain || can(it.domain)).map((it) => <Item key={it.slug} item={it} active={active?.slug === it.slug} pending={pending} collapsed={collapsed} onNavigate={onNavigate} />)}
          </div>
        </div>
      ))}
      <div className="mt-auto pt-4"><Item item={SETTINGS_ITEM} active={active?.slug === "settings"} pending={null} collapsed={collapsed} onNavigate={onNavigate} /></div>
    </nav>
  );
}
