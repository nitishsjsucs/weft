"use client";
// The narrated task's card (the assistant's FloatingCard in task mode; contracts ext/present.ts). While the task works it
// shows the scene the page is on: its code caption, and under it in muted type the agent's one line beside that
// batch when it passed grounding. Then the Inbox finale's beats, and once the task is done its grounded answer with
// code outcome lines per card. Its controls are the person's: Pause and Resume (Space on the card; Escape pauses),
// Skip, Stop task (the cards it filed stay in the Inbox), Continue now while it waits, and, archived with the other
// answer actions (answerActionsOn, off by default), Show me what happened and the finale's Show me. It shows only for
// a replay (assist.presentScenes, or the archived Show me what happened): the task itself lives in the agent panel.
// Next to the cursor (`atCursor`) it carries no follow-up actions (UI revamp features 1 and 2): no approval cards, no
// Show me chips, no Continue now or Reply. It ends instead with "View more details", which opens the panel on the run,
// where those actions sit under the answer. Every word on it is code, a stored preview's, or grounded model text.
import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import { Pause, Play, ShieldAlert, SkipForward, Square } from "lucide-react";
import { ShimmerText } from "@weft/ui/components";
import { cn } from "@weft/ui";
import { formatCents, type ProposalStatus } from "@weft/contracts";
import { ASSIST_TID, type ClosingChip } from "../../../../../packages/contracts/src/ext/assist";
import { AGENT_MODE_TID } from "../../../../../packages/contracts/src/ext/agent-mode";
import { FINALE_COPY, HOLD_CAPTION, lastRound, type TaskFinale, type TaskInfo } from "../../../../../packages/contracts/src/ext/present";
import { invalidate } from "@/lib/api/hooks";
import type { ChatTurnTraceExtras } from "../../../../../packages/contracts/src/ext/chat-turn";
import { AnswerView } from "../app/agent/answer-view";
import { recordNames } from "../app/agent/answer";
import { ApprovalCard } from "../app/agent/approval-card";
import { taintText } from "../app/agent/untrusted";
import { shownTaint, useUntrustedFlagging } from "@/lib/untrusted-flag";
import { useAnswerActions } from "@/lib/answer-actions";
import { fmtDateTime } from "../app/format";
import { humanLine } from "../app/copy";
import { AGENT_MODE_COPY, ASSIST_COPY, TASK_COPY } from "./copy";
import type { PresenterView } from "./presenter";
import { PILL_WORDS, pillState, roundLabel, type FinaleBeat } from "./presenter-core";
import type { AssistTrace } from "./run-core";
import { chipLabel, clipAnswer } from "./run-core";
import type { StopState } from "./surface-core";

export type SendState = "idle" | "sending" | "failed";

export interface TaskCardProps {
  /** The task's run (known before its trace is). */
  runId: string | null;
  trace: AssistTrace | null;
  status: string | undefined;
  view: PresenterView;
  threadId: string;
  /** On a phone, the sheet is a two-line strip while the task plays, until tapped. */
  sheet: boolean;
  collapsed: boolean;
  onExpand: (open: boolean) => void;
  stop: StopState;
  continueState: SendState;
  /** On the Inbox the person decides on the real cards: no copies render here. */
  onInbox: boolean;
  /** Settings for the act-mode-off line: whether proposing is on, and whether the viewer may change it. */
  canProposeSetting: boolean | null;
  admin: boolean;
  reducedMotion: boolean;
  onPause: () => void;
  onResume: () => void;
  onSkip: () => void;
  onStop: () => void;
  onContinue: () => void;
  onReplay: () => void;
  onShowFinale: () => void;
  onChip: (c: ClosingChip) => void;
  /** A task that ended on a question: open the composer to answer it (the task goes on in the same thread). */
  onReply: () => void;
  /**
   * The card is the cursor's replay: its follow-up actions (approval cards, Show me chips, Continue now, Reply) are the
   * panel's, so it drops them and ends with "View more details" (`onDetails`), which opens the panel on the run.
   */
  atCursor?: boolean;
  onDetails?: () => void;
}

const working = (s: string | undefined) => !s || s === "queued" || s === "running";

function Btn({ testId, onClick, children, label, primary, disabled, big }: { testId: string; onClick: () => void; children: ReactNode; label?: string; primary?: boolean; disabled?: boolean; big: boolean }) {
  return (
    <button type="button" data-testid={testId} aria-label={label} title={label} disabled={disabled} onClick={onClick}
      className={cn("inline-flex items-center justify-center gap-1 rounded-md px-2 text-1 disabled:opacity-50", big ? "h-11 min-w-11" : "h-7",
        primary ? "bg-gray-12 font-medium text-white hover:bg-gray-11" : "text-gray-11 shadow-[var(--shadow-border)] hover:bg-gray-2")}>
      {children}
    </button>
  );
}

/** One finale beat in words: the card's facts and the agent's grounded line, or what finishes the task. */
function BeatView({ beat }: { beat: FinaleBeat }) {
  if (beat.kind === "open") return <p data-testid={ASSIST_TID.taskBeat} data-beat="open" className="text-[13px] font-medium text-gray-12">{TASK_COPY.openInbox}</p>;
  if (beat.kind === "finish") {
    return (
      <div data-testid={ASSIST_TID.taskBeat} data-beat="finish" className="flex flex-col gap-1">
        {beat.lines.map((l, i) => <p key={i} className={cn("text-[13px] leading-5", i === 0 ? "font-medium text-gray-12" : "text-gray-11")}>{l}</p>)}
      </div>
    );
  }
  const f = beat.facts;
  return (
    <div data-testid={ASSIST_TID.taskBeat} data-beat="card" data-proposal-id={beat.id} className="flex flex-col gap-1">
      <span className="text-0 text-gray-10">{TASK_COPY.cardOf(beat.index + 1, beat.total)}</span>
      <p className="text-[13px] font-medium leading-5 break-words text-gray-12">{humanLine(f.headline)}</p>
      <ul className="flex flex-col gap-0.5 text-1 text-gray-11">
        {f.moneyCents ? <li className="tabular-nums">{TASK_COPY.moves(formatCents(f.moneyCents))}</li> : null}
        {f.subjectName ? <li>{TASK_COPY.forWho(f.subjectName)}</li> : null}
        {f.approverName ? <li>{TASK_COPY.waitingOn(f.approverName)}</li> : null}
        {f.expiresAt ? <li>{TASK_COPY.expires(fmtDateTime(f.expiresAt))}</li> : null}
      </ul>
      {beat.line ? <p data-testid={ASSIST_TID.taskNarration} className="text-1 leading-5 text-gray-10">{beat.line}</p> : null}
      {beat.note ? <p className="text-1 leading-5 text-amber-11">{beat.note}</p> : null}
      <p className="text-1 text-gray-10">{FINALE_COPY.decideHere}: {TASK_COPY.decidesHere.toLowerCase()}.</p>
    </div>
  );
}

/** A finale beat's words, as the card shows them (and as spoken answers say them). */
export function beatWords(beat: FinaleBeat): string[] {
  if (beat.kind === "open") return [TASK_COPY.openInbox];
  if (beat.kind === "finish") return beat.lines;
  return [TASK_COPY.cardOf(beat.index + 1, beat.total), humanLine(beat.facts.headline), ...(beat.line ? [beat.line] : []), ...(beat.note ? [beat.note] : [])];
}

/** The task's state words with its round, a pause or stop note, and the queue it waits in. */
function StateLine({ task, status, queued }: { task: TaskInfo | null | undefined; status: string | undefined; queued: number | null }) {
  const state = pillState(task, status);
  const round = roundLabel(task);
  if (!state) return <ShimmerText>{TASK_COPY.started}</ShimmerText>;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-1 text-gray-10" data-state={state}>
      {state === "working" ? <ShimmerText>{PILL_WORDS[state]}</ShimmerText> : <span className={cn(state === "waiting" || state === "needs_reply" ? "text-amber-11" : "")}>{PILL_WORDS[state]}</span>}
      {round ? <span>{round}</span> : null}
      {queued && queued > 0 ? <span>{FINALE_COPY.queuedBehind(queued)}</span> : null}
    </div>
  );
}

export function TaskCard(p: TaskCardProps) {
  const [decided, setDecided] = useState<Record<string, ProposalStatus>>({});
  // Untrusted-content flagging is archived (lib/untrusted-flag.tsx): the task's taint banner shows only while it is on.
  const flag = useUntrustedFlagging();
  // The archived answer actions (Show me what happened, the finale's and the record's Show me): off unless switched on.
  const actionsOn = useAnswerActions();
  const t = p.trace;
  const run = t?.run ?? null;
  const task = t?.task ?? null;
  const finale: TaskFinale | null = t?.finale ?? null;
  const v = p.view;
  const live = working(p.status);
  const over = !live && p.status !== "waiting";
  const big = p.sheet;
  // Paused before its finale played, the presentation still has scenes to show: Resume stays to press. The finale's
  // beats before its finish advance on their own too, so Pause and Skip stay through them.
  const playing = live || (!!v.scene && !v.finaleDone) || v.replaying || (v.paused && !v.finaleDone) || (!!v.beat && v.beat.kind !== "finish" && !v.finaleDone);
  // On the last round deciding the cards ends the task: Continue now has no round to start.
  const last = lastRound(task) || finale?.roundsLeft === 0;
  const stopped = p.stop === "stopped" || p.status === "cancelled";
  const summary = over && run ? (p.status === "cancelled" ? null : run.summary) : null;
  const answer = summary ? clipAnswer(summary) : null;
  const names = useMemo(() => recordNames(t?.steps ?? []), [t?.steps]);
  const outcomes = task?.outcomes ?? {};
  const headlineOf = (id: string) => t?.cards?.find((c) => c.proposalId === id)?.headline ?? t?.proposals?.find((x) => x.id === id)?.headline ?? id;
  const atCursor = !!p.atCursor;
  const cards = p.status === "waiting" && !p.onInbox && !atCursor ? (finale?.cards ?? []) : [];
  const chips = over && !atCursor && actionsOn ? (t?.closing?.chips ?? []).filter((c) => c.intent !== "approval.card") : [];
  // A caption that names a card carries its stored headline: its ids and dates read as words, as on the card.
  const caption = v.scene?.caption ? humanLine(v.scene.caption) : null;
  const scenes = t?.scenes ?? [];

  // What the card says now, for a screen reader (the card itself is not a live region, so earlier lines are never
  // read again): how the task ended once it is over (its state words, a stop note and its answer), else the beat
  // (with the state words once the finale is done), or the scene's caption and its narration.
  const state = pillState(task, p.status);
  const ended = over && state ? [PILL_WORDS[state], task?.note ?? "", run?.tainted ? (answer?.text ? TASK_COPY.answerUntrusted : "") : answer?.text ?? ""] : null;
  const announce = ended ? ended.filter(Boolean).join(" ")
    : v.beat ? [...(v.finaleDone && state ? [PILL_WORDS[state]] : []), ...beatWords(v.beat)].join(" ")
    : caption ? [caption, v.narration ?? ""].join(" ").trim() : "";

  // The phone's strip while the task plays and through its Inbox finale: the scene's caption, or the finale's beat
  // (the Inbox opening, each card's headline with the agent's line for it, what finishes the task), with Pause and
  // Skip while it plays; a tap opens the whole card.
  if (p.sheet && p.collapsed) {
    const b = v.beat;
    return (
      <div data-testid={ASSIST_TID.task} data-collapsed="true" data-status={p.status ?? "starting"} data-run-id={p.runId ?? run?.id} className="flex items-center gap-2 px-3 py-2">
        <span role="status" className="sr-only">{announce}</span>
        <button type="button" data-testid={ASSIST_TID.taskExpand} onClick={() => p.onExpand(true)} aria-label={TASK_COPY.expand} className="min-h-11 min-w-0 flex-1 text-left">
          <span data-testid={ASSIST_TID.taskCaption} data-beat={b?.kind} className="line-clamp-2 text-[13px] leading-5 font-medium text-gray-12">
            {b?.kind === "finish" ? b.lines[0] : b?.kind === "open" ? TASK_COPY.openInbox : b?.kind === "card"
              ? <>{humanLine(b.facts.headline)}{b.line ? <span className="font-normal text-gray-10"> {b.line}</span> : null}</>
              : caption ?? (v.holding ? HOLD_CAPTION : TASK_COPY.started)}
          </span>
        </button>
        {playing && !stopped ? (
          <>
            {v.paused || v.tookOver
              ? <Btn testId={ASSIST_TID.taskPause} big label={TASK_COPY.resume} onClick={p.onResume}><Play className="size-4" aria-hidden /></Btn>
              : <Btn testId={ASSIST_TID.taskPause} big label={TASK_COPY.pause} onClick={p.onPause}><Pause className="size-4" aria-hidden /></Btn>}
            <Btn testId={ASSIST_TID.taskSkip} big label={TASK_COPY.skip} onClick={p.onSkip}><SkipForward className="size-4" aria-hidden /></Btn>
          </>
        ) : null}
      </div>
    );
  }

  return (
    <section data-testid={ASSIST_TID.task} data-status={p.status ?? "starting"} data-run-id={p.runId ?? run?.id} className="flex flex-col gap-2">
      <StateLine task={task} status={p.status} queued={(t as { queuePosition?: number | null } | null)?.queuePosition ?? null} />
      {run && shownTaint(flag, run.taintedBy, run.tainted) ? <p className="flex items-start gap-1.5 rounded-lg bg-amber-3 px-2 py-1.5 text-1 text-amber-11"><ShieldAlert className="mt-px size-3.5 shrink-0" aria-hidden /><span title={run.taintedBy ?? undefined}>This task read untrusted content: {taintText(run.taintedBy)}. It shows captions only.</span></p> : null}
      {task?.note ? <p role="status" className="text-1 text-amber-11">{task.note}</p> : null}

      <span role="status" className="sr-only">{announce}</span>
      {v.lines.length ? (
        <ul aria-label={TASK_COPY.earlier} className="flex flex-col gap-0.5">
          {/* Keyed by each line's place in the whole run of lines, so a new scene inserts one row and moves none. */}
          {v.lines.slice(-3).map((l, i, shown) => <li key={v.lineCount - shown.length + i} className="truncate text-1 text-gray-9" title={l}>{l}</li>)}
        </ul>
      ) : null}

      {v.beat ? <BeatView beat={v.beat} /> : caption ? (
        <div className="flex flex-col gap-0.5">
          <p data-testid={ASSIST_TID.taskCaption} data-scene={v.scene?.key} data-kind={v.scene?.kind} className="text-[13px] leading-5 font-medium break-words text-gray-12">{caption}</p>
          {v.narration ? <p data-testid={ASSIST_TID.taskNarration} className="text-1 leading-5 break-words text-gray-10">{v.narration}</p> : null}
        </div>
      ) : live ? <p data-testid={ASSIST_TID.taskCaption} className="text-[13px]"><ShimmerText>{TASK_COPY.started}</ShimmerText></p> : null}
      {v.holding && live && !v.beat ? <p className="text-1 text-gray-10"><ShimmerText>{HOLD_CAPTION}</ShimmerText></p> : null}

      {v.tookOver && !v.finaleDone && playing ? (
        <p role="status" data-testid={ASSIST_TID.taskTakeover} className="text-1 text-gray-11">{TASK_COPY.takeover}</p>
      ) : null}
      {v.finaleChip && actionsOn ? (
        <button type="button" data-testid={ASSIST_TID.chip} onClick={p.onShowFinale} className="w-fit rounded-full bg-gray-3 px-2.5 py-1 text-1 text-gray-12 hover:bg-gray-4">{FINALE_COPY.chip(v.finaleChip)}</button>
      ) : null}

      {/* The act-mode-off ending: no cards, and what was left to the person. Nothing is toggled from here. */}
      {over && task && !task.canPropose && !stopped ? (
        <p className="text-1 text-gray-11">
          {p.canProposeSetting === false ? FINALE_COPY.proposeOff : TASK_COPY.onlyLooked}
          {p.canProposeSetting === false && p.admin ? <> <Link href="/app/settings" className="text-blue-11 hover:underline">{TASK_COPY.settings}</Link></> : null}
        </p>
      ) : null}
      {stopped ? <p role="status" className="text-1 text-gray-11">{TASK_COPY.stopped}</p> : null}
      {p.stop === "failed" && !over ? <p role="alert" data-testid={ASSIST_TID.stopFailed} className="text-1 text-red-11">{TASK_COPY.stopFailed}</p> : null}
      {p.continueState === "failed" ? <p role="alert" className="text-1 text-red-11">{TASK_COPY.continueFailed}</p> : null}

      {/* Its citations open their sources and its ids read as their records, as in the panel (clipAnswer only cuts the end). */}
      {answer?.text ? <AnswerView text={answer.text} runId={run!.id} testId={ASSIST_TID.answer} untrusted={!!run!.tainted} sources={(t as ChatTurnTraceExtras | null)?.sources} names={names} /> : null}
      {over && Object.keys(outcomes).length ? (
        <ul aria-label={TASK_COPY.outcomes} className="flex flex-col gap-0.5">
          {Object.entries(outcomes).map(([id, line]) => <li key={id} data-proposal-id={id} className="text-1 text-gray-11"><span className="font-medium text-gray-12">{line}</span>: {humanLine(headlineOf(id))}</li>)}
        </ul>
      ) : null}
      {cards.map((c) => (
        <div key={c.proposalId} data-testid={ASSIST_TID.card}>
          <ApprovalCard compact card={c} status={decided[c.proposalId] ?? t?.proposals?.find((x) => x.id === c.proposalId)?.status} taintedBy={t?.proposals?.find((x) => x.id === c.proposalId)?.taintedBy ?? null} known={!!t?.proposals} proposal={t?.proposals?.find((x) => x.id === c.proposalId)}
            onDecided={(r) => { if (r.ok) setDecided((d) => ({ ...d, [c.proposalId]: r.proposal.status })); invalidate(); }} />
        </div>
      ))}
      {chips.length ? (
        <div className="flex flex-wrap gap-1.5">
          {chips.map((c) => <button key={c.id} type="button" data-testid={ASSIST_TID.chip} data-entity={c.id} onClick={() => p.onChip(c)} className="rounded-full bg-gray-3 px-2.5 py-1 text-1 text-gray-12 hover:bg-gray-4">{ASSIST_COPY.showMe(chipLabel(c))}</button>)}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        {playing && !stopped ? (
          v.paused || v.tookOver
            ? <Btn testId={ASSIST_TID.taskPause} big={big} onClick={p.onResume}><Play className="size-3" aria-hidden /> {TASK_COPY.resume}</Btn>
            : <Btn testId={ASSIST_TID.taskPause} big={big} onClick={p.onPause}><Pause className="size-3" aria-hidden /> {TASK_COPY.pause}</Btn>
        ) : null}
        {playing && !stopped ? <Btn testId={ASSIST_TID.taskSkip} big={big} onClick={p.onSkip}><SkipForward className="size-3" aria-hidden /> {TASK_COPY.skip}</Btn> : null}
        {task?.state === "needs_reply" && !stopped && !atCursor ? <Btn testId={ASSIST_TID.taskReplyOpen} big={big} primary onClick={p.onReply}>{TASK_COPY.reply}</Btn> : null}
        {p.status === "waiting" && !stopped && !last && !atCursor ? <Btn testId={ASSIST_TID.taskContinue} big={big} primary disabled={p.continueState === "sending"} onClick={p.onContinue}>{p.continueState === "sending" ? TASK_COPY.continuing : TASK_COPY.continueNow}</Btn> : null}
        {!over && !stopped ? (
          <Btn testId={ASSIST_TID.taskStop} big={big} disabled={p.stop === "sending"} onClick={() => { if (p.stop !== "sending") p.onStop(); }}><Square className="size-3" aria-hidden /> {p.stop === "sending" ? TASK_COPY.stopping : TASK_COPY.stopTask}</Btn>
        ) : null}
        {actionsOn && !live && scenes.length && !v.replaying ? <Btn testId={ASSIST_TID.taskReplay} big={big} onClick={p.onReplay}>{TASK_COPY.replay}</Btn> : null}
      </div>
      {atCursor && p.onDetails ? (
        <button type="button" data-testid={AGENT_MODE_TID.details} onClick={p.onDetails} className="w-fit rounded-md text-1 font-medium text-gray-11 underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-[var(--blue-9)]">{AGENT_MODE_COPY.viewDetails}</button>
      ) : null}
      {p.sheet ? <button type="button" onClick={() => p.onExpand(false)} className="min-h-11 w-fit text-1 text-gray-10 hover:text-foreground">{TASK_COPY.collapse}</button> : null}
    </section>
  );
}
