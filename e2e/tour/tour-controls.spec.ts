// The tour's controls (owner: tour): keyboard, exit, restart from the command menu, resume after a reload, Back over
// an ask step, deep links, the reset offer on a dirty world, a missing target and a question that fails. Asking as a
// person (right-clicks, other questions, Skip, Escape) is in tour-interactive.spec.ts. No reading dwell.
import { askAsPerson, card, expect, readyCard, test } from "./tour-fixtures";
import { TOUR_STEPS } from "../../apps/web/src/components/tour/steps";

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
  await askAsPerson(page, TOUR_STEPS.find((s) => s.id === "refuse")!);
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

test("a question that fails: autoplay's degrades to the step's own words; a person's leaves Skip and the panel's Retry", async ({ page, world }) => {
  void world;
  await page.route("**/api/v1/agent/runs", (r) => (r.request().method() === "POST" ? r.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ _tag: "Unavailable", message: "down for the test" }) }) : r.fallback()));
  const step = TOUR_STEPS.find((s) => s.id === "refuse")!;
  // A person's question that never became a run: the panel says so with Retry, and the card still offers Skip.
  await startTour(page, "refuse");
  const c = readyCard(page, "refuse");
  await askAsPerson(page, step);
  await page.waitForTimeout(1_500);
  await expect(c.locator("[data-tour-primary]")).toHaveText(/Skip/);
  await expect(c.locator("[data-tour-note]")).toHaveCount(0);
  // Autoplay's question: no run within a few seconds, so the step's own words and Next.
  await page.goto("/app?tour=refuse&autoplay=1");
  const auto = readyCard(page, "refuse");
  await expect(auto.locator("[data-tour-note]")).toHaveText(step.ask!.fallback, { timeout: 20_000 });
  await expect(auto.locator("[data-tour-primary]")).toHaveText(/Next/);
});
