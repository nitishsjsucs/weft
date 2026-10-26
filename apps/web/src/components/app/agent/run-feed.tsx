"use client";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronRight, CircleAlert, CircleSlash, Clock, ExternalLink, MapPin, ShieldAlert, ShieldCheck } from "lucide-react";
import { ShimmerText } from "@weft/ui/components";
import { cn } from "@weft/ui";
import { TID, W3_CHAT_TID, type ApprovalCardW3, type Proposal, type ProposalStatus } from "@weft/contracts";
import { watchRun, type RunWatch } from "@/lib/api/sse";
import { client, invalidate } from "@/lib/api/hooks";
import { useAppPathname } from "@/lib/pathname";
import { FINALE_COPY, lastRound } from "../../../../../../packages/contracts/src/ext/present";
import { ASSIST_TID, choiceText, CONVERSATION_TID } from "../../../../../../packages/contracts/src/ext/assist";
import { narrationFor, PILL_WORDS, roundLabel, taskOver } from "../../assist/presenter-core";
import { ASSIST_COPY, CONVERSATION_COPY, TASK_COPY } from "../../assist/copy";
import { chipLabel, effectsToPlay, type AssistTrace } from "../../assist/run-core";
import { chipsFor, chipText, effectLine, endedRow, leadSentence, taskStateLine } from "../../assist/conversation-core";
import { useAssistAsk, useAssistNotes } from "../../assist/bridge";
import { isChipStep, reportOf, stepState, stepSummary, toolLabel, type ReportRef } from "./run-steps";
import { StepReport } from "./chart";
import { ApprovalCard } from "./approval-card";
import { AnswerView } from "./answer-view";
import { routineIdOf } from "./follow";
import { taintText } from "./untrusted";
import { routineSummaryText } from "../copy";

/** What a finished turn tells the panel: its status, and the lead line a screen reader hears ("Weft agent: ..."). */
export interface TurnReport { runId: string; status: string | undefined; working: boolean; lead: string | null }

/**
 * One run in the agent panel: its tool steps (the assistant's own ui__* calls left out), a quiet line for each effect
 * that played, a shimmer status while it works, then the answer, its approval cards, its "Show me" chips, its choices
 * and its "Take me there" place. Nothing here moves the page on its own: every chip is the person's to press.
 */
/** `background`: a routine run the panel followed on its own; its answer keeps a separate test id so a scripted check
 * that waits for "the next answer" after a question never takes a routine summary for it. `ownTask`: the person's
 * own narrated task the panel follows (not one that started on its own). */
/** `woken`: a task a decision woke, which joined the conversation on its own ("Your decision is in. The task continued."). */
/** `question`: the turn's question, which Retry sends again in the same conversation when the run failed. */
export function RunFeed({ runId, label, latest = true, background = false, ownTask = false, woken = false, onReport, question }: { runId: string; label?: string; latest?: boolean; background?: boolean; ownTask?: boolean; woken?: boolean; onReport?: (r: TurnReport) => void; question?: string }) {
  const [w, setW] = useState<RunWatch>({ run: null, steps: [], trace: null, mode: "idle" });
  // Decisions made on this feed's own cards, so the step line changes at once (the trace re-read follows).
  const [decided, setDecided] = useState<Record<string, ProposalStatus>>({});
  const assist = useAssistAsk();
  const notes = useAssistNotes(runId);
  const pathname = useAppPathname();
  useEffect(() => {
    let last = "";
    return watchRun(runId, (next) => {
      setW(next);
      if (next.run && next.run.status !== last) { last = next.run.status; if (next.run.status !== "running" && next.run.status !== "queued") invalidate(); }
    });
  }, [runId]);
  const status = w.run?.status;
  const working = !status || status === "queued" || status === "running";
  // The assistant's own presentation calls are not tool work: they show as effect lines below, never as chips.
  const chips = w.steps.filter((s) => isChipStep(s) && !(s.toolName ?? "").startsWith("ui__"));
  const reports = w.steps.map(reportOf).filter((r): r is ReportRef => r !== null);
  // Wave 3: one card per proposal this run filed, built by the API from the stored preview (trace.cards).
  const trace = w.trace as AssistTrace | null;
  const cards: ApprovalCardW3[] = trace?.cards ?? [];
  const proposalOf = (id: string): Proposal | undefined => trace?.proposals?.find((p) => p.id === id);
  const statusOf = (id: string): ProposalStatus | undefined => decided[id] ?? proposalOf(id)?.status;
  const ran = working || !chips.length ? null : `Ran ${chips.length} ${chips.length === 1 ? "tool" : "tools"}`;
  /** The cards on this run still waiting for a decision (a task's "Waiting for your decision on N cards"). */
  const pendingCards = cards.filter((c) => (statusOf(c.proposalId) ?? "pending") === "pending").length;
  // The effects that played (or would): grounded ui__* calls of settled steps, fenced by the run's show tier.
  const effects = useMemo(() => {
    const tier = trace?.show ?? null;
    return effectsToPlay(w.steps, !working, tier).map((p) => ({ n: p.n, line: effectLine(p.effect, !!w.run?.tainted) })).filter((x): x is { n: number; line: string } => !!x.line);
  }, [w.steps, working, trace?.show, w.run?.tainted]);
  // A narrated task (contracts ext/present.ts) reads as its scenes' code captions, each with the grounded line the
  // agent wrote beside its batch, and its state: the round, a pause or a stop in code words, the queue it waits in.
  // A task the conversation knows is one (ownTask) reads as a task from its first frame, before its run row arrives.
  const task = w.run?.mode === "task" || !!w.task || ownTask;
  const lines = useMemo(() => {
    if (!task) return [];
    const shown = new Set<number>();
    return (w.scenes ?? []).map((sc) => {
      const n = narrationFor(sc, w.steps, !!w.run?.tainted, shown);
      if (n) shown.add(n.ref);
      return { key: sc.key, caption: sc.caption, kind: sc.kind, narration: n?.text ?? null };
    });
  }, [task, w.scenes, w.steps, w.run?.tainted]);
  const [act, setAct] = useState<"idle" | "sending" | "failed" | "stopFailed">("idle");
  const queued = (w.trace as { queuePosition?: number | null } | null)?.queuePosition ?? null;
  const closing = !working ? trace?.closing ?? null : null;
  const shownChips = chipsFor(closing?.chips, "panel");
  const place = closing?.place ?? null;
  const reported = useRef("");
  useEffect(() => {
    if (!onReport) return;
    const lead = !working && w.run?.summary && !w.run.tainted && !w.run.routineRunId ? leadSentence(w.run.summary) : null;
    const key = `${status ?? ""}:${lead ?? ""}`;
    if (key === reported.current) return;
    reported.current = key;
    onReport({ runId, status, working, lead });
  }, [onReport, runId, status, working, w.run?.summary, w.run?.tainted, w.run?.routineRunId]);
  const scenes = w.scenes ?? trace?.scenes ?? [];
  // A conversation run (not a routine's, not one that started on its own) that ended without an answer reads in the
  // cursor card's words: "Something went wrong. Try again." with Retry, or "Stopped. Nothing else changes."
  const ended = !working && !background && !w.run?.routineRunId ? endedRow(status) : null;
  return (
    <div className="flex flex-col gap-1.5" data-tour="agent-run" data-run-id={runId} data-status={status ?? "starting"} data-terminal-reason={w.run?.terminalReason ?? undefined} data-stream-mode={w.mode}>
      {label ? <div className="text-1 text-gray-10">{task && !background ? CONVERSATION_COPY.taskRow(label) : label}{background && !ownTask ? <span className="text-gray-9"> (started on its own)</span> : null}</div> : null}
      {woken && !background ? <div data-testid={CONVERSATION_TID.woken} className="text-1 text-gray-10">{CONVERSATION_COPY.taskWoken}</div> : null}
      {w.run?.tainted ? (
        <div className="flex items-start gap-1.5 rounded-lg bg-amber-3 px-2 py-1.5 text-1 text-amber-11"><ShieldAlert className="mt-px size-3.5 shrink-0" /><span title={w.run.taintedBy ?? undefined}>This run read untrusted content: {taintText(w.run.taintedBy)}. Every write it asked for became a proposal.</span></div>
      ) : null}
      {task ? (
        <ul className="flex flex-col gap-1" data-testid={CONVERSATION_TID.taskLines}>
          {lines.map((l) => (
            <li key={l.key} data-testid={CONVERSATION_TID.taskLine} data-kind={l.kind} className="flex min-w-0 flex-col text-[13px] leading-5 text-gray-11 animate-[weft-pop_.25s_ease-out] motion-reduce:animate-none">
              <span className="min-w-0 break-words">{l.caption}</span>
              {l.narration ? <span className="min-w-0 text-1 break-words text-gray-10">{l.narration}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      <ul className={cn("flex flex-col gap-1", task && "hidden")} data-tour="agent-tool-lines">
        {chips.map((s) => {
          const { tone, note, proposalId } = stepState(s.outcome, statusOf);
          return (
            <li key={s.n} data-testid={TID.agentStep} data-outcome={s.outcome ?? ""} data-state={tone} className="flex min-w-0 items-start gap-1.5 text-[13px] leading-5 text-gray-11 animate-[weft-pop_.25s_ease-out] motion-reduce:animate-none">
              {tone === "pending" ? <Clock className="mt-0.5 size-3.5 shrink-0 text-amber-11" /> : tone === "refused" || tone === "error" ? <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-red-11" /> : tone === "declined" ? <CircleSlash className="mt-0.5 size-3.5 shrink-0 text-gray-9" /> : <Check className="mt-0.5 size-3.5 shrink-0 text-gray-9" />}
              <span className="min-w-0 break-words">{stepSummary(s)}{s.toolName && stepSummary(s) !== toolLabel(s.toolName) ? <span className="ml-1.5 font-mono text-0 text-gray-9">{toolLabel(s.toolName)}</span> : null}{proposalId && note ? <span className={tone === "pending" ? "text-amber-11" : "text-gray-10"}> ({note})</span> : null}</span>
            </li>
          );
        })}
      </ul>
      {effects.length ? (
        <ul className="flex flex-col gap-1" data-testid={CONVERSATION_TID.effectLines}>
          {effects.map((e) => <li key={e.n} data-testid={CONVERSATION_TID.effectLine} className="flex min-w-0 items-start gap-1 text-1 leading-5 text-gray-10"><ChevronRight className="mt-0.5 size-3.5 shrink-0" aria-hidden /><span className="min-w-0 break-words">{e.line}</span></li>)}
        </ul>
      ) : null}
      {notes.length ? <ul role="status" className="flex flex-col gap-1">{notes.map((n) => <li key={n} data-testid={ASSIST_TID.note} className="text-1 text-amber-11">{n}</li>)}</ul> : null}
      {/* An agency notice's text is untrusted; a run that stayed untainted never read it, which is worth saying when
          the notice carried an injected line (scenario 4), and true for every notice run. */}
      {w.run && !working && !w.run.tainted && routineIdOf(w.run) === "rt_agency_notice" ? (
        <div data-testid="agent-notice-untrusted" className="flex items-start gap-1.5 text-[13px] leading-5 text-gray-11"><ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-green-11" />Worked from the notice&apos;s parsed fields; its text is untrusted and was never shown to the agent.</div>
      ) : null}
      {reports.map((r) => <StepReport key={r.stepN} runId={runId} item={r} />)}
      {cards.map((c) => <ApprovalCard key={c.proposalId} card={c} status={proposalOf(c.proposalId)?.status} taintedBy={proposalOf(c.proposalId)?.taintedBy ?? null} onDecided={(r) => { if (r.ok) setDecided((d) => ({ ...d, [c.proposalId]: r.proposal.status })); invalidate(); }} />)}
      {ran ? <div data-testid={W3_CHAT_TID.ranTools} className="text-1 text-gray-10">{ran}</div> : null}
      {task ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-1 text-gray-10" data-testid={CONVERSATION_TID.taskState} data-state={w.task?.state ?? ""}>
          {roundLabel(w.task) ? <span>{roundLabel(w.task)}</span> : null}
          {w.task?.note ? <span className="text-amber-11">{w.task.note}</span> : null}
          {queued && queued > 0 ? <span>{FINALE_COPY.queuedBehind(queued)}</span> : null}
          {/* On the last round Continue now has no round to start: the cards are the person's to finish. */}
          {status === "waiting" && !lastRound(w.task) ? (
            <button type="button" data-testid={CONVERSATION_TID.taskContinue} disabled={act === "sending"} onClick={() => { setAct("sending"); void client.post("/v1/agent/runs/:id/continue", { params: { id: runId } }).then(() => { setAct("idle"); invalidate(); }, () => setAct("failed")); }}
              className="inline-flex h-7 items-center rounded-md bg-gray-12 px-2 font-medium text-white disabled:opacity-50">{act === "sending" ? TASK_COPY.continuing : TASK_COPY.continueNow}</button>
          ) : null}
          {status && !taskOver(status) ? (
            <button type="button" data-testid={CONVERSATION_TID.taskStop} onClick={() => void client.post("/v1/agent/runs/:id/cancel", { params: { id: runId } }).then(() => invalidate(), () => setAct("stopFailed"))}
              className="inline-flex h-7 items-center rounded-md px-2 text-gray-11 shadow-[var(--shadow-border)] hover:bg-gray-2">{TASK_COPY.stopTask}</button>
          ) : null}
          {/* Nothing plays on its own: the scenes play again only when the person asks for them. */}
          {scenes.length && !working ? (
            <button type="button" data-testid={ASSIST_TID.taskReplay} onClick={() => assist.replay(runId)}
              className="inline-flex h-7 items-center rounded-md px-2 text-gray-11 shadow-[var(--shadow-border)] hover:bg-gray-2">{TASK_COPY.replay}</button>
          ) : null}
          {act === "failed" ? <span role="alert" className="text-red-11">{TASK_COPY.continueFailed}</span> : act === "stopFailed" ? <span role="alert" className="text-red-11">{TASK_COPY.stopFailed}</span> : null}
        </div>
      ) : null}
      <div data-testid={latest ? TID.agentStatus : undefined} data-status={status ?? "starting"} className="text-[13px]">
        {task && !background ? (
          // A task's state in the spec's words: Working, Waiting for your decision on N cards, Continuing..., Finished.
          working ? <ShimmerText>{taskStateLine({ status, state: w.task?.state, pending: pendingCards, woken })}</ShimmerText>
            : <span className={status === "waiting" ? "text-amber-11" : status === "done" ? "text-gray-10" : "text-red-11"}>{taskStateLine({ status, state: w.task?.state, pending: pendingCards, woken })}</span>
        ) : working ? <ShimmerText>{task && w.task?.state ? PILL_WORDS[w.task.state] : "Working..."}</ShimmerText>
          : status === "waiting" ? <span className="text-amber-11">{CONVERSATION_COPY.waiting}</span>
          : status === "done" ? <span className="text-gray-10">Done</span>
          : ended ? <EndedRow ended={ended} reason={w.run?.terminalReason ?? null} onRetry={question ? () => void assist.ask(question, { source: "panel" }) : null} />
          : <span className="text-red-11">{status}{w.run?.terminalReason ? `: ${w.run.terminalReason}` : ""}</span>}
      </div>
      {/* A routine's summary is its tool outcomes joined (ids and action numbers) and reads as a short list in run
          order; a chat answer is the model's own words, shown as a safe Markdown subset with its cited results as
          source chips. The stored text keeps the ids for the graders. */}
      {w.run?.summary && !working ? (
        w.run.routineRunId
          ? <p data-testid={background ? "agent-background-answer" : TID.agentAnswer} data-assist-untrusted={w.run.tainted ? "" : undefined} className="text-2 leading-[22px] whitespace-pre-wrap text-gray-12">{routineSummaryText(w.run.summary)}</p>
          : <AnswerView testId={TID.agentAnswer} text={w.run.summary} runId={runId} untrusted={!!w.run.tainted} />
      ) : null}
      {closing?.choose ? (
        <div className="flex flex-col gap-1.5" role="group" aria-label={ASSIST_COPY.choose}>
          <span className="text-1 text-gray-10">{ASSIST_COPY.choose}</span>
          <div className="flex flex-wrap gap-1.5">
            {closing.choose.options.map((o) => <button key={o.id} type="button" data-testid={ASSIST_TID.choice} data-entity={o.id} onClick={() => void assist.ask(choiceText(o), { source: "panel" })} className="rounded-full px-2.5 py-1 text-1 text-gray-12 shadow-[var(--shadow-border)] hover:bg-gray-2">{o.label}</button>)}
          </div>
        </div>
      ) : null}
      {shownChips.length || place ? (
        <div className="flex flex-wrap gap-1.5">
          {shownChips.map((c) => <button key={c.id} type="button" data-testid={ASSIST_TID.chip} data-entity={c.id} onClick={() => assist.playChip(c, runId)} className="rounded-full bg-gray-3 px-2.5 py-1 text-1 text-gray-12 hover:bg-gray-4">{chipText(c, pathname, chipLabel)}</button>)}
          {place ? <button type="button" data-testid={ASSIST_TID.place} data-route={place.route} onClick={() => assist.playPlace(place, runId)} className="inline-flex items-center gap-1 rounded-full bg-gray-3 px-2.5 py-1 text-1 text-gray-12 hover:bg-gray-4"><MapPin className="size-3" aria-hidden />{CONVERSATION_COPY.takeMeThere}</button> : null}
        </div>
      ) : null}
      <Link href={`/app/runs/${runId}`} className={cn("inline-flex w-fit items-center gap-1 text-1 text-gray-10 hover:text-foreground")}>Open run <ExternalLink className="size-3" /></Link>
    </div>
  );
}

/**
 * A conversation run that ended without an answer, in the cursor card's words: a red row "Something went wrong. Try
 * again." with Retry (which sends the turn's question again in the same conversation), or "Stopped. Nothing else
 * changes." The run's own reason stays in the tooltip.
 */
export function EndedRow({ ended, reason, onRetry }: { ended: "failed" | "stopped"; reason: string | null; onRetry: (() => void) | null }) {
  if (ended === "stopped") return <span data-testid={CONVERSATION_TID.stopped} className="text-gray-11">{CONVERSATION_COPY.stopped}</span>;
  return (
    <div role="alert" data-testid={CONVERSATION_TID.runFailed} className="flex items-center gap-2 rounded-lg bg-red-3 px-3 py-2 text-1 text-red-11">
      <span className="min-w-0 flex-1" title={reason ?? undefined}>{CONVERSATION_COPY.runFailed}</span>
      {onRetry ? <button type="button" data-testid={CONVERSATION_TID.retry} onClick={onRetry} className="font-medium underline">{CONVERSATION_COPY.retry}</button> : null}
    </div>
  );
}
