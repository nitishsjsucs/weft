// The tour's ring and card geometry (owner: tour). Pure: no DOM, no React.
import { describe, expect, it } from "vitest";
import { overlapArea, panelSpot, placeCard, ringBox, ringZFor, sheetEdge, type Rect } from "../src/components/tour/geometry";
import { sideOrder } from "../src/components/tour/tour-card";

const r = (left: number, top: number, right: number, bottom: number): Rect => ({ left, top, right, bottom });
const cardRect = (p: { left: number; top: number; width?: number }, h: number, w = 360): Rect => r(p.left, p.top, p.left + (p.width ?? w), p.top + h);

describe("ringBox", () => {
  it("pads a fully visible target and marks no side as clipped or inside", () => {
    expect(ringBox(r(100, 100, 300, 200), r(0, 48, 1000, 800), 4)).toEqual({ box: r(96, 96, 304, 204), clipped: [], inside: [] });
  });
  it("fades only the sides where the target runs on inside a container that scrolls on that axis", () => {
    // Scrolled under the 48 px header and past the bottom of a pane that scrolls vertically.
    const out = ringBox(r(100, 20, 300, 900), r(0, 48, 1000, 800), 4, { top: true, bottom: true })!;
    expect(out.box).toEqual(r(96, 48, 304, 800));
    expect(out.clipped).toEqual(["top", "bottom"]);
    expect(out.inside).toEqual([]);
  });
  it("draws a side just inside the target where it runs past a clip that does not scroll", () => {
    // The Rates tab reaching past a tablist with overflow-y hidden (it scrolls sideways only).
    const out = ringBox(r(300, 100, 380, 140), r(200, 100, 900, 136), 2, { left: true, right: true })!;
    expect(out.clipped).toEqual([]);
    expect(out.inside).toEqual(["top", "bottom"]);
    expect(out.box).toEqual(r(298, 100, 382, 136));
  });
  it("never fades at the window edge of the app shell: the docked agent panel keeps all four sides", () => {
    // Full height at the window's right edge (1440x900): the window takes the pad away on three sides.
    const panel = r(1040, 0, 1440, 900), win = r(0, 0, 1440, 900);
    const out = ringBox(panel, win, 4)!;
    expect(out.clipped).toEqual([]);
    expect(out.inside).toEqual(["top", "right", "bottom"]);
    // The box ends exactly at the window, so the 2 px border lands on the panel's own outer pixels and is seen.
    expect(out.box).toEqual(r(1036, 0, 1440, 900));
  });
  it("draws inside at a table scroll wrapper at rest, and fades once the wrapper really scrolls that way", () => {
    // A row filling its overflow-auto wrapper exactly (nothing to scroll sideways): both sides drawn inside.
    const row = r(282, 380, 900, 424), wrapper = r(282, 100, 900, 800);
    expect(ringBox(row, wrapper, 4)).toEqual({ box: r(282, 376, 900, 428), clipped: [], inside: ["right", "left"] });
    // On the phone the wrapper scrolls sideways and the row continues past its right edge: that side fades.
    const wide = r(16, 380, 700, 424), phone = r(16, 100, 374, 800);
    const out = ringBox(wide, phone, 4, { left: true, right: true })!;
    expect(out.clipped).toEqual(["right"]);
    expect(out.inside).toEqual(["left"]);
  });
  it("counts a side as inside when the clip leaves less than the pad but more than nothing", () => {
    const out = ringBox(r(100, 100, 300, 200), r(0, 98, 1000, 800), 4)!;
    expect(out.box.top).toBe(98);
    expect(out.inside).toEqual(["top"]);
    // 3 px of room is close enough to the 4 px pad to draw normally.
    expect(ringBox(r(100, 100, 300, 200), r(0, 97, 1000, 800), 4)!.inside).toEqual([]);
  });
  it("is null when nothing of the target is visible", () => {
    expect(ringBox(r(100, 900, 300, 1000), r(0, 48, 1000, 800), 4)).toBeNull();
  });
});

describe("ringZFor", () => {
  it("puts a page target's ring over the app chrome and under the z-50 popovers, menus, dialogs and drawers", () => {
    expect(ringZFor(0)).toBe(45);
    // Over sticky table cells (1, 10) and the overlay panel and nav scrims (40).
    for (const z of [1, 10, 40]) expect(ringZFor(z)).toBe(45);
    expect(ringZFor(0)).toBeLessThan(50);
  });
  it("rings a target inside an opened layer just above that layer, never at or over the tour card", () => {
    expect(ringZFor(50)).toBe(51);
    expect(ringZFor(68)).toBe(69);
    expect(ringZFor(70)).toBe(69);
    expect(ringZFor(80)).toBeLessThan(70);
  });
});

describe("placeCard", () => {
  // The 1280x800 shell: sidebar 0-244, main 244-940 from y 48, the agent panel docked from 940.
  const main = r(244, 48, 940, 800);
  const card = { width: 360, height: 216 };

  it("never covers an open popover: the payroll flags step goes above the group when the popover drops below", () => {
    const group = r(282, 288, 903, 561);
    const popover = r(458, 376, 818, 698);
    const p = placeCard({ target: group, card, bounds: main, obstacles: [popover], avoid: [], order: sideOrder("side", false) })!;
    expect(p.side).toBe("top");
    expect(p.cost).toBe(0);
    expect(overlapArea(cardRect(p, 216), popover)).toBe(0);
    expect(overlapArea(cardRect(p, 216), group)).toBe(0);
  });

  it("stays inside the content column: never over the sidebar or the docked panel", () => {
    // A target near the left edge of main: centred below it the card would reach into the sidebar.
    const badge = r(277, 163, 454, 187);
    const p = placeCard({ target: badge, card, bounds: main, obstacles: [], avoid: [], order: sideOrder(undefined, false) })!;
    expect(p.left).toBeGreaterThanOrEqual(main.left);
    expect(p.left + 360).toBeLessThanOrEqual(main.right);
  });

  it("puts the card left of a target in the agent panel, in the main column", () => {
    const composer = r(953, 688, 1268, 788);
    const p = placeCard({ target: composer, card, bounds: main, obstacles: [], avoid: [], order: sideOrder(undefined, true) })!;
    expect(p.side).toBe("left");
    expect(p.left + 360).toBeLessThanOrEqual(940);
  });

  it("narrows beside a tall target rather than covering it", () => {
    const tall = r(277, 84, 586, 765);
    const p = placeCard({ target: tall, card, bounds: main, obstacles: [], avoid: [], order: sideOrder(undefined, false), minWidth: 300 })!;
    expect(p.cost).toBe(0);
    expect(p.width).toBeGreaterThanOrEqual(300);
    expect(overlapArea(cardRect(p, 216), tall)).toBe(0);
  });

  it("keeps clear of secondary marks when a clean spot exists", () => {
    const tabs = r(277, 191, 908, 227);
    const pay = r(277, 258, 908, 520);
    const p = placeCard({ target: tabs, card, bounds: main, obstacles: [], avoid: [pay], order: sideOrder(undefined, false) })!;
    expect(overlapArea(cardRect(p, 216), pay)).toBe(0);
    expect(overlapArea(cardRect(p, 216), tabs)).toBe(0);
  });

  it("moves clear of a menu opened over the spot it was using", () => {
    const pill = r(579, 8, 888, 40);
    const before = placeCard({ target: pill, card, bounds: r(244, 0, 940, 800), obstacles: [], avoid: [], order: sideOrder(undefined, false) })!;
    const menu = r(640, 46, 888, 400);
    const after = placeCard({ target: pill, card, bounds: r(244, 0, 940, 800), obstacles: [menu], avoid: [], order: sideOrder(undefined, false), prev: before.side })!;
    expect(overlapArea(cardRect(after, 216), menu)).toBe(0);
  });

  it("is null when the column is narrower than the card (the caller docks a sheet)", () => {
    expect(placeCard({ target: r(10, 100, 200, 140), card, bounds: r(0, 0, 300, 800), obstacles: [], avoid: [], order: ["bottom"] })).toBeNull();
  });
});

describe("sheetEdge (phone sheet)", () => {
  const vp = { width: 390, height: 844, headerH: 48 };
  const R = (left: number, top: number, right: number, bottom: number): Rect => ({ left, top, right, bottom });
  it("keeps the step's edge when it covers nothing", () => {
    expect(sheetEdge("top", R(16, 600, 374, 700), [], 220, vp)).toEqual({ top: true, under: false });
    expect(sheetEdge("bottom", R(16, 80, 374, 200), [], 220, vp)).toEqual({ top: false, under: false });
  });
  it("moves to the other edge when the chart it rings would sit under the top sheet", () => {
    // The chart lands at the top of the agent thread: title and legend under a top sheet, the bottom edge is clear.
    expect(sheetEdge("top", R(16, 240, 374, 560), [], 220, vp)).toEqual({ top: false, under: false });
  });
  it("drops under an open menu when neither edge clears it", () => {
    // The Viewing as menu runs from under the header nearly to the bottom: it meets both edges.
    expect(sheetEdge("bottom", R(200, 8, 374, 40), [R(40, 96, 374, 700)], 220, vp)).toEqual({ top: false, under: true });
  });
  it("moves off an open menu when the other edge is clear", () => {
    expect(sheetEdge("bottom", R(200, 8, 374, 40), [R(40, 300, 374, 640)], 220, vp)).toEqual({ top: true, under: false });
  });
});

describe("panelSpot", () => {
  const main = r(244, 48, 940, 800), panel = r(940, 0, 1280, 800);
  it("bottom-aligns the card inside a docked panel, as wide as the panel allows", () => {
    const s = panelSpot(panel, main, { width: 360, height: 240 })!;
    expect(s.width).toBe(316);
    expect(s.left).toBe(952);
    expect(s.top).toBe(800 - 12 - 240);
    // Every flag popover lives in main: the spot never meets it.
    expect(overlapArea(cardRect(s, 240, s.width), main)).toBe(0);
  });
  it("is null when the panel is not beside main or too narrow for a 260 px card", () => {
    expect(panelSpot(null, main, { width: 360, height: 240 })).toBeNull();
    expect(panelSpot(r(600, 0, 940, 800), main, { width: 360, height: 240 })).toBeNull();
    expect(panelSpot(r(940, 0, 1180, 800), main, { width: 360, height: 240 })).toBeNull();
  });
  it("keeps a card taller than the panel inside its top pad", () => {
    expect(panelSpot(r(940, 0, 1280, 300), main, { width: 360, height: 400 })!.top).toBe(12);
  });
});
