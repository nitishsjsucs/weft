// GP34. The answer's reading (Nitish, 2026-10-27; apps/web agent/answer-view.tsx, turn.tsx SourceLabel). The agent
// writes several items as bullets, each starting with a bold label naming the item: that label is the link to the
// bullet's source, going where its chip would (this tab, the panel left open, the thing ringed in the agent red-orange
// until the person clicks or scrolls) with the same hover card, and the bullet shows no chip; a label with no source
// with a page stays plain bold, and any other line keeps one chip at most. Prose and list items read at a line height
// of 1.5 with 0.75em between paragraphs and between items, in a column near 68 characters, and a group label has a
// little more room above it. Voice says the run's spoken summary (the trace's `spoken`; when the trace has none, the
// words the app asks the server for once, POST /v1/agent/runs/:id/spoken) and never that the agent is working on it
// or where the answer is. scenarios/assist_answer_labels.json
// answers in labelled bullets under two group labels: Ruth Okoro's request (records.get), the last three pay runs
// (payroll.list_runs) and the tax rates (tax.get_rates, no page to open). Speech synthesis is a stand-in that records
// what it says (e2e/assist-stubs.ts). 1440 by 900 only.
import type { Locator, Page } from "@playwright/test";
import { eventually, expect, openApp, test, TID } from "./fixtures";
import { CHAT_TURN_TID as CT } from "../packages/contracts/src/ext/chat-turn";
import { ASSIST_TID as A } from "../packages/contracts/src/ext/assist";
import { AGENT_MODE_TID as AM } from "../packages/contracts/src/ext/agent-mode";
import { fakeVoiceOut } from "./assist-stubs";

const QUESTION = "What waits on Ruth's request, the pay runs and the rates, item by item?";
const LABEL = "agent-answer-label";
const CHIP = "agent-answer-cite";
const isAsk = (r: { method(): string; url(): string }) => r.method() === "POST" && /\/api\/v1\/agent\/runs$/.test(new URL(r.url()).pathname);
const panel = (page: Page): Locator => page.locator("[data-agent-panel]");
const lastTurn = (page: Page): Locator => panel(page).locator("article").last();
const voiceOn = (page: Page) => page.addInitScript(() => { try { window.localStorage.setItem("weft.assist.voice", "on"); } catch { /* storage blocked */ } });
/** Everything voice out said, as one string (an answer may be said in more than one utterance). */
const heard = (page: Page) => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken.join(" ").replace(/\s+/g, " "));
const said = (page: Page) => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken);
/** The lines voice out no longer says (Nitish, 2026-10-27). */
const REMOVED = /Working on it|The rest is (?:in the panel|below)/;

/** Asks in the panel's composer and waits for the turn to settle; returns the accepted run and its answer. */
async function askPanel(page: Page, question: string): Promise<{ runId: string; threadId: string; lane?: string; answer: Locator }> {
  const composer = page.getByTestId(TID.agentComposer);
  await expect(composer).toBeVisible();
  const accepted = page.waitForResponse((r) => isAsk(r.request())).then(async (r) => (await r.json()) as { runId: string; threadId: string; lane?: string });
  await composer.fill(question);
  await composer.press("Enter");
  const run = await accepted;
  const turn = lastTurn(page);
  await expect(turn.getByTestId(TID.agentStatus)).toHaveAttribute("data-status", /done|waiting/, { timeout: 30_000 });
  return { ...run, answer: turn.getByTestId(TID.agentAnswer) };
}

type TracedRun = { id: string; status?: string; mode?: string; summary?: string | null };
/**
 * The trace's spoken summary, stood in for each run that answered (`spoken` picks it from the run, so no answer can
 * arrive before its line is chosen; undefined leaves the server's own): the field the agent fills (contracts
 * ext/spoken.ts), so the page is checked on what it does with it.
 */
async function speakAs(page: Page, spoken: (run: TracedRun) => string | null | undefined): Promise<void> {
  await page.route("**/api/v1/agent/runs/*/trace*", async (route) => {
    const res = await route.fetch();
    const body = (await res.json().catch(() => null)) as { run?: TracedRun; spoken?: string | null } | null;
    const s = body?.run && ["done", "waiting"].includes(body.run.status ?? "") ? spoken(body.run) : undefined;
    if (s === undefined) { await route.fulfill({ response: res }); return; }
    await route.fulfill({ response: res, json: { ...body, spoken: s } });
  });
}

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

/** The answer's reading as the browser lays it out: line heights, the gaps, the column in characters, the group label's room. */
async function reading(answer: Locator) {
  return answer.evaluate((root) => {
    const px = (v: string) => parseFloat(v);
    const p = root.querySelector<HTMLElement>(":scope > p:not([data-answer-head])")!;
    const li = root.querySelectorAll<HTMLElement>(":scope > ul > li");
    const head = root.querySelectorAll<HTMLElement>(":scope > p[data-answer-head]")[1]!;
    const font = getComputedStyle(p).font;
    const probe = document.createElement("span");
    probe.style.cssText = `font:${font};position:absolute;visibility:hidden;white-space:pre`;
    probe.textContent = "0".repeat(100);
    document.body.append(probe);
    const ch = probe.getBoundingClientRect().width / 100;
    probe.remove();
    const size = px(getComputedStyle(p).fontSize);
    const box = (el: Element) => el.getBoundingClientRect();
    return {
      size,
      pLine: px(getComputedStyle(p).lineHeight) / size,
      liLine: px(getComputedStyle(li[0]!).lineHeight) / px(getComputedStyle(li[0]!).fontSize),
      blockGap: px(getComputedStyle(root).rowGap) / size,
      itemGap: (box(li[1]!).top - box(li[0]!).bottom) / size,
      columnCh: px(getComputedStyle(p).maxWidth) / ch,
      aboveHead: (box(head).top - box(head.previousElementSibling!).bottom) / size,
      belowHead: (box(head.nextElementSibling!).top - box(head).bottom) / size,
    };
  });
}

test.describe("GP34 the answer's reading", () => {
  // speakAs's trace route may still be fetching when a test ends; drop it quietly so it cannot fail the run afterwards.
  test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: "ignoreErrors" }); });
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => { try { localStorage.setItem("weft.agentOpen", "1"); } catch { /* storage blocked */ } });
  });

  test("a labelled bullet's bold label goes to its source in this tab with the thing ringed, by mouse and by keyboard; the bullet has no chip, a label with no source stays plain, and another line keeps one chip", async ({ page, weft }) => {
    await openApp(page, "/app");
    const { runId, answer } = await askPanel(page, QUESTION);
    await expect(answer).toContainText("Here is what waits on you, item by item.");
    const labels = answer.getByTestId(LABEL);
    const items = answer.locator("li");

    await test.step("each labelled bullet's label is a link named for it and where it goes, and the bullet shows no chip", async () => {
      await expect(labels).toHaveCount(2);
      await expect(labels.nth(0)).toHaveText("Ruth Okoro's time off");
      await expect(labels.nth(0)).toHaveAttribute("href", "/app/time-off?request=tor_0003");
      await expect(labels.nth(1)).toHaveText("Recent pay runs");
      await expect(labels.nth(1)).toHaveAttribute("href", "/app/payroll");
      await expect(answer.getByRole("link", { name: "Ruth Okoro's time off. Opens Time Off at this request", exact: true })).toHaveCount(1);
      await expect(items).toHaveCount(3);
      for (const i of [0, 1]) await expect(items.nth(i).getByTestId(CHIP), "a labelled bullet has no chip").toHaveCount(0);
      // Code built the targets on the server; the label is where the bullet's own citation goes.
      const t = await weft.get<{ sources: { cite: string; nth: number; route: string }[] }>(`/v1/agent/runs/${runId}/trace`);
      expect(t.sources.map((s) => s.route)).toEqual(["/app/time-off?request=tor_0003", "/app/payroll", "/app/time-off?request=tor_0003", "/app/payroll"]);
    });

    await test.step("the tax rates have no page to open: their label stays plain bold, with no link and no chip", async () => {
      const rates = items.nth(2);
      await expect(rates).toContainText("Tax rates: the employer rates in effect are the ones on file.");
      await expect(rates.locator("strong")).toHaveText("Tax rates");
      await expect(rates.getByRole("link")).toHaveCount(0);
      await expect(rates.getByTestId(CHIP)).toHaveCount(0);
    });

    await test.step("a line that is no labelled item keeps one chip, though it cites two sources", async () => {
      const line = answer.locator("p").filter({ hasText: "what need you" });
      await expect(line.getByTestId(CHIP)).toHaveCount(1);
      await expect(line.getByTestId(CHIP)).toHaveText("Ruth Okoro's time off");
      await expect(answer.getByTestId(CHIP)).toHaveCount(1);
    });

    await test.step("it reads as text: the answer's colour and weight, a quiet underline on hover, and the same hover card as a chip", async () => {
      const label = labels.nth(0);
      const look = () => label.evaluate((el) => { const s = getComputedStyle(el), t = getComputedStyle(el.closest("li")!); return { color: s.color, text: t.color, weight: getComputedStyle(el.querySelector("strong")!).fontWeight, line: s.textDecorationLine, bg: s.backgroundColor }; });
      const rest = await look();
      expect(rest.color, "the answer's own colour").toBe(rest.text);
      expect(rest.weight).toBe("600");
      expect(rest.line).toBe("none");
      expect(rest.bg).toBe("rgba(0, 0, 0, 0)");
      await label.hover();
      await expect.poll(async () => (await look()).line).toBe("underline");
      const card = page.getByTestId(CT.citeCard);
      await expect(card).toBeVisible();
      await expect(card.getByTestId(CT.citeWhere)).toHaveText("Opens Time Off at this request");
      await expect(card.getByRole("link", { name: "Open" })).toHaveAttribute("href", "/app/time-off?request=tor_0003");
      await page.mouse.move(2, 2);
      await expect(card).toHaveCount(0);
    });

    await test.step("clicked, it opens the request in this tab with its row ringed, the panel staying open; the ring goes on a click", async () => {
      const tabs = page.context().pages().length;
      await labels.nth(0).click();
      await expect(page).toHaveURL(/\/app\/time-off\?request=tor_0003$/);
      expect(page.context().pages(), "the same tab").toHaveLength(tabs);
      await ringed(page, page.locator('main [data-entity-id="tor_0003"]').first());
      await expect(page.locator("[data-agent-ring] [data-tour-ring]")).toHaveCSS("border-top-color", "rgb(229, 77, 46)");
      await expect(page.locator(".weft-assist-pointer, .weft-assist-bubble"), "no arrow and no label bubble").toHaveCount(0);
      await expect(lastTurn(page).getByTestId(TID.agentAnswer)).toContainText("Here is what waits on you");
      await page.waitForTimeout(1_000);
      await expect(page.getByTestId(A.ring)).toHaveCount(1);
      await page.locator("main h1").first().click();
      await expect(page.getByTestId(A.ring)).toHaveCount(0);
      await page.goBack();
      await expect(page).toHaveURL(/\/app\/?$/);
    });

    await test.step("from the keyboard: Tab reaches the label with a visible focus ring, and Enter goes to its source; a scroll ends the ring", async () => {
      const label = lastTurn(page).getByTestId(TID.agentAnswer).getByTestId(LABEL).nth(0);
      await lastTurn(page).getByTestId(CT.workLine).focus();
      for (let i = 0; i < 12 && !(await label.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
      await expect(label).toBeFocused();
      expect(await label.evaluate((el) => el.matches(":focus-visible"))).toBe(true);
      expect(await label.evaluate((el) => getComputedStyle(el).boxShadow), "the focus ring").toContain("rgb(0, 144, 255) 0px 0px 0px 2px");
      // Focus opens the same hover card as a hover does.
      await expect(page.getByTestId(CT.citeCard).getByTestId(CT.citeWhere)).toHaveText("Opens Time Off at this request");
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(/\/app\/time-off\?request=tor_0003$/);
      await ringed(page, page.locator('main [data-entity-id="tor_0003"]').first());
      await expect(page.getByTestId(CT.citeCard), "the card closes as its source opens, never left over the page").toHaveCount(0);
      await page.mouse.move(400, 500);
      await page.mouse.wheel(0, 200);
      await expect(page.getByTestId(A.ring)).toHaveCount(0);
      await page.goBack();
      await expect(page).toHaveURL(/\/app\/?$/);
    });

    await test.step("a label about a whole list opens that list's page with nothing ringed", async () => {
      const runs = lastTurn(page).getByTestId(TID.agentAnswer).getByTestId(LABEL).nth(1);
      await runs.click();
      await expect(page).toHaveURL(/\/app\/payroll$/);
      await page.waitForTimeout(800);
      await expect(page.getByTestId(A.ring)).toHaveCount(0);
    });
  });

  test("prose and list items read at a line height of 1.5 with 0.75em between paragraphs and items, near 68 characters a line, a group label with more room above; in the panel and on the Agent page", async ({ page }) => {
    await openApp(page, "/app");
    const { threadId, answer } = await askPanel(page, QUESTION);
    await expect(answer.locator("p[data-answer-head]")).toHaveText(["Waiting for you", "On file"]);
    for (const where of ["panel", "agent page"] as const) {
      if (where === "agent page") {
        await page.goto(`/app/agent?thread=${threadId}`);
        await expect(page.locator("main").getByTestId(TID.agentAnswer)).toContainText("Here is what waits on you");
      }
      const r = await reading(where === "panel" ? answer : page.locator("main").getByTestId(TID.agentAnswer));
      expect(r.size, where).toBe(where === "panel" ? 14 : 15);
      expect(r.pLine, `${where}: prose line height`).toBeCloseTo(1.5, 2);
      expect(r.liLine, `${where}: list item line height`).toBeCloseTo(1.5, 2);
      expect(r.blockGap, `${where}: between paragraphs`).toBeCloseTo(0.75, 2);
      expect(r.itemGap, `${where}: between list items`).toBeCloseTo(0.75, 1);
      expect(r.columnCh, `${where}: the column`).toBeGreaterThanOrEqual(67.5);
      expect(r.columnCh, `${where}: the column`).toBeLessThanOrEqual(70.5);
      expect(r.aboveHead, `${where}: a group label has more room above it than below`).toBeGreaterThan(r.belowHead + 0.4);
    }
  });

  test("voice says the trace's spoken summary for the panel's answer, the cursor's and the card's Read aloud, falls back to the dialogue's summary without one, and never says it is working", async ({ page }) => {
    await voiceOn(page);
    await fakeVoiceOut(page, { holdMs: 200 });
    const SPOKEN = "Ruth Okoro's time off waits for your decision, and the pay runs are all on record.";
    const CARD = "The audit log keeps a row for every change.";
    // The first answer about the audit log has a spoken summary, the second has none.
    const audit: string[] = [];
    await speakAs(page, (run) => {
      if (run.summary?.includes("Here is what waits on you")) return SPOKEN;
      if (!run.summary?.includes("audit log")) return undefined;
      if (!audit.includes(run.id)) audit.push(run.id);
      return audit.indexOf(run.id) === 0 ? CARD : null;
    });
    await openApp(page, "/app");

    await test.step("the panel's spoken answer is the run's spoken summary, never the answer's first lines", async () => {
      await askPanel(page, QUESTION);
      await expect.poll(() => heard(page)).toContain(SPOKEN);
      expect(await heard(page)).not.toContain("Here is what waits on you");
    });

    await test.step("at the cursor, voice out and the card's Read aloud say the spoken summary; the card still shows its own summary", async () => {
      await page.locator("main h1").first().click();
      await page.keyboard.press("ControlOrMeta+KeyJ");
      await page.getByTestId(A.input).fill("Where is the audit log?");
      await page.getByTestId(A.input).press("Enter");
      const card = page.getByTestId(A.popover);
      await expect(card.getByTestId(AM.summary)).toContainText("Every change is a row in the audit log");
      await expect.poll(async () => (await said(page)).filter((l) => l.includes(CARD)).length).toBe(1);
      const read = card.getByTestId(AM.readAloud);
      await expect(read).toHaveAttribute("aria-pressed", "false");
      await read.click();
      await expect.poll(async () => (await said(page)).filter((l) => l.includes(CARD)).length, "Read aloud says the same line").toBe(2);
      await page.keyboard.press("Escape");
    });

    await test.step("a trace with no spoken summary yet asks the server for it once, and says the words the run keeps", async () => {
      const asked: string[] = [];
      page.on("request", (r) => { if (r.method() === "POST" && /\/api\/v1\/agent\/runs\/[^/]+\/spoken$/.test(new URL(r.url()).pathname)) asked.push(r.url()); });
      await page.keyboard.press("ControlOrMeta+KeyJ");
      await page.getByTestId(A.input).fill("Where is the audit log?");
      await page.getByTestId(A.input).press("Enter");
      await expect(page.getByTestId(A.popover).getByTestId(AM.summary)).toContainText("Every change is a row in the audit log");
      await expect.poll(async () => (await said(page)).filter((l) => l.includes("Every change is a row in the audit log")).length).toBeGreaterThanOrEqual(1);
      expect(asked, "one ask for the answer's spoken words").toHaveLength(1);
      await page.keyboard.press("Escape");
    });

    expect((await said(page)).filter((l) => REMOVED.test(l))).toEqual([]);
  });

  test("a hand-off from the cursor and a task asked in the panel say nothing while they work, then their spoken line", async ({ page, weft }) => {
    await voiceOn(page);
    await fakeVoiceOut(page, { holdMs: 200 });
    const HANDED = "The open draft stands out among the last three pay runs.";
    const TASK = "Lena Brooks's expense is ready for payday.";
    // The full agent's answer to the hand-off, and the task's (a narrated task is an ordinary chat run in mode task).
    await speakAs(page, (run) => (/open draft stands out/i.test(run.summary ?? "") ? HANDED : run.mode === "task" ? TASK : undefined));
    await page.addInitScript(() => { try { localStorage.setItem("weft.agentOpen", "0"); } catch { /* storage blocked */ } });
    await openApp(page, "/app");

    await test.step("the hand-off: the pill works and flies in, and voice says only the full agent's spoken line", async () => {
      const accepted = page.waitForResponse((r) => isAsk(r.request())).then(async (r) => (await r.json()) as { runId: string });
      await page.keyboard.press("ControlOrMeta+KeyJ");
      await page.getByTestId(A.input).fill("Compare the last three pay runs and show me the outliers");
      await page.getByTestId(A.input).press("Enter");
      const { runId } = await accepted;
      const chatId = await eventually(() => weft.get<{ handoff?: { to: string | null } }>(`/v1/agent/runs/${runId}/trace`), (t) => t.handoff?.to ?? undefined, "the request is handed to the full agent");
      await expect(panel(page).locator(`article[data-turn-run~="${chatId}"]`).getByTestId(TID.agentAnswer)).toContainText("the open draft stands out", { timeout: 30_000 });
      await expect.poll(() => heard(page)).toContain(HANDED);
    });

    await test.step("a task asked in the panel: no working line as it starts, and its spoken line once it is done", async () => {
      const composer = page.getByTestId(TID.agentComposer);
      const accepted = page.waitForResponse((r) => isAsk(r.request())).then(async (r) => (await r.json()) as { runId: string; lane?: string });
      await composer.fill("Get Lena Brooks's expense ready for payday");
      await composer.press("Enter");
      const { runId, lane } = await accepted;
      expect(lane, "code read a job: the task lane").toBe("task");
      await expect(panel(page).locator(`[data-tour="agent-run"][data-run-id="${runId}"]`)).toHaveAttribute("data-status", "done", { timeout: 30_000 });
      await expect.poll(() => heard(page)).toContain(TASK);
    });

    expect((await said(page)).filter((l) => REMOVED.test(l)), "nothing said it was working on it or where the rest is").toEqual([]);
  });
});
