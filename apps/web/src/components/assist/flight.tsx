"use client";
// The status pill's flight into the agent panel (Nitish 2026-10-27). When a cursor question's answer is the panel's (a
// hand-off, a task, a long answer, approval cards), or the person presses the pill while it works, the pill leaves the
// cursor and lands on that turn in the panel (on the Agent page, which has no panel, on the turn in the page's feed). A
// FLIP style move: a copy of the pill starts on the pill's rect and moves to the turn's visible rect over DURATION.fly
// on the ease-out curve (packages/ui motion), its words fading as it goes, and is gone when it lands. It is only a
// picture: hidden from assistive tech and never clickable. Under reduced motion nothing flies (the pill goes and the
// panel opens), so the cursor does not mount it.
import { useLayoutEffect, useRef } from "react";
import { Check } from "lucide-react";
import { Spinner } from "@weft/ui/components";
import { DURATION, EASE } from "@weft/ui/motion";
import { AGENT_MODE_TID } from "../../../../../packages/contracts/src/ext/agent-mode";
import { AGENT_PAGE_TID } from "../../../../../packages/contracts/src/ext/agent-page";
import { W3_TOPBAR_SHELL_DOM } from "../../../../../packages/contracts/src/ext/w3-topbar-shell";
import type { Rect } from "../tour/geometry";
import { visibleRect } from "../tour/layout";

/** One flight: where the pill was, the turn it lands on, its line, and whether the answer is in (a check, not the spinner). */
export interface FlightPlan { key: number; from: Rect; runId: string; line: string; done: boolean }

/** The turn a pill lands on: its article in the agent panel, or its turn on the Agent page. */
export function landingOf(runId: string): HTMLElement | null {
  const id = CSS.escape(runId);
  return document.querySelector<HTMLElement>(`[data-agent-panel] article[data-turn-run~="${id}"]`)
    ?? document.querySelector<HTMLElement>(`[data-testid="${AGENT_PAGE_TID.turn}"][data-run-id="${id}"]`);
}

/** Frames the flight waits for its turn to be laid out and scrolled into view (the panel opens in the same commit). */
const SEEK_FRAMES = 30;

/**
 * Where the flight lands: the part of the turn that can be seen, once it has held still for a frame (the panel brings
 * it into view the frame after it mounts). A turn that cannot be seen lands on the panel itself.
 */
function landingRect(runId: string): Rect | null {
  return visibleRect(landingOf(runId)) ?? visibleRect(document.getElementById(W3_TOPBAR_SHELL_DOM.agentPanel));
}

const same = (a: Rect | null, b: Rect | null) => !!a && !!b && Math.abs(a.left - b.left) < 1 && Math.abs(a.top - b.top) < 1 && Math.abs(a.right - b.right) < 1 && Math.abs(a.bottom - b.bottom) < 1;

export function PillFlight({ plan, onDone }: { plan: FlightPlan; onDone: () => void }) {
  const box = useRef<HTMLDivElement | null>(null);
  const words = useRef<HTMLDivElement | null>(null);
  const done = useRef(onDone);
  done.current = onDone;
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || typeof el.animate !== "function") { done.current(); return; }
    const { from } = plan;
    let raf = 0;
    let frames = 0;
    let last: Rect | null = null;
    let anim: Animation | null = null;
    const land = (to: Rect | null) => {
      const w = from.right - from.left, h = from.bottom - from.top;
      const start = { left: `${from.left}px`, top: `${from.top}px`, width: `${w}px`, height: `${h}px`, borderRadius: `${h / 2}px`, opacity: 1 };
      // No turn and no panel to land on: the copy only fades where the pill was.
      const end = to ? { left: `${to.left}px`, top: `${to.top}px`, width: `${to.right - to.left}px`, height: `${to.bottom - to.top}px`, borderRadius: "12px", opacity: 0 } : { ...start, opacity: 0 };
      anim = el.animate([start, { ...end, opacity: 0.6, offset: 0.8 }, end], { duration: DURATION.fly, easing: EASE.out, fill: "forwards" });
      words.current?.animate?.([{ opacity: 1 }, { opacity: 0 }], { duration: Math.round(DURATION.fly * 0.4), easing: EASE.out, fill: "forwards" });
      const finish = () => done.current();
      anim.addEventListener("finish", finish, { once: true });
      anim.addEventListener("cancel", finish, { once: true });
    };
    const seek = () => {
      raf = 0;
      const found = !!landingOf(plan.runId);
      const r = landingRect(plan.runId);
      if ((found && same(r, last)) || ++frames >= SEEK_FRAMES) { land(r); return; }
      last = found ? r : null;
      raf = requestAnimationFrame(seek);
    };
    raf = requestAnimationFrame(seek);
    return () => { cancelAnimationFrame(raf); anim?.cancel(); };
  }, [plan]);
  const { from } = plan;
  return (
    <div ref={box} aria-hidden data-assist-ui="" data-testid={AGENT_MODE_TID.flight} data-run-id={plan.runId}
      className="pointer-events-none fixed z-[72] overflow-hidden rounded-full bg-card text-[13px] shadow-[var(--shadow-modal)]"
      style={{ left: from.left, top: from.top, width: from.right - from.left, height: from.bottom - from.top }}>
      <div ref={words} className="flex h-9 min-w-0 items-center gap-2 pr-3 pl-3">
        {plan.done ? <Check className="size-3.5 shrink-0 text-green-11" /> : <Spinner role="presentation" aria-hidden aria-label={undefined} className="size-3.5 shrink-0 text-agent" />}
        <span className="min-w-0 flex-1 truncate text-gray-11">{plan.line}</span>
      </div>
    </div>
  );
}
