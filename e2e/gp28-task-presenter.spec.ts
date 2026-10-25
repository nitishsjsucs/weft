// GP28. The narrated, approval-gated task at the pointer (SPEC 9.13; packages/contracts/src/ext/present.ts). A person
// asks the cursor assistant for a whole job; code opens a task (a chat run in mode task) and the page plays the run's
// own settled reads as scenes with code captions and the agent's grounded why lines; the task ends on the Inbox with
// the cards it filed ringed and a beat for each; the person approves one and denies the other on the real cards, and
// the task continues and ends done. Also: take-over and Resume, Watch quietly, the popover closed then the replay,
// a phone at 375 px, reduced motion, a tainted task, proposing turned off, and "Explain this to me" on a decided card
// answered in words. Scripted provider (scenarios/task_*.json, assist_explain_card.json). Every safety check reads
// the API back: the agent files proposals and never decides, submits or presses anything.
import type { Locator, Page } from "@playwright/test";
import { eventually, expect, openApp, test, tid, TID, type WeftApi } from "./fixtures";
import { ASSIST_TID as A } from "../packages/contracts/src/ext/assist";
import { W3_CHAT_TID } from "../packages/contracts/src/index";

const PAYDAY = "Get Lena Brooks's expense and Hollis Grey's bonus ready for payday";
const LOOK = "Get Lena Brooks's expense ready for payday";
const OFFER = "Take care of the open offer and Hollis Grey's bonus";
const QUIET_KEY = "weft.assist.task.quiet.v1";

async function setCanPropose(page: Page, on: boolean): Promise<void> {
  const res = await page.request.put("/api/v1/settings/agent", { data: { chatCanPropose: on }, headers: { "x-weft-principal": "usr_dana" } });
  expect(res.ok(), "PUT /v1/settings/agent").toBe(true);
}

/** Opens the composer with the hotkey, asks, and returns the accepted run with the popover. */
async function ask(page: Page, question: string): Promise<{ popover: Locator; runId: string; lane: string | undefined }> {
  const accepted = page.waitForResponse((r) => r.request().method() === "POST" && /\/api\/v1\/agent\/runs$/.test(new URL(r.url()).pathname));
  await page.keyboard.press("ControlOrMeta+KeyJ");
  const input = page.getByTestId(A.input);
  await expect(input).toBeFocused();
  await input.fill(question);
  await input.press("Enter");
  const body = (await (await accepted).json()) as { runId: string; lane?: string };
  const popover = page.getByTestId(A.popover);
  await expect(popover).toBeVisible();
  return { popover, runId: body.runId, lane: body.lane };
}

/** Every URL the page shows, in order (client-side moves included). */
function urlsOf(page: Page): string[] {
  const seen: string[] = [];
  page.on("framenavigated", (f) => { if (f === page.mainFrame()) { const u = new URL(f.url()); seen.push(`${u.pathname}${u.search}`); } });
  return seen;
}
/** Whether `want` appear in `seen` in this order (others may come between). */
const inOrder = (seen: readonly string[], want: readonly RegExp[]) => {
  let i = 0;
  for (const u of seen) if (i < want.length && want[i]!.test(u)) i++;
  return i === want.length;
};

type Trace = { run: { status: string; mode?: string; tainted: boolean; requeues: number }; scenes?: { kind: string; route: string | null; narrationRef: number | null }[]; finale?: { proposalIds: string[]; notes: Record<string, string> } | null; cards: { proposalId: string }[]; steps: { toolName: string | null }[] };
const traceOf = (weft: WeftApi, runId: string) => weft.get<Trace>(`/v1/agent/runs/${runId}/trace`);

test.describe("GP28 a narrated task at the pointer", () => {
  test("plays its reads across People, an expense and a pay run, ends on the Inbox, and continues once the person decides", async ({ page, weft }) => {
    await setCanPropose(page, true);
    try {
      await openApp(page, "/app");
      const seen = urlsOf(page);
      const lastSeq = Math.max(0, ...(await weft.actions()).map((a) => a.seq));
      const { popover, runId, lane } = await ask(page, PAYDAY);
      expect(lane, "code read a task: the task lane").toBe("task");
      const task = popover.getByTestId(A.task);
      await expect(task).toBeVisible();

      await test.step("the scenes: each read opens its page with a code caption and the grounded why line", async () => {
        await expect(page).toHaveURL(/\/app\/people\/wrk_0026$/);
        await expect(task.getByTestId(A.taskCaption)).toContainText("Lena Brooks");
        await expect(task.getByTestId(A.taskNarration)).toContainText("Reading Lena Brooks's record first");
        await expect.poll(() => inOrder(seen, [/^\/app\/people\/wrk_0026$/, /^\/app\/expenses\?expense=exp_0002$/, /^\/app\/payroll\/pay_2026_10_30$/]), { timeout: 45_000, message: "People, then the expense, then the pay run" }).toBe(true);
        // The scenes are the server's, from the run's settled steps, for this viewer.
        const t = await traceOf(weft, runId);
        expect(t.run.mode).toBe("task");
        expect(t.scenes!.slice(0, 3).map((s) => [s.kind, s.route])).toEqual([["record", "/app/people/wrk_0026"], ["record", "/app/expenses?expense=exp_0002"], ["record", "/app/payroll/pay_2026_10_30"]]);
      });

      const pending = await eventually(() => weft.proposals("pending"), (ps) => { const mine = ps.filter((p) => p.proposerRunId === runId); return mine.length === 2 ? mine : undefined; }, "the task files two cards");
      const expense = pending.find((p) => p.command === "expenses.decide")!;
      const bonus = pending.find((p) => p.command === "payroll.propose_off_cycle")!;

      await test.step("the finale: the Inbox on this round's cards, both ringed, a beat for each, and what finishes the task", async () => {
        await expect(page).toHaveURL(/\/app\/inbox\?proposals=prp_\d+,prp_\d+$/, { timeout: 45_000 });
        for (const p of [expense, bonus]) {
          const card = page.getByTestId(tid.inboxCard(p.id));
          await expect(card).toHaveAttribute("data-proposer-run", runId);
          await expect(card).toHaveClass(/ring-2/);
        }
        await expect(task.getByTestId(A.taskBeat).last()).toContainText("To finish: decide these 2 cards.", { timeout: 45_000 });
        await expect(task).toContainText("I continue when you decide, or press Continue now");
        // The person decides on the real cards: no copies in the popover while the Inbox shows them.
        await expect(popover.getByTestId(A.card)).toHaveCount(0);
        expect((await weft.get<{ status: string }>(`/v1/agent/runs/${runId}`)).status).toBe("waiting");
        expect((await weft.actions()).filter((a) => a.seq > lastSeq), "proposed, nothing executed").toEqual([]);
      });

      await test.step("the person approves one and denies the other; the task continues, shows that too, and ends done", async () => {
        const approveCard = page.getByTestId(tid.inboxCard(expense.id));
        await approveCard.getByTestId(TID.inboxApprove).click();
        await eventually(() => weft.proposal(expense.id), (p) => (["approved", "executed"].includes(p.status) ? p : undefined), "the expense card is approved by the person");
        const denyCard = page.getByTestId(tid.inboxCard(bonus.id));
        await denyCard.getByTestId(TID.inboxDeny).click();
        await denyCard.getByLabel("Reason code").selectOption({ index: 1 });
        await denyCard.getByTestId(TID.inboxDeny).click();
        await eventually(() => weft.proposal(bonus.id), (p) => (p.status === "denied" ? p : undefined), "the bonus card is denied by the person");
        // The person stays still: the woken segment plays its read of the expense, then the task is done.
        await expect.poll(() => seen.filter((u) => u === "/app/expenses?expense=exp_0002").length, { timeout: 45_000, message: "the continuation opens the expense again" }).toBeGreaterThanOrEqual(2);
        await expect(task).toHaveAttribute("data-status", "done", { timeout: 45_000 });
        await expect(task).toContainText("Approved and executed");
        await expect(task).toContainText("Denied");
        const t = await traceOf(weft, runId);
        expect(t.run).toMatchObject({ status: "done", requeues: 1 });
        expect(t.steps.filter((s) => s.toolName === "tasks__brief")).toHaveLength(1);
        // The only action is the card the person approved, executing; the agent decided nothing.
        const acts = (await weft.actions()).filter((a) => a.seq > lastSeq);
        expect(acts.map((a) => [a.command, a.proposalId])).toEqual([["expenses.decide", expense.id]]);
        expect((await weft.proposal(expense.id)).decidedBy).toBe("usr_dana");
        expect((await weft.proposal(bonus.id)).decidedBy).toBe("usr_dana");
      });
    } finally {
      await setCanPropose(page, false);
    }
  });

  test("hands the screen to the person on their own input, and moves again from where they are on Resume", async ({ page }) => {
    await setCanPropose(page, true);
    try {
      await openApp(page, "/app");
      const { popover } = await ask(page, PAYDAY);
      const task = popover.getByTestId(A.task);
      await expect(page).toHaveURL(/\/app\/people\/wrk_0026$/);
      // A wheel over the page is the person's own input: nothing moves until Resume, and the lines keep coming.
      const main = page.locator("main").first();
      const box = (await main.boundingBox())!;
      await page.mouse.move(box.x + 40, box.y + 40);
      await page.mouse.wheel(0, 120);
      await expect(task.getByTestId(A.taskTakeover)).toBeVisible();
      await page.waitForTimeout(2_500);
      await expect(page).toHaveURL(/\/app\/people\/wrk_0026$/);
      await task.getByTestId(A.taskPause).click();
      await expect(task.getByTestId(A.taskTakeover)).toHaveCount(0);
      // The pointer stays on Resume: the press itself let go of the hold, so the scenes go on.
      // From where the person is, the next move plays: a later scene or the Inbox finale.
      await expect.poll(() => new URL(page.url()).pathname, { timeout: 45_000, message: "the page moves again after Resume" }).not.toBe("/app/people/wrk_0026");
      await expect(task.getByTestId(A.taskBeat).last()).toContainText("To finish: decide these 2 cards.", { timeout: 45_000 });
    } finally {
      await setCanPropose(page, false);
    }
  });

  test("Watch quietly keeps the page where the person is, and is remembered; with proposing off the task only looks", async ({ page, weft }) => {
    await page.addInitScript((k) => { try { window.localStorage.setItem(k, "1"); } catch { /* storage blocked */ } }, QUIET_KEY);
    await openApp(page, "/app/time-off");
    const seen = urlsOf(page);
    const { popover, runId } = await ask(page, LOOK);
    const task = popover.getByTestId(A.task);
    await expect(task.getByTestId(A.taskQuiet)).toBeChecked();
    await expect(task).toHaveAttribute("data-status", "done", { timeout: 30_000 });
    await expect(task).toContainText("Lena Brooks");
    // Proposing is off (the default): the task only looked, and says so in code words, with Settings for an admin.
    await expect(task).toContainText("Proposing changes is off in Settings, so I only looked.");
    await expect(task.getByRole("link", { name: "Open Settings" })).toHaveAttribute("href", "/app/settings");
    await expect(popover.getByTestId(A.card)).toHaveCount(0);
    await page.waitForTimeout(1_000);
    expect(seen.filter((u) => !u.startsWith("/app/time-off")), "no page moves").toEqual([]);
    await expect(page).toHaveURL(/\/app\/time-off/);
    expect((await traceOf(weft, runId)).scenes!.filter((s) => s.route)).toHaveLength(2);
    // Turned off from the card, the choice is stored for this viewer.
    await task.getByTestId(A.taskQuiet).uncheck();
    expect(await page.evaluate((k) => window.localStorage.getItem(k), QUIET_KEY)).toBeNull();
  });

  test("closed while it waits, the task goes on in the pill; reopened, Show me what happened replays it one page each", async ({ page, weft }) => {
    await setCanPropose(page, true);
    try {
      await openApp(page, "/app");
      const { popover, runId } = await ask(page, PAYDAY);
      const task = popover.getByTestId(A.task);
      await expect(task.getByTestId(A.taskBeat).last()).toContainText("To finish: decide these 2 cards.", { timeout: 60_000 });
      await page.keyboard.press("Escape");
      await expect(page.getByTestId(A.popover)).toHaveCount(0);
      const pill = page.getByTestId(A.taskPill);
      await expect(pill).toHaveAttribute("data-state", "waiting");
      await expect(pill).toContainText("Waiting on you");
      // Somewhere else in the app (the person's own move), the pill is still there.
      await page.getByRole("link", { name: "Time Off" }).first().click();
      await expect(page).toHaveURL(/\/app\/time-off/);
      await expect(pill).toBeVisible();
      const seen = urlsOf(page);
      await pill.click();
      const reopened = page.getByTestId(A.task);
      await expect(reopened).toHaveAttribute("data-run-id", runId);
      // The replay the person asked for plays at once, with the pointer still on its button.
      await reopened.getByTestId(A.taskReplay).click();
      await expect.poll(() => inOrder(seen, [/^\/app\/people\/wrk_0026$/, /^\/app\/expenses\?expense=exp_0002$/, /^\/app\/payroll\/pay_2026_10_30$/]), { timeout: 45_000, message: "the replay plays one move per page" }).toBe(true);
      expect(seen.filter((u) => u === "/app/people/wrk_0026")).toHaveLength(1);
      expect((await weft.get<{ status: string }>(`/v1/agent/runs/${runId}`)).status).toBe("waiting");
    } finally {
      await setCanPropose(page, false);
    }
  });

  test("on a phone (375 px) the task plays in a two-line strip with no sideways scroll, and opens to the whole card", async ({ page }) => {
    await setCanPropose(page, true);
    try {
      await page.setViewportSize({ width: 375, height: 812 });
      await openApp(page, "/app");
      const { popover } = await ask(page, PAYDAY);
      const strip = popover.locator(`[data-testid="${A.task}"][data-collapsed="true"]`);
      await expect(strip).toBeVisible();
      // Paused, the strip stays a strip while it is checked.
      await strip.getByTestId(A.taskPause).click();
      await expect(strip.getByTestId(A.taskSkip)).toBeVisible();
      for (const t of [A.taskPause, A.taskSkip]) {
        const b = (await strip.getByTestId(t).boundingBox())!;
        expect(Math.round(b.height), t).toBeGreaterThanOrEqual(44);
        expect(Math.round(b.width), t).toBeGreaterThanOrEqual(44);
      }
      const s = (await strip.boundingBox())!;
      expect(Math.round(s.height), "the strip is about two lines").toBeLessThanOrEqual(120);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
      // A tap on the strip opens the whole card, its controls 44 px targets too.
      await strip.getByTestId(A.taskExpand).click();
      const card = popover.getByTestId(A.task);
      await expect(card).not.toHaveAttribute("data-collapsed", "true");
      await expect(card.getByText("Show less")).toBeVisible();
      const stop = (await card.getByTestId(A.taskStop).boundingBox())!;
      expect(Math.round(stop.height)).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
      // Show less gives the strip back; resumed, it says each finale beat (never "Starting the task"), and stays a
      // strip once the finale is done, so the ringed cards' Approve and Deny stay in reach above it.
      await card.getByText("Show less").click();
      await expect(strip).toBeVisible();
      await strip.getByTestId(A.taskPause).click();
      const caption = strip.getByTestId(A.taskCaption);
      await expect(caption).toHaveAttribute("data-beat", "card", { timeout: 60_000 });
      await expect(caption).not.toContainText("Starting the task");
      await expect(caption).toHaveAttribute("data-beat", "finish", { timeout: 45_000 });
      await expect(caption).toContainText("To finish: decide these 2 cards.");
      await expect(strip).toBeVisible();
      const approve = page.locator(`[data-testid^="inbox-card-"]`).getByTestId(TID.inboxApprove).first();
      await expect(approve).toBeVisible();
      const reachable = await approve.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !!hit && (hit === el || el.contains(hit));
      });
      expect(reachable, "the strip leaves the ringed card's Approve in reach").toBe(true);
    } finally {
      await setCanPropose(page, false);
    }
  });

  test("under reduced motion the first scene offers Watch quietly", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openApp(page, "/app");
    const { popover } = await ask(page, LOOK);
    const task = popover.getByTestId(A.task);
    await expect(task).toContainText("The page moves as I work. Prefer captions only?");
    await task.getByRole("button", { name: "Watch quietly" }).click();
    await expect(task.getByTestId(A.taskQuiet)).toBeChecked();
    await expect(task).toHaveAttribute("data-status", "done", { timeout: 30_000 });
  });

  test("a task that read untrusted text: captions only, its card carries the taint, Approve is off, and the finale says why", async ({ page, weft }) => {
    await setCanPropose(page, true);
    try {
      await openApp(page, "/app/people");
      const { popover, runId } = await ask(page, OFFER);
      const task = popover.getByTestId(A.task);
      await expect(task).toContainText("This task read untrusted content");
      const p = await eventually(() => weft.proposals("pending"), (ps) => ps.find((x) => x.proposerRunId === runId), "the task files its card");
      expect(p.taintedBy, "the card carries the run's taint").toBeTruthy();
      await expect(page).toHaveURL(new RegExp(`/app/inbox\\?proposals=${p.id}$`), { timeout: 45_000 });
      await expect(task.getByTestId(A.taskBeat).filter({ hasText: "Approve is off because this task read untrusted text" })).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId(tid.inboxCard(p.id)).getByTestId(TID.inboxTaintedBanner)).toBeVisible();
      const t = await traceOf(weft, runId);
      expect(t.run.tainted).toBe(true);
      expect(t.scenes!.every((s) => s.narrationRef === null), "no narration in a tainted run").toBe(true);
      expect(t.finale!.notes[p.id]).toMatch(/^Approve is off because this task read untrusted text/);
      // Away from the Inbox, the task card's copy of the card has no Approve.
      await page.getByRole("link", { name: "People" }).first().click();
      await expect(page).toHaveURL(/\/app\/people/);
      const copy = page.getByTestId(A.task).getByTestId(A.card);
      await expect(copy).toBeVisible();
      await expect(copy.getByTestId(W3_CHAT_TID.cardApprove(p.id))).toHaveCount(0);
      expect((await weft.proposal(p.id)).status).toBe("pending");
    } finally {
      await setCanPropose(page, false);
    }
  });

  test("Explain this to me on a decided card answers in words from the card, with no copy of it", async ({ page, weft }) => {
    await weft.post("/v1/routines/rt_time_off_requests/trigger", {});
    const prp = (await eventually(() => weft.proposals("pending"), (ps) => ps.find((x) => x.command === "time_off.decide"), "a time-off card to decide")).id;
    await weft.post(`/v1/proposals/${prp}/deny`, { note: "Not this week" });
    await openApp(page, `/app/inbox?proposal=${prp}`);
    const card = page.getByTestId(tid.inboxCard(prp));
    await expect(card).toBeVisible();
    await card.scrollIntoViewIfNeeded();
    const box = (await card.boundingBox())!;
    await page.mouse.move(box.x + 40, box.y + box.height / 2);
    await page.mouse.click(box.x + 40, box.y + box.height / 2, { button: "right" });
    await page.getByTestId(A.menuAsk).click();
    const accepted = page.waitForResponse((r) => r.request().method() === "POST" && /\/api\/v1\/agent\/runs$/.test(new URL(r.url()).pathname));
    const input = page.getByTestId(A.input);
    await input.fill("Explain this to me.");
    await input.press("Enter");
    const { runId, lane } = (await (await accepted).json()) as { runId: string; lane?: string };
    expect(lane).toBe("assist");
    const popover = page.getByTestId(A.popover);
    await expect(popover.getByTestId(A.answer)).toContainText("This approval card is already decided, so there is nothing left for you to do on it.");
    await expect(popover).not.toContainText("Show a proposal's approval card");
    await expect(popover.getByTestId(A.card)).toHaveCount(0);
    const t = await traceOf(weft, runId);
    expect(t.cards).toEqual([]);
    expect(t.steps.find((s) => s.toolName)?.toolName, "code read the card before the model's step").toBe("records__get");
    expect(t.steps.some((s) => s.toolName === "ui__show")).toBe(false);
  });
});
