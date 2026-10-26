// Autoplay paces the whole tour by itself: open /app?tour=1&autoplay=1, touch nothing, and it finishes within
// 180 s (owner: tour). On a world that is not a clean rich one, the reset offer is the one thing the test answers.
import { card, expect, readyCard, test } from "./tour-fixtures";

test("autoplay finishes the tour by itself within 180 s", async ({ page, weft, world, consoleErrors }, info) => {
  test.setTimeout(240_000);
  // Live passes (WEFT_TOUR_LIVE=1) read the spend before and after, for the ledger.
  const costs = () => weft.get<{ liveSpentUsd: number; daySpentUsd: number; provider: { model: string; live: boolean } }>("/v1/agent/costs");
  const before = await costs();
  const executedBefore = new Set((await weft.proposals("executed")).map((p) => p.id));
  const runsBefore = new Set((await weft.agentRuns()).map((r) => r.id));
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
  // Notes (a missing target, a slow run's fallback copy) and status lines ("Still working" past a soft timeout) per step.
  const notes: Record<string, string[]> = {};
  const poll = setInterval(() => {
    void readyCard(page).evaluate((el) => ({
      step: el.getAttribute("data-step"),
      lines: [...el.querySelectorAll("[data-tour-note], [data-tour-status]")].map((n) => `${n.hasAttribute("data-tour-note") ? "note" : `status:${n.getAttribute("data-tour-status")}`} ${(n.textContent ?? "").trim()}`),
    }), undefined, { timeout: 200 }).then(({ step: s, lines }) => {
      if (!s) return;
      if (seen[seen.length - 1] !== s) { seen.push(s); at[s] = Date.now() - t0; }
      for (const l of lines) if (!(notes[s] ??= []).includes(l)) notes[s]!.push(l);
    }, () => undefined);
  }, 250);
  try {
    await expect(card(page)).toHaveCount(0, { timeout: 185_000 });
  } finally { clearInterval(poll); }
  const total = Date.now() - t0;
  const after = await costs();
  const usd = Math.max(0, after.liveSpentUsd - before.liveSpentUsd);
  console.log(`autoplay step starts (ms): ${JSON.stringify(at)}`);
  console.log(`autoplay notes and status lines: ${JSON.stringify(notes)}`);
  console.log(`autoplay total ${total} ms over ${seen.length} steps on the ${world.profile} world, ${after.provider.model} live=${after.provider.live}, live spend $${usd.toFixed(4)}`);
  await info.attach("autoplay.json", { body: JSON.stringify({ total, seen, at, notes, usd, model: after.provider.model }, null, 2), contentType: "application/json" });
  expect(total).toBeLessThanOrEqual(180_000);
  expect(seen[seen.length - 1]).toBe("finish");
  // Step 6 (the rate card, 11 s planned) once took 35 s live while it searched the Inbox: it now rings the notice
  // run's own card, resolved when step 5's run settles, and its setup never outlasts its own seconds.
  expect(at["approve"]! - at["inbox-proposal"]!, "step 6 runs under 15 s").toBeLessThan(15_000);
  const executed = (await weft.proposals("executed")).filter((p) => !executedBefore.has(p.id));
  expect(executed.map((p) => p.command), "only the rate change executes").toEqual(["tax.update_rate"]);
  // Exactly one chat question (the chart): the ask step must never send a second, cut-off prompt. The panel asks on
  // the assist lane, which hands an analysis to a chat run in the same thread: that pair is one question, so the
  // count is of the runs that answered, and the one handoff allowed is that answer's own.
  const chats = (await weft.agentRuns()).filter((r) => !runsBefore.has(r.id) && r.trigger === "chat");
  const answered = chats.filter((r) => r.terminalReason !== "HANDED_OFF");
  const handedOff = chats.filter((r) => r.terminalReason === "HANDED_OFF");
  expect(answered.length, "one chat run, for the chart").toBe(1);
  expect(handedOff.length, "at most the chart question's own handoff").toBeLessThanOrEqual(1);
  for (const h of handedOff) expect(h.threadId, "the handoff continues in the chart answer's thread").toBe(answered[0]!.threadId);
  expect(consoleErrors, "no console errors").toEqual([]);
});
