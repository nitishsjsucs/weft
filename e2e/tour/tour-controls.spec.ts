// The tour's controls (owner: tour): keyboard, exit, restart from the command menu, resume after a reload, Back over
// an ask step, deep links, the reset offer on a dirty world, a missing target, a question that fails, and agent mode
// at the cursor only where a step opens it. No reading dwell.
import { card, expect, readyCard, test } from "./tour-fixtures";
import { TOUR_REFUSE_PROMPT, TOUR_STEPS } from "../../apps/web/src/components/tour/steps";

/** Starts the tour from a deep link or ?tour=1 and passes the reset offer a base world brings up. */
async function startTour(page: import("@playwright/test").Page, query = "1"): Promise<void> {
  await page.goto(`/app?tour=${query}`);
  const skip = page.locator("[data-tour-reset-skip]");
  const ready = readyCard(page);
  await expect(skip.or(ready).first()).toBeVisible({ timeout: 20_000 });
  if (await skip.isVisible()) await skip.click();
  await expect(ready).toBeVisible();
}

test("keyboard: arrows and Enter move, focus lands on the title, Esc exits", async ({ page, world }) => {
  void world;
  await startTour(page);
  await expect(readyCard(page, "welcome")).toBeVisible();
  const title = readyCard(page, "welcome").locator("h2");
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe("H2");
  await expect(title).toHaveText("Meet the agent");
  await page.keyboard.press("Escape");
  await expect(card(page)).toHaveCount(0);
  await startTour(page, "audit");
  await page.keyboard.press("ArrowRight");
  await expect(readyCard(page, "memory")).toBeVisible();
  await expect(page.locator("[data-tour-live]")).toContainText(`Step 10 of ${TOUR_STEPS.length}`);
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest("[data-tour-card]") !== null)).toBe(true);
  await page.keyboard.press("Enter");
  await expect(readyCard(page, "routines")).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(readyCard(page, "memory")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card(page)).toHaveCount(0);
  await expect(page.locator("[data-tour-closed]")).toBeVisible();
  expect(await page.evaluate(() => [sessionStorage.getItem("weft.tour.v1"), localStorage.getItem("weft.tour.seen")])).toEqual([null, "1"]);
  // The command menu starts it again.
  await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+k");
  await page.getByTestId("cmdk-input").fill("tour");
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-tour-reset-skip]").or(readyCard(page, "welcome")).first()).toBeVisible();
});

test("a reload mid-tour offers to resume at the same step", async ({ page, world }) => {
  void world;
  await startTour(page, "memory");
  await expect(readyCard(page, "memory")).toBeVisible();
  await page.reload();
  await expect(page.locator("[data-tour-resume]")).toContainText(`Resume tour (step 10 of ${TOUR_STEPS.length})`);
  await page.locator("[data-tour-resume-go]").click();
  await expect(readyCard(page, "memory")).toBeVisible();
});

test("Back over an ask step shows its answer again and never asks twice", async ({ page, weft, world }) => {
  void world;
  const asked = async () => (await weft.agentRuns()).length;
  const before = await asked();
  await startTour(page, "refuse");
  const c = readyCard(page, "refuse");
  await expect(page.locator('[data-tour~="agent-composer"] textarea')).toHaveValue(TOUR_REFUSE_PROMPT, { timeout: 10_000 });
  await c.locator("[data-tour-primary]").click();
  await expect(c.locator('[data-tour-status="done"]')).toBeVisible({ timeout: 20_000 });
  await c.locator("[data-tour-primary]").click();
  await expect(readyCard(page, "checks")).toBeVisible({ timeout: 15_000 });
  await readyCard(page, "checks").locator("[data-tour-back]").click();
  const again = readyCard(page, "refuse");
  await expect(again).toHaveAttribute("data-target-found", "true");
  // The answer is ringed again, Next is on at once, and the composer stays empty.
  await expect(again.locator("[data-tour-primary]")).toHaveText(/Next/);
  await expect(again.locator("[data-tour-primary]")).toBeEnabled();
  await expect(page.locator('[data-tour~="agent-composer"] textarea')).toHaveValue("");
  await page.waitForTimeout(1_500);
  expect(await asked(), "one run for the one question").toBe(before + 1);
});

test("a dirty world brings up the reset offer; Reset returns the seed clock", async ({ page, weft, world }) => {
  void world;
  await weft.advanceClock({ by: "PT2H" });
  await page.goto("/app");
  await page.locator('[data-tour~="home-take-tour"]').click();
  const dialog = page.locator("[data-tour-reset]");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("The clock has moved");
  await page.locator("[data-tour-reset-skip]").click();
  await expect(readyCard(page, "welcome")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card(page)).toHaveCount(0);
  await page.locator('[data-tour~="home-take-tour"]').click();
  await expect(dialog).toBeVisible();
  await page.locator("[data-tour-reset-go]").click();
  await expect(readyCard(page, "welcome")).toBeVisible({ timeout: 30_000 });
  expect((await weft.clock()).now).toBe("2026-10-26T15:30:00.000Z");
});

test("a missing target shows the unanchored card and Next still works", async ({ page, world }) => {
  void world;
  await page.route("**/api/v1/routines", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  await startTour(page, "routines");
  const c = readyCard(page, "routines");
  await expect(c).toHaveAttribute("data-target-found", "false", { timeout: 10_000 });
  await expect(c.locator("[data-tour-note]")).toHaveText("This part of the workspace data is missing.");
  await c.locator("[data-tour-primary]").click();
  await expect(readyCard(page, "agent-page")).toBeVisible();
});

test("a question that fails degrades to the step's own words and Next", async ({ page, world }) => {
  void world;
  await page.route("**/api/v1/agent/runs", (r) => (r.request().method() === "POST" ? r.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ _tag: "Unavailable", message: "down for the test" }) }) : r.fallback()));
  await startTour(page, "refuse");
  const c = readyCard(page, "refuse");
  await expect(page.locator('[data-tour~="agent-composer"] textarea')).toHaveValue(TOUR_REFUSE_PROMPT, { timeout: 10_000 });
  await c.locator("[data-tour-primary]").click();
  const step = TOUR_STEPS.find((s) => s.id === "refuse")!;
  await expect(c.locator("[data-tour-note]")).toHaveText(step.ask!.fallback, { timeout: 15_000 });
  await expect(c.locator("[data-tour-primary]")).toHaveText(/Next/);
  await c.locator("[data-tour-primary]").click();
  await expect(readyCard(page, "checks")).toBeVisible();
});

test("agent mode opens at the cursor only on its own steps; a stray right-click stays the browser's", async ({ page, world }) => {
  void world;
  await startTour(page, "permissions");
  await page.locator("[data-app-main]").click({ button: "right", position: { x: 300, y: 300 } });
  await page.waitForTimeout(400);
  await expect(page.locator("html[data-agent-mode]"), "a right-click during another step").toHaveCount(0);
  await expect(page.locator('[data-tour~="assist-input"]')).toHaveCount(0);
  // The cursor step opens it, about what is under the point it picks, and the next step ends it.
  await page.goto("/app?tour=cursor-ask");
  await expect(readyCard(page, "cursor-ask")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("html[data-agent-mode]")).toHaveCount(1, { timeout: 5_000 });
  // A click on the tour card is the tour's, not a question about the card: the composer the tour opened stays.
  await readyCard(page, "cursor-ask").locator("h2").click();
  await page.waitForTimeout(300);
  await expect(page.locator('[data-tour~="assist-input"]')).toHaveCount(1);
  await page.locator('[data-tour~="assist-input"]').focus();
  await page.keyboard.press("Escape");
  await expect(page.locator("html[data-agent-mode]")).toHaveCount(0);
  await expect(readyCard(page, "cursor-ask"), "Escape closed agent mode first, not the tour").toBeVisible();
  await readyCard(page, "cursor-ask").locator("[data-tour-exit]").click();
  await expect(card(page)).toHaveCount(0);
  await expect(page.locator("html[data-agent-mode]")).toHaveCount(0);
});
