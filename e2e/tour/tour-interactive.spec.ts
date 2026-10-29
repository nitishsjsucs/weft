// Asking as a person (owner: tour, Nitish 2026-10-28: "let me do the right clicks on my own and ask the questions on my
// own"): the tour never types or sends for the reader. Right-click agent mode works through the whole tour, the card's
// own clicks stay the tour's, any question on the step's surface counts, Skip moves on, and Escape that leaves agent
// mode never ends the tour. Scripted answers; desktop only.
import { askAsPerson, card, expect, readyCard, test, TOUR_STEPS } from "./tour-fixtures";
import { TOUR_COPY, TOUR_PROPOSE_PROMPT } from "../../apps/web/src/components/tour/steps";

const step = (id: string) => TOUR_STEPS.find((s) => s.id === id)!;

async function openStep(page: import("@playwright/test").Page, id: string): Promise<void> {
  await page.goto(`/app?tour=${id}`);
  await expect(readyCard(page, id)).toBeVisible({ timeout: 30_000 });
}

test("the reader copies the question, right-clicks the ringed row, pastes it and sends it, and the step completes", async ({ page, weft, world }) => {
  test.skip(!world.rich, "Flora Quinn's row is on the rich world's draft");
  const runsBefore = (await weft.agentRuns()).length;
  await openStep(page, "cursor-ask");
  const c = readyCard(page, "cursor-ask");
  await expect(c).toHaveAttribute("data-target-match", "primary");
  // The card rings Flora Quinn's row, offers the question, and waits: nothing is typed and agent mode is off.
  await expect(page.locator('[data-tour-ring][data-target-found="true"]')).toBeVisible();
  await expect(c.locator("[data-tour-suggest]")).toContainText(step("cursor-ask").ask!.prompt);
  await page.waitForTimeout(2_000);
  await expect(page.locator("html[data-agent-mode]")).toHaveCount(0);
  expect((await weft.agentRuns()).length, "the tour asked nothing by itself").toBe(runsBefore);
  // The question copies with a click, and a right-click on the row opens agent mode there, as on any day; the reader
  // pastes the question and sends it with Enter.
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await c.locator("[data-tour-suggest]").click();
  await expect(c.locator("[data-tour-suggest]")).toHaveAttribute("data-copied", "true");
  const row = page.locator('[data-tour~="paycheck-row"][data-worker-id="wrk_0048"]');
  await row.click({ button: "right", position: { x: 140, y: 14 } });
  await expect(page.locator("html[data-agent-mode]")).toHaveCount(1);
  const input = page.locator('[data-tour~="assist-input"]');
  await input.focus();
  await page.keyboard.press("ControlOrMeta+V");
  await expect(input).toHaveValue(step("cursor-ask").ask!.prompt);
  await page.keyboard.press("Enter");
  await expect(c.locator('[data-tour-status="done"]')).toHaveText(step("cursor-ask").ask!.doneLine, { timeout: 20_000 });
  await expect(c.locator("[data-tour-primary]")).toHaveText(/Next/);
});

test("a different question than the one offered still completes the step", async ({ page, world }) => {
  test.skip(!world.rich, "the tour runs on the rich world");
  await openStep(page, "cursor-ask");
  const c = readyCard(page, "cursor-ask");
  await askAsPerson(page, step("cursor-ask"), "How many paychecks need review here?");
  await expect(c.locator('[data-tour-status="done"]')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-tour~="assist-card"][data-view="answer"]')).toContainText(/3 paychecks need review/);
  await c.locator("[data-tour-primary]").click();
  // The run page step opens the run behind the reader's own question.
  await expect(readyCard(page, "handoff")).toBeVisible({ timeout: 15_000 });
});

test("a panel step rings the panel's toggle until it is open; a question with no proposal gets a gentle line, then the suggested one files it", async ({ page, weft, world }) => {
  test.skip(!world.rich, "the tour runs on the rich world");
  await page.addInitScript(() => { try { localStorage.setItem("weft.agentOpen", "0"); } catch { /* blocked */ } });
  const pendingBefore = new Set((await weft.proposals("pending")).map((p) => p.id));
  await openStep(page, "propose");
  const c = readyCard(page, "propose");
  // The panel stays closed for the reader to open: the card rings its toggle and says where it is.
  const bodyId = await c.locator("p[id]").first().getAttribute("id");
  await expect(page.locator(`[data-tour~="agent-toggle"][aria-describedby~="${bodyId}"]`)).toHaveCount(1);
  await expect(c.locator("[data-tour-note]")).toHaveText(TOUR_COPY.openPanel);
  await page.locator('[data-tour~="agent-toggle"]').click();
  await expect(page.locator(`[data-tour~="agent-composer"][aria-describedby~="${bodyId}"]`)).toHaveCount(1, { timeout: 5_000 });
  await expect(c.locator("[data-tour-note]")).toHaveCount(0);
  // A question that files nothing: the step says so plainly, keeps Next, and keeps watching.
  await askAsPerson(page, step("propose"), "Why did Flora Quinn's pay jump this run?");
  await expect(c.locator("[data-tour-note]")).toHaveText(step("propose").ask!.miss!, { timeout: 20_000 });
  await expect(c.locator("[data-tour-primary]")).toBeEnabled();
  await expect(c.locator("[data-tour-suggest]")).toContainText(TOUR_PROPOSE_PROMPT);
  await askAsPerson(page, step("propose"));
  await expect(c.locator('[data-tour-status="done"]')).toHaveText(step("propose").ask!.doneLine, { timeout: 30_000 });
  const filed = (await weft.proposals("pending")).filter((p) => !pendingBefore.has(p.id));
  expect(filed.map((p) => p.command)).toEqual(["payroll.propose_off_cycle"]);
});

test("right-click agent mode works mid-tour; the card's clicks stay the tour's; Escape leaves agent mode, not the tour", async ({ page, world }) => {
  void world;
  await openStep(page, "permissions");
  await page.locator("[data-app-main]").click({ button: "right", position: { x: 300, y: 300 } });
  await expect(page.locator("html[data-agent-mode]")).toHaveCount(1, { timeout: 3_000 });
  await expect(page.locator('[data-tour~="assist-input"]')).toBeVisible();
  // A click on the tour card is the tour's, not a question about the card: the composer stays.
  await readyCard(page, "permissions").locator("h2").click();
  await page.waitForTimeout(300);
  await expect(page.locator('[data-tour~="assist-input"]')).toHaveCount(1);
  // Escape closes the composer and leaves agent mode, a layer at a time; the tour stays on its step.
  for (let i = 0; i < 3 && (await page.locator("html[data-agent-mode]").count()); i++) { await page.keyboard.press("Escape"); await page.waitForTimeout(200); }
  await expect(page.locator("html[data-agent-mode]")).toHaveCount(0);
  await expect(readyCard(page, "permissions"), "Escape left agent mode, not the tour").toBeVisible();
  // A right-click on the card itself never opens agent mode about the card.
  await readyCard(page, "permissions").locator("h2").click({ button: "right" });
  await page.waitForTimeout(300);
  await expect(page.locator("html[data-agent-mode]")).toHaveCount(0);
  // With nothing of the agent's open, Escape exits the tour as before.
  await page.locator("body").press("Escape");
  await expect(card(page)).toHaveCount(0);
});

test("Skip moves on without asking; Back over an asked step shows the earlier answer and never asks again", async ({ page, weft, world }) => {
  test.skip(!world.rich, "the tour runs on the rich world");
  const runs = async () => (await weft.agentRuns()).length;
  const before = await runs();
  await openStep(page, "cursor-ask");
  const first = readyCard(page, "cursor-ask");
  await expect(first.locator("[data-tour-primary]")).toHaveText(new RegExp(TOUR_COPY.skip));
  await first.locator("[data-tour-primary]").click();
  const hand = readyCard(page, "handoff");
  await expect(hand).toBeVisible({ timeout: 15_000 });
  expect(await runs(), "Skip asked nothing").toBe(before);
  // The chart question at the totals: it moves to the panel.
  await askAsPerson(page, step("handoff"));
  await expect(hand.locator('[data-tour-status="done"]')).toHaveText(step("handoff").ask!.doneLine, { timeout: 30_000 });
  await expect(page.locator('[data-tour~="agent-panel"] [data-tour~="agent-chart"]').last()).toBeVisible();
  const asked = await runs();
  await hand.locator("[data-tour-primary]").click();
  await expect(readyCard(page, "agent-run")).toBeVisible({ timeout: 15_000 });
  await readyCard(page, "agent-run").locator("[data-tour-back]").click();
  const again = readyCard(page, "handoff");
  await expect(again).toBeVisible();
  await expect(again.locator("[data-tour-primary]")).toHaveText(/Next/);
  await expect(again.locator("[data-tour-suggest]")).toHaveCount(0);
  await page.waitForTimeout(1_500);
  expect(await runs(), "Back never asks again").toBe(asked);
});
