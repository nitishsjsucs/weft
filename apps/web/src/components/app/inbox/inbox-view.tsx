"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { oneOf, useUrlState } from "@/lib/url-state";
import { PAGE_TABS } from "../../../../../../packages/contracts/src/ext/assist";
import { Inbox as InboxIcon } from "lucide-react";
import { Badge, Tabs, TabsContent, TabsList, TabsTrigger } from "@weft/ui/components";
import { tid, type AgentRunRow, type Proposal } from "@weft/contracts";
import { errorText, useGet } from "@/lib/api/hooks";
import { useCan } from "@/lib/api/access";
import { PageHeader } from "../page";
import { ProposalCard } from "./proposal-card";
import { continuesTask, extraSlots, fetchGone, inboxRows, taskGoesOn, missingFromList, nextLinkTab, proposalList, ringedCards, RUN_ID_RE, tabParamFor, taskLinkTab, type LinkTab } from "./inbox-link";
import { useLinkedRing } from "../linked-record";
import { HandoffsPanel } from "../compliance/w4-calendar";   // wave 4: hand-off cases for a tax specialist, an HR person or a vendor specialist

function List({ items, empty, failed, tasks }: { items: Proposal[] | undefined; empty: string; failed?: boolean; tasks?: ReadonlySet<string> }) {
  if (!items) return <div className="text-2 text-gray-10">{failed ? "The Inbox is not available right now." : "Loading..."}</div>;
  if (items.length === 0) return (
    <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-[var(--app-border)] px-6 py-12 text-center text-2 text-gray-10">
      <InboxIcon className="size-5" strokeWidth={1.5} />{empty}
    </div>
  );
  return <div className="flex flex-col gap-4">{items.map((p) => <ProposalCard key={p.id} p={p} continues={tasks ? continuesTask(p, tasks) : false} />)}</div>;
}

export function InboxView() {
  const all = useGet("/v1/proposals", { query: { limit: 100 }, refreshMs: 4_000 });
  const [target] = useUrlState("proposal", (v) => /^prp_[0-9]{4,6}$/.test(v));
  // The list holds one page (the lowest ids first), so a proposal the link names past it, such as one a handoff just
  // filed, is fetched on its own and shown in its tab beside the list.
  const inList = !!target && !!all.data?.data.some((p) => p.id === target);
  const one = useGet("/v1/proposals/:id", { params: { id: target ?? "" }, enabled: !!target && !!all.data && !inList, refreshMs: 4_000 });
  const base = inboxRows(all.data?.data, target, one.data);
  // A narrated task's link (contracts ext/present.ts): ?proposals= names a round's cards and ?run= all of a task's.
  // Cards ?proposals= names past the list's page are fetched on their own, as a single link's card is.
  const [proposalsParam] = useUrlState("proposals");
  const [runParam] = useUrlState("run", (v) => RUN_ID_RE.test(v));
  const proposalIds = useMemo(() => proposalList(proposalsParam), [proposalsParam]);
  const extra = useExtraProposals(missingFromList(base.rows, proposalIds));
  const rows = base.rows ? [...base.rows, ...extra.filter((p) => !base.rows!.some((x) => x.id === p.id))] : base.rows;
  const linked = base.linked;
  const tasks = useActiveTasks();
  const pending = rows?.filter((p) => p.status === "pending" && p.kind !== "suggestion");
  const suggestions = rows?.filter((p) => p.status === "pending" && p.kind === "suggestion");
  const decided = rows?.filter((p) => p.status !== "pending");
  // The tab is in the link (?tab=decided; Approvals when absent). A deep link (/app/inbox?proposal=prp_...) with no tab
  // opens the tab that held the proposal, each time a link names it (nextLinkTab); while one is named, a tab the person
  // picks is written out, Approvals too, so their pick sticks. The card is scrolled to and ringed each time its tab
  // opens for a link.
  const [tabParam, setTabParam] = useUrlState("tab", oneOf(PAGE_TABS.inbox));
  const opened = useRef<LinkTab | null>(null);
  opened.current = nextLinkTab(opened.current, tabParam, target, linked);
  const linkTab = opened.current?.tab ?? null;
  // Hand-offs are tax cases (handoffs.list needs tax view): a person whose grants close tax has no Hand-offs tab.
  const can = useCan();
  const handoffs = can("tax");
  const linkedTab = taskLinkTab(tabParam, { proposals: proposalIds, run: runParam }) ?? linkTab ?? "pending";
  const tab = linkedTab === "handoffs" && !handoffs ? "pending" : linkedTab;
  const setTab = (v: string) => setTabParam(tabParamFor(v, target));
  // The ring is a set: the card ?proposal= names (once its tab opened for the link), every card ?proposals= names and
  // every card ?run= names, each scrolled to (the first) and ringed while the link names it.
  const ringIds = ringedCards(pending, { proposal: target && linkTab ? target : null, proposals: proposalIds, run: runParam });
  useLinkedRing(ringIds, { selector: (id) => `[data-testid="${tid.inboxCard(id)}"]` });
  return (
    <div className="mx-auto w-full max-w-[880px] px-4 py-6 tablet:px-8 tablet:py-8">
      <PageHeader title="Inbox" subtitle="Every change the agent, a routine or a person proposes waits here for a decision. Approving re-runs every check on the stored arguments." />
      {all.error ? <div role="alert" className="mb-4 rounded-lg bg-red-3 px-3 py-2 text-1 text-red-11">{errorText(all.error)}</div> : null}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="pending">Approvals {pending?.length ? <Badge tone="accent" size="xs">{pending.length}</Badge> : null}</TabsTrigger>
          <TabsTrigger value="suggestions">Suggestions {suggestions?.length ? <Badge size="xs">{suggestions.length}</Badge> : null}</TabsTrigger>
          <TabsTrigger value="decided">Decided</TabsTrigger>
          {handoffs ? <TabsTrigger value="handoffs">Hand-offs</TabsTrigger> : null}
        </TabsList>
        <TabsContent value="pending"><List items={pending} failed={!!all.error} tasks={tasks} empty="Nothing waiting for a decision." /></TabsContent>
        <TabsContent value="suggestions"><List items={suggestions} failed={!!all.error} empty="No suggestions right now." /></TabsContent>
        <TabsContent value="decided"><List items={decided} failed={!!all.error} tasks={tasks} empty="No decisions yet." /></TabsContent>
        {handoffs ? <TabsContent value="handoffs"><HandoffsPanel /></TabsContent> : null}
      </Tabs>
    </div>
  );
}

/** One card a task's link names, polled as the single ?proposal= card is (useGet: on hosted, through the scheduler). */
function useExtraProposal(id: string | null, onGone: (id: string) => void): Proposal | null {
  const q = useGet("/v1/proposals/:id", { params: { id: id ?? "" }, enabled: !!id, refreshMs: 4_000 });
  const gone = !!id && fetchGone(q.error);
  useEffect(() => { if (gone && id) onGone(id); }, [gone, id, onGone]);
  const p = q.data as unknown as Proposal | undefined;
  return id && p && p.id === id ? p : null;
}

/**
 * Proposals a task's link names that the list's page does not hold: one useGet each (a fixed PROPOSALS_MAX of them,
 * each on only for an id it holds), so on hosted every one goes through the poll scheduler like the list: paused while
 * the tab is hidden, backing off when idle, waiting for commits once the change feed is up. An id that answers as gone
 * (a card this viewer may not see) is dropped, never asked for again.
 */
function useExtraProposals(ids: readonly string[]): Proposal[] {
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set());
  const drop = useCallback((id: string) => setGone((g) => (g.has(id) ? g : new Set([...g, id]))), []);
  const [s0, s1, s2, s3, s4, s5] = extraSlots(ids, gone);
  const got = [
    useExtraProposal(s0 ?? null, drop), useExtraProposal(s1 ?? null, drop), useExtraProposal(s2 ?? null, drop),
    useExtraProposal(s3 ?? null, drop), useExtraProposal(s4 ?? null, drop), useExtraProposal(s5 ?? null, drop),
  ];
  return got.filter((p): p is Proposal => !!p);
}

/**
 * The viewer's own narrated tasks that go on once their cards are decided (queued, running, or waiting with a round
 * still to start): a decided card one of them filed says the agent continues the task.
 */
function useActiveTasks(): ReadonlySet<string> {
  const q = useGet("/v1/agent/runs", { query: { trigger: "chat", limit: 25 }, refreshMs: 5_000 });
  const data = (q.data as { data?: AgentRunRow[] } | undefined)?.data;
  return useMemo(() => new Set((data ?? []).filter(taskGoesOn).map((r) => r.id)), [data]);
}
