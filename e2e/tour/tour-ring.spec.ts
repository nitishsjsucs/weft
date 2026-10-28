// The red highlight ring is a complete outline of what it rings (owner: tour). ring-probe.js walks every side and
// corner of each ring and dashed mark and checks that nothing unrelated paints over it, that every side draws a
// visible stroke inside the window, and that a side fades only where its target continues inside a real scroller.
// The cases: the mic at the bottom of the docked agent panel, the agent's permissions row at the matrix's edges, the
// Agent page's list against the sidebar with its dashed marks, and the audit chain. Deep links at 1440x900.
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

  test("the mic at the bottom of the docked agent panel", async ({ page, world }) => {
    void world;
    const r = await openStep(page, "voice");
    expectComplete(r, "voice");
    const ring = r.rings.find((x) => x.kind === "ring")!;
    const vp = page.viewportSize()!;
    expect(ring.box.bottom).toBeLessThanOrEqual(vp.height);
    expect(ring.box.right).toBeLessThanOrEqual(vp.width);
  });

  test("the agent's permissions row at the matrix's edges", async ({ page, world }) => {
    void world;
    expectComplete(await openStep(page, "permissions"), "permissions");
  });

  test("the Agent page's list and its dashed marks", async ({ page, world }) => {
    test.skip(!world.rich, "the Needs you group is on the rich world");
    const r = await openStep(page, "agent-page");
    expectComplete(r, "agent-page");
    expect(r.rings.some((x) => x.kind === "mark"), "agent-page: the dashed marks show").toBe(true);
  });

  test("the audit chain", async ({ page, world }) => {
    void world;
    expectComplete(await openStep(page, "audit"), "audit");
  });
});
