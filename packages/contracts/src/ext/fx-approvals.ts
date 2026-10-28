// Additive contracts for the approvals fix group (fix/data-approvals). Owner: fix/data-approvals.
//
// Who decides a proposal. A card is decided by a person holding approve on its domain (view for a suggestion). A
// time_off.decide card is also decided by the request's routed approver (time_off_requests.approver_principal_id), who
// decides that request directly with people: view (packages/core/src/commands/time-off.ts), and the card names that
// person as its approver. The executor's decide, the chat context's approvals line, the task finale and Home's
// Approvals card all use canDecideProposal, so "for you" never counts a card the person cannot approve.

const RANK: Record<string, number> = { none: 0, view: 1, edit: 2, approve: 3 };

/** The command whose proposals the subject's routed approver decides: the request named by its args' request_id. */
export const ROUTED_DECIDE_COMMAND = "time_off.decide";

/** The time-off request a time_off.decide proposal decides (its args' request_id), else null. Args stored or parsed. */
export function routedRequestOf(p: { command: string | null; args?: unknown; argsJson?: string | null }): string | null {
  if (p.command !== ROUTED_DECIDE_COMMAND) return null;
  let args: unknown = p.args;
  if (args === undefined && typeof p.argsJson === "string") { try { args = JSON.parse(p.argsJson); } catch { args = null; } }
  const id = args && typeof args === "object" ? (args as { request_id?: unknown }).request_id : null;
  return typeof id === "string" && id.startsWith("tor_") ? id : null;
}

/** The person deciding: their principal id and domain grants (null grants holds none). */
export interface ProposalDecider { id: string; grants: Readonly<Record<string, string>> | null }
export interface DecidableProposal { kind: string; command: string | null; domain: string | null }

/**
 * True when `viewer` may decide `p`: a grant of approve on its domain (view for a suggestion), or, for a
 * time_off.decide card, being the request's routed approver (`routedApprover`, null when it has none).
 */
export function canDecideProposal(viewer: ProposalDecider, p: DecidableProposal, routedApprover: string | null): boolean {
  const held = RANK[viewer.grants?.[p.domain ?? "company"] ?? "none"] ?? 0;
  if (p.kind === "suggestion") return held >= RANK.view!;
  if (held >= RANK.approve!) return true;
  return p.command === ROUTED_DECIDE_COMMAND && routedApprover !== null && routedApprover === viewer.id;
}

/** Pending cards split into the ones `viewer` decides and the ones waiting on someone else, each in the given order. */
export function splitByDecider<T extends DecidableProposal>(viewer: ProposalDecider, rows: readonly T[], routedApproverOf: (p: T) => string | null): { mine: T[]; others: T[] } {
  const mine: T[] = [], others: T[] = [];
  for (const p of rows) (canDecideProposal(viewer, p, routedApproverOf(p)) ? mine : others).push(p);
  return { mine, others };
}

/**
 * GET /v1/proposals and /v1/proposals/:id add to each Proposal whether the signed-in person can decide it
 * (canDecideProposal), so Home counts "for you" with the server's rule. A row without it (an older server, the mock
 * API) counts as the viewer's, as the UI shows every control while grants are unknown.
 */
export interface ProposalDeciderExtras { viewerDecides: boolean }
export const viewerDecides = (p: object): boolean => (p as Partial<ProposalDeciderExtras>).viewerDecides !== false;

/** A pending card's approvers in words: "Theo Marsh", "Theo Marsh or Vic Akisole", "A, B, C or 2 others". */
export function approverWords(names: readonly string[]): string | null {
  if (!names.length) return null;
  if (names.length === 1) return names[0]!;
  if (names.length <= 3) return `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
  return `${names.slice(0, 3).join(", ")} or ${names.length - 3} ${names.length - 3 === 1 ? "other" : "others"}`;
}
