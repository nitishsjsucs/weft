// The narrated task's presenter when it may move the page (fake timers; a bare document stands in for the page, so
// no ring target is ever found and every scene is a route move plus its caption): it opens each scene's route in
// order, never when mayShowNow says the person moved on (then they have the screen), stops moving on take-over while
// the captions keep coming, moves again from where the person is once they press Resume, replays a segment one move
// per route, and opens the Inbox for the finale (or leaves it as a chip). The card under reduced motion offers Watch
// quietly on its first scene, and on a phone the expanded sheet keeps every control a 44 px target.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ApprovalCardW3 } from "@weft/contracts";
import { dwellFor, type Scene, type TaskFinale } from "../../../packages/contracts/src/ext/present";
import { ASSIST_TID } from "../../../packages/contracts/src/ext/assist";
import { IDLE_VIEW, TaskPresenter, type PresenterEnv, type PresenterView } from "../src/components/assist/presenter";
import { isTakeOver, ringSelectors } from "../src/components/assist/presenter-core";
import { TaskCard, type TaskCardProps } from "../src/components/assist/task-card";
import { TASK_COPY } from "../src/components/assist/copy";
import type { AssistTrace } from "../src/components/assist/run-core";

const scene = (n: number, route: string | null, over: Partial<Scene> = {}): Scene => ({
  key: `run_0042:${n}`, n, segment: 0, kind: route ? "record" : "stay", tool: "people.get", route, ring: null, caption: `Caption ${n}`, narrationRef: null, dwellMs: 1_600, ...over,
});

const realDocument = (globalThis as { document?: unknown }).document;
beforeEach(() => {
  vi.useFakeTimers();
  // A page with nothing on it: the presenter may move it (visible), and no ring target is ever there.
  (globalThis as { document?: unknown }).document = { hidden: false, body: {}, querySelectorAll: () => [], querySelector: () => null };
  vi.stubGlobal("MutationObserver", class { observe() { /* nothing changes */ } disconnect() { /* nothing to stop */ } });
  vi.stubGlobal("requestAnimationFrame", (f: () => void) => setTimeout(f, 16) as unknown as number);
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  if (realDocument === undefined) delete (globalThis as { document?: unknown }).document; else (globalThis as { document?: unknown }).document = realDocument;
});

function movingPresenter(over: Partial<PresenterEnv> = {}) {
  const views: PresenterView[] = [];
  const pushed: string[] = [];
  const page = { at: "/app", may: true };
  const env: PresenterEnv = {
    here: () => page.at, push: (href) => { pushed.push(href); page.at = href; }, sheetRoom: () => 0, mayShow: () => page.may,
    expectRoute: () => undefined, left: () => undefined, hovered: () => false, watchingNow: () => true, onView: (v) => views.push(v), ...over,
  };
  const p = new TaskPresenter(env, { home: "/app" });
  return { p, pushed, page, views, last: () => views.at(-1) ?? IDLE_VIEW };
}
const card = (id: string): ApprovalCardW3 => ({ proposalId: id, headline: `Card ${id}`, risk: "R2", moneyCents: 4_210, routineName: null, subjectName: "Lena Brooks", approverName: null, fields: [], status: "pending" });
const finale = (round: number, ids: string[], over: Partial<TaskFinale> = {}): TaskFinale => ({
  runId: "run_0042", round, roundsLeft: 3 - round, proposalIds: ids, cards: ids.map(card), perCard: {}, after: null, answer: null, route: `/app/inbox?proposals=${ids.join(",")}`, notes: {}, ...over,
});
/** Each scene's dwell, plus the ring wait a scene that names records spends looking (nothing is ever on this page). */
const past = (...captions: string[]) => captions.reduce((ms, c) => ms + dwellFor(c) + 3_400, 0);

describe("a presenter that may move the page", () => {
  it("opens each scene's route in step order, and a stay scene moves nothing", async () => {
    const { p, pushed, last } = movingPresenter();
    p.feed({ scenes: [scene(3, "/app/people/wrk_0026"), scene(4, null), scene(5, "/app/expenses?expense=exp_0007")], steps: [], tainted: false, working: true, finale: null });
    await vi.advanceTimersByTimeAsync(past("Caption 3", "Caption 4", "Caption 5"));
    expect(pushed).toEqual(["/app/people/wrk_0026", "/app/expenses?expense=exp_0007"]);
    expect(last().lines).toEqual(["Caption 3", "Caption 4", "Caption 5"]);
    expect(last().holding).toBe(true);
    p.dispose();
  });

  it("never moves when mayShowNow says the person moved on: they have the screen, and the captions keep coming", async () => {
    const { p, pushed, page, last } = movingPresenter();
    page.may = false;
    p.feed({ scenes: [scene(3, "/app/people/wrk_0026"), scene(4, "/app/payroll/pay_2026_10_30")], steps: [], tainted: false, working: true, finale: null });
    await vi.advanceTimersByTimeAsync(past("Caption 3", "Caption 4"));
    expect(pushed).toEqual([]);
    expect(last().tookOver).toBe(true);
    expect(last().lines).toEqual(["Caption 3", "Caption 4"]);
    p.dispose();
  });

  it("take-over stops the moves; Resume moves again from where the person is now", async () => {
    const { p, pushed, page, last } = movingPresenter();
    p.feed({ scenes: [scene(3, "/app/people/wrk_0026")], steps: [], tainted: false, working: true, finale: null });
    await vi.advanceTimersByTimeAsync(10);
    expect(pushed).toEqual(["/app/people/wrk_0026"]);
    p.takeOver();
    expect(last()).toMatchObject({ tookOver: true, rings: [], point: null });
    page.at = "/app/time-off";   // the person went somewhere of their own
    p.feed({ scenes: [scene(3, "/app/people/wrk_0026"), scene(4, "/app/payroll/pay_2026_10_30")], steps: [], tainted: false, working: true, finale: null });
    await vi.advanceTimersByTimeAsync(past("Caption 3", "Caption 4"));
    expect(pushed).toEqual(["/app/people/wrk_0026"]);
    expect(last().lines).toContain("Caption 4");
    p.resume();
    expect(last().tookOver).toBe(false);
    p.feed({ scenes: [scene(3, "/app/people/wrk_0026"), scene(4, "/app/payroll/pay_2026_10_30"), scene(5, "/app/expenses?expense=exp_0007")], steps: [], tainted: false, working: true, finale: null });
    await vi.advanceTimersByTimeAsync(past("Caption 5"));
    expect(pushed).toEqual(["/app/people/wrk_0026", "/app/expenses?expense=exp_0007"]);
    p.dispose();
  });

  it("the person's own input outside the card is a take-over; inside it, or a bare modifier, is not", () => {
    for (const e of [{ type: "pointerdown", inCard: false }, { type: "wheel", inCard: false }, { type: "touchstart", inCard: false }, { type: "keydown", inCard: false, key: "a" }]) expect(isTakeOver(e), JSON.stringify(e)).toBe(true);
    for (const e of [{ type: "pointerdown", inCard: true }, { type: "keydown", inCard: false, key: "Shift" }, { type: "keydown", inCard: false, key: "Meta" }, { type: "mousemove", inCard: false }]) expect(isTakeOver(e), JSON.stringify(e)).toBe(false);
  });

  it("Show me what happened moves once per route, then goes back to where the person pressed it", async () => {
    const { p, pushed, last } = movingPresenter();
    const s = [scene(3, "/app/people/wrk_0026", { ring: { entityIds: ["wrk_0026"] } }), scene(4, "/app/people/wrk_0026", { ring: { entityIds: ["wrk_0042"] } }), scene(5, "/app/payroll/pay_2026_10_30"), scene(6, null)];
    p.seen(s);
    p.feed({ scenes: s, steps: [], tainted: false, working: false, finale: null });
    p.replay(s, 0);
    await vi.advanceTimersByTimeAsync(past("Caption 4", "Caption 5") + 500);
    expect(pushed).toEqual(["/app/people/wrk_0026", "/app/payroll/pay_2026_10_30", "/app"]);
    expect(last().replaying).toBe(false);
    p.dispose();
  });

  it("Show me what happened on a waiting task ends back on its Inbox finale, with what finishes the task on the card", async () => {
    const { p, pushed, last } = movingPresenter();
    const s = [scene(3, "/app/people/wrk_0026"), scene(5, "/app/payroll/pay_2026_10_30")];
    const f = finale(1, ["prp_0012"]);
    p.feed({ scenes: s, steps: [], tainted: false, working: false, finale: f });
    await vi.advanceTimersByTimeAsync(past("Caption 3", "Caption 5") + dwellFor(TASK_COPY.openInbox) + dwellFor("Card prp_0012") + 4_000);
    expect(pushed.at(-1)).toBe("/app/inbox?proposals=prp_0012");
    expect(last().beat?.kind).toBe("finish");
    p.replay(s, 0);
    await vi.advanceTimersByTimeAsync(past("Caption 3", "Caption 5") + 500);
    expect(pushed.slice(-3)).toEqual(["/app/people/wrk_0026", "/app/payroll/pay_2026_10_30", "/app/inbox?proposals=prp_0012"]);
    expect(last()).toMatchObject({ replaying: false, finaleDone: true, scene: null, beat: { kind: "finish", lines: ["To finish: decide this card.", "I continue when you decide, or press Continue now"] } });
    p.dispose();
  });

  it("a finale left unplayed is dropped once the task goes on: a round that ends done never opens the Inbox on decided cards", async () => {
    const { p, pushed, views } = movingPresenter();
    const f = finale(1, ["prp_0012"]);
    // The run reaches waiting while the scene still plays; the person decides on the card's copy before the finale.
    p.feed({ scenes: [scene(3, "/app/people/wrk_0026")], steps: [], tainted: false, working: false, finale: f });
    await vi.advanceTimersByTimeAsync(10);
    // Round 2 works (the watch still holds round 1's finale until the trace is read again), then ends done.
    p.feed({ scenes: [scene(3, "/app/people/wrk_0026")], steps: [], tainted: false, working: true, finale: f });
    p.feed({ scenes: [scene(3, "/app/people/wrk_0026"), scene(7, "/app/people/wrk_0042", { segment: 1 })], steps: [], tainted: false, working: true, finale: f });
    p.feed({ scenes: [scene(3, "/app/people/wrk_0026"), scene(7, "/app/people/wrk_0042", { segment: 1 })], steps: [], tainted: false, working: false, finale: null });
    await vi.advanceTimersByTimeAsync(past("Caption 3", "Caption 7") + 20_000);
    expect(pushed).toEqual(["/app/people/wrk_0026", "/app/people/wrk_0042"]);
    expect(views.some((v) => v.beat !== null || v.finaleChip !== null)).toBe(false);
    p.dispose();
  });

  it("round 2 starts clean: round 1's chip, finish and done mark go once the task works again, and Resume never replays it", async () => {
    const { p, pushed, page, last } = movingPresenter();
    const f = finale(1, ["prp_0012"]);
    p.feed({ scenes: [scene(3, "/app/people/wrk_0026")], steps: [], tainted: false, working: false, finale: f });
    await vi.advanceTimersByTimeAsync(10);
    p.takeOver();
    page.at = "/app/inbox";
    await vi.advanceTimersByTimeAsync(past("Caption 3"));
    expect(last()).toMatchObject({ finaleChip: 1, finaleDone: true, beat: { kind: "finish" } });
    // The person decided on the Inbox: the task works on round 2.
    p.feed({ scenes: [scene(3, "/app/people/wrk_0026")], steps: [], tainted: false, working: true, finale: f });
    expect(last()).toMatchObject({ finaleChip: null, finaleDone: false, beat: null });
    p.feed({ scenes: [scene(3, "/app/people/wrk_0026"), scene(7, "/app/people/wrk_0042", { segment: 1 })], steps: [], tainted: false, working: true, finale: null });
    await vi.advanceTimersByTimeAsync(300);
    expect(last()).toMatchObject({ scene: { n: 7 }, finaleChip: null, finaleDone: false, tookOver: false });
    // What Escape reads as playing (assistant.tsx taskPlaying): not paused, not taken over, no finale done.
    const v = last();
    expect(!v.paused && !v.tookOver && !v.finaleDone).toBe(true);
    p.takeOver();
    p.resume();
    await vi.advanceTimersByTimeAsync(past("Caption 7") + 5_000);
    expect(pushed.filter((h) => h.startsWith("/app/inbox"))).toEqual([]);
    p.dispose();
  });

  it("Continue now on a finale left as a chip goes on without replaying the finale", async () => {
    const { p, pushed, page, last } = movingPresenter();
    const f = finale(1, ["prp_0012"]);
    p.feed({ scenes: [scene(3, "/app/people/wrk_0026")], steps: [], tainted: false, working: false, finale: f });
    await vi.advanceTimersByTimeAsync(10);
    p.takeOver();
    page.at = "/app/time-off";
    await vi.advanceTimersByTimeAsync(past("Caption 3"));
    expect(last()).toMatchObject({ finaleChip: 1 });
    p.continued();
    expect(last()).toMatchObject({ finaleChip: null, finaleDone: false, tookOver: false, paused: false, beat: null });
    // The run still reads waiting until the next poll: the finale is not played from it.
    p.feed({ scenes: [scene(3, "/app/people/wrk_0026")], steps: [], tainted: false, working: false, finale: f });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(pushed).toEqual(["/app/people/wrk_0026"]);
    expect(last().beat).toBeNull();
    // The woken segment's scenes play at once, from where the person is.
    p.feed({ scenes: [scene(3, "/app/people/wrk_0026"), scene(7, "/app/people/wrk_0042", { segment: 1 })], steps: [], tainted: false, working: true, finale: null });
    await vi.advanceTimersByTimeAsync(300);
    expect(pushed).toEqual(["/app/people/wrk_0026", "/app/people/wrk_0042"]);
    // Round 2 ends waiting on a card of its own: its finale plays (fed twice, as the watch does).
    const f2 = finale(2, ["prp_0013"]);
    p.feed({ scenes: [scene(3, "/app/people/wrk_0026"), scene(7, "/app/people/wrk_0042", { segment: 1 })], steps: [], tainted: false, working: false, finale: f2 });
    p.feed({ scenes: [scene(3, "/app/people/wrk_0026"), scene(7, "/app/people/wrk_0042", { segment: 1 })], steps: [], tainted: false, working: false, finale: f2 });
    await vi.advanceTimersByTimeAsync(past("Caption 7") + dwellFor(TASK_COPY.openInbox) + dwellFor("Card prp_0013") + 4_000);
    expect(pushed.at(-1)).toBe("/app/inbox?proposals=prp_0013");
    expect(last()).toMatchObject({ finaleDone: true, finaleChip: null, beat: { kind: "finish" } });
    p.dispose();
  });

  it("the finale opens the Inbox on the round's cards, then plays a beat per card and what finishes the task", async () => {
    const { p, pushed, last } = movingPresenter();
    const card = (id: string): ApprovalCardW3 => ({ proposalId: id, headline: `Card ${id}`, risk: "R2", moneyCents: 4_210, routineName: null, subjectName: "Lena Brooks", approverName: null, fields: [], status: "pending" });
    const f: TaskFinale = { runId: "run_0042", round: 1, roundsLeft: 2, proposalIds: ["prp_0012", "prp_0013"], cards: [card("prp_0012"), card("prp_0013")], perCard: { prp_0012: "Pays it on Oct 30" }, after: "I will confirm both ran.", answer: null, route: "/app/inbox?proposals=prp_0012,prp_0013", notes: {} };
    p.feed({ scenes: [scene(3, "/app/people/wrk_0026")], steps: [], tainted: false, working: false, finale: f });
    await vi.advanceTimersByTimeAsync(past("Caption 3") + dwellFor(TASK_COPY.openInbox) + 2 * (dwellFor("Card prp_0012 Pays it on Oct 30") + 3_400));
    expect(pushed).toEqual(["/app/people/wrk_0026", "/app/inbox?proposals=prp_0012,prp_0013"]);
    expect(last().finaleDone).toBe(true);
    expect(last().finaleChip).toBeNull();
    expect(last().beat).toEqual({ kind: "finish", lines: ["To finish: decide these 2 cards.", "I will confirm both ran.", "I continue when you decide, or press Continue now"] });
    // Skip, once the segment ended, goes to the finale; a finale already played does not play again for its round.
    p.feed({ scenes: [scene(3, "/app/people/wrk_0026")], steps: [], tainted: false, working: false, finale: f });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(pushed).toHaveLength(2);
    p.dispose();
  });

  it("a finale the take-over left as a chip plays on Resume, from where the person is", async () => {
    const { p, pushed, page, last } = movingPresenter();
    const card: ApprovalCardW3 = { proposalId: "prp_0012", headline: "Card prp_0012", risk: "R2", moneyCents: 4_210, routineName: null, subjectName: "Lena Brooks", approverName: null, fields: [], status: "pending" };
    const f: TaskFinale = { runId: "run_0042", round: 1, roundsLeft: 2, proposalIds: ["prp_0012"], cards: [card], perCard: {}, after: null, answer: null, route: "/app/inbox?proposals=prp_0012", notes: {} };
    p.feed({ scenes: [scene(3, "/app/people/wrk_0026")], steps: [], tainted: false, working: false, finale: f });
    await vi.advanceTimersByTimeAsync(10);
    p.takeOver();
    page.at = "/app/time-off";
    await vi.advanceTimersByTimeAsync(past("Caption 3"));
    expect(last()).toMatchObject({ finaleChip: 1, finaleDone: true });
    expect(pushed).toEqual(["/app/people/wrk_0026"]);
    p.resume();
    await vi.advanceTimersByTimeAsync(dwellFor(TASK_COPY.openInbox) + dwellFor("Card prp_0012") + 4_000);
    expect(pushed).toEqual(["/app/people/wrk_0026", "/app/inbox?proposals=prp_0012"]);
    expect(last()).toMatchObject({ finaleChip: null, finaleDone: true, tookOver: false });
    p.dispose();
  });

  it("each record of a scene's ring is looked for by its own id, up to three", () => {
    const groups = ringSelectors({ entityIds: ["wrk_0001", "wrk_0002", "wrk_0003", "wrk_0004", "not an id"] });
    expect(groups).toHaveLength(3);
    expect(groups.map((g) => g[0])).toEqual(['[data-entity-id="wrk_0001"]', '[data-entity-id="wrk_0002"]', '[data-entity-id="wrk_0003"]']);
    expect(ringSelectors(null)).toEqual([]);
  });
});

const trace = (): AssistTrace => ({
  run: { id: "run_0042", status: "running", tainted: false, taintedBy: null, summary: null, mode: "task" } as AssistTrace["run"], steps: [], proposals: [], actions: [], children: [],
  task: { mode: "task", round: 1, rounds: 3, canPropose: true, state: "working", note: null, outcomes: {}, continuesRunId: null },
} as AssistTrace);
const props = (over: Partial<TaskCardProps> = {}): TaskCardProps => ({
  runId: "run_0042", trace: trace(), status: "running", view: { ...IDLE_VIEW, scene: scene(3, "/app/people/wrk_0026", { caption: "Reading Lena Brooks's record" }), played: 1 },
  threadId: "thr_0123456789abcdef0123", sheet: false, collapsed: false, onExpand: () => undefined, stop: "idle", continueState: "idle", onInbox: false, canProposeSetting: null, admin: false,
  reducedMotion: false, onPause: () => undefined, onResume: () => undefined, onSkip: () => undefined, onStop: () => undefined, onQuiet: () => undefined, onContinue: () => undefined,
  onReplay: () => undefined, onShowFinale: () => undefined, onChip: () => undefined, onReply: () => undefined, ...over,
});
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ").trim();

describe("the task card under reduced motion and on a phone", () => {
  it("reduced motion offers Watch quietly on the first scene only, and not once captions only is on", () => {
    expect(words(renderToStaticMarkup(<TaskCard {...props({ reducedMotion: true })} />))).toContain(TASK_COPY.reducedMotion);
    const second = props({ reducedMotion: true, view: { ...props().view, played: 2 } });
    expect(words(renderToStaticMarkup(<TaskCard {...second} />))).not.toContain(TASK_COPY.reducedMotion);
    const quiet = props({ reducedMotion: true, view: { ...props().view, quiet: true } });
    expect(words(renderToStaticMarkup(<TaskCard {...quiet} />))).not.toContain(TASK_COPY.reducedMotion);
    expect(words(renderToStaticMarkup(<TaskCard {...props()} />))).not.toContain(TASK_COPY.reducedMotion);
  });

  it("the expanded phone sheet shows the whole card with Show less, and every control as a 44 px target", () => {
    const html = renderToStaticMarkup(<TaskCard {...props({ sheet: true, collapsed: false })} />);
    expect(html).not.toContain('data-collapsed="true"');
    expect(words(html)).toContain(TASK_COPY.collapse);
    for (const t of [ASSIST_TID.taskPause, ASSIST_TID.taskSkip, ASSIST_TID.taskStop, ASSIST_TID.openInAgent]) {
      const tag = html.match(new RegExp(`<[^>]*data-testid="${t}"[^>]*>`))?.[0] ?? "";
      expect(tag, t).toMatch(/min-h-11|h-11/);
    }
    // Watch quietly's target is its whole label.
    expect(html).toMatch(new RegExp(`<label class="[^"]*min-h-11[^"]*"><input type="checkbox" data-testid="${ASSIST_TID.taskQuiet}"`));
  });
});
