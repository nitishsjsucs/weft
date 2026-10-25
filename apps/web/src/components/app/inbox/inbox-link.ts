// The Inbox's deep link (/app/inbox?proposal=prp_...), as plain functions the view calls and the unit suite runs.
import type { AgentRunRow, Proposal } from "@weft/contracts";
import { TASK_ROUNDS } from "../../../../../../packages/contracts/src/ext/present";

/** The tab that holds a proposal. */
export const tabOf = (p: Pick<Proposal, "status" | "kind">): string => (p.status !== "pending" ? "decided" : p.kind === "suggestion" ? "suggestions" : "pending");

/**
 * The list the Inbox shows: its page of proposals (the lowest ids first), and the proposal the link names when that
 * page does not hold it (fetched on its own: one a handoff just filed is often past the page).
 */
export function inboxRows(list: readonly Proposal[] | undefined, target: string | null, fetched: Proposal | undefined): { rows: Proposal[] | undefined; linked: Proposal | undefined } {
  const listed = target ? list?.find((p) => p.id === target) : undefined;
  const linked = listed ?? (target && fetched?.id === target ? fetched : undefined);
  return { rows: list && linked && !listed ? [...list, linked] : list ? [...list] : undefined, linked };
}

/** The tab a link opened for its proposal: kept while the link names it with no tab, decided once when it is loaded. */
export interface LinkTab { target: string; tab: string }

/**
 * The tab a link with no tab key opens: the one that held the proposal when the link named it. A tab in the link
 * (the person's pick, written out while a proposal is named) clears it, so a later link to the same proposal opens its
 * tab again; the proposal moving tab after a decision does not move the page.
 */
export function nextLinkTab(prev: LinkTab | null, tabParam: string | null, target: string | null, linked: Pick<Proposal, "status" | "kind"> | undefined): LinkTab | null {
  if (tabParam !== null || !target) return null;
  if (prev?.target === target) return prev;
  return linked ? { target, tab: tabOf(linked) } : null;
}

/** The tab key a pick writes: Approvals is the default and leaves the key out, unless a proposal is named. */
export const tabParamFor = (v: string, target: string | null): string | null => (v === "pending" && !target ? null : v);

// ---- a narrated task's cards (contracts ext/present.ts): ?proposals=prp_a,prp_b and ?run=run_... -------------------

export const PROPOSAL_ID_RE = /^prp_[0-9]{4,6}$/;
export const RUN_ID_RE = /^run_[0-9]{1,8}$/;
/** At most this many ids in ?proposals= (the manifest's ID_LIST_MAX). */
export const PROPOSALS_MAX = 6;

/** ?proposals=prp_a,prp_b: up to PROPOSALS_MAX proposal ids, each of its shape, in order and once; anything else is none. */
export function proposalList(v: string | null): string[] {
  if (!v) return [];
  const ids = v.split(",");
  if (ids.length > PROPOSALS_MAX || !ids.every((x) => PROPOSAL_ID_RE.test(x))) return [];
  return [...new Set(ids)];
}

/**
 * The cards the link rings, as a set: the one ?proposal= names, every one ?proposals= names (a task's round), and every
 * card whose proposer run is the one ?run= names (all of a task's cards), among the rows the Inbox shows.
 */
export function ringedCards(rows: readonly Pick<Proposal, "id" | "proposerRunId">[] | undefined, link: { proposal: string | null; proposals: readonly string[]; run: string | null }): string[] {
  const out = new Set<string>();
  if (link.proposal) out.add(link.proposal);
  for (const id of link.proposals) out.add(id);
  if (link.run) for (const p of rows ?? []) if (p.proposerRunId === link.run) out.add(p.id);
  return [...out];
}

/** The tab a task's link opens with no tab key: Approvals, where a round's cards wait (the person's own pick stands). */
export const taskLinkTab = (tabParam: string | null, link: { proposals: readonly string[]; run: string | null }): string | null =>
  tabParam ?? (link.proposals.length || link.run ? "pending" : null);

/** The ids ?proposals= names that the list's page does not hold (fetched on their own, as a single link's is). */
export const missingFromList = (list: readonly Pick<Proposal, "id">[] | undefined, ids: readonly string[]): string[] =>
  list ? ids.filter((id) => !list.some((p) => p.id === id)) : [];

/**
 * The fixed slots the Inbox fetches a task link's missing cards through (one poll each, through useGet), in order:
 * the ids still to fetch, less every one that answered as gone, padded with null to PROPOSALS_MAX.
 */
export function extraSlots(ids: readonly string[], gone: ReadonlySet<string>): (string | null)[] {
  const live = ids.filter((id) => !gone.has(id)).slice(0, PROPOSALS_MAX);
  return Array.from({ length: PROPOSALS_MAX }, (_, i) => live[i] ?? null);
}

/** A card fetch that answered 404 or 403 (one this viewer may not see, or none): it is never asked for again. */
export const fetchGone = (e: unknown): boolean => {
  const status = (e as { status?: unknown } | null)?.status;
  return status === 404 || status === 403;
};

/**
 * Whether a narrated task goes on once its cards are decided: queued or running, or waiting with a round still to
 * start (on its last round, deciding its cards ends it).
 */
export const taskGoesOn = (r: Pick<AgentRunRow, "mode" | "status" | "requeues">): boolean =>
  r.mode === "task" && (r.status === "queued" || r.status === "running" || (r.status === "waiting" && r.requeues + 1 < TASK_ROUNDS));

/** Whether a decided card's proposer is a narrated task that goes on once its cards are decided. */
export const continuesTask = (p: Pick<Proposal, "status" | "proposerRunId">, activeTasks: ReadonlySet<string>): boolean =>
  p.status !== "pending" && !!p.proposerRunId && activeTasks.has(p.proposerRunId);
