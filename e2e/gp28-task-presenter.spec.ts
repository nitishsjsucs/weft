// GP28. A task asked for at the pointer, held in the panel (SPEC 9.13; packages/contracts/src/ext/present.ts; the
// conversation spec, screens 7 and 8). A person asks the cursor assistant for a whole job; code opens a task (a chat
// run in mode task) and the docked Weft agent panel holds it from the start: its reads as quiet caption lines with the
// agent's grounded why lines, the cards it filed with Approve and Deny, the round and Continue now, Stop task, and a
// dot on the panel toggle. Nothing moves the page on its own: the scenes that used to play, the Inbox finale and the
// spoken captions now play only when the person presses "Show me what happened" (or "Show me in the Inbox"), buttons
// archived behind a switch that is off by default (Nitish 2026-10-27), which the tests of them switch on. The
// person approves one card and denies the other in the panel, and the task continues and ends done. Also: the replay
// with take-over and Resume, proposing turned off, a phone at 375 px, reduced motion, a tainted task, and "Explain
// this to me" on a decided card answered in words. Scripted provider (scenarios/task_*.json,
// assist_explain_card.json). Every safety check reads the API back: the agent files proposals and never decides,
// submits or presses anything.
import type { Locator, Page } from "@playwright/test";
import { eventually, expect, openApp, openWorkLine, setUntrustedFlagging, test, tid, TID, type WeftApi } from "./fixtures";
import { ASSIST_TID as A, CONVERSATION_TID as CT } from "../packages/contracts/src/ext/assist";
import { AGENT_MODE_TID as AM } from "../packages/contracts/src/ext/agent-mode";
import { W3_CHAT_TID } from "../packages/contracts/src/index";
import { answerActionsOn } from "./assist-stubs";

const PAYDAY = "Get Lena Brooks's expense and Hollis Grey's bonus ready for payday";
const LOOK = "Get Lena Brooks's expense ready for payday";
const OFFER = "Take care of the open offer and Hollis Grey's bonus";

async function setCanPropose(page: Page, on: boolean): Promise<void> {
  const res = await page.request.put("/api/v1/settings/agent", { data: { chatCanPropose: on }, headers: { "x-weft-principal": "usr_dana" } });
  expect(res.ok(), "PUT /v1/settings/agent").toBe(true);
}

/** Opens the composer with the hotkey, asks, and returns the accepted run with the card at the pointer. */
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

/** The docked Weft agent panel, and one run's row in it. */
const panel = (page: Page): Locator => page.locator("[data-agent-panel]");
const feedOf = (page: Page, runId: string): Locator => panel(page).locator(`[data-tour="agent-run"][data-run-id="${runId}"]`);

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

test.describe("GP28 a task held in the panel", () => {
  test("holds its reads and cards in the panel with the page still, and continues once the person decides there", async ({ page, weft }) => {
    // The archived answer actions on: the panel's Show me in the Inbox is checked here.
    await answerActionsOn(page);
    await setCanPropose(page, true);
    try {
      await openApp(page, "/app");
      const seen = urlsOf(page);
      const lastSeq = Math.max(0, ...(await weft.actions()).map((a) => a.seq));
      const { popover, runId, lane } = await ask(page, PAYDAY);
      expect(lane, "code read a task: the task lane").toBe("task");
      const feed = feedOf(page, runId);

      await test.step("the panel holds the task from the start, the pointer shows only its pill, and the panel's reads are caption lines with the grounded why line", async () => {
        // Hand-off variant 1 (Nitish 2026-10-27): the task is the panel's as soon as it is known; the pointer never
        // shows a card for it.
        await expect(feed).toBeVisible();
        await expect(popover).toHaveAttribute("data-form", "pill");
        await expect(popover.getByTestId(AM.pill)).toBeVisible();
        await expect(popover.getByTestId(AM.summary)).toHaveCount(0);
        await page.keyboard.press("Escape");
        await expect(page.getByTestId(A.popover)).toHaveCount(0);
        // The caption lines wait inside the task's closed work line (UI revamp feature 4).
        await openWorkLine(feed);
        const lines = feed.getByTestId(CT.taskLine);
        await expect(lines.first()).toContainText("Lena Brooks");
        await expect(feed.getByTestId(CT.taskLines)).toContainText("Reading Lena Brooks's record first");
        // The scenes are still the server's, from the run's settled steps; nothing plays them unasked.
        const t = await traceOf(weft, runId);
        expect(t.run.mode).toBe("task");
        expect(t.scenes!.slice(0, 3).map((s) => [s.kind, s.route])).toEqual([["record", "/app/people/wrk_0026"], ["record", "/app/expenses?expense=exp_0002"], ["record", "/app/payroll/pay_2026_10_30"]]);
      });

      const pending = await eventually(() => weft.proposals("pending"), (ps) => { const mine = ps.filter((p) => p.proposerRunId === runId); return mine.length === 2 ? mine : undefined; }, "the task files two cards");
      const expense = pending.find((p) => p.command === "expenses.decide")!;
      const bonus = pending.find((p) => p.command === "payroll.propose_off_cycle")!;

      await test.step("the cards wait in the panel; no finale, no Inbox, and the dot on the panel toggle says it waits", async () => {
        for (const p of [expense, bonus]) await expect(feed.getByTestId(W3_CHAT_TID.card(p.id))).toBeVisible();
        await expect(feed.getByTestId(TID.agentStatus)).toContainText("2 changes need you");
        await expect(page.getByTestId(CT.taskDot)).toHaveAttribute("data-state", "waiting");
        await expect(feed.getByTestId(A.chip).filter({ hasText: "Show me in the Inbox" }).first()).toBeVisible();
        expect((await weft.get<{ status: string }>(`/v1/agent/runs/${runId}`)).status).toBe("waiting");
        expect((await weft.actions()).filter((a) => a.seq > lastSeq), "proposed, nothing executed").toEqual([]);
        await page.waitForTimeout(1_000);
        expect(seen.filter((u) => u !== "/app"), "the page never moved").toEqual([]);
      });

      await test.step("the person approves one and denies the other in the panel; the task continues there and ends done", async () => {
        await feed.getByTestId(W3_CHAT_TID.cardApprove(expense.id)).click();
        await eventually(() => weft.proposal(expense.id), (p) => (["approved", "executed"].includes(p.status) ? p : undefined), "the expense card is approved by the person");
        await feed.getByTestId(W3_CHAT_TID.cardDeny(bonus.id)).click();
        await eventually(() => weft.proposal(bonus.id), (p) => (p.status === "denied" ? p : undefined), "the bonus card is denied by the person");
        await expect(feed).toHaveAttribute("data-status", "done", { timeout: 45_000 });
        await expect(feed.getByTestId(W3_CHAT_TID.card(expense.id))).toContainText(/Approved/);
        await expect(feed.getByTestId(W3_CHAT_TID.card(bonus.id))).toContainText("Denied");
        const t = await traceOf(weft, runId);
        expect(t.run).toMatchObject({ status: "done", requeues: 1 });
        expect(t.steps.filter((s) => s.toolName === "tasks__brief")).toHaveLength(1);
        // The only action is the card the person approved, executing; the agent decided nothing.
        const acts = (await weft.actions()).filter((a) => a.seq > lastSeq);
        expect(acts.map((a) => [a.command, a.proposalId])).toEqual([["expenses.decide", expense.id]]);
        expect((await weft.proposal(expense.id)).decidedBy).toBe("usr_dana");
        expect((await weft.proposal(bonus.id)).decidedBy).toBe("usr_dana");
        // The continuation read the expense again in the panel; the page stayed where the person left it.
        expect(seen.filter((u) => u !== "/app"), "the page never moved").toEqual([]);
        await expect(page).toHaveURL(/\/app$/);
      });
    } finally {
      await setCanPropose(page, false);
    }
  });

  test("Show me what happened replays it one page each, and the person's own input has the screen until Resume", async ({ page, weft }) => {
    // The archived answer actions on: Show me what happened is theirs.
    await answerActionsOn(page);
    await setCanPropose(page, true);
    try {
      await openApp(page, "/app");
      const { runId } = await ask(page, PAYDAY);
      const feed = feedOf(page, runId);
      await expect(feed.getByTestId(TID.agentStatus)).toContainText(/changes? needs? you/, { timeout: 60_000 });
      const seen = urlsOf(page);
      await test.step("pressed, the replay plays the reads one move per page", async () => {
        await feed.getByTestId(A.taskReplay).click();
        const task = page.getByTestId(A.popover).getByTestId(A.task);
        await expect(task).toHaveAttribute("data-run-id", runId);
        await expect.poll(() => inOrder(seen, [/^\/app\/people\/wrk_0026$/, /^\/app\/expenses\?expense=exp_0002$/, /^\/app\/payroll\/pay_2026_10_30$/]), { timeout: 45_000, message: "the replay plays one move per page" }).toBe(true);
        expect(seen.filter((u) => u === "/app/people/wrk_0026")).toHaveLength(1);
        // A replay decides nothing: the task still waits on the person.
        expect((await weft.get<{ status: string }>(`/v1/agent/runs/${runId}`)).status).toBe("waiting");
        // Beside the cursor the replay carries no follow-up actions (features 1 and 2): no approval cards, no
        // Continue now. View more details opens the panel on the run, where those actions are.
        await expect(task.getByTestId(A.card)).toHaveCount(0);
        await expect(task.getByTestId(A.taskContinue)).toHaveCount(0);
        await expect(task.getByTestId(AM.details)).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page.getByTestId(A.popover)).toHaveCount(0);
      });
      await test.step("the person's own input hands them the screen; nothing moves until Resume", async () => {
        await openApp(page, "/app");
        await feedOf(page, runId).getByTestId(A.taskReplay).click();
        const task = page.getByTestId(A.popover).getByTestId(A.task);
        await expect(page).toHaveURL(/\/app\/people\/wrk_0026$/);
        // A wheel over the page is the person's own input: nothing moves until Resume, and the lines keep coming.
        const main = page.locator("main").first();
        const box = (await main.boundingBox())!;
        await page.mouse.move(box.x + 40, box.y + 40);
        await page.mouse.wheel(0, 120);
        await expect(task.getByTestId(A.taskTakeover)).toBeVisible();
        await page.waitForTimeout(2_500);
        await expect(page).toHaveURL(/\/app\/people\/wrk_0026$/);
        // Resume gives the screen back (the replay's scenes went on as captions meanwhile).
        await task.getByTestId(A.taskPause).click();
        await expect(task.getByTestId(A.taskTakeover)).toHaveCount(0);
        await page.keyboard.press("Escape");
        await expect(page.getByTestId(A.popover)).toHaveCount(0);
      });
    } finally {
      await setCanPropose(page, false);
    }
  });

  test("with proposing off the task only looks, files nothing, and the page stays where the person is", async ({ page, weft }) => {
    await openApp(page, "/app/time-off");
    const seen = urlsOf(page);
    const { runId } = await ask(page, LOOK);
    const feed = feedOf(page, runId);
    await expect(feed).toHaveAttribute("data-status", "done", { timeout: 30_000 });
    await expect(feed.getByTestId(TID.agentAnswer)).toContainText("Lena");
    await expect(feed.locator(`[data-testid^="${W3_CHAT_TID.card("")}"]`)).toHaveCount(0);
    expect((await traceOf(weft, runId)).scenes!.filter((s) => s.route)).toHaveLength(2);
    expect((await weft.proposals("pending")).filter((p) => p.proposerRunId === runId)).toHaveLength(0);
    await page.waitForTimeout(1_000);
    expect(seen.filter((u) => !u.startsWith("/app/time-off")), "no page moves").toEqual([]);
    // Watch quietly is retired with the moves it held back, and so is its stored preference.
    await expect(page.getByText("Watch quietly")).toHaveCount(0);
    expect(await page.evaluate(() => window.localStorage.getItem("weft.assist.task.quiet.v1"))).toBeNull();
  });

  test("on a phone (375 px) Open in panel opens the task's panel over the whole screen, with no sideways scroll, and its cards in reach", async ({ page }) => {
    await setCanPropose(page, true);
    try {
      await page.setViewportSize({ width: 375, height: 812 });
      await openApp(page, "/app");
      const { runId, popover } = await ask(page, PAYDAY);
      // On a phone the panel does not open on its own (the status pill and the panel's own open are the desk's): the
      // card's Open in panel opens it.
      await expect(popover.getByTestId(AM.summary)).toContainText("Working on “");
      await expect(panel(page)).toHaveCount(0);
      await popover.getByTestId(AM.details).click();
      const overlay = panel(page);
      await expect(overlay).toBeVisible();
      await expect.poll(async () => { const b = (await overlay.boundingBox())!; return [b.x, b.width].map(Math.round); }).toEqual([0, 375]);
      const feed = feedOf(page, runId);
      await expect(feed.getByTestId(TID.agentStatus)).toContainText(/changes? needs? you/, { timeout: 60_000 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
      const approve = feed.locator(`[data-testid^="${W3_CHAT_TID.cardApprove("")}"]`).first();
      // The cards now sit under the answer (UI revamp feature 2), lower in the turn: scrolled to the middle of the panel,
      // nothing covers Approve (the dialogue's sheet stays at the bottom).
      await approve.evaluate((el) => el.scrollIntoView({ block: "center" }));
      const reachable = await approve.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !!hit && (hit === el || el.contains(hit));
      });
      expect(reachable, "Approve on the panel's card is in reach").toBe(true);
      await overlay.getByRole("button", { name: "Back to page" }).click();
      await expect(panel(page)).toHaveCount(0);
      await expect(page).toHaveURL(/\/app$/);
      expect(await page.evaluate(() => window.localStorage.getItem("weft.agentOpen")), "the open Open in panel made is not the person's preference").toBeNull();
    } finally {
      await setCanPropose(page, false);
    }
  });

  test("under reduced motion nothing plays on its own, and the replay still offers Pause, Skip and Stop", async ({ page }) => {
    // The archived answer actions on: Show me what happened is theirs.
    await answerActionsOn(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openApp(page, "/app");
    const seen = urlsOf(page);
    const { runId } = await ask(page, LOOK);
    const feed = feedOf(page, runId);
    await expect(feed).toHaveAttribute("data-status", "done", { timeout: 30_000 });
    expect(seen.filter((u) => u !== "/app"), "no page moves").toEqual([]);
    await feed.getByTestId(A.taskReplay).click();
    const task = page.getByTestId(A.popover).getByTestId(A.task);
    await expect(task).toHaveAttribute("data-run-id", runId);
    await expect(task.getByTestId(A.taskPause)).toBeVisible();
    await expect(task.getByTestId(A.taskSkip)).toBeVisible();
    await expect(task.getByTestId(A.taskStop)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId(A.popover)).toHaveCount(0);
  });

  test("a task that read untrusted text: its card carries the taint with Approve off, in the panel, and nothing moves", async ({ page, weft }) => {
    await setCanPropose(page, true);
    // Untrusted-content flagging is archived (off by default): this test checks the taint, so it turns it on.
    await setUntrustedFlagging(page.request, true);
    try {
      await openApp(page, "/app/people");
      const seen = urlsOf(page);
      const { runId } = await ask(page, OFFER);
      const feed = feedOf(page, runId);
      await expect(feed).toContainText("This run read untrusted content");
      const p = await eventually(() => weft.proposals("pending"), (ps) => ps.find((x) => x.proposerRunId === runId), "the task files its card");
      expect(p.taintedBy, "the card carries the run's taint").toBeTruthy();
      const copy = feed.getByTestId(W3_CHAT_TID.card(p.id));
      await expect(copy).toBeVisible();
      await expect(copy.getByTestId(W3_CHAT_TID.cardTainted(p.id))).toBeVisible();
      await expect(copy.getByTestId(W3_CHAT_TID.cardApprove(p.id))).toHaveCount(0);
      const t = await traceOf(weft, runId);
      expect(t.run.tainted).toBe(true);
      expect(t.scenes!.every((s) => s.narrationRef === null), "no narration in a tainted run").toBe(true);
      expect(t.finale!.notes[p.id]).toMatch(/^Approve is off because this task read untrusted text/);
      await page.waitForTimeout(1_000);
      expect(seen.filter((u) => !u.startsWith("/app/people")), "no move to the Inbox").toEqual([]);
      // In the Inbox (the person's own move), the real card says why too.
      await openApp(page, `/app/inbox?proposal=${p.id}`);
      await expect(page.getByTestId(tid.inboxCard(p.id)).getByTestId(TID.inboxTaintedBanner)).toBeVisible();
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
    const accepted = page.waitForResponse((r) => r.request().method() === "POST" && /\/api\/v1\/agent\/runs$/.test(new URL(r.url()).pathname));
    const input = page.getByTestId(A.input);
    await input.fill("Explain this to me.");
    await input.press("Enter");
    const { runId, lane } = (await (await accepted).json()) as { runId: string; lane?: string };
    expect(lane).toBe("assist");
    // The dialogue's summary and the panel's answer are the same words; neither holds a copy of the card.
    // With the panel open the answer is in both places (the turn appears there live): either one is read.
    const answer = page.getByTestId(AM.summary).or(feedOf(page, runId).getByTestId(TID.agentAnswer)).first();
    await expect(answer).toContainText("This approval card is already decided, so there is nothing left for you to do on it.");
    await expect(page.getByTestId(A.popover)).not.toContainText("Show a proposal's approval card");
    await expect(page.getByTestId(A.card)).toHaveCount(0);
    await expect(feedOf(page, runId).getByTestId(W3_CHAT_TID.card(prp))).toHaveCount(0);
    const t = await traceOf(weft, runId);
    expect(t.cards).toEqual([]);
    expect(t.steps.find((s) => s.toolName)?.toolName, "code read the card before the model's step").toBe("records__get");
    expect(t.steps.some((s) => s.toolName === "ui__show")).toBe(false);
  });
});
