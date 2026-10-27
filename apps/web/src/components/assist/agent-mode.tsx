"use client";
// Agent mode's visuals (UI revamp, Nitish 2026-10-26, feature 1; agent-mode-core.ts holds the pure parts): the agent
// cursor (lucide's open-source MousePointer2 icon, drawn by lucide-react with the red-orange agent stroke and a white
// fill, set as a CSS cursor with its hotspot at the tip), the outline on the thing under it, and the cue beside it
// (the "Agent mode · Esc to leave" pill, "Talking… release to send" while the right button is held, level bars while
// it listens, a small spinner while the agent thinks). All of it is visual and takes no pointer events: what a screen
// reader hears is in the composer's and the dialogue's own status regions.
import { useLayoutEffect, useRef } from "react";
import { MousePointer2 } from "lucide-react";
import { AGENT_COLOR, cn } from "@weft/ui";
import { Spinner } from "@weft/ui/components";
import { AGENT_MODE_TID } from "../../../../../packages/contracts/src/ext/agent-mode";
import { lastPointer } from "./context";
import { agentCursorValue, PANEL_SURFACES, type AgentCue } from "./agent-mode-core";
import { AGENT_MODE_COPY } from "./copy";
import { useTrackedRect } from "./visuals";

/** The CSS variable the agent cursor's value is written to (on the root element). */
export const AGENT_CURSOR_VAR = "--weft-agent-cursor";

/**
 * Agent mode's cursor rules: while the root element carries data-agent-mode, every element of the page shows the agent
 * cursor; the assistant's own surfaces, the agent panel and what stands for it (PANEL_SURFACES) keep their own cursors (a
 * text field's caret, a button's hand).
 */
export const AGENT_CURSOR_CSS = `html[data-agent-mode],html[data-agent-mode] body,html[data-agent-mode] body *:not(${["[data-assist-ui]", ...PANEL_SURFACES.split(",")].flatMap((s) => [s, `${s} *`]).join(",")}){cursor:var(${AGENT_CURSOR_VAR},default)!important}`;

/**
 * The agent cursor: the icon is rendered once (hidden, never read out), its markup becomes the cursor's data URI on
 * the root element, and the rules above apply it while agent mode is on.
 */
export function AgentCursor() {
  const icon = useRef<HTMLSpanElement | null>(null);
  useLayoutEffect(() => {
    const svg = icon.current?.querySelector("svg");
    if (!svg) return;
    document.documentElement.style.setProperty(AGENT_CURSOR_VAR, agentCursorValue(svg.outerHTML));
    return () => { document.documentElement.style.removeProperty(AGENT_CURSOR_VAR); };
  }, []);
  return (
    <>
      <span ref={icon} aria-hidden hidden data-assist-ui="">
        <MousePointer2 size={24} strokeWidth={2} color={AGENT_COLOR} fill="#ffffff" />
      </span>
      <style>{AGENT_CURSOR_CSS}</style>
    </>
  );
}

/** The red-orange outline around the thing under the agent cursor, following it through a scroll or a resize. */
export function AgentOutline({ target }: { target: Element | null }) {
  const r = useTrackedRect(target, true);
  if (!r) return null;
  return (
    <div aria-hidden data-assist-ui="" data-testid={AGENT_MODE_TID.outline}
      className="pointer-events-none fixed z-[70] rounded-md shadow-[var(--agent-ring)]"
      style={{ left: r.left - 3, top: r.top - 3, width: r.right - r.left + 6, height: r.bottom - r.top + 6 }} />
  );
}

/** Four level bars in the agent colour (the level from the microphone, 0 to 1). */
export function AgentBars({ level }: { level: number | null }) {
  const l = level ?? 0;
  return (
    <span aria-hidden data-testid={AGENT_MODE_TID.bars} className="flex h-3 items-end gap-px">
      {[0.08, 0.2, 0.4, 0.65].map((b, i) => <span key={b} className={cn("w-[3px] rounded-full", l >= b ? "bg-agent" : "bg-gray-6")} style={{ height: `${40 + i * 20}%` }} />)}
    </span>
  );
}

/** The cue's own look for each state (rendered at a point; AgentCueNearCursor follows the pointer). */
export function AgentCueView({ cue, level }: { cue: AgentCue; level: number | null }) {
  const pill = "inline-flex h-6 items-center gap-1.5 rounded-full bg-gray-12 px-2.5 text-1 font-medium whitespace-nowrap text-white shadow-[var(--shadow-modal)]";
  if (cue === "think") return <span data-testid={AGENT_MODE_TID.cue} data-cue={cue} className="grid size-6 place-items-center rounded-full bg-card text-agent shadow-[var(--shadow-modal)]"><Spinner data-testid={AGENT_MODE_TID.spinner} role="presentation" aria-hidden aria-label={undefined} className="size-3.5" /></span>;
  if (cue === "listen") return <span data-testid={AGENT_MODE_TID.cue} data-cue={cue} className="inline-flex h-6 items-center rounded-full bg-card px-2 shadow-[var(--shadow-modal)]"><AgentBars level={level} /></span>;
  if (cue === "talk") return <span data-testid={AGENT_MODE_TID.cue} data-cue={cue} className={pill}><AgentBars level={level} />{AGENT_MODE_COPY.talking}</span>;
  return <span data-testid={AGENT_MODE_TID.cue} data-cue={cue} className={pill}><span className="size-1.5 rounded-full bg-agent" />{AGENT_MODE_COPY.modePill}</span>;
}

/** The assistant's own surfaces and the agent panel: they keep the normal cursor, and the mode pill hides over them. */
const OWN_SURFACES = `[data-assist-ui],${PANEL_SURFACES}`;

/** Where the cue sits from the pointer: just above and to the right of the arrow, clear of the composer below it. */
const CUE_OFFSET = { x: 18, y: -30 };

/** The cue beside the cursor: it follows the pointer each frame it moves, inside the window. */
export function AgentCueNearCursor({ cue, level }: { cue: AgentCue | null; level: number | null }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!cue) return;
    let raf = 0;
    let at = lastPointer();
    /** The pointer rests on the assistant's own surface or the agent panel, where the normal cursor shows. */
    let onOwn = false;
    const place = () => {
      raf = 0;
      const el = ref.current;
      if (!el) return;
      // Before the pointer has moved in this window there is nowhere to be beside: the cue waits, unseen. Over the
      // dialogue, the composer or the panel the mode pill would sit on their words, and the cursor there is the normal
      // one, so it hides; a voice or thinking cue stays, since it says what is happening right now.
      if (!at || (onOwn && cue === "mode")) { el.style.visibility = "hidden"; return; }
      const w = el.offsetWidth || 160, vw = document.documentElement.clientWidth || window.innerWidth;
      const x = Math.max(8, Math.min(vw - w - 8, at.x + CUE_OFFSET.x));
      const y = Math.max(8, at.y + CUE_OFFSET.y);
      el.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
      el.style.visibility = "";
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      at = { x: e.clientX, y: e.clientY };
      const t = e.target instanceof Element ? e.target : null;
      onOwn = !!t?.closest(OWN_SURFACES);
      if (!raf) raf = requestAnimationFrame(place);
    };
    if (at) onOwn = !!document.elementFromPoint(at.x, at.y)?.closest(OWN_SURFACES);
    place();
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => { window.removeEventListener("pointermove", onMove); cancelAnimationFrame(raf); };
  }, [cue]);
  if (!cue) return null;
  return (
    <div ref={ref} aria-hidden data-assist-ui="" className="pointer-events-none fixed top-0 left-0 z-[75]">
      <AgentCueView cue={cue} level={level} />
    </div>
  );
}
