"use client";
import { useState } from "react";
import { Check, Clock, ShieldAlert, X } from "lucide-react";
import { Badge, Button, Card, DiffTable } from "@weft/ui/components";
import { cn } from "@weft/ui";
import { TID, tid, type DecisionResult, type Proposal } from "@weft/contracts";
import { errorText, useMutation, useSimClock } from "@/lib/api/hooks";
import { fmtDateTime, humanTimes, relative, statusLabel } from "../format";
import { codeWords, humanLine, splitChecks, valueText, type Severity } from "../copy";
import { RULE_LABEL, SEVERITY_TONE } from "../expenses/labels";
import { principalName, refHref } from "../refs";
import { noteLabel, proposerOf, type Proposer } from "./proposer";
import { useRoutineNames } from "../routine-names";
import { RiskLevelChip } from "../risk";
import { decideProposal, type Decision } from "./decide";
import { taintText } from "../agent/untrusted";
import { idleMoneyRow } from "../card-rows";
import { shownTaint, useUntrustedFlagging } from "@/lib/untrusted-flag";
import { evidenceItems, proposalChips, shortLabel } from "../proposal-facts";
import { CardDetails, EvidenceList, ProposalChips, proposalDetails } from "../proposal-parts";

const SEVERITY_WORD: Record<Severity, string> = { block: "Blocks", review: "Review", info: "Note" };
const APPROVE_REASONS = [{ code: "looks_right", label: "Looks right" }, { code: "verified_source", label: "Verified against the source" }] as const;
/** A decision's reason code as the words the person chose it by. */
export function reasonLabel(code: string): string {
  return [...DENY_REASONS, ...APPROVE_REASONS].find((r) => r.code === code)?.label ?? statusLabel(code);
}

export const DENY_REASONS = [
  { code: "incorrect", label: "Incorrect or not grounded" },
  { code: "needs_changes", label: "Needs changes" },
  { code: "not_needed", label: "Not needed" },
  { code: "wrong_timing", label: "Wrong timing" },
  { code: "other", label: "Other" },
] as const;

/** A content block's heading: a decision note stays on the claim, so it is not labelled as content to be sent. */
export function contentLabel(label: string): string {
  if (label === "Content to be sent") return label;
  if (/^Decision note$/i.test(label)) return "Decision note (kept on the claim)";
  return `Content to be sent: ${label}`;
}

/** Who proposed the change, in plain words; the routine run id and the agent run's link are in Details. */
function ProposedBy({ who }: { who: Proposer }) {
  const names = useRoutineNames(who.kind === "routine" ? [who.routineRunId] : []);
  switch (who.kind) {
    case "routine": return <>{names[who.routineRunId] ? `Routine: ${names[who.routineRunId]}` : "Routine"}</>;
    case "agent": return <>Weft agent</>;
    case "person": return <>{principalName(who.principalId)}</>;
    case "unknown": return <span className="text-gray-10">Not recorded</span>;
  }
}

/** The line a decided card shows when the narrated task that filed it goes on once its cards are decided. */
export const TASK_CONTINUES = "The agent continues this task.";

/**
 * One decision card (SPEC 11.3 /app/inbox). Free text renders only as text: React escapes it and nothing is truncated.
 * `continues`: the card was filed by a narrated task that goes on once its cards are decided (contracts ext/present.ts).
 */
export function ProposalCard({ p, continues = false }: { p: Proposal; continues?: boolean }) {
  const clock = useSimClock();
  const now = clock.data?.now ?? p.createdAt;
  const [mode, setMode] = useState<"idle" | "deny" | "approve-note">("idle");
  const [reason, setReason] = useState<string>("");
  const [note, setNote] = useState("");
  const [result, setResult] = useState<DecisionResult | null>(null);
  const m = useMutation((decision: Decision, body?: { reasonCode: string | null; note: string | null }) => decideProposal(p.id, decision, body));

  async function decide(decision: Decision, body?: { reasonCode: string | null; note: string | null }) {
    const r = await m.run(decision, body);
    if (r) setResult(r as DecisionResult);
  }
  const pending = p.status === "pending";
  // The untrusted-content banner shows only while that flagging is on (archived, so off by default).
  const taint = shownTaint(useUntrustedFlagging(), p.taintedBy);
  const isSuggestion = p.kind === "suggestion";
  const expired = new Date(p.expiresAt).getTime() <= new Date(now).getTime();
  const who = proposerOf(p);
  const diff = splitChecks(p.diff);
  // A row that changes nothing a person decides on ("not scheduled" to "not paid" on a return) is left out, and so is
  // a row whose before and after read the same ("Excluded (blocked) None → None").
  const shown = diff.rows
    .filter((r) => !idleMoneyRow(String(r.before ?? ""), String(r.after ?? "")))
    .map((r) => { const l = shortLabel(humanLine(r.label)); return { ...r, label: l.label, title: l.full ?? undefined, before: valueText(r.before), after: valueText(r.after) }; })
    .filter((r) => r.before !== r.after);
  const chips = proposalChips(p);
  const evidence = evidenceItems(p.evidence, refHref, humanLine);

  return (
    <Card data-testid={tid.inboxCard(p.id)} data-tour="inbox-card" data-proposal-id={p.id} data-proposer-run={p.proposerRunId ?? undefined} data-command={p.command ?? undefined} data-has-diff={p.diff.length ? "true" : "false"} data-status={p.status} data-tainted={taint ? "true" : "false"} className="overflow-hidden">
      {taint ? (
        <div data-testid={TID.inboxTaintedBanner} role="alert" className="flex items-start gap-2 border-b border-amber-9/30 bg-amber-3 px-4 py-2 text-[13px] text-amber-11">
          <ShieldAlert className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0 break-words" title={taint}>This run read untrusted content: {taintText(taint)}. Read the content below before you approve.</span>
        </div>
      ) : null}
      <div className="flex flex-col gap-3 px-4 py-4">
        {/* A plain risk level on every card and plain chips when they matter (UI revamp feature 5); the tier code and
            the command are in Details. */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span data-tour="proposal-risk" className="inline-flex"><RiskLevelChip risk={p.risk} kind={p.kind} /></span>
          <ProposalChips chips={chips} />
          {isSuggestion ? <Badge tone="blue">Suggestion</Badge> : null}
          {p.kind === "routine_enable" ? <Badge tone="blue">Enable routine</Badge> : null}
          {p.kind === "secret_request" ? <Badge tone="amber">Secret request</Badge> : null}
          <span className="flex-1" />
          {pending ? (
            <span className={cn("inline-flex items-center gap-1 text-1 tabular", expired ? "text-red-11" : "text-gray-10")} title={`Expires ${fmtDateTime(p.expiresAt)}`}>
              <Clock className="size-3.5" /> {expired ? "Expired" : `Expires ${relative(p.expiresAt, now)}`}
            </span>
          ) : <Badge tone={p.status === "executed" || p.status === "approved" ? "green" : p.status === "denied" || p.status === "failed" ? "red" : "gray"}>{statusLabel(p.status)}</Badge>}
        </div>
        <h3 className="text-3 font-medium leading-6 text-balance break-words">{humanLine(p.headline)}</h3>
        <dl className="flex flex-wrap gap-x-4 gap-y-1 text-1">
          <div className="flex min-w-0 gap-1.5"><dt className="text-gray-10">For</dt><dd className="min-w-0 break-words text-gray-12">{principalName(p.onBehalfOf)}</dd></div>
          <div className="flex min-w-0 gap-1.5"><dt className="text-gray-10">Proposed by</dt><dd className="min-w-0 break-words text-gray-12"><ProposedBy who={who} /></dd></div>
        </dl>
        {shown.length ? <DiffTable data-testid={TID.proposalDiff} data-tour="proposal-diff" rows={shown} /> : null}
        {diff.checks.length ? (
          <ul data-testid="proposal-checks" className="flex flex-col gap-1.5">
            {diff.checks.map((c, i) => (
              <li key={i} title={c.rule} className="flex min-w-0 items-start gap-2 text-[13px] leading-5">
                {c.severity ? <Badge size="xs" tone={SEVERITY_TONE[c.severity]} className="mt-0.5 shrink-0">{SEVERITY_WORD[c.severity]}</Badge> : null}
                <span className="min-w-0 break-words"><span className="font-medium">Policy check, {(RULE_LABEL[c.rule] ?? codeWords(c.rule)).toLowerCase()}:</span> {c.message}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {p.content.length ? (
          <div data-testid={TID.proposalContent} className="flex flex-col gap-2">
            {p.content.map((c, i) => (
              <div key={i} className="rounded-lg border border-[var(--app-border)]">
                <div className="border-b border-[var(--app-border)] bg-gray-2 px-3 py-1.5 text-1 font-medium text-gray-11">{contentLabel(c.label)}</div>
                <pre data-assist-untrusted="" className="max-w-full overflow-x-auto px-3 py-2 font-sans text-[13px] leading-5 break-words whitespace-pre-wrap">{c.text}</pre>
              </div>
            ))}
          </div>
        ) : null}
        {p.agentNote && !p.content.some((c) => c.text.trim() === p.agentNote!.trim()) ? (
          <div className="rounded-lg bg-gray-2 px-3 py-2">
            <div data-testid="proposal-note-label" data-proposer={who.kind} className="text-1 font-medium text-gray-11">{noteLabel(who, principalName)}</div>
            <p data-assist-untrusted="" className="mt-0.5 text-[13px] leading-5 break-words whitespace-pre-wrap text-gray-12 max-mobile:line-clamp-3" title={humanTimes(p.agentNote)}>{humanTimes(p.agentNote)}</p>
          </div>
        ) : null}
        <EvidenceList items={evidence} />
        {!pending ? (
          <div className="text-1 text-gray-10">
            {p.decidedBy ? <>Decided by {principalName(p.decidedBy)}{p.decidedAt ? ` on ${fmtDateTime(p.decidedAt)}` : ""}</> : null}
            {p.decisionCode ? <> · Reason: {reasonLabel(p.decisionCode).toLowerCase()}</> : null}
            {p.decisionNote ? <> · <span data-assist-untrusted="">{p.decisionNote}</span></> : null}
          </div>
        ) : null}
        {!pending && continues ? <p data-testid="inbox-task-continues" className="text-1 text-gray-11">{TASK_CONTINUES}</p> : null}
        <CardDetails items={proposalDetails(p)} />
      </div>
      {pending ? (
        <div data-decide-area="" className="flex flex-col gap-2 border-t border-[var(--app-border)] bg-gray-2 px-4 py-3">
          {mode !== "idle" ? (
            <div className="grid gap-2 tablet:grid-cols-[200px_1fr]">
              <select aria-label="Reason code" value={reason} onChange={(e) => setReason(e.target.value)} className="h-8 rounded-lg border border-[var(--app-border)] bg-card px-2 text-[13px]">
                <option value="">{mode === "deny" ? "Choose a reason" : "Reason (optional)"}</option>
                {(mode === "deny" ? DENY_REASONS : APPROVE_REASONS).map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
              </select>
              <input aria-label="Note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional, never sent to the agent)" className="h-8 min-w-0 rounded-lg border border-[var(--app-border)] bg-card px-2 text-[13px]" />
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {isSuggestion ? (
              <>
                <Button variant="primary" size="sm" disabled={m.pending} onClick={() => void decide("start")}>Start</Button>
                <Button size="sm" disabled={m.pending} onClick={() => void decide("dismiss")}>Dismiss</Button>
              </>
            ) : mode === "deny" ? (
              <>
                <Button data-testid={TID.inboxDeny} variant="danger" size="sm" disabled={m.pending || !reason} onClick={() => void decide("deny", { reasonCode: reason, note: note || null })}><X /> Confirm deny</Button>
                <Button variant="ghost" size="sm" onClick={() => setMode("idle")}>Cancel</Button>
              </>
            ) : (
              <>
                <Button data-testid={TID.inboxApprove} data-tour="proposal-approve" variant="primary" size="sm" disabled={m.pending || expired} onClick={() => void decide("approve", { reasonCode: reason || null, note: note || null })}><Check /> Approve</Button>
                <Button data-testid={TID.inboxDeny} size="sm" disabled={m.pending} onClick={() => { setMode("deny"); setReason(""); }}><X /> Deny</Button>
                {mode === "idle" ? <Button variant="ghost" size="sm" onClick={() => setMode("approve-note")}>Add reason</Button> : null}
              </>
            )}
            <span className="flex-1" />
            {m.error ? <span role="alert" className="text-1 text-red-11">{errorText(m.error)}</span> : null}
            {result && !result.ok ? <span role="alert" title={result.code} className="text-1 text-red-11">{humanTimes(result.message)}</span> : null}
          </div>
        </div>
      ) : null}
    </Card>
  );
}
