// Screenshot capture for docs/screenshots/ (README Results). `pnpm screenshots` runs it through
// playwright.screens.config.ts: the same dev runner, ports and fresh world per test as `pnpm e2e`, driving the golden
// path flows far enough to show each screen. Never part of `pnpm e2e` (the file name is outside its testMatch).
import { askAgent, eventually, expect, openApp, test, TID, tid, viewAs, type Proposal } from "../fixtures";
import { W2_ONBOARDING_TID as T } from "../../packages/contracts/src/w2/testids-onboarding";
import { W2_OFFBOARDING_TID as OT, W2_BENEFITS_TID as BT, W3_CHAT_TID, W3_EXPENSES_TID as XT, W3_INTEGRATIONS_TID as IT, W3_SHELL_TID as S, W3_TIMEOFF_TID as TT } from "../../packages/contracts/src/index";
import { ASSIST_TID as A } from "../../packages/contracts/src/ext/assist";
import { AGENT_MODE_TID as AM } from "../../packages/contracts/src/ext/agent-mode";
import { fakeSpeech, stubbedCaptions } from "../assist-stubs";
import { CHAT_TURN_TID as CT } from "../../packages/contracts/src/ext/chat-turn";
import { PROPOSAL_CARD_TID as PC, SIDEBAR_TID } from "../../packages/contracts/src/ext/ui-revamp-shell";
import { W3_TOPBAR_SHELL_DOM as DOM } from "../../packages/contracts/src/ext/w3-topbar-shell";
import type { Page } from "@playwright/test";
import { fileURLToPath } from "node:url";

const OUT = process.env.SHOTS_DIR ?? fileURLToPath(new URL("../../docs/screenshots", import.meta.url));
/**
 * Moves focus and the pointer off the control a step last clicked, so a shot shows the resting state. The pointer
 * then leaves the window, so the cursor assistant's floating icon (which follows it) is not in the shot either.
 */
const rest = async (page: Page) => {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(1, page.viewportSize()!.height - 1);
  await page.evaluate(() => document.documentElement.dispatchEvent(new PointerEvent("pointerleave")));
  await page.waitForTimeout(250); // the icon's fade
};
const shot = async (page: Page, name: string, fullPage = false) => {
  await page.waitForTimeout(600);
  await rest(page);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage });
};

/** A crop of the top of the page (the app header and whatever menu hangs from it). */
const top = async (page: Page, name: string, height: number, keepFocus = false) => {
  await page.waitForTimeout(600);
  if (!keepFocus) await rest(page);
  // An open menu keeps focus and the pointer; the pointer still leaves the window, so the floating icon is not in it.
  else { await page.evaluate(() => document.documentElement.dispatchEvent(new PointerEvent("pointerleave"))); await page.waitForTimeout(250); }
  const width = page.viewportSize()!.width;
  await page.screenshot({ path: `${OUT}/${name}.png`, clip: { x: 0, y: 0, width, height } });
};

test("screens wave 1", async ({ page, weft }) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await shot(page, "01-landing");
  await shot(page, "01b-landing-full", true);
  await openApp(page, "/app");
  await viewAs(page, "dana");
  await shot(page, "02-app-home");
  await openApp(page, "/app/simulators");
  await shot(page, "03-simulators");
  await page.getByTestId(tid.simDeliver("ca_de2088_rate_change")).click();
  const pending = await eventually(() => weft.proposals("pending"), (ps) => (ps.length >= 2 ? ps : null), "two pending proposals");
  const rate = pending.find((p: Proposal) => p.command === "tax.update_rate")!;
  await openApp(page, `/app/runs/${rate.proposerRunId}`);
  await expect(page.getByTestId(TID.runStep).first()).toBeVisible();
  await shot(page, "04-agent-run");
  await openApp(page, "/app/inbox");
  await expect(page.getByTestId(tid.inboxCard(rate.id))).toBeVisible();
  await shot(page, "05-inbox");
  await weft.post("/v1/routines/rt_pre_payroll/trigger", {});
  await eventually(() => weft.proposals("pending"), (ps) => ps.find((p: Proposal) => p.command === "payroll.submit_run"), "a submit proposal");
  await openApp(page, "/app/payroll");
  await shot(page, "06-payroll");
  await openApp(page, "/app/payroll/pay_2026_10_30");
  await shot(page, "07-payroll-draft");
  await openApp(page, "/app/people");
  await shot(page, "08-people");
  await openApp(page, "/app/routines");
  await shot(page, "09-routines");
  await openApp(page, "/app/audit");
  await shot(page, "10-audit");
  await openApp(page, "/app/compliance");
  await shot(page, "11-compliance");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await shot(page, "12-landing-mobile");
});

test("screens hiring and portal", async ({ page, weft }) => {
  await openApp(page, "/app/hiring");
  await viewAs(page, "dana");
  await page.getByTestId(T.offerFirst).fill("Rowan");
  await page.getByTestId(T.offerLast).fill("Ellery");
  await page.getByTestId(T.offerEmail).fill("rowan.ellery@candidate.example");
  await page.getByTestId(T.offerTitle).pressSequentially("Firmware Test Engineer");
  await page.getByTestId(T.offerDepartment).selectOption("dpt_hardware");
  await page.getByTestId(T.offerState).selectOption("CO");
  await page.getByTestId(T.offerBase).fill("132000");
  await page.getByTestId(T.offerStart).fill("2026-11-02");
  await page.getByTestId(T.offerSaveDraft).click();
  const offer = await eventually(() => weft.get<{ data: { id: string; status: string; candidateEmail: string }[] }>("/v1/offers"), (p) => p.data.find((o) => o.candidateEmail === "rowan.ellery@candidate.example"), "the draft");
  const row = page.locator(`[data-testid="${T.offerRow}"][data-offer="${offer.id}"]`);
  await row.getByTestId(T.offerSend).click();
  await expect(row.getByTestId(T.offerStatus)).toHaveText("Sent");
  const item = page.locator(`[data-testid="${T.outboxItem}"][data-ref="${offer.id}"]`);
  await expect(item).toBeVisible();
  await shot(page, "13-hiring");
  await item.getByRole("link", { name: /new-hire portal/i }).click();
  await expect(page.getByTestId(T.portalCounter)).toHaveText("0 of 7 done");
  await shot(page, "14-portal");
});

test("screens offboarding", async ({ page, weft }) => {
  await weft.post("/v1/tools/it.create_account", { worker_id: "wrk_0004", system: "sso" });
  await openApp(page, "/app/people/wrk_0004");
  await viewAs(page, "dana");
  await page.getByTestId(OT.personTerminate).click();
  await page.getByTestId(OT.terminateKind).selectOption("voluntary");
  await page.getByTestId(OT.terminateLastDay).fill("2026-10-30");
  await page.getByTestId(OT.terminateNote).fill("Moving abroad");
  await page.getByTestId(OT.terminateSubmit).click();
  await page.waitForURL(/\/app\/offboarding\/ofb_/);
  await expect(page.getByTestId(OT.caseSteps)).toBeVisible();
  await shot(page, "15-offboarding-case");
});

test("screens benefits and contractors", async ({ page, weft }) => {
  await openApp(page, "/app/benefits");
  await viewAs(page, "dana");
  await page.getByTestId(BT.tabRecon).click();
  await page.getByTestId(BT.reconRun).click();
  await expect(page.getByTestId(BT.reconNotice)).toContainText("3 findings");
  await shot(page, "16-benefits-reconciliation");
  await page.getByTestId(BT.tabEnrollment).click();
  await expect(page.getByTestId(BT.enrollmentNudge)).toBeVisible();
  await shot(page, "18-open-enrollment");
  await openApp(page, "/app/contractors");
  await page.getByTestId(BT.payoutsSchedule).click();
  await eventually(() => weft.get<{ data: unknown[] }>("/v1/contractors/payouts"), (p) => (p.data.length === 3 ? p.data : null), "three payouts");
  await page.reload();
  await expect(page.getByTestId(TID.simClock)).toBeVisible();
  await shot(page, "19-contractor-payouts");
});

test("screens off-cycle", async ({ page, weft }) => {
  await openApp(page, "/app/people/wrk_0042");
  await viewAs(page, "dana");
  await page.getByTestId(OT.personOffCycle).click();
  await page.getByTestId(OT.offCyclePayday).fill("2026-10-27");
  await page.getByTestId(OT.offCycleBonus).fill("1500.00");
  await page.getByTestId(OT.offCycleSubmit).click();
  await expect(page.getByTestId(OT.terminateError)).toContainText("already paid");
  await page.getByTestId(OT.offCycleReason).selectOption("bonus");
  await page.getByTestId(OT.offCycleSubmit).click();
  const p = await eventually(() => weft.proposals("pending"), (ps) => ps.find((x: Proposal) => x.command === "payroll.propose_off_cycle"), "an off-cycle proposal");
  await openApp(page, "/app/inbox");
  await expect(page.getByTestId(tid.inboxCard(p.id))).toContainText("$1,500.00");
  await shot(page, "20-off-cycle-proposal");
});

test("screens memory", async ({ page, weft }) => {
  await weft.post("/v1/routines/rt_memory_digest/trigger", {});
  await eventually(() => weft.routineRuns("rt_memory_digest"), (rs) => (rs as unknown as { summary: string | null }[]).find((r) => /^Memory digest committed/.test(r.summary ?? "")), "a committed digest");
  await openApp(page, "/app/memory");
  await expect(page.getByTestId("memory-file")).toContainText("Headcount by state");
  await shot(page, "17-memory");
});

test("screens wave 3 top bar", async ({ page }) => {
  await openApp(page, "/app/people/wrk_0001");
  await viewAs(page, "dana");
  await expect(page.locator(`header:has([data-testid="${S.envPill}"])`)).toBeVisible();
  await top(page, "21-topbar", 120);
  await page.getByTestId(TID.viewingAs).click();
  await expect(page.getByRole("menu")).toContainText("Managers");
  await top(page, "21b-topbar-persona-menu", 420, true);
  await page.keyboard.press("Escape");
  await page.getByTestId(TID.simClock).click();
  await expect(page.getByTestId(S.clockPopover)).toContainText("Clock");
  await top(page, "21c-topbar-clock", 420, true);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, "/app/people/wrk_0001");
  await top(page, "21d-topbar-mobile", 120);
});

test("screens wave 3 expenses", async ({ page, weft }) => {
  await openApp(page, "/app/expenses");
  await viewAs(page, "dana");
  await expect(page.getByTestId(XT.band("needs_review"))).toHaveAttribute("data-count", "8");
  await shot(page, "22-expenses");
  await weft.post("/v1/routines/rt_expense_review/trigger", {});
  await eventually(() => weft.proposals("pending"), (ps) => { const mine = ps.filter((p: Proposal) => p.command === "expenses.decide"); return mine.length === 8 ? mine : null; }, "eight expense proposals", 60_000);
  await page.reload();
  await page.getByTestId(XT.row("exp_0007")).click();
  await expect(page.getByTestId(XT.drawer).getByTestId(XT.check("DUPLICATE"))).toBeVisible();
  await shot(page, "22b-expense-drawer");
});

test("screens wave 3 time off", async ({ page }) => {
  await openApp(page, "/app/time-off");
  await viewAs(page, "sam");
  await page.getByTestId(TT.tab("requests")).click();
  await expect(page.getByTestId(TT.requestRow("tor_0003")).getByTestId(TT.check("COVERAGE_CONFLICT"))).toBeVisible();
  await shot(page, "23-time-off-requests");
  await page.getByTestId(TT.tab("calendar")).click();
  await expect(page.getByTestId(TT.calendarDay("2026-11-23"))).toHaveAttribute("data-over", "true");
  await shot(page, "23b-time-off-calendar");
});

test("screens wave 3 integrations and chart", async ({ page }) => {
  await openApp(page, "/app/integrations");
  await viewAs(page, "dana");
  for (const v of ["greenhouse", "workday", "checkr", "hireright", "docusign"]) await expect(page.getByTestId(IT.mode(v))).toHaveText("Sandbox");
  await shot(page, "24-integrations");
  await openApp(page, "/app");
  const answer = await askAgent(page, "Show payroll cost by month");
  await expect(answer).toContainText("Sep 2026");
  await expect(page.getByTestId(W3_CHAT_TID.chart).last().locator(".recharts-bar-rectangle").first()).toBeVisible();
  await shot(page, "25-chat-chart");
});

// The cursor assistant (README "The cursor assistant"), the quick way into the conversation the docked Weft agent panel
// holds: a ring in place, a show asked for, a short answer at the pointer, a long one in the panel once the pointer's
// status pill flew into it (Nitish 2026-10-27), a handoff and a change held in the panel, a walkthrough
// asked for, live words while listening (a stubbed recognizer, no model downloaded), a follow-up that continues the
// conversation, and the phone's full-screen panel. The assistant's own card or pill stays open in the shot; rest()
// only moves focus and the pointer away.
test("screens cursor assistant", async ({ page, weft }) => {
  await weft.post("/v1/routines/rt_time_off_requests/trigger", {});
  const prp = await eventually(() => weft.proposals("pending"), (ps) => ps.find((p: Proposal) => p.command === "time_off.decide"), "Ruth's time-off decision in the Inbox");
  const ask = async (question: string, at: { x: number; y: number }) => {
    await page.mouse.move(at.x, at.y);
    await page.keyboard.press("ControlOrMeta+KeyJ");
    await page.getByTestId(A.input).fill(question);
    await page.getByTestId(A.input).press("Enter");
    await expect(page.getByTestId(A.popover)).toBeVisible();
  };
  await openApp(page, "/app/inbox");
  await viewAs(page, "dana");
  await expect(page.getByTestId(tid.inboxCard(prp.id))).toBeVisible();
  // Where: the Approve control on this page is ringed; the answer runs past a card, so the pointer's pill flies into
  // the panel, which holds it.
  await ask("Where do I approve Ruth's time off?", { x: 760, y: 140 });
  await expect(page.getByTestId(A.ring)).toHaveAttribute("data-label", "Approve it here");
  await expect(page.locator("[data-agent-panel] article").last().getByTestId(TID.agentAnswer)).toContainText("Time-off decisions wait in the Inbox");
  await expect(page.getByTestId(A.popover)).toHaveCount(0);
  await expect(page.getByTestId(AM.flight)).toHaveCount(0);
  await shot(page, "42-assist-point");
  await page.keyboard.press("Escape");
  // Asked to be shown: the draft opens with Needs review ringed, and the answer is two sentences that name no record
  // (answerHome: short), so it is the card at the pointer, never the pill.
  await ask("Show me the Oct 30 payroll flags", { x: 760, y: 140 });
  await expect(page).toHaveURL(/\/app\/payroll\/pay_2026_10_30/);
  await expect(page.getByTestId(A.ring)).toHaveAttribute("data-label", "Needs review");
  await expect(page.getByTestId(AM.summary)).toContainText("These paychecks need review");
  await expect(page.getByTestId(AM.pill)).toHaveCount(0);
  await shot(page, "43-assist-navigate");
  await page.keyboard.press("Escape");
  // The answer at the pointer: the conversation's title with Open in panel, the question, its summary, one action row and the reply row.
  await openApp(page, "/app/payroll");
  await ask("Where is the audit log?", { x: 700, y: 160 });
  await expect(page.getByTestId(AM.summary)).toContainText("Every change is a row in the audit log");
  await expect(page.getByTestId(AM.details)).toBeVisible();
  await shot(page, "44-assist-answer");
  // A follow-up at the pointer within 10 minutes: the composer continues the conversation.
  await page.keyboard.press("Escape");
  await page.mouse.move(700, 160);
  await page.keyboard.press("ControlOrMeta+KeyJ");
  await expect(page.getByTestId(A.continues)).toContainText("Continues: Where do I approve Ruth");
  await page.getByTestId(A.input).fill("Where is the clock?");
  await page.waitForTimeout(600);
  await page.evaluate(() => document.documentElement.dispatchEvent(new PointerEvent("pointerleave")));
  await page.screenshot({ path: `${OUT}/50-assist-follow-up.png` });
  await page.keyboard.press("Escape");
  // A long answer: the steps of a how-to are a list; the pointer's pill flies into the panel, which holds it.
  await openApp(page, "/app/payroll/pay_2026_10_30");
  await ask("How do I run payroll end to end?", { x: 760, y: 140 });
  await expect(page.locator("[data-agent-panel] article").last().getByTestId(TID.agentAnswer)).toContainText("say walk me through it");
  await expect(page.getByTestId(A.popover)).toHaveCount(0);
  await expect(page.getByTestId(AM.flight)).toHaveCount(0);
  await shot(page, "47-assist-long-answer");
  await page.keyboard.press("Escape");
  // The handoff to the full agent: the panel holds it with the cited answer once the pointer's pill flew in (its Show
  // me buttons are archived, off by default).
  await openApp(page, "/app");
  await ask("Compare the last three pay runs and show me the outliers", { x: 760, y: 140 });
  await expect(page.locator("[data-agent-panel] [data-tour=agent-run]").last()).toHaveAttribute("data-status", "done", { timeout: 20_000 });
  await expect(page.locator("[data-agent-panel] article").last().getByTestId(TID.agentAnswer)).toContainText("the open draft stands out");
  await expect(page.getByTestId(A.popover)).toHaveCount(0);
  await expect(page.getByTestId(AM.flight)).toHaveCount(0);
  await page.screenshot({ path: `${OUT}/45-assist-handoff.png` });
  await page.keyboard.press("Escape");
  // A walkthrough asked for, on the tour's ring.
  await ask("Walk me through running payroll end to end", { x: 760, y: 140 });
  await expect(page.getByTestId(A.walk)).toContainText("Step 1 of 5");
  await expect(page).toHaveURL(/\/app\/payroll$/);
  await shot(page, "46-assist-walkthrough");
  await page.keyboard.press("Escape");
});

test("screens cursor assistant change in the panel", async ({ page, weft }) => {
  await page.request.put("/api/v1/settings/agent", { data: { chatCanPropose: true }, headers: { "x-weft-principal": "usr_dana" } });
  try {
    await openApp(page, "/app");
    await viewAs(page, "dana");
    await page.mouse.move(760, 140);
    await page.keyboard.press("ControlOrMeta+KeyJ");
    await page.getByTestId(A.input).fill("Pay Hollis Grey an off-cycle bonus of $1,500.00 with payday Oct 27");
    await page.getByTestId(A.input).press("Enter");
    const p = await eventually(() => weft.proposals("pending"), (ps) => ps.find((x: Proposal) => x.command === "payroll.propose_off_cycle"), "the task files the off-cycle proposal");
    await expect(page.locator("[data-agent-panel]").getByTestId(W3_CHAT_TID.card(p.id))).toBeVisible();
    // Waiting on the decision, the pointer's pill flew into the panel, which shows the card.
    await expect(page.getByTestId(A.popover)).toHaveCount(0, { timeout: 20_000 });
    await expect(page.getByTestId(AM.flight)).toHaveCount(0);
    await shot(page, "49-assist-proposal");
  } finally {
    await page.request.put("/api/v1/settings/agent", { data: { chatCanPropose: false }, headers: { "x-weft-principal": "usr_dana" } });
  }
});

// The status pill while a hand-off works (Nitish 2026-10-27): the panel stays closed, and the pill at the pointer says
// the step the turn is on, with Stop; pressed, it would fly into the panel. The chat run's first model step is held
// (scenarios/chat_held_raise.json), so the shot is taken while it works.
test("screens cursor assistant status pill", async ({ page, weft }) => {
  await page.addInitScript(() => { try { window.localStorage.setItem("weft.agentOpen", "0"); } catch { /* storage blocked */ } });
  await openApp(page, "/app");
  await viewAs(page, "dana");
  await page.mouse.move(760, 140);
  await page.keyboard.press("ControlOrMeta+KeyJ");
  const accepted = page.waitForResponse((r) => r.request().method() === "POST" && /\/api\/v1\/agent\/runs$/.test(new URL(r.url()).pathname));
  await page.getByTestId(A.input).fill("Give Felix Wainwright a raise of 2 percent from November 16");
  await page.getByTestId(A.input).press("Enter");
  const { runId } = (await (await accepted).json()) as { runId: string };
  await eventually(() => weft.get<{ handoff?: { to: string | null } }>(`/v1/agent/runs/${runId}/trace`), (t) => t.handoff?.to ?? undefined, "the request is handed to the full agent");
  const pill = page.getByTestId(AM.pill);
  await expect(pill).toHaveAttribute("data-state", "working");
  await expect(page.locator("[data-agent-panel]")).toHaveCount(0);
  await expect(pill.getByTestId(AM.pillLine)).not.toHaveText("Working...");
  await shot(page, "61-assist-pill-working");
  await pill.getByTestId(A.stop).click();
  await expect(pill).toHaveAttribute("data-state", "stopped");
});

// The Viewing as menu with Speak answers on, and Keep listening after a spoken answer under it (the card's old voice
// toggles, option B, Nitish 2026-10-27), each saying its state.
test("screens cursor assistant voice switches", async ({ page }) => {
  await openApp(page, "/app");
  await viewAs(page, "dana");
  await page.getByTestId(TID.viewingAs).click();
  await page.getByTestId(A.voiceOut).click();
  await expect(page.getByTestId(A.voiceOut)).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId(A.keepListening)).toContainText("Off");
  await top(page, "62-assist-voice-switches", 640, true);
  await page.keyboard.press("Escape");
});

test("screens cursor assistant live words", async ({ page }) => {
  await stubbedCaptions(page, ["Where is the audit log on this page?"], { finalAfterMs: 8_000 });
  await openApp(page, "/app/payroll");
  await viewAs(page, "dana");
  // A double right-click in the empty part of the page, under the pay runs.
  await page.mouse.click(560, 520, { button: "right" });
  await page.mouse.click(560, 520, { button: "right" });
  // Hands-free: the words wait, pauses and all, for a second double right-click or Enter.
  await expect(page.getByTestId(A.liveWords).locator("[data-tentative]")).toHaveText("page?");
  await page.evaluate(() => document.documentElement.dispatchEvent(new PointerEvent("pointerleave")));
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/48-assist-live-words.png` });
  await page.keyboard.press("Escape");
});

test("screens cursor assistant phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, "/app");
  await page.keyboard.press("ControlOrMeta+KeyJ");
  await page.getByTestId(A.input).fill("How do I run payroll end to end?");
  await page.getByTestId(A.input).press("Enter");
  await page.getByTestId(AM.details).click();
  await expect(page.locator("[data-agent-panel]").getByTestId(TID.agentAnswer).last()).toContainText("say walk me through it");
  await expect(page.getByTestId(A.popover)).toHaveCount(0);
  await shot(page, "51-assist-phone");
});

// The UI revamp (Nitish, 2026-10-26; README "The UI revamp"): agent mode at the cursor with its pill and outline, the
// answer card (option B, 2026-10-27), push-to-talk's cue, the panel's chat turn with its work line and a citation's hover card, the
// sidebar's icon strip and its peek, and a proposal card with its Details open. Agent mode shots keep the pointer where
// it is (the cue and the outline follow it); a browser screenshot never draws the cursor itself.
test("screens UI revamp agent mode", async ({ page }) => {
  await page.addInitScript(() => { try { window.localStorage.setItem("weft.agentOpen", "0"); } catch { /* storage blocked */ } });
  await openApp(page, "/app/payroll/pay_2026_10_30");
  await viewAs(page, "dana");
  const row = page.getByTestId("payroll-row-wrk_0026");
  await expect(row).toBeVisible();
  const box = (await row.boundingBox())!;
  await page.mouse.move(box.x + 60, box.y + box.height / 2);
  await page.mouse.click(box.x + 60, box.y + box.height / 2, { button: "right" });
  await expect(page.getByTestId(A.composer)).toContainText("About: Lena Brooks");
  await page.getByTestId(A.input).fill("How many need review?");
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${OUT}/52-agent-mode.png` });
  await page.getByTestId(A.input).press("Enter");
  await expect(page.getByTestId(AM.summary)).toBeVisible();
  await expect(page.getByTestId(AM.cue)).toHaveAttribute("data-cue", "mode");
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${OUT}/53-agent-dialogue.png` });
  await page.keyboard.press("Escape");
});

test("screens UI revamp push-to-talk", async ({ page }) => {
  await fakeSpeech(page, "Where is the audit log?");
  await page.addInitScript(() => { try { window.localStorage.setItem("weft.agentOpen", "0"); } catch { /* storage blocked */ } });
  await openApp(page, "/app/inbox");
  await viewAs(page, "dana");
  const h1 = (await page.locator("main h1").first().boundingBox())!;
  await page.mouse.move(h1.x + h1.width + 120, h1.y + h1.height / 2);
  await page.mouse.down({ button: "right" });
  await expect(page.getByTestId(AM.cue)).toContainText("Talking… release to send");
  await expect(page.getByTestId(A.input)).toHaveValue("Where is the audit log?");
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/54-agent-push-to-talk.png` });
  await page.mouse.up({ button: "right" });
  await expect(page.getByTestId(AM.summary)).toBeVisible();
  await page.keyboard.press("Escape");
});

test("screens UI revamp panel turn", async ({ page }) => {
  await openApp(page, "/app/payroll");
  await viewAs(page, "dana");
  const answer = await askAgent(page, "Compare the last three pay runs");
  await expect(answer).toContainText("the open draft stands out");
  const turn = page.locator("[data-agent-panel] article").last();
  await expect(turn.getByTestId(CT.actions)).toBeVisible();
  await shot(page, "56-panel-turn");
  await turn.getByTestId(CT.workLine).click();
  await expect(turn.getByTestId(CT.workSteps)).toBeVisible();
  await answer.getByTestId("agent-answer-cite").first().hover();
  await expect(page.getByTestId(CT.citeCard)).toBeVisible();
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${OUT}/57-panel-work-line.png` });
});

test("screens UI revamp sidebar and cards", async ({ page, weft }) => {
  await weft.post("/v1/routines/rt_pre_payroll/trigger", {});
  const submit = await eventually(() => weft.proposals("pending"), (ps) => ps.find((p: Proposal) => p.command === "payroll.submit_run"), "the pre-payroll submit proposal");
  await openApp(page, "/app/inbox");
  await viewAs(page, "dana");
  const card = page.getByTestId(tid.inboxCard(submit.id));
  await expect(card).toBeVisible();
  await card.getByTestId(PC.detailsToggle).click();
  await expect(card.getByTestId(PC.details)).toBeVisible();
  await shot(page, "60-proposal-details");
  await page.locator(`#${DOM.sidebar}`).hover();
  await page.getByTestId(SIDEBAR_TID.toggle).click();
  await expect(page.getByTestId(SIDEBAR_TID.dock)).toHaveAttribute("data-state", "collapsed");
  await page.mouse.move(900, 500);
  await expect(page.getByTestId(SIDEBAR_TID.inboxDot)).toBeVisible();
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${OUT}/58-sidebar-strip.png` });
  await page.mouse.move(28, 400);
  await expect(page.getByTestId(SIDEBAR_TID.dock)).toHaveAttribute("data-peek", "true");
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${OUT}/59-sidebar-peek.png` });
  // Back to the full sidebar, so the choice saved in this browser does not reach the next test.
  await page.getByTestId(SIDEBAR_TID.toggle).click();
  await expect(page.getByTestId(SIDEBAR_TID.dock)).toHaveAttribute("data-state", "expanded");
});
