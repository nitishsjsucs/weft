"use client";
// The cursor assistant's visuals (research/cursor-assistant.md 4.5): the icon docked in a phone's corner, the cards
// placed next to the pointer, and the agent's ring on what it shows: the guided tour's ring in the agent red-orange,
// with no arrow and no label bubble (Nitish, 2026-10-27). They reuse the tour's ring, geometry and reduced-motion
// rules, so the assistant and the tour look like one system. Agent mode's own visuals are in agent-mode.tsx.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Sparkles } from "lucide-react";
import { cn } from "@weft/ui";
import { DURATION, EASE } from "@weft/ui/motion";
import { ASSIST_TID } from "../../../../../packages/contracts/src/ext/assist";
import { W3_TOPBAR_SHELL_DOM } from "../../../../../packages/contracts/src/ext/w3-topbar-shell";
import { placeCard, rectOf, type Rect } from "../tour/geometry";
import { TourRing } from "../tour/tour-ring";
import { reducedMotion } from "../tour/dom";
import { visibleRect } from "../tour/layout";
import { ASSIST_COPY } from "./copy";
import { DOCK_MIN_PX } from "./conversation-core";

/**
 * The open modal layer (a drawer or dialog) the assistant's interactive surfaces must live inside, or null. A modal
 * Radix dialog turns pointer events off on the body, hides its siblings from assistive tech and keeps focus inside
 * itself, so a card left outside it could not be clicked, read or typed into; portaled into the layer it can. The
 * cards are fixed in viewport pixels, so a layer is centred without a transform (a transform or translate would make
 * it their containing block and offset them, and its overflow would clip them).
 */
export function useLayerHost(): HTMLElement | null {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    let raf = 0;
    const find = () => {
      raf = 0;
      const modal = document.body.style.pointerEvents === "none";
      const layers = modal ? [...document.querySelectorAll<HTMLElement>("[role=dialog][data-state=open],[role=alertdialog][data-state=open]")].filter((d) => !d.closest("[data-assist-ui]")) : [];
      setHost(layers.at(-1) ?? null);
    };
    find();
    const obs = new MutationObserver(() => { if (!raf) raf = requestAnimationFrame(find); });
    obs.observe(document.body, { childList: true, attributes: true, attributeFilter: ["style"] });
    return () => { obs.disconnect(); cancelAnimationFrame(raf); };
  }, []);
  return host;
}

/**
 * Renders inside the open modal layer when there is one (useLayerHost), else at the end of the body. Always through
 * one container element that moves between them, so a drawer opening or closing never remounts what is inside (a
 * walkthrough keeps its step, an answer the person decided keeps its state, the pointer does not glide again).
 */
export function InLayer({ host, children }: { host: HTMLElement | null; children: ReactNode }) {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    const d = document.createElement("div");
    d.setAttribute("data-assist-layer", "");
    // No box of its own: a drawer that lays its children out in a grid or a flex row is not changed by it.
    d.style.display = "contents";
    setBox(d);
    return () => d.remove();
  }, []);
  useLayoutEffect(() => {
    const to = host ?? document.body;
    if (!box || box.parentElement === to) return;
    to.appendChild(box);
    // A modal layer hides the body's other children from assistive tech as it opens (aria-hidden), the container
    // among them while it still sat there; inside the layer it is the layer's own, so the mark comes off with it
    // (the layer's undo only removes the attribute, so it finds nothing amiss).
    if (host) { box.removeAttribute("aria-hidden"); box.removeAttribute("data-aria-hidden"); }
  }, [box, host]);
  // A layer that closes takes the container out with it; it goes back to the body before the next paint.
  useEffect(() => {
    if (!box) return;
    const obs = new MutationObserver(() => { if (!box.isConnected) document.body.appendChild(box); });
    obs.observe(document.body, { childList: true, subtree: true });
    return () => obs.disconnect();
  }, [box]);
  return box ? createPortal(children, box) : null;
}

/** Two rects within half a pixel of each other (or both absent). */
export function sameRect(a: Rect | null, b: Rect | null): boolean {
  if (!a || !b) return a === b;
  return Math.abs(a.left - b.left) < 0.5 && Math.abs(a.top - b.top) < 0.5 && Math.abs(a.right - b.right) < 0.5 && Math.abs(a.bottom - b.bottom) < 0.5;
}

/**
 * An element's rect, read once a frame while it is given (as the tour's ring follows its target): through a scroll,
 * a resize or a layout shift, the ring and the card that avoids it move with what is ringed.
 * Null when there is none or it left the page; no frame loop runs without one. `visible`: only the part that can be
 * seen (the window and every clipping ancestor cut it), null while none of it can.
 */
export function useTrackedRect(el: Element | null, visible = false): Rect | null {
  const [rect, setRect] = useState<Rect | null>(null);
  useLayoutEffect(() => {
    if (!el) { setRect(null); return; }
    let raf = 0;
    let last: Rect | null = null;
    const read = () => {
      const next = !el.isConnected ? null : visible ? visibleRect(el) : rectOf(el.getBoundingClientRect());
      if (!sameRect(last, next)) { last = next; setRect(next); }
    };
    const tick = () => { read(); raf = requestAnimationFrame(tick); };
    read();
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [el, visible]);
  return el ? rect : null;
}

/**
 * Where a small floating card goes near a point: beside it, inside the window (or, `right`, left of that edge), clear
 * of `avoid` (the ringed target).
 */
export function placeNear(at: { x: number; y: number }, size: { width: number; height: number }, avoid: Rect | null, right?: number | null): { left: number; top: number } {
  const vp: Rect = { left: 0, top: 0, right: Math.min(document.documentElement.clientWidth, right ?? Infinity), bottom: window.innerHeight };
  const target: Rect = { left: at.x - 8, top: at.y - 8, right: at.x + 16, bottom: at.y + 24 };
  const p = placeCard({ target, card: size, bounds: vp, obstacles: avoid ? [avoid] : [], avoid: [], order: ["bottom", "right", "top", "left"], gap: 10, pad: 12 });
  return p ? { left: p.left, top: p.top } : { left: Math.max(12, Math.min(vp.right - size.width - 12, at.x + 16)), top: Math.max(12, Math.min(vp.bottom - size.height - 12, at.y + 20)) };
}

/** A card's placed box in viewport pixels, with its corner radius (the pill is round, the card is not). */
interface Box { left: number; top: number; width: number; height: number; radius: string }
/** The composer's last placed box and when it went: the answer surface that takes over just after it grows from it. */
let composerBox: { box: Box; gone: number } | null = null;
/** How soon after the composer goes the answer surface counts as taking over from it (the same commit, in practice). */
const TAKE_OVER_MS = 150;
/** The docked agent panel's left edge (it docks at 1280 px and wider), or null when it is not docked beside the page. */
function dockedPanelLeft(): number | null {
  const el = window.innerWidth >= DOCK_MIN_PX ? document.getElementById(W3_TOPBAR_SHELL_DOM.agentPanel) : null;
  return el ? el.getBoundingClientRect().left : null;
}

/**
 * The box moves from one size and place to another (the card shrinking to the status pill and growing back): its
 * width, height, corners and offset over the sidebar's 220 ms on the ease-out curve (packages/ui motion), the new
 * content clipped inside it. Null under reduced motion, or when nothing changes.
 */
function morphBox(el: HTMLElement, from: Box, to: Box): Animation | null {
  if (reducedMotion() || typeof el.animate !== "function") return null;
  if (Math.abs(from.width - to.width) < 1 && Math.abs(from.height - to.height) < 1 && Math.abs(from.left - to.left) < 1 && Math.abs(from.top - to.top) < 1) return null;
  return el.animate([
    { width: `${from.width}px`, height: `${from.height}px`, borderRadius: from.radius, transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` },
    { width: `${to.width}px`, height: `${to.height}px`, borderRadius: to.radius, transform: "translate(0px, 0px)" },
  ], { duration: DURATION.sidebar, easing: EASE.out });
}

/** A fixed card positioned near a point (or as a bottom sheet on a phone), measured after each render. */
/**
 * `focusKey`: the card takes keyboard focus once it is placed, and again when the key changes (a new question in the
 * same card), so its controls are the next Tab stops instead of the end of the page.
 */
/**
 * `handlers`: the narrated task's card listens on itself (Space pauses while it has focus; hovering it or focusing one
 * of its controls holds the scene).
 */
/**
 * `bare`: no card of its own (hands-free's caption and pill draw their own surfaces), 300 px wide, its parts centred.
 */
/**
 * `pill`: the status pill at the cursor (hand-off variant 1, Nitish 2026-10-27), one round line 300 px wide. `morph`:
 * the composer and the answer surface are one thing that changes size: the answer surface grows or shrinks between the
 * card and the pill (morphBox) when `pill` changes, and from the composer it takes over from. Never on a phone's sheet.
 * `besidePanel`: the agent panel is docked beside the page (it opened for the answer, or the person opened it): the card
 * stays left of it, over the page, so it never covers the answer the panel holds. `tall`: the pill carries a line
 * under its own (voice out's), so its corners are a box's rather than one round line's.
 */
export function FloatingCard({ at, avoid, sheet, children, testId, tour, view, label, live, focusKey, handlers, bare, pill = false, morph, besidePanel = false, tall = false }: { at: { x: number; y: number }; avoid: Rect | null; sheet: boolean; children: ReactNode; testId: string; /** The guided tour's token, and what the card shows now (the tour waits for an answer). */ tour?: string; view?: string; label: string; live?: boolean; focusKey?: number | string; handlers?: Pick<React.HTMLAttributes<HTMLDivElement>, "onKeyDown" | "onPointerMove" | "onPointerLeave" | "onFocus" | "onBlur" | "onClickCapture">; bare?: boolean; pill?: boolean; morph?: "composer" | "answer"; besidePanel?: boolean; tall?: boolean }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const placed = sheet || pos !== null;
  /** The box as last placed (what a morph starts from), and the morph that runs now (placing waits for its end). */
  const box = useRef<Box | null>(null);
  const morphing = useRef<Animation | null>(null);
  const morphRef = useRef(sheet ? undefined : morph);
  morphRef.current = sheet ? undefined : morph;
  useEffect(() => {
    if (focusKey === undefined || !placed) return;
    const el = ref.current;
    // Unless focus is already inside it (the person is on one of its buttons).
    if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
  }, [focusKey, placed]);
  /** Places the card for its size now; while it morphs the size is the animation's, so placing waits for its end. */
  const place = () => {
    const el = ref.current;
    if (!el || sheet || morphing.current) return;
    // Its layout size, not the drawn one: the pop in scales it while it enters.
    const width = el.offsetWidth || 340, height = el.offsetHeight || 120;
    const next = placeNear(at, { width, height }, avoid, besidePanel ? dockedPanelLeft() : null);
    // A round pill's radius is half its height (its CSS value is "infinite", which would not move between the sizes).
    const radius = getComputedStyle(el).borderRadius;
    box.current = { ...next, width, height, radius: parseFloat(radius) > height / 2 ? `${height / 2}px` : radius };
    setPos(next);
  };
  const placeRef = useRef(place);
  placeRef.current = place;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || sheet) return;
    placeRef.current();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => placeRef.current());
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [at.x, at.y, avoid?.left, avoid?.top, avoid?.right, avoid?.bottom, sheet, besidePanel]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Runs a morph from `from` to where the card is now, placed at once for its new size. */
  const morphFrom = (from: Box) => {
    const el = ref.current;
    if (!el) return;
    // A morph still running gives way: the next one starts from the box it was going to.
    morphing.current?.cancel();
    morphing.current = null;
    placeRef.current();
    const to = box.current;
    if (!to) return;
    el.style.left = `${to.left}px`;
    el.style.top = `${to.top}px`;
    const a = morphBox(el, from, to);
    if (!a) return;
    morphing.current = a;
    // The card's own pop in would fight the morph's offset: the morph is its entrance.
    for (const c of el.getAnimations()) if (c !== a && c instanceof CSSAnimation) c.cancel();
    const end = () => { if (morphing.current !== a) return; morphing.current = null; placeRef.current(); };
    a.addEventListener("finish", end, { once: true });
    a.addEventListener("cancel", end, { once: true });
  };
  // The answer surface turns from the card into the pill, or back: from the box it had to the one it has now.
  const pillSeen = useRef(pill);
  useLayoutEffect(() => {
    const was = pillSeen.current;
    pillSeen.current = pill;
    if (was !== pill && morphRef.current === "answer" && box.current) morphFrom(box.current);
  }, [pill]); // eslint-disable-line react-hooks/exhaustive-deps
  // Taking over from the composer that just went (a question sent): the answer surface grows or shrinks from its box.
  const tookOver = useRef(false);
  useLayoutEffect(() => {
    if (!placed || tookOver.current) return;
    tookOver.current = true;
    const last = composerBox;
    if (morphRef.current !== "answer" || !last || performance.now() - last.gone > TAKE_OVER_MS) return;
    composerBox = null;
    morphFrom(last.box);
  }, [placed]); // eslint-disable-line react-hooks/exhaustive-deps
  // The composer leaves its box behind as it goes, for the answer surface that takes over from it.
  useLayoutEffect(() => () => { if (morphRef.current === "composer" && box.current) composerBox = { box: box.current, gone: performance.now() }; }, []);
  return (
    <div
      ref={ref}
      {...handlers}
      data-assist-ui=""
      data-testid={testId}
      data-tour={tour}
      data-view={view}
      data-form={pill ? "pill" : undefined}
      role="dialog"
      aria-modal="false"
      aria-label={label}
      aria-live={live ? "polite" : undefined}
      tabIndex={focusKey === undefined ? undefined : -1}
      // pointer-events-auto: a layer that turned the body's pointer events off (a modal menu closing) never disables it.
      className={cn("weft-assist-card pointer-events-auto fixed z-[72] flex max-h-[min(70vh,560px)] flex-col text-[13px] outline-none animate-[weft-pop_.2s_ease-out] motion-reduce:animate-none",
        bare ? "items-center" : cn("overflow-hidden bg-card shadow-[var(--shadow-modal)]", pill && !sheet ? (tall ? "rounded-2xl" : "rounded-full") : "rounded-xl"),
        sheet ? "inset-x-4 bottom-4 max-h-[60vh]" : bare || pill ? "w-[min(300px,calc(100vw-24px))]" : "w-[min(360px,calc(100vw-24px))]")}
      style={sheet ? undefined : pos ? { left: pos.left, top: pos.top } : { left: at.x + 16, top: at.y + 20, visibility: "hidden" }}
    >
      {children}
    </div>
  );
}

/**
 * The docked icon: a phone's way in (it has no right button and no Ctrl or Cmd J). It sits in the corner and steps
 * aside while the person types in a field. No icon follows a mouse pointer (agent mode, Nitish 2026-10-26: a quick
 * right-click is the way in there).
 */
export function CursorIcon({ onOpen, hidden, docked }: { onOpen: (at: { x: number; y: number }, el: HTMLButtonElement) => void; hidden: boolean; docked: boolean }) {
  const [quiet, setQuiet] = useState(false);
  useEffect(() => {
    const onFocus = () => { const a = document.activeElement as HTMLElement | null; setQuiet(!!a && !a.closest("[data-assist-ui]") && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.tagName === "SELECT" || a.isContentEditable)); };
    document.addEventListener("focusin", onFocus);
    document.addEventListener("focusout", onFocus);
    return () => { document.removeEventListener("focusin", onFocus); document.removeEventListener("focusout", onFocus); };
  }, []);
  const gone = hidden || quiet || !docked;
  return (
    <button
      type="button"
      data-assist-ui=""
      data-testid={ASSIST_TID.icon}
      data-armed="true"
      data-quiet={quiet ? "true" : "false"}
      aria-label={ASSIST_COPY.iconLabel}
      title={ASSIST_COPY.iconLabel}
      // An invisible button is no Tab stop and is not read out.
      tabIndex={gone ? -1 : 0}
      aria-hidden={gone ? true : undefined}
      // Keeps the page's text selection, so the question can read it.
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => { if (gone) return; const r = e.currentTarget.getBoundingClientRect(); onOpen({ x: r.left, y: r.top }, e.currentTarget); }}
      className={cn(
        "weft-assist-icon fixed right-4 bottom-4 z-[71] grid size-10 place-items-center rounded-full bg-gray-12 text-white shadow-[var(--shadow-modal)] outline-none transition-opacity duration-150 focus-visible:ring-2 focus-visible:ring-[var(--blue-9)] motion-reduce:transition-none",
        gone ? "pointer-events-none opacity-0" : "pointer-events-auto",
      )}
    >
      <Sparkles className="size-5" strokeWidth={2} aria-hidden />
    </button>
  );
}

/** The agent's ring in its own red-orange (tokens.css --agent) over the tour ring's geometry; the tour keeps its colour. */
const AGENT_RING_CSS = "[data-agent-ring] .weft-tour-ring{border-color:var(--agent);box-shadow:inset 0 0 0 2px color-mix(in oklab,var(--agent) 22%,transparent)}";
/** Keys that scroll the page: pressed outside a field, they end the ring as a wheel does. */
const SCROLL_KEYS = new Set(["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "]);

/**
 * The agent's outline on what it shows (Nitish, 2026-10-27): the tour's ring in the agent red-orange around the
 * target, following it through a scroll or a resize, with no arrow and no label bubble. `label` names what it rings
 * (data-label), and the ring's own polite status region says it once the ring is up, whether or not a card is open (a
 * chip pressed in the panel has none, and the pill that flew into the panel took its card with it). `onShown`: the ring
 * is up. `untilInput`: the ring goes when the person clicks or scrolls (a press anywhere, a wheel, a touch drag, a
 * scroll key outside a field), and `onGone` says so; a narrated task's replay moves its own rings and passes false.
 */
export function AgentRing({ target, label, onShown, onGone, untilInput = true }: { target: HTMLElement; label: string; onShown?: () => void; onGone?: () => void; untilInput?: boolean }) {
  const [gone, setGone] = useState(false);
  const [said, setSaid] = useState("");
  const shown = useRef(onShown);
  shown.current = onShown;
  const ended = useRef(onGone);
  ended.current = onGone;
  useEffect(() => {
    setGone(false);
    shown.current?.();
    // Written a moment after the region is in the page, so it is announced rather than read as the region's first content.
    setSaid("");
    const t = setTimeout(() => setSaid(label), 60);
    return () => clearTimeout(t);
  }, [target, label]);
  useEffect(() => {
    if (!untilInput) return;
    const end = () => { setGone(true); ended.current?.(); };
    const onKey = (e: KeyboardEvent) => {
      const t = e.target instanceof HTMLElement ? e.target : null;
      if (SCROLL_KEYS.has(e.key) && !(t && (t.isContentEditable || /^(?:INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))) end();
    };
    const opts = { capture: true, passive: true } as const;
    window.addEventListener("pointerdown", end, opts);
    window.addEventListener("wheel", end, opts);
    window.addEventListener("touchmove", end, opts);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", end, opts);
      window.removeEventListener("wheel", end, opts);
      window.removeEventListener("touchmove", end, opts);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [untilInput, target]);
  if (gone) return null;
  return (
    <span data-assist-ui="" data-agent-ring="" data-testid={ASSIST_TID.ring} data-label={label} className="contents">
      <style>{AGENT_RING_CSS}</style>
      <TourRing target={target} found secondary={[]} />
      <span role="status" className="sr-only">{said}</span>
    </span>
  );
}
