"use client";
// Interactive approval card (wave 3, ApprovalCardW3). Every value on it comes from the proposal's stored preview,
// built by the executor's approvalCardOf; the agent's own words never reach it. Approve and Deny call the same decide
// route as the Inbox (inbox/decide.ts), so a double click or a race with another surface still executes once; Open
// goes to the Inbox card with the full preview, the content to be sent and the agent's note. A proposal from a run
// that read untrusted content shows the Inbox's warning and is not approvable from the card: approve it in the Inbox,
// where the full content is on screen (Deny stays, since denying never executes anything). Both only while
// untrusted-content flagging is on (lib/untrusted-flag.tsx); it is archived, so by default neither shows.
// The card reads plainly (UI revamp feature 5): a risk level (Low, Medium or High) and plain chips when they matter,
// the changes with shorter labels, and the tier code, the command, the run link and the audit number behind Details.
import Link from "next/link";
import { useRef, useState } from "react";
import { Check, ExternalLink, ShieldAlert, X } from "lucide-react";
import { W3_CHAT_TID, type ApprovalCardW3, type DecisionResult, type Proposal, type ProposalStatus } from "@weft/contracts";
import { Button, Item, ItemActions, ItemContent, ItemHeader, ItemTitle } from "@weft/ui/components";
import { cn } from "@weft/ui";
import { errorText, useMutation } from "@/lib/api/hooks";
import { decideProposal } from "../inbox/decide";
import { RiskLevelChip } from "../risk";
import { proposalChips, shortLabel } from "../proposal-facts";
import { CardDetails, ProposalChips, proposalDetails } from "../proposal-parts";
import { ChangeValue, idleMoneyRow, splitChange } from "../card-rows";
import { cardField, humanLine } from "../copy";
import { taintText } from "./untrusted";
import { followInPlace } from "@/lib/url-state";
import { shownTaint, taintHidesApprove, useUntrustedFlagging } from "@/lib/untrusted-flag";
import { viewPatch } from "../../assist/surface-core";

/** The proposal in the Inbox. On the Inbox itself the Open link writes it in place (followInPlace), so the page shows it. */
const inboxHref = (proposalId: string) => `/app/inbox?proposal=${encodeURIComponent(proposalId)}`;

const OUTCOME: Partial<Record<ProposalStatus, { text: string; tone: string }>> = {
  executed: { text: "Approved and done", tone: "text-green-11" },
  approved: { text: "Approved", tone: "text-green-11" },
  failed: { text: "Approved, but it failed when it ran", tone: "text-red-11" },
  denied: { text: "Denied", tone: "text-gray-11" },
  dismissed: { text: "Dismissed", tone: "text-gray-11" },
  expired: { text: "Expired before anyone decided", tone: "text-gray-11" },
  superseded: { text: "Withdrawn as out of date", tone: "text-gray-11" },
};

/**
 * `status` is the proposal's live status when the caller has it (the run trace, a proposals read); else the card's.
 * `taintedBy` is the proposal row's taint source (the trace's or the proposal read's `taintedBy`); `known` is false
 * until the caller has read the proposal row, and Approve waits for it (fail closed on the taint check). With
 * flagging off the taint shows nothing and hides nothing. `proposal` is the proposal row when the caller has read it:
 * it adds the chips the card alone cannot tell (can't be undone, who it sends to) and the Details.
 */
export function ApprovalCard({ card, status, taintedBy = null, known = true, compact = false, proposal, onDecided }: { card: ApprovalCardW3; status?: ProposalStatus; taintedBy?: string | null; known?: boolean; compact?: boolean; proposal?: Proposal; onDecided?: (r: DecisionResult) => void }) {
  const [result, setResult] = useState<DecisionResult | null>(null);
  const m = useMutation((decision: "approve" | "deny") => decideProposal(card.proposalId, decision, decision === "deny" ? { reasonCode: "not_needed", note: null } : undefined));
  const live: ProposalStatus = (result?.ok ? result.proposal.status : undefined) ?? status ?? (card.status === "approved" ? "approved" : card.status);
  const pending = live === "pending";
  const outcome = OUTCOME[live];
  const box = useRef<HTMLDivElement>(null);
  const flag = useUntrustedFlagging();
  const shown = shownTaint(flag, taintedBy);
  async function decide(d: "approve" | "deny") {
    const r = await m.run(d);
    if (r) {
      setResult(r);
      onDecided?.(r);
      // Approve and Deny go once it is decided: focus stays on the card (its outcome line is announced), not the page body.
      requestAnimationFrame(() => {
        const a = document.activeElement;
        if (box.current && (!a || a === document.body || box.current.contains(a))) box.current.focus({ preventScroll: true });
      });
    }
  }
  const refusal = result && !result.ok ? result : null;
  // A row that changes nothing a person decides on ("not scheduled" to "not paid") is left out.
  const fields = card.fields.map((f) => cardField(f.label, f.value)).filter((c) => { const p = splitChange(c.value); return !(p && idleMoneyRow(p[0], p[1].replace(/^(?:to|→) /, ""))); })
    .map((c) => { const l = shortLabel(c.label); return { ...c, label: l.label, title: l.full ?? undefined }; });
  const row = (result?.ok ? result.proposal : undefined) ?? proposal;
  const chips = proposalChips({ kind: row?.kind, moneyCents: card.moneyCents, reversible: row ? row.reversible : null, args: row?.args, content: row?.content });
  const details = proposalDetails({ risk: (row?.risk ?? card.risk) as Proposal["risk"], command: row?.command ?? null, proposerRunId: row?.proposerRunId ?? null, routineRunId: row?.routineRunId ?? null, executedActionSeq: row?.executedActionSeq ?? null });

  // The frame is shadcn's outline Item (small): the chips in its header, the headline as its title with who it is for
  // beneath, the changes table and outcome across its width, and the buttons in its actions.
  return (
    <Item ref={box} tabIndex={-1} variant="outline" size="sm" data-testid={W3_CHAT_TID.card(card.proposalId)} data-tour="agent-proposal" data-proposal-id={card.proposalId} data-status={live} className={cn("gap-2 rounded-xl border-gray-a4", compact && "px-2.5 py-2")}>
      <ItemHeader className="flex-wrap justify-start gap-1.5">
        <span data-tour="proposal-risk" className="inline-flex"><RiskLevelChip risk={card.risk} kind={row?.kind} /></span>
        {/* A return or a decline moves nothing: no "Moves money" chip for $0. */}
        <ProposalChips chips={chips} />
        <span className="flex-1" />
        <span className="text-0 text-gray-10">{pending ? "Needs approval" : "Decided"}</span>
      </ItemHeader>
      {shown ? (
        <div data-testid={W3_CHAT_TID.cardTainted(card.proposalId)} role="alert" className="flex basis-full items-start gap-1.5 rounded-lg bg-amber-3 px-2 py-1.5 text-1 text-amber-11">
          <ShieldAlert className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 break-words" title={shown}>This run read untrusted content: {taintText(shown)}.{pending ? " Review it in the Inbox before approving." : ""}</span>
        </div>
      ) : null}
      <ItemContent className="basis-full gap-1">
        <ItemTitle className="line-clamp-none w-full text-[13px] leading-5 break-words text-gray-12">{humanLine(card.headline)}</ItemTitle>
        <dl className="flex flex-col gap-0.5 text-1 text-gray-11">
          {card.subjectName ? <div className="flex gap-1.5"><dt className="text-gray-10">For</dt><dd className="min-w-0 break-words">{card.subjectName}</dd></div> : null}
          {card.routineName ? <div className="flex gap-1.5"><dt className="text-gray-10">Routine</dt><dd className="min-w-0 break-words">{card.routineName}</dd></div> : null}
          {card.approverName ? <div className="flex gap-1.5"><dt className="text-gray-10">{pending ? "Waiting on" : "Decided by"}</dt><dd className="min-w-0 break-words">{card.approverName}</dd></div> : null}
        </dl>
      </ItemContent>
      {fields.length > 0 ? (
        <dl className="flex basis-full flex-col divide-y divide-gray-a3 border-y border-gray-a3 text-1">
          {fields.map((c, i) => (
            <div key={i} className="flex items-start justify-between gap-3 py-1">
              <dt className="min-w-0 break-words text-gray-11" title={c.title}>{c.label}</dt>
              <dd className="min-w-0 text-right font-medium tabular-nums break-words text-gray-12"><ChangeValue value={c.value} /></dd>
            </div>
          ))}
        </dl>
      ) : null}
      {/* Mounted before the decision, so "Approved" or "Denied" is announced when it is written. */}
      <p role="status" aria-live="polite" data-card-outcome="" className={cn("basis-full text-1 font-medium", outcome ? outcome.tone : "sr-only")}>{outcome?.text ?? ""}</p>
      <div className="basis-full"><CardDetails items={details} /></div>
      {refusal ? <p role="alert" title={refusal.code} className="basis-full text-1 text-red-11">{refusal.message}</p> : null}
      {m.error ? <p role="alert" className="basis-full text-1 text-red-11">{errorText(m.error)}</p> : null}
      <ItemActions className="basis-full flex-wrap gap-1.5">
        {pending ? (
          <>
            {taintHidesApprove(flag, taintedBy) || !known ? null : <Button data-testid={W3_CHAT_TID.cardApprove(card.proposalId)} data-tour="proposal-approve" variant="primary" size="sm" disabled={m.pending} onClick={() => void decide("approve")}><Check /> Approve</Button>}
            <Button data-testid={W3_CHAT_TID.cardDeny(card.proposalId)} variant="secondary" size="sm" disabled={m.pending} onClick={() => void decide("deny")}><X /> Deny</Button>
          </>
        ) : null}
        <Button asChild variant="ghost" size="sm"><Link href={inboxHref(card.proposalId)} onClick={(e) => followInPlace(e, inboxHref(card.proposalId), viewPatch(inboxHref(card.proposalId)))}>Open <ExternalLink className="size-3" /></Link></Button>
      </ItemActions>
    </Item>
  );
}
