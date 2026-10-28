// GP30. Agent mode at the cursor (UI revamp, Nitish 2026-10-26, feature 1; contracts ext/agent-mode.ts). A quick
// right-click starts agent mode at once (no menu, no icon following the pointer): the cursor becomes the agent cursor
// (lucide's MousePointer2 in the red-orange agent colour with a white fill, its hotspot at the tip), a composer opens
// about the thing under it, the thing under the cursor is outlined, and a left click asks about what it clicks instead
// of clicking the page, until Escape. Shift and right-click is the browser's own menu. Holding the right button talks
// ("Talking… release to send"), sent on release; a double right-click listens hands-free, where pauses never send and
// a second double right-click or Enter does, and Escape cancels. A small spinner beside the cursor says it thinks.
// A short answer is a card next to the cursor (option B, Nitish 2026-10-27): the conversation's title with "Open in
// panel" and Close, the question on one line, a summary of three lines that says what it is about, one action row
// (Copy and Read aloud; with the archived answer actions switched on, at most one Show me chip or Take me there before
// them) and a follow-up field; Speak answers and keep listening are switches in the Viewing as menu. While a question
// works the cursor shows a status pill with Stop and the panel stays as the person has it; when a hand-off, a task or
// a long answer is ready, the panel opens and the pill flies from the cursor onto its turn (Nitish 2026-10-27), and a
// press on the working pill does that early. The card and the pill grow and shrink into each other, and under reduced
// motion nothing morphs or flies. Speech
// recognition is a stand-in that hears a fixed transcript and keeps listening until the page stops it, and speech
// synthesis one that records what it says. Scripted provider.
import type { Locator, Page } from "@playwright/test";
import { eventually, expect, openApp, SEED, test, TID, tid, viewAs } from "./fixtures";
import { W3_SHELL_TID as S } from "../packages/contracts/src/w3/testids-shell";
import { CHAT_TURN_TID as CT } from "../packages/contracts/src/ext/chat-turn";
import { ASSIST_TID as A, CONVERSATION_TID as CV } from "../packages/contracts/src/ext/assist";
import { AGENT_MODE_TID as AM } from "../packages/contracts/src/ext/agent-mode";
import { AGENT_PAGE_TID as P } from "../packages/contracts/src/ext/agent-page";
import { AGENT_THREADS_TID as L } from "../packages/contracts/src/ext/agent-threads";
import { W3_CHAT_TID } from "../packages/contracts/src/index";
import { answerActionsOn, cursorSurface, fakeSpeech, fakeVoiceOut, watchCursorSurface } from "./assist-stubs";

const isAsk = (r: { method(): string; url(): string }) => r.method() === "POST" && /\/api\/v1\/agent\/runs$/.test(new URL(r.url()).pathname);
type Asked = { text: string; spoken?: boolean; source?: string; threadId?: string; assist: { cursor: { under: { entity: string } | null } } };
const agentMode = (page: Page) => page.locator("html[data-agent-mode]");
const panel = (page: Page) => page.locator("[data-agent-panel]");
/** The panel starts closed: the person's own saved preference. */
const panelClosed = (page: Page) => page.addInitScript(() => { try { window.localStorage.setItem("weft.agentOpen", "0"); } catch { /* storage blocked */ } });
/** The platform the browser reports (a Control-click is a right-click only on macOS). */
const platformIs = (page: Page, platform: "MacIntel" | "Win32") => page.addInitScript((p) => {
  Object.defineProperty(Navigator.prototype, "platform", { configurable: true, get: () => p });
  Object.defineProperty(Navigator.prototype, "userAgentData", { configurable: true, get: () => ({ platform: p === "Win32" ? "Windows" : "macOS", brands: [], mobile: false }) });
}, platform);
/** The agent colour (#E54D2E, tokens.css --agent) as the browser reports it. */
const AGENT_RGB = "rgb(229, 77, 46)";
const isCancel = (r: { method(): string; url(): string }) => r.method() === "POST" && /\/api\/v1\/agent\/runs\/run_[^/]+\/cancel$/.test(new URL(r.url()).pathname);
/** One run's turn in the panel, and its run feed. */
const turnOf = (page: Page, runId: string) => panel(page).locator(`article[data-turn-run~="${runId}"]`);
const feedOf = (page: Page, runId: string) => panel(page).locator(`[data-tour="agent-run"][data-run-id="${runId}"]`);
/** Asks with Ctrl or Cmd J and returns the accepted run. */
async function askHotkey(page: Page, question: string): Promise<{ runId: string; threadId: string; lane?: string }> {
  const accepted = page.waitForResponse((r) => isAsk(r.request()));
  await page.keyboard.press("ControlOrMeta+KeyJ");
  await page.getByTestId(A.input).fill(question);
  await page.getByTestId(A.input).press("Enter");
  return (await (await accepted).json()) as { runId: string; threadId: string; lane?: string };
}
/**
 * Holds every read of a run's live steps and trace (the events stream and its polling fallback) until `release()`:
 * the run itself goes on, and the page sees none of it until then.
 */
async function holdRunReads(page: Page): Promise<() => Promise<void>> {
  let open: () => void = () => undefined;
  const gate = new Promise<void>((r) => { open = r; });
  const globs = ["**/api/v1/agent/runs/*/events*", "**/api/v1/agent/runs/*/trace*"];
  for (const g of globs) await page.route(g, async (route) => { await gate; await route.fallback(); });
  return async () => { open(); for (const g of globs) await page.unroute(g); };
}
/**
 * Holds every read of the live steps and trace of runs other than the next question's own run (and `free`, runs of
 * earlier turns) until `release()`: a hand-off is seen as soon as it happens, while the full agent's answer waits.
 */
async function holdOtherRuns(page: Page, free: readonly string[] = []): Promise<() => Promise<void>> {
  const asked = page.waitForResponse((r) => isAsk(r.request())).then(async (r) => ((await r.json()) as { runId: string }).runId);
  let open: () => void = () => undefined;
  const gate = new Promise<void>((r) => { open = r; });
  const globs = ["**/api/v1/agent/runs/*/events*", "**/api/v1/agent/runs/*/trace*"];
  for (const g of globs) {
    await page.route(g, async (route) => {
      const id = new URL(route.request().url()).pathname.split("/")[5] ?? "";
      if (!free.includes(id) && id !== (await asked)) await gate;
      await route.fallback();
    });
  }
  return async () => { open(); for (const g of globs) await page.unroute(g); };
}
/** The panel's list of turns, which scrolls between its header and its composer. */
const panelScroll = (page: Page) => panel(page).evaluate((el) => el.querySelector(":scope > .overflow-y-auto")!.scrollTop);
/** Whether an element's first line shows in the panel: below the top of its list and above its fold (the composer). */
const inPanelView = (loc: Locator): Promise<boolean> => loc.evaluate((el) => {
  const box = el.closest("[data-agent-panel]")?.querySelector(":scope > .overflow-y-auto");
  if (!box) return false;
  const r = el.getBoundingClientRect(), b = box.getBoundingClientRect();
  return r.top >= b.top - 1 && r.top + 20 <= b.bottom;
});
/** Speak answers and Keep listening after a spoken answer, both on (the Viewing as menu's switches). */
const voiceAndKeepOn = (page: Page) => page.addInitScript(() => {
  try { window.localStorage.setItem("weft.assist.voice", "on"); window.localStorage.setItem("weft.assist.keepListening", "on"); } catch { /* storage blocked */ }
});
const spokenLines = (page: Page) => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken);
async function setCanPropose(page: Page, on: boolean): Promise<void> {
  const res = await page.request.put("/api/v1/settings/agent", { data: { chatCanPropose: on }, headers: { "x-weft-principal": "usr_dana" } });
  expect(res.ok(), "PUT /v1/settings/agent").toBe(true);
}
/** A spot in the empty part of the page, beside the heading. */
async function besideHeading(page: Page): Promise<{ x: number; y: number }> {
  const h1 = (await page.locator("main h1").first().boundingBox())!;
  return { x: h1.x + h1.width + 80, y: h1.y + h1.height / 2 };
}

test.describe("GP30 agent mode at the cursor", () => {
  test("a quick right-click starts agent mode: the agent cursor, a composer about the thing under it, the outline, click to ask, Esc to leave", async ({ page }) => {
    await openApp(page, `/app/payroll/${SEED.draftRun}`);
    const row = page.getByTestId("payroll-row-wrk_0026");
    await expect(row).toBeVisible();
    const box = (await row.boundingBox())!;
    const at = { x: box.x + 40, y: box.y + box.height / 2 };

    await test.step("the right-click: agent mode at once, no menu, the composer about the row, and the mode pill beside the cursor", async () => {
      await page.mouse.move(at.x, at.y);
      await page.mouse.click(at.x, at.y, { button: "right" });
      await expect(agentMode(page)).toHaveCount(1);
      await expect(page.getByTestId(A.menu)).toHaveCount(0);
      const composer = page.getByTestId(A.composer);
      await expect(composer).toContainText("About: Lena Brooks");
      await expect(page.getByTestId(A.input)).toBeFocused();
      const cue = page.getByTestId(AM.cue);
      await expect(cue).toHaveAttribute("data-cue", "mode");
      await expect(cue).toHaveText("Agent mode · Esc to leave");
    });

    await test.step("the agent cursor is the outline arrow in the agent colour with a white fill, its hotspot at the tip", async () => {
      const cursor = await page.locator("main").first().evaluate((el) => getComputedStyle(el).cursor);
      expect(cursor).toMatch(/^url\("data:image\/svg\+xml,.*"\) 4 4, default$/);
      const svg = decodeURIComponent(cursor.slice(cursor.indexOf(",") + 1, cursor.lastIndexOf('")')));
      expect(svg).toContain('stroke="#e54d2e"');
      expect(svg).toContain('fill="#ffffff"');
      expect(svg).toContain("lucide-mouse-pointer-2");
      // The assistant's own composer keeps its own cursor (a text caret in the field).
      expect(await page.getByTestId(A.input).evaluate((el) => getComputedStyle(el).cursor)).toBe("text");
    });

    await test.step("hovering outlines the thing under the cursor in the agent colour", async () => {
      const link = page.locator("main a[href]").first();
      const lb = (await link.boundingBox())!;
      await page.mouse.move(lb.x + 4, lb.y + lb.height / 2);
      const outline = page.getByTestId(AM.outline);
      await expect(outline).toBeVisible();
      await expect.poll(async () => {
        const o = (await outline.boundingBox())!;
        const cx = lb.x + lb.width / 2, cy = lb.y + lb.height / 2;
        return cx >= o.x && cx <= o.x + o.width && cy >= o.y && cy <= o.y + o.height;
      }).toBe(true);
      expect(await outline.evaluate((el) => getComputedStyle(el).boxShadow)).toContain("rgb(229, 77, 46)");
    });

    await test.step("a left click asks about what it clicks instead of clicking the page", async () => {
      const url = page.url();
      const other = page.getByTestId("payroll-row-wrk_0026");
      const ob = (await other.boundingBox())!;
      await page.mouse.click(ob.x + 40, ob.y + ob.height / 2);
      await page.waitForTimeout(400);
      expect(page.url(), "the click did not reach the page").toBe(url);
      await expect(page.getByTestId("paycheck-drawer")).toHaveCount(0);
      await expect(page.getByTestId(A.composer)).toContainText("About: Lena Brooks");
      const sent = page.waitForRequest(isAsk);
      await page.getByTestId(A.input).fill("How many paychecks need review on this draft?");
      await page.getByTestId(A.input).press("Enter");
      const body = (await sent).postDataJSON() as Asked;
      expect(body.assist.cursor.under?.entity).toBe(`${SEED.draftRun}:wrk_0026`);
      expect(body.source).toBe("cursor");
      await expect(page.getByTestId(AM.summary)).toBeVisible();
      // Agent mode lasts while the answer shows.
      await expect(agentMode(page)).toHaveCount(1);
    });

    await test.step("Escape leaves: the normal cursor and clicks come back", async () => {
      await page.keyboard.press("Escape");
      await expect(agentMode(page)).toHaveCount(0);
      await expect(page.getByTestId(A.popover)).toHaveCount(0);
      await expect(page.getByTestId(AM.cue)).toHaveCount(0);
      await expect(page.getByTestId(AM.outline)).toHaveCount(0);
      expect(await page.locator("main").first().evaluate((el) => getComputedStyle(el).cursor)).not.toContain("data:image");
      const ob = (await page.getByTestId("payroll-row-wrk_0026").boundingBox())!;
      await page.mouse.click(ob.x + 40, ob.y + ob.height / 2);
      await expect(page).toHaveURL(/[?&]paycheck=wrk_0026/);
    });
  });

  test("Shift and right-click is the browser's own menu, and a right-click in a field keeps the browser's menu too", async ({ page }) => {
    await openApp(page, "/app/people");
    const watchMenu = () => page.evaluate(() => { const w = window as unknown as { __menu?: boolean | null }; w.__menu = null; document.addEventListener("contextmenu", (e) => { setTimeout(() => { w.__menu = e.defaultPrevented; }, 0); }, { once: true }); });
    const prevented = () => page.evaluate(() => (window as unknown as { __menu?: boolean | null }).__menu);
    const spot = await besideHeading(page);
    await watchMenu();
    await page.keyboard.down("Shift");
    await page.mouse.click(spot.x, spot.y, { button: "right" });
    await page.keyboard.up("Shift");
    await expect.poll(prevented).toBe(false);
    await expect(agentMode(page)).toHaveCount(0);
    await expect(page.getByTestId(A.composer)).toHaveCount(0);
    const filter = page.getByRole("textbox", { name: "Filter people" });
    const fb = (await filter.boundingBox())!;
    await page.waitForTimeout(450);
    await watchMenu();
    await page.mouse.click(fb.x + 10, fb.y + fb.height / 2, { button: "right" });
    await expect.poll(prevented).toBe(false);
    await expect(agentMode(page)).toHaveCount(0);
    // A plain right-click on the page is the assistant's.
    await page.waitForTimeout(450);
    await watchMenu();
    await page.mouse.click(spot.x, spot.y, { button: "right" });
    await expect.poll(prevented).toBe(true);
    await expect(agentMode(page)).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(agentMode(page)).toHaveCount(0);
  });

  test("holding the right button talks and the release sends it, spoken; nothing is sent while it is held", async ({ page, weft }) => {
    await fakeSpeech(page, "Where is the audit log?");
    await openApp(page, "/app/inbox");
    let posted = 0;
    page.on("request", (r) => { if (isAsk(r)) posted++; });
    const spot = await besideHeading(page);
    await page.mouse.move(spot.x, spot.y);
    await page.mouse.down({ button: "right" });
    // Agent mode starts on the press itself; holding turns it into push-to-talk.
    await expect(agentMode(page)).toHaveCount(1);
    const cue = page.getByTestId(AM.cue);
    await expect(cue).toHaveAttribute("data-cue", "talk");
    await expect(cue).toContainText("Talking… release to send");
    await expect(cue.getByTestId(AM.bars)).toBeVisible();
    await expect(page.getByTestId(A.input)).toHaveValue("Where is the audit log?");
    // Push-to-talk wears hands-free's pill under the live words (Nitish 2026-10-27), and its Send says the release sends.
    const pill = page.getByTestId(A.composer).getByTestId(A.listenPill);
    await expect(pill).toBeVisible();
    await expect(pill.getByTestId(A.send)).toHaveAttribute("title", "Send (release the right button)");
    await page.waitForTimeout(1_500);
    expect(posted, "a pause while held never sends").toBe(0);
    const sent = page.waitForRequest(isAsk);
    await page.mouse.up({ button: "right" });
    const body = (await sent).postDataJSON() as Asked;
    expect(body).toMatchObject({ text: "Where is the audit log?", spoken: true, source: "cursor" });
    await expect(page.getByTestId(AM.summary)).toContainText("Every change is a row in the audit log");
    const rows = (await weft.get<{ data: { question: string | null; asked?: { spoken: boolean } | null }[] }>("/v1/agent/runs", { trigger: "chat", limit: 5 })).data;
    expect(rows.find((r) => r.question === "Where is the audit log?")?.asked?.spoken).toBe(true);
    await page.keyboard.press("Escape");
    await expect(agentMode(page)).toHaveCount(0);
  });

  test("push-to-talk held past 1.5 s in the Windows event order (contextmenu after the release) sends once and opens no fresh composer", async ({ page }) => {
    await fakeSpeech(page, "Where is the audit log?");
    await openApp(page, "/app/inbox");
    let posted = 0;
    page.on("request", (r) => { if (isAsk(r)) posted++; });
    const spot = await besideHeading(page);
    await page.mouse.move(spot.x, spot.y);
    // Windows fires contextmenu on the release, not on the press: dispatch the three events in that order.
    const fire = (type: "mousedown" | "mouseup" | "contextmenu") => page.evaluate(({ type, x, y }) => {
      const el = document.elementFromPoint(x, y) ?? document.body;
      const e = new MouseEvent(type, { bubbles: true, cancelable: true, composed: true, button: 2, buttons: type === "mousedown" ? 2 : 0, clientX: x, clientY: y });
      el.dispatchEvent(e);
      return e.defaultPrevented;
    }, { type, ...spot });
    await fire("mousedown");
    await expect(page.getByTestId(AM.cue)).toHaveAttribute("data-cue", "talk");
    await expect(page.getByTestId(A.input)).toHaveValue("Where is the audit log?");
    await page.waitForTimeout(2_000);
    expect(posted, "nothing is sent while held").toBe(0);
    const sent = page.waitForRequest(isAsk);
    await fire("mouseup");
    expect(await fire("contextmenu"), "the release's menu is the assistant's, swallowed").toBe(true);
    expect((await sent).postDataJSON() as Asked).toMatchObject({ text: "Where is the audit log?", spoken: true, source: "cursor" });
    await expect(page.getByTestId(AM.summary)).toContainText("Every change is a row in the audit log");
    await page.waitForTimeout(600);
    expect(posted, "one ask").toBe(1);
    await expect(page.getByTestId(A.composer), "no fresh empty composer replaced the turn").toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(agentMode(page)).toHaveCount(0);
  });

  test("in agent mode a modified click on a control is asked about, a drag selects text, the panel's hover card keeps its clicks, and Escape gives way to an open layer", async ({ page, weft }) => {
    await panelClosed(page);
    await openApp(page, "/app/simulators");
    const deliver = page.getByTestId(tid.simDeliver("ca_de2088_rate_change"));
    await expect(deliver).toBeVisible();
    const runsBefore = (await weft.agentRuns()).length;
    const spot = await besideHeading(page);
    await page.mouse.click(spot.x, spot.y, { button: "right" });
    await expect(agentMode(page)).toHaveCount(1);

    await test.step("Shift, Alt and Command clicks on a control (Deliver a notice) open the composer about it and never press it", async () => {
      for (const mod of ["Shift", "Alt", "Meta"] as const) {
        // Start each from a fresh agent mode, so the composer sits by the heading, clear of the button.
        await page.keyboard.press("Escape");
        await expect(agentMode(page)).toHaveCount(0);
        await page.waitForTimeout(450);
        await page.mouse.click(spot.x, spot.y, { button: "right" });
        await expect(agentMode(page)).toHaveCount(1);
        const b = (await deliver.boundingBox())!;
        await page.keyboard.down(mod);
        await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
        await page.keyboard.up(mod);
        await expect(page.getByTestId(A.composer), mod).toContainText(/Deliver/i);
      }
      await page.waitForTimeout(600);
      expect((await weft.agentRuns()).length, "no notice was delivered, so no run started").toBe(runsBefore);
      expect(await weft.proposals("pending")).toEqual([]);
    });

    await test.step("a drag over text selects it and asks nothing", async () => {
      const h1 = (await page.locator("main h1").first().boundingBox())!;
      let asked = 0;
      page.on("request", (r) => { if (isAsk(r)) asked++; });
      await page.mouse.move(h1.x + 1, h1.y + h1.height / 2);
      await page.mouse.down();
      await page.mouse.move(h1.x + h1.width - 1, h1.y + h1.height / 2, { steps: 8 });
      await page.mouse.up();
      expect((await page.evaluate(() => window.getSelection()?.toString() ?? "")).length, "the drag selected the heading").toBeGreaterThan(2);
      await page.waitForTimeout(300);
      expect(asked).toBe(0);
      await expect(agentMode(page)).toHaveCount(1);
    });

    await test.step("Escape with the command menu open closes the menu first and keeps agent mode", async () => {
      // Get to agent mode with nothing else of the assistant's open: ask; once the hand-off answers, the pill flies into
      // the panel, which opens on it (Nitish 2026-10-27).
      await page.keyboard.press("Escape");
      await page.waitForTimeout(450);
      await page.mouse.click(spot.x, spot.y, { button: "right" });
      await page.getByTestId(A.input).fill("Compare the last three pay runs");
      await page.getByTestId(A.input).press("Enter");
      await expect(page.getByTestId(AM.pill)).toBeVisible();
      await expect(panel(page).locator("article").last().getByTestId(TID.agentAnswer)).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId(A.popover)).toHaveCount(0);
      await expect(agentMode(page)).toHaveCount(1);
      await page.keyboard.press("ControlOrMeta+k");
      await expect(page.getByTestId(TID.cmdkInput)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId(TID.cmdkInput)).toBeHidden();
      await expect(agentMode(page), "the first Escape was the menu's").toHaveCount(1);
    });

    await test.step("the panel's citation hover card is the panel's: its Open link goes to the source", async () => {
      const chip = panel(page).getByTestId("agent-answer-cite").first();
      await expect(chip).toBeVisible();
      await chip.hover();
      const hover = page.getByTestId(CT.citeCard);
      await expect(hover).toBeVisible();
      await hover.getByRole("link", { name: "Open" }).click();
      await expect(page).toHaveURL(/\/app\/payroll$/);
      await expect(page.getByTestId(A.composer), "the click was not asked about").toHaveCount(0);
    });

    await test.step("with the hover card gone, Escape leaves agent mode", async () => {
      await page.mouse.move(2, 2);
      await expect(page.getByTestId(CT.citeCard)).toHaveCount(0);
      await expect(agentMode(page)).toHaveCount(1);
      await page.keyboard.press("Escape");
      await expect(agentMode(page)).toHaveCount(0);
    });
  });

  test("a click or right-click on a control that is no record asks about that control: the About chip names it and the question carries it", async ({ page }) => {
    await openApp(page, "/app/payroll");
    const button = page.getByRole("button", { name: /^New draft/ }).first();
    await expect(button).toBeVisible();
    const spot = await besideHeading(page);
    await page.mouse.click(spot.x, spot.y, { button: "right" });
    await expect(agentMode(page)).toHaveCount(1);
    const at = async () => { const b = (await button.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };

    await test.step("a left click on it opens the composer about it, and the page's own button does not act", async () => {
      const url = page.url();
      const b = await at();
      await page.mouse.move(b.x, b.y);
      await expect(page.getByTestId(AM.outline)).toBeVisible();
      await page.mouse.click(b.x, b.y);
      await expect(page.getByTestId(A.composer)).toContainText(/About: New draft/);
      await page.waitForTimeout(300);
      expect(page.url()).toBe(url);
      await expect(page.locator("[role=dialog]:not([data-assist-ui])"), "the New draft form did not open").toHaveCount(0);
      const sent = page.waitForRequest(isAsk);
      await page.getByTestId(A.input).fill("What does this do?");
      await page.getByTestId(A.input).press("Enter");
      const body = (await sent).postDataJSON() as Asked & { assist: { cursor: { under: unknown; focused: { kind: string; label: string } | null } } };
      expect(body.assist.cursor.under).toBeNull();
      expect(body.assist.cursor.focused?.label, "the control is named in the question's context").toContain("New draft");
    });

    await test.step("a right-click on it does the same", async () => {
      await page.keyboard.press("Escape");
      await expect(agentMode(page)).toHaveCount(0);
      await page.waitForTimeout(450);
      const b = await at();
      await page.mouse.click(b.x, b.y, { button: "right" });
      await expect(agentMode(page)).toHaveCount(1);
      await expect(page.getByTestId(A.composer)).toContainText(/About: New draft/);
      await expect(page.locator("[role=dialog]:not([data-assist-ui])")).toHaveCount(0);
    });
  });

  test("on macOS a Control left-click is a right-click: on a page button it asks and never presses", async ({ page, weft }) => {
    await panelClosed(page);
    await platformIs(page, "MacIntel");
    await openApp(page, "/app/simulators");
    const deliver = page.getByTestId(tid.simDeliver("ca_de2088_rate_change"));
    await expect(deliver).toBeVisible();
    const runsBefore = (await weft.agentRuns()).length;
    const seen = await page.evaluate(() => {
      const w = window as unknown as { __ctrl: string[] };
      w.__ctrl = [];
      for (const ev of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) document.addEventListener(ev, (e) => { if ((e as MouseEvent).ctrlKey) w.__ctrl.push(ev); });
      return true;
    });
    expect(seen).toBe(true);
    const spot = await besideHeading(page);
    await page.mouse.click(spot.x, spot.y, { button: "right" });
    await expect(agentMode(page)).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(agentMode(page)).toHaveCount(0);
    await page.waitForTimeout(450);
    await page.mouse.click(spot.x, spot.y, { button: "right" });
    await expect(agentMode(page)).toHaveCount(1);
    const b = (await deliver.boundingBox())!;
    // None of the press reaches the page (the guard swallows a click, should one follow it).
    await page.keyboard.down("Control");
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    await page.keyboard.up("Control");
    await expect(page.getByTestId(A.composer)).toContainText(/Deliver/i);
    await page.waitForTimeout(600);
    expect(await page.evaluate(() => (window as unknown as { __ctrl: string[] }).__ctrl), "none of the press reached the page").toEqual([]);
    expect((await weft.agentRuns()).length, "no notice was delivered, so no run started").toBe(runsBefore);
    expect(await weft.proposals("pending")).toEqual([]);
  });

  test("on Windows and Linux Control and left-click stays the browser's (a new tab on a link), with agent mode off or on", async ({ page }) => {
    await panelClosed(page);
    await platformIs(page, "Win32");
    // This Chromium runs on macOS, which turns a Control left-click into a context menu event and sends no click; a
    // Windows or Linux browser sends no context menu for it. Dropping that one event gives the Windows order the
    // assistant sees there. (In agent mode a Control-click on a control is asked about: agent-mode.test.tsx.)
    await page.addInitScript(() => {
      window.addEventListener("contextmenu", (e) => { if (e.button === 0 && e.ctrlKey) e.stopImmediatePropagation(); }, { capture: true });
    });
    await openApp(page, "/app/simulators");
    // What of each Control-click on the link reached the page, and whether anything cancelled it: an uncancelled
    // Control-click on a link is the browser's new tab there.
    await page.evaluate(() => {
      const w = window as unknown as { __ctrl: string[] };
      w.__ctrl = [];
      for (const ev of ["pointerdown", "mousedown", "pointerup", "mouseup"]) window.addEventListener(ev, (e) => { if ((e as MouseEvent).ctrlKey && (e.target as Element | null)?.closest?.("a[href]")) w.__ctrl.push(`${ev}${e.defaultPrevented ? ":cancelled" : ""}`); });
    });
    const reached = () => page.evaluate(() => { const w = window as unknown as { __ctrl: string[] }; const out = [...w.__ctrl]; w.__ctrl = []; return out; });
    const link = page.locator('a[href="/app/inbox"]').first();
    await expect(link).toBeVisible();

    await test.step("agent mode off: the press reaches the page uncancelled, and no agent mode starts", async () => {
      await link.click({ modifiers: ["Control"] });
      await page.waitForTimeout(300);
      expect(await reached()).toEqual(["pointerdown", "mousedown", "pointerup", "mouseup"]);
      await expect(agentMode(page)).toHaveCount(0);
      await expect(page.getByTestId(A.composer)).toHaveCount(0);
      await expect(page).toHaveURL(/\/app\/simulators$/);
    });

    await test.step("agent mode on: a Control-click on a link still reaches it uncancelled", async () => {
      const spot = await besideHeading(page);
      await page.mouse.click(spot.x, spot.y, { button: "right" });
      await expect(agentMode(page)).toHaveCount(1);
      await reached();
      await link.click({ modifiers: ["Control"] });
      await page.waitForTimeout(300);
      expect(await reached()).toEqual(["pointerdown", "mousedown", "pointerup", "mouseup"]);
      await expect(page).toHaveURL(/\/app\/simulators$/);
    });
  });

  test("on the Agent page the card's header button is Show below, and after it the reading pane keeps its own buttons in agent mode (Copy acts), and Esc leaves the page mic first", async ({ page }) => {
    await panelClosed(page);
    await fakeSpeech(page, "");
    await openApp(page, "/app/agent");
    // The Agent page has no heading to point beside: a right press anywhere in the window starts agent mode.
    await page.mouse.click(760, 420, { button: "right" });
    await expect(agentMode(page)).toHaveCount(1);
    await page.getByTestId(A.input).fill("Where is the audit log?");
    await page.getByTestId(A.input).press("Enter");
    await expect(page.getByTestId(AM.summary)).toContainText("Every change is a row in the audit log");
    // The page has no panel: the header's button says where the turn is, as the pill's "Ready below" does.
    const below = page.getByTestId(AM.details);
    await expect(below).toHaveAttribute("aria-label", "Show below");
    await expect(below).toHaveAttribute("title", "Show below");
    await expect(page.getByTestId(A.popover).getByText(/in panel|the panel/i)).toHaveCount(0);
    await below.click();
    await expect(panel(page)).toHaveCount(0);
    const pane = page.locator('section[aria-label="Conversation"]');
    await expect(agentMode(page)).toHaveCount(1);

    await test.step("Copy in the page's turn acts instead of opening a composer", async () => {
      const copy = pane.getByTestId(CT.copy).last();
      await expect(copy).toBeVisible();
      await copy.click();
      await expect(copy).toHaveAttribute("aria-label", "Copied");
      await expect(page.getByTestId(A.composer)).toHaveCount(0);
    });

    await test.step("the page composer's mic takes the first Escape; the second leaves agent mode", async () => {
      const mic = pane.getByTestId("agent-page-mic");
      await mic.click();
      const composer = pane.locator("[data-agent-page-composer]");
      await expect(composer).toHaveAttribute("data-listening", "");
      await page.keyboard.press("Escape");
      await expect(composer).not.toHaveAttribute("data-listening", "");
      await expect(agentMode(page), "the first Escape was the mic's").toHaveCount(1);
      await page.keyboard.press("Escape");
      await expect(agentMode(page)).toHaveCount(0);
    });
  });

  test("a double right-click listens hands-free: pauses never send, Enter sends, and Escape cancels the words", async ({ page }) => {
    await fakeSpeech(page, "How many paychecks need review on the October 30 draft?");
    await openApp(page, "/app/payroll");
    let posted = 0;
    page.on("request", (r) => { if (isAsk(r)) posted++; });
    const spot = await besideHeading(page);

    await test.step("hands-free: the words arrive live, the cue shows the level bars, and a pause sends nothing", async () => {
      await page.mouse.click(spot.x, spot.y, { button: "right" });
      await page.mouse.click(spot.x, spot.y, { button: "right" });
      const composer = page.getByTestId(A.composer);
      await expect(page.getByTestId(A.input)).toHaveValue("How many paychecks need review on the October 30 draft?");
      const pill = composer.getByTestId(A.listenPill);
      await expect(pill.getByTestId(A.listenCancel)).toHaveAttribute("title", "Cancel (Esc)");
      await expect(pill.getByTestId(A.send)).toHaveAttribute("title", "Send (Enter or a double right-click)");
      await expect(composer.getByTestId(A.transcript)).toHaveCount(0);
      await expect(page.getByTestId(AM.cue)).toHaveAttribute("data-cue", "listen");
      await expect(page.getByTestId(AM.cue).getByTestId(AM.bars)).toBeVisible();
      await page.waitForTimeout(2_500);
      expect(posted, "pauses to think never send").toBe(0);
    });

    await test.step("Escape cancels: the words are dropped and nothing is sent; a second Escape closes the box and leaves agent mode", async () => {
      await page.keyboard.press("Escape");
      await expect(page.getByTestId(A.input)).toHaveValue("");
      await expect(page.getByTestId(A.composer).getByTestId(A.listenPill)).toHaveCount(0);
      await expect(page.getByTestId(AM.cue)).toHaveAttribute("data-cue", "mode");
      expect(posted).toBe(0);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId(A.composer)).toHaveCount(0);
      await expect(agentMode(page)).toHaveCount(0);
      await page.waitForTimeout(450);
    });

    await test.step("the pill's Cancel is the first Escape: the words go and the box stays to type in; a click in the words leaves the pill for the ordinary composer", async () => {
      await page.mouse.click(spot.x, spot.y, { button: "right" });
      await page.mouse.click(spot.x, spot.y, { button: "right" });
      const composer = page.getByTestId(A.composer);
      await expect(page.getByTestId(A.input)).toHaveValue("How many paychecks need review on the October 30 draft?");
      await composer.getByTestId(A.listenCancel).click();
      await expect(composer.getByTestId(A.listenPill)).toHaveCount(0);
      await expect(page.getByTestId(A.input)).toHaveValue("");
      await expect(page.getByTestId(A.input)).toBeFocused();
      expect(posted).toBe(0);
      for (let i = 0; i < 3 && (await agentMode(page).count()); i++) { await page.keyboard.press("Escape"); await page.waitForTimeout(100); }
      await expect(agentMode(page)).toHaveCount(0);
      await page.waitForTimeout(450);
      await page.mouse.click(spot.x, spot.y, { button: "right" });
      await page.mouse.click(spot.x, spot.y, { button: "right" });
      await expect(page.getByTestId(A.input)).toHaveValue("How many paychecks need review on the October 30 draft?");
      await page.getByTestId(A.input).click();
      await expect(composer.getByTestId(A.listenPill)).toHaveCount(0);
      await expect(page.getByTestId(A.input)).toBeFocused();
      await expect(page.getByTestId(A.input)).toHaveValue("How many paychecks need review on the October 30 draft?");
      expect(posted).toBe(0);
      for (let i = 0; i < 3 && (await agentMode(page).count()); i++) { await page.keyboard.press("Escape"); await page.waitForTimeout(100); }
      await expect(agentMode(page)).toHaveCount(0);
      await page.waitForTimeout(450);
    });

    await test.step("Enter sends what hands-free heard, as spoken", async () => {
      await page.mouse.click(spot.x, spot.y, { button: "right" });
      await page.mouse.click(spot.x, spot.y, { button: "right" });
      await expect(page.getByTestId(A.input)).toHaveValue("How many paychecks need review on the October 30 draft?");
      const sent = page.waitForRequest(isAsk);
      await page.keyboard.press("Enter");
      const body = (await sent).postDataJSON() as Asked;
      expect(body).toMatchObject({ text: "How many paychecks need review on the October 30 draft?", spoken: true });
      await expect(page.getByTestId(AM.summary)).toBeVisible();
      await page.keyboard.press("Escape");
    });
  });

  test("a short answer is a card: a summary of three lines at most, one action row and a follow-up field; the panel opens only from its Open in panel", async ({ page }) => {
    // The archived answer actions on: the card's Take me there is checked here (gp33 checks the row without them).
    await answerActionsOn(page);
    await panelClosed(page);
    await openApp(page, "/app");
    const spot = await besideHeading(page);
    await page.mouse.move(spot.x, spot.y);

    await test.step("while it works the cue beside the cursor is a small spinner, and the cursor shows the status pill with Stop", async () => {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((r) => { release = r; });
      await page.route("**/api/v1/agent/runs", async (route) => { if (route.request().method() === "POST") await gate; await route.fallback(); });
      await page.mouse.click(spot.x, spot.y, { button: "right" });
      await page.getByTestId(A.input).fill("Where is the audit log?");
      await page.getByTestId(A.input).press("Enter");
      await expect(page.getByTestId(AM.cue)).toHaveAttribute("data-cue", "think");
      await expect(page.getByTestId(AM.spinner)).toBeVisible();
      const pill = page.getByTestId(A.popover).getByTestId(AM.pill);
      await expect(pill).toHaveAttribute("data-state", "working");
      await expect(pill.getByTestId(AM.pillLine)).toHaveText("Working...");
      await expect(pill.getByTestId(A.stop)).toHaveAttribute("aria-label", "Stop");
      release();
      await page.unroute("**/api/v1/agent/runs");
    });

    await test.step("the pill grows into the card where the person was looking: the summary in its own words, one button that shows and none that decide; the panel stays closed", async () => {
      const card = page.getByTestId(A.popover);
      const summary = card.getByTestId(AM.summary);
      await expect(summary).toContainText("Every change is a row in the audit log");
      await expect(card).not.toHaveAttribute("data-form", "pill");
      await expect(card.getByTestId(AM.pill)).toHaveCount(0);
      await expect(summary).not.toContainText("in the panel");
      // Whole sentences fitted to three lines (option B; four stays the hard clamp).
      const lines = await summary.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));
      expect(lines).toBeLessThanOrEqual(3);
      await expect(card.getByTestId(AM.details)).toHaveAttribute("aria-label", "Open in panel");
      await expect(card.getByTestId(A.reply)).toHaveAttribute("placeholder", "Ask a follow-up...");
      // The audit log is another page, so the action row offers Take me there (and nothing moves until it is pressed).
      await expect(card.getByTestId(AM.actions).getByTestId(A.place)).toHaveText("Take me there");
      for (const id of [A.chip, A.choice, A.toPanel, A.card]) await expect(card.getByTestId(id)).toHaveCount(0);
      await expect(card.getByRole("button", { name: /Approve|Deny|Open run|Show me/ })).toHaveCount(0);
      await expect(page).toHaveURL(/\/app$/);
      await expect(page.getByTestId(AM.cue)).toHaveAttribute("data-cue", "mode");
      await page.waitForTimeout(800);
      // A short lookup never opens the panel.
      await expect(panel(page)).toHaveCount(0);
    });

    await test.step("the follow-up field continues the same conversation, in the card when its answer is short too", async () => {
      const first = (await page.request.get("/api/v1/agent/runs?trigger=chat&limit=1", { headers: { "x-weft-principal": "usr_dana" } }).then((r) => r.json())) as { data: { threadId: string | null }[] };
      const sent = page.waitForRequest(isAsk);
      const reply = page.getByTestId(A.reply);
      await reply.fill("How many paychecks need review on the October 30 draft?");
      await reply.press("Enter");
      const body = (await sent).postDataJSON() as Asked;
      expect(body.threadId).toBe(first.data[0]!.threadId);
      await expect(page.getByTestId(AM.summary)).toHaveText(`${SEED.needsReview} paychecks need review on this draft.`);
      await page.waitForTimeout(600);
      await expect(panel(page)).toHaveCount(0);
    });

    await test.step("Open in panel opens the panel on the full answer, and the person's panel preference is not written", async () => {
      await page.getByTestId(AM.details).click();
      await expect(panel(page)).toBeVisible();
      await expect(page.getByTestId(A.popover)).toHaveCount(0);
      const turn = panel(page).locator("article").last();
      await expect(turn.getByRole("heading")).toBeFocused();
      await expect(turn.getByTestId(TID.agentAnswer)).toContainText(`${SEED.needsReview} paychecks need review on this draft`);
      expect(await page.evaluate(() => window.localStorage.getItem("weft.agentOpen"))).toBe("0");
      await page.keyboard.press("Escape");
    });

    await test.step("the pill's Stop on a question that is still working cancels its own run, and the card says it stopped, with its follow-up field", async () => {
      // A lookup whose first model step is held (scenarios/assist_held_count.json): no hand-off, the assist lane.
      const { runId, lane } = await askHotkey(page, "Take your time counting the paychecks that need review on the October 30 draft.");
      expect(lane ?? "assist").toBe("assist");
      const card = page.getByTestId(A.popover);
      const pill = card.getByTestId(AM.pill);
      await expect(pill).toHaveAttribute("data-state", "working");
      const cancel = page.waitForRequest(isCancel);
      await pill.getByTestId(A.stop).click();
      expect(new URL((await cancel).url()).pathname).toBe(`/api/v1/agent/runs/${runId}/cancel`);
      // The decided surface is the card's stopped view (as the working card's Stop gave), not a pill: no panel holds it.
      await expect(card.getByRole("paragraph").filter({ hasText: "Stopped. Nothing else changes." })).toBeVisible();
      await expect(card.getByTestId(AM.pill)).toHaveCount(0);
      await expect(card.getByTestId(A.reply)).toBeVisible();
      await expect(card.getByTestId(AM.summary)).toHaveCount(0);
      await expect.poll(async () => ((await page.request.get(`/api/v1/agent/runs/${runId}`, { headers: { "x-weft-principal": "usr_dana" } }).then((r) => r.json())) as { status: string }).status, { message: "the run ends cancelled" }).toBe("cancelled");
      await page.keyboard.press("Escape");
    });
  });

  test("the answer card: the conversation's title, the question on one line, and one action row whose Copy copies and whose Read aloud starts and stops", async ({ page, weft }) => {
    // The archived answer actions on: a follow-up's Take me there is checked here.
    await answerActionsOn(page);
    const asked: Promise<string>[] = [];
    page.on("response", (r) => { if (isAsk(r.request())) asked.push(r.json().then((b: { runId: string }) => b.runId)); });
    await panelClosed(page);
    await fakeVoiceOut(page);
    // A recognizer that keeps listening and hears nothing, for the follow-up field's mic.
    await fakeSpeech(page, "");
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await openApp(page, "/app/payroll");
    const spot = await besideHeading(page);
    const question = "How many paychecks need review on the October 30 draft?";
    const card = page.getByTestId(A.popover);
    const spoken = () => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken);

    await test.step("the header is the conversation's title on one 12 px gray line, then Open in panel and Close; no voice switches", async () => {
      await page.mouse.move(spot.x, spot.y);
      await page.mouse.click(spot.x, spot.y, { button: "right" });
      await page.getByTestId(A.input).fill(question);
      await page.getByTestId(A.input).press("Enter");
      await expect(card.getByTestId(AM.summary)).toHaveText(`${SEED.needsReview} paychecks need review on this draft.`);
      const title = card.getByTestId(AM.cardTitle);
      // The conversation has no name of its own yet (its first question stands in for one): the header says "Weft
      // agent" rather than repeat the question in the bubble below (Nitish, 2026-10-27).
      await expect(title).toHaveText("Weft agent");
      await expect(title).toHaveAttribute("title", "Weft agent");
      expect(await title.evaluate((el) => getComputedStyle(el).fontSize)).toBe("12px");
      expect((await title.boundingBox())!.height, "one line").toBeLessThanOrEqual(17);
      const open = card.getByTestId(AM.details);
      await expect(open).toHaveAttribute("aria-label", "Open in panel");
      await expect(open).toHaveAttribute("title", "Open in panel");
      await expect(card.getByTestId(A.close)).toBeVisible();
      expect((await open.boundingBox())!.x, "Open in panel comes before Close").toBeLessThan((await card.getByTestId(A.close).boundingBox())!.x);
      for (const id of [A.voiceOut, A.keepListening, A.continues]) await expect(card.getByTestId(id)).toHaveCount(0);
    });

    await test.step("the question is one line in the panel's gray bubble at the right of the card, cut with an ellipsis, the whole of it in its title", async () => {
      const q = card.getByTestId(AM.question);
      await expect(q).toHaveText(question);
      expect(await q.evaluate((el) => getComputedStyle(el).textOverflow)).toBe("ellipsis");
      expect(await q.evaluate((el) => el.scrollWidth > el.clientWidth), "cut with an ellipsis").toBe(true);
      const bubble = q.locator("xpath=..");
      await expect(bubble).toHaveAttribute("title", question);
      const [bb, cb] = [(await bubble.boundingBox())!, (await card.boundingBox())!];
      expect(bb.height, "one line").toBeLessThanOrEqual(40);
      expect(cb.x + cb.width - (bb.x + bb.width), "right aligned in the card").toBeLessThanOrEqual(20);
      expect(bb.x - cb.x, "not the full width").toBeGreaterThan(20);
      expect(await bubble.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
    });

    await test.step("one action row under the summary: Copy and Read aloud at its end; Copy copies the answer's text", async () => {
      const row = card.getByTestId(AM.actions);
      const sb = (await card.getByTestId(AM.summary).boundingBox())!;
      expect((await row.boundingBox())!.y, "under the summary").toBeGreaterThan(sb.y + sb.height - 1);
      // This answer names nothing to show and no place: no chip, no Take me there.
      for (const id of [A.chip, A.place]) await expect(row.getByTestId(id)).toHaveCount(0);
      const copy = row.getByTestId(AM.copy);
      await expect(copy).toHaveAttribute("aria-label", "Copy");
      await copy.click();
      await expect(copy).toHaveAttribute("aria-label", "Copied");
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${SEED.needsReview} paychecks need review on this draft.`);
      await expect(copy, "the check goes after two seconds").toHaveAttribute("aria-label", "Copy", { timeout: 4_000 });
      await expect(page.getByTestId(A.composer), "in agent mode the press was Copy's, not a question").toHaveCount(0);
    });

    await test.step("Read aloud speaks the answer's voice line, the run's spoken summary, with Speak answers off; while it speaks it is a pressed Stop square, and a press stops it", async () => {
      expect(await page.evaluate(() => window.localStorage.getItem("weft.assist.voice")), "Speak answers is off").toBeNull();
      expect(await spoken(), "nothing was said on its own").toEqual([]);
      const read = card.getByTestId(AM.readAloud);
      await expect(read).toHaveAttribute("aria-pressed", "false");
      await expect(read.locator("svg.lucide-volume-2")).toHaveCount(1);
      await read.click();
      await expect(read).toHaveAttribute("aria-pressed", "true");
      await expect(read).toHaveAttribute("title", "Stop reading aloud");
      await expect(read.locator("svg.lucide-square")).toHaveCount(1);
      // The voice line is the trace's spoken summary (Nitish, 2026-10-27), written for the ear, not the card's words.
      const said = (await weft.get<{ spoken: string | null }>(`/v1/agent/runs/${await asked[0]!}/trace`)).spoken;
      expect(said, "the run has a spoken summary").toMatch(/paychecks need review/);
      await expect.poll(spoken).toEqual([said]);
      await read.click();
      await expect(read).toHaveAttribute("aria-pressed", "false");
      await expect(read.locator("svg.lucide-volume-2")).toHaveCount(1);
      expect(await page.evaluate(() => (window.speechSynthesis as unknown as { speaking: boolean }).speaking), "the voice stopped").toBe(false);
      await expect(card, "the card stays").toBeVisible();
      // Pressed again, it starts again from the beginning.
      await read.click();
      await expect(read).toHaveAttribute("aria-pressed", "true");
      await expect.poll(async () => (await spoken()).length).toBe(2);
      // Escape's first layer is the speech.
      await page.keyboard.press("Escape");
      await expect(read).toHaveAttribute("aria-pressed", "false");
      await expect(card).toBeVisible();
    });

    await test.step("Read aloud closes the follow-up field's mic before it speaks: capture is closed while Weft speaks", async () => {
      const read = card.getByTestId(AM.readAloud);
      await card.getByTestId(A.mic).click();
      const listenPill = card.getByTestId(A.listenPill);
      await expect(listenPill).toBeVisible();
      await read.click();
      await expect(listenPill).toHaveCount(0);
      await expect(card.getByTestId(A.mic)).toHaveAttribute("aria-pressed", "false");
      await expect(read).toHaveAttribute("aria-pressed", "true");
      await expect.poll(async () => (await spoken()).length).toBe(3);
      await read.click();
      await expect(read).toHaveAttribute("aria-pressed", "false");
    });

    await test.step("a follow-up keeps the conversation's title in the header and its own question in the bubble; its Take me there goes there", async () => {
      const reply = card.getByTestId(A.reply);
      await reply.fill("Where is the audit log?");
      await reply.press("Enter");
      await expect(card.getByTestId(AM.summary)).toContainText("Every change is a row in the audit log");
      // Now the header names the conversation (by its first question), one line cut with an ellipsis; the bubble has the new question.
      const title = card.getByTestId(AM.cardTitle);
      await expect(title).toHaveText(question);
      expect(await title.evaluate((el) => el.scrollWidth > el.clientWidth), "cut with an ellipsis").toBe(true);
      await expect(card.getByTestId(AM.question)).toHaveText("Where is the audit log?");
      const row = card.getByTestId(AM.actions);
      await expect(row.getByTestId(A.chip)).toHaveCount(0);
      const place = row.getByTestId(A.place);
      await expect(place).toHaveText("Take me there");
      await expect(page).toHaveURL(/\/app\/payroll$/);
      await place.click();
      await expect(page).toHaveURL(/\/app\/audit$/);
    });

    await test.step("the card's one status region is the next turn's: after Take me there pointed, a follow-up's Working and answer are what it says", async () => {
      const status = card.getByTestId(A.pointed);
      // The ring arrived on the audit log and said what it showed. With no arrow and no label bubble (Nitish
      // 2026-10-27) the ring says it in its own status region, and the card's region keeps the turn's words.
      await expect(page.getByTestId(A.ring).getByRole("status")).toHaveText("Audit chain");
      await expect(status).toHaveText(/Every change is a row in the audit log/);
      const reply = card.getByTestId(A.reply);
      await reply.fill(question);
      await reply.press("Enter");
      await expect(card.getByTestId(AM.summary)).toHaveText(`${SEED.needsReview} paychecks need review on this draft.`);
      await expect(status).toHaveText(`${SEED.needsReview} paychecks need review on this draft.`);
      await page.keyboard.press("Escape");
    });
  });

  test("a short answer that names one record offers its one Show me chip in the action row; pressed, it shows that record and the panel stays closed", async ({ page }) => {
    // The archived answer actions on: the card's Show me chip is theirs.
    await answerActionsOn(page);
    await panelClosed(page);
    await watchCursorSurface(page);
    await openApp(page, "/app/audit");
    // A lookup that reads Lena Brooks's record and names her (scenarios/assist_person_title.json): one closing chip.
    await askHotkey(page, "What is Lena Brooks's job title?");
    const card = page.getByTestId(A.popover);
    await expect(card.getByTestId(AM.summary)).toContainText("Lena Brooks is");
    const row = card.getByTestId(AM.actions);
    const chip = row.getByTestId(A.chip);
    await expect(chip).toHaveCount(1);
    await expect(chip).toHaveText("Show me Lena Brooks");
    await expect(chip).toHaveAttribute("data-entity", "wrk_0026");
    // The chip takes the row's one place: no Take me there beside it; Copy and Read aloud come after it.
    await expect(row.getByTestId(A.place)).toHaveCount(0);
    const [c, copy, read] = [(await chip.boundingBox())!, (await row.getByTestId(AM.copy).boundingBox())!, (await row.getByTestId(AM.readAloud).boundingBox())!];
    expect(copy.x, "Copy after the chip").toBeGreaterThanOrEqual(c.x + c.width);
    expect(read.x, "Read aloud after Copy").toBeGreaterThan(copy.x);
    // Nothing moved on its own, and the one chip kept the answer in the card: the panel never opened.
    await page.waitForTimeout(500);
    await expect(page).toHaveURL(/\/app\/audit$/);
    await expect(panel(page)).toHaveCount(0);
    await chip.click();
    await expect(page).toHaveURL(/\/app\/people\/wrk_0026$/);
    await expect(page.getByTestId(A.ring)).toHaveCount(1);
    await expect(panel(page), "pressing it shows the record; the panel stays closed").toHaveCount(0);
    const log = await cursorSurface(page);
    expect(log.pills, "a short lookup: the pill only while it worked").toEqual(["working"]);
    expect(log.opened).toEqual([]);
  });

  test("Speak answers and Keep listening after a spoken answer are switches in the Viewing as menu that say their state; on, the card's answer is spoken and Read aloud stops it", async ({ page }) => {
    await panelClosed(page);
    await fakeVoiceOut(page);
    await openApp(page, "/app/payroll");
    const menuButton = page.getByTestId("viewing-as");
    const voice = page.getByTestId(A.voiceOut);
    const keep = page.getByTestId(A.keepListening);
    const stored = () => page.evaluate(() => [window.localStorage.getItem("weft.assist.voice"), window.localStorage.getItem("weft.assist.keepListening")]);

    await test.step("off by default: Speak answers says Off, and Keep listening is not there while answers are not spoken", async () => {
      await menuButton.click();
      await expect(voice).toHaveAttribute("role", "menuitemcheckbox");
      await expect(voice).toHaveAttribute("aria-checked", "false");
      await expect(voice).toContainText("Speak answers");
      await expect(voice).toContainText("Off");
      await expect(keep).toHaveCount(0);
    });

    await test.step("pressed, Speak answers says On and the menu stays open with Keep listening after a spoken answer, Off until pressed", async () => {
      await voice.click();
      await expect(voice).toHaveAttribute("aria-checked", "true");
      await expect(voice).toContainText("On");
      await expect(keep).toHaveAttribute("role", "menuitemcheckbox");
      await expect(keep).toHaveAttribute("aria-checked", "false");
      await expect(keep).toContainText("Keep listening after a spoken answer");
      await expect(keep).toContainText("Off");
      await keep.click();
      await expect(keep).toHaveAttribute("aria-checked", "true");
      await expect(keep).toContainText("On");
      expect(await stored()).toEqual(["on", "on"]);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
    });

    await test.step("on, the card's answer is spoken by itself: Read aloud is the pressed Stop square while it is, and a press stops it", async () => {
      await page.keyboard.press("ControlOrMeta+KeyJ");
      await page.getByTestId(A.input).fill("Where is the audit log?");
      await page.getByTestId(A.input).press("Enter");
      const card = page.getByTestId(A.popover);
      await expect(card.getByTestId(AM.summary)).toContainText("Every change is a row in the audit log");
      for (const id of [A.voiceOut, A.keepListening]) await expect(card.getByTestId(id)).toHaveCount(0);
      const read = card.getByTestId(AM.readAloud);
      await expect(read).toHaveAttribute("aria-pressed", "true");
      await expect.poll(() => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken.join(" "))).toContain("Every change is a row in the audit log");
      await read.click();
      await expect(read).toHaveAttribute("aria-pressed", "false");
      expect(await page.evaluate(() => (window.speechSynthesis as unknown as { speaking: boolean }).speaking)).toBe(false);
      await page.keyboard.press("Escape");
      await expect(card).toHaveCount(0);
    });

    await test.step("turned off again, Keep listening leaves the menu and the choice is kept", async () => {
      await menuButton.click();
      await voice.click();
      await expect(voice).toHaveAttribute("aria-checked", "false");
      await expect(voice).toContainText("Off");
      await expect(keep).toHaveCount(0);
      expect(await stored()).toEqual(["off", "on"]);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
    });
  });
});

test.describe("GP30 the status pill and its flight into the panel (Nitish 2026-10-27)", () => {
  test("a long answer: the panel stays closed while the pill works, then opens as the pill flies onto its turn over the 520 ms ease-out, and focus goes to the turn", async ({ page }) => {
    await panelClosed(page);
    await watchCursorSurface(page);
    await openApp(page, "/app");
    // The page sees nothing of the run until released (the run itself goes on): the pill works meanwhile.
    const release = await holdRunReads(page);
    const { runId } = await askHotkey(page, "How do I run payroll end to end?");
    const card = page.getByTestId(A.popover);
    const pill = card.getByTestId(AM.pill);

    await test.step("while it works: the pill at the cursor, focus on it, and the panel closed", async () => {
      await expect(pill).toHaveAttribute("data-state", "working");
      await expect(card).toHaveAttribute("data-form", "pill");
      await expect(card).toBeFocused();
      await page.waitForTimeout(800);
      await expect(panel(page), "the panel stays closed while the pill works").toHaveCount(0);
    });

    await test.step("the answer is in: the panel opens as the pill flies from the cursor onto the turn, and focus goes to its heading", async () => {
      const at = (await card.boundingBox())!;
      await release();
      const turn = turnOf(page, runId);
      await expect(turn.getByTestId(TID.agentAnswer)).toContainText("say walk me through it");
      await expect(page.getByTestId(A.popover), "the pill left the cursor").toHaveCount(0);
      await expect(turn.getByRole("heading")).toBeFocused();
      const log = await cursorSurface(page);
      expect(log.cards, "never shown in the card").toEqual([]);
      expect(log.pills, "no Ready in the panel pill: working, then the flight").toEqual(["working"]);
      expect(log.opened, "the panel opened only as the pill flew").toEqual(["flight"]);
      expect(log.flights).toHaveLength(1);
      const f = log.flights[0]!;
      expect(f).toMatchObject({ runId, duration: 520, easing: "cubic-bezier(.23,1,.32,1)" });
      // From the pill's rect ...
      for (const [a, b] of [[f.from!.left, at.x], [f.from!.top, at.y], [f.from!.width, at.width], [f.from!.height, at.height]] as const) expect(Math.abs(a - b)).toBeLessThanOrEqual(2);
      // ... to the turn's, in the panel.
      const t = (await turn.boundingBox())!, p = (await panel(page).boundingBox())!;
      expect(Math.abs(f.to!.left - t.x)).toBeLessThanOrEqual(2);
      expect(Math.abs(f.to!.width - t.width)).toBeLessThanOrEqual(2);
      expect(f.to!.left).toBeGreaterThanOrEqual(p.x - 1);
      expect(f.to!.top).toBeGreaterThanOrEqual(p.y - 1);
      await expect(page.getByTestId(AM.flight), "the flight is gone once it lands").toHaveCount(0);
      expect(await page.evaluate(() => window.localStorage.getItem("weft.agentOpen")), "an automatic open is not the person's preference").toBe("0");
    });
  });

  test("a hand-off: the pill works with the panel closed while the full agent works, and flies in when it answers, focus going from its Stop to the turn; follow-ups are the panel's", async ({ page, weft }) => {
    await panelClosed(page);
    await watchCursorSurface(page);
    await openApp(page, "/app");
    // The hand-off is seen at once; the full agent's answer waits until released.
    const release = await holdOtherRuns(page);
    const { runId, threadId } = await askHotkey(page, "Compare the last three pay runs and show me the outliers");
    const chatId = await eventually(() => weft.get<{ handoff?: { to: string | null } }>(`/v1/agent/runs/${runId}/trace`), (t) => t.handoff?.to ?? undefined, "the request is handed to the full agent");
    const card = page.getByTestId(A.popover);
    const pill = card.getByTestId(AM.pill);
    await expect(pill).toHaveAttribute("data-state", "working");
    expect(await pill.locator("svg.animate-spin").evaluate((el) => getComputedStyle(el).color), "the spinner is the agent colour").toBe(AGENT_RGB);
    await page.waitForTimeout(1_500);
    await expect(panel(page), "a hand-off no longer opens the panel while it works").toHaveCount(0);
    const stop = pill.getByTestId(A.stop);
    await stop.focus();
    await expect(stop).toBeFocused();
    await release();
    const turn = turnOf(page, chatId);
    await expect(turn.getByTestId(TID.agentAnswer)).toContainText("the open draft stands out");
    await expect(page.getByTestId(A.popover)).toHaveCount(0);
    // Focus was on the pill's Stop: it went to the turn's heading, not to the page body.
    await expect(turn.getByRole("heading")).toBeFocused();
    const log = await cursorSurface(page);
    expect(log.cards, "the answer never showed in the card").toEqual([]);
    expect(log.pills).toEqual(["working"]);
    expect(log.opened).toEqual(["flight"]);
    expect(log.flights.map((f) => f.runId)).toEqual([chatId]);

    await test.step("the follow-up is asked in the panel, in the same conversation, and answered there", async () => {
      const sent = page.waitForRequest(isAsk);
      const composer = page.getByTestId(TID.agentComposer);
      await composer.fill("Where is the audit log?");
      await composer.press("Enter");
      expect((await sent).postDataJSON() as Asked).toMatchObject({ source: "panel", threadId });
      await expect(panel(page).locator("article").last().getByTestId(TID.agentAnswer)).toContainText("Every change is a row in the audit log");
      await page.waitForTimeout(600);
      await expect(page.getByTestId(A.popover), "a follow-up in the panel is answered there, never at the cursor").toHaveCount(0);
    });
  });

  test("a hand-off whose full agent takes its time: pressed, the working pill opens the panel early on the turn's live work and flies in at once", async ({ page, weft }) => {
    await panelClosed(page);
    await watchCursorSurface(page);
    await openApp(page, "/app");
    const proposals = (await weft.proposals()).length;
    const { runId } = await askHotkey(page, "Give Felix Wainwright a raise of 2 percent from November 16");
    // The resolver hands the change to the full agent at once; its first model step is held (scenarios/chat_held_raise.json).
    const chatId = await eventually(() => weft.get<{ handoff?: { to: string | null } }>(`/v1/agent/runs/${runId}/trace`), (t) => t.handoff?.to ?? undefined, "the request is handed to the full agent");
    const card = page.getByTestId(A.popover);
    const pill = card.getByTestId(AM.pill);

    await test.step("the pill works: one line by the cursor with Stop, no card and no follow-up field, and the panel closed", async () => {
      await expect(pill).toHaveAttribute("data-state", "working");
      await expect(pill.getByTestId(A.stop)).toHaveAttribute("aria-label", "Stop");
      await expect(pill.getByTestId(AM.pillOpen)).toHaveAttribute("aria-label", "Open in panel");
      expect((await pill.boundingBox())!.height).toBeLessThanOrEqual(40);
      await expect(card.getByTestId(A.reply)).toHaveCount(0);
      await expect(card).toBeFocused();
      await page.waitForTimeout(1_500);
      await expect(panel(page)).toHaveCount(0);
      expect((await cursorSurface(page)).opened).toEqual([]);
    });

    await test.step("pressed, the pill flies into the panel at once, which opens on the turn's live work line with focus on its heading", async () => {
      await pill.getByTestId(AM.pillOpen).click();
      await expect(page.getByTestId(A.popover)).toHaveCount(0);
      const feed = feedOf(page, chatId);
      await expect(feed).toHaveAttribute("data-status", /queued|running/);
      await expect(turnOf(page, chatId).getByRole("heading")).toBeFocused();
      await expect(turnOf(page, chatId).getByRole("heading")).toContainText("Give Felix Wainwright a raise");
      const log = await cursorSurface(page);
      expect(log.opened).toEqual(["flight"]);
      expect(log.flights.map((f) => f.runId)).toEqual([chatId]);
      expect(log.cards).toEqual([]);
      expect(await page.evaluate(() => window.localStorage.getItem("weft.agentOpen"))).toBe("0");
    });

    await test.step("the task works on in the panel, where Stop task ends it before it writes anything; nothing comes back to the cursor", async () => {
      const feed = feedOf(page, chatId);
      await feed.getByTestId(CV.taskStop).click();
      await eventually(() => weft.get<{ status: string }>(`/v1/agent/runs/${chatId}`), (r) => (r.status === "cancelled" ? r : undefined), "the chat run ends cancelled");
      await expect(feed).toHaveAttribute("data-status", "cancelled");
      await page.waitForTimeout(600);
      await expect(page.getByTestId(A.popover)).toHaveCount(0);
      expect((await weft.proposals()).length, "no proposal was filed").toBe(proposals);
    });
  });

  test("a hand-off stopped from the pill's Stop with the keyboard: its own run is cancelled, the pill says so and keeps focus, the panel never opened, and pressed it takes focus to the turn", async ({ page, weft }) => {
    await panelClosed(page);
    await watchCursorSurface(page);
    // A recognizer that keeps listening and hears nothing, for the panel's mic.
    await fakeSpeech(page, "");
    await openApp(page, "/app");
    const proposals = (await weft.proposals()).length;
    const { runId } = await askHotkey(page, "Give Felix Wainwright a raise of 2 percent from November 16");
    const chatId = await eventually(() => weft.get<{ handoff?: { to: string | null } }>(`/v1/agent/runs/${runId}/trace`), (t) => t.handoff?.to ?? undefined, "the request is handed to the full agent");
    const pill = page.getByTestId(A.popover).getByTestId(AM.pill);
    await expect(pill).toHaveAttribute("data-state", "working");

    await test.step("the person opens the panel and uses its mic while the pill works: Escape is first the mic's, and the pill stays", async () => {
      await page.getByTestId(S.agentToggle).click();
      const composer = panel(page);
      await expect(turnOf(page, chatId)).toBeVisible();
      await composer.getByTestId(CV.mic).click();
      await expect(composer).toHaveAttribute("data-listening", "");
      await page.keyboard.press("Escape");
      await expect(composer).not.toHaveAttribute("data-listening", "");
      await expect(pill, "the first Escape was the mic's").toHaveAttribute("data-state", "working");
      await page.getByTestId(S.agentToggle).click();
      await expect(panel(page)).toHaveCount(0);
    });

    await test.step("Stop from the keyboard: the hand-off's own run is cancelled, nothing is filed, the pill says so and keeps focus", async () => {
      const cancel = page.waitForRequest(isCancel);
      const stop = pill.getByTestId(A.stop);
      await stop.focus();
      await page.keyboard.press("Enter");
      expect(new URL((await cancel).url()).pathname).toBe(`/api/v1/agent/runs/${chatId}/cancel`);
      await expect(pill).toHaveAttribute("data-state", "stopped");
      await expect(pill).toHaveText("Stopped. Nothing else changes.");
      // Stop went with the working line: focus is on the pill's own button, not dropped to the page body.
      await expect(pill).toBeFocused();
      await eventually(() => weft.get<{ status: string }>(`/v1/agent/runs/${chatId}`), (r) => (r.status === "cancelled" ? r : undefined), "the chat run ends cancelled");
      await page.waitForTimeout(600);
      // A stopped turn says so where the person stopped it: nothing flies, and the panel stays closed.
      await expect(panel(page)).toHaveCount(0);
      expect((await cursorSurface(page)).flights).toEqual([]);
      expect((await weft.proposals()).length, "no proposal was filed").toBe(proposals);
    });

    await test.step("pressed, the stopped pill takes focus to the turn's heading in the panel and closes", async () => {
      await pill.click();
      await expect(page.getByTestId(A.popover)).toHaveCount(0);
      await expect(feedOf(page, chatId)).toHaveAttribute("data-status", "cancelled");
      await expect(turnOf(page, chatId).getByRole("heading")).toBeFocused();
    });
  });

  test("a task that files a change flies in once it waits on the decision, and the panel shows its approval card; the pill never says a decision waits", async ({ page, weft }) => {
    await setCanPropose(page, true);
    try {
      await panelClosed(page);
      await watchCursorSurface(page);
      await openApp(page, "/app");
      const actions = (await weft.actions()).length;
      const { runId, lane } = await askHotkey(page, "Pay Hollis Grey an off-cycle bonus of $1,500.00 with payday Oct 27");
      expect(lane, "code read a change: the task lane").toBe("task");
      const p = await eventually(() => weft.proposals("pending"), (ps) => ps.find((x) => x.proposerRunId === runId), "the task files its card");
      const feed = feedOf(page, runId);
      await expect(feed.getByTestId(W3_CHAT_TID.card(p.id))).toBeVisible({ timeout: 30_000 });
      await expect(feed.getByTestId(TID.agentStatus)).toContainText("1 change needs you");
      await expect(page.getByTestId(A.popover)).toHaveCount(0);
      await expect(turnOf(page, runId).getByRole("heading")).toBeFocused();
      const log = await cursorSurface(page);
      expect(log.pills, "working, then the flight: no Needs your decision in the panel").toEqual(["working"]);
      expect(log.opened, "the panel opened only as the pill flew, once the task waited").toEqual(["flight"]);
      expect(log.flights.map((f) => f.runId)).toEqual([runId]);
      expect(log.cards, "the task never showed in the card").toEqual([]);
      expect(p.status).toBe("pending");
      expect((await weft.actions()).length, "proposed, nothing executed").toBe(actions);
    } finally {
      await setCanPropose(page, false);
    }
  });

  test("a question whose first step is held: pressed while it works, the pill opens the panel early on its live work, and its answer stays in the panel though it is short", async ({ page }) => {
    await panelClosed(page);
    await watchCursorSurface(page);
    await openApp(page, "/app/payroll");
    // A lookup whose first model step is held (scenarios/assist_held_count.json): no hand-off, the assist lane.
    const { runId, lane } = await askHotkey(page, "Take your time counting the paychecks that need review on the October 30 draft.");
    expect(lane ?? "assist").toBe("assist");
    const pill = page.getByTestId(A.popover).getByTestId(AM.pill);
    await expect(pill).toHaveAttribute("data-state", "working");
    await page.waitForTimeout(600);
    await expect(panel(page)).toHaveCount(0);
    await pill.click();
    await expect(page.getByTestId(A.popover)).toHaveCount(0);
    const feed = feedOf(page, runId);
    await expect(feed).toHaveAttribute("data-status", /queued|running/);
    await expect(turnOf(page, runId).getByRole("heading")).toBeFocused();
    // The turn is the panel's now: its Send is Stop while it works.
    await expect(page.getByTestId(CV.stopTurn)).toBeVisible();
    await expect(feed.getByTestId(TID.agentAnswer)).toContainText(`${SEED.needsReview} paychecks need review on this draft`, { timeout: 40_000 });
    await page.waitForTimeout(600);
    await expect(page.getByTestId(A.popover), "a short answer opened early in the panel stays there").toHaveCount(0);
    const log = await cursorSurface(page);
    expect(log.cards).toEqual([]);
    expect(log.flights.map((f) => f.runId)).toEqual([runId]);
  });

  test("a Stop pressed just as the answer lands: the run had already ended, so its answer shows in the card and the pill does not spin on", async ({ page, weft }) => {
    await panelClosed(page);
    await openApp(page, "/app/payroll");
    // The page sees nothing of the run, and the cancel waits too, so the run's end reaches the page while Stop is on its way.
    const release = await holdRunReads(page);
    let answerCancel: () => void = () => undefined;
    const cancelGate = new Promise<void>((r) => { answerCancel = r; });
    const cancelGlob = "**/api/v1/agent/runs/*/cancel";
    await page.route(cancelGlob, async (route) => { await cancelGate; await route.fallback(); });
    const { runId } = await askHotkey(page, "How many paychecks need review on the October 30 draft?");
    await eventually(() => weft.get<{ status: string }>(`/v1/agent/runs/${runId}`), (r) => (r.status === "done" ? r : undefined), "the run ends on the server");
    const card = page.getByTestId(A.popover);
    const pill = card.getByTestId(AM.pill);
    await expect(pill).toHaveAttribute("data-state", "working");
    const cancel = page.waitForRequest(isCancel);
    await pill.getByTestId(A.stop).click();
    expect(new URL((await cancel).url()).pathname).toBe(`/api/v1/agent/runs/${runId}/cancel`);
    await expect(pill.getByTestId(A.stop), "the Stop is on its way").toHaveAttribute("aria-disabled", "true");
    await release();
    await page.waitForTimeout(1_500);
    await expect(pill, "the answer waits for the cancel's answer").toHaveAttribute("data-state", "working");
    // The cancel answers with the run as it is, done: the run had ended, so its answer stands.
    answerCancel();
    await page.unroute(cancelGlob);
    await expect(card.getByTestId(AM.summary)).toHaveText(`${SEED.needsReview} paychecks need review on this draft.`);
    await expect(card.getByTestId(AM.pill)).toHaveCount(0);
    await expect(card.getByText("Stopped. Nothing else changes.")).toHaveCount(0);
    await page.keyboard.press("Escape");
  });

  test("a Stop pressed before the page saw the hand-off: the panel does not open, nothing says it works, and the card says it stopped", async ({ page, weft }) => {
    await panelClosed(page);
    await voiceAndKeepOn(page);
    await fakeVoiceOut(page, { holdMs: 300 });
    await watchCursorSurface(page);
    await openApp(page, "/app");
    // The page sees nothing of the run: the hand-off happens on the server while the pill still says Working.
    const release = await holdRunReads(page);
    const { runId } = await askHotkey(page, "Give Felix Wainwright a raise of 2 percent from November 16");
    const chatId = await eventually(() => weft.get<{ handoff?: { to: string | null } }>(`/v1/agent/runs/${runId}/trace`), (t) => t.handoff?.to ?? undefined, "the request is handed to the full agent");
    const card = page.getByTestId(A.popover);
    const pill = card.getByTestId(AM.pill);
    await expect(pill).toHaveAttribute("data-state", "working");
    const cancel = page.waitForRequest(isCancel);
    await pill.getByTestId(A.stop).click();
    // The assist run is the one the page knows; the server's cancel of a handed off assist run stops its chat run too.
    expect(new URL((await cancel).url()).pathname).toBe(`/api/v1/agent/runs/${runId}/cancel`);
    await expect(card.getByRole("paragraph").filter({ hasText: "Stopped. Nothing else changes." })).toBeVisible();
    await expect(card.getByTestId(A.reply)).toBeVisible();
    await eventually(() => weft.get<{ status: string }>(`/v1/agent/runs/${chatId}`), (r) => (r.status === "cancelled" ? r : undefined), "the chat run ends cancelled");
    // Now the hand-off reaches the page: it was stopped, so it is not handed over.
    await release();
    await page.waitForTimeout(2_000);
    await expect(panel(page), "the panel never opened").toHaveCount(0);
    expect(await spokenLines(page), "voice never said it was working on it").not.toContain("Working on it in the panel.");
    await expect(card.getByRole("paragraph").filter({ hasText: "Stopped. Nothing else changes." })).toBeVisible();
    expect((await cursorSurface(page)).opened).toEqual([]);
    await page.keyboard.press("Escape");
  });

  test("Keep listening after a spoken answer the panel holds: once its line is said, the panel's mic opens for the follow-up, which is asked in the panel", async ({ page }) => {
    await panelClosed(page);
    await voiceAndKeepOn(page);
    await fakeVoiceOut(page, { holdMs: 300 });
    await fakeSpeech(page, "How do I run payroll end to end?");
    await openApp(page, "/app/payroll");
    const spot = await besideHeading(page);
    await page.mouse.move(spot.x, spot.y);
    const accepted = page.waitForResponse((r) => isAsk(r.request()));
    await page.mouse.down({ button: "right" });
    await expect(page.getByTestId(A.input)).toHaveValue("How do I run payroll end to end?");
    await page.mouse.up({ button: "right" });
    const { threadId, runId } = (await (await accepted).json()) as { threadId: string; runId: string };
    // What the person says next, into the follow-up window.
    await page.evaluate(() => { (window as unknown as { __assistHeard: string }).__assistHeard = "Where is the audit log?"; });
    // The pill flies into the panel with the answer.
    await expect(turnOf(page, runId).getByTestId(TID.agentAnswer)).toContainText("say walk me through it");
    await expect(page.getByTestId(A.popover)).toHaveCount(0);
    // The answer's spoken line is said first (capture is closed while Weft speaks), then the panel's mic listens.
    await expect.poll(async () => (await spokenLines(page)).join(" ")).toContain("say walk me through it");
    await expect(panel(page)).toHaveAttribute("data-listening", "");
    const composer = page.getByTestId(TID.agentComposer);
    await expect(composer).toHaveValue("Where is the audit log?");
    // A pause never sends: the person does, and the follow-up is the panel's, spoken, in the same conversation.
    const sent = page.waitForRequest(isAsk);
    await page.getByTestId(TID.agentSend).click();
    expect((await sent).postDataJSON() as Asked).toMatchObject({ text: "Where is the audit log?", source: "panel", spoken: true, threadId });
    await expect(panel(page).locator("article").last().getByTestId(TID.agentAnswer)).toContainText("Every change is a row in the audit log");
  });

  test("on the Agent page, which has no panel, a long answer lands in the page's own feed: the pill flies onto its turn there", async ({ page }) => {
    await panelClosed(page);
    await watchCursorSurface(page);
    await openApp(page, "/app/agent");
    const { runId } = await askHotkey(page, "How do I run payroll end to end?");
    const turn = page.locator(`[data-testid="${P.turn}"][data-run-id="${runId}"]`);
    await expect(turn.getByTestId(TID.agentAnswer)).toContainText("say walk me through it");
    await expect(page.getByTestId(A.popover)).toHaveCount(0);
    await expect(turn.locator("[data-turn-heading]")).toBeFocused();
    // Never the side panel here: the page's feed takes the turn.
    await expect(panel(page)).toHaveCount(0);
    const log = await cursorSurface(page);
    expect(log.cards, "never shown in the card").toEqual([]);
    expect(log.pills, "no Ready below pill").toEqual(["working"]);
    expect(log.flights.map((f) => f.runId)).toEqual([runId]);
    const box = (await turn.boundingBox())!;
    expect(Math.abs(log.flights[0]!.to!.left - box.x), "it lands on the turn in the page's feed").toBeLessThanOrEqual(2);
  });

  test("in a conversation with earlier turns, a hand-off's answer is brought into view in the open panel as it lands, unless the person scrolled the panel meanwhile", async ({ page, weft }) => {
    await panelClosed(page);
    await openApp(page, "/app");
    const card = page.getByTestId(A.popover);
    const pill = card.getByTestId(AM.pill);
    // Earlier turns that fill the panel (the first opens it as the pill flies in): the next turn starts at the bottom
    // of a panel already scrolled to its end.
    const earlier: { runId: string; threadId: string }[] = [];
    for (let i = 0; i < 2; i++) {
      earlier.push(await askHotkey(page, "How do I run payroll end to end?"));
      await expect(feedOf(page, earlier[i]!.runId).getByTestId(TID.agentAnswer)).toContainText("say walk me through it");
      await expect(card).toHaveCount(0);
    }
    const first = earlier[0]!;
    expect(await panel(page).evaluate((el) => { const b = el.querySelector(":scope > .overflow-y-auto")!; return b.scrollHeight > b.clientHeight + 100; }), "the earlier turns overflow the panel").toBe(true);
    const handOff = async (): Promise<{ chatId: string; release: () => Promise<void> }> => {
      const release = await holdOtherRuns(page, earlier.map((x) => x.runId));
      const { runId, threadId } = await askHotkey(page, "Compare the last three pay runs and show me the outliers");
      expect(threadId, "the question continues the conversation").toBe(first.threadId);
      const chatId = await eventually(() => weft.get<{ handoff?: { to: string | null } }>(`/v1/agent/runs/${runId}/trace`), (t) => t.handoff?.to ?? undefined, "the request is handed to the full agent");
      await expect(turnOf(page, chatId)).toBeVisible();
      await expect(pill).toHaveAttribute("data-state", "working");
      return { chatId, release };
    };

    await test.step("the answer lands seconds after the turn's work line, below it: the open panel follows the turn, so the answer is in view once the pill flies in", async () => {
      const { chatId, release } = await handOff();
      // The scroll made when the turn came is long over by the time its answer comes.
      await page.waitForTimeout(1_000);
      await release();
      const answer = feedOf(page, chatId).getByTestId(TID.agentAnswer);
      await expect(answer).toContainText("the open draft stands out");
      await expect(card).toHaveCount(0);
      await expect.poll(() => inPanelView(answer), { message: "the new answer shows in the panel, not below its fold" }).toBe(true);
    });

    await test.step("a person who scrolls the panel while the turn works keeps where they scrolled to when the answer lands", async () => {
      const { chatId, release } = await handOff();
      const box = (await panel(page).boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, -400);
      await expect.poll(() => inPanelView(turnOf(page, chatId)), { message: "the person scrolled up, away from the new turn" }).toBe(false);
      const at = await panelScroll(page);
      await release();
      await expect(feedOf(page, chatId).getByTestId(TID.agentAnswer)).toContainText("the open draft stands out");
      await expect(card).toHaveCount(0);
      await page.waitForTimeout(800);
      expect(Math.abs((await panelScroll(page)) - at), "the panel did not move under the person").toBeLessThanOrEqual(2);
    });
  });

  test("New conversation pressed in the panel while the pill works: the pill still lands on the answer, its conversation brought back", async ({ page, weft }) => {
    await panelClosed(page);
    await openApp(page, "/app");
    const release = await holdOtherRuns(page);
    const { runId, threadId } = await askHotkey(page, "Compare the last three pay runs and show me the outliers");
    const chatId = await eventually(() => weft.get<{ handoff?: { to: string | null } }>(`/v1/agent/runs/${runId}/trace`), (t) => t.handoff?.to ?? undefined, "the request is handed to the full agent");
    const pill = page.getByTestId(A.popover).getByTestId(AM.pill);
    // The person opens the panel on the turn and starts a new conversation there while the pill works.
    await page.getByTestId(S.agentToggle).click();
    await expect(turnOf(page, chatId)).toBeVisible();
    await panel(page).getByTestId(CV.newConversation).click();
    await expect(panel(page).locator("article")).toHaveCount(0);
    await expect(pill, "a press in the panel leaves the working pill").toHaveAttribute("data-state", "working");
    await release();
    // The pill flies in and brings the turn's conversation back, with the answer.
    await expect(turnOf(page, chatId).getByTestId(TID.agentAnswer)).toContainText("the open draft stands out");
    await expect(page.getByTestId(A.popover)).toHaveCount(0);
    await expect(turnOf(page, chatId).getByRole("heading")).toContainText("Compare the last three pay runs");
    // The panel holds that conversation again: a follow-up there continues it.
    const sent = page.waitForRequest(isAsk);
    const composer = page.getByTestId(TID.agentComposer);
    await composer.fill("Where is the audit log?");
    await composer.press("Enter");
    expect((await sent).postDataJSON() as Asked).toMatchObject({ source: "panel", threadId });
  });

  test("a ring up as the pill lands: the flight goes once it has landed, and the ring stays on what it shows", async ({ page, weft }) => {
    await panelClosed(page);
    await weft.post("/v1/routines/rt_time_off_requests/trigger", {});
    const prp = await eventually(() => weft.proposals("pending"), (ps) => ps.find((p) => p.command === "time_off.decide"), "Ruth's time-off decision in the Inbox");
    await openApp(page, "/app/inbox");
    await viewAs(page, "dana");
    await expect(page.getByTestId(tid.inboxCard(prp.id))).toBeVisible();
    await page.mouse.move(760, 140);
    await askHotkey(page, "Where do I approve Ruth's time off?");
    await expect(page.getByTestId(A.ring)).toHaveAttribute("data-label", "Approve it here");
    await expect(panel(page).locator("article").last().getByTestId(TID.agentAnswer)).toContainText("Time-off decisions wait in the Inbox");
    await expect(page.getByTestId(A.popover)).toHaveCount(0);
    // The first flight and the first ring were both React key 1: the flight once stayed on screen after it landed.
    await expect(page.getByTestId(AM.flight)).toHaveCount(0);
    await expect(page.getByTestId(A.ring)).toHaveCount(1);
  });

  test("pressed after the person asked something in another conversation, the working pill brings its turn's conversation back and lands on the turn", async ({ page, weft }) => {
    await panelClosed(page);
    await openApp(page, "/app");
    const release = await holdOtherRuns(page);
    const { runId } = await askHotkey(page, "Compare the last three pay runs and show me the outliers");
    const chatId = await eventually(() => weft.get<{ handoff?: { to: string | null } }>(`/v1/agent/runs/${runId}/trace`), (t) => t.handoff?.to ?? undefined, "the request is handed to the full agent");
    const pill = page.getByTestId(A.popover).getByTestId(AM.pill);
    await page.getByTestId(S.agentToggle).click();
    await expect(turnOf(page, chatId)).toBeVisible();
    await panel(page).getByTestId(CV.newConversation).click();
    // A question of the person's own there: the conversation the panel shows is no longer empty.
    const composer = page.getByTestId(TID.agentComposer);
    await composer.fill("Where is the audit log?");
    await composer.press("Enter");
    await expect(panel(page).locator("article")).toHaveCount(1);
    await expect(turnOf(page, chatId)).toHaveCount(0);
    await expect(pill).toHaveAttribute("data-state", "working");
    // Pressed, the pill brings the turn's conversation back with focus on the turn (it once flew into the other one,
    // with nothing left that led back to the turn).
    await pill.getByTestId(AM.pillOpen).click();
    await expect(page.getByTestId(A.popover)).toHaveCount(0);
    await expect(turnOf(page, chatId).getByRole("heading")).toContainText("Compare the last three pay runs");
    await expect(turnOf(page, chatId).getByRole("heading")).toBeFocused();
    await release();
    await expect(turnOf(page, chatId).getByTestId(TID.agentAnswer)).toContainText("the open draft stands out");
  });

  test("on the Agent page, Escape in a menu the person opened while the pill works closes the menu and leaves the pill working, with nothing cancelled; the next Escape is the cursor's", async ({ page, weft }) => {
    await panelClosed(page);
    await openApp(page, "/app/agent");
    // The pill opens where the pointer is, clear of the conversation's title.
    await page.mouse.move(760, 560);
    const card = page.getByTestId(A.popover);
    const pill = card.getByTestId(AM.pill);
    const menu = page.getByRole("menu");
    const cancels: string[] = [];
    page.on("request", (r) => { if (isCancel(r)) cancels.push(new URL(r.url()).pathname); });
    // A conversation is open, so its title menu (Rename, Open in panel, Archive, Delete) is there.
    const first = await askHotkey(page, "Where is the audit log?");
    await expect(card.getByTestId(AM.summary)).toContainText("Every change is a row in the audit log");
    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`[?&]thread=${first.threadId}`));
    const titleMenu = page.getByTestId(L.titleMenu);

    await test.step("a question that works (its reads held): the menu takes the Escape, and the question is not cancelled", async () => {
      const release = await holdRunReads(page);
      const { runId } = await askHotkey(page, "Where is the audit log?");
      await expect(pill).toHaveAttribute("data-state", "working");
      await titleMenu.click();
      await expect(menu).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(pill).toHaveAttribute("data-state", "working");
      await page.waitForTimeout(400);
      expect(cancels, "the menu's Escape cancels nothing").toEqual([]);
      // Focus is back on the menu's button: the next Escape is the cursor's, which closes the pill and ends the question.
      await page.keyboard.press("Escape");
      await expect(card).toHaveCount(0);
      await expect.poll(() => cancels).toEqual([`/api/v1/agent/runs/${runId}/cancel`]);
      await release();
    });

    await test.step("a hand-off that works: the menu takes the Escape and the pill keeps working, until its own Stop", async () => {
      const { runId } = await askHotkey(page, "Give Felix Wainwright a raise of 2 percent from November 16");
      const chatId = await eventually(() => weft.get<{ handoff?: { to: string | null } }>(`/v1/agent/runs/${runId}/trace`), (t) => t.handoff?.to ?? undefined, "the request is handed to the full agent");
      await expect(pill).toHaveAttribute("data-state", "working");
      const before = cancels.length;
      await titleMenu.click();
      await expect(menu).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await page.waitForTimeout(400);
      await expect(pill, "the first Escape was the menu's").toHaveAttribute("data-state", "working");
      expect(cancels.length).toBe(before);
      await pill.getByTestId(A.stop).click();
      await expect(pill).toHaveAttribute("data-state", "stopped");
      expect(cancels.at(-1)).toBe(`/api/v1/agent/runs/${chatId}/cancel`);
    });
  });

  test("Speak answers on in a browser with no voice: the answer's turn in the panel, where the pill flew, says spoken answers are not available here", async ({ page }) => {
    await panelClosed(page);
    await page.addInitScript(() => { try { window.localStorage.setItem("weft.assist.voice", "on"); } catch { /* storage blocked */ } });
    await fakeVoiceOut(page, { noVoice: true });
    await openApp(page, "/app");
    const { runId } = await askHotkey(page, "How do I run payroll end to end?");
    const feed = feedOf(page, runId);
    await expect(feed.getByTestId(TID.agentAnswer)).toContainText("say walk me through it");
    await expect(page.getByTestId(A.popover)).toHaveCount(0);
    const note = feed.getByTestId(A.note);
    await expect(note).toHaveText("Spoken answers are not available in this browser.");
    await expect(note.locator("xpath=..")).toHaveAttribute("role", "status");
  });

  test("the card shrinks to the pill and grows back over the 220 ms ease-out, from the composer too, and a long follow-up's pill flies into the panel", async ({ page }) => {
    await panelClosed(page);
    await watchCursorSurface(page);
    await openApp(page, "/app/payroll");
    await askHotkey(page, "Where is the audit log?");
    const card = page.getByTestId(A.popover);
    await expect(card.getByTestId(AM.summary)).toContainText("Every change is a row in the audit log");
    const accepted = page.waitForResponse((r) => isAsk(r.request()));
    const reply = card.getByTestId(A.reply);
    await reply.fill("How do I run payroll end to end?");
    await reply.press("Enter");
    const { runId } = (await (await accepted).json()) as { runId: string };
    await expect(feedOf(page, runId).getByTestId(TID.agentAnswer)).toContainText("say walk me through it");
    await expect(page.getByTestId(A.popover)).toHaveCount(0);
    const { morphs, flights } = await cursorSurface(page);
    // The composer (360 px) shrank into the working pill (300 px), the pill grew into the card, and the long follow-up
    // shrank the card back into the pill, which then flew into the panel.
    expect(morphs.map((m) => m.form)).toEqual(["pill", "card", "pill"]);
    for (const m of morphs) expect(m).toMatchObject({ duration: 220, easing: "cubic-bezier(.23,1,.32,1)" });
    expect(morphs.map((m) => [m.fromWidth, m.toWidth])).toEqual([["360px", "300px"], ["300px", "360px"], ["360px", "300px"]]);
    expect(flights.map((f) => [f.runId, f.duration, f.easing])).toEqual([[runId, 520, "cubic-bezier(.23,1,.32,1)"]]);
  });

  test("under reduced motion the card and the pill change with no motion, and nothing flies: the pill goes and the panel opens", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await panelClosed(page);
    await watchCursorSurface(page);
    await openApp(page, "/app/payroll");
    await askHotkey(page, "Where is the audit log?");
    const card = page.getByTestId(A.popover);
    await expect(card.getByTestId(AM.summary)).toContainText("Every change is a row in the audit log");
    expect(await card.evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
    const accepted = page.waitForResponse((r) => isAsk(r.request()));
    const reply = card.getByTestId(A.reply);
    await reply.fill("How do I run payroll end to end?");
    await reply.press("Enter");
    const { runId } = (await (await accepted).json()) as { runId: string };
    await expect(feedOf(page, runId).getByTestId(TID.agentAnswer)).toContainText("say walk me through it");
    await expect(page.getByTestId(A.popover)).toHaveCount(0);
    await expect(page.getByTestId(AM.flight)).toHaveCount(0);
    const log = await cursorSurface(page);
    expect(log.morphs, "no morph ran").toEqual([]);
    expect(log.flights, "nothing flew").toEqual([]);
    // The pill still took the card's place: working, the card, working again; then it went as the panel opened.
    expect(log.pills).toEqual(["working", "working"]);
    expect(log.opened).toEqual(["none"]);
    await expect(turnOf(page, runId).getByRole("heading")).toBeFocused();
  });
});
