// Rich profile, part 3: the January to August pay history. The base seed says Larkspur ran payroll on a
// previous provider until Aug 31 and imports the year-to-date totals into ytd_ledger (source "import"), computed with
// the payroll engine period by period (payroll.writeOpeningYtd; ./turnover.ts for the 2026 leavers). This layer shows
// that history as the processed, imported runs those totals came from: each paycheck is the engine's own result for
// its period, from the same inputs, so a paycheck matches the pay rate, a partial first or last period is prorated,
// each plan's employee and employer share is what compute.ts's benefitAmounts gives, and the paychecks add up to each
// worker's imported totals exactly, code by code.
//
// It never writes ytd_ledger: the engine reads year-to-date from the ledger alone, so a recomputed draft (after a
// rate change in the tour) gets the same numbers as on the base seed.
import { and, asc, eq, isNull } from "drizzle-orm";
import { complianceItems, expenses, paychecks, payrollRuns, workers, ytdLedger, type DbTx } from "@weft/db";
import { complianceRules, expenses as expenseRules, newId, payroll } from "@weft/core";

const CO = "cmp_larkspur";
const SCHEDULE = "ps_us_semimonthly";
type W = typeof workers.$inferSelect;
type Check = payroll.ComputedPaycheck;

/** The last day the previous provider paid. */
export const IMPORT_THROUGH = "2026-08-31";
/** The imported semi-monthly periods with their regular run dates. */
export const importPeriods = () => payroll.semimonthlyPeriodsThrough(2026, IMPORT_THROUGH).map((p) => payroll.semimonthlyRunDates(p.periodEnd));
const onPayroll = (w: Pick<W, "startDate" | "endDate">, p: { periodStart: string; periodEnd: string }) => w.startDate <= p.periodEnd && (w.endDate === null || w.endDate >= p.periodStart);
const businessDayOnOrAfter = (d: string) => { let x = d; while (!payroll.isBusinessDay(x)) x = payroll.addDays(x, 1); return x; };
/** The end (the 15th or the month end) of the semi-monthly period that holds `d`. */
const periodEndOf = (d: string) => (Number(d.slice(8)) <= 15 ? `${d.slice(0, 7)}-15` : `${d.slice(0, 7)}-${payroll.lastDayOfMonth(Number(d.slice(0, 4)), Number(d.slice(5, 7)))}`);

/**
 * When a leaver's final wages are paid. California pays them on the last day (Labor Code 201 and 202), which is what
 * offboarding.final_pay does: a dismissal run on the last day, or the next business day. New York and Texas allow the
 * next regular payday, so there the final period rides the regular run.
 */
export function finalPay(w: Pick<W, "workState" | "endDate">): { payday: string; dismissal: boolean } | null {
  if (!w.endDate) return null;
  const regular = payroll.semimonthlyRunDates(periodEndOf(w.endDate)).payday;
  return w.workState === "CA" && regular > w.endDate ? { payday: businessDayOnOrAfter(w.endDate), dismissal: true } : { payday: regular, dismissal: false };
}

export interface ImportedCheck { index: number; spec: payroll.PeriodSpec; dismissal: boolean; cp: Check }

/** A claim paid as taxable wages: submitted past the 60-day accountable window (the policy engine's ACCOUNTABLE_WINDOW
 * check), which expenses.decide can only approve as taxable or decline. Like an approve_taxable decision, it carries no
 * reason code (those name why a claim was declined). */
export const paidAsTaxable = (e: { checksJson: string }): boolean => (JSON.parse(e.checksJson) as { rule?: string }[]).some((c) => c.rule === "ACCOUNTABLE_WINDOW");

/**
 * The imported paychecks of `ws`, period by period, as the engine computes them from the world as it stood at the
 * import: an enrollment ended since (Owen Mercer's, the leavers') still covers the periods inside its dates, no Weft
 * time off or reimbursement applies, and a late claim the previous provider paid as taxable wages is a
 * taxable_reimbursement earning on the paycheck it rode (the first imported run whose approval deadline is on or after
 * the decision). The base seed's writeOpeningYtd and ./turnover.ts's leaver import sum exactly these results.
 */
export async function importedChecks(tx: DbTx, ws: readonly W[]): Promise<Map<string, ImportedCheck[]>> {
  const periods = importPeriods();
  const world = await payroll.loadWorld(tx, CO, ws.map((w) => w.id));
  for (const [wid, rows] of world.enrollments) world.enrollments.set(wid, rows.map((e) => (e.status === "terminated" ? { ...e, status: "active" } : e)));
  const specs = new Map<string, Omit<ImportedCheck, "cp">[]>();
  for (const w of ws) {
    const fin = finalPay(w);
    specs.set(w.id, periods.flatMap((p, index) => {
      if (!onPayroll(w, p)) return [];
      const last = fin?.dismissal === true && w.endDate! <= p.periodEnd;
      return [{ index, dismissal: last, spec: { companyId: CO, payScheduleId: SCHEDULE, periodStart: p.periodStart, periodEnd: p.periodEnd, payday: last ? fin.payday : p.payday } }];
    }));
  }
  const late = (await tx.select().from(expenses).where(and(eq(expenses.companyId, CO), eq(expenses.status, "paid"), isNull(expenses.payrollRunId)))).filter(paidAsTaxable)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const scheduled: expenseRules.ScheduledExpense[] = [];
  for (const e of late) {
    const i = e.decidedAt ? periods.findIndex((p) => p.approvalDeadline >= e.decidedAt!) : -1;
    const s = specs.get(e.workerId)?.find((x) => x.index === i)?.spec;
    if (s) scheduled.push({ id: e.id, workerId: e.workerId, category: e.category as expenseRules.ScheduledExpense["category"], amountCents: e.amountCents, taxable: true, run: { payScheduleId: s.payScheduleId, periodStart: s.periodStart, periodEnd: s.periodEnd, payday: s.payday } });
  }
  world.w3 = { expenses: { scheduled }, timeOff: { approved: [] } };
  const out = new Map<string, ImportedCheck[]>();
  for (const w of ws) {
    const ytd: Record<string, number> = {};
    out.set(w.id, specs.get(w.id)!.map((s) => {
      const cp = payroll.computeWorkerPaycheck(w, s.spec, world, { ...ytd }, { defaultHoursX100: payroll.IMPORT_DEFAULT_HOURS_X100 });
      for (const [k, v] of Object.entries(cp.calc.ytdDeltas)) ytd[k] = (ytd[k] ?? 0) + v;
      return { ...s, cp };
    }));
  }
  return out;
}

/** Each imported check's year-to-date deltas, summed per code. */
export function importTotals(list: readonly ImportedCheck[]): Record<string, number> {
  const ytd: Record<string, number> = {};
  for (const c of list) for (const [k, v] of Object.entries(c.cp.calc.ytdDeltas)) ytd[k] = (ytd[k] ?? 0) + v;
  return ytd;
}

/** IRS Publication 15: a deposit due on a Saturday, Sunday or legal holiday is on time on the next business day. These
 * are the 2026 legal holidays in the District of Columbia, where the rule reads them. */
const LEGAL_HOLIDAYS_2026 = new Set(["2026-01-01", "2026-01-19", "2026-02-16", "2026-04-16", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-10-12", "2026-11-11", "2026-11-26", "2026-12-25"]);
const depositDay = (d: string) => payroll.isBusinessDay(d) && !LEGAL_HOLIDAYS_2026.has(d);
const nextDepositDay = (d: string) => { let x = d; while (!depositDay(x)) x = payroll.addDays(x, 1); return x; };
const prevDepositDay = (d: string) => { let x = payroll.addDays(d, -1); while (!depositDay(x)) x = payroll.addDays(x, -1); return x; };

export async function seedImportedPayHistory(tx: DbTx, bump: (t: string, n?: number) => void): Promise<void> {
  const periods = importPeriods();
  const rows = await tx.select().from(ytdLedger).where(and(eq(ytdLedger.source, "import"), eq(ytdLedger.year, 2026)));
  const want = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const m = want.get(r.workerId) ?? new Map<string, number>();
    m.set(r.code, (m.get(r.code) ?? 0) + r.amountCents);
    want.set(r.workerId, m);
  }
  const ws = (await tx.select().from(workers).orderBy(asc(workers.id))).filter((w) => want.has(w.id));
  const checks = await importedChecks(tx, ws);
  // The ledger was written from these same engine results; anything else is a seed bug, not a rounding difference.
  for (const w of ws) {
    const got = importTotals(checks.get(w.id) ?? []);
    const ledger = want.get(w.id)!;
    for (const code of new Set([...ledger.keys(), ...Object.keys(got)])) {
      if ((ledger.get(code) ?? 0) !== (got[code] ?? 0)) throw new Error(`rich seed: ${w.id}'s imported paychecks do not add up to its year-to-date import (${code}: ledger ${ledger.get(code) ?? 0}, paychecks ${got[code] ?? 0})`);
    }
  }
  // Paid expense claims ride the first imported run whose approval deadline is on or after the decision, on the
  // claimant's paycheck: outside gross and net, inside the bank entry and the totals. A claim past the 60-day window
  // was paid as taxable wages, an earning line the engine already put on that paycheck. Claims decided after the last
  // imported deadline stay with the runs Weft made.
  const paid = (await tx.select().from(expenses).where(and(eq(expenses.companyId, CO), eq(expenses.status, "paid"), isNull(expenses.payrollRunId)))).sort((a, b) => (a.id < b.id ? -1 : 1));
  const claims = new Map<string, typeof paid>();   // `${period}:${worker}`
  for (const e of paid) {
    const i = e.decidedAt ? periods.findIndex((p) => p.approvalDeadline >= e.decidedAt!) : -1;
    if (i < 0 || !checks.get(e.workerId)?.some((c) => c.index === i)) continue;
    claims.set(`${i}:${e.workerId}`, [...(claims.get(`${i}:${e.workerId}`) ?? []), e]);
  }
  // Runs in payday order, so ids sort by period: the regular run of each period, and a California leaver's final pay
  // on its own dismissal run on the last day.
  type Slot = { id: string; subtype: "regular" | "dismissal"; spec: payroll.PeriodSpec; createdAt: string; approvalDeadline: string; settleAt: string; items: { w: W; c: ImportedCheck }[] };
  const slots: Slot[] = periods.map((p) => ({ id: `pay_${p.periodEnd.replaceAll("-", "_")}`, subtype: "regular", spec: { companyId: CO, payScheduleId: SCHEDULE, periodStart: p.periodStart, periodEnd: p.periodEnd, payday: p.payday },
    createdAt: payroll.ptToUtc(p.periodStart, 9), approvalDeadline: p.approvalDeadline, settleAt: p.settleAt, items: [] }));
  for (const w of ws) {
    for (const c of checks.get(w.id) ?? []) {
      if (!c.dismissal) { slots[c.index]!.items.push({ w, c }); continue; }
      slots.push({ id: "", subtype: "dismissal", spec: c.spec, createdAt: payroll.ptToUtc(payroll.businessDaysBefore(c.spec.payday, 1), 15), approvalDeadline: payroll.ptToUtc(c.spec.payday, 5),
        settleAt: payroll.ptToUtc(c.spec.payday, 6), items: [{ w, c }] });
    }
  }
  slots.sort((a, b) => (a.spec.payday < b.spec.payday ? -1 : a.spec.payday > b.spec.payday ? 1 : a.subtype < b.subtype ? 1 : -1));
  for (const s of slots) {
    if (!s.items.length) continue;
    // A dismissal run's id is the one offboarding.final_pay gives it: pay_<payday>_final_<n>.
    if (s.subtype === "dismissal") s.id = `pay_${s.spec.payday.replaceAll("-", "_")}_final_${(await newId(tx, "pay_")).slice(4)}`;
    await tx.insert(payrollRuns).values({
      id: s.id, companyId: CO, payScheduleId: SCHEDULE, type: "us", subtype: s.subtype, status: "processed", periodStart: s.spec.periodStart, periodEnd: s.spec.periodEnd, payday: s.spec.payday,
      approvalDeadline: s.approvalDeadline, fundingMethod: "ach", taxDataVersion: "imported", previousRunId: null, excludedWorkerIdsJson: "[]", approvedBy: null, approvedAt: null, bankBatchId: null,
      settleAt: s.settleAt, processedAt: s.settleAt, createdAt: s.createdAt, updatedAt: s.settleAt,
    });
    for (const { w, c } of s.items) {
      const cp = c.cp;
      const mine = claims.get(`${c.index}:${w.id}`) ?? [];
      const plain = mine.filter((e) => !paidAsTaxable(e));
      const id = await newId(tx, "pyc_");
      await tx.insert(paychecks).values({
        id, payrollRunId: s.id, workerId: w.id, status: "processed", reviewGroup: "ready", hoursX100: cp.hoursX100, grossCents: cp.calc.gross_cents, netCents: cp.calc.net_cents,
        reimbursementsCents: plain.reduce((a, e) => a + e.amountCents, 0), reimbursementsJson: JSON.stringify(plain.map((e) => ({ expenseId: e.id, category: e.category, amountCents: e.amountCents }))),
        earningsJson: JSON.stringify(cp.earnings), deductionsJson: JSON.stringify(cp.deductions), benefitsJson: JSON.stringify(cp.benefits), taxesJson: JSON.stringify(cp.calc.taxes),
        flagsJson: "[]", explanation: "Imported from the previous provider: totals per tax code match the year-to-date import.", explanationSource: "template",
      });
      for (const e of mine) await tx.update(expenses).set({ payrollRunId: s.id, paycheckId: id }).where(eq(expenses.id, e.id));
    }
    await payroll.writeRunSummary(tx, { now: s.settleAt }, s.id, []);
    bump("payroll_runs"); bump("paychecks", s.items.length);
  }
  // Monthly federal deposits for January to August, made on time: due the 15th of the next month, or the next business
  // day after a weekend or legal holiday, and deposited the business day before.
  const [tmpl] = await tx.select().from(complianceItems).where(eq(complianceItems.subjectRef, "txa_0001:2026-09"));
  for (let m = 1; m <= 8; m++) {
    const period = `2026-${String(m).padStart(2, "0")}`;
    const due = nextDepositDay(complianceRules.monthlyDepositDueOn(period));
    await tx.insert(complianceItems).values({ id: await newId(tx, "cal_"), companyId: CO, kind: "deposit", title: `Federal tax deposit for ${period} (monthly schedule)`, jurisdiction: tmpl?.jurisdiction ?? "US",
      agency: tmpl?.agency ?? "irs", form: tmpl?.form ?? null, period, dueOn: due, status: "done", subjectRef: `txa_0001:${period}`, ownerPrincipalId: tmpl?.ownerPrincipalId ?? null,
      createdAt: payroll.ptToUtc(`${period}-01`, 9), doneAt: payroll.ptToUtc(prevDepositDay(due), 6) }).onConflictDoNothing();
    bump("compliance_items");
  }
}
