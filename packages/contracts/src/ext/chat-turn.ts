// The chat turn (UI revamp, Nitish 2026-10-26, features 2 and 4). One turn in the panel and on the Agent page reads:
// the person's question as a soft grey bubble (a small red-orange arrow inside when it was asked at the cursor), one
// quiet work line ("Worked for 4s · read 1 record", the live step with a timer while it works) that opens to the
// steps, the answer unframed, named citation chips, up to four outline action buttons, then Copy and Retry. The work
// line's time and counts come from the server: the run trace carries `work` (turnWork over the run's own steps and
// the proposals it filed), never model text. Additive; types, constants and pure helpers only.
import type { RunStepRow } from "../trace";

/** Test ids of the turn's own parts (the answer keeps TID.agentAnswer, the status TID.agentStatus). */
export const CHAT_TURN_TID = {
  /** The collapsed work line's trigger: data-status (the run's), aria-expanded. */
  workLine: "agent-work-line",
  /** The steps under the work line once it is open. */
  workSteps: "agent-work-steps",
  /** "Open full run" at the end of the steps. */
  workRun: "agent-work-run",
  /** The red-orange arrow inside a question asked at the cursor (its label names the page). */
  askedAtPointer: "agent-asked-at-pointer",
  /** The row of outline action buttons under an answer, and its More menu past the fourth. */
  actions: "agent-turn-actions",
  actionsMore: "agent-turn-actions-more",
  /** The quiet icon actions under an answer. */
  copy: "agent-answer-copy",
  retry: "agent-answer-retry",
  /** The hover card behind a citation chip, and its line saying where the chip goes ("Opens the Inbox at this card"). */
  citeCard: "agent-cite-card",
  citeWhere: "agent-cite-where",
  /** The Agent page's Send while it is Stop (the panel's is CONVERSATION_TID.stopTurn). */
  pageStop: "agent-page-stop",
} as const;

/** At most this many action buttons show under an answer; the rest wait in a More menu. */
export const TURN_ACTIONS_MAX = 4;

/**
 * What a run did, counted by code from its steps. `ms` is the wall-clock time it worked, summed over its rounds (each
 * from its first step to its terminal step; a task woken by a decision opens a new round), null while a round is open;
 * `roundStartedAt` is when the open round started (wall clock), so a live timer counts from the server's own time.
 */
export interface TurnWork {
  ms: number | null;
  roundStartedAt: string | null;
  /** Tool reads that returned a result. */
  reads: number;
  /** Changes that ran (a recorded action). */
  changes: number;
  /** Proposals this run filed that still wait for a decision. */
  pending: number;
  /** Tool steps that errored or were refused. */
  failed: number;
  /** The tool steps the work line opens to (the assistant's own presentation calls left out). */
  steps: number;
}

/**
 * Where a citation chip in an answer goes (answer sources, Nitish 2026-10-27): the thing its line is about, opened on
 * its own page in the same tab with that thing outlined in the agent ring, or the page of the list a line is about with
 * nothing outlined. Code builds it on the server from the run's own steps (packages/agent assist/sources.ts), through
 * the same validated intents and routes the Show me chips used; a cited result with no page to open (a calculation, a
 * saved artifact) has none, and its chip is not drawn.
 * - `cite`, `nth`: which citation: the `nth` time (from 0) the stored answer cites `cite`.
 * - `label`: the chip's words: the record ("Ruth Okoro's time off", "CA EDD benefit charge notice") or the list ("8 approvals").
 * - `where`: the hover card's line ("Opens the Inbox at this card").
 * - `route`: the page, checked by checkRoute. `intent` and `params`: the intent that opens one record (checked again
 *   in the browser), null for a list, a report or a memory note.
 * - `outline`: what is ringed once the page is open, rebuilt into selectors in the browser from these validated parts
 *   only: an anchor (ASSIST_ANCHORS, with the intent's params), a record by its id (the row or header that carries
 *   data-entity-id), a memory note by its path (`/app/memory` opens at it), a report by its metric; null for a list.
 */
export interface AnswerSource {
  cite: string;
  nth: number;
  label: string;
  where: string;
  route: string;
  intent: string | null;
  params: { name: string; value: string }[];
  outline: { kind: "anchor"; anchor: string } | { kind: "record"; id: string } | { kind: "note"; path: string } | { kind: "report"; metric: string } | null;
}

/** A memory note's path as a source may name it: a Markdown file under the memory repo, never "..". */
export const MEMORY_NOTE_RE = /^(?!.*\.\.)[a-z0-9][a-z0-9_./-]{0,180}\.md$/;

/**
 * GET /v1/agent/runs/:id/trace adds `work` (additive; absent from a server before the revamp) and `sources`, the
 * citation chips' targets (additive; absent before answer sources, when no chip is drawn).
 */
export interface ChatTurnTraceExtras { work?: TurnWork | null; sources?: AnswerSource[] | null }

export type WorkStep = Pick<RunStepRow, "n" | "stage" | "kind" | "toolName" | "outcome" | "createdAt" | "result">;

/** The cursor assistant's own presentation calls (ui__say, ui__navigate, ...): effects, not tool work. */
export const isPresentationTool = (toolName: string | null | undefined): boolean => (toolName ?? "").startsWith("ui__");

const actionSeqOf = (s: WorkStep): number | null => {
  const o = (s.result as { outcome?: { actionSeq?: unknown } } | null)?.outcome;
  return typeof o?.actionSeq === "number" ? o.actionSeq : null;
};

/** The work a run did, from its steps (any order) and the proposals it filed with their live status. */
export function turnWork(steps: readonly WorkStep[], filed: readonly { status: string }[] = []): TurnWork {
  let reads = 0, changes = 0, failed = 0, tools = 0;
  let ms = 0;
  let roundStart: number | null = null;
  let roundStartedAt: string | null = null;
  for (const s of [...steps].sort((a, b) => a.n - b.n)) {
    const t = Date.parse(s.createdAt);
    if (Number.isFinite(t)) {
      if (roundStart === null) { roundStart = t; roundStartedAt = s.createdAt; }
      if (s.stage === "terminal") { ms += Math.max(0, t - roundStart); roundStart = null; roundStartedAt = null; }
    }
    if (s.kind !== "tool_call" || isPresentationTool(s.toolName)) continue;
    tools++;
    const o = s.outcome;
    if (o === "ok") { if (actionSeqOf(s) !== null) changes++; else reads++; }
    else if (o === "error" || (typeof o === "string" && o.startsWith("refused:"))) failed++;
  }
  const open = roundStart !== null;
  return {
    ms: open || steps.length === 0 ? null : ms,
    roundStartedAt: open ? roundStartedAt : null,
    reads, changes, failed,
    pending: filed.filter((p) => p.status === "pending").length,
    steps: tools,
  };
}
