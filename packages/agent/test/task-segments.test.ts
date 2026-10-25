// Narrated tasks in the agent, beside task.test.ts: the tool cap holds for every task and assistant list, a why line
// with a number no result holds is kept as an ungrounded row (never shown), a woken segment answers by its own sixth
// step, and the $0.10 run cap is one cap across every segment of the task. The executor is the package's fake.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SimClock, ToolOutcome } from "@weft/contracts";
import { closeDb, migrate, openDb, type Db } from "@weft/db";
import { CHAT_TASK_ACT_TOOLS, CHAT_TASK_READ_TOOLS } from "../../contracts/src/wave3";
import { ASSIST_TOOLS } from "../../contracts/src/ext/assist";
import { createAgentRuntime, createSpendLedger, scriptedProvider, TASK_BUDGET, type Script, type WeftAgentRuntime } from "../src/index";
import { assertToolCap, MAX_REQUEUES, MAX_TOOLS } from "../src/loop";
import { createFakeExecutor, type FakeExecutor } from "./fake-executor";

const clock: SimClock = { now: () => "2026-10-26T16:00:00.000Z", rate: () => 0, advance: async () => undefined, set: async () => undefined };
let dataDir: string;
let db: Db;
let n = 0;
const handle = () => ({ runId: `run_${String(++n).padStart(4, "0")}`, token: "tok" });
beforeEach(async () => { dataDir = mkdtempSync(join(tmpdir(), "weft-task-seg-")); db = openDb({ dataDir }); await migrate(db); });
afterEach(async () => { await closeDb(db); rmSync(dataDir, { recursive: true, force: true }); });

const ok = (data: unknown, summary: string, id: string): ToolOutcome => ({ ok: true, status: "done", resultId: id, data, summary, actionSeq: null, artifactRef: null, tainted: false, label: "synthetic" });
function executor(): FakeExecutor {
  const fake: FakeExecutor = createFakeExecutor([
    { name: "people.get", effect: "read", handler: (a) => ok({ worker: { id: a.worker_id, name: "Lena Brooks" } }, "Read Lena Brooks", `res_${String(++n).padStart(4, "0")}`) },
    { name: "expenses.decide", effect: "write", gated: true },
    { name: "proposals.get", effect: "read", handler: (a) => ok({ proposals: (a.proposal_ids as string[]).map((id) => ({ id, headline: "Approve the meal expense", status: "pending" })) }, "cards", "res_0903") },
    { name: "tasks.brief", effect: "read", handler: () => ok({ counts: { approved: 1, denied: 0 }, proposals: fake.proposals.map((p) => ({ id: p.id, status: p.status })) }, "Picking up: 1 approved, 0 denied", "res_0904") },
    { name: "comms.post_update", effect: "draft" },
    { name: "expenses.get", effect: "read", handler: (a) => { expense.reads++; return ok({ expense: { id: a.expense_id, status: expense.status } }, `Read ${String(a.expense_id)}: ${expense.status}`, `res_${String(++n).padStart(4, "0")}`); } },
  ]);
  return fake;
}
const TOOLS = ["people.get", "expenses.decide", "comms.post_update"];
/** An expense whose status the test changes between segments, and how often it was really read. */
const expense = { status: "pending", reads: 0 };
const fc = (name: string, args: unknown) => ({ type: "function_call" as const, name, arguments: args });
const text = (t: string) => ({ type: "text" as const, text: t });
const read = (id: string) => ({ output: [text(`Reading ${id}.`), fc("people__get", { worker_id: id })] });
const SCRIPTS: Record<string, Script> = {
  zz_ungrounded: { match: "^zz check the claim", agents: { main: [
    { output: [text("Checking the $9,999.00 expense Lena filed."), fc("people__get", { worker_id: "wrk_0026" })] },
    { output: [text("I read Lena's record.")] },
  ] } },
  zz_long_second: { match: "^zz sort out the long one", agents: { main: [
    { output: [fc("expenses__decide", { expense_id: "exp_0007", decision: "approve" })] },
    { output: [text("[{{last.expenses__decide.proposalId}}] Approves the expense.\nNext: I will check it was paid.")] },
    // The woken segment keeps reading: it is told to answer at its fifth step and answers by its sixth.
    read("wrk_0001"), read("wrk_0002"), read("wrk_0003"), read("wrk_0004"), read("wrk_0005"),
    { output: [text("I read five records after the decision; nothing else is left.")] },
  ] } },
  zz_reread: { match: "^zz sort out the reread one", agents: { main: [
    { output: [text("Reading the expense."), fc("expenses__get", { expense_id: "exp_0002" })] },
    { output: [fc("expenses__decide", { expense_id: "exp_0002", decision: "approve" })] },
    { output: [text("[{{last.expenses__decide.proposalId}}] Approves the expense.\nNext: I will check it after the decision.")] },
    // The woken segment's first answer names a figure no result holds: it gets the early repair, then reads the
    // same expense with the same arguments, and answers from what that read returns now.
    { output: [text("The expense of $123.45 is settled.")] },
    { output: [text("Reading the expense again."), fc("expenses__get", { expense_id: "exp_0002" })] },
    { output: [text("The expense is approved now; nothing else is left.")] },
  ] } },
  zz_costly: { match: "^zz sort out the costly one", agents: { main: [
    { output: [fc("expenses__decide", { expense_id: "exp_0007", decision: "approve" })] },
    { output: [text("[{{last.expenses__decide.proposalId}}] Approves the expense.")] },
    { output: [text("Never reached.")] },
  ] } },
};

function runtime(fake: FakeExecutor, provider = scriptedProvider({ scriptsDir: dataDir, scripts: SCRIPTS }), ledger = createSpendLedger({ dir: join(dataDir, "spend") })): WeftAgentRuntime {
  return createAgentRuntime({ db, clock, executor: fake, provider, ledger, routinesView: { get: async () => null } });
}
async function start(rt: WeftAgentRuntime, q: string, allowlist = TOOLS) {
  const h = handle();
  await rt.startChat(h, { text: q, recipe: "chat", pageContext: null, allowlist, task: { canPropose: true } });
  return { h, row: await rt.settled(h.runId) };
}
const notice = { kind: "decision" as const, attrs: { code: "TASK_DECIDED" }, text: "People decided this task's cards." };

describe("the task lists and the tool cap", () => {
  it("every list a task or the assistant runs with passes assertToolCap, and one name more does not", () => {
    expect(MAX_TOOLS).toBe(16);
    expect(MAX_REQUEUES).toBe(2);
    for (const [name, l] of Object.entries({ CHAT_TASK_ACT_TOOLS, CHAT_TASK_READ_TOOLS, ASSIST_TOOLS })) {
      expect(() => assertToolCap(l.length, name)).not.toThrow();
      expect(new Set(l).size, name).toBe(l.length);
      expect(() => assertToolCap(l.length + 1, name)).toThrow(/exceed the cap of 16/);
    }
    expect(TASK_BUDGET).toEqual({ steps: 18, usd: 0.1, minutes: 6, toolCallsPerStep: 8, answerBy: 6 });
  });
});

describe("a task's segments", () => {
  it("a why line with a number no result holds is kept as an ungrounded row, and the run still answers", async () => {
    const rt = runtime(executor());
    const { h, row } = await start(rt, "zz check the claim Lena made");
    expect(row.status).toBe("done");
    const rows = (await rt.store.steps(h.runId)).filter((s) => s.kind === "verify" && typeof (s.result as { narration?: unknown } | null)?.narration === "string");
    expect(rows.map((r) => r.result)).toEqual([{ narration: "Checking the $9,999.00 expense Lena filed.", grounded: false }]);
    await rt.idle();
  });

  it("a woken segment answers by its own sixth step: the answer-now notice comes at its fifth", async () => {
    const fake = executor();
    const rt = runtime(fake);
    const { h, row } = await start(rt, "zz sort out the long one");
    expect(row).toMatchObject({ status: "waiting", stepsUsed: 2 });
    fake.settleProposal(fake.proposals[0]!.id, true);
    expect(await rt.wakeTask(h.runId, { requeues: 0, notice })).toBe("requeued");
    const done = await rt.settled(h.runId);
    expect(done).toMatchObject({ status: "done", stepsUsed: 8, summary: "I read five records after the decision; nothing else is left." });
    const steps = await rt.store.steps(h.runId);
    const seg2 = steps.slice(steps.findIndex((s) => s.stage === "terminal") + 1);
    const models = seg2.filter((s) => s.kind === "model_call").map((s) => s.n);
    const answerNow = seg2.find((s) => s.kind === "notice" && (s.result as { attrs?: { code?: string } }).attrs?.code === "ANSWER_NOW")!;
    expect(answerNow).toBeTruthy();
    // Five model steps in the woken segment come before the notice; the sixth answers.
    expect(models.filter((m) => m < answerNow.n)).toHaveLength(5);
    expect(models).toHaveLength(6);
    await rt.idle();
  });

  it("a woken segment's re-read after a repair runs again: a decision invalidates what the segment before read", async () => {
    expense.status = "pending";
    expense.reads = 0;
    const fake = executor();
    const rt = runtime(fake);
    const { h, row } = await start(rt, "zz sort out the reread one", [...TOOLS, "expenses.get"]);
    expect(row.status).toBe("waiting");
    expect(expense.reads).toBe(1);
    fake.settleProposal(fake.proposals[0]!.id, true);
    expense.status = "approved";
    expect(await rt.wakeTask(h.runId, { requeues: 0, notice })).toBe("requeued");
    expect(await rt.settled(h.runId)).toMatchObject({ status: "done", summary: "The expense is approved now; nothing else is left." });
    const steps = await rt.store.steps(h.runId);
    const seg2 = steps.slice(steps.findIndex((s) => s.stage === "terminal") + 1);
    expect(seg2.some((s) => s.kind === "notice" && (s.result as { notice?: string }).notice === "repair")).toBe(true);
    // The same call and arguments as segment 1, run again: never served from the pre-decision result.
    expect(expense.reads).toBe(2);
    const reread = seg2.find((s) => s.kind === "tool_call" && s.toolName === "expenses__get")!;
    expect(JSON.stringify(reread.result)).not.toContain("_weft_served");
    expect(JSON.stringify(reread.result)).toContain("approved");
    await rt.idle();
  });

  it("a task the cumulative live cap refuses stops with its own words, never the day's limit (it does not clear tomorrow)", async () => {
    const live = { ...scriptedProvider({ scriptsDir: dataDir, scripts: SCRIPTS }), live: true };
    const rt = runtime(executor(), live, createSpendLedger({ dir: join(dataDir, "spend"), caps: { liveUsd: 0.000_1 } }));
    const { h, row } = await start(rt, "zz sort out the costly one");
    expect(row).toMatchObject({ status: "escalated", terminalReason: "BUDGET_EXCEEDED", summary: "Stopped by the live spend cap." });
    const term = (await rt.store.steps(h.runId)).filter((s) => s.stage === "terminal").at(-1)!;
    expect(term.result).toMatchObject({ stop: "live" });
    await rt.idle();
  });

  it("the run cap is one $0.10 across segments: spend from the first segment counts on the wake", async () => {
    const fake = executor();
    // A provider that counts as live, so the run cap is checked (the scripted words, with Luna's prices).
    const live = { ...scriptedProvider({ scriptsDir: dataDir, scripts: SCRIPTS }), live: true };
    const rt = runtime(fake, live);
    const { h, row } = await start(rt, "zz sort out the costly one");
    expect(row.status).toBe("waiting");
    const first = row.costUsdMicros;
    expect(first).toBeGreaterThan(0);
    // The first segment and what came after it used nearly the whole cap; the next step's reservation does not fit.
    await rt.store.updateRun(h.runId, { costUsdMicros: 99_000 });
    fake.settleProposal(fake.proposals[0]!.id, true);
    expect(await rt.wakeTask(h.runId, { requeues: 0, notice })).toBe("requeued");
    const after = await rt.settled(h.runId);
    expect(after).toMatchObject({ status: "escalated", terminalReason: "BUDGET_EXCEEDED", summary: "Stopped before the per-run spend cap." });
    expect(after.stepsUsed).toBe(row.stepsUsed);
    await rt.idle();
  });
});
