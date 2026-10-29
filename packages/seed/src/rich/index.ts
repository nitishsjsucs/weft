// The "rich" seed profile: a deterministic layer on top of seedWorld() that fills history and motion so every screen
// has data (WEFT_SEED_PROFILE=rich, the default for `pnpm dev`). Tests, `pnpm e2e`, `pnpm demo` and the eval worlds
// keep the base profile, so their digests and golden numbers never see this layer.
//
// Rules: it adds rows and never changes what a planted row says (the three processed pay runs, Ruth's coverage
// conflict, the 8 expenses in review, the DE 2088 flow, Noor's offer, the open October reconciliation), except the few
// a year of history would contradict (docs/tracks/rich-seed.md: the offboarded leavers, the opening time-off balances,
// Lucy Harrow's past day off and the 2027 open enrollment elections). It also completes the records its own story
// implies: Noor's offer gets its send records, base rows get dates before the history around them, and the base
// world's one action takes its place in the time-ordered log, its references moving with it. Where its history changes
// what the engine owes a planted row, it runs the engine's own code as of the moment that history happened: Owen
// Mercer's final pay is offboarding.final_pay, the claims approved before the Oct 30 draft and the leave approved
// inside it reach the draft as expenses.schedule and time_off.decide put them there (settleOpenDraft), and filed
// returns are prepared with tax.prepare_filing. Ids come from the same id counters the app uses, timestamps are fixed
// sim-clock instants before the seed time, every domain is *.example, and nothing here calls a model. The agent's runs
// are real: the showcase runs (./showcase.ts), recorded once on the live model by `pnpm seed:record-showcase`, are
// replayed as the last step, on exactly the world this layer builds before them.
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { PREBUILT } from "@weft/routines";
import {
  actions, approvalAudit, benefitEnrollments, complianceItems, contractorPayments, documents, employerTaxRates, enrollmentWindows, expensePolicies, expenses, filings, handoffCases,
  itAccounts, notices, offboardingCases, offboardingSteps, onboardingTasks, openEnrollment, paychecks, payRates, payrollRuns, principals, proposals,
  routines, simAgencyMail, simChatMessages, simIdpAccounts, simRailTransfers, simRegistrations, taxAccounts, taxProfiles, timeOffAssignments, timeOffLedger, timeOffPolicies,
  timeOffRequests, trainingAssignments, trainingCourses, workers, withWriteLock, type DbTx,
} from "@weft/db";
import {
  canonicalJson, commands, complianceRules, directCtx, directDeps, eligibleForOpenEnrollment, expenses as expenseRules, newId, offboarding, OPEN_ENROLLMENT_DEADLINE, payroll,
  routeRequest, runDirect, SEED_TIME, sha256Hex,
} from "@weft/core";
import { EXPENSE_RATES, type ExecContext, type Preview, type SimClock, type Simulators } from "@weft/contracts";
import { createSimulators, renderScenarioAt } from "@weft/sim";
import type { SeedContext } from "../context";
import { seedReconciliation, seedRichMotion, stoppedAt, type MotionApi } from "./motion";
import { seedBlobMode } from "../blobs";
import { IMPORT_THROUGH, seedImportedPayHistory } from "./pay-history";
import { closedLeaverAccounts, enrollLeaver, finalPayDetail, seedTurnover, sendCobraNotice, terminateLeaverEnrollments } from "./turnover";
import { SEED_CHAT } from "../it";
import { IMPORT_DATE, TIME_OFF_REQUESTS } from "../w3-timeoff";
import { applyShowcaseFiles, applyShowcaseMemory, applyShowcaseRows, readShowcaseFixture } from "./showcase";

const CO = "cmp_larkspur";
const GENESIS = "0".repeat(64);
const AGENT = "agt_weft";
const THEO = { id: "usr_theo", kind: "human", role: "payroll_admin" } as const;
const SYSTEM = { id: "svc_events", kind: "service", role: null } as const;
/** Action keys whose seq a row records once flushActions has numbered the chain. */
const NY_RATE_ACTION = "ny_sui_rate_2026";
const OWEN_FINAL_PAY_ACTION = "owen_final_pay";
type W = typeof workers.$inferSelect;

/** Deterministic pseudo random numbers (no faker draw, so the base seed's faker sequence is untouched). */
function prng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0; return s / 0x1_0000_0000; };
}
const pt = (date: string, hour: number, minute = 0) => payroll.ptToUtc(date, hour, minute);
const name = (w: Pick<W, "firstName" | "lastName">) => `${w.firstName} ${w.lastName}`;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const weekday = (d: string) => new Date(`${d}T12:00:00Z`).getUTCDay();
const isWeekday = (d: string) => weekday(d) !== 0 && weekday(d) !== 6;
const money = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const SEED_DAY = SEED_TIME.slice(0, 10);
const HOLIDAYS = new Set(["2026-01-01", "2026-01-19", "2026-02-16", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07"]);

/** Counts written by the layer, for the CLI log and the tests. */
export interface RichSummary { [table: string]: number }

// ---- proposals and the action log ----------------------------------------------------------------------------------

interface PendingAction {
  ts: string; actorKind: "human" | "agent" | "routine" | "system"; actorId: string; onBehalfOf?: string | null; agentRunId?: string | null;
  routineRunId?: string | null; proposalId?: string | null; command: string; args: Record<string, unknown>; summary: string;
  reversible?: "yes" | "no" | "na"; reverse?: unknown; reverses?: string; key?: string;
}

/** One row of the action log as the layer wrote it; `planted` is the seq a row already on the log had before, `key`
 * the key a pending action was logged under. */
export interface FlushedAction { seq: number; hash: string; ts: string; command: string; summary: string; planted: number | null; key?: string }

/** The columns that hold the seq of the action that wrote their row. */
const SEQ_COLUMNS: readonly [string, string][] = [
  ["pay_rates", "created_action_seq"], ["employer_tax_rates", "created_action_seq"], ["employer_tax_rates", "superseded_action_seq"], ["payroll_runs", "submitted_action_seq"],
  ["proposals", "executed_action_seq"], ["signatures", "action_seq"], ["onboarding_submissions", "action_seq"], ["offboarding_steps", "action_seq"], ["expenses", "action_seq"],
  ["time_off_ledger", "action_seq"], ["time_off_requests", "action_seq"], ["screening_orders", "action_seq"],
];

/** Moves every reference to a planted action's seq to its new seq (one statement per column, so no two moves collide),
 * and the seq a paycheck flag cites as the evidence for a pay rate change. */
async function movePlantedSeqs(tx: DbTx, moved: Map<number, number>): Promise<void> {
  const changes = [...moved].filter(([from, to]) => from !== to);
  if (!changes.length) return;
  const cases = changes.map(([from, to]) => `WHEN ${Number(from)} THEN ${Number(to)}`).join(" ");
  const list = changes.map(([from]) => Number(from)).join(", ");
  for (const [table, column] of SEQ_COLUMNS) await tx.run(sql.raw(`UPDATE "${table}" SET "${column}" = CASE "${column}" ${cases} END WHERE "${column}" IN (${list})`));
  for (const p of await tx.select({ id: paychecks.id, flags: paychecks.flagsJson }).from(paychecks)) {
    if (!p.flags.includes("\"created_action_seq\":")) continue;
    const flags = p.flags.replace(/"created_action_seq":(\d+)/g, (m, n: string) => (moved.has(Number(n)) ? `"created_action_seq":${moved.get(Number(n))}` : m));
    if (flags !== p.flags) await tx.update(paychecks).set({ flagsJson: flags }).where(eq(paychecks.id, p.id));
  }
}

class Layer {
  readonly counts: RichSummary = {};
  readonly pending: PendingAction[] = [];
  constructor(readonly tx: DbTx, private readonly sims: Simulators | null = null, private readonly clock: SimClock | null = null) {}
  bump(t: string, n = 1) { this.counts[t] = (this.counts[t] ?? 0) + n; }

  /** The command's own preview and risk class, so a planted proposal reads exactly like a live one for the same call. */
  async preview(command: string, args: Record<string, unknown>): Promise<Preview & { risk: string }> {
    const cmd = commands.find((c) => c.name === command);
    if (!cmd?.preview || !this.sims || !this.clock) throw new Error(`rich seed: no preview for ${command}`);
    const input = cmd.input.parse(args);
    const ctx: ExecContext = { companyId: CO, principal: { id: "usr_dana", kind: "human", role: "owner" }, onBehalfOf: null, surface: "human_ui", agentKind: null,
      run: null, tainted: false, routineRunId: null, approvedProposalId: null, now: this.clock.now() };
    const deps = { tx: this.tx, sims: this.sims, clock: this.clock, newId: (prefix: string) => newId(this.tx, prefix as Parameters<typeof newId>[1]),
      resolveCredential: async () => { throw new Error("rich seed: previews never read the vault"); } };
    return { ...(await cmd.preview(input, ctx, deps as never)), risk: cmd.risk(input) };
  }

  /** The command's own risk class for these arguments. */
  risk(command: string, args: Record<string, unknown>): string {
    const cmd = commands.find((c) => c.name === command);
    if (!cmd) throw new Error(`rich seed: no command ${command}`);
    return cmd.risk(cmd.input.parse(args));
  }

  /** Runs a read command (R0) as Nitish would, so a planted post quotes the figures the live tool returns. */
  async read<T>(command: string, args: Record<string, unknown>): Promise<T> {
    const cmd = commands.find((c) => c.name === command);
    if (!cmd || cmd.effect !== "read" || !this.sims || !this.clock) throw new Error(`rich seed: ${command} is not a read`);
    const ctx: ExecContext = { companyId: CO, principal: { id: "usr_dana", kind: "human", role: "owner" }, onBehalfOf: null, surface: "human_ui", agentKind: null,
      run: null, tainted: false, routineRunId: null, approvedProposalId: null, now: this.clock.now() };
    const deps = { tx: this.tx, sims: this.sims, clock: this.clock, newId: (prefix: string) => newId(this.tx, prefix as Parameters<typeof newId>[1]),
      resolveCredential: async () => { throw new Error("rich seed: reads never touch the vault"); } };
    return (await cmd.run(cmd.input.parse(args), ctx, deps as never)).data as T;
  }

  async proposal(p: {
    at: string; command: string; args: Record<string, unknown>; subjectRef: string; risk: string; headline: string; domain: string; moneyCents?: number;
    diff?: { label: string; before: string; after: string }[]; evidence?: { label: string; ref: string }[]; agentNote?: string | null; kind?: "action" | "suggestion";
    runId?: string | null; routineRunId?: string | null; status: "pending" | "executed" | "denied" | "dismissed"; decidedBy?: string; decidedAt?: string;
    decisionCode?: string | null; decisionNote?: string | null; reversible?: boolean; expiresAt?: string; onBehalfOf?: string | null;
    exec?: Omit<PendingAction, "proposalId" | "command" | "args"> & { command?: string };
  }): Promise<string> {
    const id = await newId(this.tx, "prp_");
    const argsHash = sha256Hex(canonicalJson(p.args));
    // The risk class is always the command's own for these arguments, never a hand-written one.
    const risk = commands.some((c) => c.name === p.command) ? this.risk(p.command, p.args) : p.risk;
    await this.tx.insert(proposals).values({
      id, companyId: CO, kind: p.kind ?? "action", command: p.command, argsJson: JSON.stringify(p.args), argsHash, subjectRef: p.subjectRef,
      subjectHash: null, risk, headline: p.headline, diffJson: JSON.stringify(p.diff ?? []), contentJson: "[]", evidenceJson: JSON.stringify(p.evidence ?? []),
      agentNote: p.agentNote ?? null, proposerRunId: p.runId ?? null, routineRunId: p.routineRunId ?? null, onBehalfOf: p.onBehalfOf ?? "usr_dana", domain: p.domain,
      moneyCents: p.moneyCents ?? null, reversible: p.reversible ?? false, createdAt: p.at,
      expiresAt: p.expiresAt ?? new Date(Date.parse(p.at) + 3 * 86_400_000).toISOString(), status: p.status,
      decidedBy: p.decidedBy ?? null, decidedAt: p.decidedAt ?? null, decisionCode: p.decisionCode ?? null, decisionNote: p.decisionNote ?? null, executedActionSeq: null,
    });
    this.bump("proposals");
    if (p.status !== "pending" && p.decidedBy && p.decidedAt) {
      const attempt = p.status === "executed" ? "approve" : p.status === "denied" ? "deny" : "dismiss";
      this.audits.push({ proposalId: id, principalId: p.decidedBy, attempt, outcome: "ok", ts: p.decidedAt });
    }
    if (p.status === "executed" && p.exec) {
      this.pending.push({ ...p.exec, command: p.exec.command ?? p.command, args: p.args, proposalId: id, key: id });
    }
    return id;
  }
  readonly audits: { proposalId: string; principalId: string; attempt: string; outcome: string; ts: string }[] = [];

  action(a: PendingAction) { this.pending.push(a); }
  /** Rows that record an action's seq (by the action's key), written once flushActions has numbered the chain. */
  readonly linkSeq: { key: string; write: (tx: DbTx, seq: number) => Promise<unknown> }[] = [];

  /** Runs a write command's own run() at `at` as `who`, in this transaction and without the executor, so the rows it
   * writes are the engine's (the caller logs the action; flushActions gives it its seq). */
  async exec<T>(command: string, args: Record<string, unknown>, at: string, who: ExecContext["principal"]): Promise<{ data: T; summary: string }> {
    if (!this.sims || !this.clock) throw new Error(`rich seed: no simulators for ${command}`);
    const ctx = directCtx(this.clock, { principal: who, onBehalfOf: null, surface: who.kind === "human" ? "human_ui" : "system", agentKind: null, now: at });
    const out = await runDirect(command, args, ctx, directDeps(this.tx, this.clock, this.sims));
    return { data: out.data as T, summary: out.summary };
  }

  /** The bank settles a submitted run's batch at `at` and the run is marked processed, as payroll.mark_processed does. */
  async settle(runId: string, at: string): Promise<void> {
    if (!this.sims) throw new Error("rich seed: no simulators to settle a run");
    await this.sims.bank.tick(at);
    await payroll.markProcessed(this.tx, { now: at }, { runId });
  }

  /**
   * Writes the action log in time order: the rows already on it (the base world's) and every pending action, sorted by
   * timestamp with a planted row first on a tie, numbered from #1 and hash-chained again, so the log reads forward in
   * time and still verifies. A planted row keeps its action and result ids and its contents, and every reference to its
   * seq (the columns that record the action that wrote a row, and a paycheck flag's evidence) moves with it. Then links
   * executed proposals, and writes each linkSeq row with the seq its keyed action ended up with. Returns the rows in
   * order; `planted` marks the ones that were on the log before.
   */
  async flushActions(): Promise<FlushedAction[]> {
    const { tx } = this;
    const planted = await tx.select().from(actions).orderBy(asc(actions.seq));
    const order = [...planted.map((r) => ({ ts: r.ts, planted: r, pending: null })), ...this.pending.map((a) => ({ ts: a.ts, planted: null, pending: a }))]
      .sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.planted && !b.planted ? -1 : !a.planted && b.planted ? 1 : 0));
    // Where each planted row lands, moved before anything new can hold a seq.
    const moved = new Map(order.flatMap((x, i) => (x.planted ? [[x.planted.seq, i + 1] as [number, number]] : [])));
    await movePlantedSeqs(tx, moved);
    if (planted.length) {
      // actions is append-only (migration 0001_triggers). The rows the base world wrote moments ago move into time order
      // under the trigger dance the snapshot restore uses: drop the delete guard, take them out, put the guard back,
      // all in this transaction, then write them again below at their new seqs, chained like every other row.
      const [guard] = await tx.all<{ sql: string }>(sql`SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'actions_no_delete'`);
      if (guard) await tx.run(sql.raw(`DROP TRIGGER "actions_no_delete"`));
      await tx.delete(actions);
      if (guard) await tx.run(sql.raw(guard.sql));
    }
    let seq = 0;
    let prev = GENESIS;
    const byKey = new Map<string, number>();
    const out: FlushedAction[] = [];
    const hashOf = (r: { ts: string; actorKind: string; actorId: string; command: string; argsHash: string; proposalId: string | null; resultDigest: string | null }) =>
      sha256Hex(canonicalJson({ seq, prev_hash: prev, ts: r.ts, actor: `${r.actorKind}:${r.actorId}`, command: r.command, args_hash: r.argsHash, proposal_id: r.proposalId, result_digest: r.resultDigest }));
    for (const x of order) {
      seq += 1;
      if (x.planted) {
        const r = x.planted;
        const hash = hashOf(r);
        await tx.insert(actions).values({ ...r, seq, prevHash: prev, hash, reversesSeq: r.reversesSeq === null ? null : (moved.get(r.reversesSeq) ?? null) });
        prev = hash;
        out.push({ seq, hash, ts: r.ts, command: r.command, summary: r.summary, planted: r.seq });
        continue;
      }
      const a = x.pending!;
      const actionId = await newId(tx, "act_");
      const resultId = await newId(tx, "res_");
      const argsHash = sha256Hex(canonicalJson(a.args));
      const resultDigest = sha256Hex(canonicalJson({ resultId, summary: a.summary }));
      const row = { seq, prevHash: prev, ts: a.ts, actorKind: a.actorKind, actorId: a.actorId, command: a.command, argsHash, proposalId: a.proposalId ?? null, resultDigest };
      const hash = hashOf(row);
      await tx.insert(actions).values({
        ...row, actionId, hash, onBehalfOf: a.onBehalfOf ?? null, agentRunId: a.agentRunId ?? null, routineRunId: a.routineRunId ?? null, argsJson: JSON.stringify(a.args),
        resultId, summary: a.summary, reversible: a.reversible ?? "no", reverseJson: a.reverse ? JSON.stringify(a.reverse) : null,
        reversesSeq: a.reverses ? (byKey.get(a.reverses) ?? null) : null,
      });
      if (a.key) byKey.set(a.key, seq);
      if (a.proposalId) await tx.update(proposals).set({ executedActionSeq: seq }).where(eq(proposals.id, a.proposalId));
      prev = hash;
      out.push({ seq, hash, ts: a.ts, command: a.command, summary: a.summary, planted: null, ...(a.key ? { key: a.key } : {}) });
    }
    this.bump("actions", out.filter((x) => x.planted === null).length);
    for (const l of this.linkSeq) { const at = byKey.get(l.key); if (at !== undefined) await l.write(tx, at); }
    // The approval audit chain, in decision order.
    const [ah] = (await tx.select({ seq: approvalAudit.seq, hash: approvalAudit.hash }).from(approvalAudit).orderBy(asc(approvalAudit.seq))).slice(-1);
    let aseq = ah?.seq ?? 0;
    let aprev = ah?.hash ?? GENESIS;
    for (const x of [...this.audits].sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0))) {
      aseq += 1;
      const hash = sha256Hex(canonicalJson({ seq: aseq, prev_hash: aprev, ts: x.ts, proposal_id: x.proposalId, principal: x.principalId, attempt: x.attempt, outcome: x.outcome }));
      await tx.insert(approvalAudit).values({ ...x, seq: aseq, prevHash: aprev, hash });
      aprev = hash;
    }
    this.bump("approval_audit", this.audits.length);
    return out;
  }

  async chat(channel: string, author: string, text: string, ts: string): Promise<string> {
    const id = await newId(this.tx, "simc_");
    await this.tx.insert(simChatMessages).values({ id, channel, author, text, inbound: false, cardJson: null, ts });
    this.bump("sim_chat_messages");
    return id;
  }
}

/**
 * The history around the agent: the past payrolls Theo submitted and Weft paid, the New York rate notice Nitish applied
 * in February, hand-offs to a tax specialist and the people ops channels. The agent's own runs are not planted here:
 * the showcase runs (./showcase.ts) are real recorded runs.
 */
async function seedHistory(L: Layer): Promise<void> {
  // Each processed Weft payroll: submitted by Theo on its approval-deadline day, then settled by the bank.
  const runs = await L.tx.select().from(payrollRuns).where(eq(payrollRuns.status, "processed")).orderBy(asc(payrollRuns.periodEnd));
  for (const run of runs) {
    // The run's stored totals (contracts TOTALS_FIELDS: { totalCost: { amount } }).
    const t = JSON.parse(run.totalsJson ?? "{}") as Record<string, { amount?: number } | undefined>;
    const bank = (t.netPay?.amount ?? 0) + (t.reimbursements?.amount ?? 0);
    const checks = await L.tx.select({ status: paychecks.status }).from(paychecks).where(eq(paychecks.payrollRunId, run.id));
    const included = checks.filter((c) => c.status !== "excluded").length;
    const at = run.approvedAt ?? new Date(Date.parse(run.approvalDeadline) - 6 * 3_600_000).toISOString();
    L.action({ ts: at, actorKind: "human", actorId: "usr_theo", command: "payroll.submit_run", args: { run_id: run.id }, summary: `Submitted ${run.id}: ${included} paychecks, ${money(bank)} to the bank`, reversible: "no" });
    L.action({ ts: run.processedAt ?? pt(run.payday, 6), actorKind: "system", actorId: "svc_events", command: "payroll.mark_processed", args: { run_id: run.id }, summary: `Processed ${run.id}: paychecks settled`, reversible: "no" });
  }
  // The NY DOL 2026 rate notice (the notice row is planted and already resolved): Nitish applied the new rate when the
  // notice was resolved, as tax.update_rate records it, reversible through tax.revert_rate. The 3.80% row it replaced
  // is kept, superseded by that action (both rows name its seq once flushActions has numbered the chain).
  {
    const [ny] = await L.tx.select().from(taxAccounts).where(eq(taxAccounts.agency, "ny_dol"));
    const [nyRate] = await L.tx.select().from(employerTaxRates).where(eq(employerTaxRates.source, "notice:ntc_0001"));
    const [notice] = await L.tx.select().from(notices).where(eq(notices.id, "ntc_0001"));
    const resolvedAt = (JSON.parse(notice?.resolutionJson ?? "{}") as { resolvedAt?: string }).resolvedAt ?? "2026-02-16T18:00:00.000Z";
    const args = { tax_account_id: ny?.id ?? "txa_ny_dol", code: "sui", rate: nyRate?.rate ?? "0.041", effective_from: nyRate?.effectiveFrom ?? "2026-01-01", source_notice_id: "ntc_0001" };
    L.action({ ts: resolvedAt, actorKind: "human", actorId: "usr_dana", command: "tax.update_rate", args, summary: `Updated NY SUI rate 3.80% to 4.10% effective 2026-01-01${nyRate ? ` (${nyRate.id})` : ""}`,
      reversible: nyRate ? "yes" : "no", reverse: nyRate ? { rate_id: nyRate.id } : undefined, key: NY_RATE_ACTION });
    const old = (JSON.parse(notice?.extractedJson ?? "{}") as { rates?: { code: string; oldRate: string }[] }).rates?.find((r) => r.code === "sui")?.oldRate;
    if (nyRate && old) {
      L.linkSeq.push({ key: NY_RATE_ACTION, write: async (t, seq) => {
        await t.update(employerTaxRates).set({ createdActionSeq: seq }).where(eq(employerTaxRates.id, nyRate.id));
        await t.insert(employerTaxRates).values({ id: await newId(t, "etr_"), companyId: CO, jurisdiction: "NY", code: "sui", rate: old, wageBaseCents: nyRate.wageBaseCents, effectiveFrom: nyRate.effectiveFrom,
          effectiveTo: nyRate.effectiveTo, source: "seed", createdActionSeq: null, supersededActionSeq: seq });
      } });
    }
  }
  // Open hand-offs to a tax specialist, and one already resolved, each with a reason from the hand-off reason list
  // (contracts HandoffReason): a judgment call on a new state's setup, and a question an employee asked.
  const hand = [
    { kind: "tax_specialist", reason: "judgment_needed", summary: "The IRS notice of Oct 19 moves Larkspur to the semiweekly deposit schedule from Jan 1, 2027, since the Jul 2025 to Jun 2026 lookback period had more than $50,000 of employment tax; a tax specialist should confirm the lookback total before the schedule changes.", status: "open", createdAt: pt("2026-10-22", 10), subjectRef: "txa_0001" },
    { kind: "tax_specialist", reason: "judgment_needed", summary: "Noor Castellanos's offer is for remote work from Colorado, starting Nov 2 if she accepts; confirm the CO withholding and FAMLI setup before her first payroll.", status: "acknowledged", createdAt: pt("2026-10-23", 14), subjectRef: "offr_0001", assignee: "usr_theo" },
    { kind: "hr_person", reason: "employee_asked", summary: "Talia Brennan asked about paid family leave timing; Sam answered with the NY PFL guide.", status: "resolved", createdAt: pt("2026-09-08", 11), subjectRef: "wrk_0028", workerId: "wrk_0028", resolvedAt: pt("2026-09-09", 15), note: "Answered with the NY PFL guide." },
  ];
  for (const h of hand) {
    await L.tx.insert(handoffCases).values({ id: await newId(L.tx, "hnd_"), companyId: CO, kind: h.kind, reason: h.reason, subjectRef: h.subjectRef, workerId: h.workerId ?? null, summary: h.summary,
      evidenceJson: JSON.stringify([{ label: "Subject", ref: h.subjectRef }]), status: h.status, assigneePrincipalId: h.assignee ?? null, openedBy: AGENT, runId: null,
      createdAt: h.createdAt, resolvedAt: h.resolvedAt ?? null, resolutionNote: h.note ?? null });
    L.bump("handoff_cases");
  }
  // People ops chat spread over days.
  for (const [ch, author, text, at] of [
    ["#new-hires", "Weft agent", "Welcome Ana Sousa and Ben Ashdown, who start today in Oakland. Accounts are ready.", pt("2026-10-01", 9)],
    ["#new-hires", "Weft agent", "Welcome Mira Delgado, Robotics Engineer, starting today in Oakland.", pt("2026-10-19", 9)],
    ["#payroll", "Theo Marsh", "Sep 30 payroll approved. Thanks for the quick review.", pt("2026-09-28", 14)],
    ["#people-ops", "Sam Okafor", "Reminder: managers, please decide pending time-off requests before Friday.", pt("2026-10-14", 10)],
    ["#leadership", "Nitish C", "Colorado hiring plan is on track; registrations go in before Noor starts.", pt("2026-10-20", 16)],
  ] as const) await L.chat(ch, author, text, at);
  // The base world's channel posts carry the seed time; with a year of history around them they would read as the
  // newest posts, so here each one gets the day it talks about (Ana and Ben started Oct 1, the Oct 15 run settled
  // that day, open enrollment opened Oct 5). The channel lists in time order.
  const dated: Record<string, string> = {
    "Reminder: the Brooklyn Studio demo day is Thursday. Snacks on the third floor.": pt("2026-10-19", 10),
    "Austin Yard fleet hit 1,000 autonomous pallet moves this week.": pt("2026-10-23", 16),
    "Open enrollment questions can go in this channel.": pt("2026-10-05", 10, 30),
    "The Oct 15 payroll settled. Next approval deadline is Wed Oct 28 at 5 pm PT.": pt("2026-10-15", 14),
    "Welcome Ana and Ben to Larkspur!": pt("2026-10-01", 9, 30),
    "Hardware onboarding buddy list is pinned in the team folder.": pt("2026-10-01", 10),
  };
  for (const m of SEED_CHAT) {
    const ts = dated[m.text];
    if (ts) await L.tx.update(simChatMessages).set({ ts }).where(and(eq(simChatMessages.channel, m.channel), eq(simChatMessages.text, m.text)));
  }
}

/** Decided history in the Inbox and the suggestions waiting this week. Subjects are resolved by name from the seeded
 * workers and the time-off decision points at a request the history really holds, so a headline never names one
 * person while its arguments point at another. Previews come from the commands themselves where the subject allows. */
async function seedDecidedProposals(L: Layer, ws: W[]): Promise<void> {
  const byName = (first: string, last: string) => {
    const w = ws.find((x) => x.firstName === first && x.lastName === last);
    if (!w) throw new Error(`rich seed: no worker ${first} ${last}`);
    return w;
  };
  const tomasz = byName("Tomasz", "Nowak");
  const kofi = byName("Kofi", "Mensah");
  const caleb = byName("Caleb", "Whitaker");
  const rename = { worker_id: tomasz.id, preferred_name: "Tom" };
  const laptop = { worker_id: kofi.id };
  const laptopPreview = await L.preview("it.order_device", laptop);
  // Caleb's first vacation of the year, decided the way the history decided it; the proposal is the one that decision approved.
  const [req] = (await L.tx.select().from(timeOffRequests).where(eq(timeOffRequests.workerId, caleb.id)).orderBy(asc(timeOffRequests.startAt)))
    .filter((q) => q.status === "taken" && q.policyId === "top_vac_us" && q.decidedAt);
  const decided: Parameters<Layer["proposal"]>[0][] = [
    { at: pt("2026-03-03", 9), command: "people.update_profile", args: rename, subjectRef: tomasz.id, risk: L.risk("people.update_profile", rename), headline: `Set the preferred name for ${name(tomasz)} to Tom`,
      diff: [{ label: "Preferred name", before: "none", after: "Tom" }], evidence: [{ label: "Worker", ref: tomasz.id }], domain: "people", status: "executed", decidedBy: "usr_dana", decidedAt: pt("2026-03-03", 11), reversible: true,
      exec: { ts: pt("2026-03-03", 11), actorKind: "human", actorId: "usr_dana", summary: `Set the preferred name of ${name(tomasz)} to Tom`, reversible: "yes", reverse: { command: "people.update_profile", args: { worker_id: tomasz.id, preferred_name: null } } } },
    { at: pt("2026-05-11", 10), command: "it.order_device", args: laptop, subjectRef: laptopPreview.subjectRef, risk: laptopPreview.risk, headline: laptopPreview.title, diff: laptopPreview.diff,
      moneyCents: laptopPreview.moneyCents ?? undefined, evidence: laptopPreview.evidence, domain: "it", status: "denied", decidedBy: "usr_dana", decidedAt: pt("2026-05-11", 14), decisionCode: "not_needed",
      decisionNote: "Repair first; the screen is under warranty." },
    { at: pt("2026-07-30", 9), command: "comms.send_message", args: { channel: "#general", text: "Summer hours start Monday." }, subjectRef: "#general", risk: "R1", headline: "Post the summer hours note in #general", kind: "suggestion", domain: "comms", status: "dismissed", decidedBy: "usr_dana", decidedAt: pt("2026-07-30", 12) },
    { at: pt("2026-10-05", 9), command: "benefits.nudge_open_enrollment", args: { plan_year: 2027 }, subjectRef: "open_enrollment:2027", risk: "R1", headline: "Remind the employees who have not opened the 2027 enrollment", kind: "suggestion", domain: "benefits", status: "dismissed", decidedBy: "usr_sam", decidedAt: pt("2026-10-05", 10), decisionNote: "Waiting until the carrier rates are final." },
  ];
  for (const d of decided) await L.proposal(d);
  if (req) {
    const year = Number(req.startAt.slice(0, 4));
    const span = req.startAt === req.endAt ? payroll.shortDay(req.startAt, year) : `${payroll.shortDay(req.startAt, year)} to ${payroll.shortDay(req.endAt, year)}`;
    const args = { request_id: req.id, decision: "approve" };
    const id = await L.proposal({ at: req.createdAt, command: "time_off.decide", args, subjectRef: req.id, risk: "R1", headline: `Approve ${name(caleb)}'s vacation ${span} (${req.requestedMinutes / 60} h)`,
      diff: [{ label: "Status", before: "pending", after: "approved" }], evidence: [{ label: "Request", ref: req.id }], domain: "people", status: "executed", decidedBy: req.decidedBy ?? "usr_dana",
      decidedAt: req.decidedAt!, onBehalfOf: req.decidedBy ?? "usr_dana" });
    // The history already logged this decision; it becomes the action the proposal executed.
    const act = L.pending.find((a) => a.command === "time_off.decide" && a.args.request_id === req.id);
    if (act) { act.proposalId = id; act.key = id; }
  }
  // Pending suggestions in the Inbox for this week. Colorado's registrations are not among them: accepting Noor's offer
  // files them through the new-hire routine, per tax account, and a planted one would sit beside those as a duplicate.
  const sug: Parameters<Layer["proposal"]>[0][] = [
    { at: pt("2026-10-26", 8, 5), command: "routines.enable", args: { routine_id: "rt_expense_review" }, subjectRef: "rt_expense_review", risk: "R1", headline: "Turn on the Expense review routine: 8 claims are waiting for a decision", kind: "suggestion", domain: "company", status: "pending", expiresAt: "2026-11-09T16:00:00.000Z",
      agentNote: "The routine checks each claim against the policy and drafts the decision for a person to approve." },
    { at: pt("2026-10-26", 8, 6), command: "benefits.nudge_open_enrollment", args: { plan_year: 2027 }, subjectRef: "open_enrollment:2027", risk: "R1", headline: "Nudge the open enrollment stragglers before the window closes", kind: "suggestion", domain: "benefits", status: "pending", expiresAt: "2026-11-09T16:00:00.000Z" },
  ];
  for (const x of sug) await L.proposal(x);
}

/** The slot a routine's own cron fires at on `day`, or on the latest day before it the cron fires (the PREBUILT
 * trigger, read as minute, hour, day of month and weekday in PT), so a recorded cron run never sits at an hour or on a
 * day its schedule could not produce (the showcase recorder fires its cron runs here). An hourly cron takes `hour`. */
export function cronSlot(routineId: string, day: string, hour = 9): string {
  const r = PREBUILT.find((x) => x.id === routineId);
  if (!r || r.trigger.type !== "cron") throw new Error(`rich seed: ${routineId} has no cron trigger`);
  const [mi, h, dom, , dow] = r.trigger.cron.split(" ") as [string, string, string, string, string];
  const inDow = (d: string) => dow === "*" || dow.split(",").some((part) => {
    const [lo, hi] = part.split("-").map(Number) as [number, number | undefined];
    return hi === undefined ? weekday(d) === lo : weekday(d) >= lo && weekday(d) <= hi;
  });
  let d = day;
  for (let i = 0; i < 40 && !((dom === "*" || Number(dom) === Number(d.slice(8))) && inDow(d)); i++) d = addDays(d, -1);
  return pt(d, h === "*" ? hour : Number(h), Number(mi));
}

/** A marriage reported in September whose window Kofi Mensah closed with no changes: the life-event record and its
 * closed window, so the Benefits page and the life-event routine have history to read. Reporting a life event is the
 * employee's own portal step (benefits.report_life_event records the reporter as the person's own sign-in), so Kofi
 * reported it from his portal sign-in two days after the wedding, which opened the window the rule gives
 * (lifeEvents.windowFor: from the event date, 30 days, 29 CFR 2590.701-6), and a week later chose no change there
 * (benefits.elect_in_window), which closed it. No reminder went out: the Benefits window reminders routine is off. */
async function seedLifeEventHistory(L: Layer): Promise<void> {
  const all = await L.tx.select().from(workers).orderBy(asc(workers.id));
  const kofi = all.find((w) => w.firstName === "Kofi" && w.lastName === "Mensah");
  if (!kofi) return;
  const login = { id: await newId(L.tx, "usr_"), kind: "human", role: "employee" } as const;
  await L.tx.insert(principals).values({ id: login.id, companyId: CO, kind: "human", workerId: kofi.id, display: name(kofi), email: kofi.workEmail ?? `${kofi.firstName.toLowerCase()}.${kofi.lastName.toLowerCase()}@larkspur.example`,
    role: login.role, grantsJson: JSON.stringify({ people: "view", payroll: "none", tax: "none", benefits: "view", it: "none", comms: "none", company: "none" }) });
  L.bump("principals");
  const reported = pt("2026-09-14", 9);
  const report = { kind: "marriage", event_date: "2026-09-12" };
  const r = await L.exec<{ window_id: string }>("benefits.report_life_event", report, reported, login);
  L.action({ ts: reported, actorKind: "human", actorId: login.id, command: "benefits.report_life_event", args: report, summary: r.summary, reversible: "no" });
  const kept = pt("2026-09-21", 18);
  const choice = { window_id: r.data.window_id, elections: [], no_change: true };
  const c = await L.exec<unknown>("benefits.elect_in_window", choice, kept, login);
  L.action({ ts: kept, actorKind: "human", actorId: login.id, command: "benefits.elect_in_window", args: choice, summary: c.summary, reversible: "no" });
  L.bump("life_events"); L.bump("enrollment_windows");
}

/**
 * The 2027 open enrollment as benefits.open_window schedules it: one company window from Oct 5 to the Nov 13 deadline,
 * scheduled by Sam in September and opened by the scheduler's date sweep, which gave the one eligible hire without a
 * row (Odette Marsh, signed Oct 2) a not-started one. The base seed stamps every election at the seed instant; here
 * each lands on a working day of the window's first three weeks, before any resignation. Mira Delgado, whose new-hire
 * election is still open, has not started the 2027 one.
 */
async function seedOpenEnrollmentHistory(L: Layer): Promise<void> {
  const { tx } = L;
  const opens = "2026-10-05";
  const scheduled = pt("2026-09-28", 11);
  const clock = stoppedAt(scheduled);
  const sam = { principal: { id: "usr_sam", kind: "human" as const, role: "hr_manager" }, onBehalfOf: null, surface: "human_ui" as const, agentKind: null, now: scheduled };
  const out = await runDirect("benefits.open_window", { kind: "open_enrollment", opens_on: opens, closes_on: OPEN_ENROLLMENT_DEADLINE }, directCtx(clock, sam), directDeps(tx, clock, createSimulators({ db: tx, clock })));
  L.action({ ts: scheduled, actorKind: "human", actorId: "usr_sam", command: "benefits.open_window", args: { kind: "open_enrollment", opens_on: opens, closes_on: OPEN_ENROLLMENT_DEADLINE }, summary: out.summary, reversible: "no" });
  const windowId = (out.data as { window_id: string }).window_id;
  L.bump("enrollment_windows");
  const sweep = pt(opens, 0, 1);
  await tx.update(enrollmentWindows).set({ status: "open" }).where(eq(enrollmentWindows.id, windowId));
  const planYear = Number(OPEN_ENROLLMENT_DEADLINE.slice(0, 4)) + 1;
  const have = new Set((await tx.select({ w: openEnrollment.workerId }).from(openEnrollment).where(eq(openEnrollment.planYear, planYear))).map((r) => r.w));
  for (const w of await eligibleForOpenEnrollment(tx, CO)) {
    if (have.has(w.id) || w.createdAt > sweep) continue;
    await tx.insert(openEnrollment).values({ id: await newId(tx, "oen_"), workerId: w.id, planYear, status: "not_started", lastNudgedAt: null, nudges: 0, electedAt: null });
    L.bump("open_enrollment");
  }
  L.action({ ts: sweep, actorKind: "system", actorId: "svc_scheduler", command: "benefits.close_windows", args: { as_of: opens }, summary: "Opened 1 and closed 0 enrollment windows", reversible: "no" });
  // Elections and waivers over the working days from Oct 5 to Oct 23, each before the person's resignation if any.
  const resigned = new Map((await tx.select().from(offboardingCases)).map((c) => [c.workerId, c.createdAt.slice(0, 10)]));
  const days: string[] = [];
  for (let d = opens; d <= "2026-10-23"; d = addDays(d, 1)) if (isWeekday(d)) days.push(d);
  const rnd = prng(20261005);
  const rows = (await tx.select().from(openEnrollment).where(eq(openEnrollment.planYear, planYear))).sort((a, b) => (a.id < b.id ? -1 : 1));
  for (const r of rows) {
    if (r.workerId === "wrk_0022") { await tx.update(openEnrollment).set({ status: "not_started", electedAt: null }).where(eq(openEnrollment.id, r.id)); continue; }
    if (r.electedAt !== SEED_TIME) continue;
    const before = resigned.get(r.workerId);
    const open = days.filter((d) => !before || d < before);
    const day = open[Math.floor(rnd() * open.length)] ?? opens;
    await tx.update(openEnrollment).set({ electedAt: pt(day, 9 + Math.floor(rnd() * 8), Math.floor(rnd() * 60)) }).where(eq(openEnrollment.id, r.id));
  }
}

/** Employee numbers for the layer's own employees, from the counter offers.accept and the portal use (numbered workers
 * plus one), in start-date order, onboarding hires included: the next live accept continues the sequence. */
async function numberRichEmployees(L: Layer): Promise<void> {
  const all = await L.tx.select().from(workers).orderBy(asc(workers.id));
  let n = all.filter((w) => w.id <= "wrk_0051" && w.employeeNumber !== null).length;
  const mine = all.filter((w) => w.id > "wrk_0051" && w.type === "employee").sort((a, b) => (a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : a.id < b.id ? -1 : 1));
  for (const w of mine) {
    n += 1;
    await L.tx.update(workers).set({ employeeNumber: `EMP-${String(n).padStart(4, "0")}` }).where(eq(workers.id, w.id));
  }
}

/** The base world stamps every row it writes with the seed instant. Amid a year of history that reads backwards (a
 * worker created after their onboarding was done, a course assigned after it was finished or fell due), so the base
 * workers are dated the way this layer dates its own hires, 21 days before the start date at 10 am PT, and each base
 * training assignment from the start of its cycle: the due date less the course's window, never before the start date. */
async function dateBaseRecords(L: Layer): Promise<void> {
  const ws = await L.tx.select().from(workers).where(eq(workers.companyId, CO));
  for (const w of ws.filter((x) => x.createdAt === SEED_TIME)) {
    await L.tx.update(workers).set({ createdAt: pt(addDays(w.startDate, -21), 10) }).where(eq(workers.id, w.id));
  }
  const start = new Map(ws.map((w) => [w.id, w.startDate]));
  const window = new Map((await L.tx.select().from(trainingCourses).where(eq(trainingCourses.companyId, CO))).map((c) => [c.id, c.dueWithinDays]));
  for (const a of await L.tx.select().from(trainingAssignments).where(eq(trainingAssignments.assignedAt, SEED_TIME))) {
    const from = addDays(a.dueOn, -(window.get(a.courseId) ?? 0));
    const first = start.get(a.workerId) ?? from;
    await L.tx.update(trainingAssignments).set({ assignedAt: pt(from > first ? from : first, 9) }).where(eq(trainingAssignments.id, a.id));
  }
}

// ---- time off history -----------------------------------------------------------------------------------------

/** The day the time-off history starts: the opening balances imported from the previous provider are dated here. */
const HISTORY_OPENS = "2026-01-01";

async function seedTimeOffHistory(L: Layer, ws: W[]): Promise<void> {
  const rnd = prng(20261026);
  const asg = await L.tx.select().from(timeOffAssignments);
  const byWorker = new Map<string, typeof asg>();
  for (const a of asg) byWorker.set(a.workerId, [...(byWorker.get(a.workerId) ?? []), a]);
  const reasons = ["Family trip", "Long weekend", "Moving apartments", "Wedding in the family", "Rest day", "Visiting friends", "School event"];
  // The base seed dates each opening balance on its import day (Oct 15), so with a year of usage before it an as-of
  // balance read 0 or less all year. Here the history starts on Jan 1: the opening balance of everyone hired before
  // then is dated Jan 1, held to the policy's balance cap (the base import gave three-year employees a 216 h cap the
  // vacation policy does not have). Hires after Jan 1 keep the import day, their first accrual.
  const caps = new Map((await L.tx.select().from(timeOffPolicies)).map((p) => [p.id, p.accrualCapMinutes]));
  const opening = new Map<string, number>();
  for (const row of await L.tx.select().from(timeOffLedger).where(and(eq(timeOffLedger.kind, "import"), eq(timeOffLedger.effectiveDate, IMPORT_DATE)))) {
    const w = ws.find((x) => x.id === row.workerId);
    const cap = caps.get(row.policyId) ?? null;
    const minutes = cap === null ? row.minutes : Math.min(row.minutes, cap);
    opening.set(row.assignmentId, minutes);
    if (w && w.startDate < HISTORY_OPENS) await L.tx.update(timeOffLedger).set({ effectiveDate: HISTORY_OPENS, minutes }).where(eq(timeOffLedger.id, row.id));
  }
  // Each request is routed as time_off.submit routes it (core routeRequest), with the engine's reasons. The People
  // admin's own leave would route back to the People admin, and time_off.decide refuses a self-approval, so it goes to
  // the HR manager.
  const logins = await L.tx.select().from(principals).where(eq(principals.companyId, CO));
  const hr = logins.find((p) => p.role === "hr_manager" && p.kind === "human");
  const routes = new Map<string, Awaited<ReturnType<typeof routeRequest>>>();
  const routeOf = async (w: W) => {
    const known = routes.get(w.id);
    if (known) return known;
    let r = await routeRequest(L.tx, CO, w);
    if (hr && hr.workerId !== w.id && logins.find((p) => p.id === r.approver)?.workerId === w.id) {
      r = { approver: hr.id, chain: [...r.chain.filter((s) => s.principalId !== r.approver), { principalId: null, why: `People admin ${name(w)} is the requester, skipped` }, { principalId: hr.id, why: `HR manager ${hr.display} decides` }] };
    }
    routes.set(w.id, r);
    return r;
  };
  for (const w of ws) {
    if (w.type !== "employee" || w.status !== "active") continue;
    const mine = byWorker.get(w.id) ?? [];
    const vac = mine.find((a) => a.policyId === "top_vac_us");
    const sick = mine.find((a) => a.policyId.startsWith("top_sick_"));
    const usedOn = new Map<string, { date: string; minutes: number }[]>();
    // The history's days off fall in the periods the previous provider paid (to Aug 31): Weft's own processed runs (Sep
    // 1 to Oct 15) are planted with no leave lines, so a day off inside one would contradict the paycheck that covered it.
    const firstDay = w.startDate > "2026-01-05" ? addDays(w.startDate, 30) : "2026-01-05";
    const lastDay = IMPORT_THROUGH;
    if (firstDay > lastDay) continue;
    const n = 2 + Math.floor(rnd() * 3);
    const taken = new Set<string>();
    for (let i = 0; i < n; i++) {
      const isSick = i === n - 1 && !!sick && rnd() < 0.6;
      const a = isSick ? sick! : vac;
      if (!a) continue;
      if (isSick && a.policyId === "top_sick_ca" && addDays(w.startDate, 90) > lastDay) continue;
      const span = Date.parse(`${lastDay}T12:00:00Z`) - Date.parse(`${firstDay}T12:00:00Z`);
      let start = new Date(Date.parse(`${firstDay}T12:00:00Z`) + Math.floor(rnd() * span)).toISOString().slice(0, 10);
      while (!isWeekday(start) || HOLIDAYS.has(start)) start = addDays(start, 1);
      const len = isSick ? 1 : 1 + Math.floor(rnd() * 3);
      const days: { date: string; minutes: number; holiday: boolean }[] = [];
      let d = start;
      while (days.length < len) { if (isWeekday(d) && !HOLIDAYS.has(d)) days.push({ date: d, minutes: 480, holiday: false }); d = addDays(d, 1); }
      if (days.some((x) => taken.has(x.date)) || days.at(-1)!.date > lastDay) continue;
      days.forEach((x) => taken.add(x.date));
      const minutes = days.length * 480;
      const roll = rnd();
      const status = roll < 0.08 ? "denied" : roll < 0.14 ? "cancelled" : "taken";
      const { approver, chain } = await routeOf(w);
      const createdAt = pt(addDays(start, -14 - Math.floor(rnd() * 10)), 10);
      const id = await newId(L.tx, "tor_");
      // A cancelled request was withdrawn by the requester while it was still pending, as time_off.cancel withdraws one:
      // nobody decided it, so it has no decider and no decision time.
      const decided = status !== "cancelled";
      await L.tx.insert(timeOffRequests).values({
        id, companyId: CO, workerId: w.id, policyId: a.policyId, status, startAt: start, endAt: days.at(-1)!.date, rangeType: "date", timeZone: w.timezone,
        requestedMinutes: minutes, daysJson: JSON.stringify(days), reason: isSick ? "Sick day" : reasons[Math.floor(rnd() * reasons.length)]!, approverPrincipalId: approver,
        routingJson: JSON.stringify(chain), checksJson: "[]", decidedBy: decided ? approver : null, decidedAt: decided ? pt(addDays(createdAt.slice(0, 10), 1), 11) : null,
        decisionNote: status === "denied" ? "Coverage is thin that week; please pick other dates." : "", createdAt,
      });
      L.bump("time_off_requests");
      if (status !== "cancelled") L.action({ ts: pt(addDays(createdAt.slice(0, 10), 1), 11), actorKind: "human", actorId: approver, command: "time_off.decide", args: { request_id: id, decision: status === "denied" ? "deny" : "approve" },
        summary: `${status === "denied" ? "Denied" : "Approved"} ${days.length * 8} h of ${isSick ? "sick leave" : "vacation"} for ${name(w)} (${id})`, reversible: "no" });
      if (status === "taken") {
        // One use row per day, as time_off.decide writes them.
        for (const x of days) {
          await L.tx.insert(timeOffLedger).values({ id: await newId(L.tx, "tol_"), assignmentId: a.id, workerId: w.id, policyId: a.policyId, kind: "use", minutes: -x.minutes,
            effectiveDate: x.date, sourceRef: id, note: "time off taken", createdAt: pt(x.date, 18) });
          L.bump("time_off_ledger");
        }
        usedOn.set(a.id, [...(usedOn.get(a.id) ?? []), ...days]);
      }
    }
    // The imported opening balance is net of usage; itemizing the usage adds the same minutes back as accrued, so
    // Available stays exactly what the base seed imported. The accrual is dated with the opening balance, so an as-of
    // balance any day of the year is the opening balance less what was used by then; the part that would take the
    // balance over the policy's cap is dated on the days the usage makes room for it, so no as-of balance is ever over
    // the cap or below zero.
    for (const [assignmentId, used] of usedOn) {
      const a = mine.find((x) => x.id === assignmentId)!;
      const total = used.reduce((s, x) => s + x.minutes, 0);
      const cap = caps.get(a.policyId) ?? null;
      const room = cap === null ? total : Math.max(0, Math.min(total, cap - (opening.get(assignmentId) ?? 0)));
      const rows: [string, number][] = room > 0 ? [[HISTORY_OPENS, room]] : [];
      let left = total - room;
      for (const x of [...used].sort((p, q) => (p.date < q.date ? -1 : 1))) {
        if (left <= 0) break;
        rows.push([x.date, Math.min(left, x.minutes)]);
        left -= Math.min(left, x.minutes);
      }
      for (const [on, minutes] of rows) {
        await L.tx.insert(timeOffLedger).values({ id: await newId(L.tx, "tol_"), assignmentId, workerId: w.id, policyId: a.policyId, kind: "import", minutes,
          effectiveDate: on, note: "accrued before the usage itemized above, imported from the previous provider", createdAt: pt(on, 6) });
        L.bump("time_off_ledger");
      }
    }
  }
  // Out today (Mon Oct 26): an approved CA sick day and a NY vacation day, outside the hardware team. Approved the way
  // time_off.decide approves: a use row for the day and the decision on the action log. The day sits inside the
  // Oct 16 to 31 draft, whose planted paychecks carry no leave line; a recompute (the tour's rate change runs one)
  // adds it, which is the engine's own behavior for approved leave in an open period.
  for (const [wid, policy, reason] of [["wrk_0014", "top_sick_ca", "Sick day"], ["wrk_0028", "top_vac_us", "Long weekend"]] as const) {
    const w = ws.find((x) => x.id === wid);
    if (!w) continue;
    const reqId = await newId(L.tx, "tor_");
    const { approver, chain } = await routeOf(w);
    const a = (byWorker.get(wid) ?? []).find((x) => x.policyId === policy);
    if (a) {
      await L.tx.insert(timeOffLedger).values({ id: await newId(L.tx, "tol_"), assignmentId: a.id, workerId: wid, policyId: policy, kind: "use", minutes: -480,
        effectiveDate: "2026-10-26", sourceRef: reqId, note: null, createdAt: pt("2026-10-23", 11) });
      L.bump("time_off_ledger");
    }
    L.action({ ts: pt("2026-10-23", 11), actorKind: "human", actorId: approver, command: "time_off.decide", args: { request_id: reqId, decision: "approve" },
      summary: `Approved 8 h of ${policy === "top_sick_ca" ? "sick leave" : "vacation"} for ${name(w)} (${reqId})`, reversible: "no" });
    await L.tx.insert(timeOffRequests).values({ id: reqId, companyId: CO, workerId: wid, policyId: policy, status: "approved", startAt: "2026-10-26", endAt: "2026-10-26",
      rangeType: "date", timeZone: w.timezone, requestedMinutes: 480, daysJson: JSON.stringify([{ date: "2026-10-26", minutes: 480, holiday: false }]), reason,
      approverPrincipalId: approver, routingJson: JSON.stringify(chain),
      checksJson: "[]", decidedBy: approver, decidedAt: pt("2026-10-23", 11), decisionNote: "", createdAt: pt("2026-10-22", 9) });
    L.bump("time_off_requests");
  }
  // Lucy Harrow's Oct 23 vacation day (base tor_0006) was submitted and approved at the seed instant, three days after
  // the day itself. Here it was asked for two weeks ahead and approved the next day, as the history's requests are, and
  // it reads taken like every other past day off. Its hold, release and use rows carry those instants.
  const [lucy] = await L.tx.select().from(timeOffRequests).where(eq(timeOffRequests.id, TIME_OFF_REQUESTS.lucy));
  const lw = lucy ? ws.find((x) => x.id === lucy.workerId) : undefined;
  if (lucy && lw && lucy.status === "approved" && lucy.endAt.slice(0, 10) < SEED_DAY) {
    const asked = pt(addDays(lucy.startAt.slice(0, 10), -15), 10);
    const decided = pt(addDays(lucy.startAt.slice(0, 10), -14), 11);
    await L.tx.update(timeOffRequests).set({ status: "taken", createdAt: asked, decidedAt: decided }).where(eq(timeOffRequests.id, lucy.id));
    for (const r of await L.tx.select().from(timeOffLedger).where(eq(timeOffLedger.sourceRef, lucy.id))) {
      await L.tx.update(timeOffLedger).set({ createdAt: r.kind === "hold" ? asked : decided }).where(eq(timeOffLedger.id, r.id));
    }
    L.action({ ts: decided, actorKind: "human", actorId: lucy.decidedBy ?? "usr_dana", command: "time_off.decide", args: { request_id: lucy.id, decision: "approve" },
      summary: `Approved ${lucy.requestedMinutes / 60} h of vacation for ${name(lw)} (${lucy.id})`, reversible: "no" });
  }
}

// ---- onboarding, documents and offboarding ----------------------------------------------------------------------


async function seedPeopleRecords(L: Layer, ws: W[]): Promise<void> {
  const { tx } = L;
  const kinds = ["sign_offer", "federal_w4", "state_withholding", "direct_deposit", "i9_sim", "benefits_selection", "it_accounts"] as const;
  const owner = (k: string) => (k === "i9_sim" ? "hr" : k === "it_accounts" ? "agent" : "employee");
  for (const w of ws.filter((x) => x.type === "contractor")) {
    for (const k of ["sign_offer", "direct_deposit", "it_accounts"] as const) {
      await tx.insert(onboardingTasks).values({ id: await newId(tx, "obt_"), workerId: w.id, kind: k, status: "done", owner: k === "it_accounts" ? "agent" : "employee", dueOn: w.startDate, doneAt: pt(addDays(w.startDate, -3), 11) });
      L.bump("onboarding_tasks");
    }
  }
  // Mira Delgado (started Mon Oct 19) still has her bank account and benefits open. Her I-9 was finished on her second
  // day, inside the three business days Section 2 allows, and the signed receipt carries that date.
  const miraI9 = pt("2026-10-20", 11);
  for (const w of ws) {
    if (w.type !== "employee") continue;
    const mira = w.id === "wrk_0022";
    for (const k of kinds) {
      const done = !mira || ["sign_offer", "federal_w4", "state_withholding", "i9_sim", "it_accounts"].includes(k);
      const blocked = mira && k === "direct_deposit";
      await tx.insert(onboardingTasks).values({ id: await newId(tx, "obt_"), workerId: w.id, kind: k, status: blocked ? "blocked" : done ? "done" : "pending", owner: owner(k),
        dueOn: w.startDate, doneAt: done ? (mira && k === "i9_sim" ? miraI9 : pt(addDays(w.startDate, -5), 11)) : null, blockedReason: blocked ? "No bank account on file; paychecks are blocked until direct deposit is set up" : null });
      L.bump("onboarding_tasks");
    }
  }
  const stateForm: Record<string, string> = { CA: "DE 4: California employee withholding allowance certificate", NY: "IT-2104: New York employee withholding certificate" };
  for (const w of ws) {
    if (w.type !== "employee") continue;
    const signed = pt(addDays(w.startDate, -7), 10);
    const docs: [string, string][] = [
      ["offer_letter", `Offer letter: ${w.title}`], ["confidentiality_agreement", "Confidentiality and invention assignment agreement"],
      ["w4", "Form W-4, employee's withholding certificate"], ["i9", "Form I-9 receipt (masked)"],
    ];
    if (w.workState && stateForm[w.workState]) docs.push(["state_withholding", stateForm[w.workState]!]);
    for (const [kind, title] of docs) {
      const at = w.id === "wrk_0022" && kind === "i9" ? miraI9 : signed;
      const body = `${title}\nLarkspur Robotics\n${name(w)}\nSigned ${payroll.shortDay(at.slice(0, 10), 0)}.`;
      await tx.insert(documents).values({ id: await newId(tx, "doc_"), companyId: CO, workerId: w.id, offerId: null, kind, title, status: "signed", bodyText: body, sha256: sha256Hex(body),
        createdAt: at, sentAt: at, signedAt: at });
      L.bump("documents");
    }
  }
  // A summer departure with a completed case (the departure the reports count is a real record).
  const leaverId = await newId(tx, "wrk_");
  const lastDay = "2026-07-17";
  await tx.insert(workers).values({ id: leaverId, companyId: CO, employeeNumber: "EMP-0099", type: "employee", workerType: "us_w2", status: "inactive", firstName: "Rafael", lastName: "Ostrander",
    personalEmail: "rafael.ostrander@mail.example", workEmail: "rafael.ostrander@larkspur.example", title: "Field Service Technician", departmentId: "dpt_operations", managerId: null, workplaceId: "wkp_oakland", workState: "CA",
    timezone: "America/Los_Angeles", startDate: "2024-02-12", endDate: lastDay, payScheduleId: "ps_us_semimonthly", createdAt: "2024-02-01T17:00:00.000Z", updatedAt: pt(lastDay, 17) });
  await tx.insert(payRates).values({ id: await newId(tx, "prt_"), workerId: leaverId, kind: "salary", amountCents: 7_800_000, effectiveFrom: "2024-02-12", effectiveTo: lastDay });
  await tx.insert(taxProfiles).values({ workerId: leaverId, w4Version: "2020", filingStatus: "mfj", source: "seed" });
  L.bump("workers");
  // Married, on the PPO, dental and vision for employee and spouse and saving 4% in the 401(k), until the end of July.
  L.bump("benefit_enrollments", await enrollLeaver(tx, leaverId, "2024-02-12", "ee_spouse", ["ppo", "dental", "vision", "k401"]));
  const done = await newId(tx, "ofb_");
  const reason = "Relocating to be closer to family";
  await tx.insert(offboardingCases).values({ id: done, companyId: CO, workerId: leaverId, kind: "voluntary", lastDay, reasonNote: reason, status: "complete", createdAt: pt("2026-07-01", 10), closedAt: pt("2026-07-31", 12) });
  // His Workspace and chat accounts, closed out the day after his last day as the steps close them, and the COBRA
  // notice the step sent to his personal address, in the engine's words.
  const closed = pt("2026-07-18", 10);
  const access = await closedLeaverAccounts(tx, { id: leaverId, firstName: "Rafael", lastName: "Ostrander", departmentId: "dpt_operations", startDate: "2024-02-12" }, (t, n) => L.bump(t, n));
  const cobraTo = await sendCobraNotice(tx, leaverId, done, closed, (t, n) => L.bump(t, n));
  const stepsDone: [string, string][] = [
    ["final_pay", finalPayDetail({ workState: "CA", endDate: lastDay })], ["directory_suspend", access.directory],
    ["sso_deactivate", "No SSO account on file"], ["group_removal", access.groups], ["app_removal", access.apps],
    ["device_lock", "Locked 1 device; returned to the Oakland office on Jul 20"], ["cobra_notice", `COBRA notice emailed to ${cobraTo}`], ["benefits_terminate", "Terminated 4 enrollments, effective through Jul 31"],
  ];
  for (const [kind, detail] of stepsDone) {
    await tx.insert(offboardingSteps).values({ id: await newId(tx, "ofs_"), caseId: done, kind, status: "done", detail, doneAt: kind === "final_pay" ? pt(lastDay, 10) : closed });
  }
  L.action({ ts: pt("2026-07-01", 10), actorKind: "human", actorId: "usr_sam", command: "offboarding.terminate", args: { worker_id: leaverId, kind: "voluntary", last_day: lastDay, reason_note: reason },
    summary: `Terminated Rafael Ostrander (${leaverId}), last day ${lastDay}; opened offboarding case ${done}`, reversible: "no" });
  // His 2024 onboarding checklist and signed documents, as every employee who joined before him has them, and the final
  // pay statement sent with his final pay, which says what the case's final pay step says.
  const [rafael] = await tx.select().from(workers).where(eq(workers.id, leaverId));
  if (rafael) {
    for (const k of kinds) {
      await tx.insert(onboardingTasks).values({ id: await newId(tx, "obt_"), workerId: rafael.id, kind: k, status: "done", owner: owner(k), dueOn: rafael.startDate, doneAt: pt(addDays(rafael.startDate, -5), 11) });
      L.bump("onboarding_tasks");
    }
    const signed = pt(addDays(rafael.startDate, -7), 10);
    for (const [kind, title] of [["offer_letter", `Offer letter: ${rafael.title}`], ["confidentiality_agreement", "Confidentiality and invention assignment agreement"],
      ["w4", "Form W-4, employee's withholding certificate"], ["i9", "Form I-9 receipt (masked)"], ["state_withholding", stateForm.CA!]] as const) {
      const body = `${title}\nLarkspur Robotics\n${name(rafael)}\nSigned ${payroll.shortDay(signed.slice(0, 10), 0)}.`;
      await tx.insert(documents).values({ id: await newId(tx, "doc_"), companyId: CO, workerId: rafael.id, offerId: null, kind, title, status: "signed", bodyText: body, sha256: sha256Hex(body), createdAt: signed, sentAt: signed, signedAt: signed });
      L.bump("documents");
    }
    const [fp] = await tx.select().from(offboardingSteps).where(and(eq(offboardingSteps.caseId, done), eq(offboardingSteps.kind, "final_pay")));
    if (fp?.doneAt) {
      const statement = `Final pay statement\nLarkspur Robotics\n${name(rafael)}\nLast day ${payroll.shortDay(lastDay, 0)}. ${fp.detail}.`;
      await tx.insert(documents).values({ id: await newId(tx, "doc_"), companyId: CO, workerId: rafael.id, offerId: null, kind: "final_pay_statement", title: "Final pay statement", status: "sent", bodyText: statement, sha256: sha256Hex(statement), createdAt: fp.doneAt, sentAt: fp.doneAt, signedAt: null });
      L.bump("documents");
    }
  }
  // An open resignation, opened as offboarding.terminate opens one: nothing has run yet. Access, the laptop and final pay
  // wait for the last day, the COBRA notice and the benefits end wait for final pay, and the SSO step starts skipped
  // because no one at Larkspur has an SSO account. Jonah has no benefit enrollments, so the benefits step will find none.
  const jonah = ws.find((w) => w.id === "wrk_0016");
  if (jonah) {
    const open = await newId(tx, "ofb_");
    const opened = pt("2026-10-16", 15);
    await tx.insert(offboardingCases).values({ id: open, companyId: CO, workerId: jonah.id, kind: "voluntary", lastDay: "2026-11-13", reasonNote: "Resigned to start a graduate program", status: "open", createdAt: opened });
    const plan: [string, string, string][] = [
      ["final_pay", "pending", "Final pay on a dismissal run on the last day, Nov 13"], ["directory_suspend", "pending", "Scheduled for the end of the last day"], ["sso_deactivate", "skipped", "No SSO account on file"],
      ["group_removal", "pending", "Remove every group membership"], ["app_removal", "pending", "Remove GitHub and team chat accounts"], ["device_lock", "pending", "Lock 1 device"],
      ["cobra_notice", "pending", "Email the COBRA continuation notice"], ["benefits_terminate", "pending", "End enrollments at the end of the month"],
    ];
    for (const [kind, status, detail] of plan) await tx.insert(offboardingSteps).values({ id: await newId(tx, "ofs_"), caseId: open, kind, status, detail, doneAt: status === "skipped" ? opened : null });
    // What offboarding.terminate does to the person: they are offboarding from the day the case opens, with the last day as
    // their end date, so every screen and the agent's people reads agree with the open case.
    await tx.update(workers).set({ status: "offboarding", endDate: "2026-11-13", updatedAt: pt("2026-10-16", 15) }).where(eq(workers.id, jonah.id));
    L.action({ ts: pt("2026-10-16", 15), actorKind: "human", actorId: "usr_sam", command: "offboarding.terminate", args: { worker_id: jonah.id, kind: "voluntary", last_day: "2026-11-13", reason_note: "Resigned to start a graduate program" },
      summary: `Terminated ${name(jonah)} (${jonah.id}), last day 2026-11-13; opened offboarding case ${open}`, reversible: "no" });
  }
  // Owen Mercer: the base world gives him a last day of Oct 23 (the carrier reconciliation reads it) and pays him
  // through it on the Oct 30 draft, but never offboards him. Here he resigned on Oct 9 and the case ran as
  // offboarding.terminate and its steps run it, the SSO step skipped from the start (no one at Larkspur has an SSO account).
  // Final pay came first, as offboarding.final_pay pays it (New York allows the next regular payday; Weft pays on the
  // last day): on Thu Oct 22 Theo ran it, a dismissal run paying on Fri Oct 23 with his wages through the last day, the
  // period's benefit deductions and his unused vacation, which the vacation policy pays out at separation. The run
  // zeroed his vacation balance and dropped him from the Oct 30 draft, so he is paid once. At close of business on the
  // last day his access and laptop were closed out, through the identity provider as the steps do it, and with final
  // pay done (offboarding AFTER_FINAL_PAY) the COBRA notice went to the personal address he left on file and his
  // benefits ended. The last step closed the case and made him inactive, so every screen agrees he no longer works here.
  const owen = ws.find((w) => w.firstName === "Owen" && w.lastName === "Mercer");
  if (owen?.endDate) {
    const login = `${owen.firstName.toLowerCase()}.${owen.lastName.toLowerCase()}`;
    const caseId = await newId(tx, "ofb_");
    const last = owen.endDate;
    const closeOut = pt(last, 17, 30);
    const opened = pt("2026-10-09", 15);
    const personalEmail = owen.personalEmail ?? `${login}@mail.example`;
    await tx.insert(offboardingCases).values({ id: caseId, companyId: CO, workerId: owen.id, kind: "voluntary", lastDay: last, reasonNote: "Resigned to join a customer's team", status: "open", createdAt: opened });
    // His accounts as the identity provider holds them (Workspace and chat; GTM has no GitHub), labelled as the steps
    // label them, and the group memberships the group removal step clears.
    const accts = (await tx.select().from(itAccounts).where(eq(itAccounts.workerId, owen.id))).sort((a, b) => (a.id < b.id ? -1 : 1));
    const label = (system: string) => offboarding.accountLabel(`${system} ${accts.find((a) => a.system === system)?.handle ?? login}`);
    const grouped = accts.filter((a) => (JSON.parse(a.groupsJson) as string[]).length);
    const memberships = grouped.reduce((n, a) => n + (JSON.parse(a.groupsJson) as string[]).length, 0);
    const enrolled = (await tx.select().from(benefitEnrollments).where(eq(benefitEnrollments.workerId, owen.id))).filter((e) => e.status === "active");
    const through = new Date(Date.UTC(Number(last.slice(0, 4)), Number(last.slice(5, 7)), 0, 12)).toISOString().slice(0, 10);
    const steps: [string, string, string][] = [
      ["directory_suspend", "done", `Suspended ${label("google_ws")}`], ["sso_deactivate", "skipped", "No SSO account on file"],
      ["group_removal", "done", `Removed ${memberships} group memberships across ${grouped.map((a) => label(a.system)).join(", ")}`], ["app_removal", "done", `Removed ${label("chat")}`],
      ["device_lock", "done", "Locked 1 device remotely"], ["cobra_notice", "done", `COBRA notice emailed to ${personalEmail}`],
      ["benefits_terminate", "done", `Terminated ${enrolled.length} ${enrolled.length === 1 ? "enrollment" : "enrollments"}, effective through ${payroll.shortDay(through, 2026)}`],
    ];
    // The case's steps as offboarding.terminate writes them: the SSO step skipped, with nothing to act on, and every other
    // one open until it runs.
    const stepIds = new Map<string, string>();
    for (const [kind, status, detail] of [["final_pay", "pending", "Dismissal run through the last day, with unused PTO"], ...steps] as [string, string, string][]) {
      const id = await newId(tx, "ofs_");
      stepIds.set(kind, id);
      const skipped = status === "skipped";
      await tx.insert(offboardingSteps).values({ id, caseId, kind, status: skipped ? "skipped" : "pending", detail: skipped || kind === "final_pay" ? detail : "", doneAt: skipped ? opened : null });
    }
    await tx.update(workers).set({ status: "offboarding", personalEmail, updatedAt: opened }).where(eq(workers.id, owen.id));
    L.action({ ts: opened, actorKind: "human", actorId: "usr_sam", command: "offboarding.terminate", args: { worker_id: owen.id, kind: "voluntary", last_day: last, reason_note: "Resigned to join a customer's team" },
      summary: `Terminated ${name(owen)} (${owen.id}), last day ${last}; opened offboarding case ${caseId}`, reversible: "no" });
    const paidAt = pt(addDays(last, -1), 15);
    const args = { case_id: caseId, pay_unused_pto: true };
    const fp = await L.exec<{ run_id: string; settle_at: string }>("offboarding.final_pay", args, paidAt, THEO);
    L.action({ ts: paidAt, actorKind: "human", actorId: THEO.id, command: "offboarding.final_pay", args, summary: fp.summary, reversible: "no", key: OWEN_FINAL_PAY_ACTION });
    await L.settle(fp.data.run_id, fp.data.settle_at);
    L.action({ ts: fp.data.settle_at, actorKind: "system", actorId: "svc_events", command: "payroll.mark_processed", args: { run_id: fp.data.run_id }, summary: `Processed ${fp.data.run_id}: paychecks settled`, reversible: "no" });
    const payout = await L.exec<unknown>("time_off.record_payout", { run_id: fp.data.run_id }, fp.data.settle_at, SYSTEM);
    L.action({ ts: fp.data.settle_at, actorKind: "system", actorId: "svc_events", command: "time_off.record_payout", args: { run_id: fp.data.run_id }, summary: payout.summary, reversible: "no" });
    // The run and the step record the action's seq, as the executor gives it to the command.
    L.linkSeq.push({ key: OWEN_FINAL_PAY_ACTION, write: async (t, seq) => {
      await t.update(payrollRuns).set({ submittedActionSeq: seq }).where(eq(payrollRuns.id, fp.data.run_id));
      await t.update(offboardingSteps).set({ actionSeq: seq }).where(eq(offboardingSteps.id, stepIds.get("final_pay")!));
    } });
    // Close of business on the last day, after final pay: every remaining step runs.
    for (const [kind, status, detail] of steps) if (status === "done") await tx.update(offboardingSteps).set({ status, detail, doneAt: closeOut }).where(eq(offboardingSteps.id, stepIds.get(kind)!));
    await tx.update(workers).set({ updatedAt: closeOut }).where(eq(workers.id, owen.id));
    // Suspended and out of every group, in Weft and in the simulated identity provider alike.
    for (const a of accts) {
      await tx.update(itAccounts).set({ status: "suspended", groupsJson: "[]" }).where(eq(itAccounts.id, a.id));
      if (a.simRef) await tx.update(simIdpAccounts).set({ status: "suspended", groupsJson: "[]" }).where(eq(simIdpAccounts.id, a.simRef));
    }
    // The COBRA notice the step emailed, as the step writes it (the plans he can continue), before his coverage ended.
    await sendCobraNotice(tx, owen.id, caseId, closeOut, (t, n) => L.bump(t, n));
    for (const e of enrolled) await tx.update(benefitEnrollments).set({ status: "terminated", effectiveTo: e.effectiveTo !== null && e.effectiveTo < through ? e.effectiveTo : through }).where(eq(benefitEnrollments.id, e.id));
    for (const [kind, status, detail] of steps) {
      if (status !== "done") continue;
      L.action({ ts: closeOut, actorKind: "human", actorId: "usr_sam", command: offboarding.STEP_COMMAND[kind as keyof typeof offboarding.STEP_COMMAND],
        args: { case_id: caseId, step: kind }, summary: `${detail} for ${name(owen)}`, reversible: "no" });
    }
    // Every step finished closes the case and makes him inactive, as offboarding's finishStep does.
    const open = (await tx.select().from(offboardingSteps).where(eq(offboardingSteps.caseId, caseId))).filter((x) => x.status !== "done" && x.status !== "skipped");
    if (!open.length) {
      await tx.update(offboardingCases).set({ status: "complete", closedAt: closeOut }).where(eq(offboardingCases.id, caseId));
      await tx.update(workers).set({ status: "inactive", endDate: last }).where(eq(workers.id, owen.id));
    }
  }
  L.bump("offboarding_cases", 3);
  // Hires as actions.
  for (const w of ws.filter((x) => x.type === "employee" && x.startDate >= "2026-01-01")) {
    L.action({ ts: pt(addDays(w.startDate, -21), 10), actorKind: "human", actorId: "usr_sam", command: "people.create_worker", args: { worker_id: w.id }, summary: `Added ${name(w)} (${w.id}) as ${w.title}, starting ${w.startDate}`, reversible: "no" });
  }
}

/**
 * Everyone whose onboarding benefits selection is done made a choice, which the portal's benefits step records
 * (documents.submit_benefits): an election writes the enrollments, a waiver of every type writes only the signed
 * Benefits election record that names what was waived. The people the history gives no enrollment (base employees
 * whose paychecks carry no benefit deductions, and the interns and the seasonal technician, who were not enrolled)
 * waived, so each has that signed record, dated when the step was done.
 */
async function recordBenefitWaivers(L: Layer): Promise<void> {
  const { tx } = L;
  const enrolled = new Set((await tx.select({ w: benefitEnrollments.workerId }).from(benefitEnrollments)).map((r) => r.w));
  const elected = new Set((await tx.select({ w: documents.workerId }).from(documents).where(eq(documents.kind, "benefits_election"))).map((r) => r.w));
  const people = new Map((await tx.select().from(workers).where(eq(workers.companyId, CO))).map((w) => [w.id, w]));
  const steps = (await tx.select().from(onboardingTasks).where(and(eq(onboardingTasks.kind, "benefits_selection"), eq(onboardingTasks.status, "done")))).sort((a, b) => (a.workerId < b.workerId ? -1 : 1));
  for (const t of steps) {
    const w = people.get(t.workerId);
    if (!w || w.type !== "employee" || !t.doneAt || enrolled.has(w.id) || elected.has(w.id)) continue;
    const body = `Benefits election\nLarkspur Robotics\n${name(w)}\nWaived: medical, dental, vision and 401(k).\nSigned ${payroll.shortDay(t.doneAt.slice(0, 10), 0)}.`;
    await tx.insert(documents).values({ id: await newId(tx, "doc_"), companyId: CO, workerId: w.id, offerId: null, kind: "benefits_election", title: "Benefits election", status: "signed", bodyText: body,
      sha256: sha256Hex(body), createdAt: t.doneAt, sentAt: t.doneAt, signedAt: t.doneAt });
    L.bump("documents");
  }
}

/** offboarding.terminate opens a step with nothing to act on as skipped, with the reason as its detail: no one at Larkspur
 * has an SSO account, so every case's SSO step reads that way, from the day its case opened. */
async function skipSsoSteps(L: Layer): Promise<void> {
  const sso = new Set((await L.tx.select({ w: itAccounts.workerId }).from(itAccounts).where(eq(itAccounts.system, "sso"))).map((r) => r.w));
  for (const c of await L.tx.select().from(offboardingCases).where(eq(offboardingCases.companyId, CO))) {
    if (sso.has(c.workerId)) continue;
    await L.tx.update(offboardingSteps).set({ status: "skipped", detail: "No SSO account on file", doneAt: c.createdAt })
      .where(and(eq(offboardingSteps.caseId, c.id), eq(offboardingSteps.kind, "sso_deactivate")));
  }
}

// ---- contractor payouts and compliance history -------------------------------------------------------------------

function lastWeekday(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  let d = new Date(Date.UTC(y, m, 0, 12)).toISOString().slice(0, 10);
  while (!isWeekday(d)) d = addDays(d, -1);
  return d;
}
function plusBusinessDays(d: string, n: number): string { let x = d; let k = 0; while (k < n) { x = addDays(x, 1); if (isWeekday(x)) k++; } return x; }

async function seedMoneyAndCompliance(L: Layer, ws: W[]): Promise<void> {
  const { tx } = L;
  const fx: Record<string, string> = { EUR: "1.08", INR: "0.012", CAD: "0.73" };
  const rates = await tx.select().from(payRates);
  for (const w of ws.filter((x) => x.type === "contractor")) {
    const rate = rates.find((r) => r.workerId === w.id && r.kind === "contract_monthly");
    if (!rate) continue;
    // From the first month Weft holds pay history for (January, the imported runs), so no month shows contractors alone.
    let month = w.startDate.slice(0, 7) < "2026-01" ? "2026-01" : w.startDate.slice(0, 7);
    while (month <= "2026-09") {
      const day = lastWeekday(month);
      const usd = Math.round(Number(rate.amountCents) * Number(fx[w.currency] ?? "1"));
      const failed = w.id === "wrk_0050" && month === "2026-03";
      for (const attempt of failed ? ["failed", "retry"] : ["paid"]) {
        const id = await newId(tx, "cpy_");
        const rail = await newId(tx, "simr_");
        const sentDay = attempt === "retry" ? plusBusinessDays(day, 2) : day;
        const delivered = plusBusinessDays(sentDay, 2);
        const ok = attempt !== "failed";
        await tx.insert(contractorPayments).values({ id, workerId: w.id, amountMinor: rate.amountCents, currency: w.currency, fxRate: fx[w.currency] ?? "1", usdCents: usd, status: ok ? "paid" : "failed",
          scheduledFor: sentDay, railStatus: ok ? "delivered" : "returned", railRef: rail, sentAt: pt(sentDay, 6), deliveredAt: ok ? pt(delivered, 10) : null });
        await tx.insert(simRailTransfers).values({ id: rail, paymentId: id, amountMinor: rate.amountCents, currency: w.currency, status: ok ? "delivered" : "returned", sentAt: pt(sentDay, 6), deliverAt: pt(delivered, 7), deliveredAt: ok ? pt(delivered, 10) : null });
        L.bump("contractor_payments");
      }
      const [y, m] = month.split("-").map(Number) as [number, number];
      month = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
    }
  }
  const acct = new Map((await tx.select().from(taxAccounts)).map((a) => [`${a.agency}:${a.accountType}`, a.id]));
  // More agency notices across states and statuses, with their mail.
  const ntc: { agency: string; kind: string; form: string; title: string; at: string; status: string; body: string; resolution?: string; confirmation?: string }[] = [
    { agency: "tx_twc", kind: "rate_change", form: "C-1", title: "TWC 2026 tax rate notice", at: "2026-01-12T16:00:00.000Z", status: "resolved", body: "The 2026 Texas unemployment tax rate for Larkspur Robotics is unchanged.", resolution: "Rate confirmed unchanged; no update needed." },
    { agency: "irs", kind: "deposit_schedule_change", form: "CP 136", title: "IRS deposit schedule notice", at: "2025-11-17T16:00:00.000Z", status: "resolved", body: "Based on the lookback period your deposit schedule for 2026 is monthly.", resolution: "Deposit schedule confirmed as monthly; acknowledgement sent.", confirmation: "SIM-IRS-ACK-20251119" },
    { agency: "ca_edd", kind: "benefit_charge", form: "DE 428T", title: "EDD statement of benefit charges", at: "2026-09-21T16:00:00.000Z", status: "in_review", body: "A former employee's claim was charged to the reserve account. Review the charge within 60 days." },
  ];
  for (const n of ntc) {
    const id = await newId(tx, "ntc_");
    const acc = [...acct.entries()].find(([key]) => key.startsWith(`${n.agency}:`))?.[1] ?? null;
    await tx.insert(notices).values({ id, companyId: CO, agency: n.agency, kind: n.kind, formCode: n.form, title: n.title, receivedAt: n.at, respondBy: n.status === "in_review" ? "2026-11-20" : null,
      status: n.status, taxAccountId: acc, fileName: `${n.agency.toUpperCase()}_${n.form.replace(/\W/g, "")}.txt`, bodyText: n.body, extractedJson: null, draftsJson: "[]",
      resolutionJson: n.resolution ? JSON.stringify({ note: n.resolution }) : null, responseConfirmation: n.confirmation ?? null, source: "simulated" });
    await tx.insert(simAgencyMail).values({ id: await newId(tx, "simm_"), agency: n.agency, direction: "in", kind: "notice", body: n.body, relatedNoticeId: id, confirmation: null, credentialName: null, ts: n.at });
    if (n.confirmation) await tx.insert(simAgencyMail).values({ id: await newId(tx, "simm_"), agency: n.agency, direction: "out", kind: "notice_response", body: "Acknowledged.", relatedNoticeId: id, confirmation: n.confirmation, credentialName: null, ts: new Date(Date.parse(n.at) + 2 * 86_400_000).toISOString() });
    L.bump("notices");
  }
  // This year's IRS deposit schedule notice, as the agency simulator writes it (sim.deliver_notice): the lookback period
  // (Jul 1, 2025 to Jun 30, 2026) had more than $50,000 of employment tax, so Larkspur deposits on the semiweekly
  // schedule from Jan 1, 2027 (IRS Publication 15, section 11); 2026 stays monthly. The open tax specialist hand-off is
  // about this letter (escalateDepositNotice).
  const irsAccount = await tx.select().from(taxAccounts).where(eq(taxAccounts.agency, "irs")).then((r) => r[0] ?? null);
  const cp136 = renderScenarioAt("irs_deposit_schedule_change", CP136_AT);
  const cp136Id = await newId(tx, "ntc_");
  await tx.insert(notices).values({ id: cp136Id, companyId: CO, agency: cp136.agency, kind: cp136.kind, formCode: cp136.formCode, title: cp136.title, receivedAt: CP136_AT, respondBy: cp136.respondBy,
    status: "new", taxAccountId: irsAccount?.id ?? null, fileName: cp136.fileName, bodyText: cp136.bodyText, extractedJson: JSON.stringify({ ...cp136.extracted, taxAccountId: irsAccount?.id ?? null }),
    draftsJson: "[]", resolutionJson: null, responseConfirmation: null, source: "simulated" });
  await tx.insert(simAgencyMail).values({ id: await newId(tx, "simm_"), agency: cp136.agency, direction: "in", kind: "notice", body: cp136.bodyText, relatedNoticeId: cp136Id, confirmation: null, credentialName: null, ts: CP136_AT });
  L.bump("notices");
  // The 2023 registrations as completed simulator records, one per active account (Colorado stays for the tour): each
  // completed when the account was registered, with the number the account carries, and the account links to it.
  for (const a of (await tx.select().from(taxAccounts).where(eq(taxAccounts.companyId, CO))).filter((x) => x.status === "active" && x.registeredAt).sort((x, y) => (x.id < y.id ? -1 : 1))) {
    const id = await newId(tx, "sima_");
    await tx.insert(simRegistrations).values({ id, agency: a.agency, companyId: CO, accountType: a.accountType, requestJson: JSON.stringify({ legal_name: "Larkspur Robotics" }), status: "completed", completeAt: a.registeredAt!, accountNumber: a.accountNumber, fault: null });
    await tx.update(taxAccounts).set({ simApplicationId: id }).where(eq(taxAccounts.id, a.id));
    L.bump("sim_registrations");
  }
}

/** When the IRS deposit schedule notice for 2027 arrived (Mon Oct 19, 2026). */
const CP136_AT = pt("2026-10-19", 9);

/**
 * The open tax specialist hand-off is about the IRS deposit schedule notice: it names the notice as its subject with
 * the evidence pack handoffs.open builds (the notice, the IRS account, its filings, the parser extract), goes to the
 * tax specialist, and escalates the notice, as handoffs.open does for a notice subject.
 */
async function escalateDepositNotice(L: Layer): Promise<void> {
  const { tx } = L;
  const [n] = await tx.select().from(notices).where(and(eq(notices.companyId, CO), eq(notices.kind, "deposit_schedule_change"), eq(notices.receivedAt, CP136_AT)));
  if (!n) return;
  const [h] = (await tx.select().from(handoffCases).where(and(eq(handoffCases.companyId, CO), eq(handoffCases.kind, "tax_specialist"), eq(handoffCases.status, "open"))))
    .filter((x) => x.subjectRef === n.taxAccountId);
  if (!h) return;
  const fs = n.taxAccountId ? (await tx.select().from(filings).where(eq(filings.taxAccountId, n.taxAccountId))).sort((a, b) => (a.period < b.period ? -1 : 1)) : [];
  const evidence = [{ label: "notice", ref: n.id }, ...(n.taxAccountId ? [{ label: "tax account", ref: n.taxAccountId }] : []), ...fs.map((f) => ({ label: `filing ${f.form} ${f.period}`, ref: f.id })),
    { label: "parser extract", ref: `${n.id}#extract` }];
  await tx.update(handoffCases).set({ subjectRef: n.id, evidenceJson: JSON.stringify(evidence), assigneePrincipalId: "sim_tax_specialist" }).where(eq(handoffCases.id, h.id));
  await tx.update(notices).set({ status: "escalated", resolutionJson: JSON.stringify({ outcome: "escalated", reason_code: h.reason, reason: h.summary, specialist: "Tax specialist",
    specialist_principal: "sim_tax_specialist", escalated_at: h.createdAt, escalated_by: h.openedBy, previous_status: n.status, evidence, handoff_id: h.id }) }).where(eq(notices.id, n.id));
}

/**
 * The returns for the periods before Weft's first payday (the 2025 annual returns and the 2026 first and second
 * quarters): the previous provider ran those payrolls and filed them, and Weft holds them as accepted records imported
 * with the pay history, never as its own filings (compliance WEFT_FIRST_PAYDAY: those periods are not on Weft's
 * calendar). So no one at Larkspur prepared or filed them in Weft, and Weft sent the agencies nothing. Each carries the
 * due date the filing rules give it, the day the previous provider filed it and the agency's confirmation; a 2026
 * quarter also carries its return as the imported runs give it (tax.prepare_filing's own lines, run on the import). The
 * 2025 annual returns have no lines: the import holds 2026 only.
 */
async function seedFiledReturns(L: Layer): Promise<void> {
  const { tx } = L;
  const acct = new Map((await tx.select().from(taxAccounts)).map((a) => [`${a.agency}:${a.accountType}`, a.id]));
  const filed: [string, string, string, string][] = [
    ["irs:federal", "941", "2026-Q1", "2026-04-28"], ["irs:federal", "941", "2026-Q2", "2026-07-29"], ["irs:federal", "940", "2025", "2026-01-27"], ["irs:federal", "w2_w3", "2025", "2026-01-27"],
    ["ca_edd:combined", "ca_de9", "2026-Q1", "2026-04-29"], ["ca_edd:combined", "ca_de9c", "2026-Q1", "2026-04-29"], ["ca_edd:combined", "ca_de9", "2026-Q2", "2026-07-30"], ["ca_edd:combined", "ca_de9c", "2026-Q2", "2026-07-30"],
    ["ny_dtf:withholding", "ny_nys45", "2026-Q1", "2026-04-29"], ["ny_dtf:withholding", "ny_nys45", "2026-Q2", "2026-07-30"], ["tx_twc:unemployment", "tx_c3", "2026-Q1", "2026-04-28"], ["tx_twc:unemployment", "tx_c3", "2026-Q2", "2026-07-29"],
  ];
  let k = 0;
  for (const [a, form, period, day] of filed) {
    const taxAccountId = acct.get(a);
    if (!taxAccountId) continue;
    k += 1;
    const confirmation = `SIM-${form.replace(/^(ca|ny|tx)_/, "").toUpperCase()}-${period.replace("-", "")}-${String(4100 + k)}`;
    const id = await newId(tx, "fil_");
    await tx.insert(filings).values({ id, taxAccountId, form, period, status: "draft", filedAt: null, confirmation: null, dueOn: complianceRules.dueOn(form as never, period) });
    // The figures of the return as filed, from the imported runs paid in the quarter (the engine's preparation; no action:
    // nobody prepared it in Weft).
    if (period.startsWith("2026")) await L.exec<unknown>("tax.prepare_filing", { filing_id: id }, pt(day, 10), THEO);
    await tx.update(filings).set({ status: "accepted", filedAt: pt(day, 11), confirmation }).where(eq(filings.id, id));
    L.bump("filings");
  }
}

/**
 * The Oct 30 draft as the engine has it after this layer's history (the base world computed it before that history
 * existed): the claims approved on Oct 14 and 15 rode it when it was created (expenses.schedule on
 * payroll.draft_created), Owen Mercer's final pay dropped him (offboarding.final_pay refreshes open drafts), and the
 * leave approved for days in the period put its lines and flags on (time_off.decide refreshes open drafts).
 */
async function settleOpenDraft(L: Layer): Promise<void> {
  const { tx } = L;
  const [run] = await tx.select().from(payrollRuns).where(and(eq(payrollRuns.companyId, CO), eq(payrollRuns.status, "draft"), eq(payrollRuns.subtype, "regular"))).orderBy(asc(payrollRuns.payday));
  if (!run) return;
  // expenses.schedule as it ran on payroll.draft_created: the items approved by then, each attached as the engine
  // attaches one (a claim approved later went through expenses.decide, which attaches it itself).
  const waiting = (await tx.select().from(expenses).where(and(eq(expenses.companyId, CO), isNull(expenses.payrollRunId))))
    .filter((e) => (e.status === "approved" || e.status === "approved_taxable") && e.decidedAt !== null && e.decidedAt <= run.createdAt).sort((a, b) => (a.id < b.id ? -1 : 1));
  for (const e of waiting) await expenseRules.attachToDraft(tx, { newId: (p) => newId(tx, p), now: run.createdAt }, e);
  if (waiting.length) L.action({ ts: run.createdAt, actorKind: "system", actorId: "svc_events", command: "expenses.schedule", args: { payroll_run_id: run.id }, summary: `Scheduled ${waiting.length} approved expenses on ${run.id}`, reversible: "no" });
  const decided = (await tx.select().from(timeOffRequests).where(eq(timeOffRequests.companyId, CO)))
    .filter((r) => (r.status === "approved" || r.status === "taken") && r.decidedAt && r.startAt <= run.periodEnd && r.endAt >= run.periodStart).map((r) => r.decidedAt!).sort();
  const at = [run.updatedAt, ...decided].sort().at(-1)!;
  await payroll.previewRun(tx, { newId: (p) => newId(tx, p), now: at }, run.id);
}

// ---- memory -------------------------------------------------------------------------------------------------------

const MEMORY_DOCS: { path: string; day: string; id: string; type: string; links: string[]; body: string; message: string }[] = [
  { path: "workstreams/q4-open-enrollment.md", day: "2026-10-05", id: "ws-q4-open-enrollment", type: "workstream", links: ["entities/people/wrk_0025"], message: "workstream: Q4 open enrollment",
    body: "# Q4 open enrollment\n\nOwner [[entities/people/wrk_0025|Sam Okafor]]. The 2027 window is open; stragglers get a nudge once the carrier rates are final.\n" },
  { path: "workstreams/co-expansion.md", day: "2026-10-20", id: "ws-co-expansion", type: "workstream", links: ["entities/people/wrk_0004", "entities/people/wrk_0001"], message: "workstream: Colorado expansion",
    body: "# Colorado expansion\n\nThe offer to the first Colorado hire, Noor Castellanos, is out and not accepted yet; she would start Nov 2 under [[entities/people/wrk_0004|Imani Ferreira]]. Withholding and unemployment registrations are still to do. Sponsor [[entities/people/wrk_0001|Nitish C]].\n" },
  // The guided tour opens the SUI rate notice procedure; this thread links it, so its Backlinks are not empty.
  { path: "workstreams/2026-agency-notices.md", day: "2026-09-25", id: "ws-2026-agency-notices", type: "workstream", links: ["knowledge/procedures/state-sui-rate-notice.md", "entities/agencies/ca_edd-combined.md"], message: "workstream: 2026 agency notices",
    body: "# 2026 agency notices\n\nIn February, New York's unemployment rate notice went through [[knowledge/procedures/state-sui-rate-notice|the state SUI rate notice procedure]]: the rate change waited for Nitish's approval. The Texas rate notice confirmed an unchanged rate. The [[entities/agencies/ca_edd-combined|EDD]] statement of benefit charges is still in review.\n" },
  { path: "workstreams/october-expenses.md", day: "2026-10-23", id: "ws-october-expenses", type: "workstream", links: ["knowledge/facts/expense-policy.md", "entities/people/wrk_0001"], message: "workstream: October expenses",
    body: "# October expenses\n\nEight claims wait for a decision. Each one is checked against [[knowledge/facts/expense-policy|the expense policy]] when it is submitted; the Expense review routine, which drafts a decision per claim, stays off until [[entities/people/wrk_0001|Nitish C]] turns it on.\n" },
  { path: "timeline/monthly/2026-08.md", day: "2026-09-01", id: "timeline-2026-08", type: "timeline_monthly", links: [], message: "digest: monthly 2026-08", body: "# August 2026\n\n- Two semi-monthly payrolls ran on the previous provider.\n" },
  { path: "timeline/monthly/2026-09.md", day: "2026-10-01", id: "timeline-2026-09", type: "timeline_monthly", links: ["workstreams/october-payroll.md"], message: "digest: monthly 2026-09", body: "# September 2026\n\n- First two payrolls run in Weft (Sep 15 and Sep 30), approved by Theo.\n- Q3 deposits made on schedule.\n" },
  { path: "timeline/weekly/2026-W42.md", day: "2026-10-19", id: "timeline-2026-W42", type: "timeline_weekly", links: ["workstreams/co-expansion.md"], message: "digest: weekly 2026-W42", body: "# Week of Oct 12\n\n- Oct 15 payroll settled.\n- Jonah Pell gave notice; last day Nov 13.\n- Colorado plan moved forward ([[workstreams/co-expansion]]).\n" },
  { path: "timeline/daily/2026-10-23.md", day: "2026-10-23", id: "timeline-2026-10-23", type: "timeline_daily", links: [], message: "digest: daily 2026-10-23", body: "# Fri Oct 23\n\n- Owen Mercer's last day.\n" },
];

const cents = (c: number) => `$${(c / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;
const longDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/**
 * Two knowledge notes the team keeps, written from the world's own rows so they agree with every screen: the expense
 * policy (the stored policy version and the published rates it applies) and the payroll tax calendar (the filing and
 * deposit rows of the compliance calendar from the seed week on). The agent reads them with memory.search and cites them.
 */
async function knowledgeDocs(db: SeedContext["db"]): Promise<typeof MEMORY_DOCS> {
  const [pol] = await db.select().from(expensePolicies).where(eq(expensePolicies.companyId, CO)).orderBy(asc(expensePolicies.version));
  const out: typeof MEMORY_DOCS = [];
  if (pol) {
    const r = JSON.parse(pol.rulesJson) as Record<string, number>;
    const [m1, m2] = EXPENSE_RATES.mileageCentsPerMileX10;
    const [l1, l2] = EXPENSE_RATES.lodgingCents;
    const day = (d: string) => payroll.shortDay(d, 0);
    const on = pol.effectiveFrom;
    const src = (what: string) => `(${on}, src: ${what})`;
    const company = `Larkspur expense policy v${pol.version}`;
    out.push({ path: "knowledge/facts/expense-policy.md", day: on, id: "fact-expense-policy", type: "fact", links: ["entities/company/cmp_larkspur.md"], message: `fact: expense policy v${pol.version}`,
      body: [`# Expense policy (version ${pol.version}, effective ${day(on)})`, "",
        "What Weft checks on every claim before a person decides it. Policy limits are the company's; rates come from the IRS and GSA.", "",
        `- Receipts: lodging always needs one, and so does any other expense of ${cents(r.receiptRequiredAtCents!)} or more ${src("IRS Publication 463, chapter 5")}`,
        `- Client and team meals: up to ${cents(r.mealsPerPersonCents!)} per person, counting everyone at the table; list the attendees and the business purpose ${src(company)}`,
        `- Hotel stays: up to the standard night rate, ${cents(l1!.cents)} a night through ${day(l1!.to)} and ${cents(l2!.cents)} from ${day(l2!.from)} ${src("GSA per diem bulletin FTR 27-01")}`,
        `- Meals on a trip: ${cents(r.perDiemMealsCents!)} a day, ${cents(r.perDiemTravelDayCents!)} on the first and last day ${src("GSA per diem bulletin FTR 27-01")}`,
        `- Mileage: the IRS standard rate on the day of the drive, ${m1!.centsPerMileX10 / 10} cents a mile through ${day(m1!.to)} and ${m2!.centsPerMileX10 / 10} cents from ${day(m2!.from)} ${src("IRS standard mileage rates for 2026")}`,
        `- Software: up to ${cents(r.softwareMonthlyCents!)} a month per tool ${src(company)}`,
        `- Equipment over ${cents(r.equipmentPreApprovalCents!)} needs a pre-approval reference ${src(company)}`,
        `- Claims over ${cents(r.secondApproverOverCents!)} get a second reviewer after the approver ${src(company)}`,
        `- Submit within ${r.accountableWindowDays} days of the expense; later claims can only be declined or paid as taxable wages ${src("IRS Publication 15, section 5, accountable plans")}`,
        `- California employees are reimbursed for necessary business expenses even above a limit, and the approver decides whether the purchase was necessary ${src("California Labor Code 2802")}`, ""].join("\n") });
  }
  // The October payroll thread counts the draft's flagged paychecks as the Payroll screen shows them.
  const flagged = (await db.select({ g: paychecks.reviewGroup }).from(paychecks).where(eq(paychecks.payrollRunId, "pay_2026_10_30"))).filter((x) => x.g === "needs_review").length;
  const words = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
  out.push({ path: "workstreams/october-payroll.md", day: "2026-10-23", id: "ws-october-payroll", type: "workstream", links: ["entities/people/wrk_0002", "knowledge/preferences/agent/autonomy.md", "knowledge/facts/payroll-tax-calendar.md"], message: "workstream: October payroll",
    body: `# October payroll\n\nOct 15 settled. The Oct 30 draft has ${words[flagged] ?? flagged} flagged paycheck${flagged === 1 ? "" : "s"}; [[entities/people/wrk_0002|Theo Marsh]] approves by the Wednesday deadline. The agent proposes the submit and waits, as [[knowledge/preferences/agent/autonomy|the autonomy preference]] asks. The Q3 returns and the October federal deposit follow on [[knowledge/facts/payroll-tax-calendar|the payroll tax calendar]].\n` });
  const rows = (await db.select().from(complianceItems).where(eq(complianceItems.companyId, CO)).orderBy(asc(complianceItems.dueOn), asc(complianceItems.id)))
    .filter((x) => (x.kind === "filing" || x.kind === "deposit") && x.dueOn >= "2026-10-19" && x.dueOn <= "2027-02-28");
  if (rows.length) {
    const byDay = new Map<string, string[]>();
    for (const x of rows) byDay.set(x.dueOn, [...(byDay.get(x.dueOn) ?? []), x.title]);
    // The deposit schedule as the IRS notices state it: monthly for 2026, semiweekly from the date the 2027 notice gives.
    const [cp136] = (await db.select().from(notices).where(and(eq(notices.companyId, CO), eq(notices.kind, "deposit_schedule_change"))).orderBy(asc(notices.receivedAt))).slice(-1);
    const next = cp136 ? (JSON.parse(cp136.extractedJson ?? "{}") as { period?: string; effectiveFrom?: string }) : {};
    const schedule = next.period && next.effectiveFrom
      ? `Federal deposits are on the monthly schedule for 2026. The IRS notice of ${longDay(cp136!.receivedAt.slice(0, 10))} moves them to the ${next.period} schedule from ${longDay(next.effectiveFrom)}: the lookback period, Jul 1, 2025 to Jun 30, 2026, had more than $50,000 of employment tax (IRS Publication 15, section 11).`
      : "Federal deposits are on the monthly schedule for 2026, per the IRS lookback notice.";
    out.push({ path: "knowledge/facts/payroll-tax-calendar.md", day: "2026-10-19", id: "fact-payroll-tax-calendar", type: "fact", links: ["entities/agencies/irs-federal.md", "entities/agencies/ca_edd-combined.md"], message: "fact: payroll tax calendar",
      body: ["# Payroll tax calendar", "", `The filings and federal deposits due from the week of Oct 19, 2026, copied from the compliance calendar in Weft (Taxes & Compliance). ${schedule}`, "",
        ...[...byDay].map(([d, titles]) => `- ${longDay(d)}: ${titles.join("; ")} (2026-10-19, src: Weft compliance calendar)`), ""].join("\n") });
  }
  return out;
}

async function seedMemory(ctx: SeedContext, tail: FlushedAction[]): Promise<number> {
  type Doc = { frontmatter: Record<string, unknown>; body: string };
  const mem = ctx.executor.memory as unknown as { root?: () => string | null; read: (path: string) => Promise<Doc | null>; write: (w: unknown) => Promise<unknown>; appendTimeline: (b: unknown) => Promise<unknown> };
  if (typeof mem.root === "function" && !mem.root()) return 0;
  let commits = 0;
  const docs = [...await knowledgeDocs(ctx.db), ...MEMORY_DOCS].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  for (const d of docs) {
    await ctx.clock.set(pt(d.day, 9), 0);
    try {
      await mem.write({ path: d.path, frontmatter: { id: d.id, type: d.type, aliases: [], links: d.links, sources: ["seed"], status: null, updated: d.day, taintedBy: null },
        body: d.body, message: d.message, author: { name: d.message.startsWith("digest") ? "svc_digest" : "Weft agent", email: "agent@weft.example" } });
      commits += 1;
    } catch { /* a memory guard refused the file: skip it rather than fail the seed */ }
  }
  // A planted action the log now numbers in time order: its timeline bullet cites the new seq.
  for (const a of tail.filter((x) => x.planted !== null && x.planted !== x.seq)) {
    const path = `timeline/raw/${a.ts.slice(0, 10)}.md`;
    const doc = await mem.read(path).catch(() => null);
    const from = `(src: action:${a.planted})`;
    if (!doc || !doc.body.includes(from)) continue;
    await ctx.clock.set(a.ts, 0);
    try {
      await mem.write({ path, frontmatter: doc.frontmatter, body: doc.body.split(from).join(`(src: action:${a.seq})`), message: `timeline: action ${a.planted} is ${a.seq} in time order`,
        author: { name: "svc_digest", email: "agent@weft.example" } });
      commits += 1;
    } catch { /* a memory guard refused the file: skip it rather than fail the seed */ }
  }
  commits += await seedPeopleDossiers(ctx, mem);
  // The raw timeline bullets for the most recent actions; the last one carries the chain head so git does not lag. A
  // planted action already has its bullet.
  for (const a of tail.slice(-25)) {
    if (a.planted !== null && a !== tail.at(-1)) continue;
    await mem.appendTimeline({ at: a.ts, command: a.command, text: a.summary, importance: 1, source: `action:${a.seq}`, chainHead: { seq: a.seq, hash: a.hash } });
    commits += 1;
  }
  return commits;
}

/**
 * The people dossiers (entities/people/<worker>.md) as the final rows read: the memory was initialised from the base
 * rows, before this layer offboarded Owen Mercer and Jonah Pell and added its leavers and hires. Same facts and shape
 * as the initial dossiers (executor memory seed-content), with the end date once there is one; unchanged ones stay.
 */
async function seedPeopleDossiers(ctx: SeedContext, mem: { read: (path: string) => Promise<{ body: string } | null>; write: (w: unknown) => Promise<unknown> }): Promise<number> {
  const day = SEED_TIME.slice(0, 10);
  await ctx.clock.set(SEED_TIME, 0);
  let commits = 0;
  for (const w of await ctx.db.select().from(workers).where(eq(workers.companyId, CO)).orderBy(asc(workers.id))) {
    const fact = (text: string) => `- ${text} (${day}, src: seed)`;
    const body = [`# ${w.firstName} ${w.lastName}`, "", fact(`Title ${w.title}`), fact(`Status ${w.status}`), fact(`Work state ${w.workState ?? "none"}`), fact(`Start date ${w.startDate}`),
      ...(w.endDate ? [fact(`End date ${w.endDate}`)] : []), ""].join("\n");
    const path = `entities/people/${w.id}.md`;
    const have = await mem.read(path).catch(() => null);
    if (have && have.body.trim() === body.trim()) continue;
    try {
      await mem.write({ path, frontmatter: { id: w.id, type: "person", aliases: [`${w.firstName} ${w.lastName}`], links: [], sources: ["seed"], status: null, updated: day, taintedBy: null },
        body, message: `dossier: ${w.firstName} ${w.lastName}`, author: { name: "svc_digest", email: "agent@weft.example" } });
      commits += 1;
    } catch { /* a memory guard refused the file: skip it rather than fail the seed */ }
  }
  return commits;
}

// ---- entry point --------------------------------------------------------------------------------------------------

export interface RichOptions {
  /** Replay the recorded showcase runs (./showcase.ts) as the last step. On by default; the recorder turns it off to
   * build the world the runs are recorded on. A missing fixture file leaves the world without them. */
  showcase?: boolean;
  /** Another fixture file than the committed one (the recorder checks a new recording with it). */
  showcaseFixture?: string;
}

export async function seedRichProfile(ctx: SeedContext, opts: RichOptions = {}): Promise<RichSummary> {
  let L!: Layer;
  let tail: Awaited<ReturnType<Layer["flushActions"]>> = [];
  const fixture = opts.showcase === false ? null : readShowcaseFixture(opts.showcaseFixture);
  const blobMode = seedBlobMode(ctx.executor);
  await withWriteLock(() => ctx.db.transaction(async (tx) => {
    L = new Layer(tx, createSimulators({ db: tx, clock: ctx.clock }), ctx.clock);
    const ws = await tx.select().from(workers).orderBy(asc(workers.id));
    await seedHistory(L);
    await seedTimeOffHistory(L, ws);
    await seedDecidedProposals(L, ws);
    await seedPeopleRecords(L, ws);
    await seedMoneyAndCompliance(L, ws);
    const api: MotionApi = {
      tx, dataDir: ctx.dataDir, blobMode, bump: (t, n) => L.bump(t, n), chat: (c, a, t, ts) => L.chat(c, a, t, ts),
      proposal: (p) => L.proposal(p as Parameters<Layer["proposal"]>[0]), preview: (c, a) => L.preview(c, a), action: (a) => L.action(a as unknown as PendingAction),
    };
    await seedRichMotion(api, ws);
    await seedTurnover({ tx, bump: (t, n) => L.bump(t, n), action: (a) => L.action(a as unknown as PendingAction) });
    await skipSsoSteps(L);
    await recordBenefitWaivers(L);
    await seedImportedPayHistory(tx, (t, n) => L.bump(t, n));
    await terminateLeaverEnrollments(tx);
    await seedReconciliation(api);
    await seedFiledReturns(L);
    await escalateDepositNotice(L);
    await settleOpenDraft(L);
    await seedLifeEventHistory(L);
    await seedOpenEnrollmentHistory(L);
    await numberRichEmployees(L);
    await dateBaseRecords(L);
    tail = await L.flushActions();
    if (fixture) {
      for (const [t, n] of Object.entries(await applyShowcaseRows(tx, fixture))) L.bump(`showcase.${t}`, n);
      L.bump("showcase.run_files", await applyShowcaseFiles({ tx, dataDir: ctx.dataDir, mode: blobMode }, fixture));
    }
  }));
  const commits = await seedMemory(ctx, tail);
  L.bump("memory_commits", commits);
  if (fixture) L.bump("showcase.memory_commits", await applyShowcaseMemory({ clock: ctx.clock, memory: ctx.executor.memory }, fixture));
  return L.counts;
}
