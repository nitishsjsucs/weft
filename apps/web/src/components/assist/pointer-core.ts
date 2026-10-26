// Where the assistant's pointer comes to rest on a target and where its label bubble goes (owner: assist). Pure: no
// DOM, so vitest covers it directly. Rects are viewport pixels as edges (tour/geometry.ts).
import { inflate, intersect, overlapArea, type Rect, type Side } from "../tour/geometry";

/**
 * The pointer's tip on the part of a target that can be seen: near its top left corner, at most 40 px in and 24 px
 * down, so on a tall panel or a long section it rests by the heading a person reads first, and on a small control
 * at its middle.
 */
export function pointerTip(visible: Rect): { x: number; y: number } {
  return { x: visible.left + Math.min((visible.right - visible.left) / 2, 40), y: visible.top + Math.min((visible.bottom - visible.top) / 2, 24) };
}

export interface BubbleInput {
  /** The part of the target that can be seen (the window and every clipping ancestor cut it). */
  visible: Rect;
  /** The window. */
  viewport: Rect;
  /** The bubble's measured size. */
  size: { width: number; height: number };
  /** The assistant's own cards: covered only when no side is clear of them. */
  avoid?: readonly Rect[];
  /** Between the target and the bubble: clear of the ring, which pads the target by 4. */
  gap?: number;
  /** From the window's edges. */
  pad?: number;
}

export interface BubblePlacement { left: number; top: number; side: Side | "inside" }

/** Sides tried, best first when two are as near the pointer. */
const ORDER: readonly Side[] = ["bottom", "top", "right", "left"];
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** How far a point is from a rect (0 inside it). */
function distance(r: Rect, p: { x: number; y: number }): number {
  const dx = Math.max(r.left - p.x, 0, p.x - r.right), dy = Math.max(r.top - p.y, 0, p.y - r.bottom);
  return Math.hypot(dx, dy);
}

/**
 * Where the label bubble goes: outside the visible part of its target, on the side nearest the pointer's tip (so it
 * reads as the pointer's label, by the edge the pointer rests at), whole inside the window, clear of the assistant's
 * cards when it can be. Along that side it lines up with the tip: under or over it, or level with it beside the
 * target. A target that fills the window on every side leaves no room outside it: the bubble then sits inside, just
 * right of the pointer, over the least of what the target shows. Never centred on a long side: on a full height panel
 * that is mid page, far from both the pointer and the panel's heading.
 */
export function placeBubble(i: BubbleInput): BubblePlacement {
  const gap = i.gap ?? 8, pad = i.pad ?? 8;
  const { width: w, height: h } = i.size;
  const t = i.visible, vp = i.viewport, tip = pointerTip(t);
  const minX = vp.left + pad, maxX = vp.right - pad - w, minY = vp.top + pad, maxY = vp.bottom - pad - h;
  const ring = inflate(t, gap - 2);
  const cands: (BubblePlacement & { cost: number })[] = [];
  const consider = (left: number, top: number, side: Side, rank: number) => {
    const box: Rect = { left, top, right: left + w, bottom: top + h };
    // Whole inside the window and clear of the target and its ring, or not a candidate at all.
    if (left < minX - 0.5 || left > maxX + 0.5 || top < minY - 0.5 || top > maxY + 0.5 || intersect(box, ring)) return;
    const covered = (i.avoid ?? []).reduce((n, a) => n + overlapArea(box, a), 0);
    cands.push({ left: Math.round(left), top: Math.round(top), side, cost: covered * 10 + distance(box, tip) + rank });
  };
  ORDER.forEach((side, rank) => {
    if (side === "bottom" || side === "top") {
      const y = side === "bottom" ? t.bottom + gap : t.top - gap - h;
      // Under or over the tip, else flush with the target's right end (clear of a card on the left).
      for (const x of [tip.x - 12, t.right - w]) consider(clamp(x, minX, maxX), y, side, rank);
    } else {
      const x = side === "right" ? t.right + gap : t.left - gap - w;
      // Level with the tip, else with the target's bottom end.
      for (const y of [tip.y - h / 2, t.bottom - h]) consider(x, clamp(y, minY, maxY), side, rank);
    }
  });
  const best = cands.reduce<(typeof cands)[number] | null>((b, c) => (!b || c.cost < b.cost ? c : b), null);
  if (best) return { left: best.left, top: best.top, side: best.side };
  // No room outside: inside the target, just right of the pointer's glyph (18 px), inside the window.
  return { left: Math.round(clamp(tip.x + 20, minX, maxX)), top: Math.round(clamp(tip.y - 4, minY, maxY)), side: "inside" };
}
