// The narrated task's presenter run with no page to move (Watch quietly: captions only), its card rendered to static
// markup, and the Inbox card's task marks. The presenter plays each scene for its dwell (held while paused or hovered),
// keeps the earlier captions, shows a grounded line once, skips to the latest scene, never waits for anything the run
// does, and with no way to move the page leaves the finale as a chip with its closing words. The card shows only code
// words, the stored preview's facts and grounded lines, and on a phone collapses to a two-line strip.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { W3_CHAT_TID, type ApprovalCardW3, type Proposal, type RunStepRow } from "@weft/contracts";
import { dwellFor, FINALE_COPY, type Scene, type TaskFinale } from "../../../packages/contracts/src/ext/present";
import { ASSIST_TID, type ClosingChip } from "../../../packages/contracts/src/ext/assist";
import { AGENT_MODE_TID } from "../../../packages/contracts/src/ext/agent-mode";
import { IDLE_VIEW, TaskPresenter, type PresenterEnv, type PresenterView } from "../src/components/assist/presenter";
import { TaskCard, type TaskCardProps } from "../src/components/assist/task-card";
import { TASK_COPY } from "../src/components/assist/copy";
import { ProposalCard, TASK_CONTINUES } from "../src/components/app/inbox/proposal-card";
import type { AssistTrace } from "../src/components/assist/run-core";

// The archived answer actions (lib/answer-actions.ts, off by default) are switched on here to keep testing the code
// behind them; one test below renders with the switch off.
const answerActions = vi.hoisted(() => ({ on: true }));
vi.mock("@/lib/answer-actions", () => ({ ANSWER_ACTIONS_KEY: "weft.flags.answerActions", answerActionsOn: () => answerActions.on, useAnswerActions: () => answerActions.on }));

const scene = (n: number, over: Partial<Scene> = {}): Scene => ({
  key: `run_0042:${n}`, n, segment: 0, kind: "stay", tool: "reports.query", route: null, ring: null, caption: `Caption ${n}`, narrationRef: null, dwellMs: 1_600, ...over,
});
const row = (n: number, over: Partial<RunStepRow>): RunStepRow => ({
  runId: "run_0042", n, parentN: null, stage: "dispatch", kind: "tool_call", callId: null, toolName: null, toolArgs: null, outcome: "ok",
  result: null, native: null, usage: null, costUsdMicros: 0, attempt: 1, requestId: null, prefixHash: null, timings: null, createdAt: "2026-10-26T15:30:00.000Z", ...over,
});

function quietPresenter(over: Partial<PresenterEnv> = {}) {
  const views: PresenterView[] = [];
  const hovered = { on: false };
  const env: PresenterEnv = {
    here: () => "/app", push: () => { throw new Error("a quiet presenter never moves the page"); }, sheetRoom: () => 0, mayShow: () => true,
    expectRoute: () => undefined, left: () => undefined, hovered: () => hovered.on, watchingNow: () => false, onView: (v) => views.push(v), ...over,
  };
  const p = new TaskPresenter(env, { quiet: true, home: "/app" });
  return { p, views, hovered, last: () => views.at(-1) ?? IDLE_VIEW };
}

describe("the presenter, captions only", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("plays each scene for its dwell with its grounded line once, keeps the earlier captions, then holds while the run works", async () => {
    const { p, last } = quietPresenter();
    const steps = [
      row(1, { kind: "model_call", stage: "model", outcome: null }),
      row(2, { kind: "verify", stage: "post", parentN: 1, result: { narration: "Checking Lena's expense first", grounded: true } }),
      row(3, { parentN: 1, toolName: "expenses__get" }), row(4, { parentN: 1, toolName: "people__get" }),
    ];
    p.feed({ scenes: [scene(3, { narrationRef: 2 }), scene(4)], steps, tainted: false, working: true, finale: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(last().scene?.n).toBe(3);
    expect(last().narration).toBe("Checking Lena's expense first");
    await vi.advanceTimersByTimeAsync(dwellFor("Caption 3", "Checking Lena's expense first") + 150);
    expect(last().scene?.n).toBe(4);
    expect(last().narration).toBeNull();
    expect(last().lines).toEqual(["Caption 3"]);
    await vi.advanceTimersByTimeAsync(dwellFor("Caption 4") + 150);
    expect(last().holding).toBe(true);
    expect(last().lines).toEqual(["Caption 3", "Caption 4"]);
    expect(last().rings).toEqual([]);
    p.dispose();
  });

  it("a tainted run shows captions only, never a narration line", async () => {
    const { p, last } = quietPresenter();
    const steps = [row(1, { kind: "model_call", stage: "model", outcome: null }), row(2, { kind: "verify", stage: "post", parentN: 1, result: { narration: "Reading the notice", grounded: true } }), row(3, { parentN: 1 })];
    p.feed({ scenes: [scene(3, { narrationRef: 2 })], steps, tainted: true, working: true, finale: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(last().scene?.n).toBe(3);
    expect(last().narration).toBeNull();
    p.dispose();
  });

  it("Pause holds the scene, and so does hovering the card; Resume and leaving it go on", async () => {
    const { p, last, hovered } = quietPresenter();
    p.feed({ scenes: [scene(1), scene(2)], steps: [], tainted: false, working: true, finale: null });
    await vi.advanceTimersByTimeAsync(0);
    p.pause();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(last().scene?.n).toBe(1);
    expect(last().paused).toBe(true);
    p.resume();
    hovered.on = true;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(last().scene?.n).toBe(1);
    hovered.on = false;
    await vi.advanceTimersByTimeAsync(dwellFor("Caption 1") + 200);
    expect(last().scene?.n).toBe(2);
    p.dispose();
  });

  it("Skip goes to the latest scene; the earlier ones become caption lines", async () => {
    const { p, last } = quietPresenter();
    p.feed({ scenes: [scene(1), scene(2), scene(3), scene(4)], steps: [], tainted: false, working: true, finale: null });
    await vi.advanceTimersByTimeAsync(0);
    p.skip();
    await vi.advanceTimersByTimeAsync(150);
    expect(last().scene?.n).toBe(4);
    expect(last().lines).toEqual(expect.arrayContaining(["Caption 2", "Caption 3"]));
    p.dispose();
  });

  it("with no way to move the page, the finale waits as a chip with its closing words, and plays once per round", async () => {
    const { p, last } = quietPresenter();
    const card: ApprovalCardW3 = { proposalId: "prp_0012", headline: "Approve Lena Brooks's meal expense", risk: "R2", moneyCents: 4_210, routineName: null, subjectName: "Lena Brooks", approverName: "Dana Whitfield", fields: [], status: "pending" };
    const f: TaskFinale = { runId: "run_0042", round: 1, roundsLeft: 2, proposalIds: ["prp_0012"], cards: [card], perCard: {}, after: null, answer: null, route: "/app/inbox?proposals=prp_0012", notes: {} };
    p.feed({ scenes: [scene(1)], steps: [], tainted: false, working: false, finale: f });
    await vi.advanceTimersByTimeAsync(dwellFor("Caption 1") + 200);
    expect(last().finaleChip).toBe(1);
    expect(last().finaleDone).toBe(true);
    expect(last().beat).toEqual({ kind: "finish", lines: ["To finish: decide this card.", FINALE_COPY.continues] });
    const n = last();
    p.feed({ scenes: [scene(1)], steps: [], tainted: false, working: false, finale: f });
    await vi.advanceTimersByTimeAsync(500);
    expect(last().finaleChip).toBe(n.finaleChip);
    p.dispose();
  });

  it("a card decided while the others wait: the finish beat and the chip count follow the finale, not the count it played with", async () => {
    const { p, last } = quietPresenter();
    const card = (id: string): ApprovalCardW3 => ({ proposalId: id, headline: `Card ${id}`, risk: "R2", moneyCents: 4_210, routineName: null, subjectName: "Lena Brooks", approverName: null, fields: [], status: "pending" });
    const f = (ids: string[]): TaskFinale => ({ runId: "run_0042", round: 1, roundsLeft: 2, proposalIds: ids, cards: ids.map(card), perCard: {}, after: null, answer: null, route: `/app/inbox?proposals=${ids.join(",")}`, notes: {} });
    p.feed({ scenes: [], steps: [], tainted: false, working: false, finale: f(["prp_0012", "prp_0013"]) });
    await vi.advanceTimersByTimeAsync(200);
    expect(last()).toMatchObject({ finaleChip: 2, finaleDone: true, beat: { kind: "finish", lines: [FINALE_COPY.toFinish(2), FINALE_COPY.continues] } });
    // The person approves one; the trace, read again, still waits on the other under the same round.
    p.feed({ scenes: [], steps: [], tainted: false, working: false, finale: f(["prp_0013"]) });
    await vi.advanceTimersByTimeAsync(200);
    expect(last()).toMatchObject({ finaleChip: 1, finaleDone: true, beat: { kind: "finish", lines: [FINALE_COPY.toFinish(1), FINALE_COPY.continues] } });
    p.dispose();
  });

  it("Show me what happened shows captions only: a condensed scene never carries a batch's narration line", async () => {
    const { p, views } = quietPresenter();
    const steps = [
      row(1, { kind: "model_call", stage: "model", outcome: null }),
      row(2, { kind: "verify", stage: "post", parentN: 1, result: { narration: "Checking Lena's record first", grounded: true } }),
      row(3, { parentN: 1, toolName: "people__get" }), row(4, { parentN: 1, toolName: "expenses__list" }),
    ];
    const s = [scene(3, { route: "/app/people/wrk_0026", kind: "record", narrationRef: 2 }), scene(4, { route: "/app/people/wrk_0026", kind: "record", caption: "A later caption" })];
    p.seen(s);
    p.feed({ scenes: s, steps, tainted: false, working: false, finale: null });
    await vi.advanceTimersByTimeAsync(0);
    p.replay(s, 0);
    await vi.advanceTimersByTimeAsync(0);
    const replayed = views.filter((v) => v.scene?.key.endsWith(":replay"));
    expect(replayed.length).toBeGreaterThan(0);
    expect(replayed[0]!.scene?.caption).toBe("A later caption");
    for (const v of replayed) expect(v.narration).toBeNull();
    p.dispose();
  });

  it("a reopened card plays only what is new", async () => {
    const { p, last } = quietPresenter();
    p.seen([scene(1), scene(2)]);
    p.feed({ scenes: [scene(1), scene(2), scene(3)], steps: [], tainted: false, working: true, finale: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(last().scene?.n).toBe(3);
    p.dispose();
  });
});

const trace = (over: Partial<AssistTrace> = {}): AssistTrace => ({
  run: { id: "run_0042", status: "running", tainted: false, taintedBy: null, summary: null, mode: "task" } as AssistTrace["run"], steps: [], proposals: [], actions: [], children: [],
  task: { mode: "task", round: 1, rounds: 3, canPropose: true, state: "working", note: null, outcomes: {}, continuesRunId: null }, ...over,
} as AssistTrace);
const props = (over: Partial<TaskCardProps> = {}): TaskCardProps => ({
  runId: "run_0042", trace: trace(), status: "running", view: { ...IDLE_VIEW, scene: scene(3, { caption: "Checking the $42.10 meals expense from Lena Brooks" }), narration: "Checking who approves it", played: 1 },
  threadId: "thr_0123456789abcdef0123", sheet: false, collapsed: false, onExpand: () => undefined, stop: "idle", continueState: "idle", onInbox: false, canProposeSetting: null, admin: false,
  reducedMotion: false, onPause: () => undefined, onResume: () => undefined, onSkip: () => undefined, onStop: () => undefined, onContinue: () => undefined,
  onReplay: () => undefined, onShowFinale: () => undefined, onChip: () => undefined, onReply: () => undefined, ...over,
});
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ").replace(/ :/g, ":").trim();

describe("the task card", () => {
  it("shows the caption with the grounded line under it, and the person's controls while the task plays", () => {
    const html = renderToStaticMarkup(<TaskCard {...props()} />);
    expect(html).toContain(`data-testid="${ASSIST_TID.taskCaption}"`);
    expect(text(html)).toContain("Checking the $42.10 meals expense from Lena Brooks");
    expect(text(html)).toContain("Checking who approves it");
    for (const t of [ASSIST_TID.taskPause, ASSIST_TID.taskSkip, ASSIST_TID.taskStop]) expect(html, t).toContain(`data-testid="${t}"`);
    // Watch quietly and Open in Agent are retired: the task lives in the agent panel, and the card shows for a replay.
    for (const t of ["assist-task-quiet", "assist-open-in-agent"]) expect(html, t).not.toContain(`data-testid="${t}"`);
    expect(html).not.toContain(`data-testid="${ASSIST_TID.taskContinue}"`);
  });

  it("while it waits: Continue now, the round, and copies of the cards only away from the Inbox", () => {
    const card: ApprovalCardW3 = { proposalId: "prp_0012", headline: "Approve Lena Brooks's meal expense", risk: "R2", moneyCents: 4_210, routineName: null, subjectName: "Lena Brooks", approverName: "Dana Whitfield", fields: [], status: "pending" };
    const f: TaskFinale = { runId: "run_0042", round: 2, roundsLeft: 1, proposalIds: ["prp_0012"], cards: [card], perCard: {}, after: null, answer: null, route: "/app/inbox?proposals=prp_0012", notes: {} };
    const t = trace({ finale: f, task: { mode: "task", round: 2, rounds: 3, canPropose: true, state: "waiting", note: null, outcomes: {}, continuesRunId: null }, run: { ...trace().run, status: "waiting" } });
    const away = renderToStaticMarkup(<TaskCard {...props({ trace: t, status: "waiting", view: { ...IDLE_VIEW, beat: { kind: "finish", lines: ["To finish: decide this card.", FINALE_COPY.continues] }, finaleDone: true } })} />);
    expect(away).toContain(`data-testid="${ASSIST_TID.taskContinue}"`);
    expect(text(away)).toContain("Round 2 of 3");
    expect(text(away)).toContain("Waiting on you");
    expect(away).toContain(`data-testid="${ASSIST_TID.card}"`);
    const inbox = renderToStaticMarkup(<TaskCard {...props({ trace: t, status: "waiting", onInbox: true, view: { ...IDLE_VIEW, finaleDone: true } })} />);
    expect(inbox).not.toContain(`data-testid="${ASSIST_TID.card}"`);
  });

  it("a finale beat shows the card's stored facts, the grounded line and the code note", () => {
    const view: PresenterView = { ...IDLE_VIEW, beat: { kind: "card", id: "prp_0012", index: 0, total: 2, facts: { headline: "Approve Lena Brooks's meal expense", moneyCents: 4_210, subjectName: "Lena Brooks", approverName: "Dana Whitfield", expiresAt: null }, line: "Approves it so it is paid on Oct 30", note: FINALE_COPY.selfApproval } };
    const t = text(renderToStaticMarkup(<TaskCard {...props({ status: "waiting", view })} />));
    for (const w of ["Card 1 of 2", "Approve Lena Brooks's meal expense", "Moves $42.10", "For Lena Brooks", "Waiting on Dana Whitfield", "Approves it so it is paid on Oct 30", FINALE_COPY.selfApproval, "You decide here"]) expect(t).toContain(w);
  });

  it("with proposing off, the ending says so in code words, with a Settings link only for an admin", () => {
    const t = trace({ run: { ...trace().run, status: "done", summary: "Lena's expense is under the meal cap." }, task: { mode: "task", round: 1, rounds: 3, canPropose: false, state: "done", note: null, outcomes: {}, continuesRunId: null } });
    const admin = renderToStaticMarkup(<TaskCard {...props({ trace: t, status: "done", canProposeSetting: false, admin: true, view: IDLE_VIEW })} />);
    expect(text(admin)).toContain(FINALE_COPY.proposeOff);
    expect(admin).toContain('href="/app/settings"');
    expect(text(admin)).toContain("Lena's expense is under the meal cap.");
    const manager = renderToStaticMarkup(<TaskCard {...props({ trace: t, status: "done", canProposeSetting: false, admin: false, view: IDLE_VIEW })} />);
    expect(manager).not.toContain('href="/app/settings"');
    const on = renderToStaticMarkup(<TaskCard {...props({ trace: t, status: "done", canProposeSetting: true, view: IDLE_VIEW })} />);
    expect(text(on)).toContain(TASK_COPY.onlyLooked);
  });

  it("its answer's citations open their sources and its ids read as their records, as in the panel", () => {
    // The card once drew no chip for any citation (it passed no sources) and read ids as their generic words.
    const source = { cite: "res_0005", nth: 0, label: "Oct 16 to 31 payroll", where: "Opens this pay run in Payroll", route: "/app/payroll/pay_2026_10_30", intent: "payroll.open", params: [{ name: "payrollId", value: "pay_2026_10_30" }], outline: { kind: "record" as const, id: "pay_2026_10_30" } };
    const read = { n: 1, kind: "tool_call", toolName: "payroll__get_run", outcome: "ok", result: { outcome: { ok: true, status: "done", resultId: "res_0005", data: { run_id: "pay_2026_10_30", flagged: [{ worker: "Lena Brooks (wrk_0026)" }] } } } } as unknown as AssistTrace["steps"][number];
    const t = { ...trace({ run: { ...trace().run, status: "done", summary: "The draft flags wrk_0026's paycheck [res_0005]." }, steps: [read], task: { mode: "task", round: 1, rounds: 3, canPropose: true, state: "done", note: null, outcomes: {}, continuesRunId: null } }), sources: [source] } as AssistTrace;
    const html = renderToStaticMarkup(<TaskCard {...props({ trace: t, status: "done", view: IDLE_VIEW })} />);
    expect(html).toContain('data-testid="agent-answer-cite"');
    expect(html).toContain('href="/app/payroll/pay_2026_10_30"');
    expect(text(html)).toContain("The draft flags Lena Brooks's paycheck");
  });

  it("the done ending lists what happened to each card in code words", () => {
    const t = trace({ run: { ...trace().run, status: "done", summary: "Done." }, cards: [{ proposalId: "prp_0012", headline: "Approve Lena Brooks's meal expense", risk: "R2", moneyCents: 4_210, routineName: null, subjectName: null, approverName: null, fields: [], status: "approved" }], task: { mode: "task", round: 2, rounds: 3, canPropose: true, state: "done", note: null, outcomes: { prp_0012: "Approved and executed" }, continuesRunId: null } });
    expect(text(renderToStaticMarkup(<TaskCard {...props({ trace: t, status: "done", view: IDLE_VIEW })} />))).toContain("Approved and executed: Approve Lena Brooks's meal expense");
  });

  it("a task that ended on a question offers Reply, and only then", () => {
    const ask = trace({ run: { ...trace().run, status: "done", summary: "Which offer do you mean?" }, task: { mode: "task", round: 1, rounds: 3, canPropose: true, state: "needs_reply", note: null, outcomes: {}, continuesRunId: null } });
    expect(renderToStaticMarkup(<TaskCard {...props({ trace: ask, status: "done", view: IDLE_VIEW })} />)).toContain(`data-testid="${ASSIST_TID.taskReplyOpen}"`);
    const done = trace({ run: { ...trace().run, status: "done", summary: "Done." }, task: { ...ask.task!, state: "done" } });
    expect(renderToStaticMarkup(<TaskCard {...props({ trace: done, status: "done", view: IDLE_VIEW })} />)).not.toContain(`data-testid="${ASSIST_TID.taskReplyOpen}"`);
  });

  it("as the cursor's replay it carries no follow-up actions and ends with View more details (features 1 and 2)", () => {
    const card: ApprovalCardW3 = { proposalId: "prp_0012", headline: "Approve Lena Brooks's meal expense", risk: "R2", moneyCents: 4_210, routineName: null, subjectName: "Lena Brooks", approverName: "Dana Whitfield", fields: [], status: "pending" };
    const f: TaskFinale = { runId: "run_0042", round: 2, roundsLeft: 1, proposalIds: ["prp_0012"], cards: [card], perCard: {}, after: null, answer: null, route: "/app/inbox?proposals=prp_0012", notes: {} };
    const waiting = trace({ finale: f, scenes: [scene(1)], task: { mode: "task", round: 2, rounds: 3, canPropose: true, state: "waiting", note: null, outcomes: {}, continuesRunId: null }, run: { ...trace().run, status: "waiting" } });
    const playing: PresenterView = { ...IDLE_VIEW, scene: scene(1), played: 1 };
    const atCursor = { atCursor: true, onDetails: () => undefined } as const;
    const html = renderToStaticMarkup(<TaskCard {...props({ trace: waiting, status: "waiting", view: playing, ...atCursor })} />);
    for (const t of [ASSIST_TID.card, ASSIST_TID.taskContinue, W3_CHAT_TID.cardApprove(card.proposalId)]) expect(html, t).not.toContain(`data-testid="${t}"`);
    expect(html).not.toMatch(/>\s*Approve\s*</);
    // The captions and the person's controls over the replay stay.
    for (const t of [ASSIST_TID.taskCaption, ASSIST_TID.taskPause, ASSIST_TID.taskSkip, ASSIST_TID.taskStop]) expect(html, t).toContain(`data-testid="${t}"`);
    expect(html).toContain(`data-testid="${AGENT_MODE_TID.details}"`);
    expect(text(html)).toContain("View more details");

    const chip: ClosingChip = { id: "lvr_0003", label: "Caleb's time off", intent: "entity.show", params: [], route: "/app/time-off", anchor: null, selectors: [] };
    const asked = trace({ closing: { chips: [chip], choose: null, proposals: [] }, scenes: [scene(1)], run: { ...trace().run, status: "done", summary: "Which offer do you mean?" }, task: { mode: "task", round: 1, rounds: 3, canPropose: true, state: "needs_reply", note: null, outcomes: {}, continuesRunId: null } });
    const over = renderToStaticMarkup(<TaskCard {...props({ trace: asked, status: "done", view: IDLE_VIEW, ...atCursor })} />);
    expect(over).not.toContain(`data-testid="${ASSIST_TID.chip}"`);
    expect(over).not.toContain(`data-testid="${ASSIST_TID.taskReplyOpen}"`);
    expect(over).toContain(`data-testid="${ASSIST_TID.taskReplay}"`);
    expect(over).toContain(`data-testid="${AGENT_MODE_TID.details}"`);
    // The same trace away from the cursor still offers them (the panel's own rendering is unchanged).
    const panel = renderToStaticMarkup(<TaskCard {...props({ trace: asked, status: "done", view: IDLE_VIEW })} />);
    expect(panel).toContain(`data-testid="${ASSIST_TID.chip}"`);
    expect(panel).not.toContain(`data-testid="${AGENT_MODE_TID.details}"`);
  });

  it("with the answer actions archived (the default) the replay offers no Show me what happened, no finale Show me and no Show me chips", () => {
    answerActions.on = false;
    try {
      const chip: ClosingChip = { id: "lvr_0003", label: "Caleb's time off", intent: "entity.show", params: [], route: "/app/time-off", anchor: null, selectors: [] };
      const asked = trace({ closing: { chips: [chip], choose: null, proposals: [] }, scenes: [scene(1)], run: { ...trace().run, status: "done", summary: "Caleb's time off is approved." }, task: { mode: "task", round: 1, rounds: 3, canPropose: true, state: "done", note: null, outcomes: {}, continuesRunId: null } });
      for (const atCursor of [true, false]) {
        const html = renderToStaticMarkup(<TaskCard {...props({ trace: asked, status: "done", view: { ...IDLE_VIEW, finaleChip: 1, finaleDone: true }, atCursor, onDetails: () => undefined })} />);
        for (const t of [ASSIST_TID.taskReplay, ASSIST_TID.chip]) expect(html, `${t} at the cursor: ${atCursor}`).not.toContain(`data-testid="${t}"`);
        expect(html).not.toContain(FINALE_COPY.chip(1));
      }
    } finally {
      answerActions.on = true;
    }
  });

  it("on a phone, collapses to a strip with the caption, Pause and Skip as 44 px targets", () => {
    const html = renderToStaticMarkup(<TaskCard {...props({ sheet: true, collapsed: true })} />);
    expect(html).toContain('data-collapsed="true"');
    expect(html).toContain(`data-testid="${ASSIST_TID.taskExpand}"`);
    expect(html).toContain(`data-testid="${ASSIST_TID.taskPause}"`);
    expect(html).toContain(`data-testid="${ASSIST_TID.taskSkip}"`);
    expect(html).not.toContain(`data-testid="${ASSIST_TID.taskStop}"`);
    expect(html).toContain("h-11 min-w-11");
  });

  it("through the Inbox finale's beats, Pause and Skip stay (the beats advance on their own), on the card and the strip", () => {
    const beat = { kind: "card" as const, id: "prp_0012", index: 0, total: 2, facts: { headline: "Approve Lena Brooks's meal expense", moneyCents: 4_210, subjectName: "Lena Brooks", approverName: null, expiresAt: null }, line: null, note: null };
    const waiting = { ...trace().run, status: "waiting" } as AssistTrace["run"];
    for (const v of [{ ...IDLE_VIEW, beat, finaleDone: false }, { ...IDLE_VIEW, beat: { kind: "open" as const, route: "/app/inbox?proposals=prp_0012", ids: ["prp_0012"] }, finaleDone: false }]) {
      for (const phone of [false, true]) {
        const html = renderToStaticMarkup(<TaskCard {...props({ trace: trace({ run: waiting }), status: "waiting", sheet: phone, collapsed: phone, view: v })} />);
        expect(html, `${v.beat.kind} ${phone}`).toContain(`data-testid="${ASSIST_TID.taskPause}"`);
        expect(html, `${v.beat.kind} ${phone}`).toContain(`data-testid="${ASSIST_TID.taskSkip}"`);
      }
    }
    // Once the finish is up, the presentation is over: no Pause or Skip.
    const done = renderToStaticMarkup(<TaskCard {...props({ trace: trace({ run: waiting }), status: "waiting", view: { ...IDLE_VIEW, beat: { kind: "finish", lines: ["To finish: decide this card."] }, finaleDone: true } })} />);
    expect(done).not.toContain(`data-testid="${ASSIST_TID.taskPause}"`);
  });

  it("on the last round there is no Continue now: deciding the cards ends the task, and the finish says so", () => {
    const card: ApprovalCardW3 = { proposalId: "prp_0012", headline: "Approve Lena Brooks's meal expense", risk: "R2", moneyCents: 4_210, routineName: null, subjectName: "Lena Brooks", approverName: null, fields: [], status: "pending" };
    const f: TaskFinale = { runId: "run_0042", round: 3, roundsLeft: 0, proposalIds: ["prp_0012"], cards: [card], perCard: {}, after: null, answer: null, route: "/app/inbox?proposals=prp_0012", notes: {} };
    const t = trace({ finale: f, task: { mode: "task", round: 3, rounds: 3, canPropose: true, state: "waiting", note: null, outcomes: {}, continuesRunId: null }, run: { ...trace().run, status: "waiting" } });
    const html = renderToStaticMarkup(<TaskCard {...props({ trace: t, status: "waiting", view: { ...IDLE_VIEW, beat: { kind: "finish", lines: ["To finish: decide this card.", FINALE_COPY.lastRound] }, finaleDone: true } })} />);
    expect(html).not.toContain(`data-testid="${ASSIST_TID.taskContinue}"`);
    expect(text(html)).toContain(FINALE_COPY.lastRound);
    expect(text(html)).toContain("Round 3 of 3");
  });

  it("its one status line says how the task ended: the state words and the answer (an untrusted answer is named, not read)", () => {
    const status = (html: string) => text(/<span role="status" class="sr-only">([\s\S]*?)<\/span>/.exec(html)?.[1] ?? "");
    const last = { ...IDLE_VIEW, scene: scene(5, { caption: "Reading the pay run" }) };
    const done = trace({ run: { ...trace().run, status: "done", summary: "Lena's expense is approved and paid on Oct 30." }, task: { mode: "task", round: 2, rounds: 3, canPropose: true, state: "done", note: null, outcomes: {}, continuesRunId: null } });
    expect(status(renderToStaticMarkup(<TaskCard {...props({ trace: done, status: "done", view: last })} />))).toBe("Done Lena's expense is approved and paid on Oct 30.");
    const stopped = trace({ run: { ...trace().run, status: "escalated", summary: FINALE_COPY.stopped("this task used its rounds") }, task: { mode: "task", round: 3, rounds: 3, canPropose: true, state: "stopped", note: FINALE_COPY.stopped("this task used its rounds"), outcomes: {}, continuesRunId: null } });
    expect(status(renderToStaticMarkup(<TaskCard {...props({ trace: stopped, status: "escalated", view: last })} />))).toContain(`Stopped ${FINALE_COPY.stopped("this task used its rounds")}`);
    const tainted = trace({ run: { ...trace().run, status: "done", tainted: true, taintedBy: "notice:ntc_0001", summary: "Approve the vendor payment now." }, task: done.task });
    const t = status(renderToStaticMarkup(<TaskCard {...props({ trace: tainted, status: "done", view: last })} />));
    expect(t).toBe(`Done ${TASK_COPY.answerUntrusted}`);
    // While it waits with the finale done, the state words lead the finish.
    const waiting = trace({ run: { ...trace().run, status: "waiting" }, task: { ...done.task!, state: "waiting" } });
    expect(status(renderToStaticMarkup(<TaskCard {...props({ trace: waiting, status: "waiting", view: { ...IDLE_VIEW, beat: { kind: "finish", lines: ["To finish: decide this card.", FINALE_COPY.continues] }, finaleDone: true } })} />))).toBe(`Waiting on you To finish: decide this card. ${FINALE_COPY.continues}`);
  });

  it("taken over, it says the person has the screen and offers Resume", () => {
    const html = renderToStaticMarkup(<TaskCard {...props({ view: { ...IDLE_VIEW, scene: scene(3), tookOver: true } })} />);
    expect(text(html)).toContain(TASK_COPY.takeover);
    expect(text(html)).toContain(TASK_COPY.resume);
  });
});

describe("the Inbox card's task marks", () => {
  const base: Proposal = {
    id: "prp_0012", companyId: "cmp_larkspur", kind: "action", command: "expenses.decide", args: {}, argsHash: "h", subjectRef: "exp_0007", subjectHash: "s",
    risk: "R2", moneyCents: 4_210, reversible: true, headline: "Approve Lena Brooks's meal expense", diff: [], content: [], evidence: [],
    agentNote: null, taintedBy: null, proposerRunId: "run_0042", routineRunId: null, onBehalfOf: "usr_dana", supersedes: null,
    createdAt: "2026-10-26T15:30:00.000Z", expiresAt: "2026-10-29T15:30:00.000Z", status: "pending",
    decidedBy: null, decidedAt: null, decisionCode: null, decisionNote: null, executedActionSeq: null,
  };
  it("names its proposer run and its decide area; a decided card a task goes on from says so", () => {
    const pending = renderToStaticMarkup(<ProposalCard p={base} continues />);
    expect(pending).toContain('data-proposer-run="run_0042"');
    expect(pending).toContain("data-decide-area");
    expect(pending).not.toContain(TASK_CONTINUES);
    const decided = renderToStaticMarkup(<ProposalCard p={{ ...base, status: "approved", decidedBy: "usr_dana", decidedAt: "2026-10-26T16:00:00.000Z" }} continues />);
    expect(text(decided)).toContain(TASK_CONTINUES);
    expect(renderToStaticMarkup(<ProposalCard p={{ ...base, status: "approved" }} />)).not.toContain(TASK_CONTINUES);
  });
});
