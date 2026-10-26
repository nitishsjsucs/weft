// The red highlight ring is a complete outline of what it rings (owner: tour). ring-probe.js walks every side and
// corner of each ring and dashed mark and checks that nothing unrelated paints over it, that every side draws a
// visible stroke inside the window, and that a side fades only where its target continues inside a real scroller.
// The cases are the ones that failed before: the docked agent panel at the window's top, right and bottom edges, the
// top bar's env pill, the Rates row that fills its table's scroll wrapper (with the dashed mark on a tab), and the
// agent's permissions row at the matrix's edges. Deep links, at 1440x900 with the panel docked and on the phone.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, readyCard, test } from "./tour-fixtures";

const PROBE = readFileSync(join(import.meta.dirname, "ring-probe.js"), "utf8");

interface ProbeRing { kind: string; target: string | null; box: { left: number; top: number; right: number; bottom: number }; clipped: string[]; inside: string[]; defects: string[] }
interface ProbeResult { url: string; step: string | null; rings: ProbeRing[]; defects: string[] }

async function probe(page: Page): Promise<ProbeResult> {
  return (await page.evaluate(`(() => { if (!globalThis.ringProbe) { ${PROBE} } return globalThis.ringProbe(); })()`)) as ProbeResult;
}

async function openStep(page: Page, id: string): Promise<ProbeResult> {
  await page.goto(`/app?tour=${id}`);
  const skip = page.locator("[data-tour-reset-skip]");
  await expect(skip.or(readyCard(page, id)).first()).toBeVisible({ timeout: 30_000 });
  if (await skip.isVisible()) await skip.click();
  await expect(readyCard(page, id)).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-tour-ring][data-target-found="true"]')).toBeVisible();
  // Past any scroll into view, so the probe reads a settled ring.
  await page.waitForTimeout(900);
  return probe(page);
}

function expectComplete(r: ProbeResult, label: string): void {
  expect(r.rings.length, `${label}: a ring shows`).toBeGreaterThan(0);
  expect(r.defects, `${label}: every side of every ring is drawn and on top`).toEqual([]);
}

test.describe("laptop, agent panel docked", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.setItem("weft.agentOpen", "1"); } catch { /* blocked */ } });
  });

  test("the docked agent panel keeps all four sides at the window's edges", async ({ page, world }) => {
    void world;
    const r = await openStep(page, "agent-panel");
    expectComplete(r, "agent-panel");
    const ring = r.rings.find((x) => x.kind === "ring")!;
    // The window takes the pad on the top, right and bottom: those sides are drawn just inside the panel, not faded.
    expect(ring.clipped).toEqual([]);
    expect(ring.inside).toEqual(expect.arrayContaining(["top", "right", "bottom"]));
    const vp = page.viewportSize()!;
    expect(ring.box.top).toBeGreaterThanOrEqual(0);
    expect(ring.box.right).toBeLessThanOrEqual(vp.width);
    expect(ring.box.bottom).toBeLessThanOrEqual(vp.height);
  });

  test("the top bar's env pill", async ({ page, world }) => {
    void world;
    expectComplete(await openStep(page, "env-pill"), "env-pill");
  });

  test("the Rates row in its table's scroll wrapper, and the dashed mark on a tab", async ({ page, world }) => {
    void world;
    const r = await openStep(page, "rate-live");
    expectComplete(r, "rate-live");
    expect(r.rings.some((x) => x.kind === "mark"), "rate-live: the dashed mark shows").toBe(true);
  });

  test("the agent's permissions row at the matrix's edges", async ({ page, world }) => {
    void world;
    expectComplete(await openStep(page, "permissions"), "permissions");
  });
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("the agent sheet and the Rates row", async ({ page, world }) => {
    void world;
    const panel = await openStep(page, "agent-panel");
    expectComplete(panel, "phone agent-panel");
    expect(panel.rings.find((x) => x.kind === "ring")!.clipped).toEqual([]);
    expectComplete(await openStep(page, "rate-live"), "phone rate-live");
  });
});
