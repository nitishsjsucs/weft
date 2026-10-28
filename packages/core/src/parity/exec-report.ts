// Monthly exec report and Monday exec briefing (wave 3 rank 7, research/wave3/agent-parity.md 5.7).
// Owner: w3-parity-routines. Every number is computed here from the database; the report text is built from these
// figures only and grounded against them before it is posted, so the model never writes a number.
// Payroll cost is reports.query's payroll_cost_by_month over the same days (paid runs by payday plus paid contractor
// payouts by pay date), so the exec figures and a chat answer give one total for a month. Headcount is the one
// definition (people/headcount.ts): employees employed on the day the figures cover.
import { and, eq, sql } from "drizzle-orm";
import { formatCents } from "@weft/contracts";
import { payrollRuns, taxAccounts, workers, type DbTx } from "@weft/db";
import { ptDateTimeOf } from "../demo/define";
import { employedOn, headcountOf } from "../people/headcount";
import { displayName } from "../people/names";
import { runReport } from "../reports/query";
import { AGENCY_LABELS } from "../tax/queries";

export interface MonthCost {
  month: string; month_start: string; label: string;
  /** The last day the cost covers: the month's last day, or the as-of date while the month is not over. */
  through: string;
  runs: number; total_cost_cents: number; total_cost_display: string; gross_cents: number; gross_display: string;
  /** Paid contractor payouts dated in the month, inside total_cost. */
  contractor_cents: number; contractor_display: string;
}
export interface ExecFigures {
  kind: "monthly" | "weekly"; as_of: string; month: string; month_label: string; month_start: string; month_end: string;
  /** The last day the figures cover: month_end, or as_of while the month is not over. */
  through: string;
  /** The month is not over on as_of: headcount, hires, departures and cost are to date. */
  to_date: boolean;
  /** Pay runs with a payday in the month that are not processed yet (draft or pending): the month's cost is not final. */
  unprocessed_runs: { run_id: string; payday: string; status: string }[];
  /** Over and every pay run in it processed; only a complete month is compared with the month before. */
  complete: boolean;
  headcount: number; by_state: Record<string, number>; contractors_count: number; hires_count: number; departures_count: number;
  turnover_pct: string; turnover_display: string;
  cost: MonthCost; previous: MonthCost;
  /** Null while the month is not complete. The display keeps its sign ("-48.4%", "+3.2%"). */
  cost_change_pct: string | null; cost_change_display: string | null;
  open_notices_count: number; pending_approvals_count: number;
  /** Weekly briefing only. next_deadline_display is the deadline in company time ("Wed, Oct 28, 5:00 PM PT"). */
  upcoming?: {
    next_payday: string | null; next_deadline: string | null; next_deadline_display: string | null; next_run_id: string | null;
    hires: { worker_id: string; name: string; start_date: string }[];
    registrations_not_active: { jurisdiction: string; agency: string; agency_label: string; status: string }[];
  };
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const monthLabel = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const lastDay = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);
export const previousMonth = (m: string) => { const d = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 2, 1)); return d.toISOString().slice(0, 7); };
/**
 * The month a report on `asOf` covers. The monthly report: the last complete month, so a report sent mid-month is
 * September's, never half of October. The Monday briefing: on the 1st through the 7th, the month that just ended;
 * otherwise the current month, to date.
 */
export const reportMonth = (asOf: string, kind: "monthly" | "weekly" = "weekly") =>
  (kind === "monthly" || Number(asOf.slice(8, 10)) <= 7 ? previousMonth(asOf.slice(0, 7)) : asOf.slice(0, 7));
const pct = (num: number, den: number) => (den === 0 ? "0.0" : ((num / den) * 100).toFixed(1));
/** Pay run statuses whose totals are not final: nothing was submitted to the bank yet. */
const UNPROCESSED = new Set(["draft", "pending"]);

async function monthCost(tx: DbTx, companyId: string, month: string, through: string): Promise<MonthCost> {
  const r = await runReport(tx, { companyId, metric: "payroll_cost_by_month", from: `${month}-01`, to: through, groupBy: "month", today: through });
  const row = r.rows.find((x) => x.period === month);
  const num = (k: string) => Number(row?.[k] ?? 0);
  const total = num("total_cents"), gross = num("gross_cents"), contractor = num("contractor_cents");
  return {
    month, month_start: `${month}-01`, label: monthLabel(month), through, runs: num("runs"),
    total_cost_cents: total, total_cost_display: formatCents(total), gross_cents: gross, gross_display: formatCents(gross),
    contractor_cents: contractor, contractor_display: formatCents(contractor),
  };
}

export async function execFigures(tx: DbTx, companyId: string, input: { kind: "monthly" | "weekly"; asOf: string; month?: string }): Promise<ExecFigures> {
  const month = input.month ?? reportMonth(input.asOf, input.kind);
  const start = `${month}-01`, end = lastDay(month);
  const toDate = input.asOf < end;
  const through = toDate ? (input.asOf < start ? start : input.asOf) : end;
  const all = await tx.select().from(workers).where(eq(workers.companyId, companyId));
  const employees = all.filter((w) => w.type === "employee");
  const h = headcountOf(all, through);
  const atStart = employees.filter((w) => employedOn(w, start));
  const hires = employees.filter((w) => w.status !== "draft" && w.startDate >= start && w.startDate <= through).length;
  const departures = employees.filter((w) => w.status !== "draft" && w.endDate !== null && w.endDate >= start && w.endDate <= through).length;
  const runsInMonth = await tx.select({ id: payrollRuns.id, payday: payrollRuns.payday, status: payrollRuns.status }).from(payrollRuns)
    .where(and(eq(payrollRuns.companyId, companyId), sql`${payrollRuns.payday} BETWEEN ${start} AND ${end}`));
  const unprocessed = runsInMonth.filter((r) => UNPROCESSED.has(r.status)).sort((a, b) => (a.payday < b.payday ? -1 : 1)).map((r) => ({ run_id: r.id, payday: r.payday, status: r.status }));
  const complete = !toDate && unprocessed.length === 0;
  const cost = await monthCost(tx, companyId, month, through);
  const prev = previousMonth(month);
  const previous = await monthCost(tx, companyId, prev, lastDay(prev));
  // Only a complete month is compared: a month to date, or one whose last payroll is still a draft, would read as a drop.
  const change = complete && previous.total_cost_cents > 0 ? pct(cost.total_cost_cents - previous.total_cost_cents, previous.total_cost_cents) : null;
  const one = async (q: ReturnType<typeof sql>) => Number((await tx.all<{ n: number }>(q))[0]?.n ?? 0);
  const turnover = pct(departures, atStart.length);
  const out: ExecFigures = {
    kind: input.kind, as_of: input.asOf, month, month_label: monthLabel(month), month_start: start, month_end: end, through, to_date: toDate,
    unprocessed_runs: unprocessed, complete,
    headcount: h.employees, by_state: h.by_state, contractors_count: h.contractors, hires_count: hires, departures_count: departures,
    turnover_pct: turnover, turnover_display: `${turnover}%`, cost, previous,
    cost_change_pct: change, cost_change_display: change === null ? null : `${change.startsWith("-") ? "" : "+"}${change}%`,
    open_notices_count: await one(sql`SELECT COUNT(*) AS n FROM notices WHERE company_id = ${companyId} AND status != 'resolved'`),
    pending_approvals_count: await one(sql`SELECT COUNT(*) AS n FROM proposals WHERE company_id = ${companyId} AND status = 'pending' AND kind != 'suggestion'`),
  };
  if (input.kind === "weekly") {
    const drafts = (await tx.select().from(payrollRuns).where(and(eq(payrollRuns.companyId, companyId), eq(payrollRuns.status, "draft"))))
      .filter((r) => r.payday >= input.asOf).sort((a, b) => (a.payday < b.payday ? -1 : 1));
    const horizon = new Date(Date.parse(`${input.asOf}T12:00:00.000Z`) + 14 * 86_400_000).toISOString().slice(0, 10);
    const regs = await tx.select().from(taxAccounts).where(eq(taxAccounts.companyId, companyId));
    const deadline = drafts[0]?.approvalDeadline ?? null;
    out.upcoming = {
      next_payday: drafts[0]?.payday ?? null, next_deadline: deadline, next_deadline_display: deadline ? ptDateTimeOf(deadline) : null, next_run_id: drafts[0]?.id ?? null,
      hires: employees.filter((w) => w.startDate >= input.asOf && w.startDate <= horizon).sort((a, b) => (a.startDate < b.startDate ? -1 : 1))
        .map((w) => ({ worker_id: w.id, name: displayName(w.firstName, w.lastName), start_date: w.startDate })),
      // The agency label already names the state ("CO DOR"), so the jurisdiction is not printed again.
      registrations_not_active: regs.filter((r) => r.status !== "active")
        .map((r) => ({ jurisdiction: r.jurisdiction, agency: r.agency, agency_label: AGENCY_LABELS[r.agency] ?? `${r.jurisdiction} ${r.agency.replace(/_/g, " ").toUpperCase()}`, status: r.status })),
    };
  }
  return out;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The payroll cost sentence: the total, and the comparison only for a complete month (else why there is none). */
function costLine(f: ExecFigures): string {
  const c = f.cost;
  if (c.runs === 0 && c.contractor_cents === 0) return f.to_date ? `No pay run has been paid in ${f.month_label} yet.` : `No pay run was paid in ${f.month_label}.`;
  const contractors = c.contractor_cents > 0 ? `, including ${c.contractor_display} in contractor payouts` : "";
  const head = `Payroll cost${f.to_date ? " to date" : ""} ${c.total_cost_display} across ${plural(c.runs, "paid run")}${contractors}`;
  if (f.cost_change_pct !== null) {
    const down = f.cost_change_pct.startsWith("-");
    return `${head}, ${down ? "down" : "up"} ${f.cost_change_pct.replace("-", "")}% from ${f.previous.label} (${f.previous.total_cost_display}).`;
  }
  if (f.complete) return `${head}.`;
  const why = [f.to_date ? "the month is not over" : null, ...f.unprocessed_runs.map((r) => `the ${r.payday} payroll is not processed yet`)].filter(Boolean).join(" and ");
  return `${head}; ${why}, so it is not compared with ${f.previous.label}.`;
}

/** The report text, built from the figures alone (no em dashes, no model prose). */
export function execReportText(f: ExecFigures): string {
  const states = Object.entries(f.by_state).map(([s, n]) => `${s} ${n}`).join(", ");
  const when = f.to_date ? `on ${f.through}` : "at month end";
  const contractors = f.contractors_count ? ` and ${plural(f.contractors_count, "contractor")}, who are not in the headcount` : "";
  const people = `${plural(f.headcount, "employee")} ${when} (${states})${contractors}; ${plural(f.hires_count, "hire")} and ${plural(f.departures_count, "departure")}${f.to_date ? " so far" : ""} (turnover ${f.turnover_display}).`;
  const open = `Open items: ${plural(f.open_notices_count, "agency notice")} and ${plural(f.pending_approvals_count, "approval")} waiting in the Weft inbox.`;
  const period = f.to_date ? `${f.month_label} to date` : f.month_label;
  if (f.kind === "monthly") return `Monthly exec report for ${period}: ${people} ${costLine(f)} ${open}`;
  const u = f.upcoming!;
  const payroll = u.next_payday ? `Next payday ${u.next_payday} (${u.next_run_id}), approval due by ${u.next_deadline_display}.` : "No draft pay run is open.";
  const hires = u.hires.length ? `Starting soon: ${u.hires.map((h) => `${h.name} on ${h.start_date}`).join(", ")}.` : "No hires start in the next two weeks.";
  const regs = u.registrations_not_active.length ? `Registrations not active: ${u.registrations_not_active.map((r) => `${r.agency_label} (${r.status.replace(/_/g, " ")})`).join(", ")}.` : "Every state registration is active.";
  return `Monday exec briefing (${f.as_of}): ${payroll} ${hires} ${regs} ${period}: ${people} ${costLine(f)} ${open}`;
}
