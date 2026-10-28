// payroll.* commands. Owner: t1-payroll. Append WeftCommand definitions to this array; commands/index.ts concatenates it.
// Refusals are thrown as `Refused(code, message)` (contracts/errors.ts); the executor maps them to ToolOutcome refusals
// with this registry entry's errorHints. Money in results is *_cents plus *_display.
import { and, count, eq, inArray, max } from "drizzle-orm";
import { z } from "zod";
import { formatCents, NotFound, Refused, type ExecContext, type Flag, type Preview } from "@weft/contracts";
import { actions, benefitPlans, paychecks, payrollRuns, principals, proposals, ytdLedger, type DbTx } from "@weft/db";
import type { CommandDeps, WeftCommand } from "../shared/deps";
import {
  concisePayrollRun, createDraft, getRun, groundExplanation, joinExplanations, listRuns, markFailed, markProcessed, MAX_EXPLANATION_CHARS, paycheckDto, paycheckTrace, PayrollRefusal, previewRun,
  readAttempts, runSubjectHash, submitPreviewText, submitRun, templateExplanation, totalsFromDto, uncoveredFlags, workerNames, writeAttempts, writeRunSummary, type TotalsCents,
} from "../payroll/index";
import { createSpecialRun, offCycleLines, OffCycleRefusal, planSpecialRun, specialSettleAt, type OffCycleInput as OffCycleSpecInput } from "../payroll/offcycle";
import { computeTotals } from "../payroll/totals";
import { canonicalJson } from "../shared/canonical-json";
import { sha256Hex } from "../shared/hash";
import { ptDateTimeOf } from "../demo/define";

export const BANK_CREDENTIAL_REF = "vault:sim-bank-operating" as const;
export const PAYROLL_RUN_CEILING = "agent.payroll_run_cents";

const RunId = z.string().startsWith("pay_");
const ResponseFormat = z.enum(["concise", "detailed"]).optional();

const BLOCKED_HINT = {
  hint: "Some paychecks are blocked (for example no active bank account). Submit again with exclude_blocked true to pay everyone else; excluded workers stay listed on the run for follow-up.",
  example: { run_id: "pay_2026_10_30", exclude_blocked: true },
};
const RUN_HINT = { hint: "Use a run id from payroll.list_runs, such as the open draft.", example: { run_id: "pay_2026_10_30" } };

/** Maps lifecycle refusals to the executor's Refused error. */
async function domain<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (e) {
    if (e instanceof PayrollRefusal) throw new Refused(e.code, e.message, e.details);
    throw e;
  }
}

const totalsOut = (t: TotalsCents | null) => (t ? Object.fromEntries(Object.entries(t).map(([k, v]) => [k, { cents: v, display: formatCents(v) }])) : null);

async function blockedWorkers(tx: DbTx, runId: string): Promise<string[]> {
  return (await tx.select({ w: paychecks.workerId }).from(paychecks).where(and(eq(paychecks.payrollRunId, runId), eq(paychecks.status, "blocked")))).map((r) => r.w).sort();
}

const base = {
  namespace: "payroll" as const, domain: "payroll" as const, compactDescription: "", autoAllow: "never" as const, amountCents: null, ceilingKey: null,
  reversible: false as const, lease: null, sandbox: "hidden" as const, access: "all" as const, untrustedFields: [] as string[], afterPending: "run" as const,
  errorHints: {}, preview: null,
};

// ---------------------------------------------------------------- reads

/** Readable approver names for runs that were submitted: the principal's display name, or the id when it has none. */
async function approverNames(tx: DbTx, companyId: string, ids: readonly (string | null)[]): Promise<Map<string, string>> {
  const want = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  if (!want.length) return new Map();
  const rows = await tx.select({ id: principals.id, display: principals.display }).from(principals).where(and(eq(principals.companyId, companyId), inArray(principals.id, want)));
  return new Map(rows.map((r) => [r.id, r.display]));
}
/** Where a run was paid: imported history from the previous provider (approved there, so no Weft approver), or Weft. */
const runSource = (r: { taxDataVersion: string }) => (r.taxDataVersion === "imported" ? "imported" as const : "weft" as const);
/** approved_by (readable name), its principal id and approved_at; all null until the run is approved and submitted. */
function approvalOf(r: { approvedBy: string | null; approvedAt: string | null }, names: Map<string, string>) {
  return { approved_by: r.approvedBy ? (names.get(r.approvedBy) ?? r.approvedBy) : null, approved_by_id: r.approvedBy ?? null, approved_at: r.approvedAt ?? null };
}

const ListRunsInput = z.object({ status: z.enum(["draft", "processing", "processed", "failed"]).optional(), limit: z.number().int().optional(), response_format: ResponseFormat });
type ListRunsInput = z.infer<typeof ListRunsInput>;
export const listRunsCommand: WeftCommand<ListRunsInput> = {
  ...base, name: "payroll.list_runs", summary: "List pay runs",
  description: "Lists the newest pay runs (limit, default 25), oldest first, with status, period, payday, paycheck counts, review counts, total cost, source and, once submitted in Weft, who approved it (approved_by, approved_at). source imported: paid and approved on the previous provider, so approved_by is null. Call it to find a run id. Example: {\"status\": \"processed\"}.",
  compactDescription: "List pay runs with status, period, counts and total cost.",
  input: ListRunsInput, needs: "view", effect: "read", risk: () => "R0", approval: "never",
  tiers: { main: "executable", task: "executable" }, mcp: "read", sandbox: "read",
  async run(i, ctx, deps) {
    // The newest runs: a short limit keeps the open draft and the latest runs (it used to keep January's).
    const { rows, counts } = await listRuns(deps.tx, ctx.companyId, { limit: Math.min(Math.max(i.limit ?? 25, 1), 100), status: i.status ?? null, newest: true });
    const conds = [eq(payrollRuns.companyId, ctx.companyId), ...(i.status ? [eq(payrollRuns.status, i.status)] : [])];
    const [{ n: total } = { n: rows.length }] = await deps.tx.select({ n: count() }).from(payrollRuns).where(and(...conds));
    const names = await approverNames(deps.tx, ctx.companyId, rows.map((r) => r.approvedBy));
    const data = rows.map((r) => {
      const t = totalsFromDto(r.totalsJson);
      const s = r.anomalySummaryJson ? (JSON.parse(r.anomalySummaryJson) as { needsReview: number; ready: number }) : null;
      return {
        run_id: r.id, status: r.status, period: `${r.periodStart} to ${r.periodEnd}`, payday: r.payday, approval_deadline: r.approvalDeadline, approval_deadline_display: r.approvalDeadline ? ptDateTimeOf(r.approvalDeadline) : null, paychecks: counts.get(r.id) ?? 0, needs_review: s?.needsReview ?? 0, ready: s?.ready ?? 0,
        total_cost_cents: t?.totalCost ?? 0, total_cost_display: formatCents(t?.totalCost ?? 0), source: runSource(r), ...approvalOf(r, names),
      };
    });
    const imported = data.filter((r) => r.source === "imported").length;
    const more = total > data.length ? { more: true, more_note: `The newest ${data.length} of ${total} runs; pass a larger limit (up to 100) for older ones` } : {};
    const importedNote = imported ? { imported_note: `${imported} imported runs were paid and approved on the previous provider before Weft; Weft has no approver for them` } : {};
    return { data: { total, count: data.length, runs: data, ...more, ...importedNote }, summary: `${data.length} pay runs${total > data.length ? ` (newest ${data.length} of ${total})` : ""}` };
  },
};

const GetRunInput = z.object({ run_id: RunId, response_format: ResponseFormat, flagged_only: z.boolean().optional(), worker_id: z.string().startsWith("wrk_").optional(), state: z.string().length(2).optional() });
type GetRunInput = z.infer<typeof GetRunInput>;
export const getRunCommand: WeftCommand<GetRunInput> = {
  ...base, name: "payroll.get_run", summary: "Read one pay run",
  description: "Reads a pay run: totals, counts by section, who approved it and when (approved_by, approved_at; null before submit) and every flagged paycheck with its flag evidence (before and after cents; for GROSS_CHANGE the pay rate id, action seq and result id). Filters: flagged_only, worker_id, state. Example: {\"run_id\": \"pay_2026_09_30\"}.",
  compactDescription: "Read a pay run: totals, counts and flagged paychecks with evidence.",
  input: GetRunInput, needs: "view", effect: "read", risk: () => "R0", approval: "never",
  tiers: { main: "executable", task: "executable" }, mcp: "read", sandbox: "read", errorHints: { UNKNOWN_REFERENCE: RUN_HINT },
  async run(i, ctx, deps) {
    const run = await getRun(deps.tx, i.run_id);
    const view = await concisePayrollRun(deps.tx, run, { flaggedOnly: i.flagged_only, workerId: i.worker_id, state: i.state, detailed: i.response_format === "detailed" });
    const data = { ...view, source: runSource(run), ...approvalOf(run, await approverNames(deps.tx, ctx.companyId, [run.approvedBy])) };
    return { data, summary: `${run.id} (${run.status}): ${data.counts.paychecks} paychecks, ${data.counts.needs_review} need review, ${data.counts.blocked} blocked` };
  },
};

// The paycheck drawer's read (GET /v1/paychecks/:id, payroll view): every earning, deduction, benefit (with the
// company's share), tax line and flag of one paycheck, the recomputed tax trace, and the worker's year to date by code
// through this payday, so "why did Priya's net go up on Oct 15" is answered from her lines (the Social Security wage base).
const PaycheckInput = z.object({ paycheck_id: z.string().startsWith("pyc_").optional(), run_id: RunId.optional(), worker_id: z.string().startsWith("wrk_").optional() });
type PaycheckInput = z.infer<typeof PaycheckInput>;
const PAYCHECK_HINT = { hint: "Pass paycheck_id from payroll.get_run, or run_id and worker_id.", example: { run_id: "pay_2026_10_15", worker_id: "wrk_0003" } };
/** At most this many trace lines; the rest are counted. */
export const PAYCHECK_TRACE_LINES = 40;
/** `<name>_cents` and `<name>_display` for one amount, as every payroll read prints money. */
const money = <N extends string>(name: N, cents: number) => ({ [`${name}_cents`]: cents, [`${name}_display`]: formatCents(cents) }) as Record<`${N}_cents`, number> & Record<`${N}_display`, string>;
export const getPaycheckCommand: WeftCommand<PaycheckInput> = {
  ...base, name: "payroll.get_paycheck", summary: "Read one paycheck's lines and the worker's YTD",
  description: "Reads one paycheck (paycheck_id, or run_id and worker_id) as the paycheck screen shows it: earnings, pre-tax and other deductions, benefits with the employee and company share, every tax line with taxable wages and rate, flags, the recomputed tax trace, and the worker's year to date by code through that payday. Example: {\"run_id\": \"pay_2026_10_15\", \"worker_id\": \"wrk_0003\"}.",
  compactDescription: "Read one paycheck's earnings, deductions, benefits, taxes, trace and YTD.",
  input: PaycheckInput, needs: "view", effect: "read", risk: () => "R0", approval: "never",
  tiers: { main: "executable", task: "executable" }, mcp: "read", sandbox: "read", errorHints: { UNKNOWN_REFERENCE: PAYCHECK_HINT, INVALID_INPUT: PAYCHECK_HINT },
  async run(i, ctx, deps) {
    const tx = deps.tx;
    if (!i.paycheck_id && !(i.run_id && i.worker_id)) throw new Refused("INVALID_INPUT", "Pass paycheck_id, or run_id and worker_id");
    const [p] = i.paycheck_id
      ? await tx.select().from(paychecks).where(eq(paychecks.id, i.paycheck_id)).limit(1)
      : await tx.select().from(paychecks).where(and(eq(paychecks.payrollRunId, i.run_id!), eq(paychecks.workerId, i.worker_id!))).limit(1);
    const [run] = p ? await tx.select().from(payrollRuns).where(eq(payrollRuns.id, p.payrollRunId)).limit(1) : [];
    if (!p || !run || run.companyId !== ctx.companyId) throw new NotFound(i.paycheck_id ? `No paycheck ${i.paycheck_id}` : `No paycheck for ${i.worker_id} on ${i.run_id}`);
    const names = await workerNames(tx, [p.workerId]);
    const dto = paycheckDto(p, names.get(p.workerId)?.name ?? p.workerId);
    const plans = new Map((await tx.select({ id: benefitPlans.id, name: benefitPlans.name }).from(benefitPlans).where(eq(benefitPlans.companyId, ctx.companyId))).map((x) => [x.id, x.name]));
    const trace = await paycheckTrace(tx, p);
    // Year to date through this payday: the imported opening balance and every run paid by then (a draft has no rows yet).
    const year = Number(run.payday.slice(0, 4));
    const later = new Set((await tx.select({ id: payrollRuns.id, payday: payrollRuns.payday }).from(payrollRuns).where(eq(payrollRuns.companyId, ctx.companyId))).filter((r) => r.payday > run.payday).map((r) => `payroll:${r.id}`));
    const ledger = (await tx.select().from(ytdLedger).where(and(eq(ytdLedger.workerId, p.workerId), eq(ytdLedger.year, year)))).filter((r) => !later.has(r.source));
    const byCode = new Map<string, number>();
    for (const r of ledger) byCode.set(r.code, (byCode.get(r.code) ?? 0) + r.amountCents);
    const paycheck = {
      paycheck_id: p.id, run_id: run.id, run_status: run.status, payday: run.payday, period: `${run.periodStart} to ${run.periodEnd}`,
      worker: `${dto.workerName} (${p.workerId})`, state: names.get(p.workerId)?.state ?? null, status: p.status, review_group: p.reviewGroup, hours_x100: p.hoursX100,
      ...money("gross", p.grossCents), ...money("net", p.netCents), ...money("employee_taxes", dto.employeeTaxes.amount), ...money("company_taxes", dto.companyTaxes.amount),
      ...money("company_benefits", dto.companyBenefits.amount), ...money("reimbursements", p.reimbursementsCents),
      earnings: dto.earnings.map((e) => ({ type: e.type, hours_x100: e.hoursX100, ...money("amount", e.amountCents) })),
      deductions: dto.deductions.map((d) => ({ code: d.code, pretax: d.pretax, ...money("amount", d.amountCents) })),
      benefits: dto.benefits.map((b) => ({ plan_id: b.planId, plan: plans.get(b.planId) ?? b.planId, ...money("employee", b.employeeCents), ...money("employer", b.employerCents) })),
      taxes: dto.taxes.map((t) => ({ code: t.code, jurisdiction: t.jurisdiction, payer: t.payer, ...money("taxable_wages", t.taxableWagesCents), rate: t.rate, ...money("amount", t.amountCents) })),
      flags: dto.flags.map((f) => ({ rule: f.rule, severity: f.severity, message: f.message })), explanation: p.explanation, explanation_source: p.explanationSource,
    };
    const data = {
      paycheck, trace: trace.slice(0, PAYCHECK_TRACE_LINES), ...(trace.length > PAYCHECK_TRACE_LINES ? { trace_note: `First ${PAYCHECK_TRACE_LINES} of ${trace.length} trace lines` } : {}),
      ytd: {
        year, through_payday: run.payday, includes_this_paycheck: ledger.some((r) => r.source === `payroll:${run.id}`),
        by_code: [...byCode].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([code, cents]) => ({ code, ...money("amount", cents) })),
      },
    };
    return { data, summary: `${paycheck.worker} on ${run.payday}: gross ${paycheck.gross_display}, net ${paycheck.net_display}` };
  },
};

// ---------------------------------------------------------------- drafts

const PreviewRunInput = z.object({ run_id: RunId });
type PreviewRunInput = z.infer<typeof PreviewRunInput>;
export const previewRunCommand: WeftCommand<PreviewRunInput> = {
  ...base, name: "payroll.preview_run", summary: "Recompute a draft pay run",
  description: "Recomputes a draft from current HR, benefits and tax data (for example after a rate change) and reports which paychecks changed. Drafts only. Example: {\"run_id\": \"pay_2026_09_30\"}.",
  compactDescription: "Recompute a draft pay run and report changed paychecks.",
  input: PreviewRunInput, needs: "edit", effect: "draft", risk: () => "R1", approval: "never", afterPending: "skip",
  tiers: { main: "executable", task: "executable" }, mcp: "read", errorHints: { UNKNOWN_REFERENCE: RUN_HINT },
  async run(i, ctx, deps) {
    const before = new Map((await deps.tx.select().from(paychecks).where(eq(paychecks.payrollRunId, i.run_id))).map((p) => [p.workerId, p]));
    const run = await domain(() => previewRun(deps.tx, { newId: deps.newId, now: ctx.now }, i.run_id));
    const after = await deps.tx.select().from(paychecks).where(eq(paychecks.payrollRunId, i.run_id));
    const employer = (json: string) => (JSON.parse(json) as { payer: string; amount_cents: number }[]).filter((x) => x.payer === "employer").reduce((s, x) => s + x.amount_cents, 0);
    // A paycheck changed when any amount changed (a rate on a line whose taxable wages are 0 is not a change).
    const amounts = (json: string) => (JSON.parse(json) as { code: string; jurisdiction: string; payer: string; amount_cents: number }[]).map((x) => `${x.jurisdiction}:${x.code}:${x.payer}:${x.amount_cents}`).sort().join("|");
    const changes = after.filter((p) => { const b = before.get(p.workerId); return !b || b.netCents !== p.netCents || b.grossCents !== p.grossCents || amounts(b.taxesJson) !== amounts(p.taxesJson); })
      .sort((a, b) => (a.workerId < b.workerId ? -1 : 1))
      .map((p) => { const b = before.get(p.workerId); const eb = b ? employer(b.taxesJson) : 0; const ea = employer(p.taxesJson); return { paycheck_id: p.id, worker_id: p.workerId, net_before_cents: b?.netCents ?? null, net_after_cents: p.netCents, employer_taxes_before_cents: b ? eb : null, employer_taxes_after_cents: ea, employer_taxes_before_display: b ? formatCents(eb) : null, employer_taxes_after_display: formatCents(ea) }; });
    const t = totalsFromDto(run.totalsJson);
    return { data: { run_id: run.id, status: run.status, changed: changes.length, unchanged: after.length - changes.length, changes, totals: totalsOut(t) }, summary: `Recomputed ${run.id}: ${changes.length} paychecks changed` };
  },
};

const CreateDraftInput = z.object({ pay_schedule_id: z.string().startsWith("ps_"), period_end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });
type CreateDraftInput = z.infer<typeof CreateDraftInput>;
export const createDraftCommand: WeftCommand<CreateDraftInput> = {
  ...base, name: "payroll.create_draft", summary: "Create a draft pay run",
  description: "Creates the draft for a semi-monthly period ending on the 15th or the month end, even while another draft is open; it is compared with the last processed run. Example: {\"pay_schedule_id\": \"ps_us_semimonthly\", \"period_end\": \"2026-11-15\"}.",
  compactDescription: "Create a draft pay run for a period end.",
  input: CreateDraftInput, needs: "edit", effect: "draft", risk: () => "R1", approval: "never",
  tiers: { main: "executable", task: "unavailable" }, mcp: "read",
  errorHints: { DOMAIN_UNSUPPORTED_SCHEDULE: { hint: "Use the US semi-monthly schedule.", example: { pay_schedule_id: "ps_us_semimonthly", period_end: "2026-11-15" } } },
  async run(i, ctx, deps) {
    const run = await domain(async () => {
      try { return await createDraft(deps.tx, { newId: deps.newId, now: ctx.now }, { companyId: ctx.companyId, payScheduleId: i.pay_schedule_id, periodEnd: i.period_end }); } catch (e) {
        if (e instanceof Error && /not a semi-monthly period end/.test(e.message)) throw new Refused("INVALID_INPUT", e.message);
        if (e instanceof Error && e.name === "Conflict") throw new Refused("DOMAIN_DRAFT_EXISTS", e.message);
        throw e;
      }
    });
    const s = JSON.parse(run.anomalySummaryJson ?? "{}") as { needsReview?: number; ready?: number };
    const n = (await deps.tx.select({ id: paychecks.id }).from(paychecks).where(eq(paychecks.payrollRunId, run.id))).length;
    return {
      data: { run_id: run.id, status: run.status, period: `${run.periodStart} to ${run.periodEnd}`, payday: run.payday, previous_run_id: run.previousRunId, paychecks: n, needs_review: s.needsReview ?? 0, ready: s.ready ?? 0 },
      summary: `Created draft ${run.id} (${run.periodStart} to ${run.periodEnd}) with ${n} paychecks`,
      events: [{ type: "payroll.draft_created", subjectRef: run.id, payload: { payroll_run_id: run.id } }],
    };
  },
};

// ---------------------------------------------------------------- explanations

const ExplainInput = z.object({
  run_id: RunId,
  items: z.array(z.object({
    paycheck_id: z.string().startsWith("pyc_").describe("One item per paycheck: its explanation covers every one of its flags"),
    explanation: z.string().max(MAX_EXPLANATION_CHARS).optional(),
  })).min(1).max(60),
});
type ExplainInput = z.infer<typeof ExplainInput>;
type ExplainItemResult = { paycheck_id: string; status: "saved" | "refused"; source: "agent" | "template" | null; code: string | null; offending: string[]; explanation: string | null; merged_items?: number; uncovered_flags?: string[]; hint?: string };

/**
 * The call's items by paycheck, in first-seen order. A paycheck named more than once (one item per flag) becomes one
 * explanation: its texts joined in the order given, so a later item never overwrites an earlier one.
 */
function itemsByPaycheck(items: ExplainInput["items"]): { paycheck_id: string; texts: string[]; count: number }[] {
  const out = new Map<string, { paycheck_id: string; texts: string[]; count: number }>();
  for (const it of items) {
    const g = out.get(it.paycheck_id) ?? { paycheck_id: it.paycheck_id, texts: [], count: 0 };
    g.count += 1;
    const t = it.explanation?.trim();
    if (t) g.texts.push(t);
    out.set(it.paycheck_id, g);
  }
  return [...out.values()];
}

export const explainFlagsCommand: WeftCommand<ExplainInput> = {
  ...base, name: "payroll.explain_flags", summary: "Save explanations for flagged paychecks",
  description: "One item per flagged paycheck, never one per flag: its text covers all of that paycheck's flags, one line each, from its evidence only (repeated paycheck_ids are joined). Ungrounded numbers: UNGROUNDED, then the template after one repair. Omit explanation for the template. saved counts paychecks. Example: {\"run_id\": \"pay_2026_09_30\", \"items\": [{\"paycheck_id\": \"pyc_0150\", \"explanation\": \"...\"}]}.",
  compactDescription: "Save grounded explanations for flagged paychecks (batch, one item per paycheck covering all its flags).",
  input: ExplainInput, needs: "edit", effect: "draft", risk: () => "R1", approval: "never",
  tiers: { main: "executable", task: "executable" }, mcp: "hidden",
  errorHints: { UNGROUNDED: { hint: "Use only numbers from that paycheck's flag evidence (cents as dollars, percents, dates, hours).", example: { run_id: "pay_2026_10_30", items: [{ paycheck_id: "pyc_0150", explanation: "Gross pay changed 18.0% from $5,000.00 to $5,900.00 after the raise took effect 2026-10-16." }] } } },
  async run(i, ctx, deps) {
    const run = await getRun(deps.tx, i.run_id);
    const rows = await deps.tx.select().from(paychecks).where(eq(paychecks.payrollRunId, run.id));
    const byId = new Map(rows.map((p) => [p.id, p]));
    const attempts = await readAttempts(deps.tx, run.id);
    const results: ExplainItemResult[] = [];
    for (const group of itemsByPaycheck(i.items)) {
      const merged = group.count > 1 ? { merged_items: group.count } : {};
      const p = byId.get(group.paycheck_id);
      if (!p) { results.push({ paycheck_id: group.paycheck_id, status: "refused", source: null, code: "UNKNOWN_REFERENCE", offending: [], explanation: null, ...merged }); continue; }
      const flags = JSON.parse(p.flagsJson) as Flag[];
      if (!flags.length) { results.push({ paycheck_id: p.id, status: "refused", source: null, code: "DOMAIN_NOT_FLAGGED", offending: [], explanation: null, ...merged }); continue; }
      const save = async (text: string, source: "agent" | "template") => {
        await deps.tx.update(paychecks).set({ explanation: text, explanationSource: source, explanationRunId: ctx.run?.id ?? null }).where(eq(paychecks.id, p.id));
      };
      const text = joinExplanations(group.texts);
      if (!text) {
        const t = templateExplanation(flags);
        await save(t, "template");
        results.push({ paycheck_id: p.id, status: "saved", source: "template", code: null, offending: [], explanation: t, ...merged });
        continue;
      }
      if (text.length > MAX_EXPLANATION_CHARS) {
        // Joined items that run past the limit are refused whole, never cut: one shorter explanation is the repair.
        results.push({ paycheck_id: p.id, status: "refused", source: null, code: "TOO_LONG", offending: [], explanation: null, ...merged, hint: `The joined text is ${text.length} characters; send one item for this paycheck of at most ${MAX_EXPLANATION_CHARS}, one short line per flag` });
        continue;
      }
      const g = groundExplanation(text, flags, { gross_cents: p.grossCents, net_cents: p.netCents, hours_x100: p.hoursX100 });
      if (g.ok) {
        await save(text, "agent");
        delete attempts[p.id];
        const uncovered = uncoveredFlags(text, flags);
        results.push({ paycheck_id: p.id, status: "saved", source: "agent", code: null, offending: [], explanation: text, ...merged, ...(uncovered.length ? { uncovered_flags: uncovered } : {}) });
      } else if ((attempts[p.id] ?? 0) >= 1) {
        const t = templateExplanation(flags);
        await save(t, "template");
        delete attempts[p.id];
        // The agent's text is refused again (code UNGROUNDED), and the row is saved with the labeled template instead.
        results.push({ paycheck_id: p.id, status: "saved", source: "template", code: "UNGROUNDED", offending: g.offending, explanation: t, ...merged });
      } else {
        attempts[p.id] = (attempts[p.id] ?? 0) + 1;
        results.push({ paycheck_id: p.id, status: "refused", source: null, code: "UNGROUNDED", offending: g.offending, explanation: null, ...merged });
      }
    }
    await writeAttempts(deps.tx, run.id, attempts);
    // Every count below is of paychecks: results hold one entry per distinct paycheck_id.
    const saved = results.filter((r) => r.source !== null);
    const remaining = rows.filter((p) => p.reviewGroup === "needs_review" && p.status !== "excluded").length
      - (await deps.tx.select({ id: paychecks.id, e: paychecks.explanation, g: paychecks.reviewGroup, s: paychecks.status }).from(paychecks).where(eq(paychecks.payrollRunId, run.id))).filter((r) => r.g === "needs_review" && r.s !== "excluded" && r.e !== null).length;
    const uncovered = results.filter((r) => r.uncovered_flags?.length).length;
    return {
      data: {
        run_id: run.id, items: results, saved: saved.length, refused: results.filter((r) => r.status === "refused").length, unexplained_flagged: remaining,
        ...(results.length < i.items.length ? { merged_note: `${i.items.length} items named ${results.length} paychecks; items for the same paycheck were joined into one explanation` } : {}),
        ...(uncovered ? { uncovered_note: `${uncovered} saved ${uncovered === 1 ? "explanation does" : "explanations do"} not speak to every flag (uncovered_flags); send one item per paycheck covering all of its flags` } : {}),
      },
      summary: `Explanations for ${run.id}: ${saved.filter((r) => r.source === "agent").length} agent, ${saved.filter((r) => r.source === "template").length} template, ${results.filter((r) => r.source === null).length} refused`,
    };
  },
};

// ---------------------------------------------------------------- submit

const SubmitInput = z.object({ run_id: RunId, exclude_blocked: z.boolean().optional() });
type SubmitInput = z.infer<typeof SubmitInput>;

async function submitAmount(i: SubmitInput, deps: CommandDeps): Promise<{ hash: string; totals: TotalsCents; included: number; excluded: string[] }> {
  const run = await getRun(deps.tx, i.run_id);
  if (run.status !== "draft") throw new Refused("DOMAIN_NOT_DRAFT", `Payroll run ${run.id} is ${run.status}, not draft`);
  const blocked = await blockedWorkers(deps.tx, run.id);
  if (blocked.length && !i.exclude_blocked) throw new Refused("BLOCKED_LINES", `${blocked.length} paycheck(s) are blocked: ${blocked.join(", ")}`, { runId: run.id, blockedWorkerIds: blocked });
  const { hash, material } = await runSubjectHash(deps.tx, run.id, i.exclude_blocked ?? false);
  return { hash, totals: material.totals, included: material.paychecks.length, excluded: i.exclude_blocked ? blocked : [] };
}

export const submitRunCommand: WeftCommand<SubmitInput> = {
  ...base, name: "payroll.submit_run", summary: "Submit a pay run for payment",
  description: "Submits a draft for payment: one bank batch of net pay plus reimbursements, settling payday 06:00 PT. Always needs a human approval. Blocked paychecks refuse the call unless exclude_blocked is true. Example: {\"run_id\": \"pay_2026_09_30\", \"exclude_blocked\": true}.",
  compactDescription: "Submit a draft pay run for payment (needs approval).",
  input: SubmitInput, needs: "edit", effect: "external", risk: () => "R4", approval: "always",
  amountCents: async (i, _ctx, deps) => (await submitAmount(i, deps)).totals.totalCost,
  ceilingKey: PAYROLL_RUN_CEILING, lease: (i) => `payroll:${i.run_id}`,
  tiers: { main: "executable", task: "unavailable" }, mcp: "propose",
  errorHints: { BLOCKED_LINES: BLOCKED_HINT, UNKNOWN_REFERENCE: RUN_HINT, STALE_SUBJECT: { hint: "The run changed after the proposal (for example a direct-deposit change). Preview the run again and propose a new submission.", example: { run_id: "pay_2026_10_30", exclude_blocked: true } } },
  async preview(i, _ctx, deps): Promise<Preview> {
    const run = await getRun(deps.tx, i.run_id);
    const s = await submitAmount(i, deps);
    const names = await workerNames(deps.tx, s.excluded);
    const { title, diff } = submitPreviewText({ run, included: s.included, totalCostCents: s.totals.totalCost, bankCents: s.totals.netPay + s.totals.reimbursements,
      excludedNames: s.excluded.map((w) => names.get(w)?.name ?? w) });
    return {
      title, diff,
      content: [], moneyCents: s.totals.totalCost, subjectRef: run.id, subjectHash: s.hash,
      evidence: [{ label: "Pay run", ref: run.id }, ...s.excluded.map((w) => ({ label: "Excluded worker", ref: w }))],
    };
  },
  async run(i, ctx, deps) {
    const approvedBy = ctx.approvedProposalId
      ? ((await deps.tx.select({ by: proposals.decidedBy }).from(proposals).where(eq(proposals.id, ctx.approvedProposalId)))[0]?.by ?? ctx.principal.id)
      : ctx.principal.id;
    const head = (await deps.tx.select({ m: max(actions.seq) }).from(actions))[0]?.m ?? 0;
    const credential = await deps.resolveCredential(BANK_CREDENTIAL_REF);
    const res = await domain(() => submitRun(deps.tx, { newId: deps.newId, now: ctx.now }, {
      runId: i.run_id, excludeBlocked: i.exclude_blocked ?? false, approvedBy, actionSeq: head + 1, bank: deps.sims.bank, credential,
    }));
    return {
      data: { run_id: res.runId, status: "processing", batch_id: res.batchId, settle_at: res.settleAt, included: res.includedCount, excluded_worker_ids: res.excludedWorkerIds, bank_total_cents: res.bankTotalCents, bank_total_display: formatCents(res.bankTotalCents), totals: totalsOut(res.totals) },
      summary: `Submitted ${res.runId}: ${res.includedCount} paychecks, ${formatCents(res.bankTotalCents)} to the bank, settles ${res.settleAt}${res.excludedWorkerIds.length ? `; excluded ${res.excludedWorkerIds.join(", ")}` : ""}`,
      moneyCents: res.moneyCents,
      events: [{ type: "payroll.submitted", subjectRef: res.runId, payload: { payroll_run_id: res.runId } }],
    };
  },
};

// ---------------------------------------------------------------- system records

const system = { tiers: { main: "unavailable" as const, task: "unavailable" as const }, mcp: "hidden" as const, access: "system_only" as const, risk: () => "R1" as const, approval: "never" as const, needs: "edit" as const, effect: "write" as const };

const MarkProcessedInput = z.object({ run_id: RunId, batch_id: z.string().optional() });
type MarkProcessedInput = z.infer<typeof MarkProcessedInput>;
export const markProcessedCommand: WeftCommand<MarkProcessedInput> = {
  ...base, ...system, name: "payroll.mark_processed", summary: "Record a settled bank batch",
  description: "System record of a settled bank batch: marks the run processed and writes the YTD ledger. Run by svc_events from sim.bank_batch_settled.",
  compactDescription: "System: record a settled bank batch.", input: MarkProcessedInput,
  async run(i, ctx, deps) {
    const res = await domain(() => markProcessed(deps.tx, { now: ctx.now }, { runId: i.run_id, batchId: i.batch_id }));
    return {
      data: { run_id: res.runId, status: "processed", paychecks: res.paychecks, ytd_rows: res.ytdRows }, summary: `Processed ${res.runId}: ${res.paychecks} paychecks settled`,
      events: res.paychecks ? [{ type: "payroll.processed", subjectRef: res.runId, payload: { payroll_run_id: res.runId } }] : [],
    };
  },
};

const MarkFailedInput = z.object({ run_id: RunId, batch_id: z.string().optional(), worker_id: z.string().startsWith("wrk_") });
type MarkFailedInput = z.infer<typeof MarkFailedInput>;
export const markFailedCommand: WeftCommand<MarkFailedInput> = {
  ...base, ...system, name: "payroll.mark_failed", summary: "Record a returned bank batch",
  description: "System record of a returned bank batch: the simulator returned an entry and settled nothing, so the run and its in-flight paychecks become failed and no YTD rows are written. Run by svc_events from sim.bank_batch_returned.",
  compactDescription: "System: record a returned bank batch.", input: MarkFailedInput,
  async run(i, ctx, deps) {
    const res = await domain(() => markFailed(deps.tx, { now: ctx.now }, { runId: i.run_id, batchId: i.batch_id, workerId: i.worker_id }));
    return {
      data: { run_id: res.runId, status: "failed", returned_paycheck_id: res.returnedPaycheckId, worker_id: i.worker_id, failed: res.failed },
      summary: `Bank returned the batch for ${res.runId} (entry for ${i.worker_id}); ${res.failed} paychecks failed, none paid`,
    };
  },
};

// ---------------------------------------------------------------- off-cycle (wave 2, w2-offboarding)

/** Harness 5.4 ceilings: $10,000.00 per call and $20,000.00 per day of off-cycle total cost (agent.off_cycle_day_cents). */
export const OFF_CYCLE_CEILING = "agent.off_cycle_cents";
const OFF_CYCLE_LABEL: Record<string, string> = { salary: "Salary", regular: "Regular hours", overtime: "Overtime", bonus: "Bonus" };

const OffCycleInput = z.object({
  worker_ids: z.array(z.string().startsWith("wrk_")).min(1).max(50), period_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), period_end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  payday: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), reason: z.enum(["missed_payroll", "bonus", "correction", "final_pay"]),
  // An array, not a record: a record's strict schema has no properties, so a strict-mode model could never send a bonus.
  bonuses: z.array(z.object({ worker_id: z.string().startsWith("wrk_"), cents: z.number().int().min(0) })).max(50).optional(),
  agent_note: z.string().max(600).optional(),
}).refine((i) => i.period_start <= i.period_end, { message: "period_start must be on or before period_end" })
  .refine((i) => (i.bonuses ?? []).every((b) => i.worker_ids.includes(b.worker_id)), { message: "every bonus worker_id must be in worker_ids" })
  .refine((i) => new Set((i.bonuses ?? []).map((b) => b.worker_id)).size === (i.bonuses ?? []).length, { message: "one bonus per worker_id" });
type OffCycleInput = z.infer<typeof OffCycleInput>;

/** The planner's per-worker bonus map (the hash input stays the same shape as before the array change). */
export const bonusRecord = (b: { worker_id: string; cents: number }[] | undefined): Record<string, number> => Object.fromEntries((b ?? []).map((x) => [x.worker_id, x.cents]));

async function offCyclePlan(i: OffCycleInput, ctx: ExecContext, deps: CommandDeps) {
  const req: OffCycleSpecInput = { companyId: ctx.companyId, workerIds: i.worker_ids, periodStart: i.period_start, periodEnd: i.period_end, payday: i.payday, reason: i.reason, bonusCents: bonusRecord(i.bonuses) };
  let lines;
  try { lines = await offCycleLines(deps.tx, req); } catch (e) { if (e instanceof OffCycleRefusal) throw new Refused(e.code, e.message); throw e; }
  const spec = { companyId: ctx.companyId, subtype: "off_cycle" as const, periodStart: i.period_start, periodEnd: i.period_end, payday: i.payday, lines, benefits: i.reason === "missed_payroll" };
  const plan = await planSpecialRun(deps.tx, spec);
  const blocked = plan.lines.filter((l) => l.flags.length).map((l) => l.workerId);
  if (blocked.length) throw new Refused("BLOCKED_LINES", `Off-cycle pay is blocked for ${blocked.join(", ")} (${plan.lines.flatMap((l) => l.flags.map((f) => f.rule)).join(", ")})`, { blockedWorkerIds: blocked });
  const totals = computeTotals(plan.lines.map((l) => ({ status: "draft", grossCents: l.paycheck.calc.gross_cents, netCents: l.paycheck.calc.net_cents, reimbursementsCents: 0, taxes: l.paycheck.calc.taxes, deductions: l.paycheck.deductions, benefits: l.paycheck.benefits })));
  const hash = sha256Hex(canonicalJson({ req, lines: plan.lines.map((l) => ({ w: l.workerId, e: l.earnings, net: l.paycheck.calc.net_cents, taxes: l.paycheck.calc.taxes, bank: l.paycheck.bank?.id ?? null })) }));
  return { spec, plan, totals, hash };
}

export const proposeOffCycleCommand: WeftCommand<OffCycleInput> = {
  ...base, name: "payroll.propose_off_cycle", summary: "Propose an off-cycle pay run",
  description: "Proposes an off_cycle run: salary for period_start to period_end prorated by calendar days on a mid-period raise, plus bonuses ([{worker_id, cents}]) as supplemental wages (federal 22%). A period a regular run already paid is refused for missed_payroll (DOMAIN_ALREADY_PAID); correction pays only the difference. Approval submits it to the bank; total cost counts against agent.off_cycle_cents.",
  compactDescription: "Propose an off-cycle pay run with a prorated raise and a bonus (needs approval).",
  input: OffCycleInput, needs: "edit", effect: "external", risk: () => "R4", approval: "always",
  amountCents: async (i, ctx, deps) => (await offCyclePlan(i, ctx, deps)).totals.totalCost,
  ceilingKey: OFF_CYCLE_CEILING, lease: (i) => `payroll:off_cycle:${[...i.worker_ids].sort().join(",")}:${i.period_end}`,
  tiers: { main: "executable", task: "unavailable" }, mcp: "propose", untrustedFields: [],
  async preview(i, ctx, deps): Promise<Preview> {
    const { plan, totals, hash } = await offCyclePlan(i, ctx, deps);
    const names = await workerNames(deps.tx, plan.lines.map((l) => l.workerId));
    const who = (w: string) => (names.get(w) ? `${names.get(w)!.name} (${w})` : w);
    return {
      title: `Off-cycle pay (${i.reason.replaceAll("_", " ")}) for ${plan.lines.length} worker${plan.lines.length === 1 ? "" : "s"}, ${i.period_start} to ${i.period_end}, payday ${i.payday}: net ${formatCents(totals.netPay)}, total cost ${formatCents(totals.totalCost)}`,
      diff: plan.lines.flatMap((l) => [
        ...l.earnings.map((e) => ({ label: `${who(l.workerId)}: ${OFF_CYCLE_LABEL[e.type] ?? e.type} (${e.note})`, before: "$0.00", after: formatCents(e.amountCents) })),
        { label: `${who(l.workerId)}: federal income tax`, before: "$0.00", after: formatCents(l.paycheck.calc.taxes.find((t) => t.code === "fit")?.amount_cents ?? 0) },
        { label: `${who(l.workerId)}: net pay`, before: "$0.00", after: formatCents(l.paycheck.calc.net_cents) },
      ]),
      content: [], moneyCents: totals.totalCost, subjectRef: `off_cycle:${[...i.worker_ids].sort().join(",")}:${i.period_start}:${i.period_end}`, subjectHash: hash,
      evidence: plan.lines.map((l) => ({ label: "Worker", ref: l.workerId })),
    };
  },
  async run(i, ctx, deps) {
    const { spec, totals } = await offCyclePlan(i, ctx, deps);
    const approvedBy = ctx.approvedProposalId
      ? ((await deps.tx.select({ by: proposals.decidedBy }).from(proposals).where(eq(proposals.id, ctx.approvedProposalId)))[0]?.by ?? ctx.principal.id)
      : ctx.principal.id;
    const run = await createSpecialRun(deps.tx, { newId: deps.newId, now: ctx.now }, spec);
    const head = (await deps.tx.select({ m: max(actions.seq) }).from(actions))[0]?.m ?? 0;
    const credential = await deps.resolveCredential(BANK_CREDENTIAL_REF);
    const res = await domain(() => submitRun(deps.tx, { newId: deps.newId, now: ctx.now }, {
      runId: run.id, excludeBlocked: false, approvedBy, actionSeq: head + 1, bank: deps.sims.bank, credential, settleAt: specialSettleAt(i.payday, ctx.now),
    }));
    if (res.moneyCents !== totals.totalCost) throw new Error(`off-cycle total ${res.moneyCents} != planned ${totals.totalCost}`);
    return {
      data: { run_id: res.runId, subtype: "off_cycle", status: "processing", batch_id: res.batchId, settle_at: res.settleAt, included: res.includedCount, bank_total_cents: res.bankTotalCents, bank_total_display: formatCents(res.bankTotalCents), totals: totalsOut(res.totals) },
      summary: `Submitted off-cycle run ${res.runId}: ${res.includedCount} paycheck(s), ${formatCents(res.bankTotalCents)} to the bank, settles ${res.settleAt}`,
      moneyCents: res.moneyCents,
      events: [{ type: "payroll.submitted", subjectRef: res.runId, payload: { payroll_run_id: res.runId } }],
    };
  },
};

export const payrollCommands: WeftCommand[] = [
  listRunsCommand, getRunCommand, getPaycheckCommand, previewRunCommand, createDraftCommand, explainFlagsCommand, submitRunCommand, markProcessedCommand, markFailedCommand,
];
// proposeOffCycleCommand is registered through offboardingCommands (commands/offboarding.ts), which keeps this
// wave 1 array, and the registry test that pins it, unchanged.

/** For tests and the precheck: the deps-free view of a run's submit amount. */
export async function submitPreviewFor(deps: CommandDeps, runId: string, excludeBlocked: boolean) { return submitAmount({ run_id: runId, exclude_blocked: excludeBlocked }, deps); }
export type { ExecContext };
