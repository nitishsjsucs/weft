// The tour under reduced motion and for screen readers (owner: tour). Desktop only.
import { expect, readyCard, test } from "./tour-fixtures";
import { TOUR_COPY, TOUR_REFUSE_PROMPT } from "../../apps/web/src/components/tour/steps";

async function startTour(page: import("@playwright/test").Page, query = "1"): Promise<void> {
  await page.goto(`/app?tour=${query}`);
  const skip = page.locator("[data-tour-reset-skip]");
  await expect(skip.or(readyCard(page)).first()).toBeVisible({ timeout: 20_000 });
  if (await skip.isVisible()) await skip.click();
  await expect(readyCard(page)).toBeVisible();
}

test("reduced motion: no ring pulse, no card animation, autoplay's question appears at once", async ({ page, world }) => {
  void world;
  await page.emulateMedia({ reducedMotion: "reduce" });
  await startTour(page, "audit");
  const ring = page.locator('[data-tour-ring][data-target-found="true"]');
  await expect(ring).toBeVisible();
  expect(await ring.evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
  expect(await readyCard(page, "audit").evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
  // Under autoplay the tour asks itself, and the question goes in whole rather than a letter at a time: the turn's
  // question in the panel is the whole prompt the moment it shows.
  await page.goto("/app?tour=refuse&autoplay=1");
  await expect(readyCard(page, "refuse")).toBeVisible();
  await expect(page.locator('[data-tour~="agent-panel"]')).toContainText(TOUR_REFUSE_PROMPT, { timeout: 5_000 });
});

test("screen readers: the card is a named dialog with a progressbar and named buttons", async ({ page, world }) => {
  void world;
  await startTour(page, "audit");
  const dialog = page.getByRole("dialog", { name: "Everything is on the record" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "9");
  for (const b of await dialog.getByRole("button").all()) expect((await b.getAttribute("aria-label")) ?? (await b.innerText()).trim()).not.toBe("");
  await expect(dialog.getByRole("button", { name: "Exit tour" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: /autoplay/i })).toHaveAttribute("aria-pressed", "false");
  // The highlighted control is described by the card body while its step is active.
  const bodyId = await dialog.locator("p[id]").first().getAttribute("id");
  await expect(page.locator(`[data-tour~="audit-chain"][aria-describedby="${bodyId}"]`)).toHaveCount(1);
  // An ask step names its buttons for what they do: copy the question offered, or skip the step.
  await page.goto("/app?tour=refuse");
  const ask = page.getByRole("dialog", { name: "Only people approve" });
  await expect(ask.getByRole("button", { name: `${TOUR_COPY.copy}: ${TOUR_REFUSE_PROMPT}` })).toBeVisible({ timeout: 10_000 });
  await expect(ask.getByRole("button", { name: TOUR_COPY.skip })).toBeVisible();
  await expect(page.locator("[data-tour-live]")).toContainText("Step 7 of 15: Only people approve");
});
