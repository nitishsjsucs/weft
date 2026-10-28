// The tour under reduced motion and for screen readers (owner: tour). Desktop only.
import { expect, readyCard, test } from "./tour-fixtures";
import { TOUR_REFUSE_PROMPT } from "../../apps/web/src/components/tour/steps";

async function startTour(page: import("@playwright/test").Page, query = "1"): Promise<void> {
  await page.goto(`/app?tour=${query}`);
  const skip = page.locator("[data-tour-reset-skip]");
  await expect(skip.or(readyCard(page)).first()).toBeVisible({ timeout: 20_000 });
  if (await skip.isVisible()) await skip.click();
  await expect(readyCard(page)).toBeVisible();
}

test("reduced motion: no ring pulse, no card animation, the question appears at once", async ({ page, world }) => {
  void world;
  await page.emulateMedia({ reducedMotion: "reduce" });
  await startTour(page, "audit");
  const ring = page.locator('[data-tour-ring][data-target-found="true"]');
  await expect(ring).toBeVisible();
  expect(await ring.evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
  expect(await readyCard(page, "audit").evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
  await page.goto("/app?tour=refuse");
  await expect(readyCard(page, "refuse")).toBeVisible();
  await expect(page.locator('[data-tour~="agent-composer"] textarea')).toHaveValue(TOUR_REFUSE_PROMPT, { timeout: 300 });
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
  // An ask step names its button for what it does: it sends the question, once.
  await page.goto("/app?tour=refuse");
  const ask = page.getByRole("dialog", { name: "Only people approve" });
  await expect(ask.getByRole("button", { name: "Ask" })).toBeVisible({ timeout: 10_000 });
  await expect(page.locator("[data-tour-live]")).toContainText("Step 7 of 15: Only people approve");
});
