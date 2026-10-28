// @weft/ui/motion: the revamp's motion tokens for script-driven motion (Web Animations, motion/react, scroll
// behaviour). tokens.css is the source of truth for CSS; test/motion.test.ts keeps these numbers in step with it.
// No React here, so server code can import it.

/** Easing curves. `out` for anything entering or leaving, `inOut` for something moving on screen, `drawer` for sheets. */
export const EASE = {
  out: "cubic-bezier(.23,1,.32,1)",
  inOut: "cubic-bezier(.77,0,.175,1)",
  drawer: "cubic-bezier(.32,.72,0,1)",
} as const;

/** Durations in milliseconds, named as in tokens.css (`--dur-<kebab name>`). */
export const DURATION = {
  tooltip: 125,
  popover: 160,
  popoverOut: 110,
  answer: 150,
  swap: 150,
  enter: 200,
  collapseOpen: 200,
  collapseClose: 150,
  sidebar: 220,
  drawer: 320,
  drawerOut: 200,
  /** The status pill at the cursor flying into the agent panel, onto its turn (Nitish 2026-10-27: about 450 to 600 ms). */
  fly: 520,
} as const;

export type DurationName = keyof typeof DURATION;

/** The gap between consecutive action buttons as they appear, and how far each rises (px). */
export const STAGGER_MS = 40;
export const RISE_PX = 4;
export const MESSAGE_RISE_PX = 6;
/** The press feedback on buttons (scale on :active). */
export const PRESS_SCALE = 0.97;

export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/** True when the person asked for reduced motion. False without a window (server render) or a matchMedia. */
export function prefersReducedMotion(win: Pick<Window, "matchMedia"> | undefined = globalThis.window): boolean {
  try {
    return Boolean(win?.matchMedia?.(REDUCED_MOTION_QUERY).matches);
  } catch {
    return false;
  }
}

/** A duration in ms for script-driven motion; 0 under reduced motion (it snaps). */
export function duration(name: DurationName, reduced: boolean): number {
  return reduced ? 0 : DURATION[name];
}

/** Smooth scrolling, or an instant jump under reduced motion. */
export function scrollBehavior(reduced: boolean): ScrollBehavior {
  return reduced ? "auto" : "smooth";
}

/**
 * The animation-delay for the item at `index` in a staggered row (the action buttons under an answer): a calc on the
 * --stagger token, so reduced motion (which sets it to 0) removes the stagger without the caller knowing. Indexes past
 * `cap` share the last delay, so a long row never makes anyone wait. A stagger never blocks input: the items are
 * clickable from the first frame.
 */
export function staggerDelay(index: number, cap = 3): string {
  const i = Number.isFinite(index) ? Math.max(0, Math.min(Math.trunc(index), Math.max(0, Math.trunc(cap)))) : 0;
  return i === 0 ? "0ms" : `calc(var(--stagger) * ${i})`;
}

/**
 * Which items are new since a list first settled, so history never animates (decisions, feature 4: "history never
 * animates on load"). Pass the baseline from the last call (null at first), the ids on screen now, and whether the
 * list has finished loading. Until `ready`, nothing counts as new; the ids present when it first becomes ready are
 * history; every id that arrives later is fresh and may animate in.
 */
export function freshIds(
  baseline: ReadonlySet<string> | null,
  ids: readonly string[],
  ready: boolean,
): { baseline: ReadonlySet<string> | null; fresh: ReadonlySet<string> } {
  if (baseline === null) return { baseline: ready ? new Set(ids) : null, fresh: new Set() };
  return { baseline, fresh: new Set(ids.filter((id) => !baseline.has(id))) };
}
