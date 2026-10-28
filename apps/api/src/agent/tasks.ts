// Narrated tasks (packages/contracts/src/ext/present.ts): the API side. A task is a chat run in mode "task" that ends
// waiting while the cards it filed are pending, and continues once a person decides them ("and then so on").
// - The decision wake: a listener beside the routines' one on executor.human.onProposalDecided (expiry fires it too,
//   and so does a newer proposal superseding a card, as a system decision).
//   It acts only for a task run that is waiting, once none of its proposals is pending, after a short debounce (an
//   approve and a deny a second apart give one segment and one admission). The wake itself is exactly once per round
//   (the runtime's compare and set on the run's requeues), a boot rescan wakes tasks a restart left with every card
//   decided, and before a wake the person's access and the task's spend are checked again, then the host's admission
//   (RunAdmission task_continue: the rows budget, the kill switch and RL_RUN on hosted). A refusal leaves the task
//   waiting with code words.
// - Continue now (POST /v1/agent/runs/:id/continue) wakes a waiting task with cards still pending; it decides nothing.
//   On the last round it has no round to start: it is ignored, and the cards stay the person's to finish.
// - The trace's task parts: the scenes (code-derived, then checked against the viewer's grants, read scope and the
//   proposals they may see), the Inbox finale of a waiting segment and the task's state words.
import { and, asc, desc, eq } from "drizzle-orm";
import type { ApprovalCardW3, ExecutorBundle, ProposalDecided, RunStepRow } from "@weft/contracts";
import { agentRuns, execRuns, principals, proposals, settings, type Db } from "@weft/db";
import { createRunStore, runCapScaleFor, type WeftAgentRuntime } from "@weft/agent";
import { auditScopeFor, proposalVisible } from "@weft/core";
import { approvalCardOf, checkSceneRoute, executorInternals, routedApprovers, untrustedFlagging } from "@weft/executor";
import type { RunAdmission } from "../../../../packages/contracts/src/ext/cf-platform";
import {
  FINALE_COPY, NOT_OPEN_CAPTION, OUTCOME_LINES, TASK_ROUNDS, TASK_STOP_WORDS, dwellFor, scenesOf, type Scene, type SceneStep, type TaskFinale, type TaskInfo, type TaskStopWhy,
} from "../../../../packages/contracts/src/ext/present";
import { checkRoute, ID_LIST_MAX } from "../../../../packages/contracts/src/ext/assist";
import { canDecideProposal } from "../../../../packages/contracts/src/ext/fx-approvals";
import { chatCanPropose } from "./chat-allowlist";

/** The debounce between the last card decided and the wake (spec 8.1). */
export const TASK_WAKE_DEBOUNCE_MS = 3_000;
/**
 * Below this much of the run cap left, a task stops (BUDGET_EXCEEDED, stop `spend`) rather than starting a segment it
 * cannot finish: the run cap never resets, so a pause would have nothing to wait for (SPEC 9.13).
 */
export const TASK_MIN_HEADROOM_USD = 0.01;
export { TASK_ROUNDS };

type ProposalRow = typeof proposals.$inferSelect;
const parse = <T>(s: string | null | undefined, d: T): T => { if (!s) return d; try { return JSON.parse(s) as T; } catch { return d; } };
type TaskSetup = { mode?: string; canPropose?: boolean; continuesRunId?: string; promptKind?: string };
const setupOfSteps = (steps: readonly RunStepRow[]): TaskSetup | null =>
  (steps.find((s) => s.kind === "context" && (s.result as { pack?: boolean } | null)?.pack)?.result as TaskSetup | undefined) ?? null;

export interface TaskWaker {
  onProposalDecided(p: ProposalDecided): Promise<void>;
  /**
   * A task's segment settled waiting (the runtime's onTaskWaiting, after the status is written): when none of its
   * cards is pending (one was decided while the segment worked, or in the moment before the status was written), it
   * is woken through the same debounce and compare and set as a decision, so it is never left waiting on nothing.
   */
  onTaskWaiting(runId: string): Promise<void>;
  /** Continue now: wake a waiting task even with cards still pending (never decides anything). */
  continueNow(runId: string): Promise<"requeued" | "escalated" | "ignored" | "paused">;
  /** Boot: wake the waiting tasks whose cards were all decided while the process was down. */
  rescan(): Promise<number>;
  /** Waits for the scheduled wakes (tests) and stops the timers. */
  flush(): Promise<void>;
  close(): void;
}

/**
 * What the waker reads of the spend ledger. `spent` is every ledger's; the Node ledger adds its caps and committed
 * totals (settled plus open), the hosted one (bound to the lease's visitor and IP hash) its status with the KV caps.
 */
export interface TaskWakerLedger {
  spent(scope: { runId?: string }): Promise<number>;
  caps?: { runUsd: number; dayUsd: number; liveUsd?: number | null };
  committed?(scope: { day?: string; runId?: string; live?: boolean }): Promise<{ settledMicros: number; openMicros: number }>;
  status?(): Promise<{
    caps: { runUsd: number; dayUsd: number; liveUsd?: number | null; visitorDayUsd?: number; ipDayUsd?: number; neuronsDay?: number };
    spentMicros: { day: number; visitor: number | null; ip: number | null; live?: number };
    neurons?: { used: number };
  }>;
}

export interface TaskWakerDeps {
  db: Db;
  agent: WeftAgentRuntime;
  ledger: TaskWakerLedger;
  admitRun?: RunAdmission;
  debounceMs?: number;
  /** The provider id and model a run's cap is scaled by (Claude and Terra get a larger cap, as in the loop). */
  capScale?: (run: { provider: string; model: string }) => number;
}

const PAUSED: Record<string, string> = { RATE_LIMITED: FINALE_COPY.pausedRate, DEMO_LIMIT: FINALE_COPY.pausedDay, SHOWCASE_LIMIT: FINALE_COPY.pausedDay, AGENT_PAUSED: FINALE_COPY.pausedAgent };

export function createTaskWaker(deps: TaskWakerDeps): TaskWaker {
  const store = createRunStore(deps.db);
  const timers = new Map<string, { timer: ReturnType<typeof setTimeout>; proposalId: string | undefined }>();
  const inflight = new Set<Promise<unknown>>();
  const debounce = deps.debounceMs ?? TASK_WAKE_DEBOUNCE_MS;
  const track = <T>(p: Promise<T>): Promise<T> => { inflight.add(p); void p.finally(() => inflight.delete(p)).catch(() => undefined); return p; };

  const pendingOf = async (runId: string) => (await deps.db.select({ id: proposals.id }).from(proposals).where(and(eq(proposals.proposerRunId, runId), eq(proposals.status, "pending")))).map((r) => r.id);
  const isTask = async (runId: string) => {
    const run = await store.getRun(runId);
    if (!run || run.status !== "waiting") return null;
    if (run.mode === "task") return run;
    return setupOfSteps(await store.steps(runId))?.mode === "task" ? run : null;
  };

  /** The task's latest code note since its last terminal row (a pause), or null. */
  const latestNote = (steps: readonly RunStepRow[]): string | null => {
    const at = steps.findLastIndex((s) => s.stage === "terminal");
    return [...steps.slice(at + 1)].reverse().map((s) => (s.result as { taskNote?: { code?: string } } | null)?.taskNote?.code).find((c): c is string => typeof c === "string") ?? null;
  };
  /** Records a pause once: the same code again (a rescan, a second refusal) adds no row. */
  const note = async (runId: string, code: string, text: string) => {
    if (latestNote(await store.steps(runId)) === code) return;
    await deps.agent.noteTask(runId, { code, text });
  };

  /**
   * Which cap the task's next step would not fit under, or null when it fits: the run cap and the cumulative live cap
   * never reset (the task stops), the day, visitor, IP and neuron caps clear tomorrow (it pauses).
   */
  async function spendFor(run: { id: string; budget: { usd: number }; provider: string; model: string }, steps: readonly RunStepRow[]): Promise<"run" | "live" | "day" | null> {
    // The next step reserves at least what the last one did (its history only grows); a run that never reserved
    // anything (scripted, templates) is held to the minimum headroom alone, as before.
    const reserved = steps.filter((s) => s.stage === "admission" && s.kind === "verify" && s.outcome === "ok").map((s) => Number((s.result as { reserveMicros?: unknown } | null)?.reserveMicros) || 0);
    const est = Math.max(0, ...reserved);
    const need = Math.max(est, TASK_MIN_HEADROOM_USD * 1e6);
    const scale = Math.max(1, deps.capScale?.(run) ?? 1);
    const status = deps.ledger.status ? await deps.ledger.status().catch(() => null) : null;
    const caps = status?.caps ?? deps.ledger.caps ?? null;
    const runCap = Math.min(run.budget.usd, caps?.runUsd ?? Infinity) * scale * 1e6;
    const committed = deps.ledger.committed
      ? await deps.ledger.committed({ runId: run.id }).then((t) => t.settledMicros + t.openMicros).catch(() => 0)
      : await deps.ledger.spent({ runId: run.id }).catch(() => 0);
    if (committed + need > runCap) return "run";
    if (est <= 0 || !caps) return null;
    if (status) {
      const over = (spent: number | null | undefined, cap: number | null | undefined) => spent != null && cap != null && Number.isFinite(cap) && spent + est > cap * 1e6;
      if (over(status.spentMicros.live, status.caps.liveUsd)) return "live";
      if (over(status.spentMicros.day, caps.dayUsd) || over(status.spentMicros.visitor, status.caps.visitorDayUsd) || over(status.spentMicros.ip, status.caps.ipDayUsd)) return "day";
      // Workers AI counts neurons against its own day cap (no estimate in neurons: a cap already used up pauses).
      const neuronsDay = status.caps.neuronsDay;
      if (run.provider === "workers_ai" && status.neurons && neuronsDay !== undefined && Number.isFinite(neuronsDay) && status.neurons.used >= neuronsDay) return "day";
      return null;
    }
    if (deps.ledger.committed && caps.liveUsd != null && Number.isFinite(caps.liveUsd)) {
      const live = await deps.ledger.committed({ live: true }).then((t) => t.settledMicros + t.openMicros).catch(() => 0);
      if (live + est > caps.liveUsd * 1e6) return "live";
    }
    if (deps.ledger.committed) {
      const day = await deps.ledger.committed({ day: new Date().toISOString().slice(0, 10) }).then((t) => t.settledMicros + t.openMicros).catch(() => 0);
      if (day + est > caps.dayUsd * 1e6) return "day";
    }
    return null;
  }

  /**
   * `force`: Continue now (cards may still be pending). `admitted`: the request that asked for it already passed the
   * host's door (POST .../continue is a model admission route on hosted), so it is not admitted twice.
   */
  async function wake(runId: string, why: { proposalId?: string; force?: boolean; admitted?: boolean }): Promise<"requeued" | "escalated" | "ignored" | "paused"> {
    const run = await isTask(runId);
    if (!run) return "ignored";
    if (!why.force && (await pendingOf(runId)).length > 0) return "ignored";
    // The person's access, read again: a task never continues for someone who can no longer read what it reads.
    const [er] = await deps.db.select({ onBehalfOf: execRuns.onBehalfOf }).from(execRuns).where(eq(execRuns.id, runId)).limit(1);
    const [who] = er?.onBehalfOf ? await deps.db.select({ grantsJson: principals.grantsJson, kind: principals.kind }).from(principals).where(eq(principals.id, er.onBehalfOf)).limit(1) : [];
    const grants = parse<Record<string, string>>(who?.grantsJson, {});
    // A task that was given proposal tools continues only while proposing is still on (its tool list is frozen).
    const setup = setupOfSteps(await store.steps(runId));
    const proposeGone = setup?.canPropose === true && !(await chatCanPropose(deps.db));
    if (!who || who.kind !== "human" || !Object.values(grants).some((g) => g && g !== "none") || proposeGone) {
      await deps.agent.stopTask(runId, { reason: "ACCESS_CHANGED", summary: FINALE_COPY.accessChanged });
      return "escalated";
    }
    // Rounds and steps, before anything is spent or admitted: a task with none left stops in code, in words that say so.
    const out = (stop: TaskStopWhy) => deps.agent.stopTask(runId, { reason: "BUDGET_EXCEEDED", summary: FINALE_COPY.stopped(TASK_STOP_WORDS[stop]), stop }).then(() => "escalated" as const);
    // Continue now on the last round, with cards still pending, has no round to start: the cards stay the person's,
    // and deciding them ends the task (the finale says so). It never stops the task from under its pending cards.
    if (run.requeues + 1 >= TASK_ROUNDS) return why.force && (await pendingOf(runId)).length > 0 ? "ignored" : out("rounds");
    if (run.stepsUsed >= run.budget.steps) return out("steps");
    // Spend, the way the loop will check it: the next step's reservation against the run cap (the run's budget and
    // the ledger's cap, scaled as in the loop, cumulative over the segments), then the day, visitor and IP caps. The
    // run cap and the live cap never reset, so a task they leave no room for stops; a day cap clears tomorrow, so the
    // task pauses.
    const spend = await spendFor(run, await store.steps(runId));
    if (spend === "run") return out("spend");
    if (spend === "live") return out("live");
    if (spend === "day") return (await note(runId, "PAUSED_DAY", FINALE_COPY.pausedDay), "paused");
    if (deps.admitRun && !why.admitted) {
      const a = await deps.admitRun({ kind: "task_continue", fromRunId: runId, ...(why.proposalId ? { proposalId: why.proposalId } : {}) }).catch(() => ({ ok: false as const, code: "RATE_LIMITED", message: "" }));
      if (!a.ok) {
        await note(runId, `PAUSED_${a.code}`, PAUSED[a.code] ?? FINALE_COPY.pausedRate);
        return "paused";
      }
    }
    const notice = {
      kind: "decision" as const, attrs: { code: why.force ? "TASK_CONTINUE" : "TASK_DECIDED", ...(why.proposalId ? { proposal_id: why.proposalId } : {}) },
      text: why.force ? "The person asked you to continue now; some cards may still be pending. The decision brief follows." : "People decided this task's cards. The decision brief follows.",
    };
    return deps.agent.wakeTask(runId, { requeues: run.requeues, notice });
  }

  const schedule = (runId: string, proposalId: string | undefined) => {
    const t = timers.get(runId);
    if (t) clearTimeout(t.timer);
    const timer = setTimeout(() => { timers.delete(runId); void track(wake(runId, proposalId ? { proposalId } : {})).catch(() => undefined); }, debounce);
    (timer as { unref?: () => void }).unref?.();
    timers.set(runId, { timer, proposalId });
  };

  return {
    async onProposalDecided(p) {
      if (!p.runId) return;
      const run = await isTask(p.runId);
      if (!run) return;
      if ((await pendingOf(p.runId)).length > 0) return;
      schedule(p.runId, p.proposalId);
    },
    onTaskWaiting: (runId) => track((async () => {
      const run = await isTask(runId);
      if (!run || (await pendingOf(runId)).length > 0) return;
      const [last] = await deps.db.select({ id: proposals.id }).from(proposals).where(eq(proposals.proposerRunId, runId)).orderBy(desc(proposals.decidedAt), desc(proposals.id)).limit(1);
      schedule(runId, last?.id);
    })()),
    continueNow: (runId) => {
      const t = timers.get(runId);
      if (t) { clearTimeout(t.timer); timers.delete(runId); }
      return track(wake(runId, { force: true, admitted: true }));
    },
    async rescan() {
      let n = 0;
      for (const r of await store.runsWithStatus(["waiting"])) {
        if (!(await isTask(r.id)) || (await pendingOf(r.id)).length > 0) continue;
        // A task already paused (spend, the day's limit, the rate) is left to Continue now: a boot never admits it again.
        if (latestNote(await store.steps(r.id)) !== null) continue;
        if ((await track(wake(r.id, {}))) === "requeued") n++;
      }
      return n;
    },
    async flush() {
      await Promise.all([...inflight]);
      for (const [runId, t] of timers) { clearTimeout(t.timer); timers.delete(runId); void track(wake(runId, t.proposalId ? { proposalId: t.proposalId } : {})); }
      await Promise.all([...inflight]);
    },
    close() { for (const t of timers.values()) clearTimeout(t.timer); timers.clear(); },
  };
}

/** The cap scale the loop applies (a provider far above Luna gets a larger cap). */
export const taskCapScale = (run: { provider: string; model: string }) => runCapScaleFor(run.provider as never, run.model);

// ---- the trace and the stream ------------------------------------------------------------------------------------

/** The proposals a task run filed, oldest first, with what the scene derivation may know of them (stored preview only). */
export async function filedProposals(db: Db, runId: string): Promise<ProposalRow[]> {
  return db.select().from(proposals).where(eq(proposals.proposerRunId, runId)).orderBy(asc(proposals.createdAt), asc(proposals.id));
}

/**
 * A task run's scenes for a viewer: derived by code from its settled steps (after the redactor), then each page move
 * checked as ui.navigate is (the nav registry, the viewer's grants, the records the route names, proposalVisible for
 * a proposal); one that fails stays where the page is with the code caption NOT_OPEN_CAPTION.
 */
export async function taskScenes(input: { db: Db; executor: ExecutorBundle; runId: string; companyId: string; viewerId: string | null; steps: readonly RunStepRow[]; tainted: boolean; hosted: boolean; filed: readonly ProposalRow[] }): Promise<Scene[]> {
  const proposalsById = Object.fromEntries(input.filed.map((p) => [p.id, { subjectRef: p.subjectRef, headline: p.headline }]));
  const scenes = scenesOf(input.steps as readonly SceneStep[], { runId: input.runId, hosted: input.hosted, proposals: proposalsById, tainted: input.tainted });
  return Promise.all(scenes.map((s) => checkScene(input.executor, input.companyId, input.viewerId, s)));
}

/** One scene checked for the viewer (the SSE route checks each step's scene as it streams). */
export async function checkScene(executor: ExecutorBundle, companyId: string, viewerId: string | null, s: Scene): Promise<Scene> {
  if (!s.route) return s;
  const engine = executorInternals(executor)?.engine;
  const ok = engine ? await checkSceneRoute(engine, { companyId, viewerId, route: s.route }).catch(() => false) : false;
  return ok ? s : { ...s, kind: "stay", route: null, ring: null, caption: NOT_OPEN_CAPTION, dwellMs: dwellFor(NOT_OPEN_CAPTION) };
}

/** The task's state, round and code words for the trace (and the assistant icon's pill). */
export function taskInfo(run: { status: string; requeues: number; terminalReason: string | null; summary?: string | null }, steps: readonly RunStepRow[], filed: readonly ProposalRow[]): TaskInfo {
  const setup = setupOfSteps(steps);
  const lastTerminal = [...steps].reverse().find((s) => s.stage === "terminal");
  const since = lastTerminal ? steps.filter((s) => s.n > lastTerminal.n) : [];
  const note = [...since].reverse().map((s) => (s.result as { taskNote?: { text?: string } } | null)?.taskNote?.text).find((t): t is string => typeof t === "string") ?? null;
  const needsReply = (lastTerminal?.result as { needsReply?: boolean } | null)?.needsReply === true;
  const state: TaskInfo["state"] = run.status === "queued" || run.status === "running" ? "working"
    : run.status === "waiting" ? (note ? "paused" : "waiting")
    : run.status === "done" ? (needsReply ? "needs_reply" : "done")
    : "stopped";
  const outcomes = Object.fromEntries(filed.map((p) => [p.id, OUTCOME_LINES[p.status] ?? p.status]));
  return {
    mode: "task", round: run.requeues + 1, rounds: TASK_ROUNDS, canPropose: setup?.canPropose === true, state,
    note: state === "stopped" && run.status === "escalated" ? stoppedNote(run, steps, lastTerminal) : note,
    outcomes, continuesRunId: setup?.continuesRunId ?? null,
  };
}

/**
 * The words for a stopped task, from its own rows: the access words of a code stop, else the `stop` code recorded
 * on its terminal row (steps, rounds, spend, the day's limit, time), else the run's summary as the loop wrote it.
 */
function stoppedNote(run: { terminalReason: string | null; requeues: number; summary?: string | null }, steps: readonly RunStepRow[], lastTerminal: RunStepRow | undefined): string {
  if (run.terminalReason === "ACCESS_CHANGED") return FINALE_COPY.accessChanged;
  if (run.terminalReason === "REPEATED_ERRORS") return FINALE_COPY.stopped("the reads kept failing");
  if (run.terminalReason !== "BUDGET_EXCEEDED") return FINALE_COPY.stopped("a person should take it from here");
  const recorded = (lastTerminal?.result as { stop?: unknown } | null)?.stop;
  if (typeof recorded === "string" && recorded in TASK_STOP_WORDS) return FINALE_COPY.stopped(TASK_STOP_WORDS[recorded as TaskStopWhy]);
  // Rows written before the stop code: the refused admission's cap, the loop's summary, the rounds count.
  const lastAdmission = [...steps].reverse().find((s) => s.stage === "admission" && s.kind === "verify");
  const cap = lastAdmission?.outcome === "refused:BUDGET_EXCEEDED" ? (lastAdmission.result as { cap?: unknown } | null)?.cap : null;
  const why: TaskStopWhy = cap === "run" ? "spend" : cap === "live" ? "live" : typeof cap === "string" ? "day"
    : (run.summary ?? "").startsWith("Stopped at the wall-clock budget") ? "time"
    : run.requeues >= TASK_ROUNDS ? "rounds" : "steps";
  return FINALE_COPY.stopped(TASK_STOP_WORDS[why]);
}

/**
 * The Inbox finale of a task segment that ended waiting (spec 7.3): the cards this run filed that are still pending
 * and the viewer may see, in the order filed, each built from its stored preview, with the grounded per-card lines and
 * Next line the loop parsed, the Inbox link that rings exactly this round's cards, and code notes for the cards the
 * viewer cannot approve from here. A tainted run's finale carries no model line at all (no per-card line, no Next
 * line): the model wrote them after it read untrusted text, and grounding checks only figures and names, so only the
 * code facts and the taint note remain (the rule scenesOf and narrationFor follow for scenes).
 */
export async function taskFinale(db: Db, input: { run: { id: string; companyId: string; status: string; requeues: number; tainted?: boolean }; steps: readonly RunStepRow[]; filed: readonly ProposalRow[]; viewerId: string | null }): Promise<TaskFinale | null> {
  if (input.run.status !== "waiting") return null;
  const lastTerminal = [...input.steps].reverse().find((s) => s.stage === "terminal");
  const lines = (lastTerminal?.result as { finale?: { perCard?: Record<string, string>; after?: string | null; answer?: string | null } } | null)?.finale ?? {};
  const scope = await auditScopeFor(db, input.run.companyId, input.viewerId);
  const pending = input.filed.filter((p) => p.status === "pending" && proposalVisible(scope, p));
  const cards: ApprovalCardW3[] = [];
  for (const p of pending) cards.push(await approvalCardOf(db, p));
  const ids = pending.map((p) => p.id);
  const link = ids.length ? checkRoute(`/app/inbox?proposals=${ids.slice(0, ID_LIST_MAX).join(",")}`) : null;
  const [viewer] = input.viewerId ? await db.select({ grantsJson: principals.grantsJson }).from(principals).where(eq(principals.id, input.viewerId)).limit(1) : [];
  const grants = parse<Record<string, string>>(viewer?.grantsJson, {});
  const [second] = await db.select({ v: settings.valueJson }).from(settings).where(eq(settings.key, "require_second_approver")).limit(1);
  const secondApprover = parse<unknown>(second?.v, false) === true;
  const notes: Record<string, string> = {};
  // The taint note is a caution line: only while untrusted-content flagging is on (archived, off by default).
  const flagging = await untrustedFlagging(db);
  // A card the viewer cannot decide (canDecideProposal: approve on its domain, or a time-off card routed to them) says
  // who decides it, as the card names its approver.
  const routed = await routedApprovers(db, pending);
  for (const p of pending) {
    if (p.taintedBy && flagging) notes[p.id] = FINALE_COPY.tainted(p.taintedBy);
    else if (!canDecideProposal({ id: input.viewerId ?? "", grants }, p, routed.get(p.id) ?? null)) notes[p.id] = FINALE_COPY.approverDecides(cards.find((c) => c.proposalId === p.id)?.approverName ?? "Someone with approve access");
    else if (secondApprover && p.onBehalfOf === input.viewerId) notes[p.id] = FINALE_COPY.selfApproval;
  }
  const tainted = input.run.tainted === true;
  const perCard = tainted ? {} : Object.fromEntries(Object.entries(lines.perCard ?? {}).filter(([id]) => ids.includes(id)));
  return {
    runId: input.run.id, round: input.run.requeues + 1, roundsLeft: Math.max(0, TASK_ROUNDS - (input.run.requeues + 1)), proposalIds: ids, cards, perCard,
    after: tainted ? null : lines.after ?? null, answer: lines.answer ?? null, route: link?.ok ? link.route : null, notes,
  };
}

/**
 * The code line a new message in a thread gets while a task there waits (spec 8.6): its pending and decided
 * proposal ids and statuses, so the new run neither files them again nor relies on model prose. Null when none waits.
 */
export async function waitingTaskLine(db: Db, input: { companyId: string; runId: string }): Promise<string | null> {
  const [me] = await db.select({ threadId: agentRuns.threadId }).from(agentRuns).where(eq(agentRuns.id, input.runId)).limit(1);
  if (!me?.threadId) return null;
  const waiting = await db.select({ id: agentRuns.id }).from(agentRuns).where(and(eq(agentRuns.companyId, input.companyId), eq(agentRuns.threadId, me.threadId), eq(agentRuns.status, "waiting"), eq(agentRuns.mode, "task"))).orderBy(desc(agentRuns.createdAt)).limit(1);
  const w = waiting[0];
  if (!w || w.id === input.runId) return null;
  const rows = await db.select({ id: proposals.id, status: proposals.status }).from(proposals).where(eq(proposals.proposerRunId, w.id)).orderBy(asc(proposals.createdAt), asc(proposals.id));
  if (!rows.length) return null;
  return `${w.id} waits for decisions on ${rows.map((r) => `${r.id} ${r.status}`).join(", ")}`.slice(0, 400);
}

/** The run a reply continues (spec 8.6 needs_reply): the same person's latest run in the thread, a task that ended on a question. */
export async function needsReplyRun(db: Db, input: { companyId: string; threadId: string; principalId: string }): Promise<string | null> {
  const [last] = await db.select({ id: agentRuns.id, mode: agentRuns.mode, status: agentRuns.status }).from(agentRuns)
    .where(and(eq(agentRuns.companyId, input.companyId), eq(agentRuns.threadId, input.threadId))).orderBy(desc(agentRuns.createdAt), desc(agentRuns.id)).limit(1);
  if (!last || last.mode !== "task" || last.status !== "done") return null;
  const [er] = await db.select({ onBehalfOf: execRuns.onBehalfOf }).from(execRuns).where(eq(execRuns.id, last.id)).limit(1);
  if (er?.onBehalfOf !== input.principalId) return null;
  const steps = await createRunStore(db).steps(last.id);
  const term = [...steps].reverse().find((s) => s.stage === "terminal");
  return (term?.result as { needsReply?: boolean } | null)?.needsReply === true ? last.id : null;
}

/** Whether a task run was given the act list (its setup step's canPropose), for a reply that continues it. */
export async function taskCouldPropose(db: Db, runId: string): Promise<boolean> {
  return setupOfSteps(await createRunStore(db).steps(runId))?.canPropose === true;
}
