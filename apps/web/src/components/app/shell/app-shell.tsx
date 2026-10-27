"use client";
import { useAppPathname } from "@/lib/pathname";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { TID } from "@weft/contracts";
import { AGENT_PAGE_TID } from "../../../../../../packages/contracts/src/ext/agent-page";
import { isPanelHotkey, panelHotkeyTarget } from "../../assist/conversation-core";
import { CONVERSATION_COPY } from "../../assist/copy";
import { cn } from "@weft/ui";
import { AgentProvider, useAgent } from "../agent-context";
import { AgentPanel } from "../agent/agent-panel";
import { CommandMenu } from "./command-menu";
import { BreadcrumbProvider } from "./crumbs";
import { AGENT_PANEL_ID, Header, SIDEBAR_ID } from "./header";
import { Sidebar } from "./sidebar";
import { SidebarDock } from "./sidebar-dock";
import { browserStore, readSidebarCollapsed, writeSidebarCollapsed } from "./sidebar-pref";
import { SIDEBAR_COLLAPSED_KEY } from "../../../../../../packages/contracts/src/ext/ui-revamp-shell";
import { mocksEnabled } from "@/lib/api/mocks";
import { HOSTED } from "@/lib/hosted/flags";
import { HostedBanner } from "../../hosted/hosted-banner";
import { consumeOpenInPanel, rememberAppPath } from "../agent-page/return";
import { TourShellBridge } from "../../tour/shell-bridge";
import { CursorAssistant } from "../../assist/assistant";
import { AssistProvider } from "../../assist/bridge";

function useMedia(q: string): boolean {
  const [m, setM] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [q]);
  return m;
}

function Frame({ children }: { children: ReactNode }) {
  const agent = useAgent();
  const pathname = useAppPathname();
  const desktop = useMedia("(min-width: 80rem)");
  const laptop = useMedia("(min-width: 64rem)");
  const phone = useMedia("(max-width: 39.99rem)");
  // The docked sidebar is full or an icon strip, never hidden (UI revamp feature 3): the person's last choice, read
  // before the first client paint (the server renders no docked sidebar, so nothing differs at hydration) and kept
  // in step with their other tabs.
  const [collapsed, setCollapsed] = useState(() => readSidebarCollapsed());
  const chooseCollapsed = (c: boolean) => { setCollapsed(c); writeSidebarCollapsed(c); };
  useEffect(() => {
    const on = (e: StorageEvent) => { if (e.key === SIDEBAR_COLLAPSED_KEY) setCollapsed(readSidebarCollapsed(browserStore())); };
    window.addEventListener("storage", on);
    return () => window.removeEventListener("storage", on);
  }, []);
  const [mobileNav, setMobileNav] = useState(false);
  const [search, setSearch] = useState(false);
  // Agent panel docks at desktop width; below it the panel overlays the page.
  const [prefLoaded, setPrefLoaded] = useState(false);
  // The Agent page is the agent at full width, so the side panel starts closed there (the toggle still opens it) and
  // what the person does with it on that page is not saved as their preference. Leaving the page restores the
  // saved state on a desktop window.
  const onAgentPage = isAgentPage(pathname);
  useEffect(() => { if (desktop && !prefLoaded) { agent.setOpen((o) => o || (!onAgentPage && readPref())); setPrefLoaded(true); } }, [desktop]); // eslint-disable-line react-hooks/exhaustive-deps
  // "Open in panel" on the Agent page (agent-page/return.ts) opens the panel on the page it goes back to, with the same
  // conversation active; any other way out restores the saved preference.
  useEffect(() => {
    if (onAgentPage) agent.setOpen(false);
    else if (consumeOpenInPanel()) agent.setOpen(true);
    else if (prefLoaded && desktop) agent.setOpen(readPref());
  }, [onAgentPage]); // eslint-disable-line react-hooks/exhaustive-deps
  // The app page the person is on, so "Open in panel" can go back to it from the Agent page.
  useEffect(() => { if (!onAgentPage) rememberAppPath(`${window.location.pathname}${window.location.search}`); }, [pathname, onAgentPage]);
  useEffect(() => { setMobileNav(false); }, [pathname]);
  // Only the person's own toggle is their preference: a panel an answer opened (autoOpen) leaves it as it was.
  useEffect(() => { if (prefLoaded && !onAgentPage && !agent.autoOpen) try { window.localStorage.setItem("weft.agentOpen", agent.open ? "1" : "0"); } catch { /* blocked */ } }, [agent.open, prefLoaded]); // eslint-disable-line react-hooks/exhaustive-deps
  usePanelHotkey(onAgentPage);

  const showSidebar = laptop;
  const dockAgent = desktop && agent.open;
  return (
    <div
      // relative + overflow clip: an absolutely positioned descendant with no nearer positioned ancestor (a screen
      // reader table) is contained and clipped here, so it can never make the document scrollable, and nothing can
      // scroll the shell itself (clip, unlike hidden, is not a scroll container).
      className="relative grid h-dvh overflow-clip"
      // The sidebar's column is as wide as the dock, whose width animates between the strip and the full sidebar.
      style={{ gridTemplateColumns: `${showSidebar ? "auto " : ""}minmax(0,1fr)${dockAgent ? " var(--app-agent-w)" : ""}` }}
    >
      {showSidebar ? <SidebarDock id={SIDEBAR_ID} collapsed={collapsed} onCollapsedChange={chooseCollapsed} onOpenSearch={() => setSearch(true)} /> : null}
      <div className={cn("flex min-h-0 min-w-0 flex-col bg-background", showSidebar && "border-l border-[var(--app-border)]")}>
        {/* The bar's sidebar toggle is only for the drawer below 1024 px; the docked sidebar has its own on its edge. */}
        <Header sidebarVisible={showSidebar} sidebarExpanded={mobileNav} onToggleSidebar={() => setMobileNav((v) => !v)} onOpenSearch={() => setSearch(true)} />
        {mocksEnabled ? <div className="border-b border-[var(--app-border)] bg-amber-3 px-4 py-1 text-1 text-amber-11">Mock data (NEXT_PUBLIC_WEFT_MOCKS=1). Nothing here talks to the API.</div> : null}
        {HOSTED ? <HostedBanner /> : null}
        <main data-app-main="" className="relative min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto">{children}</main>
      </div>
      {dockAgent ? <AgentPanel id={AGENT_PANEL_ID} className="min-h-0" /> : null}
      {!desktop && agent.open ? (
        <PanelOverlay onClose={() => agent.setOpen(false)}>
          {/* On a phone the overlay is the whole screen (the conversation spec 9). */}
          <AgentPanel id={AGENT_PANEL_ID} overlay phone={phone} className="w-full max-w-[var(--app-agent-w)] shadow-[var(--shadow-modal)] max-mobile:max-w-none" />
        </PanelOverlay>
      ) : null}
      {!laptop && mobileNav ? (
        <div className="fixed inset-0 z-40 bg-black/20" onClick={(e) => { if (e.target === e.currentTarget) setMobileNav(false); }}>
          <aside className="h-full w-[min(var(--app-sidebar-w),85vw)] bg-[var(--app-sidebar-bg)] shadow-[var(--shadow-modal)]"><Sidebar id={SIDEBAR_ID} onNavigate={() => setMobileNav(false)} onOpenSearch={() => { setMobileNav(false); setSearch(true); }} /></aside>
        </div>
      ) : null}
      <CommandMenu open={search} onOpenChange={setSearch} />
      <TourShellBridge setMobileNav={setMobileNav} laptop={laptop} desktop={desktop} />
      {/* The cursor assistant lives in the app shell only: the marketing pages and the portal keep the browser's menu. */}
      <CursorAssistant pathname={pathname} />
    </div>
  );
}

const FOCUSABLE = "a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex='-1'])";
/**
 * The panel over the page (below 1280 px): a modal dialog. Escape closes it (after the panel's own layers: listening is
 * cancelled first), Tab stays inside it while it is open, and focus goes back to what had it before (or the top bar's
 * panel toggle) when it closes. A press on the backdrop closes it too.
 */
function PanelOverlay({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const before = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const el = box.current;
    const a = document.activeElement;
    before.current = a instanceof HTMLElement && a !== document.body && !el?.contains(a) ? a : null;
    return () => {
      // Only when focus was in the overlay (or fell to the page body as it went): a field the person moved to keeps it.
      const now = document.activeElement;
      if (now && now !== document.body && !el?.contains(now) && now.isConnected) return;
      requestAnimationFrame(() => {
        const back = before.current?.isConnected ? before.current : document.querySelector<HTMLElement>(`[aria-controls="${AGENT_PANEL_ID}"]`);
        back?.focus({ preventScroll: true });
      });
    };
  }, []);
  return (
    // The backdrop stands for the panel in agent mode (data-agent-surface): a click on it closes the panel, never asks.
    <div ref={box} role="dialog" aria-modal="true" aria-label={CONVERSATION_COPY.panelTitle} data-agent-surface="" className="fixed inset-0 z-40 flex justify-end bg-black/20"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); onClose(); return; }
        if (e.key !== "Tab") return;
        const items = [...(box.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter((el) => el.offsetParent !== null || el === document.activeElement);
        if (!items.length) return;
        const first = items[0]!;
        const last = items[items.length - 1]!;
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }}>
      {children}
    </div>
  );
}

/**
 * Ctrl or Cmd Shift J moves focus between the page and the panel, opening the panel when it is closed (the person's
 * own open, so it is saved as their preference). From the page it goes to the newest turn's heading when that answer is
 * news (the panel has not had focus since it arrived: the card told a screen reader "Press Ctrl or Cmd Shift J to read
 * it"), else to the composer; from a turn's heading to the composer; from anywhere else in the panel back to the page.
 * On the Agent page the page's own composer takes it.
 */
function usePanelHotkey(onAgentPage: boolean) {
  const agent = useAgent();
  const live = useRef({ agent, onAgentPage });
  live.current = { agent, onAgentPage };
  const back = useRef<HTMLElement | null>(null);
  /** The newest turn when the panel last had focus: its answer is no longer news. */
  const visited = useRef<string | null>(null);
  useEffect(() => {
    const latest = (): string | null => [...live.current.agent.thread].reverse().find((x) => x.kind === "run" && x.runId && !x.background)?.runId ?? null;
    const headingOf = (panel: HTMLElement | null, runId: string | null) => (panel && runId ? panel.querySelector<HTMLElement>(`[data-turn-run~="${CSS.escape(runId)}"] [data-turn-heading]`) : null);
    const onFocus = (e: FocusEvent) => {
      const panel = document.getElementById(AGENT_PANEL_ID);
      if (panel && e.target instanceof Node && panel.contains(e.target)) visited.current = latest();
    };
    const onKey = (e: KeyboardEvent) => {
      if (!isPanelHotkey(e)) return;
      e.preventDefault();
      if (e.repeat) return;
      const { agent: a, onAgentPage: page } = live.current;
      const panel = document.getElementById(AGENT_PANEL_ID);
      const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const composer = page ? `[data-testid="${AGENT_PAGE_TID.composer}"]` : `[data-testid="${TID.agentComposer}"]`;
      const newest = page ? null : latest();
      const target = panelHotkeyTarget({
        inPanel: !!(panel && focused && panel.contains(focused)), onHeading: !!focused?.hasAttribute("data-turn-heading"),
        // A closed panel's turns are not drawn yet: the heading is looked for once it opens.
        latestRunId: newest, visitedRunId: visited.current, headingThere: !panel || !!headingOf(panel, newest),
      });
      if (target === "composer" && panel && focused && panel.contains(focused)) { document.querySelector<HTMLElement>(composer)?.focus({ preventScroll: true }); return; }
      if (target === "back") {
        // Back to what had focus on the page; with nothing to go back to, focus leaves the panel for the page body.
        if (back.current?.isConnected) back.current.focus({ preventScroll: true });
        else focused?.blur();
        return;
      }
      back.current = focused && focused !== document.body ? focused : null;
      if (!page && !a.open) a.setOpen(true);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const heading = target === "heading" ? headingOf(document.getElementById(AGENT_PANEL_ID), newest) : null;
        if (heading) { heading.scrollIntoView({ block: "start" }); heading.focus({ preventScroll: true }); return; }
        document.querySelector<HTMLElement>(composer)?.focus({ preventScroll: true });
      }));
    };
    window.addEventListener("keydown", onKey, { capture: true });
    document.addEventListener("focusin", onFocus);
    return () => { window.removeEventListener("keydown", onKey, { capture: true }); document.removeEventListener("focusin", onFocus); };
  }, []);
}

/** The full-page agent (/app/agent, any query). */
export function isAgentPage(pathname: string): boolean {
  return pathname === "/app/agent";
}

function readPref(): boolean {
  try { return window.localStorage.getItem("weft.agentOpen") !== "0"; } catch { return true; }
}

export function AppShell({ children }: { children: ReactNode }) {
  return <AgentProvider><AssistProvider><BreadcrumbProvider><Frame>{children}</Frame></BreadcrumbProvider></AssistProvider></AgentProvider>;
}
