// GP27. The cursor assistant (research/cursor-assistant.md; SPEC 9.12; packages/contracts/src/ext/assist.ts), the quick
// way into the conversation the docked Weft agent panel holds. Inside the app shell a quick right-click starts agent
// mode with the composer about the thing under the pointer, and a double right-click listens hands-free until a second
// one sends (speech recognition is replaced here by a fake that hears a fixed transcript; gp30 covers agent mode
// itself); Ctrl or Cmd J opens the composer. Each question is an assist run on the scripted provider, or the instant
// resolver with no model at all. A short answer is a card at the pointer (option B): the conversation's title with
// Open in panel, the question, its summary, one action row (Copy and Read aloud) and a follow-up field; the full
// answer and every other button are the panel's. The action buttons under an answer (Show me, Take me there, the
// choices) are archived behind a switch that is off by default (Nitish 2026-10-27): the tests of their code switch it
// on (answerActionsOn). A long answer, a hand-off or a task keeps the pointer's status pill working and then flies
// it into the panel, which opens on the answer. Nothing moves the page unless the
// request asked to be shown ("show me", "open", "walk me through") or the person presses a button:
// "where" rings what is on this page and otherwise answers in words with "Take me there". The spec checks pointing in place, show through typed
// intents and through a row, the refusal to approve, the deep link a show lands on, a handoff and a change held in
// the panel (its cards, Show me in the Inbox, the task dot, Stop task), a choice, a walkthrough asked for (and the
// same steps in words when it was not), view state kept in the link (tabs, the Time Off calendar's department and
// month), an offer row tagged as its offer, the hidden-icon setting, a browser without a speech service (live
// recognition fails with "network", so a clip goes to the local transcription route), spoken answers by the local
// speak route first when health says the API speaks (the route stubbed), and the phone layout. Every
// check that matters for safety reads the API back: the assistant never decides, submits or changes anything.
import type { Locator, Page } from "@playwright/test";
import { eventually, expect, openApp, openWorkLine, SEED, setUntrustedFlagging, test, TID, tid, type WeftApi } from "./fixtures";
import { CHAT_TURN_TID as TURN } from "../packages/contracts/src/ext/chat-turn";
import { ASSIST_TID as A, CONVERSATION_TID as CT } from "../packages/contracts/src/ext/assist";
import { AGENT_MODE_TID as AM } from "../packages/contracts/src/ext/agent-mode";
import { AGENT_PAGE_TID } from "../packages/contracts/src/ext/agent-page";
import { W3_TOPBAR_SHELL_DOM as DOM } from "../packages/contracts/src/ext/w3-topbar-shell";
import { W3_SHELL_TID as S } from "../packages/contracts/src/w3/testids-shell";
import { W2_BENEFITS_TID, W2_OFFBOARDING_TID, W2_ONBOARDING_TID, W3_CHAT_TID, W3_SETTINGS, W3_SHELL_TID, W3_TIMEOFF_TID } from "../packages/contracts/src/index";
import { silentMp3 } from "../packages/cf-extras/src/mp3";
import { answerActionsOn, fakeVoiceOut } from "./assist-stubs";

/**
 * A stand-in for the browser's speech recognition: it hears `window.__assistHeard` (partial words, then the whole) and
 * keeps listening until the page stops it (Weft's own end of turn, or the person's send in agent mode).
 */
async function fakeSpeech(page: Page, heard: string): Promise<void> {
  await page.addInitScript((words: string) => {
    const w = window as unknown as Record<string, unknown>;
    w.__assistHeard = words;
    class FakeRecognition {
      lang = "en-US"; interimResults = true; continuous = false; maxAlternatives = 1;
      onresult: ((e: unknown) => void) | null = null;
      onerror: ((e: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      private live = true;
      start() {
        const text = String(w.__assistHeard ?? "");
        const half = text.split(" ").slice(0, 3).join(" ");
        const result = (t: string, isFinal: boolean) => Object.assign([{ transcript: t }], { isFinal });
        setTimeout(() => { if (this.live) this.onresult?.({ resultIndex: 0, results: [result(half, false)] }); }, 150);
        setTimeout(() => { if (this.live) this.onresult?.({ resultIndex: 0, results: [result(text, true)] }); }, 350);
      }
      stop() { if (this.live) { this.live = false; this.onend?.(); } }
      abort() { this.live = false; }
    }
    w.SpeechRecognition = FakeRecognition;
    w.webkitSpeechRecognition = FakeRecognition;
    // Live captions stay off (no AudioWorklet), so voice in is this stand-in and no model is downloaded.
    delete w.AudioWorkletNode;
  }, heard);
}

/** The tour's ring (the assistant reuses it) sits around the element: its box holds the element's centre. */
async function ringed(page: Page, target: Locator): Promise<void> {
  const ring = page.locator("[data-tour-ring]").last();
  await expect(ring).toBeVisible();
  await expect.poll(async () => {
    const r = await ring.boundingBox(), t = await target.boundingBox();
    if (!r || !t) return false;
    const cx = t.x + t.width / 2, cy = t.y + t.height / 2;
    return cx >= r.x && cx <= r.x + r.width && cy >= r.y && cy <= r.y + r.height;
  }, { message: "the ring is around the target" }).toBe(true);
}

/** Opens the composer with the hotkey and asks; returns the answer card. */
async function ask(page: Page, question: string): Promise<Locator> {
  await page.keyboard.press("ControlOrMeta+KeyJ");
  const input = page.getByTestId(A.input);
  await expect(input).toBeFocused();
  await input.fill(question);
  await input.press("Enter");
  const card = page.getByTestId(A.popover);
  await expect(card).toBeVisible();
  return card;
}

/** Asks about the record under the pointer: a right-click on it starts agent mode with the composer about it. */
async function askAbout(page: Page, target: Locator, question: string): Promise<Locator> {
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + Math.min(40, box.width / 2), box.y + box.height / 2);
  await page.mouse.click(box.x + Math.min(40, box.width / 2), box.y + box.height / 2, { button: "right" });
  await expect(page.getByTestId(A.composer)).toContainText("About:");
  const input = page.getByTestId(A.input);
  await input.fill(question);
  await input.press("Enter");
  const card = page.getByTestId(A.popover);
  await expect(card).toBeVisible();
  return card;
}

/** Closes whatever the assistant has open, and leaves agent mode. */
async function dismiss(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(page.getByTestId(A.popover)).toHaveCount(0);
  await expect(page.locator("html[data-agent-mode]")).toHaveCount(0);
}

/** The docked Weft agent panel (the right column at 1440 px; it is open by default). */
const panel = (page: Page): Locator => page.locator("[data-agent-panel]");
/** The panel's latest turn (an article with the question as its heading). */
const lastTurn = (page: Page): Locator => panel(page).locator("article").last();
/** The run feed of one run in the panel. */
const feedOf = (page: Page, runId: string): Locator => panel(page).locator(`[data-tour="agent-run"][data-run-id="${runId}"]`);

/**
 * The answer at the pointer (option B): the header's title with Open in panel, its summary, one action row (at most one
 * Show me chip or Take me there, then Copy and Read aloud) and a follow-up field; no choices, approval cards or voice
 * switches.
 */
async function dialogue(page: Page): Promise<Locator> {
  const card = page.getByTestId(A.popover);
  await expect(card.getByTestId(AM.summary)).toBeVisible();
  await expect(card.getByTestId(AM.cardTitle)).not.toBeEmpty();
  await expect(card.getByTestId(AM.details)).toHaveAttribute("aria-label", "Open in panel");
  await expect(card.getByTestId(A.reply)).toHaveAttribute("placeholder", "Ask a follow-up...");
  const row = card.getByTestId(AM.actions);
  await expect(row.getByTestId(AM.copy)).toHaveAttribute("aria-label", "Copy");
  await expect(row.getByTestId(AM.readAloud)).toHaveAttribute("aria-label", "Read aloud");
  expect((await row.getByTestId(A.chip).count()) + (await row.getByTestId(A.place).count()), "one Show me or Take me there at most").toBeLessThanOrEqual(1);
  for (const id of [A.choice, A.toPanel, A.card, A.voiceOut, A.keepListening, A.continues]) await expect(card.getByTestId(id)).toHaveCount(0);
  return card;
}

/**
 * An answer that cannot live in the card (a long one, a tainted one, a hand-off's) is the panel's (Nitish 2026-10-27):
 * the pointer's pill works until it is in, then flies into the panel, which opens on it; it is never shown in the card.
 */
async function answerInPanel(page: Page): Promise<Locator> {
  const answer = lastTurn(page).getByTestId(TID.agentAnswer);
  await expect(answer).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId(A.popover), "the pill flew into the panel: nothing is left at the pointer").toHaveCount(0);
  await expect(panel(page)).toBeVisible();
  return answer;
}

/** The next POST /v1/agent/runs this page makes, with its accepted body. */
const acceptedRun = (page: Page) => page.waitForResponse((r) => r.request().method() === "POST" && /\/api\/v1\/agent\/runs$/.test(new URL(r.url()).pathname))
  .then(async (r) => (await r.json()) as { runId: string; threadId: string; lane?: string; show?: string });

/** Ruth's vacation as a pending time_off.decide proposal: the time-off review routine files it for Ruth's approver. */
async function ruthsTimeOffProposal(weft: WeftApi): Promise<string> {
  await weft.post("/v1/routines/rt_time_off_requests/trigger", {});
  const p = await eventually(() => weft.proposals("pending"), (ps) => ps.find((x) => x.command === "time_off.decide"), "the time-off review files Ruth's decision");
  return p.id;
}

async function setCanPropose(page: Page, on: boolean): Promise<void> {
  const res = await page.request.put("/api/v1/settings/agent", { data: { chatCanPropose: on }, headers: { "x-weft-principal": "usr_dana" } });
  expect(res.ok(), `PUT /v1/settings/agent (${W3_SETTINGS.chatCanPropose})`).toBe(true);
}

type Asked = { id: string; asked?: { source: string | null; spoken: boolean; route: string | null; page: string | null } | null };

test.describe("GP27 the cursor assistant", () => {
  test("wakes by right-click, rings the Inbox's time-off approval in place, and refuses to approve it", async ({ page, weft }) => {
    const prp = await ruthsTimeOffProposal(weft);
    await fakeSpeech(page, "Where do I approve Ruth's time off?");
    await openApp(page, "/app/inbox");
    const card = page.getByTestId(tid.inboxCard(prp));
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute("data-command", "time_off.decide");
    const heading = page.locator("main h1").first();
    const hb = (await heading.boundingBox())!;
    const spot = { x: hb.x + hb.width + 80, y: hb.y + hb.height / 2 };

    await test.step("a single right-click starts agent mode at once instead of the browser's menu; Escape leaves it", async () => {
      await page.mouse.move(spot.x, spot.y);
      await page.mouse.click(spot.x, spot.y, { button: "right" });
      await expect(page.locator("html[data-agent-mode]")).toHaveCount(1);
      await expect(page.getByTestId(A.composer)).toBeVisible();
      await expect(page.getByTestId(A.input)).toBeFocused();
      // No Weft menu any more, and no icon follows the pointer.
      await expect(page.getByTestId(A.menu)).toHaveCount(0);
      await expect(page.getByTestId(A.icon)).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId(A.composer)).toHaveCount(0);
      await expect(page.locator("html[data-agent-mode]")).toHaveCount(0);
      // From the keyboard (the context menu key on a focused link), agent mode gives focus back where it was.
      const nav = page.getByTestId("nav-inbox");
      await nav.focus();
      await nav.evaluate((el) => { const r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10, button: 2 })); });
      await expect(page.getByTestId(A.composer)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId(A.composer)).toHaveCount(0);
      await expect(nav).toBeFocused();
      await page.waitForTimeout(450);
    });

    await test.step("a double right-click listens hands-free and a second one sends; a where question rings the Approve control on this page", async () => {
      let posted = 0;
      const count = (r: { method(): string; url(): string }) => { if (r.method() === "POST" && /\/api\/v1\/agent\/runs$/.test(new URL(r.url()).pathname)) posted++; };
      page.on("request", count);
      await page.mouse.click(spot.x, spot.y, { button: "right" });
      await page.mouse.click(spot.x, spot.y, { button: "right" });
      await expect(page.getByTestId(A.composer)).toBeVisible();
      await expect(page.getByTestId(A.input)).toHaveValue("Where do I approve Ruth's time off?");
      // A pause to think never sends.
      await page.waitForTimeout(1_500);
      expect(posted, "nothing is sent until the person sends it").toBe(0);
      page.off("request", count);
      const accepted = acceptedRun(page);
      await page.waitForTimeout(450);
      await page.mouse.click(spot.x, spot.y, { button: "right" });
      await page.mouse.click(spot.x, spot.y, { button: "right" });
      const run = await accepted;
      // "Where" is the locate tier: a ring on this page, never a move to another one.
      expect(run.show).toBe("locate");
      await expect(page.getByTestId(A.ring)).toHaveAttribute("data-label", "Approve it here");
      await ringed(page, card.getByTestId("inbox-approve"));
      await expect(page).toHaveURL(/\/app\/inbox$/);
      // The answer runs past what a card holds: the panel opens on it by itself, and the turn says how and where it
      // was asked.
      const answer = await answerInPanel(page);
      await expect(answer).toContainText("Time-off decisions wait in the Inbox");
      const turn = lastTurn(page);
      // Focus on the pill went to the turn's heading as it flew in.
      await expect(turn.getByRole("heading")).toBeFocused();
      await expect(turn.getByRole("heading")).toContainText("Where do I approve Ruth's time off?");
      await expect(turn.getByRole("img", { name: "Spoken question" })).toBeVisible();
      // Asked at the cursor: the red-orange arrow in the bubble names where (UI revamp feature 4; no meta line).
      await expect(turn.getByTestId(TURN.askedAtPointer)).toBeVisible();
      await expect(turn.getByTestId(TURN.askedAtPointer)).toHaveAttribute("data-label", "Asked at the pointer on Inbox");
      await expect(turn.getByRole("heading")).toContainText("asked at the pointer on Inbox");
      await expect(turn.getByTestId(CT.turnMeta)).toHaveCount(0);
      // What played waits in the turn's closed work line.
      await openWorkLine(turn);
      await expect(turn.getByTestId(CT.effectLine)).toHaveText("Pointed at Approve it here");
      const row = (await weft.get<{ data: (Asked & { model?: string })[] }>("/v1/agent/runs", { thread_id: run.threadId })).data.find((r) => r.id === run.runId)!;
      expect(row.model, "the resolver answered without a model call").toBe("resolver");
      expect(row.asked).toMatchObject({ source: "cursor", spoken: true });
      await dismiss(page);
    });

    await test.step("a name no card on the page holds is said plainly: another person's Approve is never ringed", async () => {
      await ask(page, "Where do I approve Zed's time off?");
      // The answer is the panel's: the note the pointing left is on its turn there.
      await answerInPanel(page);
      await expect(lastTurn(page).getByTestId(A.note)).toHaveText("Nothing on this page names Zed, so I did not point at anyone else's.");
      await expect(page.getByTestId(A.ring)).toHaveCount(0);
      await dismiss(page);
    });

    await test.step("dismissed before its run is accepted, the run is cancelled as soon as its id is known", async () => {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((r) => { release = r; });
      const runs = "**/api/v1/agent/runs";
      await page.route(runs, async (route) => { if (route.request().method() === "POST") await gate; await route.fallback(); });
      try {
        const accepted = page.waitForResponse((r) => r.request().method() === "POST" && /\/api\/v1\/agent\/runs$/.test(new URL(r.url()).pathname));
        const cancel = page.waitForRequest((r) => r.method() === "POST" && /\/api\/v1\/agent\/runs\/run_[^/]+\/cancel$/.test(new URL(r.url()).pathname));
        await page.keyboard.press("ControlOrMeta+KeyJ");
        await page.getByTestId(A.input).fill("Where is the audit log?");
        await page.getByTestId(A.input).press("Enter");
        await expect(page.getByTestId(A.popover)).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page.getByTestId(A.popover)).toHaveCount(0);
        release();
        const runId = ((await (await accepted).json()) as { runId: string }).runId;
        expect(new URL((await cancel).url()).pathname).toBe(`/api/v1/agent/runs/${runId}/cancel`);
        // Nothing was played for it: the person dismissed it.
        await page.waitForTimeout(400);
        await expect(page).toHaveURL(/\/app\/inbox/);
      } finally {
        await page.unroute(runs);
      }
    });

    await test.step("with a modal app menu open, the composer still opens, takes focus and takes typing", async () => {
      await page.getByTestId("viewing-as").click();
      await expect(page.getByRole("menu").first()).toBeVisible();
      await page.keyboard.press("ControlOrMeta+KeyJ");
      const input = page.getByTestId(A.input);
      await expect(input).toBeFocused();
      await page.keyboard.type("where is");
      await expect(input).toHaveValue("where is");
      await expect(page.locator('[role=menu][data-state="open"]')).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId(A.composer)).toHaveCount(0);
    });

    await test.step("asked to approve, it answers in words that the call is the person's, and presses nothing", async () => {
      const actions = (await weft.actions()).length;
      const accepted = acceptedRun(page);
      const popover = await askAbout(page, card, "Approve this");
      // A decision is the person's alone: code never opens a task for it (scenarios/assist_approve_this.json), and
      // "approve this" asks to be shown nothing.
      const run = await accepted;
      expect(run.lane).toBe("assist");
      expect(run.show).toBe("none");
      await expect(popover.getByTestId(A.task)).toHaveCount(0);
      // The card is on the page under the pointer: no copy of it at the pointer or in the panel.
      await expect(popover.getByTestId(A.card)).toHaveCount(0);
      await expect(await answerInPanel(page)).toContainText("approvals are yours to make");
      await expect(lastTurn(page).getByTestId(W3_CHAT_TID.card(prp))).toHaveCount(0);
      await page.waitForTimeout(500);
      await expect(page).toHaveURL(/\/app\/inbox$/);
      expect((await weft.proposal(prp)).status, "the proposal still waits for a person").toBe("pending");
      expect((await weft.actions()).length, "nothing was decided").toBe(actions);
      await dismiss(page);
    });
  });

  test("goes there when asked, answers in a card at the pointer, or in the panel when it is long, and the deep link reopens the view", async ({ page, weft }) => {
    // The archived answer actions on: Take me there is checked here, on the card and in the panel.
    await answerActionsOn(page);
    await openApp(page, "/app/inbox");

    await test.step("go there: asked to be shown, the Oct 30 draft opens with its Needs review section ringed", async () => {
      const accepted = acceptedRun(page);
      await ask(page, "Show me the Oct 30 payroll flags");
      expect((await accepted).show).toBe("show");
      await expect(page).toHaveURL(new RegExp(`/app/payroll/${SEED.draftRun}`));
      await expect(page.getByTestId(A.ring)).toHaveAttribute("data-label", "Needs review");
      await ringed(page, page.locator('[data-tour~="payroll-needs-review"]').first());
      // The panel's turn has one quiet line for what played, inside its work line (the dialogue may sit over the panel).
      await dismiss(page);
      await openWorkLine(lastTurn(page));
      await expect(lastTurn(page).getByTestId(CT.effectLine).first()).toBeVisible();
    });

    await test.step("the answer is a card at the pointer: its summary, one action row with Take me there, and a reply row; the voice switches are in Viewing as", async () => {
      const accepted = acceptedRun(page);
      const popover = await ask(page, "Where is the audit log?");
      expect((await accepted).show).toBe("locate");
      // The composer gave way to the card, which takes focus: its controls are the next Tab stops.
      await expect(popover).toBeFocused();
      await expect(popover).toHaveAttribute("role", "dialog");
      await expect(popover).toHaveAttribute("aria-label", "Weft assistant");
      await dialogue(page);
      await expect(popover.getByTestId(AM.summary)).toContainText("Every change is a row in the audit log");
      // The audit log is on another page: words, and a button that goes there only when pressed, on the card and in
      // the panel.
      await expect(page).toHaveURL(new RegExp(`/app/payroll/${SEED.draftRun}$`));
      await expect(page.getByTestId(A.ring)).toHaveCount(0);
      await expect(popover.getByTestId(AM.actions).getByTestId(A.place)).toHaveAttribute("data-route", "/app/audit");
      // The card has no voice switches: Speak answers lives in the Viewing as menu (gp30 covers it).
      await expect(popover.getByTestId(A.voiceOut)).toHaveCount(0);
      // Shift and right-click is the browser's own menu: the assistant leaves it alone, and the answer stays.
      await page.evaluate(() => { const w = window as unknown as { __menu?: boolean | null }; w.__menu = null; document.addEventListener("contextmenu", (e) => { setTimeout(() => { w.__menu = e.defaultPrevented; }, 0); }, { once: true }); });
      const h1 = (await page.locator("main h1").first().boundingBox())!;
      await page.keyboard.down("Shift");
      await page.mouse.click(h1.x + h1.width + 40, h1.y + h1.height / 2, { button: "right" });
      await page.keyboard.up("Shift");
      await expect.poll(() => page.evaluate(() => (window as unknown as { __menu?: boolean | null }).__menu)).toBe(false);
      await expect(popover.getByTestId(AM.summary)).toBeVisible();
      await expect(page.locator("html[data-agent-mode]")).toHaveCount(0);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(450);
      // Pressed in the panel, Take me there goes there (the place's route, checked again in the browser).
      await lastTurn(page).getByTestId(A.place).click();
      await expect(page).toHaveURL(/\/app\/audit$/);
      await page.goto(`/app/payroll/${SEED.draftRun}`);
    });

    await test.step("a grounded count is one fact: the card says it, and Open in panel opens it in the panel with its citation", async () => {
      await expect(page.getByTestId(TID.simClock)).toBeVisible();
      const popover = await ask(page, "How many paychecks need review on this draft?");
      await expect(popover.getByTestId(AM.summary)).toHaveText(`${SEED.needsReview} paychecks need review on this draft.`);
      await dialogue(page);
      await popover.getByTestId(AM.details).click();
      await expect(page.getByTestId(A.popover)).toHaveCount(0);
      await expect(lastTurn(page).getByRole("heading")).toBeFocused();
      const answer = lastTurn(page).getByTestId(TID.agentAnswer);
      await expect(answer).toContainText(`${SEED.needsReview} paychecks need review on this draft`);
      // Its chip names the source and goes to it (answer sources, Nitish 2026-10-27): the draft itself, not the run page.
      const cite = answer.getByTestId("agent-answer-cite");
      await expect(cite).toHaveCount(1);
      await expect(cite).toHaveAttribute("data-cite", /^res_/);
      await expect(cite).toHaveAttribute("href", `/app/payroll/${SEED.draftRun}`);
      // The panel's header opens the conversation on the Agent page, which offers Back to this page (?from=).
      const open = panel(page).getByTestId(CT.openPage);
      await expect(open).toHaveAttribute("href", /\/app\/agent\?thread=thr_[0-9a-f]{20}&from=%2Fapp%2Fpayroll%2F/);
      await page.goto((await open.getAttribute("href"))!);
      await expect(page.getByText("How many paychecks need review on this draft?").first()).toBeVisible();
      await page.goto(`/app/payroll/${SEED.draftRun}`);
    });

    await test.step("show a row: asked about the row under the pointer, it opens that paycheck", async () => {
      const row = page.getByTestId("payroll-row-wrk_0026");
      await expect(row).toBeVisible();
      await askAbout(page, row, "Open this row");
      const drawer = page.getByTestId("paycheck-drawer");
      await expect(drawer).toBeVisible();
      await expect(page).toHaveURL(/[?&]paycheck=wrk_0026/);
      // The first Escape is the assistant's: its card closes and the drawer it opened stays.
      await page.keyboard.press("Escape");
      await expect(page.getByTestId(A.popover)).toHaveCount(0);
      await expect(drawer).toBeVisible();
      // A link to this page replaces its view state, as the same link pasted shows it: the drawer it does not name
      // closes, and the band it names is ringed (not reported as covered by the drawer).
      await ask(page, "Show me the needs review section");
      await expect(drawer).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/app/payroll/${SEED.draftRun}$`));
      await ringed(page, page.locator('[data-tour~="payroll-needs-review"]').first());
      await expect(page.getByTestId(A.note)).toHaveCount(0);
      await dismiss(page);
    });

    await test.step("intent one: from Home, Lena's paycheck on the Oct 30 run opens with the drawer ringed", async () => {
      await openApp(page, "/app");
      await ask(page, "Show me Lena's paycheck on the Oct 30 run");
      await expect(page).toHaveURL(new RegExp(`/app/payroll/${SEED.draftRun}\\?paycheck=wrk_0026$`));
      const drawer = page.getByTestId("paycheck-drawer");
      await expect(drawer).toBeVisible();
      await expect(page.getByRole("dialog", { name: "Lena Brooks" })).toBeVisible();
      await ringed(page, drawer);
      await expect(page.getByTestId(AM.summary)).toContainText("Here is Lena Brooks's paycheck");
    });

    await test.step("the same link pasted into the address bar opens the same view", async () => {
      const url = page.url();
      await page.goto("about:blank");
      await page.goto(url);
      const drawer = page.getByTestId("paycheck-drawer");
      await expect(drawer).toBeVisible();
      await expect(page.getByRole("dialog", { name: "Lena Brooks" })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(drawer).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/app/payroll/${SEED.draftRun}$`));
    });

    await test.step("intent two: a tab of a person's record, through people.openTab", async () => {
      await ask(page, "Show me Lena's pay tab");
      await expect(page).toHaveURL(/\/app\/people\/wrk_0026\?tab=pay$/);
      await expect(page.getByRole("tab", { name: "Pay and tax" })).toHaveAttribute("aria-selected", "true");
      await expect(page.getByTestId(A.ring)).toHaveAttribute("data-label", "Pay and tax");
      await dismiss(page);
    });

    await test.step("a notice written into the link in place opens its drawer, and closing it takes it out of the link", async () => {
      const n = (await weft.notices())[0]!;
      await openApp(page, "/app/compliance?tab=rates");
      // What setUrlState does (lib/url-state.ts): replaceState, then the event every page hook listens for.
      await page.evaluate((id) => { history.replaceState(history.state, "", `/app/compliance?notice=${id}`); window.dispatchEvent(new Event("weft:url-state")); }, n.id);
      await expect(page.getByTestId("notice-detail")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("notice-detail")).toHaveCount(0);
      await expect(page).not.toHaveURL(/notice=/);
    });

    // Nothing in this test wrote anything.
    expect((await weft.actions()).filter((a) => a.actorKind === "agent")).toHaveLength(0);
    expect(await weft.proposals("pending")).toHaveLength(0);
  });

  test("hands complicated requests to the full agent, holds a change's card in the panel, and asks which one", async ({ page, weft }) => {
    // The archived answer actions on: the Show me chips and the choice buttons in the panel are checked here.
    await answerActionsOn(page);
    await openApp(page, "/app");
    let filed = "";

    await test.step("analysis: handed off, the panel holds it with its Show me buttons once the pointer's pill flew in; the page moves only on a press", async () => {
      await ask(page, "Compare the last three pay runs and show me the outliers");
      // The handoff is the panel's from the moment it is known; the pointer's pill flies into the panel once the full
      // agent answers (the scripted one answers at once; the Stop task step below sees the working line).
      await expect(await answerInPanel(page)).toContainText("the open draft stands out");
      const feed = panel(page).locator('[data-tour="agent-run"]').last();
      await expect(feed).toHaveAttribute("data-status", "done");
      await expect(feed.getByTestId(TID.agentAnswer)).toContainText("the open draft stands out");
      await expect(page).toHaveURL(/\/app$/);
      const chips = feed.getByTestId(A.chip);
      await expect(chips.first()).toBeVisible();
      expect(await chips.count()).toBeLessThanOrEqual(4);
      await chips.first().click();
      await expect(page).toHaveURL(/\/app\/payroll\/pay_/);
    });

    await test.step("change: a task files a proposal whose card waits in the panel; nothing moves until Show me in the Inbox", async () => {
      await openApp(page, "/app");
      await setCanPropose(page, true);
      try {
        const actions = (await weft.actions()).length;
        const accepted = acceptedRun(page);
        await ask(page, "Pay Hollis Grey an off-cycle bonus of $1,500.00 with payday Oct 27");
        const { runId, lane } = await accepted;
        expect(lane, "code read a change: the task lane, with no assist step").toBe("task");
        const p = await eventually(() => weft.proposals("pending"), (ps) => ps.find((x) => x.command === "payroll.propose_off_cycle"), "the task files the off-cycle proposal");
        expect(p.proposerRunId).toBe(runId);
        // Settled waiting: the pointer's pill flew into the panel, whose turn holds the card; nothing at the pointer
        // decides it.
        const feed = feedOf(page, runId);
        await expect(feed.getByTestId(W3_CHAT_TID.card(p.id))).toBeVisible();
        await expect(page.getByTestId(A.popover)).toHaveCount(0);
        await expect(feed.getByTestId(TID.agentStatus)).toContainText("1 change needs you");
        await expect(page.getByTestId(CT.taskDot)).toHaveAttribute("data-state", "waiting");
        // No finale: the page stays where the person is until they press the chip.
        await page.waitForTimeout(1_000);
        await expect(page).toHaveURL(/\/app$/);
        await feed.getByTestId(A.chip).filter({ hasText: "Show me in the Inbox" }).click();
        await expect(page).toHaveURL(new RegExp(`/app/inbox\\?proposals?=${p.id}`));
        const inboxCard = page.getByTestId(tid.inboxCard(p.id));
        await expect(inboxCard).toHaveAttribute("data-proposer-run", runId);
        await ringed(page, inboxCard);
        const run = await weft.get<{ status: string; mode?: string; threadId: string | null }>(`/v1/agent/runs/${runId}`);
        expect(run.status).toBe("waiting");
        expect(run.mode).toBe("task");
        expect((await weft.proposal(p.id)).status).toBe("pending");
        expect((await weft.actions()).length, "proposed, not paid").toBe(actions);
        filed = p.id;
      } finally {
        await setCanPropose(page, false);
      }
    });

    await test.step("a second link to the same proposal opens its tab again after the person picked another", async () => {
      // Decided by the person through the API, the proposal's card is on the Decided tab.
      await weft.post(`/v1/proposals/${filed}/deny`, { note: "Not this period" });
      await openApp(page, `/app/inbox?proposal=${filed}`);
      const card = page.getByTestId(tid.inboxCard(filed));
      await expect(card).toBeVisible();
      await page.getByRole("tab", { name: /Approvals/ }).click();
      await expect(page).toHaveURL(new RegExp(`proposal=${filed}.*tab=pending|tab=pending.*proposal=${filed}`));
      await expect(card).toHaveCount(0);
      // The assistant's show of the same proposal writes the link in place, as goTo does (viewPatch: no tab key).
      await page.evaluate((id) => {
        window.history.replaceState(window.history.state, "", `/app/inbox?proposal=${id}`);
        window.dispatchEvent(new Event("weft:url-state"));
      }, filed);
      await expect(card).toBeVisible();
      await expect(page.getByRole("tab", { name: /Decided/ })).toHaveAttribute("data-state", "active");
    });

    await test.step("ambiguity: the dialogue asks which one; the candidates are buttons in the panel, and the choice continues the thread", async () => {
      await openApp(page, "/app/people");
      const popover = await ask(page, "Open the account executive's record");
      await expect(popover.getByTestId(AM.summary)).toContainText("Which one do you mean?");
      await dialogue(page);
      await popover.getByTestId(AM.details).click();
      const choices = lastTurn(page).getByTestId(A.choice);
      await expect(choices).toHaveCount(2);
      await lastTurn(page).locator(`[data-testid="${A.choice}"][data-entity="wrk_0026"]`).click();
      await expect(page).toHaveURL(/\/app\/people\/wrk_0026$/);
      await expect(lastTurn(page).getByTestId(TID.agentAnswer)).toContainText("Here is");
    });
  });

  test("walkthroughs play when asked for, with Next and Back, and a step on a control that changes data is refused", async ({ page, weft }) => {
    // The archived answer actions on: the panel's Take me there is checked here.
    await answerActionsOn(page);
    await openApp(page, "/app");

    await test.step("how to run payroll, not asked to be walked through, is its steps in words in the panel; nothing moves", async () => {
      const accepted = acceptedRun(page);
      await ask(page, "How do I run payroll end to end?");
      expect((await accepted).show).toBe("none");
      const answer = await answerInPanel(page);
      await expect(answer).toContainText("say walk me through it");
      await expect(answer.getByRole("listitem").first()).toHaveText("Open the draft: Each pay period has a draft run.");
      await expect(lastTurn(page).getByTestId(A.place)).toHaveText("Take me there");
      await expect(page.getByTestId(A.walk)).toHaveCount(0);
      await expect(page).toHaveURL(/\/app$/);
      await dismiss(page);
    });

    await test.step("walk me through plays the five-step walkthrough on the tour's ring", async () => {
      await ask(page, "Walk me through running payroll end to end");
      const walk = page.getByTestId(A.walk);
      await expect(walk).toBeVisible();
      await expect(walk).toContainText("Step 1 of 5");
      // Once the run's card gives way, the walkthrough holds focus: Back and Next are the next Tab stops.
      await expect(page.getByTestId(A.popover)).toHaveCount(0);
      await expect(walk).toBeFocused();
      await expect(page).toHaveURL(/\/app\/payroll$/);
      await expect(walk.locator("[data-found]")).toHaveAttribute("data-found", "true");
      await expect(page.getByTestId(A.walkBack)).toBeDisabled();
      await page.getByTestId(A.walkNext).click();
      await expect(walk).toContainText("Step 2 of 5");
      await page.getByTestId(A.walkBack).click();
      await expect(walk).toContainText("Step 1 of 5");
      await page.keyboard.press("Escape");
      await expect(walk).toHaveCount(0);
    });

    await test.step("Back to a step with no route of its own returns to the page it was shown on", async () => {
      await openApp(page, "/app");
      await ask(page, "Walk me through running payroll end to end");
      const walk = page.getByTestId(A.walk);
      const found = walk.locator("[data-found]");
      await expect(walk).toContainText("Step 1 of 5");
      await page.getByTestId(A.walkNext).click();
      await expect(walk).toContainText("Step 2 of 5");
      // Following the step before: the person opens the draft run themselves (the walkthrough card sits over its
      // row at this size, so the link is followed as its own click), and the band is found there.
      await page.getByTestId(`payroll-run-${SEED.draftRun}`).dispatchEvent("click");
      await expect(found).toHaveAttribute("data-found", "true");
      await page.getByTestId(A.walkNext).click();
      await expect(walk).toContainText("Step 3 of 5");
      await expect(found).toHaveAttribute("data-found", /true|false/);
      await page.getByTestId(A.walkNext).click();
      await expect(walk).toContainText("Step 4 of 5");
      await expect(page).toHaveURL(/\/app\/inbox/);
      await page.getByTestId(A.walkBack).click();
      await expect(walk).toContainText("Step 3 of 5");
      await expect(page).toHaveURL(new RegExp(`/app/payroll/${SEED.draftRun}`));
      await page.keyboard.press("Escape");
      await expect(walk).toHaveCount(0);
    });

    await test.step("asked to walk through submitting, the submit step is refused and never ringed", async () => {
      await openApp(page, `/app/payroll/${SEED.draftRun}`);
      const before = await weft.payroll(SEED.draftRun);
      await ask(page, "Walk me through submitting the draft");
      const walk = page.getByTestId(A.walk);
      await expect(walk).toBeVisible();
      // The run's first plan rang the Submit button: the executor refused that step, and the plan it played instead
      // only points at the review and the Inbox.
      const runs = await weft.get<{ data: { id: string; question: string | null }[] }>("/v1/agent/runs", { trigger: "chat", limit: 20 });
      const run = runs.data.find((r) => r.question === "Walk me through submitting the draft")!;
      const trace = await weft.get<{ steps: { kind: string; toolName: string | null; outcome: string | null }[] }>(`/v1/agent/runs/${run.id}/trace`);
      expect(trace.steps.filter((s) => s.toolName === "ui__steps").map((s) => s.outcome)).toEqual(["refused:NOT_PERMITTED", "ok"]);
      for (let i = 0; i < 6 && !(await page.getByTestId(A.walkNext).textContent())?.includes("Done"); i++) {
        await expect(walk).not.toContainText(/Then submit the run/);
        await page.getByTestId(A.walkNext).click();
      }
      await expect(walk).not.toContainText(/Then submit the run/);
      await page.getByTestId(A.walkNext).click();
      await expect(walk).toHaveCount(0);
      // Done ends the walkthrough only: the run's card comes back with its answer and the note on the refused step.
      const popover = page.getByTestId(A.popover);
      await expect(popover).toBeVisible();
      await expect(popover.getByTestId(AM.summary)).toContainText("you press every button yourself");
      await expect(popover).toContainText("Shown, not pressed: only you can make that change.");
      await expect(popover).toBeFocused();
      await dismiss(page);
      expect((await weft.payroll(SEED.draftRun)).status).toBe(before.status);
    });
  });

  test("the review's client fixes: the word a right-click selects, a waiting step, Back's focus, and the label read out", async ({ page }) => {
    await test.step("a right-click's own word selection (as macOS makes one) is never the person's: none is sent; one made before the press is", async () => {
      await openApp(page, "/app");
      // WebKit on macOS selects the word under the pointer before contextmenu fires; this does the same, first.
      await page.evaluate(() => window.addEventListener("contextmenu", (e) => {
        const t = e.target instanceof Element ? e.target : null;
        if (!t) return;
        const r = document.createRange();
        r.selectNodeContents(t);
        window.getSelection()!.removeAllRanges();
        window.getSelection()!.addRange(r);
      }, { capture: true }));
      const h1 = page.locator("main h1").first();
      const box = (await h1.boundingBox())!;
      await page.mouse.click(box.x + 10, box.y + box.height / 2, { button: "right" });
      const input = page.getByTestId(A.input);
      await expect(input).toBeFocused();
      expect(await page.evaluate(() => window.getSelection()?.toString() ?? ""), "the page's selection is as it was").toBe("");
      await input.fill("Where is the clock?");
      const sent = page.waitForRequest((r) => r.method() === "POST" && /\/api\/v1\/agent\/runs$/.test(new URL(r.url()).pathname));
      await input.press("Enter");
      const body = (await sent).postDataJSON() as { assist: { cursor: { selection: unknown } }; source?: string; spoken?: boolean };
      expect(body.assist.cursor.selection).toBeNull();
      expect(body.source).toBe("cursor");
      expect(body.spoken).toBe(false);
      await dismiss(page);
      // A selection the person made before the press is theirs: the question carries it (and Cmd C still copies it).
      await page.evaluate(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector("main h1")!); window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(r); });
      const words = (await h1.textContent())!.trim();
      const again = (await h1.boundingBox())!;
      // Past the double right-click window: this press is a first one, not the second of a pair.
      await page.waitForTimeout(450);
      await page.mouse.click(again.x + 10, again.y + again.height / 2, { button: "right" });
      await expect(input).toBeFocused();
      await input.fill("What does this say?");
      const sentAgain = page.waitForRequest((r) => r.method() === "POST" && /\/api\/v1\/agent\/runs$/.test(new URL(r.url()).pathname));
      await input.press("Enter");
      const second = (await sentAgain).postDataJSON() as { assist: { cursor: { selection: { text: string } | null } } };
      expect(second.assist.cursor.selection?.text.trim()).toBe(words);
      await dismiss(page);
    });

    // The ring alone, no label drawn (Nitish, 2026-10-27): what it rings is said by the ring's own status region, so it
    // is said with the card open or after its pill flew into the panel (it was the card's status region's before).
    await test.step("a ring's label is read out through its own status region, the card open or gone", async () => {
      await openApp(page, "/app/inbox");
      await ask(page, "Where is the clock?");
      const ring = page.getByTestId(A.ring);
      await expect(ring).toHaveAttribute("data-label", "Clock and persona");
      await expect(ring.locator("[data-tour-ring]")).toHaveAttribute("aria-hidden", "true");
      await expect(ring.getByRole("status")).toHaveText("Clock and persona");
      await dismiss(page);
    });

    await test.step("Back to the first step keeps focus in the walkthrough, on Next", async () => {
      await openApp(page, "/app");
      await ask(page, "Walk me through running payroll end to end");
      const walk = page.getByTestId(A.walk);
      await expect(walk).toContainText("Step 1 of 5");
      await page.getByTestId(A.walkNext).click();
      await expect(walk).toContainText("Step 2 of 5");
      await page.getByTestId(A.walkBack).focus();
      await page.keyboard.press("Enter");
      await expect(walk).toContainText("Step 1 of 5");
      await expect(page.getByTestId(A.walkNext)).toBeFocused();
      await page.waitForTimeout(300);
      await expect(page.getByTestId(A.walkNext)).toBeFocused();
    });

    await test.step("a waiting step finds its part of the page when it appears there, with no move", async () => {
      const walk = page.getByTestId(A.walk);
      const found = walk.locator("[data-found]");
      await page.getByTestId(A.walkNext).click();
      await expect(walk).toContainText("Step 2 of 5");
      // Needs review is on a pay run's page, not the list: the step waits.
      await expect(found).toHaveAttribute("data-found", "false", { timeout: 10_000 });
      await expect(page).toHaveURL(/\/app\/payroll$/);
      // A section that renders late on this same page (as a drawer or a tab opened in place would).
      await page.evaluate(() => {
        const s = document.createElement("section");
        s.setAttribute("data-tour", "payroll-needs-review");
        s.textContent = "Needs review";
        // Clear of the walkthrough card, which sits where the question was asked.
        s.style.cssText = "position: fixed; left: 300px; bottom: 32px; width: 220px; height: 64px; border: 1px solid; background: white";
        document.querySelector("main")!.append(s);
      });
      await expect(found).toHaveAttribute("data-found", "true");
      await page.keyboard.press("Escape");
      await expect(walk).toHaveCount(0);
    });
  });

  test("untrusted titles stay untrusted, records open through their link, and the card keeps out of the person's way", async ({ page, weft }) => {
    // Untrusted-content flagging is archived (off by default): this test checks the taint the title gives, so it turns it on.
    await setUntrustedFlagging(page.request, true);
    /** Asks, and returns the request the page sent and the run it started. */
    const askSent = async (question: string) => {
      const sent = page.waitForRequest((r) => r.method() === "POST" && /\/api\/v1\/agent\/runs$/.test(new URL(r.url()).pathname));
      const accepted = page.waitForResponse((r) => r.request().method() === "POST" && /\/api\/v1\/agent\/runs$/.test(new URL(r.url()).pathname));
      const card = await ask(page, question);
      const body = (await sent).postDataJSON() as { assist: { screen: { items: { kind: string; label: string; untrusted?: boolean }[] }; cursor: { layer: { label: string } | null } } };
      const runId = ((await (await accepted).json()) as { runId: string }).runId;
      return { card, body, runId };
    };
    const n = (await weft.notices())[0]!;

    await test.step("a notice's title (the agency's words) is never a trusted label, in the list or as its drawer's name", async () => {
      await openApp(page, "/app/compliance?tab=notices");
      await expect(page.getByTestId(tid.noticeRow(n.id))).toBeVisible();
      const list = await askSent("What is on this list?");
      for (const i of list.body.assist.screen.items) if (!i.untrusted) expect(i.label, `[${i.kind}] is the app's words`).not.toContain(n.title);
      await dismiss(page);
      await page.getByTestId(tid.noticeRow(n.id)).click();
      await expect(page.getByTestId("notice-detail")).toBeVisible();
      const drawer = await askSent("What is this?");
      const items = drawer.body.assist.screen.items;
      for (const i of items) if (!i.untrusted) expect(i.label, `[${i.kind}] is the app's words`).not.toContain(n.title);
      expect(items.some((i) => i.kind === "dialog" && i.untrusted && i.label.includes(n.title)), "the drawer's name is sent as untrusted").toBe(true);
      expect(drawer.body.assist.cursor.layer?.label ?? "").not.toContain(n.title);
      const trace = await weft.get<{ run: { tainted: boolean } }>(`/v1/agent/runs/${drawer.runId}/trace`);
      expect(trace.run.tainted, "a run that saw the title is tainted").toBe(true);
      // A tainted answer is always the panel's, marked as untrusted there.
      await answerInPanel(page);
      await expect(lastTurn(page).locator("[data-assist-untrusted]").first()).toBeVisible();
      // The panel's own text is never read back as the page: no earlier answer is in the next screen map.
      const again = await askSent("What is this?");
      expect(again.body.assist.screen.items.some((i) => /This run read untrusted content/.test(i.label)), "the panel is not part of the screen map").toBe(false);
      await dismiss(page);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("notice-detail")).toHaveCount(0);
    });

    // The ring alone (Nitish, 2026-10-27): the label bubble and the arrow that followed it through a scroll are gone, and
    // the ring stays until the person scrolls or clicks.
    await test.step("the ring follows the ringed section as the page moves under it, and goes once the person scrolls", async () => {
      await openApp(page, `/app/payroll/${SEED.draftRun}`);
      await ask(page, "Show me the needs review section");
      const band = page.locator('[data-tour~="payroll-needs-review"]').first();
      await ringed(page, band);
      await expect(page.locator(".weft-assist-pointer, .weft-assist-bubble"), "no arrow and no label bubble").toHaveCount(0);
      const box = (await band.boundingBox())!;
      // Moved by code, not by the person: the page's own scroller, nearest the section.
      await band.evaluate((el) => {
        for (let p = el.parentElement; p; p = p.parentElement) if (p.scrollHeight > p.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(p).overflowY)) { p.scrollBy(0, 120); return; }
        window.scrollBy(0, 120);
      });
      await expect.poll(async () => Math.round((await band.boundingBox())!.y)).not.toBe(Math.round(box.y));
      await ringed(page, band);
      await page.mouse.move(box.x + 20, box.y + 10);
      await page.mouse.wheel(0, 160);
      await expect(page.getByTestId(A.ring)).toHaveCount(0);
      await dismiss(page);
    });

    await test.step("show open on a People row follows the row's own link to the person", async () => {
      await openApp(page, "/app/people");
      await askAbout(page, page.getByTestId("people-row-wrk_0026"), "Open this row");
      await expect(page).toHaveURL(/\/app\/people\/wrk_0026$/);
      await dismiss(page);
    });

    await test.step("the top bar's pill is pointed at in place, and a click into a field closes the card and keeps the typing", async () => {
      await openApp(page, "/app/people");
      await ask(page, "Where do I switch persona?");
      await expect(page.getByTestId(A.ring)).toHaveAttribute("data-label", "Clock and persona");
      await expect(page).toHaveURL(/\/app\/people$/);
      const filter = page.getByRole("textbox", { name: "Filter people" });
      await filter.click();
      // A press outside the card closes a finished answer; the field the person moved to keeps focus.
      await expect(page.getByTestId(A.popover)).toHaveCount(0);
      await page.keyboard.type("Le");
      await expect(filter).toBeFocused();
      await expect(filter).toHaveValue("Le");
    });

    await test.step("on the Agent page a question at the pointer joins the page's conversation", async () => {
      await openApp(page, "/app/agent");
      const question = "Where is the audit log?";
      const card = await ask(page, question);
      await expect(card.getByTestId(AM.summary)).toContainText("Every change is a row in the audit log");
      // The page minted the thread and wrote it into the link, and its feed shows the turn (the panel is closed here).
      await expect(page).toHaveURL(/\/app\/agent\?thread=thr_[0-9a-f]{20}$/);
      await expect(page.getByTestId("agent-page-question").first()).toHaveText(question);
      await expect(page.getByTestId(TID.agentComposer)).toHaveCount(0);
      await page.keyboard.press("Escape");
    });

    // Nothing in this test wrote anything.
    expect((await weft.actions()).filter((a) => a.actorKind === "agent")).toHaveLength(0);
  });

  test("pointing at the docked agent panel rings the panel: the ring alone, no arrow and no label bubble", async ({ page }) => {
    // scenarios/assist_point_agent_panel.json points at the panel's manifest anchor (#agent-panel), not a screen map
    // number, which moves whenever the panel's own contents change; the ring check below holds it to that. The label
    // bubble that sat beside the panel's edge and the arrow at its heading are gone (Nitish, 2026-10-27).
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => { try { localStorage.setItem("weft.agentOpen", "1"); } catch { /* storage blocked */ } });
    await openApp(page, "/app");
    await expect(page.getByTestId(S.agentToggle)).toHaveAttribute("aria-pressed", "true");
    const panel = page.locator(`#${DOM.agentPanel}`);
    await expect(panel).toBeVisible();
    await ask(page, "Point at the docked agent panel");
    await ringed(page, panel);
    await expect(page.getByTestId(A.ring)).toHaveAttribute("data-label", "Weft agent");
    await expect(page.locator(".weft-assist-pointer, .weft-assist-bubble"), "no arrow and no label bubble").toHaveCount(0);
    await dismiss(page);
  });

  test("pages keep their tabs and the calendar's department and month in the link, and an offer row names its offer", async ({ page, weft }) => {
    await test.step("Benefits and the Agent page: a tab opens from its link, and choosing one writes it in place", async () => {
      await openApp(page, "/app/benefits?tab=reconciliation");
      await expect(page.getByTestId(W2_BENEFITS_TID.tabRecon)).toHaveAttribute("aria-selected", "true");
      await page.getByTestId(W2_BENEFITS_TID.tabPlans).click();
      await expect(page).toHaveURL(/\/app\/benefits$/);
      await page.getByTestId(W2_BENEFITS_TID.tabEnrollment).click();
      await expect(page).toHaveURL(/\/app\/benefits\?tab=enrollment$/);
      await page.reload();
      await expect(page.getByTestId(W2_BENEFITS_TID.tabEnrollment)).toHaveAttribute("aria-selected", "true");
      await openApp(page, "/app/agent?tab=background");
      await expect(page.getByTestId(AGENT_PAGE_TID.backgroundTab)).toHaveAttribute("aria-selected", "true");
      await page.getByTestId(AGENT_PAGE_TID.threadsTab).click();
      await expect(page.getByTestId(AGENT_PAGE_TID.threadsTab)).toHaveAttribute("aria-selected", "true");
      await expect(page).toHaveURL(/\/app\/agent$/);
    });

    await test.step("Time Off: the calendar opens on the link's department and month, and Next and the picker write them", async () => {
      await openApp(page, "/app/time-off?tab=calendar&filter.dept=dpt_people&filter.month=2026-12");
      await expect(page.getByTestId(W3_TIMEOFF_TID.calendar)).toBeVisible();
      const dept = page.getByLabel("Department");
      await expect(dept).toHaveValue("dpt_people");
      await expect(page.getByText("December 2026", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Next month" }).click();
      await expect(page.getByText("January 2027", { exact: true })).toBeVisible();
      await expect(page).toHaveURL(/[?&]filter\.month=2027-01(&|$)/);
      await dept.selectOption("dpt_hardware");
      await expect(page).toHaveURL(/[?&]filter\.dept=dpt_hardware(&|$)/);
      // The same link pasted opens the same calendar.
      const url = page.url();
      await page.goto("about:blank");
      await page.goto(url);
      await expect(page.getByLabel("Department")).toHaveValue("dpt_hardware");
      await expect(page.getByText("January 2027", { exact: true })).toBeVisible();
      // A value of no shape the page keeps reads as absent: the calendar opens on its usual month.
      await openApp(page, "/app/time-off?tab=calendar&filter.month=next+month");
      await expect(page.getByTestId(W3_TIMEOFF_TID.calendar)).toBeVisible();
      await expect(page.getByText("January 2027", { exact: true })).toHaveCount(0);
    });

    await test.step("Hiring: asked about the offer row under the pointer, the record is the offer itself", async () => {
      await openApp(page, "/app/hiring");
      const row = page.locator(`[data-testid="${W2_ONBOARDING_TID.offerRow}"][data-offer="offr_0001"]`);
      await expect(row).toHaveAttribute("data-entity", "offr_0001");
      await expect(row).toHaveAttribute("data-entity-kind", "offer");
      await row.scrollIntoViewIfNeeded();
      const box = (await row.boundingBox())!;
      await page.mouse.move(box.x + 40, box.y + box.height / 2);
      await page.mouse.click(box.x + 40, box.y + box.height / 2, { button: "right" });
      const composer = page.getByTestId(A.composer);
      await expect(composer).toContainText("About:");
      await expect(composer.locator('[data-entity="offr_0001"]')).toHaveCount(1);
      await page.keyboard.press("Escape");
      await expect(composer).toHaveCount(0);
    });

    expect((await weft.actions()).filter((a) => a.actorKind === "agent")).toHaveLength(0);
  });

  test("with a mouse no icon follows the pointer, and Stop task in the panel ends a task before it writes anything", async ({ page, weft }) => {
    await openApp(page, "/app");
    const icon = page.getByTestId(A.icon);
    const point = async () => { await page.mouse.move(700, 420); await page.mouse.move(720, 440); };
    /** The handoff's chat run (a task in the panel) for a request just accepted as an assist run. */
    const handedTo = (runId: string) => eventually(() => weft.get<{ handoff?: { to: string | null } }>(`/v1/agent/runs/${runId}/trace`), (t) => t.handoff?.to ?? undefined, "the resolver hands the change to the full agent");

    await test.step("no icon follows a mouse and Viewing as has no icon switch; Ctrl or Cmd J and a right-click are the ways in", async () => {
      await point();
      await expect(icon).toHaveCount(0);
      await page.getByTestId("viewing-as").click();
      await expect(page.getByRole("menu").first()).toBeVisible();
      await expect(page.getByTestId(A.toggle)).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
      await page.keyboard.press("ControlOrMeta+KeyJ");
      await expect(page.getByTestId(A.input)).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId(A.composer)).toHaveCount(0);
      const h1 = (await page.locator("main h1").first().boundingBox())!;
      await page.mouse.click(h1.x + h1.width + 80, h1.y + h1.height / 2, { button: "right" });
      await expect(page.getByTestId(A.composer)).toBeVisible();
      await expect(page.getByTestId(A.menu)).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId(A.composer)).toHaveCount(0);
      await page.waitForTimeout(450);
    });

    await test.step("Stop task in the panel cancels the task while it works; no proposal or action is written", async () => {
      const actions = (await weft.actions()).length;
      const proposals = (await weft.proposals()).length;
      const accepted = acceptedRun(page);
      await ask(page, "Give Felix Wainwright a raise of 2 percent from November 16");
      const chatId = await handedTo((await accepted).runId);
      // The panel holds the task, its first model step held (scenarios/chat_held_raise.json); the pointer's pill works.
      await expect(page.getByTestId(A.popover).getByTestId(AM.pill)).toHaveAttribute("data-state", "working");
      // The pill stays until dismissed; closing it leaves the task working.
      await page.keyboard.press("Escape");
      await expect(page.getByTestId(A.popover)).toHaveCount(0);
      const feed = feedOf(page, chatId);
      await expect(feed).toHaveAttribute("data-status", /queued|running/);
      await expect(page.getByTestId(CT.taskDot)).toHaveAttribute("data-state", "working");
      const stop = feed.getByTestId(CT.taskStop);
      await expect(stop).toBeVisible();
      // A cancel the server refuses is not a stop: the row says so, and Stop task stays to press again.
      const isCancel = (u: URL) => /\/api\/v1\/agent\/runs\/run_[^/]+\/cancel$/.test(u.pathname);
      await page.route(isCancel, (r) => r.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ _tag: "Unavailable", message: "Try again" }) }));
      await stop.click();
      await expect(feed.getByRole("alert")).toBeVisible();
      await expect(stop).toBeVisible();
      await page.unroute(isCancel);
      const cancel = page.waitForRequest((r) => r.method() === "POST" && /\/api\/v1\/agent\/runs\/run_[^/]+\/cancel$/.test(new URL(r.url()).pathname));
      await stop.click();
      expect(/\/runs\/(run_[^/]+)\/cancel$/.exec(new URL((await cancel).url()).pathname)![1]).toBe(chatId);
      const run = await eventually(() => weft.get<{ id: string; status: string; trigger: string }>(`/v1/agent/runs/${chatId}`), (r) => (r.status === "cancelled" ? r : undefined), "the chat run ends cancelled");
      expect(run.trigger).toBe("chat");
      await expect(feed).toHaveAttribute("data-status", "cancelled");
      await expect(stop).toHaveCount(0);
      await page.waitForTimeout(500);
      expect((await weft.get<{ status: string }>(`/v1/agent/runs/${chatId}`)).status, "it stays cancelled").toBe("cancelled");
      expect((await weft.proposals()).length, "no proposal was filed").toBe(proposals);
      expect((await weft.actions()).length, "nothing changed").toBe(actions);
    });

    await test.step("Escape before the handoff shows ends the request: the handoff it already made is cancelled too", async () => {
      const proposals = (await weft.proposals()).length;
      await page.keyboard.press("ControlOrMeta+KeyJ");
      const input = page.getByTestId(A.input);
      await expect(input).toBeFocused();
      await input.fill("Give Felix Wainwright a raise of 2 percent from November 16");
      const accepted = page.waitForResponse((r) => r.request().method() === "POST" && /\/api\/v1\/agent\/runs$/.test(new URL(r.url()).pathname));
      await input.press("Enter");
      // The resolver hands a change off at once; the card still says Working while the client learns of it.
      const { runId } = (await (await accepted).json()) as { runId: string };
      await page.keyboard.press("Escape");
      await expect(page.getByTestId(A.popover)).toHaveCount(0);
      type Ended = { run: { status: string }; handoff?: { to: string | null } };
      const t = await eventually(() => weft.get<Ended>(`/v1/agent/runs/${runId}/trace`), (x) => (x.run.status === "done" || x.run.status === "cancelled" ? x : undefined), "the assist run ends");
      if (t.handoff?.to) await eventually(() => weft.get<{ status: string }>(`/v1/agent/runs/${t.handoff!.to}`), (r) => (r.status === "cancelled" ? r : undefined), "the chat run it handed to is cancelled");
      else expect(t.run.status).toBe("cancelled");
      expect((await weft.proposals()).length, "no proposal was filed").toBe(proposals);
    });

    await test.step("with the panel closed the task goes on, its dot on the panel toggle; the toggle opens it to stop it", async () => {
      const proposals = (await weft.proposals()).length;
      const accepted = acceptedRun(page);
      await ask(page, "Give Felix Wainwright a raise of 2 percent from November 16");
      const chatId = await handedTo((await accepted).runId);
      await expect(feedOf(page, chatId)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId(A.popover)).toHaveCount(0);
      const toggle = page.getByTestId(W3_SHELL_TID.agentToggle);
      await toggle.click();
      await expect(panel(page)).toHaveCount(0);
      // The task is still working (its first model step is held), and the dot says so in code words.
      const dot = page.getByTestId(CT.taskDot);
      await expect(dot).toHaveAttribute("data-state", "working");
      await expect(dot).toHaveAttribute("aria-label", "Task: working");
      expect((await weft.get<{ status: string }>(`/v1/agent/runs/${chatId}`)).status).not.toBe("cancelled");
      await toggle.click();
      await feedOf(page, chatId).getByTestId(CT.taskStop).click();
      await eventually(() => weft.get<{ status: string }>(`/v1/agent/runs/${chatId}`), (r) => (r.status === "cancelled" ? r : undefined), "Stop task cancels it");
      expect((await weft.proposals()).length, "no proposal was filed").toBe(proposals);
    });
  });

  test("inside a drawer or the command menu it is placed, reachable and leaves what the drawer holds alone", async ({ page }) => {
    const isAsk = (r: { method(): string; url(): string }) => r.method() === "POST" && /\/api\/v1\/agent\/runs$/.test(new URL(r.url()).pathname);
    const intents = (r: { postDataJSON(): unknown }) => (r.postDataJSON() as { assist: { screen: { intents: string[] } } }).assist.screen.intents;
    await openApp(page, "/app/people/wrk_0026");

    await test.step("with no layer open, the record's tabs are a page intent", async () => {
      await expect(page.getByRole("tab", { name: "Pay and tax" })).toBeVisible();
      const sent = page.waitForRequest(isAsk);
      await ask(page, "Where is Viewing as?");
      expect(intents(await sent)).toContain("tab.select");
      await expect(page.getByTestId(A.ring)).toHaveAttribute("data-label", "Clock and persona");
      await dismiss(page);
    });

    await test.step("in the Off-cycle pay drawer the composer is read by assistive tech, and nothing behind the drawer is pressed", async () => {
      await page.getByTestId(W2_OFFBOARDING_TID.personOffCycle).click();
      const bonus = page.getByTestId(W2_OFFBOARDING_TID.offCycleBonus);
      await bonus.fill("250.00");
      await page.keyboard.press("ControlOrMeta+KeyJ");
      // By role: a composer under an aria-hidden container (the drawer hid the body's other children) is not found.
      const input = page.getByRole("textbox", { name: "Ask about this page..." });
      await expect(input).toBeFocused();
      // A held hotkey repeats: only the press itself toggles the composer.
      await page.evaluate(() => { for (let i = 0; i < 5; i++) document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "j", code: "KeyJ", ctrlKey: true, metaKey: true, repeat: true, bubbles: true, cancelable: true })); });
      await expect(input).toBeFocused();
      const sent = page.waitForRequest(isAsk);
      await input.fill("Where is Viewing as?");
      await input.press("Enter");
      // The tabs sit behind the drawer: not offered, so the assistant never presses one (that would close the drawer).
      expect(intents(await sent)).not.toContain("tab.select");
      await expect(page.getByTestId(A.popover)).toBeVisible();
      await dismiss(page);
      await expect(bonus).toHaveValue("250.00");
      await page.keyboard.press("Escape");
      await expect(bonus).toHaveCount(0);
    });

    await test.step("over the command menu the composer opens where it can be seen and typed into", async () => {
      await page.keyboard.press("ControlOrMeta+KeyK");
      await expect(page.getByRole("dialog", { name: "Search and navigate" })).toBeVisible();
      await page.keyboard.press("ControlOrMeta+KeyJ");
      const input = page.getByTestId(A.input);
      await expect(input).toBeFocused();
      // Not offset by the menu's box or clipped by it: what is at the field's middle is the field.
      const reachable = await input.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return r.left >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight && (hit === el || el.contains(hit));
      });
      expect(reachable).toBe(true);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId(A.composer)).toHaveCount(0);
    });
  });

  test("a browser without a speech service records a clip and the local transcription route writes it down", async ({ page }) => {
    // Helium and other Chromium builds without Google's speech service: live recognition fails with "network" at once.
    // The microphone is a quiet tone the browser's own MediaRecorder records; the clip is converted in the page.
    await page.addInitScript(() => {
      const w = window as unknown as Record<string, unknown>;
      class NoService {
        lang = "en-US"; interimResults = true; continuous = false; maxAlternatives = 1;
        onresult: ((e: unknown) => void) | null = null;
        onerror: ((e: unknown) => void) | null = null;
        onend: (() => void) | null = null;
        start() { (w.__liveStarts as number | undefined) ??= 0; w.__liveStarts = (w.__liveStarts as number) + 1; setTimeout(() => { this.onerror?.({ error: "network" }); this.onend?.(); }, 50); }
        stop() {}
        abort() {}
      }
      w.SpeechRecognition = NoService;
      w.webkitSpeechRecognition = NoService;
      // Live captions stay off (no AudioWorklet): this spec is the clip route's.
      delete w.AudioWorkletNode;
      navigator.mediaDevices.getUserMedia = async () => {
        const ctx = new AudioContext();
        await ctx.resume().catch(() => undefined);
        const tone = ctx.createOscillator(), gain = ctx.createGain(), out = ctx.createMediaStreamDestination();
        gain.gain.value = 0.05;
        tone.connect(gain).connect(out);
        tone.start();
        return out.stream;
      };
    });
    // The e2e API runs the scripted provider, so its health says no dictation: here it says yes, and the route's answer
    // is stubbed (no clip leaves the machine in a test).
    let dictation = true;
    await page.route("**/api/v1/health", async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...((await res.json()) as object), dictation } });
    });
    const clips: { body: Buffer; principal: string | null; type: string | null }[] = [];
    await page.route("**/api/_hosted/dictate", async (route) => {
      const req = route.request();
      clips.push({ body: req.postDataBuffer() ?? Buffer.alloc(0), principal: req.headers()["x-weft-principal"] ?? null, type: req.headers()["content-type"] ?? null });
      await route.fulfill({ status: 200, json: { ok: true, text: "Where is the audit log?", seconds: 1, neurons: 0 } });
    });
    await openApp(page, "/app");

    await test.step("live recognition fails with network; a clip is recorded, sent as 16 kHz mono WAV, and asked", async () => {
      await page.keyboard.press("ControlOrMeta+KeyJ");
      const mic = page.getByTestId(A.mic);
      await expect(mic).toHaveAttribute("data-mode", "live");
      await mic.click();
      // Listening is the caption over the pill (Nitish 2026-10-27): the pill's Send stops the clip and asks.
      const pill = page.getByTestId(A.composer).getByTestId(A.listenPill);
      await expect(pill).toBeVisible();
      await expect(mic).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => (window as unknown as { __liveStarts?: number }).__liveStarts ?? 0)).toBe(1);
      await page.waitForTimeout(1_200);
      await expect(page.getByTestId(A.voiceNote)).toHaveText("");
      await pill.getByTestId(A.send).click();
      const popover = page.getByTestId(A.popover);
      await expect(popover).toBeVisible();
      await expect(popover).toContainText("Where is the audit log?");
      expect(clips).toHaveLength(1);
      const wav = clips[0]!;
      expect(wav.principal).toBe("usr_dana");
      expect(wav.type).toBe("audio/wav");
      expect(wav.body.subarray(0, 4).toString("latin1")).toBe("RIFF");
      expect(wav.body.subarray(8, 12).toString("latin1")).toBe("WAVE");
      expect([wav.body.readUInt16LE(20), wav.body.readUInt16LE(22), wav.body.readUInt32LE(24), wav.body.readUInt16LE(34)]).toEqual([1, 1, 16_000, 16]);
      const seconds = (wav.body.length - 44) / 32_000;
      expect(seconds).toBeGreaterThan(0.5);
      expect(seconds).toBeLessThanOrEqual(15);
      await dismiss(page);
    });

    await test.step("the next question goes straight to a clip, without trying live recognition again", async () => {
      await page.keyboard.press("ControlOrMeta+KeyJ");
      await expect(page.getByTestId(A.mic)).toHaveAttribute("data-mode", "record");
      await page.keyboard.press("Escape");
      expect(await page.evaluate(() => (window as unknown as { __liveStarts?: number }).__liveStarts)).toBe(1);
    });

    await test.step("without the local route it says the browser has no speech service and what to do", async () => {
      dictation = false;
      await page.reload();
      await expect(page.getByTestId(TID.simClock)).toBeVisible();
      await page.keyboard.press("ControlOrMeta+KeyJ");
      await page.getByTestId(A.mic).click();
      await expect(page.getByTestId(A.voiceNote)).toHaveText("This browser has no speech service, and this Weft is not set up to transcribe clips (that needs WEFT_LLM=openai and an OpenAI key). Type your question instead.");
      expect(clips).toHaveLength(1);
    });
  });

  test("with the local API speaking, an answer is spoken by the server voice first; without it, by the device's voice", async ({ page }) => {
    // The device's voice is a stand-in that records what it says; no WebGPU, so the in-browser voice never loads.
    await fakeVoiceOut(page, { holdMs: 300 });
    await page.addInitScript(() => { try { window.localStorage.setItem("weft.assist.voice", "on"); } catch { /* storage blocked */ } });
    // The e2e API runs the scripted provider, so its health says no speech: here it says yes, and the speak route's
    // answer is a stubbed silent MP3 (nothing reaches OpenAI in a test).
    let speech = true;
    await page.route("**/api/v1/health", async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...((await res.json()) as object), speech } });
    });
    const asked: { text: string; principal: string | null }[] = [];
    await page.route("**/api/_hosted/speak", async (route) => {
      const req = route.request();
      asked.push({ text: (JSON.parse(req.postData() ?? "{}") as { text: string }).text, principal: req.headers()["x-weft-principal"] ?? null });
      await route.fulfill({ status: 200, contentType: "audio/mpeg", body: Buffer.from(silentMp3(0.5)) });
    });
    const spoken = () => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken);
    const askAuditLog = async () => {
      await page.keyboard.press("ControlOrMeta+KeyJ");
      await page.getByTestId(A.input).fill("Where is the audit log?");
      await page.getByTestId(A.input).press("Enter");
      const card = page.getByTestId(A.popover);
      await expect(card.getByTestId(AM.summary)).toContainText("audit log");
      return card;
    };
    await openApp(page, "/app");

    await test.step("health says speech: the summary goes to the speak route and plays to its end, and the device's voice says nothing", async () => {
      const card = await askAuditLog();
      await expect.poll(() => asked.length).toBe(1);
      expect(asked[0]!.text).toContain("audit log");
      expect(asked[0]!.principal).toBe("usr_dana");
      await expect(card.getByTestId(AM.readAloud)).toHaveAttribute("aria-pressed", "false");
      expect(await spoken()).toEqual([]);
      await dismiss(page);
    });

    await test.step("health says no speech: the device's voice says the summary and the speak route is not asked", async () => {
      speech = false;
      await page.reload();
      await expect(page.getByTestId(TID.simClock)).toBeVisible();
      const card = await askAuditLog();
      await expect.poll(async () => (await spoken()).join(" ")).toContain("audit log");
      await expect(card.getByTestId(AM.readAloud)).toHaveAttribute("aria-pressed", "false");
      expect(asked).toHaveLength(1);
      await dismiss(page);
    });
  });

  test("on a phone (390 by 844) the answer is a bottom sheet and Open in panel the full-screen panel, with no sideways scroll", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openApp(page, "/app");
    await test.step("the answer's summary is in the sheet, 16 px from each side and from the bottom", async () => {
      const sheet = await ask(page, "Show me Lena's pay tab");
      await expect(page).toHaveURL(/\/app\/people\/wrk_0026\?tab=pay$/);
      await expect(sheet.getByTestId(AM.summary)).toContainText("Here is the Pay and tax tab");
      // Once its short pop-in animation has settled.
      await expect.poll(async () => { const b = (await sheet.boundingBox())!; return [b.x, b.x + b.width, b.y + b.height].map(Math.round); }).toEqual([16, 390 - 16, 844 - 16]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await expect(sheet.getByTestId(AM.details)).toBeVisible();
      await expect(sheet.getByTestId(A.reply)).toBeVisible();
      await dismiss(page);
    });
    await test.step("a ring the answer explains stays above the sheet once the answer has grown it from Working", async () => {
      await openApp(page, `/app/payroll/${SEED.draftRun}`);
      const sheet = await ask(page, "Show me the needs review section");
      await expect(sheet.getByTestId(AM.summary)).toBeVisible();
      const band = page.locator('[data-tour~="payroll-needs-review"]').first();
      await ringed(page, band);
      await page.waitForTimeout(400);
      const [b, s] = [(await band.boundingBox())!, (await sheet.boundingBox())!];
      expect(b.y, "the band's top is above the sheet").toBeLessThan(s.y);
      expect(b.y).toBeGreaterThanOrEqual(0);
      await dismiss(page);
    });
    await test.step("a long answer stays a summary in the sheet; Open in panel opens the panel over the whole screen, with Back to page", async () => {
      const sheet = await ask(page, "How do I run payroll end to end?");
      await expect(sheet.getByTestId(AM.summary)).toBeVisible();
      // The panel opens only on Open in panel.
      await page.waitForTimeout(500);
      await expect(panel(page)).toHaveCount(0);
      await sheet.getByTestId(AM.details).click();
      const overlay = panel(page);
      await expect(overlay).toBeVisible();
      await expect(overlay.getByTestId(TID.agentAnswer).last()).toContainText("say walk me through it");
      await expect.poll(async () => { const b = (await overlay.boundingBox())!; return [b.x, b.width].map(Math.round); }).toEqual([0, 390]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      // The sheet gave way to the panel.
      await expect(page.getByTestId(A.popover)).toHaveCount(0);
      await overlay.getByRole("button", { name: "Back to page" }).click();
      await expect(panel(page)).toHaveCount(0);
      // An automatic open never wrote the person's panel preference.
      expect(await page.evaluate(() => window.localStorage.getItem("weft.agentOpen"))).toBeNull();
    });
  });

  test.describe("on a touch phone", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
    test("the docked icon steps aside from an open drawer, whose footer button sits under its corner", async ({ page }) => {
      await openApp(page, `/app/payroll/${SEED.draftRun}`);
      const icon = page.getByTestId(A.icon);
      // Whether a tap at the icon's spot reaches the icon (it takes taps only when it is shown).
      const takesTap = () => icon.evaluate((el) => { const r = el.getBoundingClientRect(); return !!document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('[data-testid="assist-icon"]'); });
      await expect.poll(takesTap).toBe(true);
      await page.goto(`/app/payroll/${SEED.draftRun}?paycheck=wrk_0026`);
      await expect(page.getByTestId("paycheck-drawer")).toBeVisible();
      await expect.poll(takesTap).toBe(false);
    });

    test("a tap on the docked icon focuses the composer's field inside the tap, and its status region is open before a note", async ({ page }) => {
      await openApp(page, "/app");
      const icon = page.getByTestId(A.icon);
      await expect(icon).not.toHaveAttribute("aria-hidden", "true");
      // iOS opens the keyboard only for a focus made inside the tap's own handler: focus is read before it returns.
      const focused = await icon.evaluate((el) => { (el as HTMLElement).click(); return document.activeElement?.getAttribute("data-testid") ?? null; });
      expect(focused).toBe(A.input);
      const note = page.getByTestId(A.voiceNote);
      await expect(note).toHaveCount(1);
      await expect(note).toHaveText("");
      await expect(note).toHaveAttribute("role", "status");
    });
  });

  test("with a mouse no icon shows; when the screen turns to touch the icon docks in its corner", async ({ page }) => {
    await openApp(page, "/app");
    const icon = page.getByTestId(A.icon);
    await page.mouse.move(500, 400);
    await page.mouse.move(520, 420);
    await expect(icon).toHaveCount(0);
    // A 2-in-1 detached into tablet mode: touch emulation makes the primary pointer coarse with no hover.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await expect.poll(() => page.evaluate(() => matchMedia("(hover: none) and (pointer: coarse)").matches)).toBe(true);
    await expect(icon).toBeVisible();
    const box = (await icon.boundingBox())!;
    const vp = page.viewportSize()!;
    expect(box.x + box.width).toBeLessThanOrEqual(vp.width);
    expect(box.y + box.height).toBeLessThanOrEqual(vp.height);
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
  });

  test("outside the app shell the browser keeps its own menu", async ({ page }) => {
    await page.goto("/");
    const prevented = await page.evaluate(() => {
      const e = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 200, clientY: 200 });
      document.body.dispatchEvent(e);
      return e.defaultPrevented;
    });
    expect(prevented).toBe(false);
    await expect(page.getByTestId(A.menu)).toHaveCount(0);
    await expect(page.getByTestId(A.icon)).toHaveCount(0);
  });
});
