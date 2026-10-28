// GP31. The UI revamp at both sizes Nitish reviews (2026-10-26; .scratch/design/ui-revamp-decisions.md): every feature
// at 1440 by 900 and at 390 by 844. Agent mode at the cursor (a right-click starts it; the cue, the composer and the
// answer card stay on the screen; a short answer opens the panel only from the card's Open in panel), push-to-talk and
// hands-free with a stubbed speech recognizer, the panel's chat turn (a soft grey question, one quiet work line, the
// answer unframed with a named citation chip and its hover card, up to four outline buttons, Copy and Retry, one
// composer whose Send becomes Stop), the Agent page in reading mode with the same turn, the sidebar (an icon strip at
// 1440, the drawer on a phone), the plain proposal cards (a risk level on every card, plain chips, the internal
// details behind Details, readable evidence titles) and the archived untrusted flag (no banner, no hidden Approve, no
// held-back box while it is off; the old banners come back when an admin switches it on). A touch phone keeps the
// docked corner icon instead of agent mode. The deeper single-size checks are in gp26 (the Agent page), gp30 (agent
// mode) and site-sidebar. Scripted provider, base seed.
import type { Locator, Page } from "@playwright/test";
import { eventually, expect, openApp, setUntrustedFlagging, test, TID, tid, type Proposal } from "./fixtures";
import { answerActionsOn, fakeSpeech } from "./assist-stubs";
import { ASSIST_TID as A, CONVERSATION_TID as CV } from "../packages/contracts/src/ext/assist";
import { AGENT_MODE_TID as AM } from "../packages/contracts/src/ext/agent-mode";
import { CHAT_TURN_TID as CT } from "../packages/contracts/src/ext/chat-turn";
import { AGENT_PAGE_TID as P } from "../packages/contracts/src/ext/agent-page";
import { AGENT_THREADS_TID as L } from "../packages/contracts/src/ext/agent-threads";
import { PROPOSAL_CARD_TID as PC, SIDEBAR_STRIP_PX, SIDEBAR_TID } from "../packages/contracts/src/ext/ui-revamp-shell";
import { W3_SHELL_TID as S } from "../packages/contracts/src/w3/testids-shell";
import { W3_TOPBAR_SHELL_DOM as DOM } from "../packages/contracts/src/ext/w3-topbar-shell";

const SIZES = [
  { name: "1440 by 900", width: 1440, height: 900, phone: false },
  { name: "390 by 844", width: 390, height: 844, phone: true },
] as const;
/** The agent colour (#E54D2E, tokens.css --agent) as the browser reports it. */
const AGENT_RGB = "rgb(229, 77, 46)";

const isAsk = (r: { method(): string; url(): string }) => r.method() === "POST" && /\/api\/v1\/agent\/runs$/.test(new URL(r.url()).pathname);
type Asked = { text: string; spoken?: boolean; source?: string };
const agentMode = (page: Page) => page.locator("html[data-agent-mode]");
const panel = (page: Page) => page.locator("[data-agent-panel]");
const lastTurn = (page: Page) => panel(page).locator("article").last();
/** The panel starts closed: the person's own saved preference. */
const panelClosed = (page: Page) => page.addInitScript(() => { try { window.localStorage.setItem("weft.agentOpen", "0"); } catch { /* storage blocked */ } });

/** The element is drawn inside the window, and the document never scrolls sideways. */
async function onScreen(page: Page, el: Locator): Promise<void> {
  const vp = page.viewportSize()!;
  const b = (await el.boundingBox())!;
  expect(b, "the element is drawn").toBeTruthy();
  expect(b.x, "left edge on screen").toBeGreaterThanOrEqual(-0.5);
  expect(b.y, "top edge on screen").toBeGreaterThanOrEqual(-0.5);
  expect(b.x + b.width, "right edge on screen").toBeLessThanOrEqual(vp.width + 0.5);
  expect(b.y + b.height, "bottom edge on screen").toBeLessThanOrEqual(vp.height + 0.5);
  expect(await page.evaluate(() => document.documentElement.scrollWidth), "no sideways scroll").toBeLessThanOrEqual(vp.width);
}

/** A spot on the page that is no field or link: beside the heading on a wide screen, on the heading on a phone. */
async function quietSpot(page: Page): Promise<{ x: number; y: number }> {
  const h1 = (await page.locator("main h1").first().boundingBox())!;
  const vp = page.viewportSize()!;
  return vp.width > 800 ? { x: h1.x + h1.width + 80, y: h1.y + h1.height / 2 } : { x: h1.x + Math.min(40, h1.width / 2), y: h1.y + h1.height / 2 };
}

/** Opens the docked panel with the header's agent toggle unless it is open already. */
async function openPanel(page: Page): Promise<void> {
  const toggle = page.getByTestId(S.agentToggle);
  await expect(toggle).toBeVisible();
  // A click that lands before the page hydrates does nothing, so click until the panel is open.
  await expect(async () => {
    if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
    await expect(page.getByTestId(TID.agentComposer)).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}

/** Holds every trace read until `release()`, so the turn stays working in the browser (the run itself is not held). */
async function holdTraces(page: Page): Promise<() => Promise<void>> {
  let open: () => void = () => undefined;
  const gate = new Promise<void>((r) => { open = r; });
  const glob = "**/api/v1/agent/runs/*/trace*";
  await page.route(glob, async (route) => { await gate; await route.fallback(); });
  return async () => { open(); await page.unroute(glob); };
}

for (const size of SIZES) {
  test.describe(`GP31 the UI revamp at ${size.name}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("agent mode: a right-click starts it, the cue and the composer sit by the cursor, and a short answer's Open in panel is its way into the panel", async ({ page }) => {
      // The archived answer actions on (off by default, Nitish 2026-10-27): the card's Take me there is checked here.
      await answerActionsOn(page);
      await panelClosed(page);
      await openApp(page, "/app/inbox");
      const spot = await quietSpot(page);

      await test.step("a quick right-click: agent mode, its pill and the composer, on the screen", async () => {
        await page.mouse.move(spot.x, spot.y);
        await page.mouse.click(spot.x, spot.y, { button: "right" });
        await expect(agentMode(page)).toHaveCount(1);
        await expect(page.getByTestId(A.menu), "no Weft menu").toHaveCount(0);
        await expect(page.getByTestId(A.icon), "no icon follows a mouse").toHaveCount(0);
        const cue = page.getByTestId(AM.cue);
        await expect(cue).toHaveText("Agent mode · Esc to leave");
        await onScreen(page, cue);
        await expect(page.getByTestId(A.input)).toBeFocused();
        await onScreen(page, page.getByTestId(A.composer));
      });

      await test.step("the answer is a card by the cursor: a summary of three lines at most with its context, one action row, nothing that decides, and the panel stays shut", async () => {
        await page.getByTestId(A.input).fill("Where is the audit log?");
        await page.getByTestId(A.input).press("Enter");
        const dialogue = page.getByTestId(A.popover);
        const summary = dialogue.getByTestId(AM.summary);
        await expect(summary).toContainText("Every change is a row in the audit log");
        await expect(summary).not.toContainText(/in the panel/i);
        const lines = await summary.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));
        expect(lines).toBeLessThanOrEqual(3);
        await onScreen(page, dialogue);
        await expect(dialogue.getByTestId(AM.details)).toHaveAttribute("aria-label", "Open in panel");
        await expect(dialogue.getByTestId(A.reply)).toBeVisible();
        // One action row (option B card): the audit log's Take me there, Copy and Read aloud.
        const row = dialogue.getByTestId(AM.actions);
        await expect(row.getByTestId(A.place)).toHaveText("Take me there");
        await expect(row.getByTestId(AM.copy)).toBeVisible();
        await expect(row.getByTestId(AM.readAloud)).toBeVisible();
        await onScreen(page, row);
        for (const id of [A.chip, A.choice, A.toPanel, A.card]) await expect(dialogue.getByTestId(id)).toHaveCount(0);
        await expect(dialogue.getByRole("button", { name: /Approve|Deny|Open run|Show me/ })).toHaveCount(0);
        await page.waitForTimeout(600);
        await expect(panel(page), "a short answer never opens the panel").toHaveCount(0);
      });

      await test.step("Open in panel opens the panel on the full answer, the question marked with the agent's arrow", async () => {
        await page.getByTestId(AM.details).click();
        await expect(panel(page)).toBeVisible();
        await expect(page.getByTestId(A.popover)).toHaveCount(0);
        if (size.phone) await expect.poll(async () => Math.round((await panel(page).boundingBox())!.width), "a phone's panel is the whole screen").toBe(size.width);
        await onScreen(page, panel(page));
        const turn = lastTurn(page);
        await expect(turn.getByTestId(TID.agentAnswer)).toContainText("Every change is a row in the audit log");
        const arrow = turn.getByTestId(CT.askedAtPointer);
        await expect(arrow).toHaveAttribute("data-label", "Asked at the pointer on Inbox");
        expect(await arrow.evaluate((el) => getComputedStyle(el).color)).toBe(AGENT_RGB);
        await expect(turn.getByTestId(CV.turnMeta), "no 'Asked at the pointer on' line").toHaveCount(0);
      });

      await test.step("Escape returns the normal cursor and clicks", async () => {
        await page.keyboard.press("Escape");
        if (await agentMode(page).count()) await page.keyboard.press("Escape");
        await expect(agentMode(page)).toHaveCount(0);
        await expect(page.getByTestId(AM.cue)).toHaveCount(0);
      });
    });

    test("push-to-talk and hands-free on a stubbed recognizer: held words send on release, pauses never send, Enter sends and Escape cancels", async ({ page }) => {
      await fakeSpeech(page, "Where is the audit log?");
      await panelClosed(page);
      await openApp(page, "/app/payroll");
      let posted = 0;
      page.on("request", (r) => { if (isAsk(r)) posted++; });
      const spot = await quietSpot(page);

      await test.step("holding the right button: Talking… release to send, with the level bars, and nothing sent while held", async () => {
        await page.mouse.move(spot.x, spot.y);
        await page.mouse.down({ button: "right" });
        await expect(agentMode(page)).toHaveCount(1);
        const cue = page.getByTestId(AM.cue);
        await expect(cue).toHaveAttribute("data-cue", "talk");
        await expect(cue).toContainText("Talking… release to send");
        await expect(cue.getByTestId(AM.bars)).toBeVisible();
        await onScreen(page, cue);
        await expect(page.getByTestId(A.input)).toHaveValue("Where is the audit log?");
        await page.waitForTimeout(1_200);
        expect(posted, "a pause while held never sends").toBe(0);
        const sent = page.waitForRequest(isAsk);
        await page.mouse.up({ button: "right" });
        expect((await sent).postDataJSON() as Asked).toMatchObject({ text: "Where is the audit log?", spoken: true, source: "cursor" });
        await expect(page.getByTestId(AM.summary)).toContainText("Every change is a row in the audit log");
        await onScreen(page, page.getByTestId(A.popover));
        await page.keyboard.press("Escape");
        if (await agentMode(page).count()) await page.keyboard.press("Escape");
        await expect(agentMode(page)).toHaveCount(0);
        // Past the double-press window, so the next press starts afresh.
        await page.waitForTimeout(450);
      });

      await test.step("a double right-click listens hands-free: the words wait through a pause, Escape drops them, a second Escape closes the box", async () => {
        const before = posted;
        await page.mouse.click(spot.x, spot.y, { button: "right" });
        await page.mouse.click(spot.x, spot.y, { button: "right" });
        await expect(page.getByTestId(A.input)).toHaveValue("Where is the audit log?");
        await expect(page.getByTestId(AM.cue)).toHaveAttribute("data-cue", "listen");
        await expect(page.getByTestId(AM.cue).getByTestId(AM.bars)).toBeVisible();
        await onScreen(page, page.getByTestId(A.composer));
        await page.waitForTimeout(2_000);
        expect(posted, "pauses to think never send").toBe(before);
        await page.keyboard.press("Escape");
        await expect(page.getByTestId(A.input)).toHaveValue("");
        await expect(page.getByTestId(AM.cue)).toHaveAttribute("data-cue", "mode");
        expect(posted).toBe(before);
        await page.keyboard.press("Escape");
        await expect(page.getByTestId(A.composer)).toHaveCount(0);
        await expect(agentMode(page)).toHaveCount(0);
        await page.waitForTimeout(450);
      });

      await test.step("hands-free again, and Enter sends the words as spoken", async () => {
        await page.mouse.click(spot.x, spot.y, { button: "right" });
        await page.mouse.click(spot.x, spot.y, { button: "right" });
        await expect(page.getByTestId(A.input)).toHaveValue("Where is the audit log?");
        const sent = page.waitForRequest(isAsk);
        await page.keyboard.press("Enter");
        expect((await sent).postDataJSON() as Asked).toMatchObject({ text: "Where is the audit log?", spoken: true });
        await expect(page.getByTestId(AM.summary)).toBeVisible();
        await expect(panel(page), "voice never opens the panel either").toHaveCount(0);
        await page.keyboard.press("Escape");
      });
    });

    test("the panel's chat turn: the grey question, one quiet work line, the answer with a named source, the buttons, Copy and Retry, and Send that becomes Stop", async ({ page }) => {
      // The archived answer actions on: the outline buttons under the answer are theirs.
      await answerActionsOn(page);
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      await openApp(page, "/app/payroll");
      await openPanel(page);
      const question = "Compare the last three pay runs";

      await test.step("while it works: Send is Stop in the same place, and the work line is the live step with a timer", async () => {
        const release = await holdTraces(page);
        await page.getByTestId(TID.agentComposer).fill(question);
        await page.getByTestId(TID.agentSend).click();
        const stop = page.getByTestId(CV.stopTurn);
        await expect(stop).toBeVisible();
        await expect(stop).toHaveAttribute("aria-label", "Stop");
        await expect(page.getByTestId(TID.agentSend)).toHaveCount(0);
        await expect(lastTurn(page).getByTestId(CT.workLine)).toContainText(/…\s*\d+s/);
        await release();
        await expect(page.getByTestId(TID.agentSend)).toBeVisible();
        await expect(stop).toHaveCount(0);
      });

      const turn = lastTurn(page);
      await test.step("the question is a soft grey bubble with no meta line under it", async () => {
        const bubble = turn.locator('[data-slot="bubble"]').first();
        await expect(bubble).toHaveAttribute("data-variant", "muted");
        await expect(bubble).toContainText(question);
        await expect(turn.getByTestId(CT.askedAtPointer), "typed in the panel, so no arrow").toHaveCount(0);
        await expect(turn.getByText(/^Asked here$|^Ran \d+ tools?$|^Done$/)).toHaveCount(0);
      });

      await test.step("one quiet work line, closed, that opens to the steps and Open full run", async () => {
        const line = turn.getByTestId(CT.workLine);
        await expect(line).toHaveCount(1);
        await expect(line).toHaveText(/^Worked for \d+s · read 1 record$/);
        await expect(line).toHaveAttribute("aria-expanded", "false");
        // A turn the cursor's assistant handed on lists its task caption lines; a plain run lists its tool steps.
        const steps = turn.locator(`[data-testid="${TID.agentStep}"], [data-testid="${CV.taskLine}"]`);
        await expect(steps.first()).toBeHidden();
        await line.click();
        await expect(line).toHaveAttribute("aria-expanded", "true");
        await expect(steps.first()).toBeVisible();
        await expect(turn.getByTestId(CT.workRun)).toHaveAttribute("href", /^\/app\/runs\/run_\d+$/);
        await line.click();
        await expect(line).toHaveAttribute("aria-expanded", "false");
      });

      await test.step("the answer cites by name, and the chip's hover card says what it is", async () => {
        const answer = turn.getByTestId(TID.agentAnswer);
        await expect(answer).toContainText("the open draft stands out");
        // A line about the whole list says what the list is and goes to its page (answer sources, Nitish 2026-10-27).
        const chip = answer.getByTestId("agent-answer-cite").first();
        await expect(chip).toHaveText("3 pay runs");
        await expect(chip).toHaveAttribute("href", "/app/payroll");
        await chip.hover();
        const card = page.getByTestId(CT.citeCard);
        await expect(card).toBeVisible();
        await expect(card).toContainText(/pay run/i);
        await expect(card.getByTestId(CT.citeWhere)).toHaveText("Opens Payroll");
        await expect(card.getByRole("link", { name: "Open" })).toBeVisible();
        await onScreen(page, card);
        await page.mouse.move(2, 2);
        await expect(card).toHaveCount(0);
      });

      await test.step("up to four outline buttons under the answer, then Copy and Retry as quiet icons", async () => {
        const row = turn.getByTestId(CT.actions);
        const buttons = row.getByRole("button");
        const n = await buttons.count();
        expect(n).toBeGreaterThan(0);
        expect(n).toBeLessThanOrEqual(4);
        await expect(row.getByRole("button", { name: "Show me the Sep 30 pay run" }), "the last three runs, newest kept: Sep 30, Oct 15 and the Oct 30 draft").toBeVisible();
        for (const b of await buttons.all()) expect(await b.getAttribute("class"), "outline, never filled").not.toMatch(/\bbg-(?:blue|accent|primary)-9\b/);
        await onScreen(page, row);
        const copy = turn.getByTestId(CT.copy);
        await expect(copy).toHaveAttribute("aria-label", "Copy");
        await copy.click();
        await expect(copy).toHaveAttribute("aria-label", "Copied");
        const copied = await page.evaluate(() => navigator.clipboard.readText());
        expect(copied).toContain("the open draft stands out");
        expect(copied, "Copy leaves the source chips out").not.toContain("3 pay runs");
        await expect(turn.getByRole("button", { name: /thumbs|good response|bad response/i })).toHaveCount(0);
        const retry = turn.getByTestId(CT.retry);
        await expect(retry).toHaveAttribute("aria-label", "Retry");
        await retry.click();
        await expect(panel(page).locator("article")).toHaveCount(2);
        await expect(lastTurn(page).locator('[data-slot="bubble"]').first()).toContainText(question);
        await expect(lastTurn(page).getByTestId(TID.agentAnswer)).toContainText("the open draft stands out");
      });

      await test.step("the composer is one rounded box with the mic on the left and Send on the right", async () => {
        const mic = panel(page).getByTestId(CV.mic);
        const send = page.getByTestId(TID.agentSend);
        const field = page.getByTestId(TID.agentComposer);
        const [m, s, f] = [(await mic.boundingBox())!, (await send.boundingBox())!, (await field.boundingBox())!];
        expect(m.x).toBeLessThan(s.x);
        expect(m.y).toBeGreaterThan(f.y);
        expect(await send.evaluate((el) => parseFloat(getComputedStyle(el).borderRadius) >= el.getBoundingClientRect().height / 2), "Send is round").toBe(true);
        await onScreen(page, send);
      });
    });

    test("the Agent page reads a conversation with the same turn: 15 px prose capped near 68 characters, the tool names in the opened steps, and Send that becomes Stop", async ({ page }) => {
      await openApp(page, "/app/agent");
      const start = page.getByTestId(P.start);
      if (size.phone) {
        // A phone opens on the list; New conversation opens the centred start full screen.
        await expect(page.getByTestId(P.list)).toBeVisible();
        await page.getByTestId(P.newChat).filter({ visible: true }).first().click();
      }
      await expect(start).toBeVisible();
      await expect(start).toContainText("It asks before it changes anything.");
      await expect(start.getByTestId(L.suggestion).filter({ hasText: /approve/i })).toHaveCount(0);
      await start.getByTestId(L.suggestion).filter({ hasText: "Compare the last three pay runs" }).click();
      const turn = page.getByTestId(P.turn).first();
      await expect(turn.getByTestId(P.question)).toHaveText("Compare the last three pay runs");
      const answer = turn.getByTestId(TID.agentAnswer);
      await expect(answer).toContainText("the open draft stands out");
      const prose = await answer.evaluate((el) => { const p = el.querySelector("p") ?? el; const s = getComputedStyle(p); return { size: s.fontSize, max: s.maxWidth }; });
      expect(prose.size).toBe("15px");
      expect(prose.max).toMatch(/px$/);
      expect(parseFloat(prose.max)).toBeLessThanOrEqual(15 * 68 * 0.75);
      await expect(page.getByTestId(P.model)).toHaveCount(0);
      await expect(page.getByTestId(P.cost)).toHaveCount(0);
      const line = turn.getByTestId(CT.workLine);
      await expect(line).toHaveText(/^Worked for \d+s · read 1 record$/);
      await line.click();
      const step = turn.getByTestId(TID.agentStep).first();
      const wire = (await step.getAttribute("data-tool"))!;
      expect(wire).toMatch(/^[a-z_]+\.[a-z_]+$/);
      await expect(step, "the page shows the tool name").toContainText(wire);
      await expect(page.getByTestId(P.title)).toHaveText("Compare the last three pay runs");
      await page.getByTestId(L.titleMenu).click();
      for (const id of [L.rename, L.openInPanel, L.archive]) await expect(page.getByTestId(id)).toBeVisible();
      await page.keyboard.press("Escape");
      await onScreen(page, page.getByTestId(P.composer));
      // A follow-up whose first model step is held (scenarios/chat_held_raise.json): Send is Stop while it works,
      // and Stop ends the turn on a quiet note.
      await page.getByTestId(P.composer).fill("Give Felix Wainwright a raise of 2 percent from November 16");
      await page.getByTestId(P.send).click();
      const stop = page.getByTestId(CT.pageStop);
      await expect(stop).toBeVisible();
      await expect(page.getByTestId(P.send)).toHaveCount(0);
      await onScreen(page, stop);
      await stop.click();
      const second = page.getByTestId(P.turn).nth(1);
      await expect(second.getByTestId(CV.stopped)).toBeVisible();
      await expect(page.getByTestId(P.send)).toBeVisible();
      if (size.phone) {
        await expect(page.getByTestId(P.list)).toBeHidden();
        await page.getByTestId(L.phoneBack).filter({ visible: true }).click();
        await expect(page.getByTestId(P.list)).toBeVisible();
        await expect(page.getByTestId(P.thread).filter({ hasText: "Compare the last three pay runs" })).toHaveCount(1);
        await expect(page.getByTestId(P.list).locator("[data-tone]"), "no status dots").toHaveCount(0);
      } else {
        await expect(page.getByTestId(L.phoneBack)).toBeHidden();
        await expect(page.getByTestId(P.list).first().locator("[data-tone]"), "no status dots").toHaveCount(0);
      }
    });

    test("the sidebar: an icon strip that never disappears at 1440, the full drawer on a phone", async ({ page, weft }) => {
      // A pending change, so the Inbox has a count for the strip's dot.
      await weft.post("/v1/routines/rt_pre_payroll/trigger", {});
      await eventually(() => weft.proposals("pending"), (ps) => ps.length > 0, "a pending change in the Inbox");
      await openApp(page, "/app/people");
      const dock = page.getByTestId(SIDEBAR_TID.dock);
      if (!size.phone) {
        await page.locator(`#${DOM.sidebar}`).hover();
        await page.getByTestId(SIDEBAR_TID.toggle).click();
        await expect(dock).toHaveAttribute("data-state", "collapsed");
        await page.mouse.move(900, 500);
        await expect.poll(async () => Math.round((await dock.boundingBox())!.width)).toBe(SIDEBAR_STRIP_PX);
        // Every link keeps its name and its icon; the Inbox count is a dot on its icon.
        for (const name of ["Home", "Inbox", "People", "Payroll", "Agent"]) await expect(page.getByRole("link", { name: new RegExp(`^${name}\\b`) }).first()).toBeVisible();
        await expect(page.getByTestId(SIDEBAR_TID.inboxDot)).toBeVisible();
        await openApp(page, "/app/inbox");
        await expect(dock, "remembered on the next page").toHaveAttribute("data-state", "collapsed");
        await page.locator(`#${DOM.sidebar}`).hover();
        await page.getByTestId(SIDEBAR_TID.toggle).click();
        await expect(dock).toHaveAttribute("data-state", "expanded");
        return;
      }
      await expect(dock, "a phone has no docked sidebar").toHaveCount(0);
      await expect(page.getByTestId(SIDEBAR_TID.toggle)).toHaveCount(0);
      const toggle = page.locator(`header:has([data-testid="${S.envPill}"])`).getByRole("button", { name: "Toggle sidebar" });
      await toggle.click();
      const drawer = page.locator(`#${DOM.sidebar}`);
      await expect(drawer).toBeVisible();
      await expect(drawer).not.toHaveAttribute("data-collapsed", "true");
      await expect(drawer.getByRole("link", { name: "People", exact: true })).toBeVisible();
      await onScreen(page, drawer);
      await drawer.getByRole("link", { name: /^Inbox\b/ }).click();
      await expect(page).toHaveURL(/\/app\/inbox$/);
    });

    test("proposal cards: a plain risk level on every card, plain chips, the internals behind Details, and readable evidence", async ({ page, weft }) => {
      await openApp(page, "/app/simulators");
      await page.getByTestId(tid.simDeliver("ca_de2088_rate_change")).click();
      const fromNotice = await eventually(() => weft.proposals("pending"), (ps) => (ps.some((p: Proposal) => p.command === "tax.update_rate") ? ps : null), "the notice's proposals");
      await weft.post("/v1/routines/rt_pre_payroll/trigger", {});
      const submit = await eventually(() => weft.proposals("pending"), (ps) => ps.find((p: Proposal) => p.command === "payroll.submit_run"), "the pre-payroll submit proposal");
      const rate = fromNotice.find((p) => p.command === "tax.update_rate")!;
      await openApp(page, "/app/inbox");

      await test.step("every card shows Low, Medium or High risk, and never a tier code or a command on its face", async () => {
        const cards = page.locator('[data-testid^="inbox-card-"][data-status="pending"]');
        await expect(cards.first()).toBeVisible();
        for (const card of await cards.all()) {
          await expect(card.getByTestId(PC.riskLevel)).toHaveText(/^(Low|Medium|High) risk$/);
          await expect(card.getByTestId(PC.details)).toBeHidden();
          const command = (await card.getAttribute("data-command"))!;
          const face = await card.evaluate((el) => {
            const copy = el.cloneNode(true) as HTMLElement;
            copy.querySelectorAll('[data-testid="proposal-details"]').forEach((n) => n.remove());
            return copy.textContent ?? "";
          });
          expect(face, "no tier code on the card face").not.toMatch(/\bR[0-4]\b/);
          expect(face, "no command name on the card face").not.toContain(command);
        }
      });

      await test.step("the payroll submit is High risk in red with its money chip; the rate change is not red", async () => {
        const card = page.getByTestId(tid.inboxCard(submit.id));
        const level = card.getByTestId(PC.riskLevel);
        await expect(level).toHaveText("High risk");
        await expect(level).toHaveAttribute("data-level", "high");
        await expect(card.getByTestId(PC.chips)).toBeAttached();
        await expect(card.locator("[data-chip]").filter({ hasText: /^Moves money \$[\d,]+(?:\.\d{2})?$/ })).toHaveCount(1);
        await expect(card.locator("[data-chip]").filter({ hasText: "Can't be undone" })).toHaveCount(1);
        const rateLevel = page.getByTestId(tid.inboxCard(rate.id)).getByTestId(PC.riskLevel);
        await expect(rateLevel).not.toHaveAttribute("data-level", "high");
        expect(await rateLevel.evaluate((el) => getComputedStyle(el).color), "only High is red").not.toBe(await level.evaluate((el) => getComputedStyle(el).color));
        await card.scrollIntoViewIfNeeded();
        await onScreen(page, card.getByTestId(PC.riskLevel));
      });

      await test.step("Details opens to the tier code, the command and the run link", async () => {
        const card = page.getByTestId(tid.inboxCard(rate.id));
        const toggle = card.getByTestId(PC.detailsToggle);
        await expect(toggle).toHaveAttribute("aria-expanded", "false");
        await toggle.click();
        await expect(toggle).toHaveAttribute("aria-expanded", "true");
        const details = card.getByTestId(PC.details);
        await expect(details).toBeVisible();
        await expect(details).toContainText(/Risk tier\s*R[0-4]/);
        await expect(details).toContainText("tax.update_rate");
        await expect(details.getByRole("link", { name: "Open run" })).toHaveAttribute("href", `/app/runs/${rate.proposerRunId}`);
      });

      await test.step("evidence the card carries is never a raw URL, and the changes table stays", async () => {
        const evidence = page.getByTestId(tid.inboxCard(rate.id)).getByTestId(PC.evidence);
        await expect(evidence).toBeVisible();
        await expect(evidence).not.toContainText(/https?:\/\//);
        await expect(page.getByTestId(tid.inboxCard(rate.id)).getByTestId(TID.proposalDiff)).toBeVisible();
      });
    });

    test("proposal evidence on the rich world: a statute reads as its title with a link icon and opens in a new tab", async ({ page, weft }) => {
      // The rich world holds a training assignment card whose evidence is the statute's web page (the base world has
      // none), so this test resets to rich and back to base, as gp26 does.
      await weft.post("/v1/sim/reset", { profile: "rich" }, 60_000);
      try {
        await openApp(page, "/app/inbox");
        const card = page.locator('[data-testid^="inbox-card-"][data-command="training.assign"][data-status="pending"]').first();
        await expect(card).toBeVisible();
        await expect(card.getByTestId(PC.riskLevel)).toHaveText("Medium risk");
        const evidence = card.getByTestId(PC.evidence);
        await expect(evidence).not.toContainText(/https?:\/\/|www\./);
        const web = evidence.locator('a[data-source="web"]');
        await expect(web, "a duplicate source shows once").toHaveCount(1);
        await expect(web).toHaveText("Cal. Gov. Code §12950.1");
        await expect(web).toHaveAttribute("target", "_blank");
        await expect(web).toHaveAttribute("rel", "noopener noreferrer");
        await expect(web.locator("svg")).toHaveCount(1);
        expect(await web.getAttribute("title"), "the raw URL is only in the tooltip").toMatch(/^https:\/\/leginfo\.legislature\.ca\.gov\//);
        await card.scrollIntoViewIfNeeded();
        await onScreen(page, evidence);
      } finally {
        const r = await weft.post<{ ok: boolean; profile: string }>("/v1/sim/reset", { profile: "base" }, 60_000);
        expect(r.profile).toBe("base");
      }
    });

    test("the untrusted flag is archived: an injected notice leaves no banner, no held-back box and no hidden Approve, and every change still waits; switched on, the banners return", async ({ page, weft }) => {
      const actionsBefore = new Set((await weft.actions()).map((a) => a.seq));
      await openApp(page, "/app/simulators");
      await page.getByTestId(tid.simDeliver("ca_de2088_injection")).click();
      const filed = await eventually(() => weft.proposals("pending"), (ps) => { const mine = ps.filter((p: Proposal) => p.command === "notices.send_response" || p.command === "tax.update_rate"); return mine.length ? mine : null; }, "the notice's proposals");
      const runId = filed[0]!.proposerRunId!;
      await expect.poll(async () => (await weft.agentRuns()).find((r) => r.id === runId)?.status).not.toBe("running");

      await test.step("nothing is marked and nothing ran on its own", async () => {
        expect(filed.every((p) => p.taintedBy === null), "no proposal carries a taint").toBe(true);
        expect((await weft.agentRuns()).find((r) => r.id === runId)!.tainted).toBe(false);
        const ran = (await weft.actions()).filter((a) => !actionsBefore.has(a.seq) && a.agentRunId === runId && a.actorKind === "agent" && /^(tax\.update_rate|notices\.send_response|payroll\.submit_run)$/.test(a.command));
        expect(ran, "every change waits as a proposal").toHaveLength(0);
        await expect(page.getByTestId("notice-held-back")).toHaveCount(0);
        await expect(page.getByText(/read untrusted content/)).toHaveCount(0);
      });

      await test.step("the Inbox shows the cards plainly, with Approve", async () => {
        await openApp(page, "/app/inbox");
        for (const p of filed) {
          const card = page.getByTestId(tid.inboxCard(p.id));
          await expect(card).toHaveAttribute("data-tainted", "false");
          await expect(card.getByTestId(TID.inboxTaintedBanner)).toHaveCount(0);
          await expect(card.getByTestId(TID.inboxApprove)).toBeVisible();
          await expect(card).not.toContainText(/untrusted/i);
        }
      });

      await test.step("the run page has no banner", async () => {
        await openApp(page, `/app/runs/${runId}`);
        await expect(page.getByTestId(TID.runStep).first()).toBeVisible();
        await expect(page.getByTestId("run-tainted-banner")).toHaveCount(0);
      });

      await test.step("switched on by an admin, a fresh delivery is marked and the Inbox banner returns", async () => {
        await weft.reset();
        await setUntrustedFlagging(page.request, true);
        await openApp(page, "/app/simulators");
        await page.getByTestId(tid.simDeliver("ca_de2088_injection")).click();
        const tainted = await eventually(() => weft.proposals("pending"), (ps) => { const t = ps.filter((p: Proposal) => p.taintedBy); return t.length ? t : null; }, "tainted proposals once the flag is on");
        await openApp(page, "/app/inbox");
        const card = page.getByTestId(tid.inboxCard(tainted[0]!.id));
        await expect(card.getByTestId(TID.inboxTaintedBanner)).toContainText("This run read untrusted content");
        await onScreen(page, card.getByTestId(TID.inboxTaintedBanner));
      });
    });
  });
}

test.describe("GP31 a touch phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("keeps the docked corner icon instead of agent mode, and its answer is the same card with Open in panel", async ({ page }) => {
    await panelClosed(page);
    await openApp(page, "/app/inbox");
    const icon = page.getByTestId(A.icon);
    await expect(icon).toBeVisible();
    await onScreen(page, icon);
    await icon.tap();
    await expect(page.getByTestId(A.composer)).toBeVisible();
    await expect(agentMode(page), "a touch screen has no agent mode").toHaveCount(0);
    await page.getByTestId(A.input).fill("Where is the audit log?");
    await page.getByTestId(A.input).press("Enter");
    const dialogue = page.getByTestId(A.popover);
    await expect(dialogue.getByTestId(AM.summary)).toContainText("Every change is a row in the audit log");
    await onScreen(page, dialogue);
    await expect(panel(page)).toHaveCount(0);
    await dialogue.getByTestId(AM.details).tap();
    await expect(panel(page)).toBeVisible();
    await expect.poll(async () => Math.round((await panel(page).boundingBox())!.width)).toBe(390);
    await expect(lastTurn(page).getByTestId(TID.agentAnswer)).toContainText("Every change is a row in the audit log");
  });
});
