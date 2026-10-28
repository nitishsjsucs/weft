// GP33. The action buttons under an agent answer are archived (Nitish 2026-10-27; apps/web/src/lib/answer-actions.ts):
// Show me <record>, Show me what happened, Show me in the Inbox and Show me the card, Take me there, the "Which one did
// you mean" choice buttons and the spoken or typed "show me that" that replays them, in the cursor's card, the agent
// panel and the Agent page. One switch keeps their code, off by default and on only while localStorage
// weft.flags.answerActions is "on" (the specs that test that code switch it on; there is no UI for it). With it off,
// as here: the card's action row is Copy and Read aloud, the panel and the Agent page keep Copy and Retry (and a task's
// Continue now and Stop task, an approval card's Approve and Deny), a question over a few candidates names them for
// the person to type or say, and "show me that" is a question like any other. Scripted provider; read back from the API.
import type { Locator, Page } from "@playwright/test";
import { eventually, expect, openApp, test, TID, type WeftApi } from "./fixtures";
import { ASSIST_TID as A } from "../packages/contracts/src/ext/assist";
import { AGENT_MODE_TID as AM } from "../packages/contracts/src/ext/agent-mode";
import { AGENT_PAGE_TID as P } from "../packages/contracts/src/ext/agent-page";
import { CHAT_TURN_TID as CT } from "../packages/contracts/src/ext/chat-turn";

const isAsk = (r: { method(): string; url(): string }) => r.method() === "POST" && /\/api\/v1\/agent\/runs$/.test(new URL(r.url()).pathname);
type Accepted = { runId: string; threadId: string; lane?: string };
const panel = (page: Page): Locator => page.locator("[data-agent-panel]");
const turnOf = (page: Page, runId: string): Locator => panel(page).locator(`article[data-turn-run~="${runId}"]`);
/** Every archived button an answer could carry. */
const ARCHIVED = [A.chip, A.place, A.choice, A.taskReplay];

/** Opens the composer with Ctrl or Cmd J and asks; returns the accepted run and the surface at the cursor. */
async function ask(page: Page, question: string): Promise<{ run: Accepted; card: Locator }> {
  const accepted = page.waitForResponse((r) => isAsk(r.request()));
  await page.keyboard.press("ControlOrMeta+KeyJ");
  const input = page.getByTestId(A.input);
  await expect(input).toBeFocused();
  await input.fill(question);
  await input.press("Enter");
  return { run: (await (await accepted).json()) as Accepted, card: page.getByTestId(A.popover) };
}

type Closing = { closing?: { chips: { id: string }[]; place?: { route: string } | null; choose?: { options: { id: string; label: string }[] } | null } | null; handoff?: { to: string | null } };
const traceOf = (weft: WeftApi, runId: string) => weft.get<Closing>(`/v1/agent/runs/${runId}/trace`);

test.describe("GP33 the archived answer actions, with the switch off (the default)", () => {
  test("no action buttons under an answer in the card, the panel or the Agent page; Copy, Read aloud and Retry stay", async ({ page, weft }) => {
    await openApp(page, "/app/payroll");
    expect(await page.evaluate(() => window.localStorage.getItem("weft.flags.answerActions")), "nothing switched it on").toBeNull();

    await test.step("a short answer at the cursor: the card's row is Copy and Read aloud, though the run names a place", async () => {
      const { run, card } = await ask(page, "Where is the audit log?");
      await expect(card.getByTestId(AM.summary)).toContainText("Every change is a row in the audit log");
      const row = card.getByTestId(AM.actions);
      await expect(row.getByRole("button")).toHaveCount(2);
      await expect(row.getByTestId(AM.copy)).toHaveAttribute("aria-label", "Copy");
      await expect(row.getByTestId(AM.readAloud)).toHaveAttribute("aria-label", "Read aloud");
      for (const id of ARCHIVED) await expect(card.getByTestId(id), id).toHaveCount(0);
      await expect(card.getByRole("button", { name: /Take me there|Show me/ })).toHaveCount(0);
      // Only the button is archived: the server still names the place on the run.
      expect((await traceOf(weft, run.runId)).closing?.place?.route).toBe("/app/audit");
      // The same turn in the panel: no Take me there either; Copy stays.
      const turn = turnOf(page, run.runId);
      await expect(turn.getByTestId(TID.agentAnswer)).toContainText("Every change is a row in the audit log");
      for (const id of ARCHIVED) await expect(turn.getByTestId(id), id).toHaveCount(0);
      await expect(turn.getByTestId(CT.copy)).toHaveCount(1);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId(A.popover)).toHaveCount(0);
    });

    let threadId = "";
    let chatId = "";
    await test.step("a hand-off whose answer names pay runs: it flies into the panel with no Show me buttons; Copy and Retry stay", async () => {
      const { run } = await ask(page, "Compare the last three pay runs and show me the outliers");
      threadId = run.threadId;
      chatId = await eventually(() => traceOf(weft, run.runId), (t) => t.handoff?.to ?? undefined, "the request is handed to the full agent");
      const turn = turnOf(page, chatId);
      await expect(turn.getByTestId(TID.agentAnswer)).toContainText("the open draft stands out");
      await expect(page.getByTestId(A.popover)).toHaveCount(0);
      expect((await traceOf(weft, chatId)).closing?.chips.length ?? 0, "the run still names records to show").toBeGreaterThan(0);
      for (const id of ARCHIVED) await expect(turn.getByTestId(id), id).toHaveCount(0);
      await expect(turn.getByRole("button", { name: /^Show me/ })).toHaveCount(0);
      await expect(turn.getByTestId(CT.copy)).toHaveCount(1);
      await expect(turn.getByTestId(CT.retry)).toHaveCount(1);
    });

    await test.step("the same conversation on the Agent page: its turns carry no action buttons either", async () => {
      await openApp(page, `/app/agent?thread=${threadId}`);
      const turn = page.locator(`[data-testid="${P.turn}"][data-run-id="${chatId}"]`);
      await expect(turn.getByTestId(TID.agentAnswer)).toContainText("the open draft stands out");
      for (const id of ARCHIVED) await expect(page.getByTestId(id), id).toHaveCount(0);
      await expect(page.getByRole("button", { name: /^Show me|Take me there/ })).toHaveCount(0);
      await expect(turn.getByTestId(CT.copy)).toHaveCount(1);
    });
  });

  test("a question over a few candidates names them in words, at the cursor and in the panel, with no choice buttons", async ({ page, weft }) => {
    await openApp(page, "/app/people");
    const { run, card } = await ask(page, "Open the account executive's record");
    const options = await eventually(() => traceOf(weft, run.runId), (t) => (t.closing?.choose?.options.length ? t.closing.choose.options : undefined), "the run asks which one");
    expect(options.length).toBeGreaterThan(1);
    // The answer stays in the card, and the line under it names the candidates (it once took the answer's place).
    await expect(card.getByTestId(AM.summary)).toContainText("Which one do you mean?");
    const named = card.getByTestId(AM.chooseLine);
    await expect(named).toContainText("Which one did you mean:");
    await expect(named).toContainText("Type or say it.");
    for (const o of options) await expect(named).toContainText(o.label);
    for (const id of ARCHIVED) await expect(card.getByTestId(id), id).toHaveCount(0);
    // In the panel the answer is followed by the line that names them, for the person to type or say one.
    const turn = turnOf(page, run.runId);
    const line = turn.getByTestId(AM.chooseLine);
    await expect(line).toContainText("Which one did you mean:");
    for (const o of options) await expect(line).toContainText(o.label);
    await expect(turn.getByTestId(A.choice)).toHaveCount(0);
    await expect(page).toHaveURL(/\/app\/people$/);
  });

  test("\"show me that\" after an answer that names a record is a question like any other: it is sent, and nothing plays without a run", async ({ page }) => {
    await openApp(page, "/app/audit");
    const { card } = await ask(page, "What is Lena Brooks's job title?");
    await expect(card.getByTestId(AM.summary)).toContainText("Lena Brooks is");
    await expect(card.getByTestId(A.chip)).toHaveCount(0);
    const sent = page.waitForRequest(isAsk);
    const reply = card.getByTestId(A.reply);
    await reply.fill("show me that");
    await reply.press("Enter");
    const body = (await sent).postDataJSON() as { text: string };
    expect(body.text, "the words are sent as a question").toBe("show me that");
  });
});
