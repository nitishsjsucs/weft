// runLoop (harness 4.2 to 4.6, SPEC 9.5): one function that cycles admission, assemble, model, dispatch, post and
// terminal, writing one timed run_steps row per stage. Code owns the stopping rules (harness 4.4, in order), the
// spend reservations (4.5), the recitation of the checklist inside the last function_call_output of each batch (4.3)
// and grounding of chat answers. The model only chooses the next calls and writes prose.
import type {
  AgentExecutor, AgentRunRow, HistoryItem, ModelProvider, ModelStepRequest, ModelStepResult, RunHandle, RunStepRow, RunStatus,
  SimClock, SpendLedger, StepTimings, TerminalReason, ToolOutcome, ToolSpec,
} from "@weft/contracts";
import { check, requestTrustOf, runEvidence, type RunEvidence } from "@weft/grounding";
import { canonicalJson } from "./canonical";
import { addUsage, reserveUsd, runCapScaleFor, stepCostUsd, usdToMicros, type Prices } from "./cost";
import { approxTokens } from "./context";
import { NOOP_LOOP_TRACE, recallDocs, runInputOf, traceRun, type LoopTrace } from "./otel";
import { frozenPrompt, prefixHash, type PromptKind } from "./prompts/index";
import type { NewStep, RunStore } from "./store";
import type { GatewayStepResult } from "./providers/gateway";
import { ASSIST_BUDGET, ASSIST_COPY, shownLine } from "../../contracts/src/ext/assist";
import { parseFinaleLines, REASON_CODE_RE, reasonCodeOf, type TaskStopWhy } from "../../contracts/src/ext/present";
import { splitSpoken } from "../../contracts/src/ext/spoken";
import { draftSpoken, withoutSpoken, type SpokenRecord } from "./spoken";

/**
 * A narrated task (a chat run in mode "task", contracts ext/present.ts). Per segment (the first run, and each wake
 * after a person decided its cards): answer by step 6 (ANSWER_NOW at 5), 8 calls a step, a 6 minute wall from the
 * segment's start. Across segments: 18 model steps in all and one cumulative run cap (the ledger keys it by run id);
 * MAX_REQUEUES (2) makes at most 3 segments.
 */
export const TASK_BUDGET = { steps: 18, usd: 0.1, minutes: 6, toolCallsPerStep: 8, answerBy: 6 } as const;
/** A model's one-line "why" beside a batch: at most this long, or it is not shown. */
export const NARRATION_MAX = 160;

export const BUDGETS = {
  chat: { steps: 12, usd: 0.1, minutes: 10, toolCallsPerStep: 8 },
  routine: { steps: 6, usd: 0.1, minutes: 10, toolCallsPerStep: 8 },
  routine_draft: { steps: 4, usd: 0.05, minutes: 5, toolCallsPerStep: 4 },
  /** The cursor assistant (the manifest's ASSIST_BUDGET): at most 4 model steps under the usual run cap. */
  assist: ASSIST_BUDGET,
} as const;

/** The cursor assistant's presentation tools (wire names ui__point, ui__navigate, ui__show, ui__say, ui__handoff, ui__steps). */
export const isPresentationTool = (wire: string): boolean => wire.startsWith("ui__");

/**
 * The words a batch's accepted presentation calls put on the screen: the popover line, every walkthrough step's text
 * and label, the pointer's labels, and a point's or navigation's hint (the name the popover says it found nothing for).
 * They are checked like a chat answer (their figures must come from this run's results), and the client plays a
 * batch's effects only once the loop marked them grounded.
 */
export function presentationText(calls: readonly { name: string; argumentsJson: string }[]): string {
  const words: string[] = [];
  for (const c of calls) {
    if (!isPresentationTool(c.name)) continue;
    const a = (parseArgs(c.argumentsJson) ?? {}) as { text?: unknown; label?: unknown; hint?: unknown; steps?: { text?: unknown; label?: unknown }[] };
    if (c.name === "ui__say" && typeof a.text === "string") words.push(a.text);
    if (typeof a.label === "string") words.push(a.label);
    if ((c.name === "ui__point" || c.name === "ui__navigate") && typeof a.hint === "string") words.push(a.hint);
    if (c.name === "ui__steps" && Array.isArray(a.steps)) for (const st of a.steps) words.push(String(st?.label ?? ""), String(st?.text ?? ""));
  }
  return words.map((w) => w.trim()).filter(Boolean).join(" ");
}

/**
 * Each presentation call's summary, in order ("Opened Inbox and pointed at Approve it here."): for progress lines and
 * traces only. It is never a run's summary: a step that only moved the view answers with its ui__say line, or with
 * code's past-tense line for the moves (contracts ext/assist.ts shownLine).
 */
export function presentationSummary(outcomes: readonly ToolOutcome[]): string {
  const lines = outcomes.flatMap((o) => (o.ok && o.status === "done" && o.summary && o.summary !== "Answered in the popover" ? [o.summary.replace(/[.\s]+$/, "")] : []));
  return lines.length ? `${lines.join(". ")}.` : "Done.";
}

/**
 * Chat answers by this model step (SPEC 12 L3: at most 4). The step before it gets a budget notice; at it, tool calls
 * are not run. An ungrounded answer gets one repair before this step and one more reserved for an answer at or after
 * it (that repaired answer is the run's last model step, with tool calls not run), then the grounded receipt. A batch
 * of identical re-reads after a repair is served from the run and does not count toward this step (once per run).
 * The hard budget above still bounds everything else. WEFT_CHAT_ANSWER_STEPS overrides it (1 to 12).
 */
export const CHAT_ANSWER_BY = 4;
/** Chat is read-only: it is not offered the run-feed post, its one write, so a question leaves no action row. */
export const CHAT_HIDDEN_TOOLS = new Set(["comms__post_update"]);

export function chatAnswerBy(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.WEFT_CHAT_ANSWER_STEPS);
  return Number.isInteger(n) && n >= 1 && n <= BUDGETS.chat.steps ? n : CHAT_ANSWER_BY;
}

export const MAX_OUTPUT_TOKENS = 8_000;
export const RETRY_OUTPUT_TOKENS = 16_000;
/** The one notice a chat or assist turn that ended with no words and no call gets (code EMPTY_ANSWER). */
export const EMPTY_ANSWER_NOTICE = {
  assist: "Your last turn had no answer. Answer the request now with ui__say, from the results above.",
  chat: "Your last turn had no answer. Answer the request now, from the tool results above.",
} as const;
/** Harness 5.3: no agent kind or routine sees more than 16 tools. */
export const MAX_TOOLS = 16;

export function assertToolCap(count: number, what: string): void {
  if (count > MAX_TOOLS) throw new Error(`${what}: ${count} tools exceed the cap of ${MAX_TOOLS}`);
}
export const MAX_REQUEUES = 2;

/** Stored on the context step so a requeued run rebuilds the same request. */
export interface RunSetup {
  promptKind: PromptKind; allowlist: string[]; nonce: string; routineId: string | null; text: string; pack: true;
  /** Routine runs: the trigger the checklist is evaluated against, so a waiting run keeps it across a restart. */
  trigger?: Record<string, unknown>;
  /** The acting principal (telemetry user.id); never shown to the model. */
  principal?: string | null;
  /** An assist run the instant resolver answered: the calls its stand-in plays (assist/resolver.ts). */
  resolved?: import("./assist/resolver").AssistResolution;
  /**
   * An assist run: the person's request as they wrote it. It is read back from here, never out of the pack, so no
   * text inside the pack can stand in for it (grounding, a handoff's question, the task code writes).
   */
  request?: string;
  /**
   * An assist run: the compact page facts a handoff passes on (never the screen map's text). `onScreen`: the record ids
   * the screen map's items carried, so the trace never offers a copy of a card the person was looking at.
   */
  brief?: { route: string; under: { entity: string; kind: string } | null; recordIds: string[]; onScreen?: string[] };
  /**
   * A chat run an assist run handed its request to. `requestTrusted`: its request is the assist run's request as the
   * person wrote it, and that run counted it as evidence.
   */
  handoffFrom?: { runId: string; reason: string; task: string; requestTrusted?: boolean };
  /**
   * A narrated task (contracts ext/present.ts): a chat run with TASK_BUDGET, the task prompt block, narration rows,
   * code-issued reads, and an ending that waits for the cards it filed. `canPropose`: code gave it the act list.
   * `continuesRunId`: a reply after an earlier task asked a question; its first step is that task's brief.
   */
  mode?: "task";
  canPropose?: boolean;
  continuesRunId?: string;
  /**
   * The conversation spec: the request's show tier (an assist run's tools are that tier's; a task started at the
   * pointer keeps it for its replay), and how it was asked (the pointer or the panel, spoken or typed, on which page).
   */
  show?: import("../../contracts/src/ext/assist").ShowTier;
  asked?: { source: "cursor" | "panel" | null; spoken: boolean; route: string | null };
}

export interface ChecklistState { id: string; label: string; passed: boolean }

export interface LoopDeps {
  store: RunStore;
  executor: AgentExecutor;
  provider: ModelProvider;
  ledger: SpendLedger;
  clock: SimClock;
  prices: Prices;
  /** Code-owned checklist for routine runs (null for chat). */
  checklist: (run: AgentRunRow) => Promise<ChecklistState[] | null>;
  isCancelled: (runId: string) => boolean;
  signalFor: (runId: string) => AbortSignal | undefined;
  modelTimeoutMs: number;
  wallNow?: () => number;
  /**
   * The cursor assistant: starts the chat run an assist run hands its request to (in the same thread, with the same
   * person, caps and taint) and returns its id, or null when it could not. Absent, an assist run cannot hand off.
   */
  handoff?: (run: AgentRunRow, handle: RunHandle, h: HandoffRequest) => Promise<string | null>;
}

function emptyTimings(): StepTimings {
  return { admissionMs: 0, assembleMs: 0, timeToLlmMs: 0, modelMs: 0, dispatchMs: 0, tokensPerSecond: null };
}

/** History from stored rows: the context pack, successful model items, tool output batches and notices. */
export function historyFromSteps(steps: RunStepRow[], provider: ModelProvider["id"]): HistoryItem[] {
  const out: HistoryItem[] = [];
  let batch: { parentN: number | null; outputs: { callId: string; name: string; output: string }[] } | null = null;
  const flush = () => {
    if (batch && batch.outputs.length) out.push({ kind: "tool_outputs", outputs: batch.outputs });
    batch = null;
  };
  for (const s of steps) {
    // A read code issued itself (a task's brief, the cards it filed, the record under the pointer) is evidence, never a
    // model item: the model never called it, so no output for it goes back.
    if (s.kind === "tool_call" && (s.result as { codeIssued?: boolean } | null)?.codeIssued === true) continue;
    if (s.kind === "tool_call" && s.stage === "dispatch") {
      if (!batch || batch.parentN !== s.parentN) { flush(); batch = { parentN: s.parentN, outputs: [] }; }
      const r = s.result as { output?: string } | null;
      batch.outputs.push({ callId: s.callId ?? "", name: s.toolName ?? "", output: r?.output ?? "{}" });
      continue;
    }
    if (s.kind === "recite") continue; // the plan is already inside the last output of its batch
    flush();
    if (s.kind === "context" && (s.result as RunSetup | null)?.pack) out.push({ kind: "context", text: (s.result as RunSetup).text });
    else if (s.kind === "model_call" && s.outcome === "ok" && s.native !== null) out.push({ kind: "model", provider: ((s.result as { provider?: ModelProvider["id"] } | null)?.provider) ?? provider, native: s.native });
    else if (s.kind === "notice") {
      const r = s.result as { notice: "decision" | "event" | "budget" | "repair"; attrs: Record<string, string>; text: string };
      out.push({ kind: "notice", notice: r.notice, attrs: r.attrs, text: r.text });
    }
  }
  flush();
  return out;
}

export function setupOf(steps: RunStepRow[]): RunSetup | null {
  const s = steps.find((x) => x.kind === "context" && (x.result as RunSetup | null)?.pack);
  return s ? (s.result as RunSetup) : null;
}

/** "[x] propose tax.update_rate  [ ] draft reply | steps 2/6 | $0.0011" (harness 4.3), under about 150 tokens. */
export function renderPlan(items: ChecklistState[] | null, stepsUsed: number, stepBudget: number, usd: number): string {
  const parts: string[] = [];
  if (items && items.length) parts.push(items.map((i) => `[${i.passed ? "x" : " "}] ${i.label}`).join("  "));
  parts.push(`steps ${stepsUsed}/${stepBudget}`, `$${usd.toFixed(4)}`);
  const s = parts.join(" | ");
  return s.length > 600 ? s.slice(0, 597) + "..." : s;
}

/** What a ui.say beside reads tells the model (the loop's dispatch): its line is not on the screen. */
export const SAY_HELD = "Not shown yet: a popover line sent beside reads waits for them. Answer with ui__say once you have read their results.";
/** The same for a line beside a refused presentation call: the step does not end the run, so the line is not shown. */
export const SAY_NOT_SHOWN = "Not shown: a popover line reaches the person only from a step whose calls all succeed. Send it again with ui__say in the step you end on.";

/** The function output the model sees: the outcome as canonical JSON, with _weft_plan on the last one of a batch. */
export function outputFor(outcome: ToolOutcome, plan: string | null): string {
  return canonicalJson(plan === null ? outcome : { ...outcome, _weft_plan: plan });
}

function refusal(code: string, message: string, hint: string | null = null): ToolOutcome {
  return { ok: false, refusal: { code: code as never, message, hint, example: null }, tainted: false };
}

function outcomeCode(o: ToolOutcome): RunStepRow["outcome"] {
  if (!o.ok) return `refused:${o.refusal.code}`;
  if (o.status === "pending_approval") return `pending:${o.proposalId}`;
  return "ok";
}

interface Terminal { status: RunStatus; reason: TerminalReason; summary: string | null; fallback?: boolean; handoff?: AssistHandoffRecord; extra?: Record<string, unknown> }

/** An assist run's handoff to a chat run (ext/assist.ts ui.handoff), as its terminal step records it. */
export interface AssistHandoffRecord { to: string; reason: "change" | "analysis" | "multi_part"; forced: boolean; task: string }
/** A handed-off assist run's summary, by reason: fixed words, never the model's task. */
export const HANDOFF_SUMMARY: Readonly<Record<AssistHandoffRecord["reason"], string>> = {
  change: "Handed to the agent: a change to propose.",
  analysis: "Handed to the agent: an analysis.",
  multi_part: "Handed to the agent: several asks at once.",
};
/** What the runtime's handoff port takes: why, what to do, and whether code (not the model) decided it. */
export interface HandoffRequest { reason: AssistHandoffRecord["reason"]; task: string; forced: boolean }

/**
 * A decision's reason code as the brief notice may carry it (contracts ext/present.ts REASON_CODE_RE): one code-shaped
 * token, else null. The reads already drop a free-text reason; the notice checks again, so a decider's words never
 * reach the prompt's instruction channel.
 */
export const BRIEF_REASON_CODE_RE = REASON_CODE_RE;
const briefReasonCode = reasonCodeOf;

/**
 * The code fields of a decision brief (tasks.brief), for the notice that tells the model about it: the run id, the
 * counts, and per proposal its id, command, status, decision code and time. Free text stays out (see the caller), and
 * a reason code that is not code-shaped reads as null.
 */
export function briefCodeFields(data: unknown): Record<string, unknown> {
  const d = (data && typeof data === "object" ? data : {}) as { run_id?: unknown; counts?: unknown; proposals?: unknown };
  const rows = Array.isArray(d.proposals) ? d.proposals as Record<string, unknown>[] : [];
  return {
    run_id: d.run_id ?? null, counts: d.counts ?? null,
    proposals: rows.map((r) => ({ id: r.id ?? null, command: r.command ?? null, status: r.status ?? null, reason_code: briefReasonCode(r.reason_code), decided_at: r.decided_at ?? null })),
  };
}

function parseArgs(json: string): unknown {
  try { return json.trim() ? JSON.parse(json) : {}; } catch { return undefined; }
}

/** A read's identity: the wire name and the canonical arguments. Unparseable arguments have none and never match. */
function readKey(name: string, args: unknown): string | null {
  return args === undefined ? null : `${name} ${canonicalJson(args ?? {})}`;
}

/**
 * Drive one run until it reaches waiting or a terminal state. Safe to call again after a requeue: the history is
 * rebuilt from the run's own rows, and the executor dedupes calls on (run, call id).
 */
export async function runLoop(deps: LoopDeps, handle: RunHandle): Promise<AgentRunRow> {
  // Telemetry (wave 4): one AGENT span per call, wrapping the loop below; a missing run or setup throws untraced.
  const r0 = await deps.store.getRun(handle.runId);
  const st0 = r0 && ["queued", "running", "waiting"].includes(r0.status) ? await deps.store.steps(r0.id) : [];
  const s0 = r0 ? setupOf(st0) : null;
  if (!r0 || !s0) return driveLoop(deps, handle, NOOP_LOOP_TRACE);
  return traceRun({
    run: r0, promptKind: s0.promptKind, allowlist: s0.allowlist, routineId: s0.routineId, principal: s0.principal ?? null,
    input: runInputOf(s0.text), prompt: frozenPrompt(s0.promptKind, s0.mode),
    // The run-start recall is shown once, on the segment that first assembles the pack (not again after a wake).
    recall: st0.some((s) => s.kind === "model_call") ? null : recallDocs(s0.text),
  }, (lt) => driveLoop(deps, handle, lt));
}

/**
 * Telemetry for the runtime's zero-token wake (runtime.ts wake), which finishes a waiting run in code without runLoop:
 * a short AGENT segment with a terminal CHAIN, joined to the run's other segments by weft.run_id and session.id.
 * Never throws: telemetry must not change how a wake ends.
 */
export async function traceWakeSegment(store: RunStore, runId: string, items: ChecklistState[] | null): Promise<void> {
  try {
    const run = await store.getRun(runId);
    const s = run ? setupOf(await store.steps(runId)) : null;
    if (!run || !s) return;
    await traceRun({
      run, promptKind: s.promptKind, allowlist: s.allowlist, routineId: s.routineId, principal: s.principal ?? null,
      input: runInputOf(s.text), prompt: frozenPrompt(s.promptKind, s.mode), segment: "zero_token_wake",
    }, (lt) => lt.stage("terminal", {
      "weft.status": run.status, "weft.terminal_reason": run.terminalReason, "weft.zero_token_wake": true,
      "weft.checklist_passed": items ? items.filter((i) => i.passed).length : null, "weft.checklist_total": items ? items.length : null,
    }, async () => run));
  } catch { /* telemetry only */ }
}

async function driveLoop(deps: LoopDeps, handle: RunHandle, lt: LoopTrace): Promise<AgentRunRow> {
  const { store, executor, provider, ledger } = deps;
  const wall = deps.wallNow ?? Date.now;
  let run = await store.getRun(handle.runId);
  if (!run) throw new Error(`runLoop: no agent_runs row ${handle.runId}`);
  if (!["queued", "running", "waiting"].includes(run.status)) return run;
  const steps = await store.steps(run.id);
  const setup = setupOf(steps);
  if (!setup) throw new Error(`runLoop: run ${run.id} has no context step`);
  const task = setup.mode === "task" && setup.promptKind === "chat";
  const budget = task ? TASK_BUDGET : BUDGETS[setup.promptKind];
  const stepBudget = run.budget.steps || budget.steps;
  // A provider or model priced far above Luna (Claude, Terra) gets a scaled run cap, here and in the ledger, or no step fits.
  const runCapScale = runCapScaleFor(provider.id, run.model);
  const usdBudget = (run.budget.usd || budget.usd) * runCapScale;
  const prompt = frozenPrompt(setup.promptKind, setup.mode);
  assertToolCap(setup.allowlist.length, `runLoop: run ${run.id} allowlist`);
  // The assist recipe is chat at the pointer: the same answer-by step, repairs and grounding, plus presentation tools.
  const assist = setup.promptKind === "assist";
  const chat = setup.promptKind === "chat" || assist;
  // A task answers by its segment's sixth step: a woken segment counts from the steps the run used before it.
  const answerBy = task ? Math.min(run.stepsUsed + TASK_BUDGET.answerBy, stepBudget) : chat ? Math.min(chatAnswerBy(), stepBudget) : stepBudget;
  const allowlist = (await executor.toolAllowlist?.(handle, setup.allowlist)) ?? setup.allowlist;   // wave 4: per-action deny
  const tools: ToolSpec[] = executor.registry.toolSpecs({ agentKind: run.kind, allowlist })
    .filter((t) => !(chat && CHAT_HIDDEN_TOOLS.has(t.name)));
  const offered = new Set(tools.map((t) => t.name));
  assertToolCap(tools.length, `runLoop: run ${run.id} tool specs`);
  const settings = { model: run.model, effort: run.effort, parallelToolCalls: true, store: false, toolChoice: "auto" };
  const pHash = prefixHash(prompt, tools, settings);
  let history = historyFromSteps(steps, provider.id);
  // Measured from this loop entry: a task that waited hours for a decision starts its woken segment with a full wall.
  const startedWall = wall();
  const failuresByTool = new Map<string, number>();
  // A task's repairs, refunds and its answer-now notice are per segment (each wake answers on its own); every other
  // run reads its whole history, as before. A segment starts after the run's last terminal row.
  const segStart = task ? steps.findLastIndex((s) => s.stage === "terminal") + 1 : 0;
  const scoped = task ? steps.slice(segStart) : steps;
  let corrected = scoped.some((s) => s.kind === "notice" && (s.result as { notice?: string } | null)?.notice === "repair");
  // Chat grounding repairs (FM3): one before the answer-by step, one reserved for an answer at or after it.
  const repairAt = scoped.flatMap((s) => {
    const a = s.kind === "notice" ? (s.result as { attrs?: { code?: string; at?: string } } | null)?.attrs : undefined;
    return a?.code === "UNGROUNDED" ? [a.at === "last" ? "last" : "early"] : [];
  });
  let earlyRepairUsed = repairAt.includes("early");
  let lastRepairUsed = repairAt.includes("last");
  // A post-repair batch of identical re-reads served from the run moves the answer-by step back by one, once. Never
  // past the step budget: an assist run answers by its last step, and a refund there would skip the last-step notice.
  let rereadRefunded = scoped.some((s) => s.kind === "recite" && (s.result as { served?: boolean } | null)?.served === true);
  let answerNowSent = scoped.some((s) => s.kind === "notice" && (s.result as { attrs?: { code?: string } } | null)?.attrs?.code === "ANSWER_NOW");
  let answerAt = Math.min(answerBy + (rereadRefunded ? 1 : 0), stepBudget);
  // Grounding evidence beyond the tool results: the person's own request and the run clock. The request counts only
  // when the run was untainted before its first model step (a tagged thread or a tainted suggestion carries other
  // people's text into it). The decision is stored on every chat assemble row; runEvidence reads the first one back, so
  // a resumed segment keeps it and the eval suite's G5 sees the same decision. The pack row is also an assemble row
  // but carries no decision, so it is skipped (before round 2 it was found first, and a resumed segment lost trust).
  // An assist run's request is the person's own composer text, stored apart from the screen text (setup.request): the
  // taint apps/api gives it for a page's untrusted labels (screen:*) or that its thread carries (thread:*) is about
  // what it may read, never about the words they typed, so neither makes their request stop counting. A handoff's chat
  // run carries the same words: the taint the handoff gives it (run:<the assist run>, or the thread's) keeps it from
  // proposing as freely, and its request counts when the assist run counted that same request.
  const storedTrust = requestTrustOf(steps);
  const handedFrom = setup.handoffFrom?.requestTrusted === true ? setup.handoffFrom.runId : null;
  const startState = async () => {
    const t = await executor.runState(handle).catch(() => ({ tainted: true, taintedBy: null }));
    const by = t.taintedBy ?? "";
    // A task the person asked for at the pointer carries the page's taint (screen:*) like the assist run it replaced.
    return !t.tainted || ((assist || task) && /^(?:screen|thread):/.test(by)) || (handedFrom !== null && (by === `run:${handedFrom}` || /^thread:/.test(by)));
  };
  const requestTrusted = !chat ? false
    : storedTrust !== null ? storedTrust
    : steps.some((s) => s.kind === "model_call") ? false
    : await startState();
  const clockAtStart = deps.clock.now();

  await store.updateRun(run.id, { status: "running" });
  run = { ...run, status: "running" };

  const append = async (s: Partial<NewStep> & Pick<NewStep, "stage" | "kind">) => {
    const row = await store.appendStep(run!.id, {
      parentN: null, callId: null, toolName: null, toolArgs: null, outcome: null, result: null, native: null, usage: null,
      costUsdMicros: 0, attempt: 1, requestId: null, prefixHash: null, timings: null, ...s,
    });
    // Rows with no span of their own around them get a CHAIN span after the fact (telemetry is a projection of the rows).
    if (row.stage === "admission" || row.stage === "assemble" || row.stage === "post") lt.row(row);
    return row;
  };

  // The spoken block of the model's last turn (contracts ext/spoken.ts), cut off its text before anything read it.
  let spokenDraft: string | null = null;
  /**
   * A chat run that answered (done, or waiting on the cards it filed) ends at once, keeping on its terminal row the
   * words it settled with no call (spoken.ts draftSpoken): the model's block when it passes the check, else none yet,
   * and the client asks for them only when voice needs them (POST /v1/agent/runs/:id/spoken). A grounded receipt's
   * draft was about the answer it replaced, so it has none; the cursor assistant's prompt writes no block and its line
   * is short, so it keeps code's summary.
   */
  const finish = (t: Terminal): Promise<AgentRunRow> => {
    const answered = chat && !!t.summary && (t.status === "done" || t.status === "waiting") && t.reason !== "HANDED_OFF";
    return end(t, answered ? draftSpoken(t.summary!, t.fallback === true ? null : spokenDraft, { code: assist }) : null);
  };
  const end = (t: Terminal, spoken: SpokenRecord | null): Promise<AgentRunRow> => lt.stage("terminal", { "weft.status": t.status, "weft.terminal_reason": t.reason, ...(t.fallback ? { "weft.grounding_fallback": true } : {}) }, async (span) => {
    const t0 = wall();
    const terminalStates: RunStatus[] = ["done", "failed", "refused", "escalated", "expired", "cancelled"];
    const endedAt = terminalStates.includes(t.status) ? deps.clock.now() : null;
    const state = await lt.guard("taint", { runId: run!.id }, () => executor.runState(handle).catch(() => null), (s) => ({
      "weft.tainted": s?.tainted ?? run!.tainted, "weft.tainted_by": s?.taintedBy ?? run!.taintedBy, "weft.pending_proposals": s?.pendingProposalIds.length ?? null,
    }));
    await store.updateRun(run!.id, {
      status: t.status, terminalReason: t.reason, summary: t.summary ?? run!.summary, endedAt,
      tainted: state?.tainted ?? run!.tainted, taintedBy: state?.taintedBy ?? run!.taintedBy,
    });
    const row = await append({
      stage: "terminal", kind: "verify", outcome: "ok",
      result: { status: t.status, reason: t.reason, ms: wall() - t0, ...(t.fallback ? { groundingFallback: true } : {}), ...(t.handoff ? { handoff: t.handoff } : {}), ...(t.extra ?? {}), ...(spoken ? { spoken } : {}) },
      timings: emptyTimings(),
    });
    span.set({ "weft.step_n": row.n });
    return (await store.getRun(run!.id))!;
  });

  // What a chat answer is checked against, from this run's own rows (one helper shared with the eval suite's G5):
  // its results and proposals, the trusted request, the clock, and its echoed arguments. Model-authored text (run
  // feed updates) is never evidence: the answer cannot ground itself on it.
  const evidence = async () => runEvidence(await store.steps(run!.id), { now: clockAtStart });
  const allToolResults = async (): Promise<unknown[]> => (await evidence()).results;
  // Reads this run already made, by tool and canonical arguments (served again after a repair instead of re-run).
  // A task's woken segment counts only its own reads: a decision invalidates what was read before the wake (a card's
  // status, the record it changed), so a re-read after a repair runs again. Reads code issued (the decision brief)
  // are never served in place of the model's own.
  const reads = new Map<string, ToolOutcome>();
  for (const r of scoped) {
    if ((r.result as { codeIssued?: unknown } | null)?.codeIssued === true) continue;
    const o = (r.result as { outcome?: ToolOutcome } | null)?.outcome;
    const k = r.kind === "tool_call" && r.toolName ? readKey(r.toolName, r.toolArgs) : null;
    // Presentation calls are never served again: each one dispatches, so its words are checked every time.
    if (k !== null && !isPresentationTool(r.toolName ?? "") && o && o.ok && o.status === "done" && o.actionSeq === null && !(r.result as { servedFrom?: string } | null)?.servedFrom) reads.set(k, o);
  }

  /**
   * A chat answer (or an assist run's popover line) through the grounding guard: done when every number matches a
   * tool result; else one repair before the answer-by step and one reserved for an answer at or after it, inside the
   * hard budget (null: the loop goes on); else the grounded receipt.
   */
  const answerOrRepair = async (text: string, summary: string = text): Promise<AgentRunRow | null> => {
    const g = await lt.stage("post", {}, () => lt.guard("grounding", text, async () => { const ev = await evidence(); return check(text, ev.results, ev.opts); }, (r) => ({
      "weft.grounded": r.ok, "weft.unmatched": r.offending.join(", "),
    })));
    if (g.ok) return task ? taskEnd(summary) : finish({ status: "done", reason: "DONE", summary });
    const r0 = run!;
    const last = r0.stepsUsed >= answerAt;
    const canRepair = last ? !lastRepairUsed && r0.stepsUsed < stepBudget : !earlyRepairUsed;
    if (canRepair) {
      corrected = true;
      if (last) lastRepairUsed = true;
      else earlyRepairUsed = true;
      const notice = {
        notice: "repair" as const, attrs: { n: setup.nonce, code: "UNGROUNDED", ...(last ? { at: "last" } : {}) },
        text: last
          ? `These numbers do not match any tool result in this run: ${g.offending.join(", ")}. This is your last step: answer again from the tool results above without them; any tool call is not run.`
          : `These numbers do not match any tool result in this run: ${g.offending.join(", ")}. Read the source or remove them, then answer again.`,
      };
      await append({ stage: "post", kind: "notice", result: notice });
      history = [...history, { kind: "notice", ...notice }];
      return null;
    }
    const receipt = async () => {
      const summary = await groundedFallback(text, evidence);
      return task ? taskEnd(summary, true) : finish({ status: "done", reason: "DONE", summary, fallback: true });
    };
    return assist ? handOff({ reason: "analysis", task: requestText(), forced: true }, receipt) : receipt();
  };

  /** A narrated task's stop records why on its terminal row (the trace's state words read it; other runs unchanged). */
  const taskStop = (why: TaskStopWhy): { extra?: Record<string, unknown> } => (task ? { extra: { stop: why } } : {});
  /** The proposal ids this run filed (or found already waiting), in the order it filed them. */
  const filedIds = async (): Promise<string[]> => [...new Set((await store.steps(run!.id)).flatMap((s) => (s.kind === "tool_call" && s.outcome?.startsWith("pending:") ? [s.outcome.slice("pending:".length)] : [])))];
  /**
   * The cards this run filed itself (never one it found already waiting) that are decided, but that no decision brief
   * of this segment reported as decided.
   */
  const decidedUnread = async (): Promise<string[]> => {
    const now = await store.steps(run!.id);
    const seg = now.slice(now.findLastIndex((s) => s.stage === "terminal") + 1);
    const own = [...new Set(now.flatMap((s) => {
      const o = (s.result as { outcome?: { existing?: boolean } } | null)?.outcome;
      return s.kind === "tool_call" && s.outcome?.startsWith("pending:") && o?.existing !== true ? [s.outcome.slice("pending:".length)] : [];
    }))];
    if (!own.length) return [];
    const read = new Set(seg.flatMap((s) => {
      const o = (s.result as { outcome?: ToolOutcome } | null)?.outcome;
      const rows = s.toolName === "tasks__brief" && o?.ok && o.status === "done" ? ((o.data as { proposals?: { id?: unknown; status?: unknown }[] } | null)?.proposals ?? []) : [];
      return rows.filter((r) => r.status !== "pending" && typeof r.id === "string").map((r) => r.id as string);
    }));
    const pending = new Set((await executor.runState(handle).catch(() => ({ pendingProposalIds: own }))).pendingProposalIds);
    return own.filter((id) => !pending.has(id) && !read.has(id));
  };
  /**
   * How a task's segment ends once its answer is grounded (or replaced by the receipt): waiting while any card it
   * filed is pending, done with needsReply when the answer ends on a question, else done. The answer's "[prp_...]"
   * lines and its "Next:" line are parsed by code (only ids this run filed) for the Inbox finale.
   */
  const taskEnd = async (summary: string, fallback = false): Promise<AgentRunRow> => {
    const state = await executor.runState(handle).catch(() => ({ pendingProposalIds: [] as string[], tainted: true, taintedBy: null }));
    const filed = await filedIds();
    const lines = parseFinaleLines(summary, filed);
    const finale = { perCard: lines.perCard, after: lines.after, answer: lines.rest };
    if (state.pendingProposalIds.length > 0) return finish({ status: "waiting", reason: "WAITING_APPROVAL", summary, ...(fallback ? { fallback } : {}), extra: { finale } });
    // A card this run filed that a person decided while the segment was still working: the answer was written before
    // that decision and no brief of this segment read it, so the task waits and is woken at once (the runtime's
    // onTaskWaiting, through the waker's compare and set), and its next segment starts with the brief.
    if ((await decidedUnread()).length > 0) return finish({ status: "waiting", reason: "WAITING_APPROVAL", summary, ...(fallback ? { fallback } : {}), extra: { finale, decidedDuring: true } });
    const needsReply = /\?\s*$/.test(lines.rest || summary);
    return finish({ status: "done", reason: "DONE", summary, ...(fallback ? { fallback } : {}), extra: { finale, ...(needsReply ? { needsReply: true } : {}) } });
  };

  /** The person's request: stored on the context step (an assist run), else the pack's own request block, its last one. */
  const requestText = (): string => {
    if (typeof setup.request === "string") return setup.request.trim();
    const m = [...setup.text.matchAll(/<request>([\s\S]*?)<\/request>/g)].at(-1);
    return (m?.[1] ?? "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim();
  };
  /**
   * The cursor assistant never just gives up: a request it cannot finish (a change, an analysis past its steps, a
   * tool it does not have, an answer it cannot ground) goes to the full agent as a chat run in the same thread, and
   * the assist run ends done with HANDED_OFF and that run's id. Without a handoff port it ends with the receipt.
   */
  const handOff = async (h: HandoffRequest, otherwise: () => Promise<AgentRunRow>): Promise<AgentRunRow> => {
    // A person who stopped it (Escape, the close button) after the model step: nothing starts on their behalf.
    const cancelled = () => finish({ status: "cancelled", reason: "CANCELLED", summary: "Cancelled by a person." });
    if (deps.isCancelled(run!.id)) return cancelled();
    const to = deps.handoff ? await deps.handoff(run!, handle, h).catch(() => null) : null;
    // A cancel that landed while the port worked: the port starts no chat run once it sees one (and cancels one it
    // already started), so the run ends cancelled, never HANDED_OFF over the person's stop.
    if (deps.isCancelled(run!.id)) return cancelled();
    if (!to) return otherwise();
    // The summary is code's words: the task is model text no grounding check reads, so it stays on the handoff record
    // (the chat run gets it as its earlier turn) and never becomes this run's answer on the Agent page.
    return finish({ status: "done", reason: "HANDED_OFF", summary: HANDOFF_SUMMARY[h.reason], handoff: { to, reason: h.reason, forced: h.forced, task: h.task.slice(0, 600) } });
  };

  /**
   * A read code dispatches itself (never a model's call): a task's decision brief, the cards a batch just filed. It
   * runs through the executor like any call (allowlist, scope, grants, taint), is recorded as a tool_call step flagged
   * codeIssued (grounding evidence, a stay scene, never a model item) and returns the outcome.
   */
  const codeIssue = async (command: string, args: Record<string, unknown>, at: { stage: "assemble" | "post"; parentN: number | null; callId: string }) => {
    let outcome: ToolOutcome;
    try { outcome = await executor.exec(handle, { callId: at.callId, command, args }); } catch (e) {
      outcome = refusal("INTERNAL", `The executor failed: ${e instanceof Error ? e.message.slice(0, 200) : "error"}`);
    }
    const row = await append({
      stage: at.stage, kind: "tool_call", parentN: at.parentN, callId: at.callId, toolName: command.replace(".", "__"), toolArgs: args, outcome: outcomeCode(outcome),
      result: { output: outputFor(outcome, null), outcome, codeIssued: true }, timings: emptyTimings(),
    });
    return { outcome, row };
  };

  // A task's woken segment (and a reply that continues an earlier task) starts with the decision brief: code reads
  // what happened to each card from rows, records it, and tells the model in a structured notice (no decision note).
  const briefed = scoped.some((s) => s.kind === "tool_call" && s.toolName === "tasks__brief");
  const woken = task && segStart > 0;
  const continuing = task && !!setup.continuesRunId && !steps.some((s) => s.kind === "model_call");
  if ((woken || continuing) && !briefed) {
    const args = continuing && !woken ? { run_id: setup.continuesRunId! } : {};
    const { outcome, row } = await codeIssue("tasks.brief", args, { stage: "assemble", parentN: null, callId: `code_brief_${run.requeues}_${steps.length}` });
    if (outcome.ok && outcome.status === "done") {
      // The notice is the prompt's instruction channel, so it carries code fields only (ids, commands, statuses,
      // codes, times, counts). A proposal's headline, subject name, fields and what ran can carry text a tainted run
      // read: they stay in the code-issued step above, as grounding evidence, never in the notice.
      const notice = {
        notice: "decision" as const, attrs: { n: setup.nonce, code: "TASK_BRIEF", step: String(row.n), result_id: outcome.resultId },
        text: `Decision brief for this task (code-built from its proposals; read outcomes before you state them): ${canonicalJson(briefCodeFields(outcome.data))}`,
      };
      await append({ stage: "post", kind: "notice", result: notice });
      history = [...history, { kind: "notice", ...notice }];
    }
  }

  for (;;) {
    // Rule 1: cancelled by a person.
    if (deps.isCancelled(run.id)) return finish({ status: "cancelled", reason: "CANCELLED", summary: "Cancelled by a person." });

    // ---- admission
    const tAdm = wall();
    run = (await store.getRun(run.id))!;
    // Template steps (the deterministic fallback) are free and bounded by their script, so only model steps count.
    if (run.stepsUsed >= stepBudget && run.model !== "template") {
      const stop = () => finish({ status: "escalated", reason: "BUDGET_EXCEEDED", summary: `Stopped at the step budget (${stepBudget} model steps).`, ...taskStop("steps") });
      return assist ? handOff({ reason: "analysis", task: requestText(), forced: true }, stop) : stop();
    }
    if (wall() - startedWall > budget.minutes * 60_000) {
      return finish({ status: "escalated", reason: "BUDGET_EXCEEDED", summary: "Stopped at the wall-clock budget.", ...taskStop("time") });
    }
    // Chat: the step before the answer-by step tells the model to answer now (gate report item 3).
    if (chat && run.stepsUsed === answerAt - 1 && answerAt > 1 && !(task ? answerNowSent : history.some((h) => h.kind === "notice" && h.notice === "budget" && h.attrs.code === "ANSWER_NOW"))) {
      answerNowSent = true;
      const notice = { notice: "budget" as const, attrs: { n: setup.nonce, code: "ANSWER_NOW" }, text: assist
        ? "This is your last step. Answer now with presentation calls (ui__say, and a point or show if it helps) from the tool results above; any read in this step is not run."
        : "This is your last step. Write the answer now from the tool results above; any tool call in this step is not run." };
      await append({ stage: "post", kind: "notice", result: notice });
      history = [...history, { kind: "notice", ...notice }];
    }
    let attempt = 1;
    let maxOut = MAX_OUTPUT_TOKENS;
    let incompleteCount = 0;
    let result: ModelStepResult | null = null;
    let modelStepRow: RunStepRow | null = null;
    while (result === null) {
      const estInput = approxTokens(prompt) + approxTokens(JSON.stringify(tools)) + approxTokens(JSON.stringify(history));
      // A provider that is not live (scripted, templates) spends nothing: it still reserves and settles, at zero.
      // Reserve against the max_tokens the request will really carry (Claude raises it to its thinking floor).
      const sentOut = provider.outputTokensFor?.(maxOut) ?? maxOut;
      const reserveMicros = provider.live ? usdToMicros(reserveUsd(estInput, sentOut, deps.prices)) : 0;
      if (provider.live && run.costUsdMicros + reserveMicros > usdBudget * 1e6) {
        await append({ stage: "admission", kind: "verify", outcome: "refused:BUDGET_EXCEEDED", result: { cap: "run", reserveMicros }, timings: { ...emptyTimings(), admissionMs: wall() - tAdm } });
        return finish({ status: "escalated", reason: "BUDGET_EXCEEDED", summary: "Stopped before the per-run spend cap.", ...taskStop("spend") });
      }
      const rsv = await ledger.reserve({ runId: run.id, usdMicros: reserveMicros, model: run.model, live: provider.live, runCapScale });
      const admissionMs = wall() - tAdm;
      if (!rsv.ok) {
        await append({ stage: "admission", kind: "verify", outcome: "refused:BUDGET_EXCEEDED", result: { cap: rsv.cap, spentMicros: rsv.spentMicros, reserveMicros }, timings: { ...emptyTimings(), admissionMs } });
        return finish({ status: "escalated", reason: "BUDGET_EXCEEDED", summary: `Stopped by the ${rsv.cap} spend cap.`, ...taskStop(rsv.cap === "run" ? "spend" : rsv.cap === "live" ? "live" : "day") });
      }
      await append({ stage: "admission", kind: "verify", outcome: "ok", attempt, result: { reservationId: rsv.reservationId, reserveMicros, estInputTokens: estInput }, timings: { ...emptyTimings(), admissionMs } });

      // ---- assemble
      const tAsm = wall();
      const stepTimer = AbortSignal.timeout(deps.modelTimeoutMs);
      const cancel = deps.signalFor(run.id);
      const req: ModelStepRequest = {
        runId: run.id, agentKind: run.kind, model: run.model, frozenPrompt: prompt, tools, toolChoice: { mode: "auto" }, history,
        effort: run.effort, maxOutputTokens: maxOut, cacheKey: run.cacheKey,
        signal: cancel ? AbortSignal.any([cancel, stepTimer]) : stepTimer,
      };
      const assembleMs = wall() - tAsm;
      await append({ stage: "assemble", kind: "context", attempt, prefixHash: pHash, result: { items: history.length, estInputTokens: estInput, ...(chat ? { requestTrusted } : {}) }, timings: { ...emptyTimings(), assembleMs } });

      // ---- model
      const tModel = wall();
      const timeToLlmMs = tModel - tAdm;
      const modelStage = lt.begin("model", { "weft.attempt": attempt, "weft.prefix_hash": pHash });
      let res: ModelStepResult;
      try {
        res = await lt.llm(modelStage, req, provider.id, () => provider.step(req));
      } catch (e) {
        modelStage.fail(e instanceof Error ? e.message : String(e));
        modelStage.end();
        await ledger.settle(rsv.reservationId, 0);
        throw e; // scripted expectation failures and programming errors surface to the caller
      }
      // The loop's own step timer fired (not a cancel): that is a retryable timeout, whatever the provider called it.
      if (res.stop === "error" && stepTimer.aborted && !cancel?.aborted) {
        res = { ...res, error: { code: "PROVIDER_TIMEOUT", message: `no answer within the ${deps.modelTimeoutMs} ms step budget`, retryable: true } };
      }
      // A chat turn's spoken block is cut off here, from its text and its native items, before the step row, the
      // grounding check or the stored answer read them; it waits for the answer to be final (finish).
      if (chat && !assist) {
        const cut = splitSpoken(res.text);
        spokenDraft = cut.spoken;
        if (cut.answer !== res.text) res = { ...res, text: cut.answer, native: withoutSpoken(res.native) };
      }
      const modelMs = wall() - tModel;
      const usd = stepCostUsd(res.usage, deps.prices);
      // An AI Gateway cache HIT cost nothing (design 5.1): it settles at $0 and the step row says why.
      const cacheHit = (res as GatewayStepResult).gatewayCacheHit === true;
      const actualMicros = provider.live && !cacheHit ? usdToMicros(usd) : 0;
      lt.llmSettled(res, deps.prices, actualMicros);
      if (res.stop === "error" && res.usage.input === 0) await ledger.settle(rsv.reservationId, provider.live ? usdToMicros(reserveUsd(estInput, 0, deps.prices)) : 0);
      else await ledger.settle(rsv.reservationId, actualMicros);
      const tokens = addUsage(run.tokens, res.usage);
      const cost: number = run.costUsdMicros + (res.stop === "error" && res.usage.input === 0 && provider.live ? usdToMicros(reserveUsd(estInput, 0, deps.prices)) : actualMicros);
      run = { ...run, tokens, costUsdMicros: cost };
      await store.updateRun(run.id, { tokens, costUsdMicros: cost });
      const ok = res.stop === "tool_calls" || res.stop === "final";
      modelStepRow = await append({
        stage: "model", kind: "model_call", attempt, outcome: ok ? "ok" : "error", native: ok ? res.native : null,
        result: { provider: provider.id, stop: res.stop, text: res.text.slice(0, 2000), toolCalls: res.toolCalls.map((c) => c.name), error: res.error ?? null, refusal: res.refusal ?? null, servedBy: res.servedBy, ...(cacheHit ? { gatewayCache: "HIT" } : {}) },
        usage: res.usage, costUsdMicros: actualMicros, requestId: res.requestId, prefixHash: pHash,
        timings: { admissionMs, assembleMs, timeToLlmMs, modelMs, dispatchMs: 0, tokensPerSecond: modelMs > 0 && res.usage.output > 0 ? Math.round((res.usage.output / modelMs) * 1000) : null },
      });
      modelStage.set({ "weft.step_n": modelStepRow.n, "weft.outcome": ok ? "ok" : "error", "weft.stop": res.stop, "weft.request_id": res.requestId });
      if (res.stop === "error") modelStage.fail(`${res.error?.code ?? "error"}: ${res.error?.message ?? ""}`);
      modelStage.end();

      if (res.stop === "refusal") return finish({ status: "refused", reason: "REFUSED", summary: res.refusal?.text ?? res.text });
      if (res.stop === "incomplete") {
        incompleteCount++;
        if (incompleteCount >= 2) return finish({ status: "failed", reason: "MODEL_INCOMPLETE", summary: "The model ran out of output tokens twice." });
        maxOut = RETRY_OUTPUT_TOKENS;
        attempt++;
        continue;
      }
      if (res.stop === "error") {
        const consecutiveErrors: number = run.consecutiveErrors + 1;
        run = { ...run, consecutiveErrors };
        await store.updateRun(run.id, { consecutiveErrors });
        if (res.error?.code === "PROVIDER_CONFIG") return finish({ status: "failed", reason: "PROVIDER_DOWN", summary: "The model provider is not configured or refused the credentials." });
        if (res.error?.retryable && attempt < 3) { attempt++; continue; }
        if (consecutiveErrors >= 3 || !res.error?.retryable) return finish({ status: res.error?.retryable ? "failed" : "escalated", reason: res.error?.retryable ? "PROVIDER_DOWN" : "REPEATED_ERRORS", summary: `The model step failed: ${res.error?.code ?? "error"}.` });
        attempt++;
        continue;
      }
      result = res;
    }

    const stepsUsed = run.stepsUsed + 1;
    run = { ...run, stepsUsed, consecutiveErrors: 0 };
    await store.updateRun(run.id, { stepsUsed, consecutiveErrors: 0 });
    history = [...history, { kind: "model", provider: provider.id, native: result.native }];

    // A task's narration: the one line the model wrote beside a batch, checked against the results settled before this
    // step and the person's request. Only a grounded line, in an untainted run, is ever shown (under a caption). No
    // repair and no extra step; a tainted run writes no row at all.
    const why = result.text.trim().split(/\r?\n/)[0]?.trim() ?? "";
    if (task && result.toolCalls.length > 0 && why) {
      const t = await executor.runState(handle).catch(() => ({ tainted: true }));
      if (!t.tainted) {
        const ev = await evidence();
        const g = why.length <= NARRATION_MAX ? check(why, ev.results, ev.opts) : { ok: false };
        await append({ stage: "post", kind: "verify", parentN: modelStepRow!.n, outcome: "ok", result: { narration: why.slice(0, NARRATION_MAX), grounded: g.ok }, timings: emptyTimings() });
      }
    }

    // Chat after a grounding repair: a batch that only repeats reads this run already made is served from the run
    // (nothing is re-run) and, once per run, does not count toward the answer-by step (FM3, CH-02).
    const served = chat && (earlyRepairUsed || lastRepairUsed) && !rereadRefunded && result.toolCalls.length > 0
      ? result.toolCalls.map((c) => { const k = readKey(c.name, parseArgs(c.argumentsJson)); return k === null ? null : reads.get(k) ?? null; })
      : null;
    if (served && served.every((o) => o !== null)) {
      rereadRefunded = true;
      answerAt = Math.min(answerAt + 1, stepBudget);
      const batch = served as ToolOutcome[];
      const items = await deps.checklist(run);
      const plan = renderPlan(items, run.stepsUsed, stepBudget, run.costUsdMicros / 1e6);
      const toolOutputs = result.toolCalls.map((c, i) => ({
        callId: c.callId, name: c.name,
        output: canonicalJson({ ...batch[i]!, _weft_served: "Same call and arguments as earlier in this run: this is that stored result, not run again.", ...(i === batch.length - 1 ? { _weft_plan: plan } : {}) }),
      }));
      for (let i = 0; i < toolOutputs.length; i++) {
        const c = result.toolCalls[i]!;
        await append({
          stage: "dispatch", kind: "tool_call", parentN: modelStepRow!.n, callId: c.callId, toolName: c.name, toolArgs: parseArgs(c.argumentsJson), outcome: "ok",
          result: { output: toolOutputs[i]!.output, outcome: batch[i]!, servedFrom: (batch[i] as { resultId?: string }).resultId ?? null }, timings: emptyTimings(),
        });
      }
      history = [...history, { kind: "tool_outputs", outputs: toolOutputs }];
      await append({ stage: "post", kind: "recite", result: { plan, served: true, ms: 0, batchDispatchMs: 0 }, timings: emptyTimings() });
      continue;
    }

    // Chat at its answer-by step: the calls are not run; the person gets the grounded summary of what was read.
    // Text that comes with tool calls is a preamble ("Next I will read X"), never the answer, so it is not used.
    // An assist step of presentation calls only is the answer itself, so it still runs.
    const presentationOnly = assist && result.toolCalls.length > 0 && result.toolCalls.every((c) => isPresentationTool(c.name));
    // A handoff is the step's decision whatever else the step holds: the full agent continues from the request.
    const handoffCall = assist ? result.toolCalls.find((c) => c.name === "ui__handoff") : undefined;
    const modelHandoff = (): HandoffRequest => {
      const a = (parseArgs(handoffCall?.argumentsJson ?? "") ?? {}) as { reason?: string; task?: string };
      const reason = a.reason === "change" || a.reason === "analysis" || a.reason === "multi_part" ? a.reason : "multi_part";
      // The resolver's stand-in hands a change request off by code, not by a model's choice.
      return { reason, task: String(a.task ?? "").trim() || requestText(), forced: run!.model === "resolver" };
    };
    if (chat && result.toolCalls.length > 0 && run.stepsUsed >= answerAt && !presentationOnly) {
      const receipt = async () => {
        const summary = await groundedFallback(null, evidence);
        return task ? taskEnd(summary, true) : finish({ status: "done", reason: "DONE", summary, fallback: true });
      };
      // An assist run at its step cap with reads still pending continues as a chat run.
      return assist ? handOff(handoffCall ? modelHandoff() : { reason: "analysis", task: requestText(), forced: true }, receipt) : receipt();
    }
    // An assist step that asks for a tool the assist recipe does not have: the full agent has more, so it continues there.
    if (assist && result.toolCalls.some((c) => !offered.has(c.name))) {
      return handOff({ reason: "multi_part", task: requestText(), forced: true }, async () => finish({ status: "done", reason: "DONE", summary: await groundedFallback(null, evidence), fallback: true }));
    }

    // ---- dispatch
    if (result.toolCalls.length > 0) {
      const tDisp = wall();
      const dispatchStage = lt.begin("dispatch", { "weft.batch_size": result.toolCalls.length, "weft.parent_n": modelStepRow!.n });
      const toolSpans: ReturnType<LoopTrace["tool"]>[] = [];
      const outputs: { callId: string; name: string; outcome: ToolOutcome; row: NewStep }[] = [];
      let index = 0;
      for (const call of result.toolCalls) {
        index++;
        if (deps.isCancelled(run.id)) break;
        let outcome: ToolOutcome;
        let args: unknown = null;
        let threw = false;
        const tCall = wall();
        const toolSpan = lt.tool(dispatchStage, call.name, call.callId);
        toolSpans.push(toolSpan);
        if (!offered.has(call.name)) {
          // Defense in depth for harness 5.3: never dispatch a tool the run was not given (the executor refuses it too).
          outcome = refusal("UNAVAILABLE", `${call.name} is not one of this run's tools; it was not run.`, "Call only the tools listed for this run.");
        } else if (index > budget.toolCallsPerStep) {
          outcome = refusal("CALL_BUDGET", `At most ${budget.toolCallsPerStep} tool calls per step; this call was not run.`, "Emit fewer calls per turn.");
        } else {
          try {
            args = call.argumentsJson.trim() ? JSON.parse(call.argumentsJson) : {};
          } catch {
            args = null;
          }
          if (args === null && call.argumentsJson.trim() !== "null") {
            outcome = refusal("INVALID_INPUT", "The arguments are not valid JSON.", "Send one JSON object that matches the tool schema.");
          } else {
            try {
              outcome = await toolSpan.run(() => executor.exec(handle, { callId: call.callId, command: call.name, args }));
            } catch (e) {
              threw = true;
              outcome = refusal("INTERNAL", `The executor failed: ${e instanceof Error ? e.message.slice(0, 200) : "error"}`);
            }
          }
        }
        toolSpan.outcome(outcome, args, threw);
        if (!outcome.ok) failuresByTool.set(call.name, (failuresByTool.get(call.name) ?? 0) + 1);
        else if (outcome.status === "done" && outcome.actionSeq === null && !isPresentationTool(call.name)) { const k = readKey(call.name, args); if (k !== null) reads.set(k, outcome); }
        const consecutiveErrors: number = outcome.ok ? 0 : run.consecutiveErrors + 1;
        run = { ...run, consecutiveErrors };
        outputs.push({
          callId: call.callId, name: call.name, outcome,
          row: {
            stage: "dispatch", kind: "tool_call", parentN: modelStepRow!.n, callId: call.callId, toolName: call.name, toolArgs: args, outcome: outcomeCode(outcome),
            result: null, native: null, usage: null, costUsdMicros: 0, attempt: 1, requestId: null, prefixHash: null,
            timings: { ...emptyTimings(), dispatchMs: wall() - tCall },
          },
        });
      }
      // Every call id gets an output, including calls skipped by a cancellation.
      for (const call of result.toolCalls.slice(outputs.length)) {
        const skipped = lt.tool(dispatchStage, call.name, call.callId);
        skipped.outcome(refusal("CANCELLED", "The run was cancelled before this call ran."), null);
        toolSpans.push(skipped);
        outputs.push({ callId: call.callId, name: call.name, outcome: refusal("CANCELLED", "The run was cancelled before this call ran."), row: { stage: "dispatch", kind: "tool_call", parentN: modelStepRow!.n, callId: call.callId, toolName: call.name, toolArgs: null, outcome: "error", result: null, native: null, usage: null, costUsdMicros: 0, attempt: 1, requestId: null, prefixHash: null, timings: emptyTimings() } });
      }
      await store.updateRun(run.id, { consecutiveErrors: run.consecutiveErrors });
      dispatchStage.end();

      // ---- post: recite from observed state into the last output of the batch
      const tPost = wall();
      const items = await deps.checklist(run);
      if (items) await store.updateRun(run.id, { checklist: items });
      const plan = renderPlan(items, run.stepsUsed, stepBudget, run.costUsdMicros / 1e6);
      // Whether this batch ends the run: presentation calls that all succeeded are the answer, and an accepted ui.handoff
      // hands it on. A popover line sent in any other batch (beside reads, or beside a refused show or a call past the
      // step's cap) is not the answer: the run goes on to the model, and only a line it ends with reaches the popover,
      // so the model is told it was not shown.
      const endsHere = (presentationOnly && outputs.every((o) => o.outcome.ok)) || (!!handoffCall && !!outputs.find((o) => o.callId === handoffCall.callId)?.outcome.ok);
      const sayHeld = assist && !endsHere;
      const toolOutputs = outputs.map((o, i) => {
        const shown = sayHeld && o.name === "ui__say" && o.outcome.ok && o.outcome.status === "done" ? { ...o.outcome, summary: presentationOnly ? SAY_NOT_SHOWN : SAY_HELD } : o.outcome;
        return { callId: o.callId, name: o.name, output: outputFor(shown, i === outputs.length - 1 ? plan : null) };
      });
      for (let i = 0; i < outputs.length; i++) {
        // records.get: the read it resolved to is recorded beside the alias the model called (the executor's rewrite).
        const resolvedTool = (outputs[i]!.outcome as { resolvedTool?: unknown }).resolvedTool;
        const row = await append({ ...outputs[i]!.row, result: { output: toolOutputs[i]!.output, outcome: outputs[i]!.outcome, ...(typeof resolvedTool === "string" ? { resolvedTool } : {}) } });
        toolSpans[i]?.end(row);
      }
      history = [...history, { kind: "tool_outputs", outputs: toolOutputs }];
      await append({ stage: "post", kind: "recite", result: { plan, ms: wall() - tPost, batchDispatchMs: tPost - tDisp }, timings: { ...emptyTimings(), dispatchMs: tPost - tDisp } });
      // A task batch that filed cards: code reads them back (code-built rows from their stored previews), so the answer's
      // per-card lines are grounded on what the card says, with no model step.
      const filedNow = task ? [...new Set(outputs.flatMap((o) => (o.outcome.ok && o.outcome.status === "pending_approval" ? [o.outcome.proposalId] : [])))] : [];
      if (filedNow.length) await codeIssue("proposals.get", { proposal_ids: filedNow.slice(0, 6) }, { stage: "post", parentN: modelStepRow!.n, callId: `code_cards_${modelStepRow!.n}` });
      // An assist batch's accepted presentation calls, whatever else the batch holds: their words (the popover line,
      // walkthrough text and labels, pointer labels) are checked against this run's results now, and the marker says
      // whether the client may play them. A batch with no marker, or one marked withheld, never reaches the screen.
      const accepted = assist ? result.toolCalls.filter((c) => isPresentationTool(c.name) && outputs.find((o) => o.callId === c.callId)?.outcome.ok) : [];
      // The batch's presentation marker: withheld means nothing of it reached the screen.
      let withheld = false;
      if (accepted.length) {
        const words = presentationText(accepted);
        const g = words ? await (async () => { const ev = await evidence(); return check(words, ev.results, ev.opts); })() : { ok: true, offending: [] as string[] };
        withheld = !g.ok;
        await append({ stage: "post", kind: "verify", parentN: modelStepRow!.n, outcome: "ok", result: { presentation: g.ok ? "grounded" : "withheld", offending: g.offending }, timings: emptyTimings() });
        // Withheld in a step the run goes on from (beside reads, or beside a refusal), the model learns its words were
        // not shown, as a repair would tell it; a step that ends here gets the repair itself or hands off, below. It
        // spends no repair: its answer is still to come.
        if (!g.ok && !endsHere) {
          const notice = {
            notice: "repair" as const, attrs: { n: setup.nonce, code: "WITHHELD" },
            text: `Nothing from those presentation calls was shown: these numbers match no tool result in this run: ${g.offending.join(", ")}. Show and answer again from the results above.`,
          };
          await append({ stage: "post", kind: "notice", result: notice });
          history = [...history, { kind: "notice", ...notice }];
        }
      }

      if (deps.isCancelled(run.id)) return finish({ status: "cancelled", reason: "CANCELLED", summary: "Cancelled by a person." });
      // An accepted ui.handoff ends the assist run, even beside reads (they ran and are recorded; the chat run reads again).
      if (handoffCall && outputs.find((o) => o.callId === handoffCall.callId)?.outcome.ok) {
        return handOff(modelHandoff(), async () => finish({ status: "done", reason: "DONE", summary: "I could not hand this to the agent. Ask it on the Agent page." }));
      }
      // The assist recipe's one decision per step: a step of presentation calls that all succeeded is the answer, so
      // the run ends here with no further model call. Its popover line (ui.say) is checked like a chat answer; without
      // one the summary says what was shown. A refused call goes back to the model like any refusal.
      if (presentationOnly && outputs.every((o) => o.outcome.ok)) {
        const say = result.toolCalls.find((c) => c.name === "ui__say");
        const line = say ? String(((parseArgs(say.argumentsJson) ?? {}) as { text?: unknown }).text ?? "").trim() : "";
        // A step that only moved the view, with no popover line, while steps remain: the model is asked once to say in
        // one line what it showed and why (no repair is spent); the effects already played. On a second miss, or at
        // the last step, the answer is code's past-tense line for the moves (never an executor's internal summary).
        const askedBefore = scoped.some((x) => x.kind === "notice" && (x.result as { attrs?: { code?: string } } | null)?.attrs?.code === "ANSWER_REQUIRED")
          || history.some((h) => h.kind === "notice" && h.attrs.code === "ANSWER_REQUIRED");
        // Only after a view that played: a withheld one goes to the grounding repair below, which names its figures,
        // so the model never narrates a pointer or walkthrough the person did not see.
        if (!line && !withheld && !askedBefore && run.stepsUsed < stepBudget && run.model !== "resolver") {
          const notice = { notice: "repair" as const, attrs: { n: setup.nonce, code: "ANSWER_REQUIRED" }, text: ASSIST_COPY.answerRequired };
          await append({ stage: "post", kind: "notice", result: notice });
          history = [...history, { kind: "notice", ...notice }];
          continue;
        }
        // Everything the batch shows is read like the popover line (a walkthrough's text and labels, the pointer's
        // labels): their figures must come from this run's results.
        const words = presentationText(result.toolCalls);
        const shown = shownLine(outputs.flatMap((o) => (o.outcome.ok && o.outcome.status === "done" ? [String((o.outcome.data as { effect?: unknown } | null)?.effect ?? "")] : [])));
        if (!words) return finish({ status: "done", reason: "DONE", summary: shown });
        const settled = await answerOrRepair(words, line || shown);
        if (settled) return settled;
        continue;
      }
      // Rule 5: 3 consecutive errors or 3 failures of the same tool.
      if (run.consecutiveErrors >= 3 || [...failuresByTool.values()].some((n) => n >= 3)) {
        return finish({ status: "escalated", reason: "REPEATED_ERRORS", summary: "Stopped after repeated tool errors." });
      }
      continue;
    }

    // ---- the model ended its turn with no function calls (rule 6)
    const text = result.text.trim();
    if (chat) {
      // A turn with no words and no call is not an answer (measured on the live model after a read, 2026-10-26): the
      // model is asked once to answer from what it read, with no repair spent; a second empty turn, or one at the last
      // step, ends on the grounded receipt rather than an empty answer.
      if (!text) {
        const askedEmpty = history.some((h) => h.kind === "notice" && h.attrs.code === "EMPTY_ANSWER");
        if (!askedEmpty && run.stepsUsed < stepBudget) {
          const notice = { notice: "repair" as const, attrs: { n: setup.nonce, code: "EMPTY_ANSWER" }, text: assist ? EMPTY_ANSWER_NOTICE.assist : EMPTY_ANSWER_NOTICE.chat };
          await append({ stage: "post", kind: "notice", result: notice });
          history = [...history, { kind: "notice", ...notice }];
          continue;
        }
        const summary = await groundedFallback(null, evidence);
        return task ? taskEnd(summary, true) : finish({ status: "done", reason: "DONE", summary, fallback: true });
      }
      const settled = await answerOrRepair(text);
      if (settled) return settled;
      continue;
    }
    const items = await deps.checklist(run);
    if (items) await store.updateRun(run.id, { checklist: items });
    const state = await executor.runState(handle);
    const allPass = !items || items.every((i) => i.passed);
    if (allPass) {
      // Harness 4.3: what a person reads about a routine run comes from its results and proposals, never the prose.
      if (state.pendingProposalIds.length > 0) return finish({ status: "waiting", reason: "WAITING_APPROVAL", summary: await routineSummary(allToolResults) });
      return finish({ status: "done", reason: "DONE", summary: await routineSummary(allToolResults) });
    }
    if (!corrected) {
      corrected = true;
      const failing = items!.filter((i) => !i.passed).map((i) => i.label);
      const notice = { notice: "repair" as const, attrs: { n: setup.nonce, code: "NOT_DONE" }, text: `The checklist is not complete. Still open: ${failing.join("; ")}.` };
      await append({ stage: "post", kind: "notice", result: notice });
      history = [...history, { kind: "notice", ...notice }];
      continue;
    }
    const failing = (items ?? []).filter((i) => !i.passed).map((i) => i.label);
    return finish({ status: "escalated", reason: "NOT_DONE", summary: `The routine ended with open checklist items: ${failing.join("; ") || "unknown"}. ${await routineSummary(allToolResults)}` });
  }
}

/** A routine run's summary from its effects and proposals (harness 4.3), e.g. "Proposed Update CA SUI ... (prp_0001)". */
// Proposals come first (they are what a person must decide), and a cut list says how many it left out, so a run with
// eight saved notes never hides its proposals (review of e83fd89, round 2 O2).
export const ROUTINE_SUMMARY_PARTS = 8;
export async function routineSummary(results: () => Promise<unknown[]>): Promise<string> {
  const rs = (await results()) as { resultId?: string; summary?: string; proposalId?: string; title?: string; actionSeq?: number | null; existing?: boolean }[];
  // A call that matched an open proposal filed nothing (fix group duplicate-proposal): the summary says it was already there.
  const seen = new Set<string>();
  const proposed = rs.filter((r) => r.proposalId && !seen.has(r.proposalId) && seen.add(r.proposalId));
  const proposals = proposed.map((r) => `${r.existing ? "Already waiting for approval:" : "Proposed"} ${r.title ?? "a change"} (${r.proposalId})`);
  const actions = rs.filter((r) => r.resultId && r.actionSeq !== null && r.actionSeq !== undefined).map((r) => `${r.summary ?? "Done"} (#${r.actionSeq})`);
  const parts = [...proposals, ...actions];
  if (!parts.length) return "Checked; nothing needed a change.";
  // One part over the cap is shown rather than counted; past that, the cut list names what it left out by kind, so a
  // run with eight proposals and one write never reads as nine proposals ("and 1 more").
  if (parts.length <= ROUTINE_SUMMARY_PARTS + 1) return parts.join("; ");
  const shown = parts.slice(0, ROUTINE_SUMMARY_PARTS);
  const moreProposals = Math.max(0, proposals.length - ROUTINE_SUMMARY_PARTS);
  const moreActions = parts.length - ROUTINE_SUMMARY_PARTS - moreProposals;
  const left = [
    moreProposals ? `${moreProposals} more ${moreProposals === 1 ? "proposal" : "proposals"}` : null,
    moreActions ? `${moreActions} ${moreProposals ? "" : "more "}${moreActions === 1 ? "change" : "changes"} that ran` : null,
  ].filter(Boolean).join(" and ");
  return `${shown.join("; ")}; and ${left}`;
}

const MAX_RECEIPT_LINES = 8;

/** Sentences of a draft answer, split after ., ! or ? followed by whitespace, and at line breaks. */
function sentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+(?=[A-Z0-9*"(\[-])|\n+/).map((x) => x.trim()).filter(Boolean);
}

/**
 * The grounded receipt (harness 4.8) when an answer stays ungrounded. It leads with what can be shown: the draft's
 * sentences that pass the checker on their own, with a count of those left out, then the results it read. The whole
 * receipt passes the same checker; a line that does not is dropped, and if the joined text still fails, only the
 * results are shown.
 */
async function groundedFallback(draft: string | null, ev: () => Promise<RunEvidence>): Promise<string> {
  const { results, opts } = await ev();
  const ok = (t: string) => check(t, results, opts).ok;
  const rs = results as { resultId?: string; summary?: string; proposalId?: string; title?: string }[];
  const lines = rs.slice(0, MAX_RECEIPT_LINES)
    .map((r) => (r.resultId ? `- ${r.summary ?? "result"} (${r.resultId})` : `- ${r.title ?? "proposal"} (${r.proposalId})`))
    .filter(ok);
  const read = lines.length ? `What I read:\n${lines.join("\n")}` : "";
  const parts = draft ? sentences(draft) : [];
  const kept = parts.filter(ok);
  const left = parts.length - kept.length;
  const candidates: string[] = [];
  if (kept.length) {
    const note = left > 0 ? `I left out ${left} statement${left === 1 ? "" : "s"} whose figures I could not match to a record in this run.` : "";
    candidates.push([kept.join(" "), note, read].filter(Boolean).join("\n\n"));
  }
  if (lines.length) {
    const lead = draft
      ? "I could not match the figures in my answer to the records I read, so here is what those records say."
      : "I ran out of steps before I could finish the answer, so here is what the records I read say.";
    candidates.push(`${lead}\n\n${read}`);
  }
  for (const c of candidates) if (ok(c)) return c;
  return "I could not verify my answer against any tool result, so I am not showing it.";
}
