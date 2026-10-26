// Where the cursor assistant's pointer rests and where its label bubble goes (components/assist/pointer-core.ts).
// Pure: no DOM, no React.
import { describe, expect, it } from "vitest";
import { placeBubble, pointerTip } from "../src/components/assist/pointer-core";
import { intersect, type Rect } from "../src/components/tour/geometry";

const r = (left: number, top: number, right: number, bottom: number): Rect => ({ left, top, right, bottom });
const DESK = r(0, 0, 1440, 900), PHONE = r(0, 0, 390, 844);
const SIZE = { width: 99, height: 24 };
const boxOf = (p: { left: number; top: number }, s = SIZE): Rect => r(p.left, p.top, p.left + s.width, p.top + s.height);
const inside = (a: Rect, b: Rect) => a.left >= b.left && a.top >= b.top && a.right <= b.right && a.bottom <= b.bottom;
/** The gap between two rects that do not overlap (0 when they touch or overlap). */
const gapBetween = (a: Rect, b: Rect) => Math.hypot(Math.max(0, b.left - a.right, a.left - b.right), Math.max(0, b.top - a.bottom, a.top - b.bottom));
const fromTip = (box: Rect, t: Rect) => { const p = pointerTip(t); return Math.hypot(Math.max(box.left - p.x, 0, p.x - box.right), Math.max(box.top - p.y, 0, p.y - box.bottom)); };

describe("pointerTip", () => {
  it("rests at the middle of a small control and near the top left of a big target", () => {
    expect(pointerTip(r(100, 100, 160, 130))).toEqual({ x: 130, y: 115 });
    expect(pointerTip(r(1096, 0, 1440, 900))).toEqual({ x: 1136, y: 24 });
  });
});

describe("placeBubble", () => {
  it("puts the docked agent panel's label beside the panel's left edge by the pointer, never mid page", () => {
    // The panel is full height at the window's right edge (1440x900): no room above, below or to its right.
    const panel = r(1096, 0, 1440, 900);
    const p = placeBubble({ visible: panel, viewport: DESK, size: SIZE });
    const box = boxOf(p);
    expect(p.side).toBe("left");
    expect(inside(box, r(8, 8, 1432, 892))).toBe(true);
    expect(intersect(box, r(1090, 0, 1440, 900))).toBeNull();
    expect(panel.left - box.right).toBeLessThanOrEqual(8);
    // Level with the pointer at the panel's heading (the old placement centred it on the panel's height, at y 435).
    expect(box.top).toBeLessThan(40);
    expect(fromTip(box, panel)).toBeLessThan(60);
  });

  it("keeps a docked panel's label inside the window when the panel's top runs above it", () => {
    const p = placeBubble({ visible: r(1040, 0, 1440, 900), viewport: DESK, size: { width: 160, height: 26 } });
    expect(p.side).toBe("left");
    expect(p.top).toBeGreaterThanOrEqual(8);
    expect(p.left + 160).toBeLessThanOrEqual(1040 - 6);
  });

  it("puts a small control's label under it, starting under the pointer", () => {
    const button = r(600, 300, 680, 332);
    const p = placeBubble({ visible: button, viewport: DESK, size: SIZE });
    expect(p.side).toBe("bottom");
    expect(p.top).toBe(340);
    expect(p.left).toBe(pointerTip(button).x - 12);
  });

  it("puts a tall section's label over its top edge, where the pointer rests, not under its far end", () => {
    const section = r(280, 200, 1060, 760);
    const p = placeBubble({ visible: section, viewport: DESK, size: SIZE });
    expect(p.side).toBe("top");
    expect(p.top + SIZE.height).toBe(192);
    expect(fromTip(boxOf(p), section)).toBeLessThan(40);
  });

  it("flips above a control at the window's bottom and stays in the window in a corner", () => {
    const p = placeBubble({ visible: r(1340, 860, 1430, 892), viewport: DESK, size: SIZE });
    expect(p.side).toBe("top");
    expect(inside(boxOf(p), DESK)).toBe(true);
  });

  it("goes to another side when the answer card sits where it would have gone", () => {
    const button = r(600, 300, 680, 332);
    const card = r(560, 336, 920, 520);
    const p = placeBubble({ visible: button, viewport: DESK, size: SIZE, avoid: [card] });
    expect(intersect(boxOf(p), card)).toBeNull();
    expect(intersect(boxOf(p), button)).toBeNull();
  });

  it("on a phone, a full-width row gets its label over it (the pointer rests in its top 24 px), inside the 390 px window", () => {
    const row = r(0, 300, 390, 356);
    const p = placeBubble({ visible: row, viewport: PHONE, size: SIZE });
    expect(p.side).toBe("top");
    expect(p.top + SIZE.height).toBe(292);
    expect(inside(boxOf(p), PHONE)).toBe(true);
  });

  it("with no room outside a target that fills the window, sits inside it just right of the pointer", () => {
    const drawer = r(0, 0, 390, 844);
    const p = placeBubble({ visible: drawer, viewport: PHONE, size: SIZE });
    const tip = pointerTip(drawer);
    expect(p.side).toBe("inside");
    expect(p.left).toBeGreaterThanOrEqual(tip.x + 18);
    expect(Math.abs(p.top - tip.y)).toBeLessThanOrEqual(8);
    expect(inside(boxOf(p), PHONE)).toBe(true);
  });

  it("for any target size and position, stays in the window and beside the target's visible edge without covering it", () => {
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (const vp of [DESK, PHONE]) {
      for (let n = 0; n < 2000; n++) {
        const w = 4 + rnd() * vp.right * 1.1, h = 4 + rnd() * vp.bottom * 1.1;
        const left = -w / 2 + rnd() * vp.right, top = -h / 2 + rnd() * vp.bottom;
        const visible = intersect(r(left, top, left + w, top + h), vp);
        if (!visible) continue;
        const size = { width: 40 + Math.round(rnd() * 180), height: 24 };
        const p = placeBubble({ visible, viewport: vp, size });
        const box = boxOf(p, size);
        const at = `${JSON.stringify(visible)} in ${vp.right}x${vp.bottom}`;
        expect(inside(box, vp), `inside the window: ${at}`).toBe(true);
        if (p.side === "inside") continue;
        expect(intersect(box, visible), `clear of the target: ${at}`).toBeNull();
        expect(gapBetween(box, visible), `beside the target: ${at}`).toBeLessThanOrEqual(8.5);
      }
    }
  });
});
