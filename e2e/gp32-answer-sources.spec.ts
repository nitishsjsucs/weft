// GP32. Answer sources (Nitish, 2026-10-27; packages/agent/src/assist/sources.ts, contracts ext/chat-turn.ts
// AnswerSource). A gray chip in an answer names the thing its line is about and takes the person to it: the record's
// own page in the same tab, the panel staying open with the conversation, that thing outlined in the agent red-orange
// ring with no arrow and no label bubble until the person clicks or scrolls, and browser Back returning. A line about a
// whole list opens that list's page with nothing outlined; a source with no page to open (the tax rates) has no chip.
// The hover card says where the chip goes. scenarios/assist_answer_sources.json answers in three lines: Ruth Okoro's
// November request (records.get), the last three pay runs (payroll.list_runs) and the rates (tax.get_rates). 1440 by
// 900 only.
import type { Locator, Page } from "@playwright/test";
import { expect, openApp, openWorkLine, test, TID } from "./fixtures";
import { CHAT_TURN_TID as CT, type AnswerSource } from "../packages/contracts/src/ext/chat-turn";
import { ASSIST_TID as A } from "../packages/contracts/src/ext/assist";

const QUESTION = "What waits on Ruth's November request, the recent pay runs and our tax rates?";
const panel = (page: Page): Locator => page.locator("[data-agent-panel]");
const lastTurn = (page: Page): Locator => panel(page).locator("article").last();
/** The agent's ring (the tour's ring geometry inside it) sits around the element: its box holds the element's centre. */
async function ringed(page: Page, target: Locator): Promise<void> {
  const ring = page.locator("[data-agent-ring] [data-tour-ring]");
  await expect(ring).toBeVisible();
  await expect.poll(async () => {
    const r = await ring.boundingBox(), t = await target.boundingBox();
    if (!r || !t) return false;
    const cx = t.x + t.width / 2, cy = t.y + t.height / 2;
    return cx >= r.x && cx <= r.x + r.width && cy >= r.y && cy <= r.y + r.height;
  }, { message: "the ring is around the target" }).toBe(true);
}

test.describe("answer sources", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => { try { localStorage.setItem("weft.agentOpen", "1"); } catch { /* storage blocked */ } });
  });

  test("a chip goes to its source in this tab with the thing ringed, the ring goes on a click or a scroll, and Back returns", async ({ page, weft }) => {
    await openApp(page, "/app");
    const composer = page.getByTestId(TID.agentComposer);
    await expect(composer).toBeVisible();
    const accepted = page.waitForResponse((r) => r.request().method() === "POST" && /\/api\/v1\/agent\/runs$/.test(new URL(r.url()).pathname)).then(async (r) => (await r.json()) as { runId: string; threadId: string });
    await composer.fill(QUESTION);
    await composer.press("Enter");
    const { runId, threadId } = await accepted;
    const turn = lastTurn(page);
    await expect(turn.getByTestId(TID.agentStatus)).toHaveAttribute("data-status", "done", { timeout: 20_000 });
    const answer = turn.getByTestId(TID.agentAnswer);
    await expect(answer).toContainText("waits for a decision");
    const chips = answer.getByTestId("agent-answer-cite");

    await test.step("each line's chip names what the line is about; the rates have no page to open, so no chip", async () => {
      await expect(chips).toHaveCount(2);
      await expect(chips.nth(0)).toHaveText("Ruth Okoro's time off");
      await expect(chips.nth(0)).toHaveAttribute("href", "/app/time-off?request=tor_0003");
      await expect(chips.nth(1)).toHaveText("3 pay runs");
      await expect(chips.nth(1)).toHaveAttribute("href", "/app/payroll");
      // The rates line reads as plain text, with no space left where its citation was.
      await expect(answer).toContainText("The employer tax rates in effect are the ones on file.");
      // The run page stays reachable from the work line, never from a chip.
      await expect(answer.locator('a[href^="/app/runs/"]')).toHaveCount(0);
      await openWorkLine(turn);
      await expect(turn.getByTestId(CT.workRun)).toHaveAttribute("href", `/app/runs/${runId}`);
      await turn.getByTestId(CT.workLine).click();
      // Code built the targets on the server, from the run's own steps.
      const t = await weft.get<{ sources: AnswerSource[] }>(`/v1/agent/runs/${runId}/trace`);
      expect(t.sources.map((s) => [s.nth, s.route, s.outline])).toEqual([
        [0, "/app/time-off?request=tor_0003", { kind: "record", id: "tor_0003" }],
        [0, "/app/payroll", null],
      ]);
    });

    await test.step("the hover card says where the chip goes, and its Open link goes there too", async () => {
      await chips.nth(0).hover();
      const card = page.getByTestId(CT.citeCard);
      await expect(card).toBeVisible();
      await expect(card.getByTestId(CT.citeWhere)).toHaveText("Opens Time Off at this request");
      await expect(card.getByRole("link", { name: "Open" })).toHaveAttribute("href", "/app/time-off?request=tor_0003");
      await page.mouse.move(2, 2);
      await expect(card).toHaveCount(0);
    });

    await test.step("pressed, it opens the request in this tab with its row ringed in the agent red-orange, with no arrow and no label", async () => {
      const tabs = page.context().pages().length;
      await chips.nth(0).click();
      await expect(page).toHaveURL(/\/app\/time-off\?request=tor_0003$/);
      expect(page.context().pages(), "the same tab").toHaveLength(tabs);
      await ringed(page, page.locator('main [data-entity-id="tor_0003"]').first());
      await expect(page.getByTestId(A.ring)).toHaveAttribute("data-label", "Ruth Okoro's time off");
      // Said to a screen reader by the ring's own status region (no card is open).
      await expect(page.getByTestId(A.ring).getByRole("status")).toHaveText("Ruth Okoro's time off");
      await expect(page.locator("[data-agent-ring] [data-tour-ring]")).toHaveCSS("border-top-color", "rgb(229, 77, 46)");
      await expect(page.locator(".weft-assist-pointer, .weft-assist-bubble"), "no arrow and no label bubble").toHaveCount(0);
      // The panel stays open on the conversation.
      await expect(lastTurn(page).getByTestId(TID.agentAnswer)).toContainText("waits for a decision");
    });

    await test.step("the ring stays until the person clicks", async () => {
      await page.waitForTimeout(1_500);
      await expect(page.getByTestId(A.ring)).toHaveCount(1);
      await page.locator("main h1").first().click();
      await expect(page.getByTestId(A.ring)).toHaveCount(0);
    });

    await test.step("browser Back returns to the page the conversation was on", async () => {
      await page.goBack();
      await expect(page).toHaveURL(/\/app\/?$/);
      await expect(lastTurn(page).getByTestId(TID.agentAnswer)).toContainText("waits for a decision");
    });

    await test.step("pressed again, a scroll ends the ring", async () => {
      await chips.nth(0).click();
      await expect(page).toHaveURL(/\/app\/time-off\?request=tor_0003$/);
      await ringed(page, page.locator('main [data-entity-id="tor_0003"]').first());
      await page.mouse.move(400, 500);
      await page.mouse.wheel(0, 200);
      await expect(page.getByTestId(A.ring)).toHaveCount(0);
      await page.goBack();
      await expect(page).toHaveURL(/\/app\/?$/);
    });

    await test.step("a line about the whole list opens that list's page with nothing ringed", async () => {
      await chips.nth(1).hover();
      await expect(page.getByTestId(CT.citeWhere)).toHaveText("Opens Payroll");
      await chips.nth(1).click();
      await expect(page).toHaveURL(/\/app\/payroll$/);
      await page.waitForTimeout(800);
      await expect(page.getByTestId(A.ring)).toHaveCount(0);
    });

    await test.step("on the Agent page the same chip leaves the page for the source, and Back returns to the conversation", async () => {
      await page.goto(`/app/agent?thread=${threadId}`);
      const chip = page.locator("main").getByTestId(TID.agentAnswer).getByTestId("agent-answer-cite").first();
      await expect(chip).toHaveText("Ruth Okoro's time off");
      await chip.click();
      await expect(page).toHaveURL(/\/app\/time-off\?request=tor_0003$/);
      await ringed(page, page.locator('main [data-entity-id="tor_0003"]').first());
      await page.goBack();
      await expect(page).toHaveURL(new RegExp(`/app/agent\\?thread=${threadId}`));
      await expect(page.locator("main").getByTestId(TID.agentAnswer)).toContainText("waits for a decision");
    });
  });
});
