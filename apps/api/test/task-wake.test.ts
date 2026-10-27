// Narrated tasks, "and then so on" (apps/api/src/agent/tasks.ts and the runtime's wakeTask) on a seeded world with
// the real executor and the scripted provider: a task wakes only when every card it filed is decided; decisions close
// together give one segment and one admission; a double callback wakes once; a boot rescan wakes a task a restart
// left with every card decided; an expiry wakes it too; the third wake escalates; a woken segment never files a denied
// change again; taint carries across segments and every round's cards carry it; with proposing off a task files
// nothing; lost access or a near-spent cap stops or pauses the wake; the step cap holds across segments; and the
// routines' own wake is left as it was.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { HumanSession, RunTrace } from "@weft/contracts";
import { createRunStore, defaultScriptsDir, scriptedProvider, type Script, type WeftAgentRuntime } from "@weft/agent";
import { agentRuns, principals, proposals, settings } from "@weft/db";
import { EMPTY_CURSOR, type AssistInput, type AssistTraceExtras } from "../../../packages/contracts/src/ext/assist";
import { FINALE_COPY, TASK_STOP_WORDS } from "../../../packages/contracts/src/ext/present";
import { createTaskWaker } from "../src/agent/tasks";
import { createTestWeft, type TestWeft } from "../src/testing";

const fc = (name: string, args: unknown) => ({ type: "function_call" as const, name, arguments: args });
const text = (t: string) => ({ type: "text" as const, text: t });
const OFF = { worker_ids: ["wrk_0042"], period_start: "2026-10-01", period_end: "2026-10-15", payday: "2026-10-27", reason: "bonus", agent_note: null };
const bonus = (cents: number) => fc("payroll__propose_off_cycle", { ...OFF, bonuses: [{ worker_id: "wrk_0042", cents }] });
const LAST = "{{last.payroll__propose_off_cycle.proposalId}}";
/** One segment that files one card and ends on its finale lines. */
const file = (cents: number, line: string) => [
  { output: [text("Proposing the bonus for approval."), bonus(cents)] },
  { output: [text(`I filed one card.\n[${LAST}] ${line}\nNext: I will read the outcome once it is decided.`)] },
];
const INLINE: Record<string, Script> = {
  // Two cards in one batch, then the continuation once both are decided.
  zz_two_cards: { match: "^zz sort out two bonuses", agents: { main: [
    { output: [text("Proposing both bonuses for approval."), bonus(201000), fc("payroll__propose_off_cycle", { ...OFF, worker_ids: ["wrk_0026"], bonuses: [{ worker_id: "wrk_0026", cents: 202000 }] })] },
    { output: [text("I filed two cards.\nNext: I will read the outcomes once they are decided.")] },
    { output: [text("Both cards were decided; nothing else is left.")] },
  ] } },
  zz_merge: { match: "^zz sort out the merged bonus", agents: { main: [...file(203000, "Pays the merged bonus."), { output: [text("Picked up once; done.")] }] } },
  zz_rescan: { match: "^zz sort out the rescan bonus", agents: { main: [...file(204000, "Pays the rescan bonus."), { output: [text("Picked up after the restart.")] }] } },
  zz_expiry: { match: "^zz sort out the expiring bonus", agents: { main: [...file(205000, "Pays the expiring bonus."), { output: [text("The card expired, so nothing was paid.")] }] } },
  zz_three: { match: "^zz sort out three rounds", agents: { main: [
    ...file(206000, "Pays round one."), ...file(207000, "Pays round two."), ...file(208000, "Pays round three."), { output: [text("Never reached.")] },
  ] } },
  // After a deny, the continuation tries the very same card again: the executor refuses it, nothing new is filed.
  zz_refile: { match: "^zz sort out the denied bonus", agents: { main: [
    ...file(209000, "Pays the bonus."),
    { output: [text("Trying the same bonus again."), bonus(209000)] },
    { output: [text("The bonus was denied, so I left it; tell me if you want a different amount.")] },
  ] } },
  zz_tainted: { match: "^zz sort out the offer bonus", agents: { main: [
    { output: [text("Reading the offer first."), fc("records__get", { id: "offr_0001" })] },
    ...file(210000, "Pays round one."),
    ...file(211000, "Pays round two."),
    { output: [text("Done after two rounds.")] },
  ] } },
  zz_off: { match: "^zz sort out the quiet bonus", agents: { main: [
    { output: [text("Proposing the bonus."), bonus(212000)] },
    { output: [text("I could not file it: proposing is off, so the change is left to you.")] },
  ] } },
  zz_access: { match: "^zz sort out the access bonus", agents: { main: [...file(213000, "Pays the bonus."), { output: [text("Never reached.")] }] } },
  zz_access2: { match: "^zz sort out the grants bonus", agents: { main: [...file(214000, "Pays the bonus."), { output: [text("Never reached.")] }] } },
  zz_spend: { match: "^zz sort out the spend bonus", agents: { main: [...file(215000, "Pays the bonus."), { output: [text("Never reached.")] }] } },
  zz_spend2: { match: "^zz sort out the reserve bonus", agents: { main: [...file(220000, "Pays the bonus."), { output: [text("Never reached.")] }] } },
  zz_spend3: { match: "^zz sort out the capped bonus", agents: { main: [...file(221000, "Pays the bonus."), { output: [text("Never reached.")] }] } },
  zz_day: { match: "^zz sort out the day bonus", agents: { main: [...file(222000, "Pays the bonus."), { output: [text("Picked up the next day.")] }] } },
  // The answer step takes a while: the person decides the card meanwhile, before the segment ends.
  zz_during: { match: "^zz sort out the quick bonus", agents: { main: [
    { output: [text("Proposing the bonus for approval."), bonus(223000)] },
    { delayMs: 400, output: [text(`I filed one card.\n[${LAST}] Pays the quick bonus.\nNext: I will read the outcome once it is decided.`)] },
    { output: [text("Read the decision; nothing else is left.")] },
  ] } },
  zz_window: { match: "^zz sort out the window bonus", agents: { main: [...file(224000, "Pays the bonus."), { output: [text("Woken after the window.")] }] } },
  zz_last: { match: "^zz sort out the last round", agents: { main: [
    ...file(225000, "Pays round one."), ...file(226000, "Pays round two."), ...file(227000, "Pays round three."), { output: [text("Never reached.")] },
  ] } },
  zz_paused: { match: "^zz sort out the paused bonus", agents: { main: [...file(228000, "Pays the bonus."), { output: [text("Picked up once the agent was back.")] }] } },
  zz_live: { match: "^zz sort out the live bonus", agents: { main: [...file(229000, "Pays the bonus."), { output: [text("Never reached.")] }] } },
  zz_live2: { match: "^zz sort out the hosted live bonus", agents: { main: [...file(230000, "Pays the bonus."), { output: [text("Never reached.")] }] } },
  zz_steps: { match: "^zz sort out the steps bonus", agents: { main: [...file(216000, "Pays the bonus."), { output: [text("Never reached.")] }] } },
  zz_double: { match: "^zz sort out the double bonus", agents: { main: [...file(217000, "Pays the bonus."), { output: [text("Woken once.")] }] } },
  zz_wake_ignored: { match: "^zz sort out the ignored bonus", agents: { main: [...file(219000, "Pays the bonus."), { output: [text("Never reached.")] }] } },
  zz_routine_like: { match: "^zz pay a plain chat bonus", agents: { main: [{ output: [bonus(218000)] }, { output: [text("Filed it.")] }] } },
};

let weft: TestWeft;
let admitted: { kind: string; fromRunId: string }[] = [];
const dana: HumanSession = { principalId: "usr_dana", companyId: "cmp_larkspur", via: "ui", keyScope: null };
// The built-in decision listener waits a minute here, so each test fires it on purpose (weft.tasks.flush()).
const before = process.env.WEFT_TASK_WAKE_MS;
beforeAll(async () => {
  process.env.WEFT_TASK_WAKE_MS = "60000";
  // Untrusted-content flagging is archived (off by default; packages/executor/test/untrusted-flag.test.ts pins that).
  // These tests exercise the taint or autoAllow rules it switches, so their world turns it on.
  weft = await createTestWeft({
    untrustedFlagging: true,
    provider: scriptedProvider({ scriptsDir: defaultScriptsDir(), scripts: INLINE }),
    admitRun: async (i) => { admitted.push(i); return { ok: true }; },
  });
  await setCanPropose(true);
});
afterAll(async () => {
  await weft.close();
  if (before === undefined) delete process.env.WEFT_TASK_WAKE_MS; else process.env.WEFT_TASK_WAKE_MS = before;
});

const agent = () => weft.agent as unknown as WeftAgentRuntime;
async function setCanPropose(on: boolean) {
  if (on) await weft.db.insert(settings).values({ key: "agent.chat_can_propose", valueJson: "true" }).onConflictDoUpdate({ target: settings.key, set: { valueJson: "true" } });
  else await weft.db.delete(settings).where(sql`${settings.key} = 'agent.chat_can_propose'`);
}
const assist = (route: string): AssistInput => ({ screen: { route, title: "Weft", tab: null, items: [], intents: [], truncated: false, viewport: [1440, 900] }, cursor: EMPTY_CURSOR, records: [], trail: [] });
async function task(q: string, who = "usr_dana") {
  const res = await weft.app.request("/v1/agent/runs", { method: "POST", headers: { ...weft.uiHeaders(who), "content-type": "application/json" }, body: JSON.stringify({ text: q, recipe: "assist", pageContext: null, assist: assist("/app/people/wrk_0042") }) });
  const body = (await res.json()) as { runId: string; lane?: string };
  expect(body.lane, q).toBe("task");
  return { runId: body.runId, row: await agent().settled(body.runId) };
}
type Trace = RunTrace & AssistTraceExtras;
const trace = async (runId: string, who = "usr_dana") => (await (await weft.app.request(`/v1/agent/runs/${runId}/trace`, { headers: weft.uiHeaders(who) })).json()) as Trace;
const filed = async (runId: string) => (await weft.db.select().from(proposals).where(sql`${proposals.proposerRunId} = ${runId}`).orderBy(proposals.createdAt, proposals.id));
const decide = (id: string, decision: "approve" | "deny", session = dana) => weft.executor.human.decide({ session, proposalId: id, decision, reasonCode: null, note: null } as never);
const briefs = async (runId: string) => (await agent().store.steps(runId)).filter((s) => s.toolName === "tasks__brief");

describe("waking a task", () => {
  it("only once every card it filed is decided: one approved and one denied give one segment and one admission", async () => {
    const { runId, row } = await task("zz sort out two bonuses for Hollis");
    expect(row).toMatchObject({ status: "waiting", terminalReason: "WAITING_APPROVAL" });
    const [a, b] = await filed(runId);
    expect([a?.status, b?.status]).toEqual(["pending", "pending"]);
    const n = admitted.length;
    await decide(a!.id, "approve");
    await weft.tasks!.flush();
    expect((await agent().store.getRun(runId))!.status).toBe("waiting");
    expect(admitted.length).toBe(n);
    await decide(b!.id, "deny");
    await weft.tasks!.flush();
    expect(await agent().settled(runId)).toMatchObject({ status: "done", requeues: 1, summary: "Both cards were decided; nothing else is left." });
    expect(admitted.slice(n)).toEqual([{ kind: "task_continue", fromRunId: runId, proposalId: b!.id }]);
    const brief = (await briefs(runId))[0]!;
    const data = (brief.result as { outcome: { data: { counts: Record<string, number>; proposals: { id: string; status: string }[] } } }).outcome.data;
    expect(data.counts).toMatchObject({ denied: 1 });
    expect(data.proposals.map((p) => p.id).sort()).toEqual([a!.id, b!.id].sort());
    expect(JSON.stringify(data)).not.toMatch(/note/i);
  });

  it("decisions inside the debounce merge into one wake, and a double callback still wakes once", async () => {
    const { runId } = await task("zz sort out the merged bonus");
    const [p] = await filed(runId);
    await decide(p!.id, "approve");
    // A waker of its own with a short debounce and a counting door: two callbacks a moment apart, one admission.
    const seen: string[] = [];
    const waker = createTaskWaker({ db: weft.db, agent: agent(), ledger: { spent: async () => 0 }, debounceMs: 40, admitRun: async (i) => { seen.push(i.fromRunId); return { ok: true }; } });
    try {
      const evt = { proposalId: p!.id, runId, status: "approved" as const, actionSeq: null, deciderRole: "admin", reasonCode: null };
      await waker.onProposalDecided(evt);
      await new Promise((r) => setTimeout(r, 10));
      await waker.onProposalDecided({ ...evt, status: "executed" as never });
      await new Promise((r) => setTimeout(r, 120));
      await waker.flush();
      expect(seen).toEqual([runId]);
      expect(await agent().settled(runId)).toMatchObject({ status: "done", requeues: 1, summary: "Picked up once; done." });
      // The built-in listener's own wake for the same round finds the round taken: nothing runs twice.
      await weft.tasks!.flush();
      expect((await agent().store.getRun(runId))!.requeues).toBe(1);
      expect(await briefs(runId)).toHaveLength(1);
    } finally { waker.close(); }
  });

  it("two wakes at once for one round: exactly one segment starts", async () => {
    const { runId } = await task("zz sort out the double bonus");
    const [p] = await filed(runId);
    await decide(p!.id, "approve");
    const outcomes = await Promise.all([weft.tasks!.continueNow(runId), weft.tasks!.continueNow(runId)]);
    expect(outcomes.filter((o) => o === "requeued")).toHaveLength(1);
    await weft.tasks!.flush();
    expect(await agent().settled(runId)).toMatchObject({ status: "done", requeues: 1, summary: "Woken once." });
    expect(await briefs(runId)).toHaveLength(1);
  });

  it("a boot rescan wakes a task whose cards were all decided while nothing listened", async () => {
    const { runId } = await task("zz sort out the rescan bonus");
    const [p] = await filed(runId);
    await decide(p!.id, "approve");
    weft.tasks!.close();   // the pending wake is lost, as in a restart
    expect((await agent().store.getRun(runId))!.status).toBe("waiting");
    expect(await weft.tasks!.rescan()).toBeGreaterThanOrEqual(1);
    expect(await agent().settled(runId)).toMatchObject({ status: "done", summary: "Picked up after the restart." });
    expect(await weft.tasks!.rescan()).toBe(0);
  });

  it("a card decided while its segment still works wakes the task once that segment ends, and it reads the outcome", async () => {
    const res = await weft.app.request("/v1/agent/runs", { method: "POST", headers: { ...weft.uiHeaders("usr_dana"), "content-type": "application/json" }, body: JSON.stringify({ text: "zz sort out the quick bonus", recipe: "assist", pageContext: null, assist: assist("/app/people/wrk_0042") }) });
    const { runId } = (await res.json()) as { runId: string };
    const card = await (async () => { for (let i = 0; i < 200; i++) { const [p] = await filed(runId); if (p) return p; await new Promise((r) => setTimeout(r, 10)); } throw new Error("no card filed"); })();
    expect((await agent().store.getRun(runId))!.status).toBe("running");
    await decide(card.id, "approve");
    const first = await agent().settled(runId);
    expect(first).toMatchObject({ status: "waiting", terminalReason: "WAITING_APPROVAL" });
    const term = (await agent().store.steps(runId)).filter((x) => x.stage === "terminal").at(-1)!;
    expect(term.result).toMatchObject({ decidedDuring: true });
    await weft.tasks!.flush();
    expect(await agent().settled(runId)).toMatchObject({ status: "done", requeues: 1, summary: "Read the decision; nothing else is left." });
    expect(await briefs(runId)).toHaveLength(1);
  });

  it("a task left waiting with nothing pending (decided in the moment before its status was written) is woken", async () => {
    const { runId } = await task("zz sort out the window bonus");
    const [p] = await filed(runId);
    // The decision lands with no listener seeing a waiting task: the row changes, nothing is scheduled.
    await weft.db.update(proposals).set({ status: "denied", decidedAt: "2026-10-26T15:31:00.000Z", decidedBy: "usr_dana" }).where(sql`${proposals.id} = ${p!.id}`);
    expect((await agent().store.getRun(runId))!.status).toBe("waiting");
    await weft.tasks!.onTaskWaiting(runId);
    await weft.tasks!.flush();
    expect(await agent().settled(runId)).toMatchObject({ status: "done", requeues: 1, summary: "Woken after the window." });
  });

  it("an expired card wakes the task, and its brief says what expired", async () => {
    const { runId } = await task("zz sort out the expiring bonus");
    const [p] = await filed(runId);
    await weft.db.update(proposals).set({ expiresAt: "2026-10-01T00:00:00.000Z" }).where(sql`${proposals.id} = ${p!.id}`);
    await weft.executor.expireProposals("2026-10-26T15:30:00.000Z");
    await weft.tasks!.flush();
    expect(await agent().settled(runId)).toMatchObject({ status: "done", summary: "The card expired, so nothing was paid." });
    const data = ((await briefs(runId))[0]!.result as { outcome: { data: { proposals: { id: string; status: string }[] } } }).outcome.data;
    expect(data.proposals).toEqual([expect.objectContaining({ id: p!.id, status: "expired" })]);
    expect((await trace(runId)).task).toMatchObject({ state: "done", outcomes: { [p!.id]: "Expired" } });
  });

  it("three rounds at most: the third decision escalates instead of starting a fourth segment", async () => {
    const { runId } = await task("zz sort out three rounds of bonuses");
    for (let round = 1; round <= 3; round++) {
      const t = await trace(runId);
      expect(t.task, `round ${round}`).toMatchObject({ state: "waiting", round });
      expect(t.finale, `round ${round}`).toMatchObject({ round, roundsLeft: 3 - round });
      const pending = (await filed(runId)).filter((x) => x.status === "pending");
      expect(pending, `round ${round}`).toHaveLength(1);
      await decide(pending[0]!.id, "deny");
      await weft.tasks!.flush();
      await agent().settled(runId);
    }
    const row = (await agent().store.getRun(runId))!;
    expect(row).toMatchObject({ status: "escalated", terminalReason: "BUDGET_EXCEEDED", summary: "I stopped here: this task used its rounds. Continue in Agent." });
    // The third decision stopped it before the host's admission: two wakes were admitted, never a third.
    expect(admitted.filter((a) => a.fromRunId === runId)).toHaveLength(2);
    expect((await trace(runId)).task).toMatchObject({ state: "stopped", note: FINALE_COPY.stopped(TASK_STOP_WORDS.rounds) });
    expect(await briefs(runId)).toHaveLength(2);
    expect((await filed(runId)).map((p) => p.status)).toEqual(["denied", "denied", "denied"]);
  });

  it("a woken segment never files a denied change again: the executor refuses it and nothing new is filed", async () => {
    const { runId } = await task("zz sort out the denied bonus");
    const [p] = await filed(runId);
    await decide(p!.id, "deny");
    await weft.tasks!.flush();
    expect(await agent().settled(runId)).toMatchObject({ status: "done" });
    const again = (await agent().store.steps(runId)).filter((s) => s.toolName === "payroll__propose_off_cycle");
    expect(again.map((s) => s.outcome)).toEqual([`pending:${p!.id}`, "refused:DOMAIN_DUPLICATE_PROPOSAL"]);
    expect(await filed(runId)).toHaveLength(1);
  });
});

describe("what carries across segments", () => {
  it("taint: a task that read untrusted text stays tainted when woken, every round's card carries it, and no narration shows", async () => {
    const { runId, row } = await task("zz sort out the offer bonus for the candidate");
    expect(row).toMatchObject({ status: "waiting", tainted: true });
    const [one] = await filed(runId);
    expect(one!.taintedBy).toBeTruthy();
    const t1 = await trace(runId);
    expect(t1.finale!.notes[one!.id]).toMatch(/^Approve is off because this task read untrusted text: /);
    // The model's per-card and Next lines were written after it read the untrusted text: the finale carries neither,
    // though the terminal row parsed both (only the code facts and the taint note reach the person).
    const term = (await agent().store.steps(runId)).filter((s) => s.stage === "terminal").at(-1)!;
    expect((term.result as { finale?: { perCard?: Record<string, string>; after?: string } }).finale).toMatchObject({ perCard: { [one!.id]: "Pays round one." }, after: expect.stringContaining("read the outcome") });
    expect(t1.finale).toMatchObject({ perCard: {}, after: null, proposalIds: [one!.id] });
    for (const s of t1.scenes ?? []) expect(s.narrationRef).toBeNull();
    // The one line written before the read tainted the run is the last: no narration row after the taint.
    const steps = await agent().store.steps(runId);
    const taintAt = steps.find((s) => s.toolName === "records__get")!.n;
    const narr = steps.filter((s) => s.kind === "verify" && "narration" in ((s.result as object | null) ?? {}));
    expect(narr.length).toBeLessThanOrEqual(1);
    for (const r of narr) expect(r.n).toBeLessThan(taintAt);
    // A tainted card is decided by a person (here denied); the woken segment is the same run, still tainted.
    await decide(one!.id, "deny");
    await weft.tasks!.flush();
    expect(await agent().settled(runId)).toMatchObject({ status: "waiting", tainted: true, requeues: 1 });
    const [, two] = await filed(runId);
    expect(two!.taintedBy).toBe(one!.taintedBy);
    expect((await trace(runId)).finale).toMatchObject({ perCard: {}, after: null, proposalIds: [two!.id] });
    await decide(two!.id, "deny");
    await weft.tasks!.flush();
    expect(await agent().settled(runId)).toMatchObject({ status: "done", tainted: true });
  });

  it("with proposing off, the task files nothing, ends done, and has no finale of cards", async () => {
    await setCanPropose(false);
    try {
      const { runId, row } = await task("zz sort out the quiet bonus for Hollis");
      expect(row.status).toBe("done");
      expect(await filed(runId)).toEqual([]);
      const t = await trace(runId);
      expect(t.task).toMatchObject({ canPropose: false, state: "done" });
      expect(t.finale).toBeNull();
      const setup = t.steps.find((s) => s.kind === "context")!.result as { allowlist: string[] };
      expect(setup.allowlist).not.toContain("payroll.propose_off_cycle");
      expect((await agent().store.steps(runId)).find((s) => s.toolName === "payroll__propose_off_cycle")?.outcome).toMatch(/^refused:/);
    } finally { await setCanPropose(true); }
  });

  it("lost access at the wake escalates in code words: proposing turned off, or the asker's grants gone", async () => {
    const a = await task("zz sort out the access bonus");
    const [p] = await filed(a.runId);
    await decide(p!.id, "approve");
    await setCanPropose(false);
    try {
      await weft.tasks!.flush();
      expect(await agent().settled(a.runId)).toMatchObject({ status: "escalated", terminalReason: "ACCESS_CHANGED", summary: FINALE_COPY.accessChanged });
    } finally { await setCanPropose(true); }
    // Theo asks; Theo's grants are then taken away before Vic Akisole decides.
    const b = await task("zz sort out the grants bonus", "usr_theo");
    const [q] = await filed(b.runId);
    const [theo] = await weft.db.select({ g: principals.grantsJson }).from(principals).where(sql`${principals.id} = 'usr_theo'`);
    await weft.db.update(principals).set({ grantsJson: JSON.stringify({ people: "none", payroll: "none", tax: "none", benefits: "none", it: "none", comms: "none", company: "none" }) }).where(sql`${principals.id} = 'usr_theo'`);
    try {
      await decide(q!.id, "approve");
      await weft.tasks!.flush();
      expect(await agent().settled(b.runId)).toMatchObject({ status: "escalated", terminalReason: "ACCESS_CHANGED" });
      expect(await briefs(b.runId)).toHaveLength(0);
    } finally {
      await weft.db.update(principals).set({ grantsJson: theo!.g }).where(sql`${principals.id} = 'usr_theo'`);
    }
  });

  it("spend is checked as the loop will: no room under the run cap stops the task in code words, the day's limit pauses it once", async () => {
    const stopped = FINALE_COPY.stopped(TASK_STOP_WORDS.spend);
    // The run cap is cumulative and never resets: with less than a step's room left the task stops, it does not pause.
    const s = await task("zz sort out the spend bonus");
    const [p] = await filed(s.runId);
    await decide(p!.id, "approve");
    const waker = (ledger: Parameters<typeof createTaskWaker>[0]["ledger"]) => createTaskWaker({ db: weft.db, agent: agent(), ledger, debounceMs: 1 });
    const w1 = waker({ spent: async () => 95_000 });
    try {
      expect(await w1.continueNow(s.runId)).toBe("escalated");
      expect(await agent().store.getRun(s.runId)).toMatchObject({ status: "escalated", terminalReason: "BUDGET_EXCEEDED", summary: stopped });
      expect((await trace(s.runId)).task).toMatchObject({ state: "stopped", note: stopped });
      expect(await w1.continueNow(s.runId)).toBe("ignored");
    } finally { w1.close(); }
    // The next step reserves at least what the last one did: $0.012 of room fits the old floor, not a $0.015 step.
    const r = await task("zz sort out the reserve bonus");
    const [q] = await filed(r.runId);
    await decide(q!.id, "approve");
    await agent().store.appendStep(r.runId, { stage: "admission", kind: "verify", parentN: null, callId: null, toolName: null, toolArgs: null, outcome: "ok", result: { reservationId: "rsv_test", reserveMicros: 15_000, estInputTokens: 30_000 }, native: null, usage: null, costUsdMicros: 0, attempt: 1, requestId: null, prefixHash: null, timings: null });
    const n = admitted.length;
    const w2 = waker({ spent: async () => 88_000 });
    try { expect(await w2.continueNow(r.runId)).toBe("escalated"); } finally { w2.close(); }
    expect((await trace(r.runId)).task).toMatchObject({ state: "stopped", note: stopped });
    // The ledger's own run cap counts when it is below the run's budget (hosted: KV cap_run_usd).
    const c = await task("zz sort out the capped bonus");
    const [x] = await filed(c.runId);
    await decide(x!.id, "approve");
    const w3 = waker({ spent: async () => 0, caps: { runUsd: 0.05, dayUsd: 2 }, committed: async () => ({ settledMicros: 40_000, openMicros: 5_000 }) });
    try { expect(await w3.continueNow(c.runId)).toBe("escalated"); } finally { w3.close(); }
    // A day (or visitor) limit clears tomorrow: the task pauses, once, however often it is asked to go on, and a
    // boot rescan leaves it to Continue now.
    const d = await task("zz sort out the day bonus");
    const [y] = await filed(d.runId);
    await decide(y!.id, "approve");
    await agent().store.appendStep(d.runId, { stage: "admission", kind: "verify", parentN: null, callId: null, toolName: null, toolArgs: null, outcome: "ok", result: { reservationId: "rsv_test2", reserveMicros: 15_000, estInputTokens: 30_000 }, native: null, usage: null, costUsdMicros: 0, attempt: 1, requestId: null, prefixHash: null, timings: null });
    const status = async () => ({ caps: { runUsd: 0.1, dayUsd: 1, visitorDayUsd: 0.25, ipDayUsd: 0.5 }, spentMicros: { day: 100_000, visitor: 240_000, ip: 240_000 } });
    const w4 = createTaskWaker({ db: weft.db, agent: agent(), ledger: { spent: async () => 0, status }, debounceMs: 1, admitRun: async (i) => { admitted.push(i); return { ok: true }; } });
    try {
      expect(await w4.continueNow(d.runId)).toBe("paused");
      expect(await w4.continueNow(d.runId)).toBe("paused");
      expect((await trace(d.runId)).task).toMatchObject({ state: "paused", note: FINALE_COPY.pausedDay });
      const notes = (await agent().store.steps(d.runId)).filter((st) => (st.result as { taskNote?: unknown } | null)?.taskNote);
      expect(notes).toHaveLength(1);
      expect(await w4.rescan()).toBe(0);
    } finally { w4.close(); }
    expect(admitted.length, "no stopped or paused task took an admission").toBe(n);
    await weft.tasks!.continueNow(d.runId);
    expect(await agent().settled(d.runId)).toMatchObject({ status: "done", summary: "Picked up the next day." });
  });

  it("the cumulative live cap stops a task in its own words (it never clears tomorrow), on Node and on hosted", async () => {
    const words = FINALE_COPY.stopped(TASK_STOP_WORDS.live);
    const reserved = (runId: string) => agent().store.appendStep(runId, { stage: "admission", kind: "verify", parentN: null, callId: null, toolName: null, toolArgs: null, outcome: "ok", result: { reservationId: "rsv_live", reserveMicros: 15_000, estInputTokens: 30_000 }, native: null, usage: null, costUsdMicros: 0, attempt: 1, requestId: null, prefixHash: null, timings: null });
    // Node: the ledger's live cap, against its committed live spend.
    const a = await task("zz sort out the live bonus");
    const [p] = await filed(a.runId);
    await decide(p!.id, "approve");
    await reserved(a.runId);
    const committed = async (scope: { live?: boolean }) => ({ settledMicros: scope.live ? 490_000 : 0, openMicros: 0 });
    const w1 = createTaskWaker({ db: weft.db, agent: agent(), ledger: { spent: async () => 0, caps: { runUsd: 0.1, dayUsd: 2, liveUsd: 0.5 }, committed }, debounceMs: 1 });
    try { expect(await w1.continueNow(a.runId)).toBe("escalated"); } finally { w1.close(); }
    expect(await agent().store.getRun(a.runId)).toMatchObject({ status: "escalated", terminalReason: "BUDGET_EXCEEDED", summary: words });
    expect((await trace(a.runId)).task).toMatchObject({ state: "stopped", note: words });
    // Hosted: the ledger's status, with the live cap set in KV.
    const b = await task("zz sort out the hosted live bonus");
    const [q] = await filed(b.runId);
    await decide(q!.id, "approve");
    await reserved(b.runId);
    const status = async () => ({ caps: { runUsd: 0.1, dayUsd: 2, liveUsd: 0.5, visitorDayUsd: 2, ipDayUsd: 2 }, spentMicros: { day: 0, visitor: 0, ip: 0, live: 495_000 } });
    const n = admitted.length;
    const w2 = createTaskWaker({ db: weft.db, agent: agent(), ledger: { spent: async () => 0, status }, debounceMs: 1, admitRun: async (i) => { admitted.push(i); return { ok: true }; } });
    try { expect(await w2.continueNow(b.runId)).toBe("escalated"); } finally { w2.close(); }
    expect((await trace(b.runId)).task).toMatchObject({ state: "stopped", note: words });
    expect(admitted.length, "a stopped task takes no admission").toBe(n);
  });

  it("the kill switch at the host's admission (AGENT_PAUSED) leaves the task waiting with its own code words", async () => {
    const t = await task("zz sort out the paused bonus");
    const [p] = await filed(t.runId);
    await decide(p!.id, "approve");
    let paused = true;
    const w = createTaskWaker({ db: weft.db, agent: agent(), ledger: { spent: async () => 0 }, debounceMs: 1,
      admitRun: async () => (paused ? { ok: false, code: "AGENT_PAUSED", message: "The agent is paused right now" } : { ok: true }) });
    try {
      await w.onProposalDecided({ proposalId: p!.id, runId: t.runId, status: "approved", actionSeq: null, deciderRole: "human", reasonCode: null } as never);
      await w.flush();
      expect(await agent().store.getRun(t.runId)).toMatchObject({ status: "waiting", requeues: 0 });
      expect((await trace(t.runId)).task).toMatchObject({ state: "paused", note: FINALE_COPY.pausedAgent });
      expect(await briefs(t.runId)).toHaveLength(0);
      // A boot rescan leaves a paused task to Continue now; once the agent is back, it goes on.
      expect(await w.rescan()).toBe(0);
      paused = false;
    } finally { w.close(); }
    await weft.tasks!.continueNow(t.runId);
    expect(await agent().settled(t.runId)).toMatchObject({ status: "done", summary: "Picked up once the agent was back." });
  });

  it("Continue now on the last round is ignored while its cards are pending: the task keeps waiting with its finale", async () => {
    const { runId } = await task("zz sort out the last round of bonuses");
    for (let round = 1; round <= 2; round++) {
      const pending = (await filed(runId)).filter((x) => x.status === "pending");
      await decide(pending[0]!.id, "approve");
      await weft.tasks!.flush();
      await agent().settled(runId);
    }
    const t = await trace(runId);
    expect(t.task).toMatchObject({ state: "waiting", round: 3, rounds: 3 });
    expect(t.finale).toMatchObject({ round: 3, roundsLeft: 0 });
    const res = await weft.app.request(`/v1/agent/runs/${runId}/continue`, { method: "POST", headers: weft.uiHeaders("usr_dana") });
    expect(await res.json()).toMatchObject({ outcome: "ignored", run: { status: "waiting", requeues: 2 } });
    expect((await trace(runId)).finale).toMatchObject({ round: 3, proposalIds: [expect.stringMatching(/^prp_/)] });
    // Deciding the last round's card ends the task, as its finale says.
    const [last] = (await filed(runId)).filter((x) => x.status === "pending");
    await decide(last!.id, "approve");
    await weft.tasks!.flush();
    expect(await agent().settled(runId)).toMatchObject({ status: "escalated", summary: FINALE_COPY.stopped(TASK_STOP_WORDS.rounds) });
  });

  it("the step cap counts every segment's steps, and a task with none left stops before it is admitted", async () => {
    const t = await task("zz sort out the steps bonus");
    const [q] = await filed(t.runId);
    await weft.db.update(agentRuns).set({ stepsUsed: 18 }).where(sql`${agentRuns.id} = ${t.runId}`);
    const n = admitted.length;
    await decide(q!.id, "approve");
    await weft.tasks!.flush();
    const words = FINALE_COPY.stopped(TASK_STOP_WORDS.steps);
    expect(await agent().settled(t.runId)).toMatchObject({ status: "escalated", terminalReason: "BUDGET_EXCEEDED", summary: words });
    expect(admitted.length).toBe(n);
    expect(await briefs(t.runId)).toHaveLength(0);
    expect((await trace(t.runId)).task).toMatchObject({ state: "stopped", note: words });
  });
});

describe("the routines' wake", () => {
  it("the task listener ignores a run that is not a task, and the runtime's routine wake ignores a task", async () => {
    // A plain chat proposal run: its run row is not a task, so a decision about its card wakes nothing here.
    const res = await weft.app.request("/v1/agent/runs", { method: "POST", headers: { ...weft.uiHeaders("usr_dana"), "content-type": "application/json" }, body: JSON.stringify({ text: "zz pay a plain chat bonus to Hollis now", pageContext: null }) });
    const chat = (await res.json()) as { runId: string };
    const row = await agent().settled(chat.runId);
    expect(row.mode).toBeUndefined();
    await createRunStore(weft.db).updateRun(chat.runId, { status: "waiting" });
    const [p] = await filed(chat.runId);
    const n = admitted.length;
    await decide(p!.id, "deny");
    await weft.tasks!.flush();
    expect(admitted.length).toBe(n);
    // The routines' listener handled it exactly as before: a zero-token wake with nothing pending ends it done.
    const after = (await agent().store.getRun(chat.runId))!;
    expect(after).toMatchObject({ status: "done", requeues: 0 });
    const term = (await agent().store.steps(chat.runId)).filter((x) => x.stage === "terminal").at(-1)!;
    expect(term.result).toMatchObject({ zeroTokenWake: true });
    expect(await briefs(chat.runId)).toHaveLength(0);
    // And the other way: the routines' zero-token wake of a waiting task changes nothing.
    const t = await task("zz sort out the ignored bonus");
    expect(await agent().wake(t.runId, { kind: "decision", attrs: {}, text: "x" })).toBe("ignored");
    expect((await agent().store.getRun(t.runId))!.status).toBe("waiting");
  });
});
