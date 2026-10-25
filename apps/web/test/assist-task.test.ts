// The narrated task on the client (components/assist/presenter-core.ts, presenter.ts, lib/api/sse.ts, the Inbox's task
// links): scenes accepted once in step order, merged on one route, capped at eight moves a segment; the dwell and its
// catch-up; the grounded narration line (never from a tainted run, a code-issued step or an ungrounded row, once per
// batch); where a ring is looked for; the Inbox finale as beats of code words; the replay condensed to one scene per
// route; the pill's words; when a continuation plays on its own; what hands the person the screen; Watch quietly kept
// per viewer (storage may throw); the step frame's optional scene; the Inbox's ?proposals= and ?run= ring set; and a
// static check that the presenter has no way to press anything.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { ApprovalCardW3, RunStepRow } from "@weft/contracts";
import { dwellFor, FINALE_COPY, HOLD_CAPTION, lastRound, moreCaption, SCENE_MOVES_MAX, type Scene, type TaskFinale } from "../../../packages/contracts/src/ext/present";
import {
  acceptScenes, CATCH_UP_AT, condenseReplay, continueEndsRound, emptyQueue, finaleBeats, finaleKey, followsInBackground, isTakeOver, lastSegment, movesPage, narrationFor, PILL_WORDS,
  pillState, QUIET_KEY, readQuiet, replyThread, ringSelectors, roundLabel, runOfKey, sceneDwell, skipScenes, spokenAnswer, spokenCaption, takeScene, taskOver, watching, WATCH_IDLE_MS, writeQuiet,
} from "../src/components/assist/presenter-core";
import { TASK_COPY } from "../src/components/assist/copy";
import { classifyFrame, isScene, mergeScenes } from "../src/lib/api/sse";
import { continuesTask, extraSlots, fetchGone, missingFromList, proposalList, PROPOSALS_MAX, ringedCards, taskGoesOn, taskLinkTab } from "../src/components/app/inbox/inbox-link";
import { activeTasks } from "../src/components/app/agent/follow";

const scene = (n: number, over: Partial<Scene> = {}): Scene => ({
  key: `run_0042:${n}`, n, segment: 0, kind: "record", tool: "people.get", route: `/app/people/wrk_${String(n).padStart(4, "0")}`,
  ring: { entityIds: [`wrk_${String(n).padStart(4, "0")}`] }, caption: `Reading person ${n}'s record`, narrationRef: null, dwellMs: 2_000, ...over,
});
let sn = 0;
const row = (over: Partial<RunStepRow>): RunStepRow => ({
  runId: "run_0042", n: ++sn, parentN: null, stage: "dispatch", kind: "tool_call", callId: null, toolName: null, toolArgs: null, outcome: "ok",
  result: null, native: null, usage: null, costUsdMicros: 0, attempt: 1, requestId: null, prefixHash: null, timings: null, createdAt: "2026-10-26T15:30:00.000Z", ...over,
});

describe("the scene queue", () => {
  it("accepts each scene once, in step order, whatever order and however often it arrives", () => {
    let q = acceptScenes(emptyQueue(), [scene(5), scene(3)]);
    expect(q.queue.map((s) => s.n)).toEqual([3, 5]);
    // The same steps again (the trace after the live frames), or an older one, are not queued twice.
    q = acceptScenes(q, [scene(3), scene(5), scene(4)]);
    expect(q.queue.map((s) => s.n)).toEqual([3, 5]);
    q = acceptScenes(q, [scene(7)]);
    expect(q.queue.map((s) => s.n)).toEqual([3, 5, 7]);
    expect(runOfKey("run_0042:7")).toBe("run_0042");
  });

  it("merges a scene on the same route as the last one waiting: rings add up to three, the later caption", () => {
    const route = "/app/expenses?filter.band=needs_review";
    const list = (n: number, ids: string[]) => scene(n, { kind: "list", tool: "expenses.list", route, ring: { entityIds: ids }, caption: `Listing expenses ${n}` });
    const q = acceptScenes(emptyQueue(), [list(2, ["exp_0001", "exp_0002"]), list(3, ["exp_0002", "exp_0003", "exp_0004"])]);
    expect(q.queue).toHaveLength(1);
    expect(q.queue[0]).toMatchObject({ n: 2, ring: { entityIds: ["exp_0001", "exp_0002", "exp_0003"] }, caption: "Listing expenses 3", dwellMs: dwellFor("Listing expenses 3") });
    // A stay scene in between keeps them apart; another segment or another run never merges.
    const apart = acceptScenes(emptyQueue(), [list(2, ["exp_0001"]), scene(3, { kind: "stay", route: null, ring: null }), list(4, ["exp_0002"])]);
    expect(apart.queue).toHaveLength(3);
    expect(acceptScenes(emptyQueue(), [list(2, ["exp_0001"]), { ...list(3, ["exp_0002"]), segment: 1 }]).queue).toHaveLength(2);
  });

  it("moves the page at most eight times a segment; the rest become one counting caption line", () => {
    const many = Array.from({ length: SCENE_MOVES_MAX + 3 }, (_, i) => scene(i + 1));
    const q = acceptScenes(emptyQueue(), many);
    const moving = q.queue.filter((s) => s.route);
    expect(moving).toHaveLength(SCENE_MOVES_MAX);
    const more = q.queue.filter((s) => s.more);
    expect(more).toHaveLength(1);
    expect(more[0]).toMatchObject({ kind: "stay", route: null, ring: null, caption: moreCaption(3), more: 3 });
    // The next segment (a decision wake) has its own eight.
    const next = acceptScenes(q, [scene(40, { segment: 1 })]);
    expect(next.queue.at(-1)).toMatchObject({ n: 40, route: "/app/people/wrk_0040" });
  });

  it("catches up: over four waiting, a list followed by a list is passed over as a caption, and the dwell halves", () => {
    const list = (n: number) => scene(n, { kind: "list", tool: "people.search", route: `/app/people?tab=${n % 2 ? "people" : "offers"}`, ring: null });
    let q = acceptScenes(emptyQueue(), [list(1), list(2), list(3), scene(4), scene(5), scene(6)]);
    expect(q.queue.length).toBeGreaterThan(CATCH_UP_AT);
    const t = takeScene(q);
    // Six waiting: lists 1 and 2 each have a list after them, so they pass as captions until four are left.
    expect(t.skipped.map((s) => s.n)).toEqual([1, 2]);
    expect(t.scene?.n).toBe(3);
    q = t.q;
    expect(sceneDwell({ caption: "Reading a record" }, null, 6)).toBe(Math.round(dwellFor("Reading a record") / 2));
    expect(sceneDwell({ caption: "Reading a record" }, "Checking who approves this", 2)).toBe(dwellFor("Reading a record", "Checking who approves this"));
    // Skip goes to the latest scene while the run works, and past every scene once the segment has ended.
    expect(skipScenes(q, false).q.queue.map((s) => s.n)).toEqual([6]);
    expect(skipScenes(q, true).q.queue).toEqual([]);
  });
});

describe("the narration line", () => {
  const steps = () => {
    sn = 0;
    const model = row({ kind: "model_call", stage: "model", outcome: null });
    const why = row({ kind: "verify", stage: "post", parentN: model.n, result: { narration: "Checking who approves Lena's expense", grounded: true } });
    const a = row({ toolName: "people__get", parentN: model.n });
    const b = row({ toolName: "expenses__get", parentN: model.n });
    const model2 = row({ kind: "model_call", stage: "model", outcome: null });
    const nope = row({ kind: "verify", stage: "post", parentN: model2.n, result: { narration: "Paying everyone $9,999 now", grounded: false } });
    const c = row({ toolName: "payroll__get_run", parentN: model2.n });
    const code = row({ toolName: "proposals__get", parentN: model2.n, result: { codeIssued: true } });
    return { all: [model, why, a, b, model2, nope, c, code], why, a, b, c, code };
  };

  it("shows a grounded line once, under the first scene of its batch; never an ungrounded one", () => {
    const { all, why, a, b, c } = steps();
    const shown = new Set<number>();
    const first = narrationFor({ n: a.n, narrationRef: why.n }, all, false, shown);
    expect(first).toEqual({ text: "Checking who approves Lena's expense", ref: why.n });
    shown.add(first!.ref);
    expect(narrationFor({ n: b.n, narrationRef: null }, all, false, shown)).toBeNull();
    // Found by the batch too, when the scene was derived before its row landed.
    expect(narrationFor({ n: b.n, narrationRef: null }, all, false)?.text).toBe("Checking who approves Lena's expense");
    expect(narrationFor({ n: c.n, narrationRef: null }, all, false)).toBeNull();
  });

  it("is never shown for a tainted run, for a step code issued, or from a row that is not a narration verify row", () => {
    const { all, why, a, code } = steps();
    expect(narrationFor({ n: a.n, narrationRef: why.n }, all, true)).toBeNull();
    expect(narrationFor({ n: code.n, narrationRef: why.n }, all, false)).toBeNull();
    expect(narrationFor({ n: a.n, narrationRef: a.n }, all, false)).toBeNull();
  });
});

describe("where a ring is looked for", () => {
  it("by the record's own id on its row or header, then its card, its tag or its row's test id", () => {
    expect(ringSelectors({ entityIds: ["tor_0003"] })).toEqual([["[data-entity-id=\"tor_0003\"]", "[data-proposal-id=\"tor_0003\"]", "[data-entity=\"tor_0003\"]", "[data-testid$=\"-tor_0003\"]"]]);
    // An id that is not an id's shape names nothing (it could not be put in a selector safely).
    expect(ringSelectors({ entityIds: ["\"] ,body", "wrk_0001"] })).toHaveLength(1);
    expect(ringSelectors({ entityIds: ["a", "wrk_0001", "wrk_0002", "wrk_0003", "wrk_0004"] }).length).toBeLessThanOrEqual(3);
    // A known anchor with its params; never one that changes data.
    expect(ringSelectors({ anchor: "inbox-run-cards", params: { runId: "run_0042" } })).toEqual([['[data-tour~="inbox-card"][data-proposer-run="run_0042"]']]);
    expect(ringSelectors({ anchor: "payroll-submit", params: {} })).toEqual([]);
    expect(ringSelectors(null)).toEqual([]);
  });
});

const card = (id: string, over: Partial<ApprovalCardW3> = {}): ApprovalCardW3 => ({ proposalId: id, headline: `Approve ${id}`, risk: "R2", moneyCents: 4_210, routineName: null, subjectName: "Lena Brooks", approverName: "Dana Whitfield", fields: [], status: "pending", ...over });
const finale = (over: Partial<TaskFinale> = {}): TaskFinale => ({
  runId: "run_0042", round: 1, roundsLeft: 2, proposalIds: ["prp_0012", "prp_0013"], cards: [card("prp_0012"), card("prp_0013", { moneyCents: null })],
  perCard: { prp_0012: "Approves Lena Brooks's meal expense so it is paid on Oct 30" }, after: "I will check the next pay run once these are decided", answer: null,
  route: "/app/inbox?proposals=prp_0012,prp_0013", notes: { prp_0013: FINALE_COPY.selfApproval }, ...over,
});

describe("the Inbox finale", () => {
  it("opens the round's cards, then one beat per card with its code facts and grounded line, then what finishes the task", () => {
    const beats = finaleBeats(finale(), [{ id: "prp_0012", expiresAt: "2026-10-29T15:30:00.000Z" }]);
    expect(beats.map((b) => b.kind)).toEqual(["open", "card", "card", "finish"]);
    expect(beats[0]).toEqual({ kind: "open", route: "/app/inbox?proposals=prp_0012,prp_0013", ids: ["prp_0012", "prp_0013"] });
    expect(beats[1]).toMatchObject({ id: "prp_0012", index: 0, total: 2, line: "Approves Lena Brooks's meal expense so it is paid on Oct 30", note: null, facts: { headline: "Approve prp_0012", moneyCents: 4_210, subjectName: "Lena Brooks", approverName: "Dana Whitfield", expiresAt: "2026-10-29T15:30:00.000Z" } });
    expect(beats[2]).toMatchObject({ id: "prp_0013", line: null, note: FINALE_COPY.selfApproval });
    expect(beats[3]).toEqual({ kind: "finish", lines: ["To finish: decide these 2 cards.", "I will check the next pay run once these are decided", FINALE_COPY.continues] });
  });

  it("plays only the cards still pending in the order filed, says one card plainly, and nothing when none is left", () => {
    const one = finaleBeats(finale({ proposalIds: ["prp_0013"], after: null }));
    expect(one.filter((b) => b.kind === "card")).toHaveLength(1);
    expect(one.at(-1)).toEqual({ kind: "finish", lines: ["To finish: decide this card.", FINALE_COPY.continues] });
    expect(finaleBeats(finale({ proposalIds: [] }))).toEqual([]);
    // With no link (the Inbox could not be named), the beats start on the cards.
    expect(finaleBeats(finale({ route: null }))[0]!.kind).toBe("card");
    expect(finaleKey(finale({ round: 2 }))).toBe("run_0042:finale:2");
  });

  it("a tainted run's beats carry no model line, whatever the finale held: only the code facts and notes", () => {
    const beats = finaleBeats(finale(), [], { tainted: true });
    for (const b of beats) if (b.kind === "card") expect(b.line, b.id).toBeNull();
    expect(beats.at(-1)).toEqual({ kind: "finish", lines: ["To finish: decide these 2 cards.", FINALE_COPY.continues] });
    expect(beats.find((b) => b.kind === "card" && b.id === "prp_0013")).toMatchObject({ note: FINALE_COPY.selfApproval });
  });

  it("on the last round the finish says the task ends with these cards, not that it continues", () => {
    const beats = finaleBeats(finale({ round: 3, roundsLeft: 0 }));
    expect(beats.at(-1)).toEqual({ kind: "finish", lines: ["To finish: decide these 2 cards.", "I will check the next pay run once these are decided", FINALE_COPY.lastRound] });
    expect(JSON.stringify(beats)).not.toContain(FINALE_COPY.continues);
    expect([lastRound({ round: 3, rounds: 3 }), lastRound({ round: 2, rounds: 3 }), lastRound(null)]).toEqual([true, false, false]);
  });

  it("says the round from the second one on", () => {
    expect(roundLabel({ round: 1, rounds: 3 })).toBeNull();
    expect(roundLabel({ round: 2, rounds: 3 })).toBe("Round 2 of 3");
    expect(roundLabel(null)).toBeNull();
  });
});

describe("not watching", () => {
  it("Show me what happened replays one segment, one scene per route, with rings added and no narration", () => {
    const route = "/app/expenses";
    const sc = [
      scene(2, { route, ring: { entityIds: ["exp_0001"] }, caption: "a", narrationRef: 1 }), scene(3, { kind: "stay", route: null, ring: null }),
      scene(4, { route: "/app/people/wrk_0026", ring: { entityIds: ["wrk_0026"] } }), scene(5, { route, ring: { entityIds: ["exp_0002"] }, caption: "b" }),
      scene(9, { segment: 1 }),
    ];
    const r = condenseReplay(sc, 0);
    expect(r.map((s) => s.route)).toEqual([route, "/app/people/wrk_0026"]);
    expect(r[0]).toMatchObject({ ring: { entityIds: ["exp_0001", "exp_0002"] }, caption: "b", narrationRef: null, key: "run_0042:2:replay" });
    expect(condenseReplay(sc, 1).map((s) => s.n)).toEqual([9]);
    expect(lastSegment(sc)).toBe(1);
  });

  it("the pill says the task's state in code words, from the trace or before it from the run row", () => {
    expect(PILL_WORDS).toEqual({ working: "Working", waiting: "Waiting on you", needs_reply: "Needs your reply", paused: "Paused", done: "Done", stopped: "Stopped" });
    expect(pillState({ state: "paused" }, "waiting")).toBe("paused");
    expect(pillState(null, "running")).toBe("working");
    expect(pillState(null, "waiting")).toBe("waiting");
    expect(pillState(null, "cancelled")).toBe("stopped");
    expect(pillState(null, undefined)).toBeNull();
  });

  it("waiting is not over for a task; the card holds it until it is done, stopped, escalated or expired", () => {
    expect(taskOver("waiting")).toBe(false);
    expect(taskOver("running")).toBe(false);
    for (const s of ["done", "cancelled", "escalated", "expired", "failed", "refused"]) expect(taskOver(s), s).toBe(true);
  });

  it("a continuation plays on its own only with the card open, the page visible and the person still for 1.5 s", () => {
    const base = { cardOpen: true, visible: true, mayShow: true, idleMs: WATCH_IDLE_MS };
    expect(watching(base)).toBe(true);
    expect(watching({ ...base, idleMs: WATCH_IDLE_MS - 1 })).toBe(false);
    expect(watching({ ...base, cardOpen: false })).toBe(false);
    expect(watching({ ...base, visible: false })).toBe(false);
    expect(watching({ ...base, mayShow: false })).toBe(false);
  });
});

describe("the person has the screen", () => {
  it("their pointer, wheel, touch or key outside the card hands them the screen; inside the card, or a bare modifier, does not", () => {
    for (const type of ["pointerdown", "wheel", "touchstart"]) expect(isTakeOver({ type, inCard: false }), type).toBe(true);
    expect(isTakeOver({ type: "keydown", inCard: false, key: "a" })).toBe(true);
    expect(isTakeOver({ type: "keydown", inCard: false, key: "Shift" })).toBe(false);
    expect(isTakeOver({ type: "pointerdown", inCard: true })).toBe(false);
    expect(isTakeOver({ type: "keydown", inCard: true, key: " " })).toBe(false);
    expect(isTakeOver({ type: "pointermove", inCard: false })).toBe(false);
    expect(movesPage({ quiet: false, tookOver: false })).toBe(true);
    expect(movesPage({ quiet: true, tookOver: false })).toBe(false);
    expect(movesPage({ quiet: false, tookOver: true })).toBe(false);
  });

  it("Watch quietly is remembered for this viewer, and storage that throws or is missing reads as off", () => {
    const mem = new Map<string, string>();
    const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) } as unknown as Storage;
    writeQuiet(() => store, true);
    expect(mem.get(QUIET_KEY)).toBe("1");
    expect(readQuiet(() => store)).toBe(true);
    writeQuiet(() => store, false);
    expect(readQuiet(() => store)).toBe(false);
    const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } } as unknown as Storage;
    expect(readQuiet(() => broken)).toBe(false);
    expect(() => writeQuiet(() => broken, true)).not.toThrow();
    expect(readQuiet(() => null)).toBe(false);
  });
});

describe("a task's step frames", () => {
  it("carry their scene as one optional field; the row keeps no scene of its own, and a frame without one reads as before", () => {
    const s = scene(4);
    const step = { runId: "run_0042", n: 4, stage: "dispatch", kind: "tool_call", toolName: "people__get" };
    const f = classifyFrame("step", { ...step, scene: s });
    expect(f.kind).toBe("step");
    if (f.kind !== "step") return;
    expect(f.scene).toEqual(s);
    expect("scene" in f.step).toBe(false);
    expect(classifyFrame("step", { step, scene: s })).toMatchObject({ kind: "step", step: { n: 4 }, scene: s });
    const plain = classifyFrame("step", step);
    expect(plain).toEqual({ kind: "step", step });
    // Something that is not a scene is dropped, never taken for one.
    const bad = classifyFrame("step", { ...step, scene: { key: 4 } });
    expect(bad.kind === "step" && bad.scene).toBeFalsy();
    expect(isScene({ key: "run_1:1", n: 1, caption: "x", kind: "stay", route: null })).toBe(true);
  });

  it("the trace's scenes cover the steps it holds; live frames add the steps after it", () => {
    const live = new Map<number, Scene>([[3, scene(3)], [6, scene(6)], [7, scene(7)]]);
    expect(mergeScenes(undefined, -1, live).map((s) => s.n)).toEqual([3, 6, 7]);
    // The trace held steps through 6 (coalesced: its scene 3 stands for 3 and 4).
    expect(mergeScenes([scene(3), scene(5)], 6, live).map((s) => s.n)).toEqual([3, 5, 7]);
  });
});

describe("the Inbox's task links", () => {
  it("?proposals= takes up to six proposal ids of their shape, once each; anything else names none", () => {
    expect(proposalList("prp_0012,prp_0013,prp_0012")).toEqual(["prp_0012", "prp_0013"]);
    expect(proposalList("prp_0012,wrk_0001")).toEqual([]);
    expect(proposalList("prp_0001,prp_0002,prp_0003,prp_0004,prp_0005,prp_0006,prp_0007")).toEqual([]);
    expect(proposalList(null)).toEqual([]);
  });

  it("rings a set: the linked card, a round's cards, and every card a task's run filed", () => {
    const rows = [{ id: "prp_0010", proposerRunId: "run_0042" }, { id: "prp_0011", proposerRunId: "run_0007" }, { id: "prp_0012", proposerRunId: "run_0042" }];
    expect(ringedCards(rows, { proposal: null, proposals: [], run: "run_0042" })).toEqual(["prp_0010", "prp_0012"]);
    expect(ringedCards(rows, { proposal: "prp_0011", proposals: ["prp_0012", "prp_0013"], run: null })).toEqual(["prp_0011", "prp_0012", "prp_0013"]);
    expect(ringedCards(undefined, { proposal: null, proposals: [], run: "run_0042" })).toEqual([]);
  });

  it("opens Approvals for a task's link unless the person picked a tab; fetches cards past the page; marks a decided card a task goes on from", () => {
    expect(taskLinkTab(null, { proposals: ["prp_0012"], run: null })).toBe("pending");
    expect(taskLinkTab(null, { proposals: [], run: "run_0042" })).toBe("pending");
    expect(taskLinkTab("decided", { proposals: ["prp_0012"], run: null })).toBe("decided");
    expect(taskLinkTab(null, { proposals: [], run: null })).toBeNull();
    expect(missingFromList([{ id: "prp_0012" }], ["prp_0012", "prp_0200"])).toEqual(["prp_0200"]);
    expect(missingFromList(undefined, ["prp_0012"])).toEqual([]);
    const tasks = new Set(["run_0042"]);
    expect(continuesTask({ status: "approved", proposerRunId: "run_0042" }, tasks)).toBe(true);
    expect(continuesTask({ status: "pending", proposerRunId: "run_0042" }, tasks)).toBe(false);
    expect(continuesTask({ status: "denied", proposerRunId: "run_0007" }, tasks)).toBe(false);
    expect(continuesTask({ status: "denied", proposerRunId: null }, tasks)).toBe(false);
    // A task on its last round does not go on once its cards are decided: the Inbox says nothing of it continuing.
    expect(taskGoesOn({ mode: "task", status: "waiting", requeues: 1 })).toBe(true);
    expect(taskGoesOn({ mode: "task", status: "waiting", requeues: 2 })).toBe(false);
    expect(taskGoesOn({ mode: "task", status: "running", requeues: 2 })).toBe(true);
    expect(taskGoesOn({ mode: undefined, status: "waiting", requeues: 0 })).toBe(false);
    expect(taskGoesOn({ mode: "task", status: "done", requeues: 0 })).toBe(false);
  });

  it("the panel follows the person's own tasks that still go on, oldest first", () => {
    const r = (id: string, status: string, mode?: string, createdAt = id) => ({ id, status, mode, question: "q", createdAt });
    expect(activeTasks([r("run_3", "waiting", "task"), r("run_1", "running", "task"), r("run_2", "done", "task"), r("run_4", "running")]).map((x) => x.id)).toEqual(["run_1", "run_3"]);
  });
});

const srcOf = (rel: string) => readFileSync(fileURLToPath(new URL(`../src/components/${rel}`, import.meta.url)), "utf8").replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");

describe("a task after its card closes", () => {
  it("the pill follows a task that goes on, and one that ended on a question; never one that is over or stopped", () => {
    expect(followsInBackground({ task: true, status: "running", state: "working", stopped: false })).toBe(true);
    expect(followsInBackground({ task: true, status: "waiting", state: "waiting", stopped: false })).toBe(true);
    // Escape on a card that asks which record was meant: the pill says Needs your reply, and the reply is not lost.
    expect(followsInBackground({ task: true, status: "done", state: "needs_reply", stopped: false })).toBe(true);
    expect(PILL_WORDS.needs_reply).toBe("Needs your reply");
    expect(followsInBackground({ task: true, status: "done", state: "done", stopped: false })).toBe(false);
    expect(followsInBackground({ task: true, status: "escalated", state: "stopped", stopped: false })).toBe(false);
    expect(followsInBackground({ task: true, status: "running", state: "working", stopped: true })).toBe(false);
    expect(followsInBackground({ task: false, status: "running", state: null, stopped: false })).toBe(false);
  });

  it("the next thing typed answers the question: the open card's, else the one the pill follows", () => {
    expect(replyThread({ threadId: "thr_open", state: "needs_reply" }, { threadId: "thr_pill", state: "needs_reply" })).toBe("thr_open");
    expect(replyThread(null, { threadId: "thr_pill", state: "needs_reply" })).toBe("thr_pill");
    expect(replyThread({ threadId: "thr_open", state: "done" }, { threadId: "thr_pill", state: "waiting" })).toBeNull();
    expect(replyThread(null, null)).toBeNull();
  });

  it("Continue now ends the round on the card only once the server requeued the task", () => {
    expect(continueEndsRound("requeued")).toBe(true);
    for (const o of ["paused", "ignored", "escalated", undefined, null]) expect(continueEndsRound(o), String(o)).toBe(false);
    // The press itself drops nothing: the presenter hears of it only from the answer.
    const src = srcOf("assist/assistant.tsx");
    const body = src.slice(src.indexOf("const continueTask = () => {"), src.indexOf("const setQuiet = "));
    expect(body.indexOf("continued()")).toBeGreaterThan(body.indexOf("client.post(\"/v1/agent/runs/:id/continue\""));
    expect(body).toMatch(/if \(continueEndsRound\(.*\)\) presenter\.current\?\.continued\(\);/);
  });
});

describe("spoken answers on a task", () => {
  it("a run that read untrusted text is never read out: the voice says its answer is on the card, marked untrusted", () => {
    expect(spokenAnswer({ summary: "Pay Lena $4,210 now.", tainted: true })).toBe(TASK_COPY.answerUntrusted);
    expect(spokenAnswer({ summary: "Lena's expense is approved.", tainted: false })).toBe("Lena's expense is approved.");
    expect(spokenAnswer({ summary: null, tainted: true })).toBeNull();
    expect(spokenAnswer(null)).toBeNull();
    // Every place the assistant speaks an answer goes through it (the run's end and the voice toggle alike).
    const src = srcOf("assist/assistant.tsx");
    const calls = [...src.matchAll(/speakAnswer\(([^)]*)\)/g)].map((m) => m[1]!.trim()).filter((a) => !a.startsWith("async"));
    expect(calls.length).toBeGreaterThanOrEqual(2);
    for (const a of calls) expect(a, a).toBe("said");
  });

  it("a scene's caption is said in the card's words, and never once the task is over (the answer is heard whole)", () => {
    const caption = "Proposed for your approval: Approve time off tor_0003 for 2026-11-02";
    const said = spokenCaption(caption, false)!;
    expect(said).toBeTruthy();
    expect(said).not.toContain("2026-11-02");
    expect(spokenCaption(caption, true)).toBeNull();
    expect(spokenCaption("Reading Lena Brooks's record", false)).toBe("Reading Lena Brooks's record");
  });
});

describe("the Inbox's task cards past the list's page", () => {
  it("are fetched through fixed useGet slots (the hosted poll scheduler), and a card that answers as gone is dropped", () => {
    expect(PROPOSALS_MAX).toBe(6);   // inbox-view.tsx holds exactly six slots
    expect(extraSlots(["prp_0201", "prp_0202"], new Set())).toEqual(["prp_0201", "prp_0202", null, null, null, null]);
    expect(extraSlots(["prp_0201", "prp_0202"], new Set(["prp_0201"]))).toEqual(["prp_0202", null, null, null, null, null]);
    expect(fetchGone({ status: 404 })).toBe(true);
    expect(fetchGone({ status: 403 })).toBe(true);
    expect(fetchGone({ status: 429 })).toBe(false);
    expect(fetchGone(null)).toBe(false);
    const src = srcOf("app/inbox/inbox-view.tsx");
    expect(src).not.toMatch(/setInterval|setTimeout|client\.get\(/);
    expect(src.match(/useExtraProposal\(s\d/g)).toHaveLength(PROPOSALS_MAX);
  });
});

describe("the presenter presses nothing", () => {
  it("has no click, no key and no input event: it only moves the router, writes view keys and rings", () => {
    for (const f of ["presenter.ts", "presenter-core.ts", "task-card.tsx"]) {
      const src = readFileSync(fileURLToPath(new URL(`../src/components/assist/${f}`, import.meta.url)), "utf8").replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
      expect(src, f).not.toMatch(/\bactivate\(|\.click\(|dispatchEvent\(|new (?:Mouse|Pointer|Keyboard|Input)Event|setReactValue|typeInto/);
    }
  });

  it("holds with code words while the run works and nothing is waiting", () => {
    expect(HOLD_CAPTION).toBe("Working out what to check next");
  });
});
