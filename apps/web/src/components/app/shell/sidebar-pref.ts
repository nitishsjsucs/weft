// The main sidebar's remembered choice and its peek (UI revamp feature 3). Collapsed or expanded is the person's last
// choice, kept in this browser and applied on every page; a blocked store reads as expanded. While collapsed, the
// strip shows the full menu over the page (a peek, no reflow) as the pointer rests on it, and the edge toggle pins it.
import { SIDEBAR_COLLAPSED_KEY } from "../../../../../../packages/contracts/src/ext/ui-revamp-shell";

type Store = Pick<Storage, "getItem" | "setItem">;

/** window.localStorage, or null where it is missing or blocked (server render, a locked-down browser). */
export function browserStore(): Store | null {
  try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
}

/** The person's last choice: collapsed only when they chose it. */
export function readSidebarCollapsed(store: Store | null = browserStore()): boolean {
  try { return store?.getItem(SIDEBAR_COLLAPSED_KEY) === "1"; } catch { return false; }
}

export function writeSidebarCollapsed(collapsed: boolean, store: Store | null = browserStore()): void {
  try { store?.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? "1" : "0"); } catch { /* blocked: the choice lasts this visit */ }
}

/**
 * How wide the column and the menu over it are. The column (which moves the page) follows the person's choice only;
 * a peek widens the menu alone, so it lies over the page instead of pushing it.
 */
export function sidebarLayout(collapsed: boolean, peek: boolean): { column: "strip" | "full"; menu: "strip" | "full"; overPage: boolean } {
  const menu = !collapsed || peek ? "full" : "strip";
  return { column: collapsed ? "strip" : "full", menu, overPage: collapsed && menu === "full" };
}

/** A pointer that may peek the strip: a mouse or a pen resting on it, never a tap (a tap opens the link under it). */
export function peeksOnPointer(pointerType: string): boolean {
  return pointerType !== "touch";
}
