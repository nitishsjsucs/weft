// GP30. Agent mode at the cursor (UI revamp, Nitish 2026-10-26, feature 1; contracts ext/agent-mode.ts). A quick
// right-click starts agent mode at once (no menu, no icon following the pointer): the cursor becomes the agent cursor
// (lucide's MousePointer2 in the red-orange agent colour with a white fill, its hotspot at the tip), a composer opens
// about the thing under it, the thing under the cursor is outlined, and a left click asks about what it clicks instead
// of clicking the page, until Escape. Shift and right-click is the browser's own menu. Holding the right button talks
// ("Talking… release to send"), sent on release; a double right-click listens hands-free, where pauses never send and
// a second double right-click or Enter does, and Escape cancels. A small spinner beside the cursor says it thinks.
// The answer is a dialogue next to the cursor: a summary of four lines at most that says what it is about, "View
// more details" (the panel opens only then) and a follow-up field, with no buttons that act. Speech recognition is a
// stand-in that hears a fixed transcript and keeps listening until the page stops it. Scripted provider.
import type { Page } from "@playwright/test";
import { expect, openApp, SEED, test, TID, tid } from "./fixtures";
import { W3_SHELL_TID as S } from "../packages/contracts/src/w3/testids-shell";
import { CHAT_TURN_TID as CT } from "../packages/contracts/src/ext/chat-turn";
import { ASSIST_TID as A } from "../packages/contracts/src/ext/assist";
import { AGENT_MODE_TID as AM } from "../packages/contracts/src/ext/agent-mode";
import { fakeSpeech } from "./assist-stubs";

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
      // Get to agent mode with nothing else of the assistant's open: ask, then View more details.
      await page.keyboard.press("Escape");
      await page.waitForTimeout(450);
      await page.mouse.click(spot.x, spot.y, { button: "right" });
      await page.getByTestId(A.input).fill("Compare the last three pay runs");
      await page.getByTestId(A.input).press("Enter");
      await page.getByTestId(AM.details).click();
      await expect(panel(page)).toBeVisible();
      await expect(page.getByTestId(A.popover)).toHaveCount(0);
      await expect(agentMode(page)).toHaveCount(1);
      await page.keyboard.press("ControlOrMeta+k");
      await expect(page.getByTestId(TID.cmdkInput)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId(TID.cmdkInput)).toBeHidden();
      await expect(agentMode(page), "the first Escape was the menu's").toHaveCount(1);
    });

    await test.step("the panel's citation hover card is the panel's: its Open link navigates", async () => {
      const chip = panel(page).getByTestId("agent-answer-cite").first();
      await expect(chip).toBeVisible();
      await chip.hover();
      const hover = page.getByTestId(CT.citeCard);
      await expect(hover).toBeVisible();
      await hover.getByRole("link", { name: "Open" }).click();
      await expect(page).toHaveURL(/\/app\/runs\/run_\d+/);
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

  test("after View more details on the Agent page, the reading pane keeps its own buttons in agent mode (Copy acts), and Esc leaves the page mic first", async ({ page }) => {
    await panelClosed(page);
    await fakeSpeech(page, "");
    await openApp(page, "/app/agent");
    // The Agent page has no heading to point beside: a right press anywhere in the window starts agent mode.
    await page.mouse.click(760, 420, { button: "right" });
    await expect(agentMode(page)).toHaveCount(1);
    await page.getByTestId(A.input).fill("Where is the audit log?");
    await page.getByTestId(A.input).press("Enter");
    await expect(page.getByTestId(AM.summary)).toContainText("Every change is a row in the audit log");
    await page.getByTestId(AM.details).click();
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

  test("the answer is a dialogue: a summary of four lines at most, View more details opens the panel only then, and a follow-up field", async ({ page }) => {
    await panelClosed(page);
    await openApp(page, "/app");
    const spot = await besideHeading(page);
    await page.mouse.move(spot.x, spot.y);

    await test.step("while it works the cue beside the cursor is a small spinner", async () => {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((r) => { release = r; });
      await page.route("**/api/v1/agent/runs", async (route) => { if (route.request().method() === "POST") await gate; await route.fallback(); });
      await page.mouse.click(spot.x, spot.y, { button: "right" });
      await page.getByTestId(A.input).fill("How do I run payroll end to end?");
      await page.getByTestId(A.input).press("Enter");
      await expect(page.getByTestId(AM.cue)).toHaveAttribute("data-cue", "think");
      await expect(page.getByTestId(AM.spinner)).toBeVisible();
      release();
      await page.unroute("**/api/v1/agent/runs");
    });

    await test.step("the dialogue gives the summary in its own words, with no buttons that act; the panel stays closed", async () => {
      const card = page.getByTestId(A.popover);
      const summary = card.getByTestId(AM.summary);
      await expect(summary).toContainText("say walk me through it");
      await expect(summary).not.toContainText("in the panel");
      const lines = await summary.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));
      expect(lines).toBeLessThanOrEqual(4);
      await expect(card.getByTestId(AM.details)).toHaveText("View more details");
      await expect(card.getByTestId(A.reply)).toHaveAttribute("placeholder", "Ask a follow-up...");
      for (const id of [A.chip, A.choice, A.place, A.toPanel, A.card]) await expect(card.getByTestId(id)).toHaveCount(0);
      await expect(card.getByRole("button", { name: /Approve|Deny|Open run|Show me|Take me there/ })).toHaveCount(0);
      await expect(page.getByTestId(AM.cue)).toHaveAttribute("data-cue", "mode");
      await page.waitForTimeout(800);
      await expect(panel(page)).toHaveCount(0);
    });

    await test.step("the follow-up field continues the same conversation, in the dialogue", async () => {
      const first = (await page.request.get("/api/v1/agent/runs?trigger=chat&limit=1", { headers: { "x-weft-principal": "usr_dana" } }).then((r) => r.json())) as { data: { threadId: string | null }[] };
      const sent = page.waitForRequest(isAsk);
      const reply = page.getByTestId(A.reply);
      await reply.fill("Where is the audit log?");
      await reply.press("Enter");
      const body = (await sent).postDataJSON() as Asked;
      expect(body.threadId).toBe(first.data[0]!.threadId);
      await expect(page.getByTestId(AM.summary)).toContainText("Every change is a row in the audit log");
      await expect(panel(page)).toHaveCount(0);
    });

    await test.step("View more details opens the panel on the full answer, and the person's panel preference is not written", async () => {
      await page.getByTestId(AM.details).click();
      await expect(panel(page)).toBeVisible();
      await expect(page.getByTestId(A.popover)).toHaveCount(0);
      const turn = panel(page).locator("article").last();
      await expect(turn.getByRole("heading")).toBeFocused();
      await expect(turn.getByTestId(TID.agentAnswer)).toContainText("Every change is a row in the audit log");
      expect(await page.evaluate(() => window.localStorage.getItem("weft.agentOpen"))).toBe("0");
      await page.keyboard.press("Escape");
    });
  });
});
