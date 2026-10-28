// The whole guided tour on the scripted provider, as a person would take it: start from Home, read each card for
// its planned seconds, send each question with the real Send button, and finish within 180 s (owner: tour).
import { card, expect, noHorizontalScroll, pressPrimary, readyCard, readyStep, targetInfo, test, TOUR_STEPS } from "./tour-fixtures";
import { TOUR_BONUS_WORKER } from "../../apps/web/src/components/tour/steps";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

// TOUR_SHOTS=1 also saves the screen at every step (once its card is ready) to docs/screenshots/tour/ (or SHOTS_DIR),
// named by step number and id. The shot is taken inside the step's reading time, so the pace is unchanged.
const SHOTS = process.env.TOUR_SHOTS === "1" ? (process.env.SHOTS_DIR ?? fileURLToPath(new URL("../../docs/screenshots/tour", import.meta.url))) : null;
/** Steps whose own target exists only on the hosted build (the MCP card in Settings): locally they ring their fallback. */
const HOSTED_ONLY = new Set(["platform"]);

test("completes the whole tour on the scripted provider in 180 s or less", async ({ page, weft, world, consoleErrors }, info) => {
  test.setTimeout(240_000);
  const executedBefore = new Set((await weft.proposals("executed")).map((p) => p.id));
  const pendingBefore = new Set((await weft.proposals("pending")).map((p) => p.id));
  const canProposeBefore = (await weft.get<{ chatCanPropose: boolean }>("/v1/settings/agent")).chatCanPropose;
  await page.goto("/app");
  await page.locator('[data-tour~="home-take-tour"]').click();

  // A base world (no rich layer yet) brings up the reset offer; carry on without resetting.
  const reset = page.locator("[data-tour-reset]");
  const first = await Promise.race([
    reset.waitFor({ state: "visible", timeout: 15_000 }).then(() => "reset" as const),
    page.locator('[data-tour-card][data-step="welcome"]').waitFor({ state: "visible", timeout: 15_000 }).then(() => "card" as const),
  ]);
  if (first === "reset") {
    expect(world.rich, "a clean rich world starts without the reset dialog").toBe(false);
    await page.locator("[data-tour-reset-skip]").click();
  }

  const timings: { step: string; readyMs: number; totalMs: number; found: boolean; answerMs?: number }[] = [];
  let t0 = 0;
  for (let i = 0; i < TOUR_STEPS.length; i++) {
    const step = TOUR_STEPS[i]!;
    const entered = Date.now();
    const got = await readyStep(page, 30_000);
    const readyMs = Date.now() - entered;
    if (!t0) t0 = Date.now();
    expect(got, `step ${step.id} shows`).toBe(step.id);
    const c = card(page);
    const found = (await c.getAttribute("data-target-found")) === "true";
    if (step.target) {
      if (world.rich) {
        expect(found, `${step.id} target found on the rich world`).toBe(true);
        // The step's own selector, not a fallback: the rich world carries everything the tour points at.
        if (!HOSTED_ONLY.has(step.id)) expect.soft(await c.getAttribute("data-target-match"), `${step.id} matched its own target`).toBe("primary");
      }
      if (found) {
        await expect(page.locator('[data-tour-ring][data-target-found="true"]')).toBeVisible();
        const t = await targetInfo(page);
        expect(t.found, `${step.id} target is described by the card`).toBe(true);
      }
    }
    expect.soft(readyMs, `${step.id} ready within its seconds`).toBeLessThanOrEqual(step.seconds * 1000);
    expect(await noHorizontalScroll(page), `${step.id} no horizontal scroll`).toBe(true);

    const nextId = TOUR_STEPS[i + 1]?.id;
    let answerMs: number | undefined;
    if (step.action === "ask" && found) {
      const ask = step.ask!;
      // The whole question, not a prefix: the tour types it a letter at a time where the agent is asked.
      const field = ask.via === "cursor" ? page.locator('[data-tour~="assist-input"]') : page.locator('[data-tour~="agent-composer"] textarea');
      await expect(field).toHaveValue(ask.prompt, { timeout: 8_000 });
      if (ask.via === "cursor") {
        // Agent mode is on, opened by the tour at the point it picked: the composer is about what is under it.
        await expect(page.locator("html[data-agent-mode]")).toHaveCount(1);
      }
      const sent = Date.now();
      // The real Send, not the card's proxy.
      await page.locator(ask.via === "cursor" ? '[data-tour~="assist-send"]' : '[data-tour~="agent-send"]').click();
      const result = readyCard(page, step.id).locator('[data-tour-status="done"], [data-tour-note]').first();
      await expect(result).toBeVisible({ timeout: (step.hardMs ?? 15_000) + 5_000 });
      answerMs = Date.now() - sent;
      expect(await result.getAttribute("data-tour-status"), `${step.id} the agent got there (no fallback note)`).toBe("done");
      if (ask.done === "card") await expect(page.locator('[data-tour~="assist-card"][data-view="answer"]')).toBeVisible();
      if (ask.done === "panel") await expect(page.locator('[data-tour~="agent-panel"] [data-tour~="agent-chart"]').last()).toBeVisible();
      if (ask.done === "proposal") await expect(page.locator('[data-tour~="agent-panel"] [data-tour~="agent-proposal"]').last()).toBeVisible();
      if (step.id === "refuse") await expect(page.locator('[data-tour~="agent-panel"] [data-tour~="agent-run"]').last()).toContainText(/can't approve|cannot approve/i);
      // The result stays up until the reader presses Next.
      await page.waitForTimeout(1_500);
      await expect(readyCard(page, step.id), `${step.id} waits for Next`).toBeVisible();
    }
    if (step.id === "checks" && world.rich) {
      await expect(page.locator('[data-tour~="run-check"]').first(), "the first answer's check").toContainText("Answer checked against what it read");
    }
    if (step.id === "voice") {
      // Read aloud is offered and never needs the microphone; the tour does not press it here.
      await expect(readyCard(page, step.id).getByRole("button", { name: "Read aloud" })).toBeVisible();
    }

    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${SHOTS}/${String(step.n).padStart(2, "0")}-${step.id}.png` });
    }
    const dwell = async () => { const left = step.seconds * 1000 - (Date.now() - entered); if (left > 0) await page.waitForTimeout(left); };
    await dwell();
    await pressPrimary(page, step.id);
    if (nextId) await expect(page.locator(`[data-tour-card][data-step="${nextId}"]`)).toBeVisible({ timeout: 5_000 });
    else await expect(card(page)).toHaveCount(0);
    timings.push({ step: step.id, readyMs, totalMs: Date.now() - entered, found, ...(answerMs !== undefined ? { answerMs } : {}) });
    console.log(`tour step ${step.id}: ready ${readyMs} ms${answerMs !== undefined ? `, answer ${answerMs} ms` : ""}, total ${Date.now() - entered} ms, target ${found ? "found" : "missing"}`);
  }
  const total = Date.now() - t0;
  await info.attach("tour-timings.json", { body: JSON.stringify({ total, profile: world.profile, timings }, null, 2), contentType: "application/json" });
  console.log(`tour total ${total} ms on the ${world.profile} world`);
  expect(total, "whole tour within 180 s").toBeLessThanOrEqual(180_000);

  // Read-backs through the API: nothing was approved or executed, the one proposal waits for a person, and the agent
  // setting the tour switched on is back to what it was.
  const executed = (await weft.proposals("executed")).filter((p) => !executedBefore.has(p.id));
  expect(executed.map((p) => p.command), "the tour executes nothing").toEqual([]);
  const filed = (await weft.proposals("pending")).filter((p) => !pendingBefore.has(p.id));
  expect(filed.map((p) => p.command), "the bonus waits in the Inbox").toEqual(["payroll.propose_off_cycle"]);
  expect(JSON.stringify(filed[0]!.args)).toContain(TOUR_BONUS_WORKER);
  await expect.poll(async () => (await weft.get<{ chatCanPropose: boolean }>("/v1/settings/agent")).chatCanPropose, { message: "chat proposals put back" }).toBe(canProposeBefore);
  expect((await weft.chain()).ok, "the audit chain verifies").toBe(true);
  const storage = await page.evaluate(() => ({ tour: sessionStorage.getItem("weft.tour.v1"), seen: localStorage.getItem("weft.tour.seen"), who: localStorage.getItem("weft.viewingAs") }));
  expect(storage.tour).toBeNull();
  expect(storage.seen).toBe("1");
  expect(storage.who ?? "usr_dana").toBe("usr_dana");
  // Agent mode ended with its step: the page's own cursor and clicks are back.
  await expect(page.locator("html[data-agent-mode]")).toHaveCount(0);
  expect(consoleErrors.filter((e) => !/Download the React DevTools|Fast Refresh|\[HMR\]/.test(e)), "no console errors").toEqual([]);
});
