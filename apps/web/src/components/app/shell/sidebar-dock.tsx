"use client";
// The docked main sidebar at 1024 px and wider (UI revamp feature 3). It collapses to a 56 px icon strip and never
// disappears. The small round toggle straddles its right edge near the top and shows while the pointer is over the
// sidebar (always on a screen without hover, and whenever it has keyboard focus). While collapsed, resting the pointer
// on the strip (or tabbing into it) peeks the full menu over the page with no reflow; it closes on mouse-out (or as
// focus leaves, or on Escape), and the toggle pins it open. The width animates over --dur-sidebar on the ease-out
// curve and the labels fade; reduced motion makes --dur-sidebar .01ms, so it snaps.
import { useEffect, useRef, useState } from "react";
import { ChevronLeft } from "lucide-react";
import { cn } from "@weft/ui";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@weft/ui/components";
import { W3_SHELL_TID } from "@weft/contracts";
import { SIDEBAR_PEEK_DELAY_MS, SIDEBAR_TID } from "../../../../../../packages/contracts/src/ext/ui-revamp-shell";
import { Sidebar } from "./sidebar";
import { peeksOnPointer, sidebarLayout } from "./sidebar-pref";

const WIDTH = { strip: "var(--app-sidebar-strip-w)", full: "var(--app-sidebar-w)" } as const;
const MOTION = "duration-(--dur-sidebar) ease-(--ease-out)";

export function SidebarDock({ id, collapsed, onCollapsedChange, onOpenSearch }: { id: string; collapsed: boolean; onCollapsedChange: (collapsed: boolean) => void; onOpenSearch: () => void }) {
  const [peek, setPeek] = useState(false);
  const timer = useRef<number | null>(null);
  /** Focus moving to Search as a keyboard peek closes must not open the peek again. */
  const restoring = useRef(false);
  const stop = () => { if (timer.current !== null) { window.clearTimeout(timer.current); timer.current = null; } };
  useEffect(() => stop, []);
  // Expanding (the toggle, or the choice from another tab) ends a peek; collapsing never starts one by itself.
  useEffect(() => { stop(); setPeek(false); }, [collapsed]);
  const layout = sidebarLayout(collapsed, peek);
  const toggleLabel = collapsed ? "Expand sidebar" : "Collapse sidebar";

  return (
    <aside
      data-testid={SIDEBAR_TID.dock}
      data-state={collapsed ? "collapsed" : "expanded"}
      data-peek={layout.overPage ? "true" : undefined}
      // z-30: the peek lies over the page column (which comes later in the grid) but under overlays and dialogs.
      className={cn("group/sidebar relative z-30 min-h-0 transition-[width]", MOTION)}
      style={{ width: WIDTH[layout.column] }}
    >
      <div
        className={cn(
          "absolute inset-y-0 left-0 bg-[var(--app-sidebar-bg)] transition-[width,box-shadow]", MOTION,
          layout.overPage && "border-r border-[var(--app-border)] shadow-[var(--shadow-modal)]",
        )}
        style={{ width: WIDTH[layout.menu] }}
        onPointerEnter={(e) => {
          if (!collapsed || !peeksOnPointer(e.pointerType)) return;
          stop();
          timer.current = window.setTimeout(() => { timer.current = null; setPeek(true); }, SIDEBAR_PEEK_DELAY_MS);
        }}
        onPointerLeave={(e) => {
          stop();
          // A keyboard peek stays while focus is inside; a pointer peek closes as the pointer leaves.
          if (collapsed && !(e.currentTarget.contains(document.activeElement) && document.activeElement?.matches(":focus-visible"))) setPeek(false);
        }}
        onFocus={(e) => { if (!restoring.current && collapsed && e.target instanceof HTMLElement && e.target.matches(":focus-visible")) setPeek(true); }}
        onBlur={(e) => { if (collapsed && !(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setPeek(false); }}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || !layout.overPage) return;
          e.stopPropagation();
          // A control only the full menu has (New agent thread) unmounts as the peek closes: focus moves to Search
          // first, so the keyboard user stays in the sidebar instead of on the page body.
          const a = document.activeElement;
          if (a instanceof HTMLElement && e.currentTarget.contains(a) && a.closest("[data-full-menu-only]")) {
            restoring.current = true;
            e.currentTarget.querySelector<HTMLElement>(`[data-testid="${W3_SHELL_TID.sidebarSearch}"]`)?.focus();
            restoring.current = false;
          }
          setPeek(false);
        }}
      >
        {/* First in the tab order: it sits at the top of the sidebar. */}
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                data-testid={SIDEBAR_TID.toggle}
                aria-label="Toggle sidebar"
                aria-expanded={!collapsed}
                aria-controls={id}
                onClick={() => onCollapsedChange(!collapsed)}
                className={cn(
                  "absolute top-4 -right-3 grid size-6 place-items-center rounded-full bg-card text-gray-11 shadow-[var(--shadow-border),var(--shadow-xs)] outline-none",
                  "opacity-0 transition-opacity duration-(--dur-tooltip) ease-(--ease-out) group-hover/sidebar:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-[var(--blue-9)] hover:text-gray-12 [@media(hover:none)]:opacity-100",
                )}
              >
                <ChevronLeft aria-hidden strokeWidth={1.75} className={cn("size-3.5 transition-transform", MOTION, collapsed && "rotate-180")} />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">{toggleLabel}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
        <Sidebar id={id} collapsed={layout.menu === "strip"} onOpenSearch={onOpenSearch} />
      </div>
    </aside>
  );
}
