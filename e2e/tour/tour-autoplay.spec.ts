// Autoplay paces the whole tour by itself: open /app?tour=1&autoplay=1, touch nothing, and it finishes within
// 180 s (owner: tour). Nobody is there to ask, so the tour asks each suggested question itself. On a world that is not a clean rich one, the reset offer is the one thing the test answers.
// Each step's start, and every note and status line a card showed, is printed, so a live pass (WEFT_TOUR_LIVE=1)
// shows where the agent was slow or fell back.
import { card, expect, readyCard, test } from "./tour-fixtures";
import { isTourBonus, TOUR_STEPS } from "../../apps/web/src/components/tour/steps";

test("autoplay finishes the tour by itself within 180 s", async ({ page, weft, world, consoleErrors }, info) => {
  test.setTimeout(240_000);
  // Live passes (WEFT_TOUR_LIVE=1) read the spend before and after, for the ledger.
  const costs = () => weft.get<{ liveSpentUsd: number; daySpentUsd: number; provider: { model: string; live: boolean } }>("/v1/agent/costs");
  const before = await costs();
  const executedBefore = new Set((await weft.proposals("executed")).map((p) => p.id));
  const pendingBefore = new Set((await weft.proposals("pending")).map((p) => p.id));
  const runsBefore = new Set((await weft.agentRuns()).map((r) => r.id));
  const canProposeBefore = (await weft.get<{ chatCanPropose: boolean }>("/v1/settings/agent")).chatCanPropose;
  await page.goto("/app?tour=1&autoplay=1");
  const skip = page.locator("[data-tour-reset-skip]");
  await expect(skip.or(readyCard(page, "welcome")).first()).toBeVisible({ timeout: 20_000 });
  if (await skip.isVisible()) {
    expect(world.rich, "a clean rich world starts without the reset dialog").toBe(false);
    await skip.click();
  }
  await page.mouse.move(0, 0);
  await expect(readyCard(page, "welcome")).toBeVisible();
  const t0 = Date.now();
  const seen: string[] = [];
  const at: Record<string, number> = {};
  /** When each ask step's card first said the agent was done. */
  const doneAt: Record<string, number> = {};
  // Notes (a missing target, a fallback) and status lines ("Still working" past a soft timeout) per step.
  const notes: Record<string, string[]> = {};
  /** Which selector each step's card matched: its own target, a fallback, or none. */
  const match: Record<string, string> = {};
  const poll = setInterval(() => {
    void readyCard(page).evaluate((el) => ({
      step: el.getAttribute("data-step"),
      match: el.getAttribute("data-target-found") === "true" ? el.getAttribute("data-target-match") || "primary" : "missing",
      lines: [...el.querySelectorAll("[data-tour-note], [data-tour-status]")].map((n) => `${n.hasAttribute("data-tour-note") ? "note" : `status:${n.getAttribute("data-tour-status")}`} ${(n.textContent ?? "").trim()}`),
    }), undefined, { timeout: 200 }).then(({ step: s, match: m, lines }) => {
      if (!s) return;
      match[s] = m;
      if (seen[seen.length - 1] !== s) { seen.push(s); at[s] = Date.now() - t0; }
      for (const l of lines) {
        if (!(notes[s] ??= []).includes(l)) notes[s]!.push(l);
        if (l.startsWith("status:done") && doneAt[s] === undefined) doneAt[s] = Date.now() - t0 - at[s]!;
      }
    }, () => undefined);
  }, 250);
  try {
    await expect(card(page)).toHaveCount(0, { timeout: 185_000 });
  } finally { clearInterval(poll); }
  const total = Date.now() - t0;
  const after = await costs();
  const usd = Math.max(0, after.liveSpentUsd - before.liveSpentUsd);
  console.log(`autoplay step starts (ms): ${JSON.stringify(at)}`);
  console.log(`autoplay answers (ms after the step started): ${JSON.stringify(doneAt)}`);
  console.log(`autoplay notes and status lines: ${JSON.stringify(notes)}`);
  console.log(`autoplay targets: ${JSON.stringify(match)}`);
  console.log(`autoplay total ${total} ms over ${seen.length} steps on the ${world.profile} world, ${after.provider.model} live=${after.provider.live}, live spend $${usd.toFixed(4)}`);
  await info.attach("autoplay.json", { body: JSON.stringify({ total, seen, at, doneAt, notes, usd, model: after.provider.model }, null, 2), contentType: "application/json" });
  expect(total).toBeLessThanOrEqual(180_000);
  expect(seen, "every step shows, in order").toEqual(TOUR_STEPS.map((s) => s.id));
  if (!after.provider.live) {
    // Scripted, every question gets its answer: no step falls back to a note.
    const fell = Object.entries(notes).filter(([, lines]) => lines.some((l) => l.startsWith("note"))).map(([s, lines]) => `${s}: ${lines.join(" | ")}`);
    expect(fell, "no step fell back").toEqual([]);
    expect(Object.keys(doneAt).sort(), "the four questions were answered").toEqual(["cursor-ask", "handoff", "propose", "refuse"]);
  }
  // Nothing was approved or executed; the bonus, if the agent filed it, waits for a person.
  const executed = (await weft.proposals("executed")).filter((p) => !executedBefore.has(p.id));
  expect(executed.map((p) => p.command), "the tour executes nothing").toEqual([]);
  const filed = (await weft.proposals("pending")).filter((p) => !pendingBefore.has(p.id));
  for (const p of filed) expect(isTourBonus(p), "only the tour's own bonus is filed").toBe(true);
  if (!after.provider.live) expect(filed.length, "one proposal, the bonus").toBe(1);
  await expect.poll(async () => (await weft.get<{ chatCanPropose: boolean }>("/v1/settings/agent")).chatCanPropose, { message: "chat proposals put back" }).toBe(canProposeBefore);
  // Each question is asked once: four questions, the chart's own hand-off one extra run (a live model may hand the
  // payroll question over too).
  const runs = (await weft.agentRuns()).filter((r) => !runsBefore.has(r.id) && r.trigger === "chat");
  const answered = runs.filter((r) => r.terminalReason !== "HANDED_OFF");
  expect(answered.length, "one run per question").toBeLessThanOrEqual(4);
  expect(runs.length - answered.length, "the hand-offs").toBeLessThanOrEqual(after.provider.live ? 2 : 1);
  expect(consoleErrors, "no console errors").toEqual([]);
});
