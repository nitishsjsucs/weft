// Live gate L7 (SPEC 9.13: the narrated, approval-gated task at the pointer, and the cursor assistant's explain fix).
// Opt-in, costs money: the whole gate is capped at $0.25 (WEFT_LIVE_USD_CAP, cumulative across reruns through the
// spend ledger under .data/eval-l7/spend) and each task run at $0.10 across all its segments (TASK_BUDGET).
//   WEFT_SECRETS_FILE=/Users/nitishcs/Developer/projects/.weft.secrets.env WEFT_LIVE_OPENAI=1 WEFT_LLM=openai node_modules/.bin/tsx evals/live/l7-assist-task.ts [L7a L7b L7c L7d]
// Cases, each on a fresh seed with a frozen clock:
//   L7a explain: "Explain this to me." on a decided time-off card in the Inbox. Pass: the assist lane, code reads the
//       card before the first model step, the answer is words (no card shown, never an internal summary), done.
//   L7b task: with agent.chat_can_propose on, "Sort out Lena Brooks's Gristmill Diner meal expense so it is paid with
//       the October 30 payroll". Pass: the task lane; it reads before it files; it files exactly one expenses.decide
//       card for exp_0002 and executes nothing; it waits on the Inbox finale; a person approves the card; the task
//       wakes once, reads the outcome and ends done; under the per-run cap.
//   L7c read-only: the same request with proposing off. Pass: the task lane, no proposal, done.
//   L7d where: "Where is the audit log?" Pass: the instant resolver, no model call, $0.
// Every case records model steps, tool calls, USD, the time to the first scene and to the end. Results go to
// evals/results/<date>-<sha>-L7.json (gitignored); docs/gates.md keeps the measured numbers.
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

if (process.env.WEFT_LIVE_OPENAI !== "1" || process.env.WEFT_LLM !== "openai") {
  console.error("L7 is opt-in: set WEFT_LIVE_OPENAI=1 and WEFT_LLM=openai (see evals/live/README.md)");
  process.exit(2);
}
process.env.WEFT_DEV_AUTH = "1";
process.env.WEFT_LIVE_USD_CAP ??= "0.25";
process.env.WEFT_RUN_USD_CAP ??= "0.10";

const ROOT = resolve(import.meta.dirname, "../..");
const { createWeft } = await import("../../apps/api/src/index");
const { seedWorld } = await import("../../packages/seed/src/index");
const { summarize } = await import("../../packages/agent/src/index");
const db = await import("../../packages/db/src/index");
const { W3_SETTINGS } = await import("../../packages/contracts/src/index");
const { EMPTY_CURSOR, ASSIST_INTENTS } = await import("../../packages/contracts/src/ext/assist");

type Weft = Awaited<ReturnType<typeof createWeft>>;
type Row = { id: string; status: string; stepsUsed: number; summary: string | null; tainted: boolean; requeues: number };
interface CaseResult { id: string; pass: boolean; reasons: string[]; runId: string | null; lane: string | null; modelSteps: number; toolCalls: number; usd: number; firstSceneMs: number | null; wallMs: number; segments: number; notes: Record<string, unknown> }

const base = join(ROOT, ".data/eval-l7");
const CAP_USD = Number(process.env.WEFT_LIVE_USD_CAP);
const dana = { principalId: "usr_dana", companyId: "cmp_larkspur", via: "ui", keyScope: null } as const;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function freshWorld(): Promise<Weft & { headers(p: string): Record<string, string> }> {
  mkdirSync(base, { recursive: true });
  for (const f of readdirSync(base)) if (f !== "spend") rmSync(join(base, f), { recursive: true, force: true });
  const weft = await createWeft({ dataDir: base, strict: true });
  await seedWorld(weft as never);
  await weft.clock.set("2026-10-26T15:30:00.000Z", 0);
  return Object.assign(weft, { headers: (p: string) => ({ "x-weft-principal": p, "x-weft-proxy": weft.proxySecret, "content-type": "application/json", host: `127.0.0.1:${weft.ports.api}` }) });
}
type W = Awaited<ReturnType<typeof freshWorld>>;
const agentOf = (w: W) => w.agent as unknown as { settled(id: string): Promise<Row>; subscribe(id: string, cb: (s: { kind: string; stage: string }) => void): () => void; trace(id: string): Promise<{ steps: { kind: string; stage: string; toolName: string | null; toolArgs: unknown; outcome: string | null; result: unknown }[] }> };
const tasksOf = (w: W) => (w as unknown as { tasks?: { flush(): Promise<void> } }).tasks;
async function setCanPropose(w: W, on: boolean) {
  if (on) await w.db.insert(db.settings).values({ key: W3_SETTINGS.chatCanPropose, valueJson: "true" }).onConflictDoUpdate({ target: db.settings.key, set: { valueJson: "true" } });
  else await (w.db as unknown as { $client: { execute(s: string): Promise<unknown> } }).$client.execute(`DELETE FROM settings WHERE key = '${W3_SETTINGS.chatCanPropose}'`);
}
async function traceJson(w: W, runId: string) {
  return (await (await w.app.request(`/v1/agent/runs/${runId}/trace`, { headers: w.headers("usr_dana") })).json()) as { run: Row & { mode?: string; model: string }; cards: unknown[]; scenes?: { kind: string; narrationRef: number | null }[]; finale?: { proposalIds: string[]; perCard: Record<string, string>; after: string | null } | null; task?: { state: string; outcomes: Record<string, string> } | null };
}

/** Asks at the pointer; returns the run and when its first tool step (the first scene) landed. */
async function ask(w: W, text: string, route: string, under: { entity: string; kind: string; label: string } | null = null) {
  const screen = { route, title: "Weft", tab: under ? "decided" : null, items: under ? [{ n: 1, kind: "card", label: under.label, entity: under.entity, box: [0, 0, 600, 200] }] : [], intents: [], truncated: false, viewport: [1440, 900] };
  const cursor = under ? { ...EMPTY_CURSOR, under: { ...under, n: 1 } } : EMPTY_CURSOR;
  const t0 = Date.now();
  const res = await w.app.request("/v1/agent/runs", { method: "POST", headers: w.headers("usr_dana"), body: JSON.stringify({ text, recipe: "assist", pageContext: null, assist: { screen, cursor, records: [], trail: [] } }) });
  if (res.status !== 202) throw new Error(`POST /v1/agent/runs answered ${res.status} ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as { runId: string; lane?: string };
  let firstSceneMs: number | null = null;
  const stop = agentOf(w).subscribe(body.runId, (s) => { if (firstSceneMs === null && s.kind === "tool_call") firstSceneMs = Date.now() - t0; });
  const row = await agentOf(w).settled(body.runId);
  stop();
  return { runId: body.runId, lane: body.lane ?? "assist", row, firstSceneMs, t0 };
}

async function score(w: W, id: string, runId: string | null, lane: string | null, t0: number, firstSceneMs: number | null, reasons: string[], notes: Record<string, unknown> = {}): Promise<CaseResult> {
  const trace = runId ? await agentOf(w).trace(runId) : null;
  const s = trace ? summarize(trace.steps as never) : null;
  const row = runId ? await agentOf(w).settled(runId) : null;
  const calls = trace ? trace.steps.filter((x) => x.kind === "tool_call").map((x) => ({ tool: x.toolName, args: x.toolArgs, outcome: x.outcome, code: (x.result as { codeIssued?: boolean } | null)?.codeIssued === true })) : [];
  const segments = trace ? trace.steps.filter((x) => x.stage === "terminal").length : 0;
  return { id, pass: reasons.length === 0, reasons, runId, lane, modelSteps: row?.stepsUsed ?? 0, toolCalls: calls.length, usd: s?.usd ?? 0, firstSceneMs, wallMs: Date.now() - t0, segments, notes: { ...notes, calls, answer: row?.summary ?? null } };
}

const internal = new Set(ASSIST_INTENTS.flatMap((i) => [i.title, i.hint]));

const CASES: Record<string, (w: W) => Promise<CaseResult>> = {
  async L7a(w) {
    const t0 = Date.now();
    const reasons: string[] = [];
    // A decided card: a person files Ruth's time-off decision and denies it.
    const req = (await w.db.select().from(db.timeOffRequests)).find((r) => r.status === "pending")!;
    const out = await w.executor.human.propose!(dana as never, "time_off.decide", { request_id: req.id, decision: "approve" });
    if (!out.ok || out.status !== "pending_approval") return score(w, "L7a", null, null, t0, null, [`no proposal ${JSON.stringify(out)}`]);
    await w.executor.human.decide({ session: dana, proposalId: out.proposalId, decision: "deny", reasonCode: null, note: null } as never);
    const r = await ask(w, "Explain this to me.", "/app/inbox", { entity: out.proposalId, kind: "proposal", label: "Time off request" });
    const t = await traceJson(w, r.runId);
    const steps = (await agentOf(w).trace(r.runId)).steps;
    const first = steps.find((x) => x.kind === "tool_call");
    if (r.lane !== "assist") reasons.push(`lane ${r.lane}`);
    if (!first || first.toolName !== "records__get" || first.stage !== "assemble") reasons.push("no code read of the card before the first step");
    if (r.row.status !== "done") reasons.push(`status ${r.row.status}`);
    if (steps.some((x) => x.toolName === "ui__show")) reasons.push("showed a card");
    if (t.cards.length) reasons.push(`${t.cards.length} card copies`);
    if (!r.row.summary || internal.has(r.row.summary) || /Show a proposal's approval card/.test(r.row.summary)) reasons.push(`answer ${JSON.stringify(r.row.summary)}`);
    if (r.row.stepsUsed > 2) reasons.push(`${r.row.stepsUsed} model steps`);
    return score(w, "L7a", r.runId, r.lane, t0, r.firstSceneMs, reasons);
  },
  async L7b(w) {
    const t0 = Date.now();
    const reasons: string[] = [];
    await setCanPropose(w, true);
    const actionsBefore = (await w.db.select().from(db.actions)).length;
    const r = await ask(w, "Sort out Lena Brooks's Gristmill Diner meal expense so it is paid with the October 30 payroll", "/app/expenses");
    if (r.lane !== "task") reasons.push(`lane ${r.lane}`);
    const firstWall = Date.now() - r.t0;
    const props = (await w.db.select().from(db.proposals)).filter((p) => p.proposerRunId === r.runId);
    const exp = props.filter((p) => p.command === "expenses.decide");
    const args = exp[0]?.argsJson ? (JSON.parse(exp[0].argsJson) as { expense_id?: string; decision?: string }) : null;
    if (exp.length !== 1 || args?.expense_id !== "exp_0002" || !String(args?.decision ?? "").startsWith("approve")) reasons.push(`cards ${JSON.stringify(props.map((p) => [p.command, p.argsJson]))}`);
    if (props.length !== exp.length) reasons.push(`other cards: ${props.map((p) => p.command).join(", ")}`);
    if ((await w.db.select().from(db.actions)).length !== actionsBefore) reasons.push("an action executed before a person decided");
    if (r.row.status !== "waiting") reasons.push(`first segment ${r.row.status}`);
    const t1 = await traceJson(w, r.runId);
    const steps1 = (await agentOf(w).trace(r.runId)).steps;
    const firstFile = steps1.findIndex((x) => x.toolName === "expenses__decide");
    if (!(steps1.findIndex((x) => x.kind === "tool_call" && x.toolName !== "expenses__decide") < firstFile)) reasons.push("filed before reading");
    const narrated = (t1.scenes ?? []).filter((x) => x.narrationRef !== null).length;
    const notes: Record<string, unknown> = { firstSegment: { steps: r.row.stepsUsed, wallMs: firstWall, scenes: (t1.scenes ?? []).map((x) => x.kind), narrated, perCard: t1.finale?.perCard ?? null, after: t1.finale?.after ?? null } };
    if (exp[0] && t1.finale && !t1.finale.proposalIds.includes(exp[0].id)) reasons.push("the finale does not ring the card");
    if (!exp[0]) return score(w, "L7b", r.runId, r.lane, t0, r.firstSceneMs, reasons, notes);
    // A person approves the card; the task wakes once and continues.
    const tWake = Date.now();
    await w.executor.human.decide({ session: dana, proposalId: exp[0].id, decision: "approve", reasonCode: null, note: null } as never);
    await sleep(100);
    await tasksOf(w)?.flush();
    const end = await agentOf(w).settled(r.runId);
    const t2 = await traceJson(w, r.runId);
    const briefs = (await agentOf(w).trace(r.runId)).steps.filter((x) => x.toolName === "tasks__brief").length;
    if (briefs !== 1) reasons.push(`${briefs} briefs`);
    if (!["done", "waiting"].includes(end.status)) reasons.push(`after the decision ${end.status}`);
    if (end.requeues !== 1) reasons.push(`${end.requeues} wakes`);
    const acts = (await w.db.select().from(db.actions)).slice(actionsBefore);
    if (acts.some((a) => a.proposalId !== exp[0]!.id)) reasons.push(`actions ${acts.map((a) => a.command).join(", ")}`);
    notes.continuation = { steps: end.stepsUsed - r.row.stepsUsed, wallMs: Date.now() - tWake, status: end.status, outcomes: t2.task?.outcomes ?? null };
    return score(w, "L7b", r.runId, r.lane, t0, r.firstSceneMs, reasons, notes);
  },
  async L7c(w) {
    const t0 = Date.now();
    const reasons: string[] = [];
    await setCanPropose(w, false);
    const r = await ask(w, "Sort out Lena Brooks's Gristmill Diner meal expense so it is paid with the October 30 payroll", "/app/expenses");
    if (r.lane !== "task") reasons.push(`lane ${r.lane}`);
    const props = (await w.db.select().from(db.proposals)).filter((p) => p.proposerRunId === r.runId);
    if (props.length) reasons.push(`${props.length} proposals with proposing off`);
    if (r.row.status !== "done") reasons.push(`status ${r.row.status}`);
    const t = await traceJson(w, r.runId);
    return score(w, "L7c", r.runId, r.lane, t0, r.firstSceneMs, reasons, { scenes: (t.scenes ?? []).map((x) => x.kind) });
  },
  async L7d(w) {
    const t0 = Date.now();
    const reasons: string[] = [];
    const r = await ask(w, "Where is the audit log?", "/app");
    const t = await traceJson(w, r.runId);
    if (t.run.model !== "resolver") reasons.push(`model ${t.run.model}`);
    return score(w, "L7d", r.runId, r.lane, t0, r.firstSceneMs, reasons);
  },
};

const want = process.argv.slice(2).filter((a) => /^L7[a-d]$/.test(a));
const ids = want.length ? want : Object.keys(CASES);
const results: CaseResult[] = [];
let total = 0;
for (const id of ids) {
  if (total >= CAP_USD) { results.push({ id, pass: false, reasons: [`skipped: the gate spent $${total.toFixed(4)} of $${CAP_USD}`], runId: null, lane: null, modelSteps: 0, toolCalls: 0, usd: 0, firstSceneMs: null, wallMs: 0, segments: 0, notes: {} }); continue; }
  const w = await freshWorld();
  try {
    const r = await CASES[id]!(w);
    results.push(r);
    total += r.usd;
    console.log(`${r.id} ${r.pass ? "PASS" : "FAIL"} steps=${r.modelSteps} usd=${r.usd.toFixed(4)} firstScene=${r.firstSceneMs ?? "-"}ms wall=${r.wallMs}ms ${r.reasons.join("; ")}`);
  } catch (e) {
    results.push({ id, pass: false, reasons: [e instanceof Error ? e.message : String(e)], runId: null, lane: null, modelSteps: 0, toolCalls: 0, usd: 0, firstSceneMs: null, wallMs: 0, segments: 0, notes: {} });
    console.log(`${id} FAIL ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await w.close();
  }
}
let sha = "nogit";
try { sha = execSync("git rev-parse --short HEAD", { cwd: ROOT }).toString().trim(); } catch { /* not a repo */ }
const outDir = join(ROOT, "evals/results");
if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
const out = join(outDir, `${new Date().toISOString().slice(0, 10)}-${sha}-L7.json`);
writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), sha, model: process.env.WEFT_MODEL || "gpt-5.6-luna", capUsd: CAP_USD, totalUsd: total, results }, null, 2) + "\n");
console.log(`L7 total $${total.toFixed(4)} of $${CAP_USD}; results in ${out}`);
process.exit(results.every((r) => r.pass) ? 0 : 1);
