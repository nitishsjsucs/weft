// Reads for narrated tasks (contracts ext/present.ts) and for "explain this" at the pointer (ext/assist.ts):
// - proposals.get and proposals.list: proposals as code-built rows (the stored preview through approvalCardOf, the
//   decision's names and code, the execution's audit row), never the agent's note, a decision note or the arguments.
//   A person reads exactly the proposals their own Inbox shows them (proposalVisible); a hidden id reads as unknown,
//   so nothing says whether it exists. A tainted proposal taints the run that read it (proposal:<id>).
// - records.get: one record of any kind by its id. The pipeline rewrites the call to the kind's own read before
//   anything else runs (RECORD_READS), so this command's own run() only answers for a kind with no read yet.
// - tasks.brief: a task run's decision brief, built only from rows (the person's request and each proposal of the run
//   with its decision), never a decision note. No model is ever offered it: runtime setup dispatches it.
// - actions.get_entry: one audit log row by its action id, its summary withheld as actions.list withholds it.
// All are R0 company reads, hidden from MCP and the sandbox.
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { formatCents, Refused } from "@weft/contracts";
import { auditRowVisible, auditScopeOf, proposalVisible, WITHHELD_SUMMARY, type ReadScope, type WeftCommand } from "@weft/core";
import { actions, execRuns, principals, proposals, type DbTx } from "@weft/db";
import { ASSIST_COPY, recordReadOf } from "../../contracts/src/ext/assist";
import { reasonCodeOf } from "../../contracts/src/ext/present";
import { approvalCardOf, type ProposalRow } from "./proposals";
import type { Engine } from "./engine";

const base = {
  compactDescription: "", amountCents: null, ceilingKey: null, reversible: false as const, lease: null, sandbox: "hidden" as const, access: "all" as const,
  untrustedFields: [] as string[], afterPending: "run" as const, errorHints: {}, preview: null, domain: "company" as const, needs: "view" as const,
  effect: "read" as const, risk: () => "R0" as const, approval: "never" as const, autoAllow: "never" as const, tiers: { main: "executable" as const, task: "unavailable" as const },
  mcp: "hidden" as const,
};

type Ctx = Parameters<WeftCommand["run"]>[1];

/** The proposal statuses a decision brief and a row name; "decided" is any of them but pending. */
const DECIDED = ["approved", "executed", "denied", "dismissed", "expired", "superseded", "failed"] as const;

/** One proposal as a task reads it: every value from the row, its stored preview and DB names. */
export interface ProposalReadRow {
  id: string; kind: string; command: string | null; headline: string; risk: string | null; money_cents: number | null; money_display: string | null;
  subject: { id: string | null; name: string | null }; approver_name: string | null; fields: { label: string; value: string }[]; status: string;
  created_at: string; expires_at: string; decided_at: string | null; decided_by_name: string | null; decider_role: string | null; reason_code: string | null;
  proposer_run_id: string | null; from_this_run: boolean;
  execution: { action_seq: number; ok: boolean; summary: string | null } | { action_seq: null; ok: false; code: string | null } | null;
  tainted_by: string | null;
}

function auditShows(e: Engine, scope: ReadScope | null) {
  return (command: string | null, argsJson: unknown, subjectRef: string | null, text: string): boolean =>
    !scope || auditRowVisible(scope, (c) => e.registry.def(c)?.domain, { command, argsJson, subjectRef, text });
}

async function rowOf(e: Engine, tx: DbTx, p: ProposalRow, ctx: Ctx, scope: ReadScope | null): Promise<ProposalReadRow> {
  const card = await approvalCardOf(tx, p);
  const [decider] = p.decidedBy ? await tx.select({ display: principals.display, role: principals.role }).from(principals).where(eq(principals.id, p.decidedBy)).limit(1) : [];
  let execution: ProposalReadRow["execution"] = null;
  if (p.executedActionSeq !== null) {
    const [a] = await tx.select({ seq: actions.seq, command: actions.command, argsJson: actions.argsJson, summary: actions.summary }).from(actions).where(eq(actions.seq, p.executedActionSeq)).limit(1);
    const open = a ? auditShows(e, scope)(a.command, a.argsJson, p.subjectRef, a.summary) : false;
    execution = { action_seq: p.executedActionSeq, ok: true, summary: a ? (open ? a.summary : WITHHELD_SUMMARY) : null };
  } else if (p.status === "failed") execution = { action_seq: null, ok: false, code: reasonCodeOf(p.decisionCode) };
  return {
    id: p.id, kind: p.kind, command: p.command, headline: card.headline, risk: p.risk, money_cents: p.moneyCents, money_display: p.moneyCents === null ? null : formatCents(p.moneyCents),
    subject: { id: p.subjectRef, name: card.subjectName }, approver_name: card.approverName, fields: card.fields, status: p.status,
    created_at: p.createdAt, expires_at: p.expiresAt, decided_at: p.decidedAt, decided_by_name: decider?.display ?? null, decider_role: decider?.role ?? null,
    // A decider's free-text reason (anything not code-shaped) is left out, as the decision note is.
    reason_code: reasonCodeOf(p.decisionCode), proposer_run_id: p.proposerRunId, from_this_run: !!ctx.run && p.proposerRunId === ctx.run.id, execution, tainted_by: p.taintedBy,
  };
}

/**
 * The text of a proposal that can carry what a tainted run read (a candidate name, a mailed notice's words): its
 * headline, subject name, card fields and the audit summary of what ran.
 */
const PROPOSAL_TEXT = ["headline", "subject.name", "fields", "execution.summary"] as const;

/**
 * The output of a read that returned tainted proposals: the pipeline taints the run with the first one's source and
 * wraps the rows' free text in the run's nonce (applyUntrusted), so none of it reads as an instruction.
 */
function withTaint<T extends { data: unknown; summary: string }>(out: T, rows: readonly ProposalReadRow[]): T {
  const t = rows.find((r) => r.tainted_by);
  return t ? Object.assign(out, { taintedBy: `proposal:${t.id}`, untrusted: PROPOSAL_TEXT.map((f) => `proposals.*.${f}`) }) : out;
}

const hidden = (id: string) => new Refused("UNKNOWN_REFERENCE", `No proposal ${id} in this company that you may see`, { hint: "Use a proposal id from proposals.list or a tool result.", example: { proposal_ids: ["prp_0001"] } });

/** The person's request on a run, as its context step stores it (the assist request, else the pack's last request block). */
async function requestOf(tx: DbTx, runId: string): Promise<string | null> {
  const rows = await tx.all<{ r: string | null }>(sql`SELECT result_json AS r FROM run_steps WHERE run_id = ${runId} AND kind = 'context' ORDER BY n LIMIT 4`);
  const parse = (r: string | null): { pack?: boolean; request?: unknown; text?: unknown } | null => { try { return r ? JSON.parse(r) : null; } catch { return null; } };
  for (const row of rows) {
    const setup = parse(row.r);
    if (!setup?.pack) continue;
    if (typeof setup.request === "string" && setup.request.trim()) return setup.request.trim().slice(0, 2_000);
    const m = typeof setup.text === "string" ? [...setup.text.matchAll(/<request>([\s\S]*?)<\/request>/g)].at(-1) : undefined;
    return m ? m[1]!.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim().slice(0, 2_000) : null;
  }
  return null;
}

export function taskCommands(e: Engine): WeftCommand[] {
  const get: WeftCommand<{ proposal_ids: string[] }> = {
    ...base, name: "proposals.get", namespace: "proposals", summary: "Read proposals by id: what each one does, who decides it and what happened",
    description: "Read one to six proposals by id: headline, risk, amount, subject, approver, the card's fields, status, dates, who decided it with their role and code, and what ran when it was approved. Only proposals your Inbox shows you. Example: { \"proposal_ids\": [\"prp_0001\"] }",
    compactDescription: "Read proposals by id.",
    input: z.object({ proposal_ids: z.array(z.string().startsWith("prp_")).min(1).max(6) }),
    errorHints: { UNKNOWN_REFERENCE: { hint: "use a proposal id from proposals.list or a tool result", example: { proposal_ids: ["prp_0001"] } } },
    async run(i, ctx, deps) {
      const ids = [...new Set(i.proposal_ids)];
      const found = await deps.tx.select().from(proposals).where(and(inArray(proposals.id, ids), eq(proposals.companyId, ctx.companyId)));
      const scope = await auditScopeOf(deps.tx, ctx);
      const rows: ProposalReadRow[] = [];
      for (const id of ids) {
        const p = found.find((x) => x.id === id);
        if (!p || !proposalVisible(scope, p)) throw hidden(id);
        rows.push(await rowOf(e, deps.tx, p, ctx, scope));
      }
      return withTaint({ data: { count: rows.length, proposals: rows }, summary: rows.map((r) => `${r.id} ${r.status}`).join(", ") }, rows);
    },
  };

  const list: WeftCommand<{ run_id?: string; subject_id?: string; status?: "pending" | "decided" | "all"; kind?: "action" | "suggestion" | "all"; mine_only?: boolean; limit?: number }> = {
    ...base, name: "proposals.list", namespace: "proposals", summary: "List proposals: the cards waiting in the Inbox, or decided ones",
    description: "List Inbox cards newest first as code-built rows (kind, headline, amount, subject, approver, status, decision, outcome). status: pending (default), decided or all. kind: action, suggestion or all; default action for pending (the Approvals tab), else all. Filter by run_id, subject_id or mine_only (filed for you). limit at most 20; more means rows were left out. Example: { \"status\": \"pending\" }",
    compactDescription: "List proposals (Inbox cards).",
    input: z.object({
      run_id: z.string().startsWith("run_").optional(), subject_id: z.string().optional(), status: z.enum(["pending", "decided", "all"]).optional(),
      kind: z.enum(["action", "suggestion", "all"]).optional(), mine_only: z.boolean().optional(), limit: z.number().int().optional(),
    }),
    async run(i, ctx, deps) {
      const status = i.status ?? "pending";
      // The Inbox tabs: Approvals are pending actions, Suggestions pending suggestions, Decided every decided card.
      const kind = i.kind ?? (status === "pending" ? "action" : "all");
      const limit = Math.min(Math.max(Math.trunc(i.limit ?? 10) || 10, 1), 20);
      const conds = [eq(proposals.companyId, ctx.companyId)];
      if (status === "pending") conds.push(eq(proposals.status, "pending"));
      if (status === "decided") conds.push(inArray(proposals.status, [...DECIDED]));
      if (i.run_id) conds.push(eq(proposals.proposerRunId, i.run_id));
      if (i.subject_id) conds.push(eq(proposals.subjectRef, i.subject_id));
      const viewer = ctx.principal.kind === "human" ? ctx.principal.id : ctx.onBehalfOf;
      if (i.mine_only && viewer) conds.push(eq(proposals.onBehalfOf, viewer));
      const scope = await auditScopeOf(deps.tx, ctx);
      const all = (await deps.tx.select().from(proposals).where(and(...conds)).orderBy(desc(proposals.createdAt), desc(proposals.id)).limit(200)).filter((p) => proposalVisible(scope, p));
      const isSuggestion = (p: { kind: string }) => p.kind === "suggestion";
      const visible = all.filter((p) => kind === "all" || (kind === "suggestion") === isSuggestion(p));
      const rows: ProposalReadRow[] = [];
      for (const p of visible.slice(0, limit)) rows.push(await rowOf(e, deps.tx, p, ctx, scope));
      // A kind the filter left out is counted, never dropped silently (the Suggestions tab used to be invisible here).
      const other = all.length - visible.length;
      const otherNote = other ? { other_kind: other, other_kind_note: `${other} ${kind === "action" ? "suggestion" : "action"} cards are not listed; pass kind ${kind === "action" ? "suggestion" : "action"} or all` } : {};
      const label = `${status === "all" ? "" : `${status} `}${kind === "suggestion" ? "suggestions" : kind === "action" ? "proposals" : "cards"}`;
      return withTaint({ data: { status, kind, count: rows.length, more: visible.length > rows.length, ...otherNote, proposals: rows }, summary: `${rows.length} ${label}${other ? ` (${other} ${kind === "action" ? "suggestions" : "actions"} not listed)` : ""}` }, rows);
    },
  };

  const records: WeftCommand<{ id: string }> = {
    ...base, name: "records.get", namespace: "records", summary: "Read any record by its id: a person, pay run, expense, request, proposal and more",
    description: "Read one record by its id, whatever its kind: a person (wrk_), pay run (pay_), expense (exp_), notice (ntc_), document (doc_), offboarding case (ofb_), proposal (prp_), filing (fil_), time-off request (tor_), offer (offr_), routine (rt_), routine run (rtr_) or audit entry (act_). Adds kind, id and its page. Example: { \"id\": \"exp_0101\" }",
    compactDescription: "Read any record by id.",
    input: z.object({ id: z.string().min(3).max(84) }),
    errorHints: { UNKNOWN_REFERENCE: { hint: "use an id from the screen map, the cursor block or a tool result", example: { id: "wrk_0026" } } },
    async run(i) {
      // The pipeline rewrites every known kind to its own read before this runs; only a kind with no read reaches here.
      if (recordReadOf(i.id)) throw new Refused("UNAVAILABLE", "records.get resolves to the record's own read; it was not rewritten here");
      const kind = /^([a-z]{2,5}_)/.exec(i.id)?.[1] ?? null;
      return { data: { known: false, kind, id: i.id, route: null, note: ASSIST_COPY.noReadYet }, summary: ASSIST_COPY.noReadYet };
    },
  };

  const brief: WeftCommand<{ run_id?: string }> = {
    ...base, name: "tasks.brief", namespace: "tasks", summary: "A task's decision brief: the request and what happened to each of its proposals",
    description: "The decision brief of a task run (this run, or an earlier run of the same person given by run_id): the person's request, and per proposal its id, command, headline, status, who decided it with their role, when, the decision code and what ran. Built from rows only. Example: { \"run_id\": null }",
    compactDescription: "A task's decision brief.",
    input: z.object({ run_id: z.string().startsWith("run_").optional() }),
    async run(i, ctx, deps) {
      if (!ctx.run) throw new Refused("NOT_PERMITTED", "A decision brief belongs to an agent run");
      const runId = i.run_id ?? ctx.run.id;
      if (runId !== ctx.run.id) {
        // Another run's brief only for the same person (a reply that continues their own earlier task).
        const [r] = await deps.tx.select({ onBehalfOf: execRuns.onBehalfOf, companyId: execRuns.companyId }).from(execRuns).where(eq(execRuns.id, runId)).limit(1);
        if (!r || r.companyId !== ctx.companyId || r.onBehalfOf !== ctx.onBehalfOf) throw new Refused("UNKNOWN_REFERENCE", `No task run ${runId} of yours`);
      }
      const scope = await auditScopeOf(deps.tx, ctx);
      const filed = await deps.tx.select().from(proposals).where(and(eq(proposals.proposerRunId, runId), eq(proposals.companyId, ctx.companyId))).orderBy(proposals.createdAt, proposals.id);
      const rows: ProposalReadRow[] = [];
      for (const p of filed) if (proposalVisible(scope, p)) rows.push(await rowOf(e, deps.tx, p, ctx, scope));
      const count = (...s: string[]) => rows.filter((r) => s.includes(r.status)).length;
      const counts = { approved: count("approved", "executed"), executed: count("executed"), denied: count("denied", "dismissed"), expired: count("expired"), superseded: count("superseded"), failed: count("failed"), pending: count("pending") };
      const items = rows.map((r) => ({
        id: r.id, command: r.command, headline: r.headline, status: r.status, decided_by_name: r.decided_by_name, decider_role: r.decider_role, decided_at: r.decided_at,
        reason_code: r.reason_code, execution: r.execution, money_display: r.money_display, subject: r.subject,
      }));
      const out = { data: { run_id: runId, request: await requestOf(deps.tx, runId), counts, proposals: items }, summary: `Picking up: ${counts.approved} approved, ${counts.denied} denied${counts.expired ? `, ${counts.expired} expired` : ""}${counts.pending ? `, ${counts.pending} still pending` : ""}` };
      return withTaint(out, rows);
    },
  };

  const entry: WeftCommand<{ action_id: string }> = {
    ...base, name: "actions.get_entry", namespace: "actions", summary: "Read one audit log entry",
    description: "Read one row of the hash-chained audit log by its action id (act_...): seq, time, actor, command, summary, the proposal it carried out, the run, and whether it can be undone. Example: { \"action_id\": \"act_0211\" }",
    compactDescription: "Read one audit log entry.",
    input: z.object({ action_id: z.string().startsWith("act_") }),
    async run(i, ctx, deps) {
      const [a] = await deps.tx.select().from(actions).where(eq(actions.actionId, i.action_id)).limit(1);
      if (!a) throw new Refused("UNKNOWN_REFERENCE", `No audit entry ${i.action_id}`);
      const scope = await auditScopeOf(deps.tx, ctx);
      const open = auditShows(e, scope)(a.command, a.argsJson, null, a.summary);
      const entryRow = {
        seq: a.seq, action_id: a.actionId, ts: a.ts, actor: `${a.actorKind}:${a.actorId}`, command: a.command, summary: open ? a.summary : WITHHELD_SUMMARY,
        proposal_id: a.proposalId, run_id: a.agentRunId, result_id: open ? a.resultId : null, reversible: a.reversible, reverses_seq: a.reversesSeq,
      };
      return { data: { entry: entryRow }, summary: `Audit entry ${a.seq}: ${a.command}${open ? "" : " (summary withheld)"}` };
    },
  };

  return [get, list, records, brief, entry] as WeftCommand[];
}
