// GP26. The Agent page (README "The Agent page"; UI revamp feature 4b; packages/contracts/src/ext/agent-page.ts and
// agent-threads.ts). Agent in the sidebar opens the page with the side panel closed and the centred new-conversation
// screen; the recorded showcase conversations (real runs on the live model, packages/seed/src/rich/showcase.ts) list in
// date groups with Needs you on top and no status dots, and background runs open in the reading pane; a recorded
// conversation opens with every turn and no model or cost badge; a new question starts a thread titled by its first
// question (the scripted provider writes no title), a follow-up stays in it; Rename and Archive work from the title
// menu and survive a reload; Show me (archived behind a switch that is off by default; switched on here) navigates in
// the same tab and Back returns; the panel's expand opens the page with
// Back, and Open in panel goes back with the panel open on the same conversation; the page holds at 1440 by 900 and at
// 390 by 844 as list then conversation. The recorded runs live in the rich profile, so this spec resets the e2e world
// to rich and back to base afterwards (every other spec runs on base). New questions run on the scripted provider.
import type { Page } from "@playwright/test";
import { expect, openApp, test, TID, type AgentRunRow } from "./fixtures";
import { AGENT_PAGE_TID as T } from "../packages/contracts/src/ext/agent-page";
import { AGENT_THREADS_TID as L } from "../packages/contracts/src/ext/agent-threads";
import { CONVERSATION_TID } from "../packages/contracts/src/ext/assist";
import { W3_SHELL_TID } from "../packages/contracts/src/index";
import { answerActionsOn } from "./assist-stubs";

type Row = AgentRunRow & { question: string | null; askedFrom: string; pending?: number; thread?: { title: string | null; archivedAt: string | null } | null };

/** No sideways scroll on the document, and the element (its rendered copy, when a hidden one shares the id) fits
 * inside the window. */
async function fitsWidth(page: Page, testId: string): Promise<void> {
  const m = await page.evaluate((id) => {
    const shown = [...document.querySelectorAll(`[data-testid="${id}"]`)].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
    const el = shown[shown.length - 1]!;
    return { doc: document.documentElement.scrollWidth, win: window.innerWidth, left: el.left, right: el.right };
  }, testId);
  expect(m.doc, "document width").toBeLessThanOrEqual(m.win);
  expect(m.left).toBeGreaterThanOrEqual(0);
  expect(m.right).toBeLessThanOrEqual(m.win + 0.5);
}

const crumb = (page: Page) => page.getByRole("navigation", { name: "Breadcrumb" });
async function titleMenu(page: Page, item: string): Promise<void> {
  await page.getByTestId(L.titleMenu).click();
  await page.getByTestId(item).click();
}

test.afterEach(async ({ weft }) => {
  // Back to the pinned base world, which every later spec's reset keeps (a reset keeps the world's own profile).
  const r = await weft.post<{ ok: boolean; profile: string }>("/v1/sim/reset", { profile: "base" }, 60_000);
  expect(r.profile).toBe("base");
});

test("GP26: the Agent page lists, reads, titles, archives and threads conversations, and moves between the panel and the page", async ({ page, weft }) => {
  // The archived answer actions on (off by default, Nitish 2026-10-27): the reading pane's Show me button is checked here.
  await answerActionsOn(page);
  const rich = await weft.post<{ ok: boolean; profile: string }>("/v1/sim/reset", { profile: "rich" }, 60_000);
  expect(rich.profile).toBe("rich");
  const page1 = await weft.get<{ data: Row[] }>("/v1/agent/runs", { trigger: "chat", limit: 100 });
  const seeded = page1.data.filter((r) => r.askedFrom === "agent");
  expect(seeded.length, "Nitish has recorded chat runs on the rich world").toBeGreaterThan(0);
  expect(seeded.every((r) => r.threadId !== null && r.question), "every recorded run is a turn of a thread, with its question").toBe(true);
  expect(seeded.every((r) => !!r.thread?.title), "every recorded conversation carries the title the model gave it when it was recorded").toBe(true);
  const seededTitle = (question: string) => seeded.find((r) => r.question === question)!.thread!.title!;
  const costTitle = seededTitle("Show payroll cost by month for 2026");
  const flaggedTitle = seededTitle("Which paychecks are flagged in the Oct 30 payroll draft?");
  const flagged = seeded.find((r) => r.question === "Which paychecks are flagged in the Oct 30 payroll draft?")!;
  expect(flagged, "the flagged-paychecks conversation").toBeTruthy();
  const flaggedTurns = seeded.filter((r) => r.threadId === flagged.threadId).length;
  const background = await weft.get<{ data: Row[] }>("/v1/agent/runs", { trigger: "background", limit: 50 });
  expect(background.data.length).toBeGreaterThan(0);
  const waitingThreads = new Set(seeded.filter((r) => (r.pending ?? 0) > 0).map((r) => r.threadId));
  const waitingRuns = background.data.filter((r) => (r.pending ?? 0) > 0).length;

  await test.step("Agent in the sidebar opens the page with the side panel closed and a centred new conversation", async () => {
    await openApp(page, "/app");
    const nav = page.getByTestId("nav-agent");
    await expect(nav).toHaveText("Agent");
    await nav.click();
    await expect(page).toHaveURL(/\/app\/agent$/);
    await expect(nav).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId(T.page)).toBeVisible();
    await expect(page.getByTestId(TID.agentComposer), "the side panel is closed on the Agent page").toHaveCount(0);
    const start = page.getByTestId(T.start);
    await expect(start).toBeVisible();
    await expect(start.getByTestId(L.suggestion)).toHaveCount(4);
    await expect(start.getByTestId(L.suggestion).filter({ hasText: /approve/i })).toHaveCount(0);
    await expect(start).toContainText("It asks before it changes anything.");
    await expect(start.getByTestId(T.composer)).toBeVisible();
    await expect(crumb(page)).toContainText("New conversation");
  });

  await test.step("the list: Needs you on top, then date groups, one-line rows and no status dots", async () => {
    const list = page.getByTestId(T.list).first();
    const items = list.getByTestId(T.thread);
    await expect(items).toHaveCount(new Set(seeded.map((r) => r.threadId)).size);
    await expect(list.locator("[data-tone]"), "no status dots").toHaveCount(0);
    await expect(items.filter({ hasText: "turns" }), "the turn count is in the hover title only").toHaveCount(0);
    const needs = list.getByTestId(L.needsYou);
    await expect(needs.getByTestId(L.needsYouCount)).toHaveText(String(waitingThreads.size + waitingRuns));
    await expect(list.getByTestId(L.group).first()).toBeVisible();
    await expect(items.filter({ hasText: costTitle })).toHaveAttribute("title", /2 turns/);
    await list.getByTestId(L.search).fill("flagged paychecks");
    await expect(list.getByTestId(L.group).getByTestId(T.thread)).toHaveCount(1);
    await list.getByTestId(L.search).fill("");
  });

  await test.step("background runs open in the reading pane, not on the run page", async () => {
    await page.getByTestId(T.backgroundTab).click();
    await expect(page).toHaveURL(/\?tab=background$/);
    const row = page.getByTestId(T.list).first().getByTestId(L.group).getByTestId(T.background).first();
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute("href", /\/app\/agent\?run=run_\d+&tab=background$/);
    await expect(row).not.toContainText(/rtr_|run_\d/);
    const runId = (await row.getAttribute("data-run-id"))!;
    await row.click();
    await expect(page).toHaveURL(new RegExp(`/app/agent\\?run=${runId}&tab=background$`));
    await expect(page.getByTestId(L.runHeader)).toBeVisible();
    // Only when it started: the work line carries the state, so no "Done" or "Needs approval" sits above it.
    await expect(page.getByTestId(L.runHeader)).not.toContainText(/·|Done|Needs approval|Running|Failed/);
    await expect(page.getByTestId(T.turn)).toHaveAttribute("data-run-id", runId);
    await expect(row).toHaveAttribute("aria-current", "page");
    await page.getByTestId(T.threadsTab).click();
  });

  await test.step("a recorded conversation opens with every turn and no model or cost badge", async () => {
    await page.getByTestId(T.thread).filter({ hasText: flaggedTitle }).first().click();
    await expect(page).toHaveURL(new RegExp(`\\?thread=${flagged.threadId}$`));
    await expect(page.getByTestId(T.turn)).toHaveCount(flaggedTurns);
    const lena = page.getByTestId(T.turn).filter({ has: page.getByTestId(T.question).filter({ hasText: "Why is Lena Brooks flagged?" }) });
    await expect(lena.getByTestId(TID.agentAnswer)).toContainText("18.0%");
    await expect(page.getByTestId(T.model)).toHaveCount(0);
    await expect(page.getByTestId(T.cost)).toHaveCount(0);
    await expect(page.getByTestId(T.title)).toHaveText(flaggedTitle);
    await expect(crumb(page)).toContainText(flaggedTitle);
    await expect(page.getByTestId(T.composerNote)).toHaveAttribute("aria-label", /A follow-up sees the last five turns/);
    await expect(page.getByTestId(T.composer)).toHaveAttribute("placeholder", "Ask a follow-up...");
  });

  let threadId = "";
  await test.step("New conversation, then a question on the scripted provider, starts a thread titled by its question", async () => {
    await page.getByTestId(T.newChat).click();
    await expect(page).toHaveURL(/\/app\/agent$/);
    await page.getByTestId(T.composer).fill("Show payroll cost by month");
    // Sent by keyboard from the centred composer: the conversation's own composer takes its place and the focus.
    await page.getByTestId(T.composer).press("Enter");
    await expect(page).toHaveURL(/\?thread=thr_[0-9a-f]{20}$/);
    await expect(page.getByTestId(T.start)).toHaveCount(0);
    await expect(page.getByTestId(T.composer)).toBeFocused();
    threadId = new URL(page.url()).searchParams.get("thread")!;
    const turn = page.getByTestId(T.turn).first();
    await expect(turn.getByTestId(T.question)).toHaveText("Show payroll cost by month");
    await expect(turn.getByTestId(TID.agentAnswer)).toContainText("Sep 2026");
    const row = page.getByTestId(T.thread).filter({ hasText: "Show payroll cost by month" }).first();
    await expect(row).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId(L.group).first()).toHaveAttribute("data-group", "Today");
    await expect(page.getByTestId(T.title)).toHaveText("Show payroll cost by month");
    expect((await weft.get<{ data: Row[] }>("/v1/agent/runs", { thread_id: threadId })).data[0]!.thread, "the scripted provider wrote no title").toBeNull();
  });

  await test.step("a follow-up stays in the thread and reads the first turn", async () => {
    await expect(page.getByTestId(T.send)).toBeDisabled();
    await page.getByTestId(T.composer).fill("Why is the NY raise flagged in the Oct 30 payroll?");
    await page.getByTestId(T.send).click();
    await expect(page.getByTestId(T.turn)).toHaveCount(2);
    const second = page.getByTestId(T.turn).nth(1);
    await expect(second.getByTestId(T.question)).toHaveText("Why is the NY raise flagged in the Oct 30 payroll?");
    await expect(second.getByTestId(TID.agentAnswer)).toContainText("gross change");
    await expect(second.getByTestId(TID.agentStatus)).toHaveAttribute("data-status", "done");
    expect(new URL(page.url()).searchParams.get("thread")).toBe(threadId);
    const runs = (await weft.get<{ data: Row[] }>("/v1/agent/runs", { thread_id: threadId })).data;
    expect(runs).toHaveLength(2);
    const followUp = runs.find((r) => r.question?.startsWith("Why"))!;
    const trace = await weft.get<{ steps: { kind: string; result: { text?: string } | null }[] }>(`/v1/agent/runs/${followUp.id}/trace`);
    const pack = trace.steps.find((s) => s.kind === "context")?.result?.text ?? "";
    expect(pack).toContain('<earlier_conversation turns="1">');
    expect(pack).toContain("<question>Show payroll cost by month</question>");
  });

  await test.step("Rename and Archive from the title menu, kept on the server", async () => {
    await titleMenu(page, L.rename);
    const field = page.getByTestId(L.renameInput);
    await expect(field).toBeFocused();
    await field.fill("Cost by month and the NY raise");
    await field.press("Enter");
    await expect(page.getByTestId(T.title)).toHaveText("Cost by month and the NY raise");
    // Focus goes back to the title's menu button, which reads the new title.
    await expect(page.getByTestId(L.titleMenu)).toBeFocused();
    await expect(page.getByTestId(L.titleMenu)).toHaveAccessibleName(/Cost by month and the NY raise/);
    await expect(page.getByTestId(T.thread).filter({ hasText: "Cost by month and the NY raise" })).toHaveCount(1);
    await expect.poll(async () => (await weft.get<{ data: Row[] }>("/v1/agent/runs", { thread_id: threadId })).data[0]!.thread?.title).toBe("Cost by month and the NY raise");
    await page.reload();
    await expect(page.getByTestId(T.title)).toHaveText("Cost by month and the NY raise");
    await expect(page.getByTestId(T.turn)).toHaveCount(2);

    await titleMenu(page, L.archive);
    await expect(page.getByTestId(T.thread).filter({ hasText: "Cost by month and the NY raise" })).toHaveCount(0);
    await expect(page.getByTestId(T.turn), "an archived conversation still reads").toHaveCount(2);
    // The archived note's Restore, by keyboard: the note goes away, and focus moves to the title's menu button.
    await page.getByTestId(L.restoreInPane).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId(L.restoreInPane)).toHaveCount(0);
    await expect(page.getByTestId(L.titleMenu)).toBeFocused();
    await expect(page.getByTestId(T.thread).filter({ hasText: "Cost by month and the NY raise" })).toHaveCount(1);
    await titleMenu(page, L.archive);
    await expect(page.getByTestId(T.thread).filter({ hasText: "Cost by month and the NY raise" })).toHaveCount(0);
    await page.getByTestId(L.archivedToggle).click();
    await expect(page).toHaveURL(/archived=1/);
    await expect(page.getByTestId(T.thread)).toHaveCount(1);
    await expect(page.getByTestId(T.thread)).toContainText("Cost by month and the NY raise");
    await titleMenu(page, L.unarchive);
    await page.getByTestId(L.archivedToggle).click();
    await expect(page.getByTestId(T.thread).filter({ hasText: "Cost by month and the NY raise" })).toHaveCount(1);
  });

  await test.step("the sidebar's New agent thread starts a new conversation on this page, not in the side panel", async () => {
    await page.getByTestId(W3_SHELL_TID.newThread).click();
    await expect(page).toHaveURL(/\/app\/agent\/?$/);
    await expect(page.getByTestId(T.turn)).toHaveCount(0);
    await expect(page.getByTestId(T.composer)).toHaveAttribute("placeholder", "Ask the agent...");
    await expect(page.getByTestId(T.composer)).toBeFocused();
    await expect(page.getByTestId(TID.agentComposer)).toHaveCount(0);
    await page.goBack();
    await expect(page.getByTestId(T.turn)).toHaveCount(2);
  });

  await test.step("Show me opens its page in the same tab, and Back returns to the conversation", async () => {
    // The recorded answers decide what a conversation offers to show (the showcase is recorded live), so the step takes
    // the flagged paychecks conversation's first Show me button (a person or a pay run) and follows it to its page.
    await page.getByTestId(T.thread).filter({ hasText: flaggedTitle }).first().click();
    const show = page.getByRole("button", { name: /^Show me / }).first();
    await expect(show).toBeVisible();
    await show.click();
    await expect(page).toHaveURL(/\/app\/(?:people|payroll)\/(?:wrk|pay)_[\w]+$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/app\/agent\?thread=thr_/);
    await expect(page.getByTestId(T.title)).toHaveText(flaggedTitle);
  });

  await test.step("the panel's expand opens the page with Back; Open in panel goes back with the panel open", async () => {
    await page.getByTestId(T.thread).filter({ hasText: "Cost by month and the NY raise" }).click();
    await expect(page.getByTestId(T.turn)).toHaveCount(2);
    await page.getByTestId("nav-payroll").click();
    await expect(page).toHaveURL(/\/app\/payroll$/);
    // Leaving the Agent page restores the saved panel preference (open on a fresh browser); open it if it is not.
    const toggle = page.getByTestId(W3_SHELL_TID.agentToggle);
    await expect(toggle).toBeVisible();
    if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
    await expect(page.getByTestId(CONVERSATION_TID.title)).toHaveText("Cost by month and the NY raise");
    await page.getByTestId(CONVERSATION_TID.openPage).click();
    await expect(page).toHaveURL(new RegExp(`/app/agent\\?thread=${threadId}&from=%2Fapp%2Fpayroll$`));
    await expect(page.getByTestId(T.turn)).toHaveCount(2);
    await page.getByTestId(L.back).click();
    await expect(page).toHaveURL(/\/app\/payroll$/);
    await page.goBack();
    await expect(page.getByTestId(L.back)).toHaveText("Back to Payroll");
    await titleMenu(page, L.openInPanel);
    await expect(page).toHaveURL(/\/app\/payroll$/);
    await expect(page.getByTestId(TID.agentComposer)).toBeVisible();
    await expect(page.getByTestId(CONVERSATION_TID.title)).toHaveText("Cost by month and the NY raise");
  });

  await test.step("archived from the page, a conversation is no longer the panel's: Back, then a question in the panel starts a new one", async () => {
    // On Payroll with the panel open on the conversation (the step before): expand it to the page and archive it.
    await page.getByTestId(CONVERSATION_TID.openPage).click();
    await expect(page).toHaveURL(new RegExp(`/app/agent\\?thread=${threadId}&from=%2Fapp%2Fpayroll$`));
    await titleMenu(page, L.archive);
    await expect(page.getByTestId(T.thread).filter({ hasText: "Cost by month and the NY raise" })).toHaveCount(0);
    await expect.poll(async () => (await weft.get<{ data: Row[] }>("/v1/agent/runs", { thread_id: threadId })).data[0]!.thread?.archivedAt ?? null).not.toBeNull();
    await page.getByTestId(L.back).click();
    await expect(page).toHaveURL(/\/app\/payroll$/);
    const toggle = page.getByTestId(W3_SHELL_TID.agentToggle);
    // A click that lands before the page hydrates does nothing, so click until the panel is open.
    await expect(async () => {
      if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
      await expect(page.getByTestId(TID.agentComposer)).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    await expect(page.getByTestId(CONVERSATION_TID.title).filter({ hasText: "Cost by month and the NY raise" })).toHaveCount(0);
    await expect(page.getByTestId(TID.agentComposer)).toHaveAttribute("placeholder", "Ask the agent...");
    const question = "Show payroll cost by month, after the archive";
    await page.getByTestId(TID.agentComposer).fill(question);
    await page.getByTestId(TID.agentComposer).press("Enter");
    let asked: Row | undefined;
    await expect.poll(async () => {
      asked = (await weft.get<{ data: Row[] }>("/v1/agent/runs", { trigger: "chat", limit: 100 })).data.find((r) => r.question === question);
      return asked?.threadId ?? null;
    }, { message: "the question is a turn of a conversation the list shows" }).not.toBeNull();
    expect(asked!.threadId, "a new thread, not the archived one").not.toBe(threadId);
    await openApp(page, "/app/agent");
    await expect(page.getByTestId(T.thread).filter({ hasText: question })).toHaveCount(1);
    await expect(page.getByTestId(T.thread).filter({ hasText: question })).toHaveAttribute("href", new RegExp(`thread=${asked!.threadId}`));
    // Restored, it is the selected conversation again, so the panel continues it.
    await openApp(page, `/app/agent?thread=${threadId}`);
    await titleMenu(page, L.unarchive);
    await expect(page.getByTestId(T.thread).filter({ hasText: "Cost by month and the NY raise" })).toHaveCount(1);
    await openApp(page, "/app/payroll");
    if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
    await expect(page.getByTestId(CONVERSATION_TID.title)).toHaveText("Cost by month and the NY raise");
    // Archived elsewhere (another tab) while it is the stored conversation: a reload starts a new one instead of
    // bringing the archived one back as the live conversation.
    const put = (archived: boolean) => page.request.put(`/api/v1/agent/threads/${threadId}`, { headers: { "x-weft-principal": weft.principal, "content-type": "application/json" }, data: { archived } });
    expect((await put(true)).ok()).toBe(true);
    await page.reload();
    await expect(toggle).toBeVisible();
    // A click that lands before the page hydrates does nothing, so click until the panel is open.
    await expect(async () => {
      if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
      await expect(page.getByTestId(TID.agentComposer)).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    await expect(page.getByTestId(TID.agentComposer)).toHaveAttribute("placeholder", "Ask the agent...");
    await expect(page.getByTestId(CONVERSATION_TID.title).filter({ hasText: "Cost by month and the NY raise" })).toHaveCount(0);
    expect((await put(false)).ok()).toBe(true);
  });

  await test.step("Open in panel on a background run shows only that run in the panel, and the panel's expand opens that run", async () => {
    // The conversation is the active one (selected on the page), then a background run is opened and sent to the panel.
    await openApp(page, `/app/agent?thread=${threadId}`);
    await expect(page.getByTestId(T.turn)).toHaveCount(2);
    const bgRun = background.data[0]!.id;
    await openApp(page, `/app/agent?run=${bgRun}&tab=background`);
    await expect(page.getByTestId(T.turn)).toHaveAttribute("data-run-id", bgRun);
    await titleMenu(page, L.openInPanel);
    await expect(page).toHaveURL(/\/app\/payroll$/);
    const panelBox = page.locator("[data-agent-panel]");
    await expect(page.getByTestId(TID.agentComposer)).toBeVisible();
    await expect(panelBox.locator(`[data-run-id="${bgRun}"]`)).toHaveCount(1);
    for (const r of (await weft.get<{ data: Row[] }>("/v1/agent/runs", { thread_id: threadId })).data) await expect(panelBox.locator(`[data-run-id="${r.id}"]`), "only the background run, not the conversation's turns").toHaveCount(0);
    await expect(page.getByTestId(CONVERSATION_TID.title).filter({ hasText: "Cost by month and the NY raise" })).toHaveCount(0);
    await expect(page.getByTestId(CONVERSATION_TID.openPage)).toHaveAttribute("href", new RegExp(`/app/agent\\?run=${bgRun}&from=%2Fapp%2Fpayroll$`));
    await page.getByTestId(CONVERSATION_TID.openPage).click();
    await expect(page.getByTestId(T.turn)).toHaveAttribute("data-run-id", bgRun);
    await expect(page.getByTestId(L.missing)).toHaveCount(0);
  });

  await test.step("1440 by 900: the list column, the conversation and the composer side by side", async () => {
    await openApp(page, `/app/agent?thread=${threadId}`);
    await page.setViewportSize({ width: 1440, height: 900 });
    const list = await page.getByTestId(T.list).first().boundingBox();
    const composer = await page.getByTestId(T.composer).boundingBox();
    expect(list!.width).toBeGreaterThan(250);
    expect(list!.width).toBeLessThan(300);
    expect(composer!.x).toBeGreaterThan(list!.x + list!.width);
    expect(composer!.y + composer!.height).toBeLessThanOrEqual(900);
    await fitsWidth(page, T.page);
    await expect(page.getByTestId(L.phoneBack)).toBeHidden();
  });

  await test.step("390 by 844: the list is the screen, and a conversation opens over it with a back arrow", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openApp(page, "/app/agent");
    await expect(page.getByTestId(T.list)).toBeVisible();
    await expect(page.getByTestId(T.start)).toBeHidden();
    await fitsWidth(page, T.list);
    await page.getByTestId(T.thread).filter({ hasText: costTitle }).click();
    await expect(page).toHaveURL(/\?thread=thr_[0-9a-f]{20}$/);
    await expect(page.getByTestId(T.list)).toBeHidden();
    await expect(page.getByTestId(T.turn)).toHaveCount(2);
    await expect(page.getByTestId(T.title)).toHaveText(costTitle);
    await fitsWidth(page, T.page);
    await fitsWidth(page, T.composer);
    const composer = await page.getByTestId(T.composer).boundingBox();
    expect(composer!.y + composer!.height).toBeLessThanOrEqual(844);
    await page.getByTestId(L.phoneBack).filter({ visible: true }).click();
    await expect(page.getByTestId(T.list)).toBeVisible();
    await expect(page.getByTestId(T.turn)).toHaveCount(0);
  });
});

test("GP26: list groups fold and stay folded; a row's menu renames and deletes a conversation after a confirm; the title menu deletes too", async ({ page, weft }) => {
  expect((await weft.post<{ ok: boolean; profile: string }>("/v1/sim/reset", { profile: "rich" }, 60_000)).profile).toBe("rich");
  await openApp(page, "/app/agent");
  const list = page.getByTestId(T.list).first();
  const listed = async () => (await weft.get<{ data: Row[] }>("/v1/agent/runs", { trigger: "chat", limit: 100 })).data;
  const titleOf = async (row: ReturnType<Page["getByTestId"]>) => (await row.getAttribute("title"))!.split(" · ")[0]!;
  const menuOf = (row: ReturnType<Page["getByTestId"]>) => row.locator("xpath=..").getByTestId(L.rowMenu);

  await test.step("a group's heading folds it, the fold is remembered, and a search still finds what a folded group holds", async () => {
    const group = list.getByTestId(L.group).first();
    const name = (await group.getAttribute("data-group"))!;
    const toggle = group.getByTestId(L.groupToggle);
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const first = group.getByTestId(T.thread).first();
    const title = await titleOf(first);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(first).toBeHidden();
    await page.reload();
    const again = list.locator(`[data-testid="${L.group}"][data-group="${name}"]`);
    await expect(again.getByTestId(L.groupToggle)).toHaveAttribute("aria-expanded", "false");
    await expect(again.getByTestId(T.thread).first()).toBeHidden();
    await list.getByTestId(L.search).fill(title);
    await expect(again.getByTestId(T.thread).filter({ hasText: title }).first()).toBeVisible();
    await list.getByTestId(L.search).fill("");
    await again.getByTestId(L.groupToggle).click();
    await expect(again.getByTestId(L.groupToggle)).toHaveAttribute("aria-expanded", "true");
    await expect(again.getByTestId(T.thread).first()).toBeVisible();
    // Needs you folds the same way.
    const needs = list.getByTestId(L.needsYou);
    await needs.getByTestId(L.groupToggle).click();
    await expect(needs.locator("li").first()).toBeHidden();
    await needs.getByTestId(L.groupToggle).click();
    await expect(needs.locator("li").first()).toBeVisible();
  });

  let threadId = "";
  await test.step("a row's menu: Rename opens the conversation with its title field focused", async () => {
    const row = list.getByTestId(L.group).getByTestId(T.thread).first();
    threadId = (await row.getAttribute("data-key"))!.replace(/^thread:/, "");
    await row.hover();
    await menuOf(row).click();
    await page.getByTestId(L.rename).click();
    const field = page.getByTestId(L.renameInput);
    await expect(field).toBeFocused();
    await field.fill("Renamed from the list");
    await field.press("Enter");
    await expect(page.getByTestId(T.title)).toHaveText("Renamed from the list");
    await expect(page).toHaveURL(new RegExp(`thread=${threadId}`));
  });

  await test.step("Delete asks first: Cancel keeps it and gives focus back; Delete takes it out of every list and it no longer opens", async () => {
    const row = list.getByTestId(T.thread).filter({ hasText: "Renamed from the list" });
    const menu = menuOf(row);
    await row.hover();
    await menu.click();
    await page.getByTestId(L.delete).click();
    const dialog = page.getByTestId(L.deleteConfirm);
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Delete this conversation?");
    await expect(dialog).toContainText("“Renamed from the list” leaves your list, Archived included");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(row).toHaveCount(1);
    await expect(menu).toBeFocused();
    await page.keyboard.press("Enter");
    await page.getByTestId(L.delete).click();
    await page.getByTestId(L.deleteConfirm).getByRole("button", { name: "Delete" }).click();
    await expect(row).toHaveCount(0);
    // It was the conversation on screen: the page starts a new one, its composer focused.
    await expect(page.getByTestId(T.start)).toBeVisible();
    await expect(page.getByTestId(T.start).locator("textarea")).toBeFocused();
    await expect.poll(async () => (await listed()).some((r) => r.threadId === threadId)).toBe(false);
    expect((await weft.get<{ data: Row[] }>("/v1/agent/runs", { thread_id: threadId })).data).toEqual([]);
    await page.getByTestId(L.archivedToggle).click();
    await expect(page.getByTestId(T.thread).filter({ hasText: "Renamed from the list" })).toHaveCount(0);
    await page.getByTestId(L.archivedToggle).click();
    await page.goto(`/app/agent?thread=${threadId}`);
    await expect(page.getByTestId(T.turn)).toHaveCount(0);
  });

  await test.step("the title menu's Delete, for the conversation on screen", async () => {
    const row = list.getByTestId(L.group).getByTestId(T.thread).first();
    const title = await titleOf(row);
    await row.click();
    await expect(page.getByTestId(T.title)).toHaveText(title);
    await titleMenu(page, L.delete);
    await page.getByTestId(L.deleteConfirm).getByRole("button", { name: "Delete" }).click();
    await expect(page.getByTestId(T.start)).toBeVisible();
    await expect(list.getByTestId(T.thread).filter({ hasText: title })).toHaveCount(0);
  });
});
