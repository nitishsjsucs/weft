// /v1 agent routes. Owner: t4-agent. Paths from packages/contracts/src/api.ts.
// Runs execute in the background: POST returns { runId } at once; the UI follows GET .../events (SSE) and falls back
// to polling GET .../trace every second. The trace adds the stage summary (timings, tokens, cache-hit ratio, USD) and
// the run's proposals from the executor's table.
import { Hono, type Context } from "hono";
import { z } from "zod";
import { and, desc, eq, inArray } from "drizzle-orm";
import { CHAT_TASK_READ_TOOLS, CHAT_TOOLS, Forbidden, idInMessage, NotFound, ReportResult, TASK_CODE_READS, Unauthorized, ValidationError, type ApprovalCardW3, type ExecutorBundle, type HumanSession, type Proposal, type RunStepRow } from "@weft/contracts";
import { agentRuns, execRuns, filings, notices, offboardingCases, payrollRuns, principals, proposals, routineRuns, routines, runArtifacts, taxAccounts, withWriteLock, workers, type Db } from "@weft/db";
import { answerForThread, answerSources, assistUntrustedSource, closingShow, codeSpoken, createRunStore, handoffPageLine, resolveAssist, spokenOf, summarize, type ChatContextSource, type WeftAgentRuntime } from "@weft/agent";
import { auditScopeFor, companyHeadcount, notCountedText, proposalVisible, ptDateOf, ptDateTimeOf, readScopeFor } from "@weft/core";
import { approvalCardOf, assistScreenKey, executorInternals, fileRunFiles, routedApprovers } from "@weft/executor";
import {
  anchorOn, answerShape, ASK_SOURCES, ASSIST_ANCHORS, ASSIST_COPY, AssistInput, assistKnownRecords, assistPageName, assistRecordIds, assistToolsFor, checkRoute, cleanAssistInput, fillSelectors,
  isShowTier, readsChoice, readsMore, readsShowRequest, readsVoiceDecision, SCREEN_LIMITS, splitRoute,
  type AssistClosing, type AssistHandoffLink, type AssistPlace, type AssistRunAccepted, type AssistTraceExtras, type ShowTier,
} from "../../../../packages/contracts/src/ext/assist";
import { RUN_LONG_POLL_MAX_S } from "../../../../packages/contracts/src/ext/cf-agent";
import { splitByDecider } from "../../../../packages/contracts/src/ext/fx-approvals";
import type { RunAdmission } from "../../../../packages/contracts/src/ext/cf-platform";
import { agentBrief, type AgentModeTraceExtras } from "../../../../packages/contracts/src/ext/agent-mode";
import { turnWork, type ChatTurnTraceExtras } from "../../../../packages/contracts/src/ext/chat-turn";
import { SPOKEN_PATH, type SpokenReply, type SpokenTraceExtras } from "../../../../packages/contracts/src/ext/spoken";
import type { Weft, WeftEnv } from "../http/context";
import { chooseChatTools, chooseTaskTools, readsTaskLane } from "../agent/chat-allowlist";
import { checkScene, filedProposals, needsReplyRun, taskCouldPropose, taskFinale, taskInfo, taskScenes, waitingTaskLine } from "../agent/tasks";
import { sceneFor, type SceneStep } from "../../../../packages/contracts/src/ext/present";
import { sse } from "../http/sse";
import { stubRoutes } from "../http/stub";
import { createMemoryRecall } from "../memory/recall";
import { viewerScope } from "../http/scope";
import { earlierTurns, lastQuestionInThread, lastRequest, openProposalsInThread, questionsOf, runsActingFor, threadBelongsToSomeoneElse } from "../agent/threads";
import { AGENT_RUN_TRIGGERS, isThreadId, THREAD_ID_RE, type AgentRunTriggerFilter, type ConversationRunRow } from "../../../../packages/contracts/src/ext/agent-page";
import { ARCHIVED_QUERY, cleanPersonTitle, THREAD_RENAME_MAX, type AgentRunListExtras } from "../../../../packages/contracts/src/ext/agent-threads";
import { archivedThreads, deletedThreads, pendingByRun, threadMetaFor, updateThread } from "../agent/thread-meta";

// Steps carry raw model call args, so the trace and the SSE stream go through the executor's redactor (harness 9).
// Route tests that pass a fake executor without a redactor get the value unchanged.
function redactSafe<T>(weft: Weft, v: T): T {
  const r = (weft.executor as { redact?: (s: string) => string }).redact;
  return typeof r === "function" ? (JSON.parse(r.call(weft.executor, JSON.stringify(v))) as T) : v;
}

// threadId (the Agent page, the side panel and the pointer): a conversation thread the client minted (`thr_` and 8 to
// 40 characters); null or omitted starts a single run, as MCP and every older caller do.
// recipe "assist" (the cursor assistant, ext/assist.ts): the body also carries the screen map, the cursor context, the
// page's records and the trail, validated here and capped at SCREEN_LIMITS.bodyBytes; any other recipe is chat.
// source and spoken (the conversation spec, additive): where the person asked and whether they spoke it.
const StartBody = z.object({
  text: z.string().min(1).max(4000), pageContext: z.string().max(400).nullable().optional(), threadId: z.string().regex(THREAD_ID_RE, "threadId is thr_ and 8 to 40 letters, digits, _ or -").nullable().optional(),
  recipe: z.enum(["chat", "assist"]).optional(), assist: AssistInput.optional(),
  source: z.enum(ASK_SOURCES).optional(), spoken: z.boolean().optional(),
});
/** A conversation id as the Agent page mints them: thr_ and 20 hex characters. */
function newThreadId(): string {
  const b = new Uint8Array(10);
  globalThis.crypto.getRandomValues(b);
  return `thr_${[...b].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
}
const TERMINAL = new Set(["waiting", "held", "done", "failed", "refused", "escalated", "expired", "cancelled"]);
const parse = <T>(s: string | null, d: T): T => { if (!s) return d; try { return JSON.parse(s) as T; } catch { return d; } };

type ProposalRow = typeof proposals.$inferSelect;
function toProposal(r: ProposalRow): Proposal {
  return {
    id: r.id, companyId: r.companyId, kind: r.kind as Proposal["kind"], command: r.command, args: parse(r.argsJson, null), argsHash: r.argsHash, subjectRef: r.subjectRef,
    subjectHash: r.subjectHash, risk: r.risk as Proposal["risk"], moneyCents: r.moneyCents, reversible: Boolean(r.reversible), headline: r.headline,
    diff: parse(r.diffJson, []), content: parse(r.contentJson, []), evidence: parse(r.evidenceJson, []), agentNote: r.agentNote, taintedBy: r.taintedBy,
    proposerRunId: r.proposerRunId, routineRunId: r.routineRunId, onBehalfOf: r.onBehalfOf, supersedes: r.supersedes, createdAt: r.createdAt, expiresAt: r.expiresAt,
    status: r.status as Proposal["status"], decidedBy: r.decidedBy, decidedAt: r.decidedAt, decisionCode: r.decisionCode, decisionNote: r.decisionNote,
    executedActionSeq: r.executedActionSeq,
  };
}

/**
 * The chat pack's deterministic company summary and open-loops board from DB rows (harness 7.2). The brain never reads
 * domain tables, so apps/api builds this and the integrator passes it as createAgentRuntime({ contextSource }).
 */
export type { RunAdmission };

export interface ChatContextDeps {
  /** The executor bundle, for the cursor assistant's handoff (a chat run for the same person, tainted when the assist run was). */
  executor?: Pick<ExecutorBundle, "runs" | "registry">;
  liveProvider?: () => boolean;
  /** The host's gates for the handoff's chat run; a refusal leaves the assist run to end with its own answer. */
  admitRun?: RunAdmission;
}

/**
 * The pack's lines about a domain the person cannot view: the open payroll drafts need payroll view and the open notices
 * tax view, as their Home and notices.list do, so a person without it is told the line is not shared with their role.
 * No person behind the run (null grants) keeps every line.
 */
const PACK_LINE_DOMAINS: readonly (readonly [prefix: string, domain: string])[] = [["open payroll drafts:", "payroll"], ["open notices:", "tax"]];
function notSharedLine(grants: Record<string, string> | null) {
  return (line: string): string => {
    const gate = PACK_LINE_DOMAINS.find(([prefix]) => line.startsWith(prefix));
    return gate && grants && (grants[gate[1]] ?? "none") === "none" ? `${gate[0]} not shared with your role` : line;
  };
}

export function createChatContextSource(db: Db, deps: ChatContextDeps = {}): ChatContextSource {
  return {
    async chat({ companyId, runId }) {
      const [run] = await db.select().from(execRuns).where(eq(execRuns.id, runId)).limit(1);
      const who = run?.onBehalfOf ? (await db.select().from(principals).where(eq(principals.id, run.onBehalfOf)).limit(1))[0] : undefined;
      // Headcount is the one definition (core people/headcount.ts): employees employed today, contractors and hires
      // who have not started named apart, so the pack gives the number Reports, Home and the digest give.
      const today = ptDateOf(run?.createdAt ?? new Date().toISOString());
      const h = await companyHeadcount(db, companyId, today);
      const notCounted = notCountedText(h);
      const drafts = await db.select().from(payrollRuns).where(and(eq(payrollRuns.companyId, companyId), eq(payrollRuns.status, "draft")));
      // The open-loops board reads only what this person's own Inbox shows them (proposalVisible, as GET /v1/proposals).
      const viewerScope = await auditScopeFor(db, companyId, run?.onBehalfOf ?? null);
      const open = (await db.select().from(proposals).where(and(eq(proposals.companyId, companyId), eq(proposals.status, "pending"))).orderBy(desc(proposals.createdAt)))
        .filter((p) => proposalVisible(viewerScope, p));
      const openNotices = await db.select({ id: notices.id, kind: notices.kind, respondBy: notices.respondBy }).from(notices).where(and(eq(notices.companyId, companyId), inArray(notices.status, ["new", "in_review", "proposed"])));
      // The approvals waiting on this person: the cards of their Inbox's Pending tab (no suggestions; counting those put
      // 10 here beside a list of 8) that they can decide, an approve grant on the card's domain or the time-off request's
      // routed approver (canDecideProposal, as Home counts them). The rest of the tab waits on someone else and is
      // counted apart, so "for you" never counts a card the person cannot approve. With no person, every card counts.
      const grants = who ? (JSON.parse(who.grantsJson) as Record<string, string>) : null;
      const cards = open.filter((p) => p.kind !== "suggestion");
      const routed = await routedApprovers(db, cards);
      const { mine: approvals, others: waitingOnOthers } = who ? splitByDecider({ id: who.id, grants }, cards, (p) => routed.get(p.id) ?? null) : { mine: cards, others: [] };
      const summary = [
        `headcount ${h.employees} employees on ${today} (${Object.entries(h.by_state).map(([k, v]) => `${k} ${v}`).join(", ") || "none"})${notCounted ? `; not counted: ${notCounted}` : ""}`,
        `open payroll drafts: ${drafts.map((d) => `${d.id} payday ${d.payday} approval deadline ${ptDateTimeOf(d.approvalDeadline)}`).join("; ") || "none"}`,
        `pending approvals for you: ${approvals.length}`,
        ...(waitingOnOthers.length ? [`pending approvals waiting on others: ${waitingOnOthers.length}`] : []),
        `open notices: ${openNotices.map((n) => `${n.id} ${n.kind}${n.respondBy ? ` respond by ${n.respondBy}` : ""}`).join("; ") || "none"}`,
      ].map(notSharedLine(grants)).join("\n");
      return {
        actingFor: who ? `${who.display} (${who.id}), role ${who.role ?? "none"}` : (run?.onBehalfOf ?? "the person in this chat"),
        grants: who ? (JSON.parse(who.grantsJson) as Record<string, string>) : {},
        companySummary: summary,
        // A suggestion says so on the board, so its rows and the approvals count above add up. Each row's owner is who
        // decides it, named as its approval card names its approver (the time-off request's routed approver, else who
        // holds approve on its domain), never the person or routine owner it was filed on behalf of.
        openLoops: await Promise.all(open.slice(0, 20).map(async (p) => ({ id: p.id, title: p.kind === "suggestion" ? `Suggestion: ${p.headline}` : p.headline,
          owner: (await approvalCardOf(db, p)).approverName ?? "people ops", due: p.expiresAt }))),
        waitingTask: await waitingTaskLine(db, { companyId, runId }).catch(() => null),
      };
    },
    async channels() { return ["#general", "#new-hires", "#payroll", "#people-ops"]; },
    recall: createMemoryRecall(db),   // wave 2 (w2-memory); "" until that track lands recall
    earlier: (input) => earlierTurns(db, input),   // the Agent page's conversation threads (agent/threads.ts)
    lastRequest: (input) => lastRequest(db, input),   // a cursor assistant choice continues the request before it
    // The cursor assistant's handoff: a narrated task (a chat run in mode task) for the person the assist run acted
    // for, with the task tools code picks for the question (proposals only when Chat can propose is on), the same
    // caps, in the same thread, tainted when the assist run was. It gains no power the person's own chat question would
    // not have; the executor's allowlist adds only the reads code dispatches itself (the brief, the cards it filed).
    ...(deps.executor ? { handoff: async (input, start) => {
      const [er] = await db.select({ onBehalfOf: execRuns.onBehalfOf, companyId: execRuns.companyId, surface: execRuns.surface }).from(execRuns).where(eq(execRuns.id, input.fromRunId)).limit(1);
      if (!er?.onBehalfOf) return null;
      // One more run: the same admission as a person's own POST /v1/agent/runs (on hosted, RL_RUN and the rows budget).
      if (deps.admitRun && !(await deps.admitRun({ kind: "assist_handoff", fromRunId: input.fromRunId }).catch(() => ({ ok: false as const })))?.ok) return null;
      // The chat run keeps the assist run's surface: an MCP run (the route takes assist only from the app, so this is
      // a second guard) stays an MCP run, which never gets the act list, as the same key's own chat question would not.
      const mcp = er.surface === "mcp";
      const session: HumanSession = { principalId: er.onBehalfOf, companyId: er.companyId, via: mcp ? "api_key" : "ui", keyScope: mcp ? "mcp" : null };
      // Act mode comes from code only: the person's words (chooseTaskTools reads them) or the resolver's change words
      // (a forced handoff with reason change). A model's ui.handoff reason never widens the task's power.
      // The page it was asked on picks the domain read when the question's words name none ("Which ones are unassigned?" on IT).
      const choice = await chooseTaskTools({ db, registry: deps.executor!.registry, liveProvider: deps.liveProvider?.() === true }, session, input.question, { change: input.forced === true && input.reason === "change", page: input.route ?? null });
      const allowlist = choice.allowlist ?? [...CHAT_TASK_READ_TOOLS];
      const handle = await deps.executor!.runs.openChatRun(session, { threadId: input.threadId, surface: mcp ? "mcp" : "human_ui", allowlist: withCodeReads(deps.executor!.registry, allowlist) });
      if (input.taintedBy) await executorInternals(deps.executor as ExecutorBundle)?.taintRun(handle.runId, `run:${input.fromRunId}`);
      await start(handle, choice.allowlist ?? null, { canPropose: choice.mode === "act" });
      return handle.runId;
    } } satisfies Pick<ChatContextSource, "handoff"> : {}),
  };
}

/**
 * A task run's executor allowlist: the tools the model is offered plus the reads code dispatches itself (the decision
 * brief, the cards a batch filed; contracts wave3.ts TASK_CODE_READS), each only when registered. The model is never
 * offered them (the loop dispatches only offered names), and the run's tool cap applies to what it is offered.
 */
function withCodeReads(registry: { get?: (n: string) => unknown } | undefined, allowlist: readonly string[]): string[] {
  return [...allowlist, ...TASK_CODE_READS.filter((n) => !allowlist.includes(n) && (!registry?.get || registry.get(n)))];
}

/** The person a run acted for: the executor's run row for a live run, the agent run row for the seeded history. */
async function actedFor(db: Db, runId: string): Promise<string | null> {
  const [er] = await db.select({ onBehalfOf: execRuns.onBehalfOf }).from(execRuns).where(eq(execRuns.id, runId)).limit(1);
  if (er?.onBehalfOf) return er.onBehalfOf;
  const [ar] = await db.select({ onBehalfOf: agentRuns.onBehalfOf }).from(agentRuns).where(eq(agentRuns.id, runId)).limit(1);
  return ar?.onBehalfOf ?? null;
}

/**
 * The "Take me there" chip for a place the resolver named in words (the conversation spec 3.4): a registry route and a
 * known anchor of it, rebuilt by code from the stored resolution, and none for the page the person asked on.
 */
function placeOf(raw: { route?: unknown; anchor?: unknown; label?: unknown } | undefined, askedOn: string | null, hosted: boolean): AssistPlace | null {
  if (!raw || typeof raw.route !== "string") return null;
  const r = checkRoute(raw.route, { hosted });
  if (!r.ok) return null;
  if (askedOn && splitRoute(askedOn).path === splitRoute(r.route).path && splitRoute(askedOn).query === splitRoute(r.route).query) return null;
  const anchor = typeof raw.anchor === "string" && anchorOn(raw.anchor, r.route, { hosted }) ? raw.anchor : null;
  return { label: ASSIST_COPY.takeMeThere, page: assistPageName(r.route, { hosted }), route: r.route, anchor, selectors: anchor ? fillSelectors(ASSIST_ANCHORS[anchor]?.selectors ?? [], {}) : [] };
}

/** The shape both thread minters give (newThreadId here and on the Agent page): hex only, so it spells no words. */
const MINTED_THREAD_RE = /^thr_[0-9a-f]{20}$/;

/**
 * Which of the ids a cursor assistant request names (assistRecordIds: record pages, threads, the selected paycheck)
 * exist in this company. Looked up by prefix, one query each, so a sender's words spelled as an id are found out. A
 * thread id is chosen by whoever starts its first run, so a thread counts only in the minted shape and only when every
 * run on it acted for `principalId` (the executor's ROUTE_REFS thr_ rule): another person's thread, or one named in
 * someone's words, is dropped like an unknown one.
 */
async function knownAssistRecords(db: Db, companyId: string, principalId: string, ids: readonly string[]): Promise<Set<string>> {
  const of = (p: string) => ids.filter((id) => id.startsWith(p));
  const found = new Set<string>();
  const add = (rows: { id: string | null }[]) => { for (const r of rows) if (r.id) found.add(r.id); };
  const look = async (p: string, q: (xs: string[]) => Promise<{ id: string | null }[]>) => { const xs = of(p); if (xs.length) add(await q(xs)); };
  await look("wrk_", (xs) => db.select({ id: workers.id }).from(workers).where(and(eq(workers.companyId, companyId), inArray(workers.id, xs))));
  await look("pay_", (xs) => db.select({ id: payrollRuns.id }).from(payrollRuns).where(and(eq(payrollRuns.companyId, companyId), inArray(payrollRuns.id, xs))));
  await look("run_", (xs) => db.select({ id: agentRuns.id }).from(agentRuns).where(and(eq(agentRuns.companyId, companyId), inArray(agentRuns.id, xs))));
  await look("rt_", (xs) => db.select({ id: routines.id }).from(routines).where(and(eq(routines.companyId, companyId), inArray(routines.id, xs))));
  await look("ofb_", (xs) => db.select({ id: offboardingCases.id }).from(offboardingCases).where(and(eq(offboardingCases.companyId, companyId), inArray(offboardingCases.id, xs))));
  // The narrated task's record links whose ids take letters (a routine run, a filing, a tax account).
  await look("rtr_", (xs) => db.select({ id: routineRuns.id }).from(routineRuns).innerJoin(routines, eq(routines.id, routineRuns.routineId)).where(and(eq(routines.companyId, companyId), inArray(routineRuns.id, xs))));
  await look("fil_", (xs) => db.select({ id: filings.id }).from(filings).innerJoin(taxAccounts, eq(taxAccounts.id, filings.taxAccountId)).where(and(eq(taxAccounts.companyId, companyId), inArray(filings.id, xs))));
  await look("txa_", (xs) => db.select({ id: taxAccounts.id }).from(taxAccounts).where(and(eq(taxAccounts.companyId, companyId), inArray(taxAccounts.id, xs))));
  await look("thr_", async (xs) => {
    const minted = xs.filter((x) => MINTED_THREAD_RE.test(x));
    if (!minted.length) return [];
    const rows = await db.select({ id: agentRuns.threadId, live: execRuns.onBehalfOf, seeded: agentRuns.onBehalfOf }).from(agentRuns)
      .leftJoin(execRuns, eq(execRuns.id, agentRuns.id)).where(and(eq(agentRuns.companyId, companyId), inArray(agentRuns.threadId, minted)));
    const shared = new Set(rows.filter((r) => (r.live ?? r.seeded) !== principalId).map((r) => r.id));
    return rows.filter((r) => !shared.has(r.id));
  });
  return found;
}

export function agentRoutes(weft: Weft): Hono<WeftEnv> {
  const r = new Hono<WeftEnv>();
  const store = createRunStore(weft.db);
  const runtime = weft.agent as Partial<WeftAgentRuntime>;
  const getRun = async (id: string, c?: Context<WeftEnv>) => {
    const run = await store.getRun(id);
    if (!run) throw new NotFound(`No agent run ${idInMessage(id)}`);
    if (c) { const mine = await ownRuns(c); if (mine && !mine.has(run.id)) throw new NotFound(`No agent run ${idInMessage(id)}`); }
    return run;
  };
  /**
   * The runs a narrowed person (a manager) may read: the ones that acted for her. Anyone else's chat, routine and
   * MCP runs carry their tool results (pay, leave, terminations) and summaries, so they are not hers to read. Null
   * for the People and payroll roles, who read every run.
   */
  const ownRuns = async (c: Context<WeftEnv>): Promise<Set<string> | null> => {
    const scope = await viewerScope(weft, c);
    if (!scope) return null;
    // A run records its person on the executor's run row; a run with no executor row, on the agent run row.
    return runsActingFor(weft.db, c.var.session?.companyId ?? "cmp_larkspur", scope.viewerId);
  };

  r.post("/v1/agent/runs", async (c) => {
    const session = c.get("session");
    if (!session) throw new Unauthorized();
    // No valid body is larger than an assist request, so a bigger one is refused before it is parsed.
    const raw = await c.req.text();
    if (new TextEncoder().encode(raw).length > SCREEN_LIMITS.bodyBytes) {
      return c.json({ _tag: "ValidationError", ok: false, message: `The body is at most ${SCREEN_LIMITS.bodyBytes} bytes` }, 413);
    }
    let json: unknown;
    try { json = JSON.parse(raw); } catch { throw new ValidationError("The body is JSON: { text, pageContext?, threadId?, recipe?, assist? }"); }
    const body = StartBody.parse(json);
    const asked = body.source !== undefined || body.spoken !== undefined ? { asked: { source: body.source ?? null, spoken: body.spoken === true } } : {};
    // A thread is one person's conversation: a follow-up into a thread whose runs acted for someone else is refused as
    // if the thread did not exist (its earlier turns would otherwise reach this person's context pack).
    if (body.threadId && await threadBelongsToSomeoneElse(weft.db, session.companyId, body.threadId, session.principalId)) throw new NotFound(`No conversation ${body.threadId}`);
    if (body.recipe === "assist") {
      // The cursor assistant: one run with the assist recipe's frozen tools (the chat reads and the presentation
      // tools), the request's screen map in the run workspace for the executor's checks, and taint when the request
      // carries text people typed (a selection, an untrusted label), as for any untrusted read. It is the app's own
      // assistant, so only a person signed in to the app starts one: an API key (MCP, CLI) asks through chat.
      if (session.via !== "ui" || session.keyScope !== null) throw new Forbidden("The cursor assistant runs only in the app; ask through chat instead", { code: "NOT_PERMITTED" });
      if (!body.assist) throw new ValidationError("recipe assist needs assist: { screen, cursor, records, trail }");
      // The page's route and view state as the registry knows them (cleanAssistInput), and only with records that
      // exist (assistKnownRecords): text in a link someone sent never reaches the model, the handoff or the
      // executor's checks as the page's own words, not even spelled as an id.
      const hosted = { hosted: !!weft.platform?.world };
      const cleaned = cleanAssistInput(body.assist, hosted);
      const known = await knownAssistRecords(weft.db, session.companyId, session.principalId, assistRecordIds(cleaned, hosted));
      const input = assistKnownRecords(cleaned, (id) => known.has(id), hosted);
      // How it was asked, with the page it was asked on (the registry's route), on whichever lane answers it.
      const askedOn = asked.asked ? { asked: { ...asked.asked, route: input.screen.route } } : {};
      const registry = weft.executor.registry as { get?: (n: string) => unknown } | undefined;
      // Show only when asked (the conversation spec 3.2): code reads the request's show tier once, and the run's
      // allowlist is that tier's named list, frozen. A choice keeps the tier of the request it continues (a pick with
      // no earlier request in the thread is the person's own press, so it may open what they picked).
      const before = readsChoice(body.text) && body.threadId ? await lastQuestionInThread(weft.db, { companyId: session.companyId, threadId: body.threadId, principalId: session.principalId }) : null;
      const show: ShowTier = readsChoice(body.text) ? (before ? readsShowRequest(before) : "show") : readsShowRequest(body.text);
      const allowlist = assistToolsFor(show).filter((n) => !registry?.get || registry.get(n));
      // Voice never decides a card: a spoken approve or deny while this thread has cards waiting is answered in code
      // words, with no model call and no task.
      const voiceDecision = body.spoken === true && !!body.threadId && readsVoiceDecision(body.text)
        && (await openProposalsInThread(weft.db, { companyId: session.companyId, threadId: body.threadId })).length > 0;
      // Every exchange is a conversation (Open in Agent shows it; a handoff and a choice continue it): one is minted
      // when the client sends none, exactly as the Agent page mints them.
      const threadId = body.threadId ?? newThreadId();
      // The lane, chosen by code (contracts ext/present.ts): the instant resolver first (no model, no cost); then a
      // whole job, or a change the resolver reads that is also an action request, opens a narrated task directly (one
      // admission, no assist step), never a where, how or decision question (readsTaskLane); a reply to a task that
      // ended on a question continues it unless the resolver answers the reply itself; anything else is an assist run.
      const instant = voiceDecision ? null : resolveAssist(body.text, input, { ...hosted, show });
      const resolverFree = !voiceDecision && (!instant || instant.via === "handoff");
      const continues = body.threadId && resolverFree ? await needsReplyRun(weft.db, { companyId: session.companyId, threadId: body.threadId, principalId: session.principalId }) : null;
      if (continues || (resolverFree && readsTaskLane(body.text, instant?.via === "handoff"))) {
        // A reply continues a task with the power that task had (proposing only when it could propose, or when the
        // reply's own words ask for a change), however short the answer to its question is.
        const earlierCouldPropose = continues ? await taskCouldPropose(weft.db, continues) : false;
        const choice = await chooseTaskTools({ db: weft.db, registry: weft.executor.registry, liveProvider: weft.provider?.live === true }, session, body.text, { change: instant?.via === "handoff" || earlierCouldPropose, page: input.screen.route });
        const tools = choice.allowlist ?? [...CHAT_TASK_READ_TOOLS];
        const handle = await weft.executor.runs.openChatRun(session, { threadId, surface: "human_ui", allowlist: withCodeReads(registry, tools) });
        // The page's untrusted text taints the task exactly as it would the assist run (screen:*).
        const untrusted = assistUntrustedSource(input);
        if (untrusted) await executorInternals(weft.executor)?.taintRun(handle.runId, untrusted);
        const page = handoffPageLine({
          route: input.screen.route, under: input.cursor.under ? { entity: input.cursor.under.entity, kind: input.cursor.under.kind } : null,
          recordIds: [...new Set(input.records.flatMap((r) => r.rows.map((x) => x.id)))].slice(0, 20),
        });
        await weft.agent.startChat(handle, {
          text: body.text, recipe: "chat", pageContext: page, ...(choice.allowlist ? { allowlist: tools } : {}), threadId,
          task: { canPropose: choice.mode === "act", ...(continues ? { continuesRunId: continues } : {}) }, show, ...askedOn,
        });
        const accepted: AssistRunAccepted = { runId: handle.runId, chatMode: "assist", threadId, lane: "task", show };
        return c.json(accepted, 202);
      }
      const handle = await weft.executor.runs.openChatRun(session, { threadId, surface: "human_ui", allowlist });
      const files = weft.runFiles ?? fileRunFiles(weft.dataDir);
      const screenKey = assistScreenKey(session.companyId, handle.runId);
      await withWriteLock(() => files.write(screenKey, JSON.stringify(input.screen)));
      // The screen map is only for this run's own checks: the runtime removes it when the run ends, or when the boot
      // rule fails a run a restart cut short (assemble.ts onAssistRunEnded). A run that never starts removes it here.
      try {
        const untrusted = assistUntrustedSource(input);
        if (untrusted) await executorInternals(weft.executor)?.taintRun(handle.runId, untrusted);
        await weft.agent.startChat(handle, { text: body.text, recipe: "assist", pageContext: body.pageContext ?? null, allowlist, threadId, assist: input, show, ...askedOn, ...(voiceDecision ? { codeAnswer: "voice_decision" as const } : {}) });
      } catch (err) {
        await withWriteLock(() => files.removePrefix(screenKey)).catch(() => undefined);
        throw err;
      }
      const accepted: AssistRunAccepted = { runId: handle.runId, chatMode: "assist", threadId, lane: "assist", show };
      return c.json(accepted, 202);
    }
    // A reply in a thread whose last turn was a task that ended on a question continues that task (spec 8.6): a
    // narrated task whose first step is the earlier task's brief. The Agent page's own lane; no other chat run changes.
    const continues = body.threadId ? await needsReplyRun(weft.db, { companyId: session.companyId, threadId: body.threadId, principalId: session.principalId }) : null;
    if (continues && session.via === "ui" && session.keyScope === null) {
      const registry = weft.executor.registry as { get?: (n: string) => unknown } | undefined;
      // The continued task keeps the power it had: proposing only when it could, or when the reply asks for a change.
      const choice = await chooseTaskTools({ db: weft.db, registry: weft.executor.registry, liveProvider: weft.provider?.live === true }, session, body.text, { change: await taskCouldPropose(weft.db, continues) });
      const tools = choice.allowlist ?? [...CHAT_TASK_READ_TOOLS];
      const handle = await weft.executor.runs.openChatRun(session, { threadId: body.threadId!, surface: "human_ui", allowlist: withCodeReads(registry, tools) });
      await weft.agent.startChat(handle, { text: body.text, recipe: "chat", pageContext: body.pageContext ?? null, ...(choice.allowlist ? { allowlist: tools } : {}), threadId: body.threadId!, task: { canPropose: choice.mode === "act", continuesRunId: continues }, ...asked });
      return c.json({ runId: handle.runId, chatMode: choice.mode, threadId: body.threadId, lane: "task" }, 202);
    }
    // Harness 5.3 wave 3 amendment: code picks the chat tools (reads, or proposals when the setting is on and the
    // request reads as an action). With no registry wired (route tests), the wave 1 list stays.
    const choice = await chooseChatTools({ db: weft.db, registry: weft.executor.registry, liveProvider: weft.provider?.live === true }, session, body.text);
    const allowlist = choice.allowlist ?? [...CHAT_TOOLS];
    const handle = await weft.executor.runs.openChatRun(session, { threadId: body.threadId ?? null, surface: "human_ui", allowlist });
    await weft.agent.startChat(handle, { text: body.text, recipe: "chat", pageContext: body.pageContext ?? null, ...(choice.allowlist ? { allowlist } : {}), ...(body.threadId ? { threadId: body.threadId } : {}), ...asked });
    return c.json({ runId: handle.runId, chatMode: choice.mode, ...(body.threadId ? { threadId: body.threadId } : {}) }, 202);
  });

  // Filters (the Agent page, all optional; none keeps the list exactly as before): `thread_id` one conversation thread,
  // `trigger=chat` conversations, `trigger=background` routine and notice runs. Conversations are personal: `chat` and
  // `thread_id` keep only the runs that acted for the viewer, and add each run's question and where it was asked
  // (ConversationRunRow), the thread's stored title and archive mark, and its waiting changes (AgentRunListExtras).
  // `trigger=chat` leaves out archived conversations (`archived=1` lists only those); `thread_id` reads the whole
  // thread either way. `background` keeps the usual visibility (ownRuns for a narrowed person) and adds `pending`.
  r.get("/v1/agent/runs", async (c) => {
    const limit = Math.min(100, Math.max(1, Number(c.req.query("limit") ?? 25) || 25));
    const session = c.get("session");
    const rawTrigger = c.req.query("trigger");
    const rawThread = c.req.query("thread_id");
    const rawArchived = c.req.query(ARCHIVED_QUERY);
    if (rawTrigger !== undefined && !(AGENT_RUN_TRIGGERS as readonly string[]).includes(rawTrigger)) throw new ValidationError(`trigger is one of ${AGENT_RUN_TRIGGERS.join(", ")}`);
    if (rawThread !== undefined && !isThreadId(rawThread)) throw new ValidationError("thread_id is thr_ and 8 to 40 letters, digits, _ or -");
    if (rawArchived !== undefined && rawArchived !== "0" && rawArchived !== "1") throw new ValidationError(`${ARCHIVED_QUERY} is 0 or 1`);
    const trigger = rawTrigger as AgentRunTriggerFilter | undefined;
    const conversation = trigger === "chat" || rawThread !== undefined;
    const companyId = session?.companyId;
    const scoped = conversation
      ? (session ? await runsActingFor(weft.db, session.companyId, session.principalId) : new Set<string>())
      : await ownRuns(c);
    // The person's archived conversations: hidden from the list, or the list itself under the Archived filter. A deleted
    // one is in neither, and its thread no longer opens (`thread_id` reads nothing).
    const archived = trigger === "chat" && !rawThread && session ? await archivedThreads(weft.db, session.companyId, session.principalId) : null;
    const deleted = conversation && session ? await deletedThreads(weft.db, session.companyId, session.principalId) : null;
    const onlyArchived = rawArchived === "1";
    const shown = (x: { threadId: string | null }) => !(x.threadId && deleted?.has(x.threadId))
      && (!archived || (onlyArchived ? !!x.threadId && archived.has(x.threadId) : !(x.threadId && archived.has(x.threadId))));
    const filter = { companyId, ...(trigger ? { trigger } : {}), ...(rawThread ? { threadId: rawThread } : {}) };
    const rows = scoped
      ? (await store.listRuns({ ...filter, limit: 100_000 })).filter((x) => scoped.has(x.id) && shown(x)).slice(0, limit + 1)
      : await store.listRuns({ ...filter, limit: limit + 1 });
    const page = rows.slice(0, limit);
    const counts = { hasMore: rows.length > limit, count: Math.min(rows.length, limit) };
    if (!conversation && trigger !== "background") return c.json({ ...counts, data: page });
    const pending = await pendingByRun(weft.db, session?.companyId ?? "cmp_larkspur", session?.principalId ?? null, page.map((x) => x.id));
    if (!conversation) return c.json({ ...counts, data: page.map((x): typeof x & AgentRunListExtras => ({ ...x, pending: pending.get(x.id) ?? 0 })) });
    const questions = await questionsOf(weft.db, page.filter((x) => x.trigger === "chat"));
    const meta = session ? await threadMetaFor(weft.db, session.companyId, session.principalId, page.flatMap((x) => (x.threadId ? [x.threadId] : []))) : new Map();
    const data: (ConversationRunRow & AgentRunListExtras)[] = page.map((x) => ({
      ...x, question: questions.get(x.id)?.question ?? null, askedFrom: questions.get(x.id)?.askedFrom ?? "agent", asked: questions.get(x.id)?.asked ?? null,
      thread: x.threadId ? meta.get(x.threadId) ?? null : null, pending: pending.get(x.id) ?? 0,
    }));
    return c.json({ ...counts, data });
  });

  // The Agent page's Rename, Archive and Delete (contracts ext/agent-threads.ts): the person's own conversation only
  // (another person's thread, or one with no runs, is not found), from the app only (the route is ui_only).
  const ThreadBody = z.object({ title: z.string().max(THREAD_RENAME_MAX * 4).nullable().optional(), archived: z.boolean().optional(), deleted: z.literal(true).optional() }).strict();
  r.put("/v1/agent/threads/:id", async (c) => {
    const s = c.get("session");
    if (!s) throw new Unauthorized();
    if (s.via !== "ui" || s.keyScope !== null) throw new Forbidden("UI_SESSION_REQUIRED", { code: "UI_SESSION_REQUIRED" });
    const id = c.req.param("id");
    if (!isThreadId(id)) throw new ValidationError("A thread id is thr_ and 8 to 40 letters, digits, _ or -");
    const body = ThreadBody.parse(await c.req.json().catch(() => ({})));
    if (body.title === undefined && body.archived === undefined && body.deleted === undefined) throw new ValidationError("Send a title (null goes back to the first question), archived or deleted");
    if (typeof body.title === "string" && !cleanPersonTitle(body.title)) throw new ValidationError("A title needs at least one word");
    const runs = await weft.db.select({ id: agentRuns.id }).from(agentRuns).where(and(eq(agentRuns.companyId, s.companyId), eq(agentRuns.threadId, id)));
    if (!runs.length || await threadBelongsToSomeoneElse(weft.db, s.companyId, id, s.principalId)) throw new NotFound(`No conversation ${id}`);
    return c.json(await updateThread(weft.db, { companyId: s.companyId, ownerId: s.principalId, threadId: id, now: weft.clock.now(), update: body }));
  });

  // Additive long poll (docs/cloudflare/design.md 5.3, remote MCP agent_ask): ?wait=N (1 to 25 seconds) answers when the
  // run reaches a settled status (waiting, held, done or another end state) or when N seconds pass, whichever comes
  // first, so a hosted MCP client asks at most 3 times per question. Without wait the route answers at once, as before.
  r.get("/v1/agent/runs/:id", async (c) => {
    const id = c.req.param("id");
    const first = await getRun(id, c);
    const raw = c.req.query("wait");
    if (raw === undefined) return c.json(first);
    if (!/^\d{1,2}$/.test(raw) || Number(raw) < 1 || Number(raw) > RUN_LONG_POLL_MAX_S) throw new ValidationError(`wait is a whole number of seconds from 1 to ${RUN_LONG_POLL_MAX_S}`);
    if (TERMINAL.has(first.status)) return c.json(first);
    (weft.platform?.guard)?.assertNotInTx("long poll");
    const deadline = Date.now() + Number(raw) * 1000;
    let wake: () => void = () => undefined;
    const stop = weft.agent.subscribe(id, (s) => { if (s.stage === "terminal") wake(); });
    try {
      while (Date.now() < deadline) {
        await new Promise<void>((r) => { wake = r; const t = setTimeout(r, Math.min(1_000, Math.max(0, deadline - Date.now()))); (t as { unref?: () => void }).unref?.(); });
        const row = await store.getRun(id);
        if (row && TERMINAL.has(row.status)) return c.json(row);
      }
    } finally { stop(); }
    return c.json(await getRun(id));
  });

  r.get("/v1/agent/runs/:id/trace", async (c) => {
    const id = c.req.param("id");
    const run = await getRun(id, c);
    const steps = await store.steps(id);
    const filed = await weft.db.select().from(proposals).where(eq(proposals.proposerRunId, id)).orderBy(desc(proposals.createdAt));
    const setup = steps.find((s) => s.kind === "context" && (s.result as { pack?: boolean } | null)?.pack)?.result as {
      promptKind?: string; mode?: string; brief?: { route?: string; under?: { entity: string } | null; onScreen?: string[] }; show?: unknown; request?: string;
      resolved?: { place?: { route?: unknown; anchor?: unknown; label?: unknown } };
    } | undefined;
    // A card the request's screen map already had on the page is never offered again as a copy (the popover rings the
    // card on the page instead).
    const onScreen = new Set(setup?.brief?.onScreen ?? []);
    // An assist run that showed an existing proposal's approval card (ui.show approval.card) gets that card too, built
    // from the stored preview like every card, so the person can decide it from the popover.
    const shown = [...new Set(steps.flatMap((s) => {
      const d = (s.result as { outcome?: { ok?: boolean; data?: { intent?: string; params?: { proposalId?: string } } } } | null)?.outcome;
      return s.kind === "tool_call" && s.toolName === "ui__show" && d?.ok && d.data?.intent === "approval.card" && d.data.params?.proposalId ? [d.data.params.proposalId] : [];
    }))].filter((p) => !filed.some((f) => f.id === p) && !onScreen.has(p));
    // Only those the viewer could read in their own Inbox (the proposals routes' rule): the executor refuses the card
    // for a proposal outside a narrowed person's scope, and a run recorded before that, or a proposal whose subject
    // moved out of their reports since, is narrowed here as well.
    const scope = shown.length ? await auditScopeFor(weft.db, run.companyId, c.var.session?.principalId ?? null) : null;
    const extra = shown.length ? (await weft.db.select().from(proposals).where(and(inArray(proposals.id, shown), eq(proposals.companyId, run.companyId)))).filter((p) => proposalVisible(scope, p)) : [];
    const propRows = [...filed, ...extra];
    const props = propRows.map(toProposal);
    // Wave 3: one approval card per proposal, built from the stored preview (never model text).
    const cards: ApprovalCardW3[] = [];
    for (const p of propRows) cards.push(await approvalCardOf(weft.db, p));
    const actions = steps.flatMap((s) => {
      const o = (s.result as { outcome?: { ok: boolean; status?: string; actionSeq?: number | null; summary?: string } } | null)?.outcome;
      return s.kind === "tool_call" && o?.ok && o.status === "done" && typeof o.actionSeq === "number" ? [{ seq: o.actionSeq, command: s.toolName ?? "", summary: o.summary ?? "" }] : [];
    });
    // The cursor assistant: the handoff link on both runs (an assist run's terminal step names the chat run it handed
    // to; that chat run's context step names the assist run), and the closing show code builds from the steps.
    const handedTo = steps.flatMap((s) => { const h = (s.result as { handoff?: { to?: string; reason?: string; forced?: boolean } } | null)?.handoff; return s.stage === "terminal" && h?.to ? [h] : []; })[0] ?? null;
    const from = (steps.find((s) => s.kind === "context" && (s.result as { pack?: boolean } | null)?.pack)?.result as { handoffFrom?: { runId: string; reason: string } } | undefined)?.handoffFrom ?? null;
    const handoff: AssistHandoffLink | null = handedTo || from ? { to: handedTo?.to ?? null, from: from?.runId ?? null, reason: (handedTo?.reason ?? from?.reason ?? null) as AssistHandoffLink["reason"], forced: handedTo?.forced ?? null } : null;
    // The closing show is for the cursor assistant only: a finished assist run (not one that handed off) and the chat
    // run a handoff started. The side panel and the Agent page get none.
    const assistRun = setup?.promptKind === "assist";
    const taskRun = run.mode === "task" || setup?.mode === "task";
    const hosted = !!weft.platform?.world;
    // A narrated task (contracts ext/present.ts): its scenes, checked for this viewer, its Inbox finale while it waits,
    // and its state words. Its cards are the finale's, so the closing show offers no proposal chip of its own.
    let taskExtras: Pick<AssistTraceExtras, "scenes" | "finale" | "task"> = {};
    let finaleAnswer: string | null = null;
    let needsReply = false;
    if (taskRun) {
      const filedAsc = await filedProposals(weft.db, id);
      const viewerId = c.var.session?.principalId ?? null;
      const scenes = await taskScenes({ db: weft.db, executor: weft.executor, runId: id, companyId: run.companyId, viewerId, steps: redactSafe(weft, steps), tainted: run.tainted, hosted, filed: filedAsc });
      const finale = await taskFinale(weft.db, { run, steps, filed: filedAsc, viewerId });
      const task = taskInfo(run, steps, filedAsc);
      taskExtras = { scenes, finale, task };
      finaleAnswer = finale?.answer ?? null;
      needsReply = task.state === "needs_reply";
    }
    // The run's show tier (the conversation spec 3.2); a run recorded before tiers has none and plays nothing on its own.
    const show: ShowTier | null = isShowTier(setup?.show) ? setup.show : null;
    const closingOf = (): AssistClosing => {
      // No "Show me" chip for what the person is already looking at: the record under the pointer, the page's record,
      // and, when the request did not ask to be shown, every record the page already listed.
      const brief = setup?.brief;
      const page = brief?.route ? checkRoute(brief.route, { hosted }) : null;
      const here = new Set<string>([...(brief?.under?.entity ? [brief.under.entity] : []), ...(page?.ok ? page.ids : []), ...(show === "none" || show === "locate" ? brief?.onScreen ?? [] : [])]);
      const cl = closingShow(steps, finaleAnswer ?? run.summary, { hosted, here, atPointer: assistRun && !taskRun && !handedTo });
      const place = placeOf(setup?.resolved?.place, brief?.route ?? null, hosted);
      return { ...(taskRun ? { ...cl, proposals: [], ...(needsReply ? { needsReply: true } : {}) } : cl), ...(place ? { place } : {}) };
    };
    // Closing chips for every chat run the viewer's own conversation holds (the pointer, the panel and the Agent page
    // alike): built from the run's own steps, never from model links.
    const owned = run.trigger === "chat" && c.var.session ? (await actedFor(weft.db, id)) === c.var.session.principalId : false;
    const closing = run.trigger === "chat" && owned && TERMINAL.has(run.status) && run.terminalReason !== "HANDED_OFF" ? closingOf() : null;
    // Where the answer goes, decided by code once the run is over (the client measures it again before it settles).
    const answered = run.trigger === "chat" && (run.status === "done" || run.status === "waiting");
    const shape = answered ? answerShape({
      lane: taskRun ? "task" : assistRun && !handedTo ? "assist" : "handoff", tainted: run.tainted, cards: cards.length, chips: closing?.chips.length ?? 0,
      choose: closing?.choose ?? null, answer: answerForThread(finaleAnswer ?? run.summary), forceLong: readsMore(setup?.request ?? ""),
    }) : null;
    // The dialogue at the cursor shows this summary (ext/agent-mode.ts): the grounded answer's opening sentences, and
    // what still waits for a decision from the stored cards this run filed (never model text).
    const brief = answered ? agentBrief({ answer: finaleAnswer ?? run.summary, waiting: cards.filter((k) => k.status === "pending" && filed.some((f) => f.id === k.proposalId)) }) : null;
    // The chat turn's work line (ext/chat-turn.ts): its time and counts, by code from the run's own steps and the
    // proposals it filed (their live status), never from model text.
    const work = turnWork(steps, filed);
    // Where each citation chip in the answer goes (answer sources): built by code from the run's own steps, through the
    // validated intents and routes, for the answer the panel and the Agent page show (a routine's summary has none).
    const sources = run.summary && !run.routineRunId ? answerSources(steps, run.summary, { hosted }) : null;
    // What the answer says aloud (ext/spoken.ts): the words its terminal row keeps, which passed code's check against
    // the figures on screen; null until it has some (the app asks POST SPOKEN_PATH when voice needs them). None for a
    // handoff, which is the next run's.
    const spoken = answered && run.terminalReason !== "HANDED_OFF" ? spokenOf(steps) : null;
    const extras: AssistTraceExtras & AgentModeTraceExtras & ChatTurnTraceExtras & SpokenTraceExtras = { handoff, closing, show, shape, brief, work, sources, spoken, cardsFiled: filed.map((f) => f.id), cardsShown: extra.map((p) => p.id), ...taskExtras };
    return c.json(redactSafe(weft, { run, steps, proposals: props, cards, actions, children: [], summary: summarize(steps), queuePosition: runtime.queue?.position(id) ?? null, ...extras }));
  });

  r.get("/v1/agent/runs/:id/events", async (c) => {
    const id = c.req.param("id");
    const first = await getRun(id, c);
    const viewerId = c.var.session?.principalId ?? null;
    const hosted = !!weft.platform?.world;
    // A narrated task's step frames carry their scene (contracts ext/present.ts), derived after the redactor and
    // checked for this viewer. Every other run's frames are the step rows exactly as before.
    let taskRun = first.mode === "task";
    const seenSteps: RunStepRow[] = [];
    const sceneOf = async (s: RunStepRow) => {
      if (!taskRun || s.kind !== "tool_call") return null;
      const segment = seenSteps.filter((x) => x.stage === "terminal").length;
      const narrations = new Map<number, number>();
      if (!(await store.getRun(id))?.tainted) {
        for (const x of seenSteps) {
          const r = x.result as { narration?: unknown; grounded?: unknown } | null;
          if (x.kind === "verify" && x.parentN != null && typeof r?.narration === "string" && r.grounded === true) narrations.set(x.parentN, x.n);
        }
      }
      const pid = s.outcome?.startsWith("pending:") ? s.outcome.slice("pending:".length) : null;
      const [p] = pid ? await weft.db.select({ subjectRef: proposals.subjectRef, headline: proposals.headline }).from(proposals).where(eq(proposals.id, pid)).limit(1) : [];
      const scene = sceneFor(s as SceneStep, { runId: id, hosted, segment, narrations, ...(pid && p ? { proposals: { [pid]: p } } : {}) });
      return scene ? checkScene(weft.executor, first.companyId, viewerId, scene) : null;
    };
    return sse<RunStepRow | (RunStepRow & { scene?: unknown }) | { status: string }>(c, (send, close) => {
      let live = true;
      let finished = false;
      const seen = new Set<number>();
      let chain: Promise<void> = Promise.resolve();
      // The status event is written before the stream closes; closing on the next tick lets the write flush.
      const finish = (status: string) => {
        if (finished) return;
        finished = true;
        send("status", { status });
        setTimeout(close, 20);
      };
      const forward = (s: RunStepRow) => {
        if (!live || seen.has(s.n)) return;
        seen.add(s.n);
        // Model call args are stored raw by the loop, so every streamed step goes through the redactor (harness 9).
        const red = redactSafe(weft, s);
        if (s.kind === "context" && (s.result as { mode?: string } | null)?.mode === "task") taskRun = true;
        if (!taskRun) {
          send("step", red);
          if (s.stage === "terminal") void store.getRun(id).then((row) => { if (row && TERMINAL.has(row.status)) finish(row.status); }).catch(() => undefined);
          return;
        }
        // A task's frames go out in step order, each with its scene once it is derived.
        chain = chain.then(async () => {
          const scene = await sceneOf(red).catch(() => null);
          seenSteps.push(red);
          if (!live) return;
          send("step", scene ? { ...red, scene } : red);
          if (s.stage === "terminal") { const row = await store.getRun(id); if (row && TERMINAL.has(row.status)) finish(row.status); }
        }).catch(() => undefined);
      };
      const stop = weft.agent.subscribe(id, forward);
      void (async () => {
        for (const s of await store.steps(id)) forward(s);
        await chain;
        const row = await store.getRun(id);
        if (row && TERMINAL.has(row.status) && (runtime.queue?.position(id) ?? null) === null) finish(row.status);
      })().catch(() => undefined);
      return () => { live = false; stop(); };
    });
  });

  r.post("/v1/agent/runs/:id/cancel", async (c) => {
    const id = c.req.param("id");
    await getRun(id);
    await weft.agent.cancel(id);
    return c.json(await getRun(id));
  });

  // A narrated task's Continue now (contracts ext/present.ts): the same person only (anyone else gets NotFound, as for
  // a run that is not theirs), from the app only (the route is ui_only). It wakes a waiting task even with cards still
  // pending, through the same checks and admission as a decision wake, and never decides a card.
  r.post("/v1/agent/runs/:id/continue", async (c) => {
    const s = c.get("session");
    if (!s) throw new Unauthorized();
    if (s.via !== "ui" || s.keyScope !== null) throw new Forbidden("UI_SESSION_REQUIRED", { code: "UI_SESSION_REQUIRED" });
    const id = c.req.param("id");
    const run = await getRun(id);
    const [er] = await weft.db.select({ onBehalfOf: execRuns.onBehalfOf }).from(execRuns).where(eq(execRuns.id, id)).limit(1);
    if (!er || er.onBehalfOf !== s.principalId || run.companyId !== s.companyId) throw new NotFound(`No agent run ${idInMessage(id)}`);
    const steps = await store.steps(id);
    const task = run.mode === "task" || (steps.find((x) => x.kind === "context" && (x.result as { pack?: boolean } | null)?.pack)?.result as { mode?: string } | undefined)?.mode === "task";
    if (!task) throw new ValidationError("Only a task continues; this run is not one");
    if (run.status !== "waiting") throw new ValidationError(`${id} is ${run.status}, not waiting`);
    const outcome = weft.tasks ? await weft.tasks.continueNow(id) : "ignored";
    return c.json({ outcome, run: await getRun(id) });
  });

  // A chat answer's spoken words on demand (contracts ext/spoken.ts): asked by the app only when voice is about to say
  // an answer whose trace has none yet, by the person it acted for (anyone else gets NotFound, as for Continue now).
  // The runtime settles them once (one small call on a live provider, reserved against the run's cap and the day's,
  // else code's summary) and keeps them where the trace reads them. An answer that read untrusted text is never
  // spoken, so it gets none.
  r.post(SPOKEN_PATH, async (c) => {
    const s = c.get("session");
    if (!s) throw new Unauthorized();
    if (s.via !== "ui" || s.keyScope !== null) throw new Forbidden("UI_SESSION_REQUIRED", { code: "UI_SESSION_REQUIRED" });
    const id = c.req.param("id");
    const run = await getRun(id);
    if (run.companyId !== s.companyId || (await actedFor(weft.db, id)) !== s.principalId) throw new NotFound(`No agent run ${idInMessage(id)}`);
    const answered = run.trigger === "chat" && (run.status === "done" || run.status === "waiting") && run.terminalReason !== "HANDED_OFF";
    if (!answered || run.tainted || !run.summary) return c.json({ spoken: null } satisfies SpokenReply);
    const steps = await store.steps(id);
    const task = run.mode === "task" || (steps.find((x) => x.kind === "context" && (x.result as { pack?: boolean } | null)?.pack)?.result as { mode?: string } | undefined)?.mode === "task";
    const finale = task ? await taskFinale(weft.db, { run, steps, filed: await filedProposals(weft.db, id), viewerId: s.principalId }) : null;
    const answer = finale?.answer ?? run.summary;
    const spoken = runtime.spoken ? await runtime.spoken(id, { answer }) : codeSpoken(answer);
    return c.json({ spoken } satisfies SpokenReply);
  });

  r.get("/v1/agent/costs", async (c) => {
    const day = c.req.query("day") ?? new Date().toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new ValidationError("day must be yyyy-mm-dd");
    const [daySettled, liveSettled] = await Promise.all([weft.ledger.spent({ day }), weft.ledger.spent({ live: true })]);
    return c.json({ day, daySpentUsd: daySettled / 1e6, liveSpentUsd: liveSettled / 1e6, provider: { id: weft.provider.id, model: weft.provider.model, label: weft.provider.label, live: weft.provider.live } });
  });

  // Wave 3 (w3-parity-chat): a large tool result the executor saved to the run workspace (harness 7.4). Only the person
  // a chat run acted for may read its artifacts; anyone else in the company needs view on the artifact's domain, and a
  // routine run's artifacts follow the same domain rule. The file path comes from the row, never from the request.
  r.get("/v1/agent/runs/:id/artifacts/:ref", async (c) => {
    const s = c.get("session");
    if (!s) throw new Unauthorized();
    const id = c.req.param("id"), ref = c.req.param("ref");
    const [run] = await weft.db.select({ companyId: execRuns.companyId, onBehalfOf: execRuns.onBehalfOf, routineRunId: execRuns.routineRunId, parentRunId: execRuns.parentRunId }).from(execRuns).where(eq(execRuns.id, id)).limit(1);
    if (!run || run.companyId !== s.companyId) throw new NotFound(`No agent run ${idInMessage(id)}`);
    const [a] = await weft.db.select().from(runArtifacts).where(and(eq(runArtifacts.id, ref), eq(runArtifacts.runId, id))).limit(1);
    if (!a) throw new NotFound(`No artifact ${ref} in run ${id}`);
    if (!run.routineRunId && run.onBehalfOf && run.onBehalfOf !== s.principalId) throw new Forbidden(`Run ${id} belongs to another person`, { code: "NOT_PERMITTED" });
    const [me] = await weft.db.select({ grantsJson: principals.grantsJson }).from(principals).where(and(eq(principals.id, s.principalId), eq(principals.companyId, s.companyId))).limit(1);
    const grants = parse<Record<string, string>>(me?.grantsJson ?? null, {});
    if (!grants[a.domain] || grants[a.domain] === "none") throw new Forbidden(`Artifact ${ref} needs view access to ${a.domain}`, { code: "NOT_PERMITTED" });
    // The body comes from the world's RunFileStore by the row's own path (files under the data dir on Node, run_files on
    // hosted); a path that would climb out of the run workspace is refused by the store.
    const body = await (weft.runFiles ?? fileRunFiles(weft.dataDir)).read(a.path);
    let data: unknown;
    try { data = JSON.parse(body ?? ""); } catch { throw new NotFound(`Artifact ${ref} has no readable file`); }
    const chart = ReportResult.safeParse(data);
    return c.json(redactSafe(weft, {
      ref: a.id, runId: a.runId, stepN: a.stepN, kind: chart.success ? "chart" : "rows", summary: a.summary, domain: a.domain, bytes: a.bytes, sha256: a.sha256,
      taintedBy: a.taintedBy, data,
    }));
  });

  return stubRoutes(r, "agent", [
    "POST /v1/agent/runs", "GET /v1/agent/runs", "GET /v1/agent/runs/:id", "GET /v1/agent/runs/:id/trace", "GET /v1/agent/runs/:id/events",
    "POST /v1/agent/runs/:id/cancel", "GET /v1/agent/costs", "GET /v1/agent/runs/:id/artifacts/:ref", "POST /v1/agent/runs/:id/continue", `POST ${SPOKEN_PATH}`,
    "PUT /v1/agent/threads/:id",
  ]);
}
