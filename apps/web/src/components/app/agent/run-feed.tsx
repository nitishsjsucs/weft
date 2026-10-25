"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Check, CircleAlert, CircleSlash, Clock, ExternalLink, ShieldAlert, ShieldCheck } from "lucide-react";
import { ShimmerText } from "@weft/ui/components";
import { cn } from "@weft/ui";
import { TID, W3_CHAT_TID, type ApprovalCardW3, type Proposal, type ProposalStatus } from "@weft/contracts";
import { watchRun, type RunWatch } from "@/lib/api/sse";
import { client, invalidate } from "@/lib/api/hooks";
import { FINALE_COPY, lastRound } from "../../../../../../packages/contracts/src/ext/present";
import { narrationFor, PILL_WORDS, roundLabel, taskOver } from "../../assist/presenter-core";
import { TASK_COPY } from "../../assist/copy";
import { isChipStep, ranToolsLine, reportOf, stepState, stepSummary, toolLabel, type ReportRef } from "./run-steps";
import { StepReport } from "./chart";
import { ApprovalCard } from "./approval-card";
import { AnswerView } from "./answer-view";
import { routineIdOf } from "./follow";
import { taintText } from "./untrusted";
import { routineSummaryText } from "../copy";

/** One run in the agent panel: tool trace chips, a shimmer status while it works, then the answer. */
/** `background`: a routine run the panel followed on its own; its answer keeps a separate test id so a scripted check
 * that waits for "the next answer" after a question never takes a routine summary for it. `ownTask`: the person's
 * own narrated task the panel follows (not one that started on its own). */
export function RunFeed({ runId, label, latest = true, background = false, ownTask = false }: { runId: string; label?: string; latest?: boolean; background?: boolean; ownTask?: boolean }) {
  const [w, setW] = useState<RunWatch>({ run: null, steps: [], trace: null, mode: "idle" });
  // Decisions made on this feed's own cards, so the step line changes at once (the trace re-read follows).
  const [decided, setDecided] = useState<Record<string, ProposalStatus>>({});
  useEffect(() => {
    let last = "";
    return watchRun(runId, (next) => {
      setW(next);
      if (next.run && next.run.status !== last) { last = next.run.status; if (next.run.status !== "running" && next.run.status !== "queued") invalidate(); }
    });
  }, [runId]);
  const status = w.run?.status;
  const working = !status || status === "queued" || status === "running";
  const chips = w.steps.filter(isChipStep);
  const reports = w.steps.map(reportOf).filter((r): r is ReportRef => r !== null);
  // Wave 3: one card per proposal this run filed, built by the API from the stored preview (trace.cards).
  const trace = w.trace as (typeof w.trace & { cards?: ApprovalCardW3[]; proposals?: Proposal[] }) | null;
  const cards = trace?.cards ?? [];
  const proposalOf = (id: string) => trace?.proposals?.find((p) => p.id === id);
  const statusOf = (id: string): ProposalStatus | undefined => decided[id] ?? proposalOf(id)?.status;
  const ran = working ? null : ranToolsLine(w.steps);
  // A narrated task (contracts ext/present.ts) reads as its scenes' code captions, each with the grounded line the
  // agent wrote beside its batch, and its state: the round, a pause or a stop in code words, the queue it waits in.
  const task = w.run?.mode === "task" || !!w.task;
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
  return (
    <div className="flex flex-col gap-1.5" data-tour="agent-run" data-run-id={runId} data-status={status ?? "starting"} data-stream-mode={w.mode}>
      {label ? <div className="text-1 text-gray-10">{label}{background && !ownTask ? <span className="text-gray-9"> (started on its own)</span> : null}</div> : null}
      {w.run?.tainted ? (
        <div className="flex items-start gap-1.5 rounded-lg bg-amber-3 px-2 py-1.5 text-1 text-amber-11"><ShieldAlert className="mt-px size-3.5 shrink-0" /><span title={w.run.taintedBy ?? undefined}>This run read untrusted content: {taintText(w.run.taintedBy)}. Every write it asked for became a proposal.</span></div>
      ) : null}
      {task ? (
        <ul className="flex flex-col gap-1" data-testid="agent-task-lines">
          {lines.map((l) => (
            <li key={l.key} data-testid="agent-task-line" data-kind={l.kind} className="flex min-w-0 flex-col text-[13px] leading-5 text-gray-11 animate-[weft-pop_.25s_ease-out] motion-reduce:animate-none">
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
      {/* An agency notice's text is untrusted; a run that stayed untainted never read it, which is worth saying when
          the notice carried an injected line (scenario 4), and true for every notice run. */}
      {w.run && !working && !w.run.tainted && routineIdOf(w.run) === "rt_agency_notice" ? (
        <div data-testid="agent-notice-untrusted" className="flex items-start gap-1.5 text-[13px] leading-5 text-gray-11"><ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-green-11" />Worked from the notice&apos;s parsed fields; its text is untrusted and was never shown to the agent.</div>
      ) : null}
      {reports.map((r) => <StepReport key={r.stepN} runId={runId} item={r} />)}
      {cards.map((c) => <ApprovalCard key={c.proposalId} card={c} status={proposalOf(c.proposalId)?.status} taintedBy={proposalOf(c.proposalId)?.taintedBy ?? null} onDecided={(r) => { if (r.ok) setDecided((d) => ({ ...d, [c.proposalId]: r.proposal.status })); invalidate(); }} />)}
      {ran ? <div data-testid={W3_CHAT_TID.ranTools} className="text-1 text-gray-10">{ran}</div> : null}
      {task ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-1 text-gray-10" data-testid="agent-task-state" data-state={w.task?.state ?? ""}>
          {roundLabel(w.task) ? <span>{roundLabel(w.task)}</span> : null}
          {w.task?.note ? <span className="text-amber-11">{w.task.note}</span> : null}
          {queued && queued > 0 ? <span>{FINALE_COPY.queuedBehind(queued)}</span> : null}
          {/* On the last round Continue now has no round to start: the cards are the person's to finish. */}
          {status === "waiting" && !lastRound(w.task) ? (
            <button type="button" data-testid="agent-task-continue" disabled={act === "sending"} onClick={() => { setAct("sending"); void client.post("/v1/agent/runs/:id/continue", { params: { id: runId } }).then(() => { setAct("idle"); invalidate(); }, () => setAct("failed")); }}
              className="inline-flex h-7 items-center rounded-md bg-gray-12 px-2 font-medium text-white disabled:opacity-50">{act === "sending" ? TASK_COPY.continuing : TASK_COPY.continueNow}</button>
          ) : null}
          {status && !taskOver(status) ? (
            <button type="button" data-testid="agent-task-stop" onClick={() => void client.post("/v1/agent/runs/:id/cancel", { params: { id: runId } }).then(() => invalidate(), () => setAct("stopFailed"))}
              className="inline-flex h-7 items-center rounded-md px-2 text-gray-11 shadow-[var(--shadow-border)] hover:bg-gray-2">{TASK_COPY.stopTask}</button>
          ) : null}
          {act === "failed" ? <span role="alert" className="text-red-11">{TASK_COPY.continueFailed}</span> : act === "stopFailed" ? <span role="alert" className="text-red-11">{TASK_COPY.stopFailed}</span> : null}
        </div>
      ) : null}
      <div data-testid={latest ? TID.agentStatus : undefined} data-status={status ?? "starting"} className="text-[13px]">
        {working ? <ShimmerText>{task && w.task?.state ? PILL_WORDS[w.task.state] : "Working..."}</ShimmerText>
          : status === "waiting" ? <span className="text-amber-11">Waiting for approval in the Inbox</span>
          : status === "done" ? <span className="text-gray-10">Done</span>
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
      <Link href={`/app/runs/${runId}`} className={cn("inline-flex w-fit items-center gap-1 text-1 text-gray-10 hover:text-foreground")}>Open run <ExternalLink className="size-3" /></Link>
    </div>
  );
}
