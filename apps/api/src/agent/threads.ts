// Conversation threads for the Agent page, the side panel and the pointer (packages/contracts/src/ext/agent-page.ts;
// harness 6.2 for the taint rule).
// apps/api reads every table it needs: who a run acted for (exec_runs for a live run, agent_runs for the seeded
// history), its taint (run_taint, the executor's truth, and the agent_runs mirror), its question (the chat pack's
// <request> block in its context step) and its final answer (agent_runs.summary). The brain only bounds and renders
// what earlierTurns returns (packages/agent/src/threads.ts).
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { agentRuns, execRuns, proposals, runSteps, runTaint, type Db } from "@weft/db";
import { answerForThread, questionOfPack, type EarlierTurn } from "@weft/agent";
import { untrustedFlagging } from "@weft/executor";
import { filedLine, THREAD_PRIOR_TURNS, type AskedFrom, type AskedVia } from "../../../../packages/contracts/src/ext/agent-page";
import { assistPageName, readsChoice } from "../../../../packages/contracts/src/ext/assist";

/** Ids of the runs that acted for `principalId`: a live run records its person on the executor's run row, a seeded
 * history run on the agent run row. */
export async function runsActingFor(db: Db, companyId: string, principalId: string): Promise<Set<string>> {
  const live = await db.select({ id: execRuns.id }).from(execRuns).where(and(eq(execRuns.companyId, companyId), eq(execRuns.onBehalfOf, principalId)));
  const seeded = await db.select({ id: agentRuns.id }).from(agentRuns).where(and(eq(agentRuns.companyId, companyId), eq(agentRuns.onBehalfOf, principalId)));
  return new Set([...live, ...seeded].map((x) => x.id));
}

/** The person each run acted for (exec_runs first, then the agent run row), by run id. */
async function peopleOf(db: Db, rows: { id: string; onBehalfOf: string | null }[]): Promise<Map<string, string | null>> {
  const out = new Map(rows.map((r) => [r.id, r.onBehalfOf] as [string, string | null]));
  if (rows.length === 0) return out;
  for (const e of await db.select({ id: execRuns.id, onBehalfOf: execRuns.onBehalfOf }).from(execRuns).where(inArray(execRuns.id, rows.map((r) => r.id)))) {
    if (e.onBehalfOf) out.set(e.id, e.onBehalfOf);
  }
  return out;
}

/** Whether a run in this thread acted for someone other than `principalId` (a thread is one person's conversation). */
export async function threadBelongsToSomeoneElse(db: Db, companyId: string, threadId: string, principalId: string): Promise<boolean> {
  const rows = await db.select({ id: agentRuns.id, onBehalfOf: agentRuns.onBehalfOf }).from(agentRuns).where(and(eq(agentRuns.companyId, companyId), eq(agentRuns.threadId, threadId)));
  const people = await peopleOf(db, rows);
  return [...people.values()].some((p) => p !== principalId);
}

const PAGE_MARKERS: [string, AskedFrom][] = [["\npage: employee portal", "portal"], ["\npage: Tagged in a company chat thread", "mention"]];
const PAGE_LINE = "\npage: ";
const FIRST_BLOCK = "\n<";

/** A run's stored `asked` (runtime writeContext): where and how the person asked, and on which page. */
function askedViaOf(raw: string | null): AskedVia | null {
  if (typeof raw !== "string") return null;
  try {
    const a = JSON.parse(raw) as { source?: unknown; spoken?: unknown; route?: unknown };
    const route = typeof a.route === "string" && a.route.startsWith("/app") ? a.route : null;
    return { source: a.source === "cursor" || a.source === "panel" ? a.source : null, spoken: a.spoken === true, route, page: route ? assistPageName(route) : null };
  } catch { return null; }
}

export interface RunQuestion { question: string | null; askedFrom: AskedFrom; asked: AskedVia | null }

/**
 * The question and where it was asked for each chat run, from its context step: SQLite cuts the <request> block out
 * of the stored pack, so a list of runs reads a few hundred characters each instead of whole packs. A run with no
 * stored pack gets a null question. The portal and mention markers count only as the pack's own page line: the first
 * "page:" line, in the head before the first block, so text inside a screen map or an earlier turn never moves a run.
 */
export async function questionsOf(db: Db, runs: { id: string; cacheKey: string }[]): Promise<Map<string, RunQuestion>> {
  const out = new Map<string, RunQuestion>();
  for (const r of runs) out.set(r.id, { question: null, askedFrom: r.cacheKey.split(":")[2] === "routine_draft" ? "routine_draft" : "agent", asked: null });
  if (runs.length === 0) return out;
  const text = sql`json_extract(${runSteps.resultJson}, '$.text')`;
  const marker = (m: string) => sql<number>`CASE WHEN instr(${text}, ${m}) > 0 AND instr(${text}, ${m}) = instr(${text}, ${PAGE_LINE}) AND (instr(${text}, ${FIRST_BLOCK}) = 0 OR instr(${text}, ${m}) < instr(${text}, ${FIRST_BLOCK})) THEN 1 ELSE 0 END`;
  const rows = await db.select({
    runId: runSteps.runId, n: runSteps.n,
    request: sql<string | null>`CASE WHEN instr(${text}, '<request>') > 0 THEN substr(${text}, instr(${text}, '<request>'), instr(${text}, '</request>') - instr(${text}, '<request>') + 10) END`,
    // An assist run stores the request as written beside its pack (its screen map sits in the pack); it wins.
    raw: sql<string | null>`json_extract(${runSteps.resultJson}, '$.request')`,
    asked: sql<string | null>`json_extract(${runSteps.resultJson}, '$.asked')`,
    portal: marker(PAGE_MARKERS[0]![0]),
    mention: marker(PAGE_MARKERS[1]![0]),
  }).from(runSteps).where(and(inArray(runSteps.runId, runs.map((r) => r.id)), eq(runSteps.kind, "context"))).orderBy(asc(runSteps.runId), asc(runSteps.n));
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.runId) || (r.request === null && typeof r.raw !== "string")) continue;
    seen.add(r.runId);
    const cur = out.get(r.runId)!;
    const askedFrom: AskedFrom = cur.askedFrom === "routine_draft" ? "routine_draft" : Number(r.portal) > 0 ? "portal" : Number(r.mention) > 0 ? "mention" : "agent";
    out.set(r.runId, { question: typeof r.raw === "string" ? r.raw.trim() || null : questionOfPack(r.request), askedFrom, asked: askedViaOf(r.asked) });
  }
  return out;
}

/** A run whose number sorts after another's ("run_10000" after "run_9999"), for runs created at the same instant. */
const byCreation = (a: { createdAt: string; id: string }, b: { createdAt: string; id: string }) =>
  a.createdAt.localeCompare(b.createdAt) || a.id.length - b.id.length || a.id.localeCompare(b.id);

/** The statuses of a turn a follow-up reads: finished with an answer, or waiting on the approval cards it filed. */
const TURN_STATUSES = new Set(["done", "waiting"]);

/**
 * ChatContextSource.earlier: the turns of `threadId` before `runId` that a follow-up may read, oldest first, from the
 * pointer and the panel alike (assist runs are chat runs asked from the app). A turn qualifies only when its run acted
 * for the same person, has an answer and ended done or waits on approval, and is untainted in both run_taint and the
 * mirror. A tainted turn contributes nothing: neither its question nor its answer (its taint reaches the follow-up
 * through the executor instead). Only the question and the final answer are read, never a tool result; a turn that
 * waits on approval adds code's own line naming the cards it filed (their headlines), so "why did you propose that?"
 * has its subject. The runtime bounds them to THREAD_PRIOR_TURNS turns and THREAD_PRIOR_CHARS characters. While
 * untrusted-content flagging is archived (the default) no turn is left out for taint.
 */
export async function earlierTurns(db: Db, input: { companyId: string; runId: string; threadId: string }): Promise<EarlierTurn[]> {
  const [me] = await db.select({ onBehalfOf: execRuns.onBehalfOf }).from(execRuns).where(eq(execRuns.id, input.runId)).limit(1);
  const [current] = await db.select({ id: agentRuns.id, createdAt: agentRuns.createdAt, onBehalfOf: agentRuns.onBehalfOf }).from(agentRuns).where(eq(agentRuns.id, input.runId)).limit(1);
  const person = me?.onBehalfOf ?? current?.onBehalfOf ?? null;
  if (!person) return [];
  const rows = (await db.select({
    id: agentRuns.id, createdAt: agentRuns.createdAt, status: agentRuns.status, summary: agentRuns.summary, tainted: agentRuns.tainted,
    onBehalfOf: agentRuns.onBehalfOf, trigger: agentRuns.trigger, cacheKey: agentRuns.cacheKey, terminalReason: agentRuns.terminalReason,
  }).from(agentRuns).where(and(eq(agentRuns.companyId, input.companyId), eq(agentRuns.threadId, input.threadId)))).filter((r) => r.id !== input.runId).sort(byCreation);
  const before = current ? rows.filter((r) => byCreation(r, { id: current.id, createdAt: current.createdAt }) < 0) : rows;
  const people = await peopleOf(db, before);
  // A tainted turn is left out only while untrusted-content flagging is on (archived: off, every turn counts).
  const flagging = await untrustedFlagging(db);
  const taint = before.length && flagging
    ? new Set((await db.select({ runId: runTaint.runId }).from(runTaint).where(and(inArray(runTaint.runId, before.map((r) => r.id)), eq(runTaint.tainted, true)))).map((t) => t.runId))
    : new Set<string>();
  // An assist run that handed off is not a turn of its own: the chat run it started carries the request and answers it.
  const eligible = before.filter((r) => r.trigger === "chat" && TURN_STATUSES.has(r.status) && r.terminalReason !== "HANDED_OFF" && !(flagging && r.tainted) && !taint.has(r.id) && people.get(r.id) === person && answerForThread(r.summary))
    .slice(-THREAD_PRIOR_TURNS * 2);
  const questions = await questionsOf(db, eligible);
  const waiting = eligible.filter((r) => r.status === "waiting").map((r) => r.id);
  const filed = new Map<string, string[]>();
  if (waiting.length) {
    const rows = await db.select({ runId: proposals.proposerRunId, headline: proposals.headline, createdAt: proposals.createdAt, id: proposals.id }).from(proposals)
      .where(and(eq(proposals.companyId, input.companyId), inArray(proposals.proposerRunId, waiting)));
    for (const p of rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))) {
      if (p.runId) filed.set(p.runId, [...(filed.get(p.runId) ?? []), p.headline]);
    }
  }
  return eligible.flatMap((r) => {
    const q = questions.get(r.id);
    if (!q?.question || q.askedFrom !== "agent") return [];
    const line = filedLine(filed.get(r.id) ?? []);
    return [{ question: q.question, answer: answerForThread(r.summary), ...(line ? { filed: line } : {}) }];
  });
}

/**
 * The same person's last request in `threadId` (any chat run of theirs, whatever it read) that was not itself a choice,
 * for code that reads the request a choice continues before its run opens: a choice keeps that request's show tier, so
 * a second pick after a first ("Show me Lena's paycheck", Lena, then the pay run) still carries the request's tier.
 */
export async function lastQuestionInThread(db: Db, input: { companyId: string; threadId: string; principalId: string }): Promise<string | null> {
  const rows = (await db.select({ id: agentRuns.id, createdAt: agentRuns.createdAt, onBehalfOf: agentRuns.onBehalfOf, trigger: agentRuns.trigger, cacheKey: agentRuns.cacheKey })
    .from(agentRuns).where(and(eq(agentRuns.companyId, input.companyId), eq(agentRuns.threadId, input.threadId)))).filter((r) => r.trigger === "chat").sort(byCreation);
  const people = await peopleOf(db, rows);
  const mine = rows.filter((r) => people.get(r.id) === input.principalId);
  if (!mine.length) return null;
  const questions = await questionsOf(db, mine);
  for (const r of [...mine].reverse()) {
    const q = questions.get(r.id);
    if (!q?.question || q.askedFrom !== "agent") return null;
    if (!readsChoice(q.question)) return q.question;
  }
  return null;
}

/** Proposals the runs of `threadId` filed that still wait for a decision (a spoken approve or deny is refused while there are any). */
export async function openProposalsInThread(db: Db, input: { companyId: string; threadId: string }): Promise<string[]> {
  const runs = await db.select({ id: agentRuns.id }).from(agentRuns).where(and(eq(agentRuns.companyId, input.companyId), eq(agentRuns.threadId, input.threadId)));
  if (!runs.length) return [];
  const open = await db.select({ id: proposals.id }).from(proposals)
    .where(and(eq(proposals.companyId, input.companyId), eq(proposals.status, "pending"), inArray(proposals.proposerRunId, runs.map((r) => r.id))));
  return open.map((p) => p.id);
}

/**
 * ChatContextSource.lastRequest: the same person's last question in `threadId` before `runId`, whatever that turn read.
 * The question is the stored request (the person's words, or code's restatement of them for a handoff), never a tool
 * result or an answer, so a tainted turn still gives it; earlierTurns keeps that turn's answer out.
 */
export async function lastRequest(db: Db, input: { companyId: string; runId: string; threadId: string }): Promise<string | null> {
  const [me] = await db.select({ onBehalfOf: execRuns.onBehalfOf }).from(execRuns).where(eq(execRuns.id, input.runId)).limit(1);
  const [current] = await db.select({ id: agentRuns.id, createdAt: agentRuns.createdAt, onBehalfOf: agentRuns.onBehalfOf }).from(agentRuns).where(eq(agentRuns.id, input.runId)).limit(1);
  const person = me?.onBehalfOf ?? current?.onBehalfOf ?? null;
  if (!person) return null;
  const rows = (await db.select({ id: agentRuns.id, createdAt: agentRuns.createdAt, onBehalfOf: agentRuns.onBehalfOf, trigger: agentRuns.trigger, cacheKey: agentRuns.cacheKey })
    .from(agentRuns).where(and(eq(agentRuns.companyId, input.companyId), eq(agentRuns.threadId, input.threadId)))).filter((r) => r.id !== input.runId).sort(byCreation);
  const before = (current ? rows.filter((r) => byCreation(r, { id: current.id, createdAt: current.createdAt }) < 0) : rows).filter((r) => r.trigger === "chat");
  const people = await peopleOf(db, before);
  const last = before.filter((r) => people.get(r.id) === person).at(-1);
  if (!last) return null;
  const q = (await questionsOf(db, [last])).get(last.id);
  return q?.askedFrom === "agent" ? q.question : null;
}
