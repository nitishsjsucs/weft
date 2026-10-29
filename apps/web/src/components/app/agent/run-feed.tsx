"use client";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { CircleAlert, ExternalLink, MapPin, ShieldAlert, ShieldCheck } from "lucide-react";
import { Trace, TraceDescription, TraceLine, TraceTitle } from "@weft/ui/components";
import { cn } from "@weft/ui";
import { TID, type ApprovalCardW3, type Proposal, type ProposalStatus } from "@weft/contracts";
import { knownRunStatus, watchRun, type RunWatch } from "@/lib/api/sse";
import { client, invalidate } from "@/lib/api/hooks";
import { useAppPathname } from "@/lib/pathname";
import { FINALE_COPY, lastRound } from "../../../../../../packages/contracts/src/ext/present";
import { ASSIST_TID, choiceText, CONVERSATION_TID } from "../../../../../../packages/contracts/src/ext/assist";
import { CHAT_TURN_TID, isPresentationTool, turnWork, type ChatTurnTraceExtras } from "../../../../../../packages/contracts/src/ext/chat-turn";
import { AGENT_MODE_TID } from "../../../../../../packages/contracts/src/ext/agent-mode";
import { narrationFor, roundLabel, taskOver } from "../../assist/presenter-core";
import { AGENT_MODE_COPY, ASSIST_COPY, CONVERSATION_COPY, TASK_COPY } from "../../assist/copy";
import { chipLabel, effectsToPlay, type AssistTrace } from "../../assist/run-core";
import { chipsFor, chipText, effectLine, endedRow, leadSentence, pickOptions } from "../../assist/conversation-core";
import { useAssistAsk, useAssistNotes } from "../../assist/bridge";
import { chartsFor, isChipStep, stepState, stepSummary, toolLabel } from "./run-steps";
import { StepReport } from "./chart";
import { ApprovalCard } from "./approval-card";
import { AnswerView } from "./answer-view";
import { parseAnswer, recordNames } from "./answer";
import { routineIdOf } from "./follow";
import { taintText } from "./untrusted";
import { AnswerFooter, TurnActions, TurnNote, WorkLine, type TurnAction } from "./turn";
import { answerCopyText, citeInfo, elapsedWords, flaggedPaycheckLines, roundStartMs, runLiveTitle, WORK_COPY, workSummary } from "./work-line";
import { shownTaint, useUntrustedFlagging } from "@/lib/untrusted-flag";
import { useAnswerActions } from "@/lib/answer-actions";
import { routineSummaryText } from "../copy";

/** What a finished turn tells the panel: its status, and the lead line a screen reader hears ("Weft agent: ..."). */
export interface TurnReport { runId: string; status: string | undefined; working: boolean; lead: string | null }

const WORKING = new Set(["queued", "running"]);

/**
 * One run in the agent panel or on the Agent page, as one turn reads (UI revamp features 2 and 4): one quiet work line
 * (closed; it opens to the tool steps, the effects that played and Open full run), the answer unframed with named
 * citation chips, its charts and approval cards, a task's controls (Continue now, Stop task), then Copy and Retry.
 * The other action buttons (the choices, "Show me" chips, "Take me there", "Show me what happened") are archived
 * behind answerActionsOn (lib/answer-actions.ts, off by default): with it off a choice names its candidates in words,
 * for the person to type or say. Nothing here moves the page on its own: every button is the person's to press.
 * Nothing animates that was already there when the turn mounted (history never animates).
 *
 * `background`: a routine run the panel followed on its own; its answer keeps a separate test id so a scripted check
 * that waits for "the next answer" after a question never takes a routine summary for it. `ownTask`: the person's own
 * narrated task the panel follows. `woken`: a task a decision woke ("Your decision is in. The task continued.").
 * `question`: the turn's question, which Retry sends again in the panel's conversation; `onRetry` replaces that (the
 * Agent page sends it on its own lane). `reading`: the Agent page's larger prose. `quietFooter`: an older turn, whose
 * Copy and Retry show on hover or focus.
 */
export function RunFeed({ runId, label, latest = true, background = false, ownTask = false, woken = false, onReport, question, onRetry, reading = false, quietFooter = false }: {
  runId: string; label?: string; latest?: boolean; background?: boolean; ownTask?: boolean; woken?: boolean; onReport?: (r: TurnReport) => void; question?: string;
  onRetry?: (() => void) | null; reading?: boolean; quietFooter?: boolean;
}) {
  const [w, setW] = useState<RunWatch>({ run: null, steps: [], trace: null, mode: "idle" });
  // Decisions made on this feed's own cards, so the step line changes at once (the trace re-read follows).
  const [decided, setDecided] = useState<Record<string, ProposalStatus>>({});
  const assist = useAssistAsk();
  const notes = useAssistNotes(runId);
  const pathname = useAppPathname();
  const actionsOn = useAnswerActions();
  // Untrusted-content flagging is archived (lib/untrusted-flag.tsx): its banner and the notice line show only while on.
  const flag = useUntrustedFlagging();
  useEffect(() => {
    let last = "";
    return watchRun(runId, (next) => {
      setW(next);
      if (next.run && next.run.status !== last) { last = next.run.status; if (next.run.status !== "running" && next.run.status !== "queued") invalidate(); }
    });
  }, [runId]);
  // Before its watch reads the run row, the status this tab last knew for it (lib/api/sse.ts knownRunStatus): "queued"
  // for a turn just sent, so Send is Stop at once; nothing for history this tab never saw, which is then not working
  // (history opened in the panel must never flash the live line, the shimmer or a Stop button) and reads as a neutral
  // line until a real status comes.
  const status = w.run?.status ?? knownRunStatus(runId);
  const known = !!status;
  const working = !!status && WORKING.has(status);
  // History never animates: only a turn this feed first saw working fades its answer in and raises its buttons.
  const firstSeen = useRef<"working" | "settled" | null>(null);
  if (status && firstSeen.current === null) firstSeen.current = working ? "working" : "settled";
  const fresh = firstSeen.current === "working";
  // The assistant's own presentation calls are not tool work: they show as effect rows, never as tool steps.
  const chips = w.steps.filter((s) => isChipStep(s) && !isPresentationTool(s.toolName));
  // A report is a chart only when the question asked for one; otherwise it is an ordinary source of the answer.
  const reports = chartsFor(w.steps, question, !!w.run?.routineRunId);
  // What the run's results call its records, so an id in the answer reads as its record.
  const names = useMemo(() => recordNames(w.steps), [w.steps]);
  // Wave 3: one card per proposal this run filed, built by the API from the stored preview (trace.cards).
  const trace = w.trace as (AssistTrace & ChatTurnTraceExtras) | null;
  const cards: ApprovalCardW3[] = trace?.cards ?? [];
  const proposalOf = (id: string): Proposal | undefined => trace?.proposals?.find((p) => p.id === id);
  const statusOf = (id: string): ProposalStatus | undefined => decided[id] ?? proposalOf(id)?.status;
  // The effects that played (or would): grounded ui__* calls of settled steps, fenced by the run's show tier.
  const effects = useMemo(() => {
    const tier = trace?.show ?? null;
    return effectsToPlay(w.steps, !working, tier).map((p) => ({ n: p.n, line: effectLine(p.effect, !!w.run?.tainted) })).filter((x): x is { n: number; line: string } => !!x.line);
  }, [w.steps, working, trace?.show, w.run?.tainted]);
  // A narrated task (contracts ext/present.ts) reads as its scenes' code captions, each with the grounded line the
  // agent wrote beside its batch. A task the conversation knows is one (ownTask) reads as a task from its first frame.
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

  // ---- the work line: the server's time and counts once settled; the live step and a timer while it works --------
  // The counts are the server's (trace.work); a server before the revamp (or the static mocks) gets the same count
  // from the steps here, with the proposals' live status.
  // A decision made on a card here counts at once (the trace re-read follows).
  const filedIds = trace?.cardsFiled ?? cards.map((c) => c.proposalId);
  const livePending = cards.filter((c) => filedIds.includes(c.proposalId) && (statusOf(c.proposalId) ?? "pending") === "pending").length;
  const work = trace?.work ?? turnWork(w.steps);
  const settledWork = { ...work, pending: trace?.work ? Math.min(work.pending, livePending) : livePending };
  const [now, setNow] = useState(() => Date.now());
  const mountedAt = useRef(Date.now());
  useEffect(() => {
    if (!working) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(t);
  }, [working]);
  const settled = workSummary(settledWork, { status, taskState: w.task?.state ?? null });
  const flagged = w.run?.routineRunId ? flaggedPaycheckLines(w.steps) : [];
  const liveCaption = runLiveTitle({ steps: w.steps, captions: lines.map((l) => l.caption), woken });
  const title = !known ? WORK_COPY.loading : working ? liveCaption : settled.title;
  const timer = working ? elapsedWords(roundStartMs(w.steps, trace?.work) ?? mountedAt.current, now) : null;

  // A conversation run (not a routine's, not one that started on its own) that ended without an answer reads in the
  // cursor card's words: "Something went wrong. Try again." with Retry, or "Stopped. Nothing else changes."
  const ended = !working && !background && !w.run?.routineRunId ? endedRow(status) : null;
  const retry = onRetry !== undefined ? onRetry : question ? () => void assist.ask(question, { source: "panel" }) : null;
  const answer = w.run?.summary && !working ? w.run.summary : null;
  const listed = flagged.length > 0 && !background;
  const review = (() => {
    const t = answer && w.run?.routineRunId ? routineSummaryText(answer) : "";
    const at = t.indexOf("Proposed: ");
    return at < 0 ? { found: t, proposed: null } : { found: t.slice(0, at).trim(), proposed: t.slice(at).trim() };
  })();
  const odd = !working && status && !["done", "waiting", "cancelled"].includes(status) ? `${status}${w.run?.terminalReason ? `: ${w.run.terminalReason}` : ""}` : null;

  // ---- the action buttons: a task's controls; archived (actionsOn): the choices, "Show me" chips, "Take me there" ---
  const actions: TurnAction[] = [];
  if (task && !background) {
    // On the last round Continue now has no round to start: the cards are the person's to finish.
    if (status === "waiting" && !lastRound(w.task)) {
      actions.push({ key: "continue", label: act === "sending" ? TASK_COPY.continuing : TASK_COPY.continueNow, disabled: act === "sending", testId: CONVERSATION_TID.taskContinue,
        onClick: () => { setAct("sending"); void client.post("/v1/agent/runs/:id/continue", { params: { id: runId } }).then(() => { setAct("idle"); invalidate(); }, () => setAct("failed")); } });
    }
    if (status && !taskOver(status)) {
      actions.push({ key: "stop", label: TASK_COPY.stopTask, testId: CONVERSATION_TID.taskStop,
        onClick: () => void client.post("/v1/agent/runs/:id/cancel", { params: { id: runId } }).then(() => invalidate(), () => setAct("stopFailed")) });
    }
    // Nothing plays on its own: the scenes play again only when the person asks for them (archived with the chips).
    if (actionsOn && scenes.length && !working) actions.push({ key: "replay", label: TASK_COPY.replay, testId: ASSIST_TID.taskReplay, onClick: () => assist.replay(runId) });
  }
  const choices = closing?.choose?.options ?? [];
  const picks = pickOptions(closing?.choose);
  for (const o of actionsOn ? choices : []) {
    actions.push({ key: `choice:${o.id}`, label: o.label, testId: ASSIST_TID.choice, attrs: { "data-entity": o.id }, onClick: () => void assist.ask(choiceText(o), { source: "panel" }) });
  }
  for (const c of actionsOn ? shownChips : []) {
    actions.push({ key: `chip:${c.id}`, label: chipText(c, pathname, chipLabel), testId: ASSIST_TID.chip, attrs: { "data-entity": c.id }, onClick: () => assist.playChip(c, runId) });
  }
  if (actionsOn && place) actions.push({ key: "place", label: CONVERSATION_COPY.takeMeThere, icon: <MapPin aria-hidden />, testId: ASSIST_TID.place, attrs: { "data-route": place.route }, onClick: () => assist.playPlace(place, runId) });
  const taskInfo = task ? [roundLabel(w.task), w.task?.note ?? null, queued && queued > 0 ? FINALE_COPY.queuedBehind(queued) : null].filter((x): x is string => !!x) : [];

  return (
    <div className="group/turn flex min-w-0 flex-col gap-2" data-tour="agent-run" data-run-id={runId} data-status={status ?? "starting"} data-terminal-reason={w.run?.terminalReason ?? undefined} data-stream-mode={w.mode}>
      {/* A run with no question of its own above it (one that started on its own, a watched run) says what it is. */}
      {label && (background || !question) ? <div className="text-1 text-gray-10">{task && !background ? CONVERSATION_COPY.taskRow(label) : label}{background && !ownTask ? <span className="text-gray-9"> (started on its own)</span> : null}</div> : null}
      {woken && !background ? <div data-testid={CONVERSATION_TID.woken} className="text-1 text-gray-10">{CONVERSATION_COPY.taskWoken}</div> : null}
      <WorkLine title={title} timer={timer} running={working} error={!working && settled.error} status={status ?? "starting"} statusTestId={latest ? TID.agentStatus : undefined}>
        <Trace>
          {label && question && !background ? <TraceLine><TraceTitle>{task ? CONVERSATION_COPY.taskRow(label) : label}</TraceTitle></TraceLine> : null}
          {task ? (
            <ul className="flex flex-col gap-1" data-testid={CONVERSATION_TID.taskLines}>
              {lines.map((l) => (
                <li key={l.key} data-testid={CONVERSATION_TID.taskLine} data-kind={l.kind} className="flex min-w-0 flex-col">
                  <span className="min-w-0 break-words text-gray-11">{l.caption}</span>
                  {l.narration ? <span className="min-w-0 text-1 break-words text-gray-10">{l.narration}</span> : null}
                </li>
              ))}
            </ul>
          ) : (
            <ul className="flex flex-col gap-1">
              {chips.map((s) => {
                const { tone, note, proposalId } = stepState(s.outcome, statusOf);
                const wire = toolLabel(s.toolName);
                const summary = stepSummary(s);
                const bad = tone === "refused" || tone === "error";
                return (
                  <li key={s.n} data-testid={TID.agentStep} data-outcome={s.outcome ?? ""} data-state={tone} data-tool={wire ?? undefined}>
                    <TraceLine status={bad ? "error" : undefined} className="w-full items-start" title={!reading && wire && wire !== summary ? wire : undefined}>
                      {bad ? <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden /> : null}
                      <span className="min-w-0 break-words">{summary}{reading && wire && wire !== summary ? <span className="ml-1.5 font-mono text-0 text-gray-9">{wire}</span> : null}</span>
                      {proposalId && note ? <TraceDescription>{note}</TraceDescription> : null}
                    </TraceLine>
                  </li>
                );
              })}
            </ul>
          )}
          {effects.length ? (
            <ul className="flex flex-col gap-1" data-testid={CONVERSATION_TID.effectLines}>
              {effects.map((e) => <li key={e.n} data-testid={CONVERSATION_TID.effectLine} className="min-w-0 break-words text-gray-11">{e.line}</li>)}
            </ul>
          ) : null}
          {known && !working && !chips.length && !effects.length && !lines.length ? <TraceLine><TraceTitle className="whitespace-normal">{WORK_COPY.noSteps}</TraceTitle></TraceLine> : null}
          {odd ? <TraceLine status="error"><TraceTitle>{odd}</TraceTitle></TraceLine> : null}
          <Link href={`/app/runs/${runId}`} data-testid={CHAT_TURN_TID.workRun} className="inline-flex w-fit items-center gap-1 text-1 text-gray-10 hover:text-foreground">{WORK_COPY.openRun} <ExternalLink className="size-3" aria-hidden /></Link>
        </Trace>
      </WorkLine>
      {/* Only while untrusted-content flagging is on (archived, off by default): the old banner, unchanged. */}
      {w.run && shownTaint(flag, w.run.taintedBy, w.run.tainted) ? (
        <div className="flex items-start gap-1.5 rounded-lg bg-amber-3 px-2 py-1.5 text-1 text-amber-11"><ShieldAlert className="mt-px size-3.5 shrink-0" /><span title={w.run.taintedBy ?? undefined}>This run read untrusted content: {taintText(w.run.taintedBy)}. Every write it asked for became a proposal.</span></div>
      ) : null}
      {/* An agency notice's text is untrusted; a run that stayed untainted never read it. Only while flagging is on:
          with it off no run is marked, so "never shown" would not be known to be true. */}
      {w.run && !working && flag === true && !w.run.tainted && routineIdOf(w.run) === "rt_agency_notice" ? (
        <div data-testid="agent-notice-untrusted" className="flex items-start gap-1.5 text-[13px] leading-5 text-gray-11"><ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-green-11" />Worked from the notice&apos;s parsed fields; its text is untrusted and was never shown to the agent.</div>
      ) : null}
      {/* A routine's summary is its tool outcomes joined and reads as a short list in run order; a chat answer is the
          model's own words, shown as a safe Markdown subset with its cited results as named chips. The stored text
          keeps the ids for the graders. */}
      {answer ? (
        w.run!.routineRunId
          ? <div className={cn("flex max-w-[68ch] flex-col gap-2 text-gray-12", reading ? "text-[15px]" : "text-2", "leading-[1.5]", fresh && "animate-fade-in")}>
              <p data-testid={background ? "agent-background-answer" : TID.agentAnswer} data-assist-untrusted={w.run!.tainted ? "" : undefined} className="whitespace-pre-wrap">{listed ? review.found : routineSummaryText(answer)}</p>
              {/* A payroll review names each flagged paycheck and why, from the explanations it saved, then what it
                  proposed, so it reads in order: what it found, then what waits for a person. */}
              {listed ? (
                <>
                  <ul data-testid="agent-flagged-paychecks" className="flex list-disc flex-col gap-1 pl-5">
                    {flagged.map((f) => <li key={f.name} data-held-back={f.heldBack ? "" : undefined}><span className="font-medium">{f.name}:</span> {f.text}</li>)}
                  </ul>
                  {review.proposed ? <p className="whitespace-pre-wrap">{review.proposed}</p> : null}
                </>
              ) : null}
            </div>
          : <AnswerView testId={TID.agentAnswer} text={answer} runId={runId} untrusted={!!w.run!.tainted} sources={trace?.sources} citeOf={(id) => citeInfo(w.steps, id)} names={names} reading={reading} animate={fresh} />
      ) : ended ? <EndedRow ended={ended} reason={w.run?.terminalReason ?? null} onRetry={retry} /> : null}
      {reports.map((r) => <StepReport key={r.stepN} runId={runId} item={r} />)}
      {cards.map((c) => <ApprovalCard key={c.proposalId} card={c} status={proposalOf(c.proposalId)?.status} taintedBy={proposalOf(c.proposalId)?.taintedBy ?? null} proposal={proposalOf(c.proposalId)} onDecided={(r) => { if (r.ok) setDecided((d) => ({ ...d, [c.proposalId]: r.proposal.status })); invalidate(); }} />)}
      {task && !background && (taskInfo.length || act === "failed" || act === "stopFailed") ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-1 text-gray-10" data-testid={CONVERSATION_TID.taskState} data-state={w.task?.state ?? ""}>
          {taskInfo.map((t) => <span key={t}>{t}</span>)}
          {act === "failed" ? <span role="alert" className="text-red-11">{TASK_COPY.continueFailed}</span> : act === "stopFailed" ? <span role="alert" className="text-red-11">{TASK_COPY.stopFailed}</span> : null}
        </div>
      ) : null}
      {/* With the choice buttons archived, a question that asks which one (pickOptions) names the candidates: the person types or says one. */}
      {!actionsOn && picks.length ? <p data-testid={AGENT_MODE_TID.chooseLine} className="text-2 text-gray-11">{AGENT_MODE_COPY.which(picks.map((c) => chipLabel(c)))}</p> : null}
      <TurnActions actions={actions} animate={fresh} label={actionsOn && closing?.choose ? ASSIST_COPY.choose : undefined} />
      {notes.length ? <ul role="status" className="flex flex-col gap-1">{notes.map((n) => <li key={n} data-testid={ASSIST_TID.note} className="text-1 text-gray-11">{n}</li>)}</ul> : null}
      {answer && !background ? <AnswerFooter text={w.run!.routineRunId ? (listed ? [review.found, ...flagged.map((f) => `- ${f.name}: ${f.text}`), review.proposed].filter(Boolean).join("\n") : routineSummaryText(answer)) : answerCopyText(parseAnswer(answer, names).blocks)} onRetry={question || onRetry ? retry : null} quiet={quietFooter} /> : null}
    </div>
  );
}

/**
 * A conversation run that ended without an answer, in the cursor card's words, as a quiet note in the answer's place:
 * "Something went wrong. Try again." with Retry (which sends the turn's question again in the same conversation), or
 * "Stopped. Nothing else changes." The run's own reason stays in the tooltip and in the work line's steps.
 */
export function EndedRow({ ended, reason, onRetry }: { ended: "failed" | "stopped"; reason: string | null; onRetry: (() => void) | null }) {
  if (ended === "stopped") return <TurnNote kind="note" testId={CONVERSATION_TID.stopped} text={CONVERSATION_COPY.stopped} />;
  return <TurnNote kind="error" testId={CONVERSATION_TID.runFailed} text={CONVERSATION_COPY.runFailed} title={reason ?? undefined} icon={<CircleAlert />} onRetry={onRetry} retryTestId={CONVERSATION_TID.retry} />;
}
