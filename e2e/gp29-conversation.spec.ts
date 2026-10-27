// GP29. The conversation the cursor and the docked Weft agent panel share (the conversation spec; SPEC 9.12; README
// "The cursor assistant"). One thread holds every turn from the pointer and from the panel. A short answer asked at the
// pointer is a card there with its summary (agent mode, Nitish 2026-10-26), and every answer is written into the
// panel's thread; one that cannot live in the card opens the panel on its own and the pointer's pill says it is ready
// there (hand-off variant 1, Nitish 2026-10-27), never writing the person's panel preference. Follow-ups from either
// place continue the thread. Nothing moves the page unless the request asks to be shown or a button is
// pressed: the server's show tier and its allowlist, then the client's
// fence. A change is a proposal whose card waits in the panel, and a spoken approve is refused in code. Live words
// come from live captions, here with a stubbed recognizer in place of the Moonshine worker (no model is downloaded):
// committed words in the text colour, the tentative tail in gray, the turn sent at its end, and the microphone's
// tracks stopped. Scripted provider and the instant resolver; every safety check reads the API back.
import type { Locator, Page } from "@playwright/test";
import { eventually, expect, openApp, openWorkLine, test, TID, tid } from "./fixtures";
import { CHAT_TURN_TID as TURN } from "../packages/contracts/src/ext/chat-turn";
import { ASSIST_TID as A, CONVERSATION_TID as CT } from "../packages/contracts/src/ext/assist";
import { AGENT_MODE_TID as AM } from "../packages/contracts/src/ext/agent-mode";
import { W3_CHAT_TID, W3_SHELL_TID } from "../packages/contracts/src/index";
import { cursorSurface, stubbedCaptions, watchCursorSurface } from "./assist-stubs";

const panel = (page: Page): Locator => page.locator("[data-agent-panel]");
const lastTurn = (page: Page): Locator => panel(page).locator("article").last();
const feedOf = (page: Page, runId: string): Locator => panel(page).locator(`[data-tour="agent-run"][data-run-id="${runId}"]`);

/** Opens the docked panel with the header's agent toggle unless it is open already. */
async function openPanelIfClosed(page: Page): Promise<void> {
  const toggle = page.getByTestId(W3_SHELL_TID.agentToggle);
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  await expect(page.getByTestId(TID.agentComposer)).toBeVisible();
}

type Accepted = { runId: string; threadId: string; lane?: string; show?: string };
const acceptedRun = (page: Page): Promise<Accepted> => page.waitForResponse((r) => r.request().method() === "POST" && /\/api\/v1\/agent\/runs$/.test(new URL(r.url()).pathname))
  .then(async (r) => (await r.json()) as Accepted);

/** Opens the composer with the hotkey and asks; returns the accepted run and the card. */
async function ask(page: Page, question: string): Promise<{ run: Accepted; card: Locator }> {
  const accepted = acceptedRun(page);
  await page.keyboard.press("ControlOrMeta+KeyJ");
  const input = page.getByTestId(A.input);
  await expect(input).toBeFocused();
  await input.fill(question);
  await input.press("Enter");
  const card = page.getByTestId(A.popover);
  await expect(card).toBeVisible();
  return { run: await accepted, card };
}

/** The panel starts closed: the person's own saved preference. */
const panelClosed = (page: Page) => page.addInitScript(() => { try { window.localStorage.setItem("weft.agentOpen", "0"); } catch { /* storage blocked */ } });

type Trace = { show?: string; shape?: string; steps: { toolName: string | null; kind: string; result: { text?: string } | null }[]; closing?: { place?: { route: string } | null } | null };
type Row = { id: string; threadId: string | null; question: string | null; asked?: { source: string | null; spoken: boolean; page: string | null } | null };
const MOVES = ["ui__navigate", "ui__show", "ui__steps"];

async function setCanPropose(page: Page, on: boolean): Promise<void> {
  const res = await page.request.put("/api/v1/settings/agent", { data: { chatCanPropose: on }, headers: { "x-weft-principal": "usr_dana" } });
  expect(res.ok(), "PUT /v1/settings/agent").toBe(true);
}

/** A stand-in for the browser's speech service (the stopgap): it hears `window.__assistHeard`. */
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
      private started = false;
      // Like Chrome, it ends its session on its own a moment after the words; Weft starts it again until the person
      // sends (a pause never ends a turn), and a session started again hears nothing new.
      start() {
        const first = !this.started;
        this.started = true;
        this.live = true;
        const text = String(w.__assistHeard ?? "");
        const result = (t: string, isFinal: boolean) => Object.assign([{ transcript: t }], { isFinal });
        if (first) setTimeout(() => { if (this.live) this.onresult?.({ resultIndex: 0, results: [result(text, true)] }); }, 200);
        setTimeout(() => { if (this.live) { this.live = false; this.onend?.(); } }, 300);
      }
      stop() { if (this.live) { this.live = false; this.onend?.(); } }
      abort() { this.live = false; }
    }
    w.SpeechRecognition = FakeRecognition;
    w.webkitSpeechRecognition = FakeRecognition;
    delete w.AudioWorkletNode;
  }, heard);
}

test.describe("GP29 one conversation at the pointer and in the panel", () => {
  test("a short answer stays at the pointer, joins the panel's thread, moves nothing, and the closed panel stays closed", async ({ page, weft }) => {
    await panelClosed(page);
    await openApp(page, "/app/payroll");
    const { run, card } = await ask(page, "Where is the audit log?");
    expect(run.show, "a where question is the locate tier").toBe("locate");
    await expect(card.getByTestId(AM.summary)).toContainText("Every change is a row in the audit log");
    // The card's one action row offers Take me there (option B card, Nitish 2026-10-27); nothing moves until it is pressed.
    await expect(card.getByTestId(A.place)).toHaveText("Take me there");
    await expect(card.getByTestId(A.place)).toHaveAttribute("data-route", "/app/audit");
    await expect(card.getByTestId(A.pointed)).toContainText("Every change is a row in the audit log");
    // Nothing moved, nothing was ringed, the panel did not open, and the person's preference is as they left it.
    await page.waitForTimeout(600);
    await expect(page).toHaveURL(/\/app\/payroll$/);
    await expect(page.locator("[data-tour-ring]")).toHaveCount(0);
    await expect(panel(page)).toHaveCount(0);
    expect(await page.evaluate(() => window.localStorage.getItem("weft.agentOpen"))).toBe("0");
    const t = await weft.get<Trace>(`/v1/agent/runs/${run.runId}/trace`);
    expect(t.show).toBe("locate");
    expect(t.shape).toBe("short");
    expect(t.steps.filter((s) => s.toolName && MOVES.includes(s.toolName))).toEqual([]);
    expect(t.closing?.place?.route).toBe("/app/audit");
    // The turn is in the panel's thread all the same.
    await page.getByTestId(W3_SHELL_TID.agentToggle).click();
    const turn = lastTurn(page);
    await expect(turn.getByRole("heading")).toContainText("Where is the audit log?");
    // Asked at the cursor: the red-orange arrow in the bubble names where (UI revamp feature 4; no meta line).
    await expect(turn.getByTestId(TURN.askedAtPointer)).toHaveAttribute("data-label", "Asked at the pointer on Payroll");
    await expect(turn.getByTestId(CT.turnMeta)).toHaveCount(0);
    await expect(turn.getByTestId(TID.agentAnswer)).toContainText("Every change is a row in the audit log");
    await expect(turn.getByTestId(A.place)).toHaveText("Take me there");
    await expect(panel(page).getByTestId(CT.title)).toHaveText("Where is the audit log?");
  });

  test("a long answer opens the closed panel on its own and lands there; the pill says Ready in the panel and takes focus to the turn; the preference is not written", async ({ page }) => {
    await panelClosed(page);
    await watchCursorSurface(page);
    await openApp(page, "/app");
    const { run, card } = await ask(page, "How do I run payroll end to end?");
    expect(run.show).toBe("none");

    await test.step("the answer cannot live in the card (a list of steps): the panel opens on it by itself, and the pill says where it is", async () => {
      const pill = card.getByTestId(AM.pill);
      await expect(pill).toHaveAttribute("data-state", "ready");
      await expect(pill).toHaveText("Ready in the panel");
      await expect(card).toHaveAttribute("data-form", "pill");
      await expect(panel(page)).toBeVisible();
      const turn = lastTurn(page);
      await expect(turn.getByTestId(TID.agentAnswer)).toContainText("say walk me through it");
      await expect(turn.getByRole("heading")).toContainText("How do I run payroll end to end?");
      // Never shown in the card and then moved: the cursor only ever showed the pill, working and then ready.
      const log = await cursorSurface(page);
      expect(log.cards, "no summary at the cursor").toEqual([]);
      expect(log.pills).toEqual(["working", "ready"]);
      // The pill has no follow-up field: this conversation's follow-ups are the panel's.
      await expect(card.getByTestId(A.reply)).toHaveCount(0);
      await expect(card.getByTestId(A.pointed)).toHaveText("Ready in the panel");
      // An automatic open is not the person's preference.
      expect(await page.evaluate(() => window.localStorage.getItem("weft.agentOpen"))).toBe("0");
      await expect(page).toHaveURL(/\/app$/);
    });

    await test.step("pressing the pill takes focus to the turn's heading in the panel and closes the pill", async () => {
      await card.getByTestId(AM.pill).click();
      await expect(page.getByTestId(A.popover)).toHaveCount(0);
      await expect(lastTurn(page).getByRole("heading")).toBeFocused();
      expect(await page.evaluate(() => window.localStorage.getItem("weft.agentOpen"))).toBe("0");
    });

    await test.step("Ctrl or Cmd Shift J moves focus to the panel's composer, where the follow-up is asked", async () => {
      await page.locator("main h1").first().click();
      await page.keyboard.press("ControlOrMeta+Shift+KeyJ");
      await expect(page.getByTestId(TID.agentComposer)).toBeFocused();
      await expect(page.getByTestId(TID.agentComposer)).toHaveAttribute("placeholder", "Ask a follow-up...");
    });
  });

  test("a short answer's follow-up whose answer is long moves to the panel by the same rule; the pill then closes on a click elsewhere", async ({ page }) => {
    await panelClosed(page);
    await watchCursorSurface(page);
    await openApp(page, "/app/payroll");
    const first = await ask(page, "Where is the audit log?");
    await expect(first.card.getByTestId(AM.summary)).toContainText("Every change is a row in the audit log");
    await expect(panel(page)).toHaveCount(0);

    const accepted = acceptedRun(page);
    const reply = first.card.getByTestId(A.reply);
    await reply.fill("How do I run payroll end to end?");
    await reply.press("Enter");
    const second = await accepted;
    expect(second.threadId, "the follow-up continues the conversation").toBe(first.run.threadId);
    const pill = page.getByTestId(A.popover).getByTestId(AM.pill);
    await expect(pill).toHaveAttribute("data-state", "ready");
    await expect(panel(page)).toBeVisible();
    await expect(feedOf(page, second.runId).getByTestId(TID.agentAnswer)).toContainText("say walk me through it");
    // The first answer stayed in the card; the long one never showed there.
    const log = await cursorSurface(page);
    expect(log.cards.filter((c) => /walk me through/.test(c))).toEqual([]);
    expect(log.cards[0]).toContain("Every change is a row in the audit log");
    // The pill closes on the next click elsewhere, and the panel stays.
    await page.locator("main h1").first().click();
    await expect(page.getByTestId(A.popover)).toHaveCount(0);
    await expect(panel(page)).toBeVisible();
  });

  test("follow-ups from the pointer and from the panel continue one thread, and New conversation starts another", async ({ page, weft }) => {
    await openApp(page, "/app/payroll");
    const first = await ask(page, "Where is the audit log?");
    const thread = first.run.threadId;

    await test.step("the short answer's reply row asks a follow-up in the same thread", async () => {
      const reply = first.card.getByTestId(A.reply);
      await expect(reply).toHaveAttribute("placeholder", "Ask a follow-up...");
      const accepted = acceptedRun(page);
      await reply.fill("Where is the clock?");
      await reply.press("Enter");
      const next = await accepted;
      expect(next.threadId).toBe(thread);
      await expect(page.getByTestId(A.bubble)).toHaveText("Clock and persona");
      await page.keyboard.press("Escape");
      await expect(page.getByTestId(A.popover)).toHaveCount(0);
    });

    await test.step("within 10 minutes Ctrl or Cmd J shows Continues and continues the thread", async () => {
      await page.keyboard.press("ControlOrMeta+KeyJ");
      await expect(page.getByTestId(A.continues)).toContainText("Continues: Where is the audit log?");
      const accepted = acceptedRun(page);
      await page.getByTestId(A.input).fill("Where is People?");
      await page.getByTestId(A.input).press("Enter");
      expect((await accepted).threadId).toBe(thread);
      await expect(page.getByTestId(A.bubble)).toHaveText("People");
      await page.keyboard.press("Escape");
    });

    await test.step("the panel's composer continues the same thread, and its turn says it was asked here", async () => {
      const composer = page.getByTestId(TID.agentComposer);
      // Send waits for the last turn to finish.
      await expect(lastTurn(page).getByTestId(TID.agentStatus)).toHaveAttribute("data-status", "done");
      await expect(page.getByTestId(TID.agentSend)).not.toHaveAttribute("aria-disabled", "true");
      await expect(composer).toHaveAttribute("placeholder", "Ask a follow-up...");
      const accepted = acceptedRun(page);
      await composer.fill("Where is the clock?");
      await composer.press("Enter");
      const run = await accepted;
      expect(run.threadId).toBe(thread);
      const turn = lastTurn(page);
      // Typed in the panel: no "Asked here" line and no arrow (UI revamp feature 4).
      await expect(turn.getByTestId(CT.turnMeta)).toHaveCount(0);
      await expect(turn.getByTestId(TURN.askedAtPointer)).toHaveCount(0);
      await expect(turn.getByTestId(TID.agentAnswer)).toContainText("The pill in the top bar holds the simulated clock");
      // A panel turn answers in the panel only: nothing at the pointer.
      await expect(page.getByTestId(A.popover)).toHaveCount(0);
      const rows = (await weft.get<{ data: Row[] }>("/v1/agent/runs", { thread_id: thread })).data;
      expect(rows.map((r) => r.asked?.source).sort()).toEqual(["cursor", "cursor", "cursor", "panel"]);
      // The follow-up read the earlier turns of the conversation.
      const t = await weft.get<Trace>(`/v1/agent/runs/${run.runId}/trace`);
      expect(t.steps.find((s) => s.kind === "context")?.result?.text ?? "").toContain("<earlier_conversation");
      await expect(panel(page).getByTestId(CT.title)).toHaveText("Where is the audit log?");
    });

    await test.step("New conversation empties the panel; the next question at the pointer starts a new thread", async () => {
      await panel(page).getByTestId(CT.newConversation).click();
      await expect(panel(page).locator("article")).toHaveCount(0);
      await expect(page.getByTestId(TID.agentComposer)).toHaveAttribute("placeholder", "Ask the agent...");
      await page.keyboard.press("ControlOrMeta+KeyJ");
      await expect(page.getByTestId(A.continues)).toHaveCount(0);
      const accepted = acceptedRun(page);
      await page.getByTestId(A.input).fill("Where is the audit log?");
      await page.getByTestId(A.input).press("Enter");
      expect((await accepted).threadId).not.toBe(thread);
      await page.keyboard.press("Escape");
    });
  });

  test("an explicit show request moves the page and leaves an effect line; the same record asked about without one moves nothing", async ({ page, weft }) => {
    await openApp(page, "/app");
    await test.step("show me: the tier keeps the moving tools, and the page opens Lena's pay tab", async () => {
      const { run, card } = await ask(page, "Show me Lena's pay tab");
      expect(run.show).toBe("show");
      await expect(page).toHaveURL(/\/app\/people\/wrk_0026\?tab=pay$/);
      await expect(card.getByTestId(AM.summary)).toContainText("Here is the Pay and tax tab");
      await openWorkLine(lastTurn(page));
      await expect(lastTurn(page).getByTestId(CT.effectLine).first()).toBeVisible();
      const t = await weft.get<Trace>(`/v1/agent/runs/${run.runId}/trace`);
      expect(t.show).toBe("show");
      expect(t.steps.some((s) => s.toolName === "ui__show" || s.toolName === "ui__navigate")).toBe(true);
      await page.keyboard.press("Escape");
    });
    await test.step("how to, with no show request: words in the panel and a Take me there chip; nothing moves until it is pressed", async () => {
      await openApp(page, "/app");
      const { run } = await ask(page, "How do I run payroll end to end?");
      expect(run.show).toBe("none");
      const turn = lastTurn(page);
      await expect(turn.getByTestId(TID.agentAnswer)).toContainText("say walk me through it");
      await page.waitForTimeout(600);
      await expect(page).toHaveURL(/\/app$/);
      await expect(page.getByTestId(A.walk)).toHaveCount(0);
      await openWorkLine(turn);
      await expect(turn.getByTestId(CT.effectLine)).toHaveCount(0);
      const t = await weft.get<Trace>(`/v1/agent/runs/${run.runId}/trace`);
      expect(t.steps.filter((s) => s.toolName && [...MOVES, "ui__point"].includes(s.toolName))).toEqual([]);
      await turn.getByTestId(A.place).click();
      await expect(page).toHaveURL(/\/app\/payroll$/);
    });
  });

  test("a change is a proposal whose card waits in the panel, and a spoken approve is refused in code", async ({ page, weft }) => {
    await fakeSpeech(page, "Approve it");
    await setCanPropose(page, true);
    try {
      await openApp(page, "/app");
      const actions = (await weft.actions()).length;
      const { run } = await ask(page, "Pay Hollis Grey an off-cycle bonus of $1,500.00 with payday Oct 27");
      expect(run.lane).toBe("task");
      const p = await eventually(() => weft.proposals("pending"), (ps) => ps.find((x) => x.proposerRunId === run.runId), "the task files its card");
      const feed = feedOf(page, run.runId);
      await expect(feed.getByTestId(W3_CHAT_TID.card(p.id))).toBeVisible();
      await expect(feed.getByTestId(W3_CHAT_TID.cardApprove(p.id))).toBeVisible();
      await expect(page).toHaveURL(/\/app$/);
      // Spoken into the panel's microphone: code answers, no model is asked, and nothing is decided.
      const accepted = acceptedRun(page);
      const sent = page.waitForRequest((r) => r.method() === "POST" && /\/api\/v1\/agent\/runs$/.test(new URL(r.url()).pathname));
      await panel(page).getByTestId(CT.mic).click();
      // A pause never sends: the person sends what they said (Nitish, 2026-10-27).
      await expect(page.getByTestId(TID.agentComposer)).toHaveValue("Approve it");
      await panel(page).getByTestId(TID.agentSend).click();
      const body = (await sent).postDataJSON() as { text: string; spoken?: boolean; source?: string };
      expect(body).toMatchObject({ text: "Approve it", spoken: true, source: "panel" });
      const refusal = await accepted;
      expect(refusal.threadId).toBe(run.threadId);
      await expect(lastTurn(page).getByTestId(TID.agentAnswer)).toHaveText("I can't approve or deny by voice. Press Approve or Deny on the card in the panel.");
      await expect(lastTurn(page).getByRole("img", { name: "Spoken question" })).toBeVisible();
      await page.waitForTimeout(500);
      expect((await weft.proposal(p.id)).status, "still the person's to decide").toBe("pending");
      expect((await weft.actions()).length, "nothing was decided").toBe(actions);
      // Pressed by the person, Approve on the card in the panel decides it.
      await feed.getByTestId(W3_CHAT_TID.cardApprove(p.id)).click();
      await eventually(() => weft.proposal(p.id), (x) => (["approved", "executed"].includes(x.status) ? x : undefined), "the person's press decides it");
      expect((await weft.proposal(p.id)).decidedBy).toBe("usr_dana");
      await expect(page.getByTestId(tid.inboxCard(p.id))).toHaveCount(0);
    } finally {
      await setCanPropose(page, false);
    }
  });

  test("live words from live captions (a stubbed recognizer): committed and tentative, sent at the end of the turn, tracks stopped", async ({ page, weft }) => {
    await stubbedCaptions(page, ["Where is the audit log?", "Where is the clock?"]);
    await openApp(page, "/app/payroll");

    await test.step("a double right-click listens hands-free with live words at the pointer; a second one asks what was said", async () => {
      const h1 = (await page.locator("main h1").first().boundingBox())!;
      const spot = { x: h1.x + h1.width + 80, y: h1.y + h1.height / 2 };
      const accepted = acceptedRun(page);
      await page.mouse.click(spot.x, spot.y, { button: "right" });
      await page.mouse.click(spot.x, spot.y, { button: "right" });
      const composer = page.getByTestId(A.composer);
      // Hands-free is the caption of live words over the pill (option B): Cancel, the level, the time listened, Send.
      const pill = composer.getByTestId(A.listenPill);
      await expect(pill).toHaveAttribute("data-mode", "local");
      await expect(composer).toContainText("Listening...");
      await expect(pill.getByTestId(A.level)).toBeVisible();
      await expect(pill.getByTestId(A.listenCancel)).toBeVisible();
      await expect(pill.getByTestId(A.listenTimer)).toHaveText(/^0:0\d$/);
      await expect(pill.getByTestId(A.send)).toBeVisible();
      await expect(composer.getByTestId(A.mic)).toHaveCount(0);
      const live = composer.getByTestId(A.liveWords);
      await expect(live).toHaveText("Where is the audit log?");
      await expect(live.locator("[data-tentative]")).toHaveText("log?");
      await expect(live).toHaveAttribute("aria-hidden", "true");
      // No sentence of instructions: the keys are in the buttons' tooltips and the field's description.
      await expect(composer.getByTestId(A.transcript)).toHaveCount(0);
      await expect(page.getByTestId(A.input)).toHaveAccessibleDescription("Listening hands-free. Pauses never send: double right-click or press Enter to send, Esc to cancel.");
      // A pause never sends: the words wait until the person sends them.
      await page.waitForTimeout(4_000);
      await expect(composer).toBeVisible();
      await page.mouse.click(spot.x, spot.y, { button: "right" });
      await page.mouse.click(spot.x, spot.y, { button: "right" });
      const run = await accepted;
      await expect(page.getByTestId(AM.summary)).toContainText("Every change is a row in the audit log");
      const row = (await weft.get<{ data: Row[] }>("/v1/agent/runs", { thread_id: run.threadId })).data.find((r) => r.id === run.runId)!;
      expect(row.question).toBe("Where is the audit log?");
      expect(row.asked).toMatchObject({ source: "cursor", spoken: true });
      // The microphone was let go: every track it opened has ended, so the browser's light goes off.
      await expect.poll(() => page.evaluate(() => (window as unknown as { __tracks: MediaStreamTrack[] }).__tracks.every((t) => t.readyState === "ended"))).toBe(true);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId(A.popover)).toHaveCount(0);
    });

    await test.step("the panel's microphone fills its composer with the same live words, waits through a pause, and sends when the person presses Send", async () => {
      const composer = page.getByTestId(TID.agentComposer);
      let posted = 0;
      page.on("request", (r) => { if (r.method() === "POST" && /\/api\/v1\/agent\/runs$/.test(new URL(r.url()).pathname)) posted++; });
      await panel(page).getByTestId(CT.mic).click();
      await expect(panel(page).getByTestId(CT.mic)).toHaveAttribute("aria-pressed", "true");
      await expect(composer).toHaveValue("Where is the clock?");
      await expect(panel(page).getByTestId(A.liveWords).locator("[data-tentative]")).toHaveText("clock?");
      // A pause never sends (Nitish, 2026-10-27): the words wait, still listening, until the person sends them.
      await page.waitForTimeout(3_000);
      expect(posted, "a pause sent nothing").toBe(0);
      await expect(panel(page).getByTestId(CT.mic)).toHaveAttribute("aria-pressed", "true");
      const accepted = acceptedRun(page);
      await panel(page).getByTestId(TID.agentSend).click();
      const run = await accepted;
      expect(run.show).toBe("locate");
      await expect(lastTurn(page).getByTestId(TID.agentAnswer)).toContainText("The pill in the top bar holds the simulated clock");
      await expect(composer).toHaveValue("");
      await expect.poll(() => page.evaluate(() => (window as unknown as { __tracks: MediaStreamTrack[] }).__tracks.every((t) => t.readyState === "ended"))).toBe(true);
    });
  });

  test("live captions' first use shows the download, and a click into the words stops the send so they can be edited", async ({ page }) => {
    await stubbedCaptions(page, ["Where is the audit log?"], { fresh: true });
    await openApp(page, "/app/payroll");
    let posted = 0;
    page.on("request", (r) => { if (r.method() === "POST" && /\/api\/v1\/agent\/runs$/.test(new URL(r.url()).pathname)) posted++; });
    await page.keyboard.press("ControlOrMeta+KeyJ");
    const composer = page.getByTestId(A.composer);
    await composer.getByTestId(A.mic).click();
    await expect(composer.getByTestId(A.captions)).toContainText(/Getting live captions ready \(\d+%\)\./);
    const field = page.getByTestId(A.input);
    await expect(composer.getByTestId(A.liveWords)).toContainText("Where is", { timeout: 10_000 });
    // A click into the words: the end of the turn no longer sends them, and they stay for Enter.
    await field.click();
    await expect(composer).toContainText("Edit, then press Enter to ask.");
    await expect(field).toHaveValue(/^Where is/);
    await page.waitForTimeout(3_000);
    expect(posted, "nothing was sent while the words were being edited").toBe(0);
    await field.fill("Where is the audit log?");
    const accepted = acceptedRun(page);
    await field.press("Enter");
    expect((await accepted).show).toBe("locate");
    await expect(page.getByTestId(AM.summary)).toContainText("Every change is a row in the audit log");
  });
  test("a finished conversation reopened shows no live line while its run loads: a neutral line, Send and not Stop", async ({ page }) => {
    await openApp(page, "/app/payroll");
    await openPanelIfClosed(page);
    await page.getByTestId(TID.agentComposer).fill("Where is the audit log?");
    await page.getByTestId(TID.agentComposer).press("Enter");
    await expect(lastTurn(page).getByTestId(TID.agentAnswer)).toContainText("Every change is a row in the audit log");
    // Every read of a run (its row, its trace, its stream) waits; the list that rebuilds the thread does not.
    let open: () => void = () => undefined;
    const gate = new Promise<void>((r) => { open = r; });
    await page.route("**/api/v1/agent/runs/*/**", async (route) => { await gate; await route.fallback(); });
    await page.route(/\/api\/v1\/agent\/runs\/run_[^/?]+$/, async (route) => { await gate; await route.fallback(); });
    await page.reload();
    const turn = lastTurn(page);
    await expect(turn.getByRole("heading")).toContainText("Where is the audit log?");
    const feed = turn.locator('[data-tour="agent-run"]');
    await expect(feed).toHaveAttribute("data-status", "starting");
    await expect(turn.getByTestId(TURN.workLine)).toContainText("Loading");
    await expect(turn.locator('[data-slot="trace-line"][data-status="running"]'), "no shimmer").toHaveCount(0);
    await expect(turn.getByText(/Starting|\d+s$/)).toHaveCount(0);
    await expect(page.getByTestId(CT.stopTurn), "no Stop for a run that is done").toHaveCount(0);
    await expect(page.getByTestId(TID.agentSend)).toBeVisible();
    open();
    await expect(turn.getByTestId(TID.agentAnswer)).toContainText("Every change is a row in the audit log");
    await expect(turn.getByTestId(TURN.workLine)).toContainText("Worked for");
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("the panel's Recent answers leave out an archived conversation, and keep the others", async ({ page }) => {
    await openApp(page, "/app");
    const headers = { "x-weft-principal": "usr_dana" };
    const start = async (text: string, threadId: string) => {
      const res = await page.request.post("/api/v1/agent/runs", { data: { text, threadId }, headers });
      expect(res.ok(), `POST /v1/agent/runs ${text}`).toBe(true);
      const { runId } = (await res.json()) as { runId: string };
      await eventually(async () => (await (await page.request.get(`/api/v1/agent/runs/${runId}`, { headers })).json()) as { status: string }, (r) => r.status === "done", `${runId} is done`);
    };
    await start("Where is the audit log?", "thr_e2earchived0001");
    await start("How do I run payroll end to end?", "thr_e2ekept0000001");
    // The scripted provider has no script for a plain chat question, so both answers read alike: they are told apart by count.
    await page.goto("/app");
    await openPanelIfClosed(page);
    const recent = page.getByTestId("agent-recent-run");
    await expect(recent).toHaveCount(2);
    const archive = await page.request.put("/api/v1/agent/threads/thr_e2earchived0001", { data: { archived: true }, headers });
    expect(archive.ok(), "PUT /v1/agent/threads").toBe(true);
    await page.goto("/app");
    await openPanelIfClosed(page);
    await expect(recent, "the archived conversation's answer is not offered; the other one is").toHaveCount(1);
  });
});
