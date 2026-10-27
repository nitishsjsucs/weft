"use client";
// The parts a proposal card shares between the Inbox and the panel (UI revamp feature 5): the plain chips, the Details
// toggle over the internal details, and the evidence by readable titles. The words come from proposal-facts.ts.
import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronRight, Link as LinkIcon } from "lucide-react";
import { Badge, Collapsible, CollapsibleContent, CollapsibleTrigger } from "@weft/ui/components";
import { cn } from "@weft/ui";
import { PROPOSAL_CARD_TID } from "../../../../../packages/contracts/src/ext/ui-revamp-shell";
import type { Proposal } from "@weft/contracts";
import { auditLabel } from "./copy";
import { riskTierLine, type EvidenceItem } from "./proposal-facts";

/** "Moves money $1,500", "Can't be undone", "Sends to 2 people": plain outline chips, nothing when none applies. */
export function ProposalChips({ chips }: { chips: string[] }) {
  if (!chips.length) return null;
  return (
    <span data-testid={PROPOSAL_CARD_TID.chips} className="contents">
      {chips.map((c) => <Badge key={c} tone="outline" size="sm" data-chip="" className="max-w-full min-w-0 truncate font-normal">{c}</Badge>)}
    </span>
  );
}

export interface DetailItem { label: string; value: ReactNode }

/**
 * The card's internal details (the risk tier code, the command, the run link, the audit number) behind a quiet
 * "Details" toggle, closed by default; it opens with the height animation (reduced motion snaps).
 */
export function CardDetails({ items, defaultOpen = false, className }: { items: DetailItem[]; defaultOpen?: boolean; className?: string }) {
  if (!items.length) return null;
  return (
    <Collapsible defaultOpen={defaultOpen} className={cn("flex min-w-0 flex-col", className)}>
      <CollapsibleTrigger
        data-testid={PROPOSAL_CARD_TID.detailsToggle}
        className="group/details inline-flex w-fit items-center gap-1 rounded-md text-1 text-gray-10 outline-none hover:text-gray-12 focus-visible:ring-2 focus-visible:ring-[var(--blue-9)]"
      >
        <ChevronRight aria-hidden strokeWidth={1.75} className="size-3 transition-transform duration-(--dur-collapse-open) ease-(--ease-out) group-aria-expanded/details:rotate-90" />
        Details
      </CollapsibleTrigger>
      <CollapsibleContent className="min-w-0 overflow-hidden data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down">
        <dl data-testid={PROPOSAL_CARD_TID.details} className="mt-1.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-1">
          {items.map((d) => (
            <div key={d.label} className="contents">
              <dt className="text-gray-10">{d.label}</dt>
              <dd className="min-w-0 break-words text-gray-11">{d.value}</dd>
            </div>
          ))}
        </dl>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** A run, the routine run or the audit row, as the Details list shows them. */
export function RunLink({ runId }: { runId: string }) {
  return <Link href={`/app/runs/${runId}`} className="text-blue-11 hover:underline">Open run</Link>;
}
export function Mono({ children }: { children: ReactNode }) {
  return <code className="font-mono text-0 text-gray-11 select-all">{children}</code>;
}

/** Evidence by readable titles: a web source with a link icon (opens in a new tab), a record as a link to its page. */
export function EvidenceList({ items }: { items: EvidenceItem[] }) {
  if (!items.length) return null;
  const chip = "inline-flex max-w-full min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 shadow-[var(--shadow-border)]";
  return (
    <div data-tour="proposal-evidence" data-testid={PROPOSAL_CARD_TID.evidence} className="flex flex-wrap items-center gap-1.5 text-1">
      <span className="text-gray-10">Evidence</span>
      {items.map((e, i) => e.external && e.href ? (
        <a key={i} href={e.href} target="_blank" rel="noopener noreferrer" title={e.ref} data-source="web" className={cn(chip, "text-blue-11 hover:bg-blue-3")}>
          <LinkIcon aria-hidden strokeWidth={1.75} className="size-3 shrink-0" /><span className="truncate">{e.title}</span>
        </a>
      ) : e.href ? (
        <Link key={i} href={e.href} title={e.ref} className={cn(chip, "text-blue-11 hover:bg-blue-3")}><span className="truncate">{e.title}</span></Link>
      ) : (
        <span key={i} title={e.ref || undefined} className={chip}><span className="truncate">{e.title}</span></span>
      ))}
    </div>
  );
}

/**
 * The internal details behind the card's Details toggle (UI revamp feature 5): the risk tier code, the command, the
 * routine run, the agent run's link and the audit row the approval wrote.
 */
export function proposalDetails(p: Pick<Proposal, "risk" | "command" | "proposerRunId" | "routineRunId" | "executedActionSeq">): DetailItem[] {
  const out: DetailItem[] = [];
  const tier = riskTierLine(p.risk);
  if (tier) out.push({ label: "Risk tier", value: tier });
  if (p.command) out.push({ label: "Command", value: <Mono>{p.command}</Mono> });
  if (p.routineRunId) out.push({ label: "Routine run", value: <Mono>{p.routineRunId}</Mono> });
  if (p.proposerRunId) out.push({ label: "Agent run", value: <RunLink runId={p.proposerRunId} /> });
  if (p.executedActionSeq !== null) out.push({ label: "Audit", value: <Link href="/app/audit" className="text-blue-11 hover:underline">{auditLabel(p.executedActionSeq)}</Link> });
  return out;
}
