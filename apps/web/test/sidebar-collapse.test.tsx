// The main sidebar collapses to an icon strip and never disappears (UI revamp feature 3, Nitish 2026-10-26): about
// 56 px, icons in their order, group labels as thin dividers, the Inbox count as a dot on its icon; the person's last
// choice is remembered on every page; while collapsed, hovering the strip peeks the full menu over the page with no
// reflow and the toggle pins it; the toggle is a small round button on the sidebar's right edge near the top, shown on
// hover, and the header's toggle is gone; the width animates over 220 ms on the ease-out curve and reduced motion
// snaps. Pure helpers, static renders and the shell's wiring read from its source (the browser check is
// e2e/site-sidebar.spec.ts).
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { tid, W3_SHELL_TID, W3_TOPBAR_SHELL_DOM } from "@weft/contracts";
import { SIDEBAR_COLLAPSED_KEY, SIDEBAR_STRIP_PX, SIDEBAR_TID } from "../../../packages/contracts/src/ext/ui-revamp-shell";
import { AgentProvider } from "../src/components/app/agent-context";
import { BreadcrumbProvider } from "../src/components/app/shell/crumbs";
import { Header } from "../src/components/app/shell/header";
import { Sidebar } from "../src/components/app/shell/sidebar";
import { SidebarDock } from "../src/components/app/shell/sidebar-dock";
import { peeksOnPointer, readSidebarCollapsed, sidebarLayout, writeSidebarCollapsed } from "../src/components/app/shell/sidebar-pref";
import { NAV } from "../src/components/app/nav";

vi.mock("next/navigation", () => ({ usePathname: () => "/app/inbox", useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }), useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/api/hooks", async (importOriginal) => ({ ...(await importOriginal<typeof import("../src/lib/api/hooks")>()), usePendingCount: () => 3 }));

const shell = (node: ReactNode) => renderToStaticMarkup(<AgentProvider><BreadcrumbProvider>{node}</BreadcrumbProvider></AgentProvider>);
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");
const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const memory = () => { const m = new Map<string, string>(); return { m, store: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } }; };

describe("the remembered choice", () => {
  it("is collapsed only once the person chose it, and survives a reload of the store", () => {
    const { m, store } = memory();
    expect(readSidebarCollapsed(store)).toBe(false);
    writeSidebarCollapsed(true, store);
    expect(m.get(SIDEBAR_COLLAPSED_KEY)).toBe("1");
    expect(readSidebarCollapsed(store)).toBe(true);
    writeSidebarCollapsed(false, store);
    expect(readSidebarCollapsed(store)).toBe(false);
  });

  it("a missing or blocked store reads as expanded and never throws", () => {
    const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(readSidebarCollapsed(null)).toBe(false);
    expect(readSidebarCollapsed(blocked)).toBe(false);
    expect(() => writeSidebarCollapsed(true, blocked)).not.toThrow();
  });
});

describe("the peek", () => {
  it("widens the menu alone, over the page; the column (which moves the page) follows the choice only", () => {
    expect(sidebarLayout(false, false)).toEqual({ column: "full", menu: "full", overPage: false });
    expect(sidebarLayout(true, false)).toEqual({ column: "strip", menu: "strip", overPage: false });
    expect(sidebarLayout(true, true)).toEqual({ column: "strip", menu: "full", overPage: true });
    // Expanded, a stray peek changes nothing.
    expect(sidebarLayout(false, true)).toEqual({ column: "full", menu: "full", overPage: false });
  });

  it("a mouse or a pen peeks; a tap does not", () => {
    expect(peeksOnPointer("mouse")).toBe(true);
    expect(peeksOnPointer("pen")).toBe(true);
    expect(peeksOnPointer("touch")).toBe(false);
  });
});

describe("the strip", () => {
  const strip = shell(<Sidebar id={W3_TOPBAR_SHELL_DOM.sidebar} collapsed onOpenSearch={() => {}} />);
  const full = shell(<Sidebar id={W3_TOPBAR_SHELL_DOM.sidebar} onOpenSearch={() => {}} />);

  it("keeps every nav item in order, each still named by its label", () => {
    const order = (html: string) => [...html.matchAll(/data-testid="nav-([a-z-]+)"/g)].map((m) => m[1]);
    expect(order(strip)).toEqual(order(full));
    expect(order(strip)).toEqual([...NAV.flatMap((g) => g.items.map((i) => i.slug)), "settings"].filter((s) => order(full).includes(s)));
    for (const g of NAV) for (const it of g.items) if (strip.includes(tid.nav(it.slug))) expect(text(strip)).toContain(it.label);
    // The labels fade (clipped by the width), they are not removed.
    expect(strip).toContain("opacity-0");
    expect(full).not.toMatch(/whitespace-nowrap[^"]*opacity-0/);
  });

  it("turns group labels into thin dividers in the same row, so the icons never move", () => {
    const dividers = (html: string) => [...html.matchAll(/<div aria-hidden="true" class="([^"]*h-px[^"]*)"/g)].map((m) => m[1]!);
    const labelled = NAV.filter((g) => g.label).length;
    expect(dividers(strip)).toHaveLength(labelled);
    expect(dividers(full)).toHaveLength(labelled);
    for (const d of dividers(strip)) expect(d).not.toContain("opacity-0");
    for (const d of dividers(full)) expect(d).toContain("opacity-0");
  });

  it("shows the Inbox count as a dot on its icon, its number still read with the link", () => {
    expect(strip).toContain(`data-testid="${SIDEBAR_TID.inboxDot}"`);
    expect(strip).toContain('<span class="sr-only">3 pending</span>');
    expect(strip).not.toContain('aria-label="3 pending"');
    expect(full).not.toContain(SIDEBAR_TID.inboxDot);
    expect(full).toContain('aria-label="3 pending"');
  });

  it("keeps search as one icon button in a row of the same height (New agent thread is in the peek)", () => {
    expect(strip).toMatch(new RegExp(`data-testid="${W3_SHELL_TID.sidebarSearch}"[^>]*aria-label="Search"[^>]*aria-keyshortcuts="Meta\\+K Control\\+K"`));
    expect(strip).not.toContain(`data-testid="${W3_SHELL_TID.newThread}"`);
    // The same button element in both states, so keyboard focus on it survives the strip opening into the peek.
    for (const html of [strip, full]) expect(html).toMatch(new RegExp(`<div class="flex items-center gap-1.5"><button type="button" data-testid="${W3_SHELL_TID.sidebarSearch}"`));
    expect(full).toContain(`data-testid="${W3_SHELL_TID.newThread}"`);
    expect(strip).not.toContain("<kbd");
    expect(full.match(/<kbd/g)).toHaveLength(1);
  });
});

describe("the dock and its edge toggle", () => {
  const dock = (collapsed: boolean) => shell(<SidebarDock id={W3_TOPBAR_SHELL_DOM.sidebar} collapsed={collapsed} onCollapsedChange={() => {}} onOpenSearch={() => {}} />);

  it("is the strip's width collapsed and the full width expanded, never gone", () => {
    expect(dock(true)).toMatch(new RegExp(`data-testid="${SIDEBAR_TID.dock}" data-state="collapsed"[^>]*style="width:var\\(--app-sidebar-strip-w\\)"`));
    expect(dock(false)).toMatch(new RegExp(`data-testid="${SIDEBAR_TID.dock}" data-state="expanded"[^>]*style="width:var\\(--app-sidebar-w\\)"`));
    expect(dock(true)).toContain(`id="${W3_TOPBAR_SHELL_DOM.sidebar}"`);
    expect(dock(true)).not.toContain("data-peek");
  });

  it("has one small round toggle on the right edge near the top, shown on hover or focus, wired to the sidebar", () => {
    for (const collapsed of [true, false]) {
      const html = dock(collapsed);
      const tag = html.match(new RegExp(`<button[^>]*data-testid="${SIDEBAR_TID.toggle}"[^>]*>`))![0];
      expect(tag).toContain('aria-label="Toggle sidebar"');
      expect(tag).toContain(`aria-expanded="${!collapsed}"`);
      expect(tag).toContain(`aria-controls="${W3_TOPBAR_SHELL_DOM.sidebar}"`);
      for (const c of ["rounded-full", "size-6", "-right-3", "top-4", "opacity-0", "group-hover/sidebar:opacity-100", "focus-visible:opacity-100", "[@media(hover:none)]:opacity-100"]) expect(tag).toContain(c);
      // First in the sidebar's tab order.
      expect(html.indexOf(SIDEBAR_TID.toggle)).toBeLessThan(html.indexOf(`id="${W3_TOPBAR_SHELL_DOM.sidebar}"`));
    }
  });

  it("animates the width over --dur-sidebar on the ease-out curve (reduced motion makes it .01ms)", () => {
    const html = dock(false);
    expect(html).toContain("transition-[width] duration-(--dur-sidebar) ease-(--ease-out)");
    const tokens = src("../../../packages/ui/src/tokens.css");
    expect(tokens).toContain(`--app-sidebar-strip-w: ${SIDEBAR_STRIP_PX}px`);
    expect(tokens).toMatch(/--dur-sidebar: 220ms/);
    expect(tokens).toMatch(/--ease-out: cubic-bezier\(\.23,1,\.32,1\)/);
    const reduced = tokens.slice(tokens.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduced).toMatch(/--dur-sidebar: \.01ms/);
  });
});

describe("the header and the shell", () => {
  const bar = (docked: boolean) => shell(<Header sidebarVisible={docked} sidebarExpanded={false} onToggleSidebar={() => {}} onOpenSearch={() => {}} />);

  it("the bar has no sidebar toggle and no search icon beside a docked sidebar; below 1024 px it keeps the drawer's", () => {
    expect(bar(true)).not.toContain("Toggle sidebar");
    expect(bar(true)).not.toContain("Search pages, people and payroll runs");
    expect(bar(false)).toContain('aria-label="Toggle sidebar"');
    expect(bar(false)).toContain('aria-label="Search pages, people and payroll runs"');
  });

  it("the shell docks the sidebar at 1024 px and wider whatever the choice, in an auto column, and remembers the choice", () => {
    const s = src("../src/components/app/shell/app-shell.tsx");
    expect(s).toContain("const showSidebar = laptop;");
    expect(s).not.toContain("sidebarHidden");
    expect(s).toContain('gridTemplateColumns: `${showSidebar ? "auto " : ""}');
    expect(s).toMatch(/useState\(\(\) => readSidebarCollapsed\(\)\)/);
    expect(s).toContain("writeSidebarCollapsed(c)");
    expect(s).toContain('window.addEventListener("storage"');
    // The bar's toggle only opens the drawer.
    expect(s).toContain("onToggleSidebar={() => setMobileNav((v) => !v)}");
  });
});
