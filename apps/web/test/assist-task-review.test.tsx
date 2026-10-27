// What the review of the narrated task's card and presenter found: on a phone the strip says each finale beat (the
// Inbox opening, each card's headline with the agent's line for it) instead of "Starting the task", and stays a strip
// through the finale so the ringed cards stay in reach; pressing a card control lets go of the hold (by key or by
// pointer), so the presentation goes on; the card is no live region and announces only what it says now, with earlier
// lines keyed by their place in the whole run of lines; a reopened card's replay plays at once and its unplayed scenes
// count against no segment's moves; and the agent panel's task and step lines do not animate under reduced motion.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ApprovalCardW3 } from "@weft/contracts";
import { dwellFor, FINALE_COPY, type Scene, type TaskFinale } from "../../../packages/contracts/src/ext/present";
import { ASSIST_TID } from "../../../packages/contracts/src/ext/assist";
import { IDLE_VIEW, TaskPresenter, type PresenterEnv, type PresenterView } from "../src/components/assist/presenter";
import { cardHeld, holdOn, NO_HOLD, type CardHold, type FinaleBeat } from "../src/components/assist/presenter-core";
import { TaskCard, type TaskCardProps } from "../src/components/assist/task-card";
import { TASK_COPY } from "../src/components/assist/copy";
import type { AssistTrace } from "../src/components/assist/run-core";

const scene = (n: number, route: string | null, over: Partial<Scene> = {}): Scene => ({
  key: `run_0042:${n}`, n, segment: 0, kind: route ? "record" : "stay", tool: "people.get", route, ring: null, caption: `Caption ${n}`, narrationRef: null, dwellMs: 1_600, ...over,
});
const card = (id: string): ApprovalCardW3 => ({ proposalId: id, headline: `Pay Hollis Grey's bonus ${id}`, risk: "R2", moneyCents: 150_000, routineName: null, subjectName: "Hollis Grey", approverName: null, fields: [], status: "pending" });
const trace = (status = "waiting"): AssistTrace => ({
  run: { id: "run_0042", status, tainted: false, taintedBy: null, summary: null, mode: "task" } as AssistTrace["run"], steps: [], proposals: [], actions: [], children: [],
  task: { mode: "task", round: 1, rounds: 3, canPropose: true, state: status === "waiting" ? "waiting" : "working", note: null, outcomes: {}, continuesRunId: null },
} as AssistTrace);
const props = (over: Partial<TaskCardProps> = {}): TaskCardProps => ({
  runId: "run_0042", trace: trace(), status: "waiting", view: { ...IDLE_VIEW }, threadId: "thr_0123456789abcdef0123", sheet: true, collapsed: true, onExpand: () => undefined,
  stop: "idle", continueState: "idle", onInbox: true, canProposeSetting: null, admin: false, reducedMotion: false, onPause: () => undefined, onResume: () => undefined,
  onSkip: () => undefined, onStop: () => undefined, onContinue: () => undefined, onReplay: () => undefined, onShowFinale: () => undefined,
  onChip: () => undefined, onReply: () => undefined, ...over,
});
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ").trim();
const captionOf = (html: string) => words(html.match(new RegExp(`<span data-testid="${ASSIST_TID.taskCaption}"[^>]*>([\\s\\S]*?)</span></button>`))?.[1] ?? "");

describe("the phone strip through the Inbox finale", () => {
  const open: FinaleBeat = { kind: "open", route: "/app/inbox?proposals=prp_0012", ids: ["prp_0012"] };
  const beat: FinaleBeat = { kind: "card", id: "prp_0012", index: 0, total: 1, facts: { headline: "Pay Hollis Grey's bonus", moneyCents: 150_000, subjectName: "Hollis Grey", approverName: null, expiresAt: null }, line: "Pays the October bonus once you approve it.", note: null };
  const finish: FinaleBeat = { kind: "finish", lines: [FINALE_COPY.toFinish(1), FINALE_COPY.continues] };

  it("says each beat: the Inbox opening, the card's headline with the agent's line, then what finishes the task", () => {
    const playing = { ...IDLE_VIEW, finaleDone: false };
    expect(captionOf(renderToStaticMarkup(<TaskCard {...props({ view: { ...playing, beat: open } })} />))).toBe(TASK_COPY.openInbox);
    const c = captionOf(renderToStaticMarkup(<TaskCard {...props({ view: { ...playing, beat } })} />));
    expect(c).toBe("Pay Hollis Grey's bonus Pays the October bonus once you approve it.");
    expect(c).not.toContain(TASK_COPY.started);
    expect(captionOf(renderToStaticMarkup(<TaskCard {...props({ view: { ...playing, beat: finish, finaleDone: true } })} />))).toBe(FINALE_COPY.toFinish(1));
  });

  it("stays a strip once the finale is done while the task waits (Show less gives it back), with no Pause or Skip left to press", () => {
    const html = renderToStaticMarkup(<TaskCard {...props({ view: { ...IDLE_VIEW, beat: finish, finaleDone: true } })} />);
    expect(html).toContain('data-collapsed="true"');
    expect(html).not.toContain(`data-testid="${ASSIST_TID.taskPause}"`);
    expect(html).not.toContain(`data-testid="${ASSIST_TID.taskSkip}"`);
    // While it plays, the strip keeps both.
    const live = renderToStaticMarkup(<TaskCard {...props({ trace: trace("running"), status: "running", view: { ...IDLE_VIEW, scene: { ...scene(3, null), caption: "Reading Hollis Grey's record" } } })} />);
    expect(live).toContain(`data-testid="${ASSIST_TID.taskPause}"`);
    expect(live).toContain(`data-testid="${ASSIST_TID.taskSkip}"`);
    // Paused before its first scene and the run already waiting: Resume is still there to press.
    const paused = renderToStaticMarkup(<TaskCard {...props({ view: { ...IDLE_VIEW, paused: true } })} />);
    expect(paused).toContain(`data-testid="${ASSIST_TID.taskPause}"`);
  });
});

describe("what the card announces", () => {
  it("is no live region: one status line says the scene now, and earlier lines are not read again", () => {
    const view: PresenterView = { ...IDLE_VIEW, scene: { ...scene(5, null), caption: "Reading the pay run" }, narration: "Checking the Oct 30 draft.", lines: ["Caption 1", "Caption 2", "Caption 3", "Caption 4"], lineCount: 4 };
    const html = renderToStaticMarkup(<TaskCard {...props({ sheet: false, collapsed: false, trace: trace("running"), status: "running", view })} />);
    expect(html).not.toContain("aria-live");
    const status = html.match(/<span role="status" class="sr-only">([^<]*)<\/span>/)?.[1];
    expect(status).toBe("Reading the pay run Checking the Oct 30 draft.");
    expect(words(html)).toContain("Caption 4");
  });

  it("counts every caption line, so the card keys each row by its place in the whole run", async () => {
    vi.useFakeTimers();
    try {
      const views: PresenterView[] = [];
      const env: PresenterEnv = { here: () => "/app", push: () => undefined, sheetRoom: () => 0, mayShow: () => true, expectRoute: () => undefined, left: () => undefined, hovered: () => false, watchingNow: () => false, onView: (v) => views.push(v) };
      const p = new TaskPresenter(env, { quiet: true, home: "/app" });
      const ss = Array.from({ length: 7 }, (_, i) => scene(i + 1, null));
      p.feed({ scenes: ss, steps: [], tainted: false, working: true, finale: null });
      await vi.advanceTimersByTimeAsync(ss.reduce((ms, s) => ms + dwellFor(s.caption) + 200, 0));
      const last = views.at(-1)!;
      expect(last.lineCount).toBe(7);
      expect(last.lines).toHaveLength(5);
      p.dispose();
    } finally { vi.useRealTimers(); }
  });
});

describe("pressing a card control lets go of the hold", () => {
  it("keyboard focus on Resume holds; activating it lets the dwell run; the next Tab holds again", () => {
    let h: CardHold = NO_HOLD;
    h = holdOn(h, { type: "focus", control: true, visible: true });
    expect(cardHeld(h, true)).toBe(true);
    h = holdOn(h, { type: "activate" });
    expect(cardHeld(h, true)).toBe(false);
    h = holdOn(h, { type: "focus", control: true, visible: true });
    expect(cardHeld(h, true)).toBe(true);
    // A pointer resting on the card after a click holds again only once it moves.
    h = holdOn(holdOn(NO_HOLD, { type: "pointermove", trusted: true, touch: false }), { type: "activate" });
    expect(cardHeld(h, true)).toBe(false);
    expect(cardHeld(holdOn(h, { type: "pointermove", trusted: true, touch: false }), true)).toBe(true);
    expect(cardHeld(holdOn(NO_HOLD, { type: "pointermove", trusted: true, touch: true }), true)).toBe(false);
  });

  it("the presenter's dwell runs once Resume is activated with focus still on it", async () => {
    vi.useFakeTimers();
    try {
      const views: PresenterView[] = [];
      let hold: CardHold = holdOn(NO_HOLD, { type: "focus", control: true, visible: true });
      const env: PresenterEnv = { here: () => "/app", push: () => undefined, sheetRoom: () => 0, mayShow: () => true, expectRoute: () => undefined, left: () => undefined, hovered: () => cardHeld(hold, true), watchingNow: () => false, onView: (v) => views.push(v) };
      const p = new TaskPresenter(env, { quiet: true, home: "/app" });
      p.pause();
      p.feed({ scenes: [scene(1, null), scene(2, null)], steps: [], tainted: false, working: true, finale: null });
      // Enter on Resume: the presenter resumes, and the press lets go of the focus hold though focus stays on the button.
      p.resume();
      hold = holdOn(hold, { type: "activate" });
      await vi.advanceTimersByTimeAsync(dwellFor("Caption 1") + dwellFor("Caption 2") + 400);
      expect(views.at(-1)!.lines).toEqual(["Caption 1", "Caption 2"]);
      p.dispose();
    } finally { vi.useRealTimers(); }
  });
});

describe("a reopened card", () => {
  const realDocument = (globalThis as { document?: unknown }).document;
  beforeEach(() => {
    vi.useFakeTimers();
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
  const moving = (watching: boolean) => {
    const pushed: string[] = [];
    const page = { at: "/app/time-off" };
    const env: PresenterEnv = { here: () => page.at, push: (h) => { pushed.push(h); page.at = h; }, sheetRoom: () => 0, mayShow: () => true, expectRoute: () => undefined, left: () => undefined, hovered: () => false, watchingNow: () => watching, onView: () => undefined };
    return { p: new TaskPresenter(env, { home: "/app/time-off" }), pushed };
  };

  it("plays Show me what happened at once after a chipped finale, with no wait for the person to be still", async () => {
    const { p, pushed } = moving(false);
    const s = [scene(3, "/app/people/wrk_0042"), scene(4, "/app/payroll/pay_2026_10_30")];
    const f: TaskFinale = { runId: "run_0042", round: 1, roundsLeft: 2, proposalIds: ["prp_0012"], cards: [card("prp_0012")], perCard: {}, after: null, answer: null, route: "/app/inbox?proposals=prp_0012", notes: {} };
    p.seen(s);
    p.takeOver();
    p.feed({ scenes: s, steps: [], tainted: false, working: false, finale: f });
    await vi.advanceTimersByTimeAsync(50);
    p.replay(s, 0);
    await vi.advanceTimersByTimeAsync(200);
    expect(pushed).toEqual(["/app/people/wrk_0042"]);
    p.dispose();
  });

  it("scenes it never played count against no segment's moves: the next one still opens its page", async () => {
    const { p, pushed } = moving(true);
    const s = Array.from({ length: 8 }, (_, i) => scene(i + 1, `/app/people/wrk_00${String(10 + i)}`));
    p.seen(s);
    p.feed({ scenes: [...s, scene(9, "/app/payroll/pay_2026_10_30")], steps: [], tainted: false, working: true, finale: null });
    await vi.advanceTimersByTimeAsync(200);
    expect(pushed).toEqual(["/app/payroll/pay_2026_10_30"]);
    p.dispose();
  });
});

describe("reduced motion in the agent panel", () => {
  it("every line that pops in the run feed stops animating under reduced motion", () => {
    // The revamp's turn motion (the answer's fade, the action buttons' rise) runs on the motion tokens, whose
    // durations reduced motion sets to nothing (packages/ui tokens.css); any raw keyframe left must opt out itself.
    const src = ["run-feed.tsx", "turn.tsx", "answer-view.tsx"].map((f) => readFileSync(join(import.meta.dirname, "../src/components/app/agent", f), "utf8")).join("\n");
    expect(src).toMatch(/animate-fade-in/);
    expect(src).toMatch(/animate-rise-in/);
    const pops = src.match(/className="[^"]*animate-\[weft-[^"]*"/g) ?? [];
    for (const c of pops) expect(c).toContain("motion-reduce:animate-none");
  });
});
