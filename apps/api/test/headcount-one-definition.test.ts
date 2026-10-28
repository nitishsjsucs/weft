// Fix group data-reports, on the rich world at the seed time (Mon Oct 26, 08:30 PT). The same morning read 46 on Home,
// 47 in Reports and the exec briefing, 49 in the chat pack and 51 in the people digest and GET /v1/stats; October's
// payroll cost was $287,078.55 in chat and $267,984.55 in the briefing, which compared October to date with all of
// September ("down 48.4%") and gave the Oct 28, 5 pm PT approval deadline as "2026-10-29". Every surface now reads one
// headcount definition (employees employed today), one payroll cost and one contractor month basis. Scripted only.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { HumanSession, ToolOutcome } from "@weft/contracts";
import { companyHeadcount, employedOnSql } from "@weft/core";
import { PRECHECKS } from "@weft/routines";
import { seedWorldProfile } from "@weft/seed/profile";
import { groundingFacts } from "../../../packages/core/src/comms/send";
import { execFigures, execReportText } from "../../../packages/core/src/parity/exec-report";
import { registered } from "../src/agent/chat-allowlist";
import { digestSources } from "../src/memory/digest";
import { createChatContextSource } from "../src/routes/agent";
import { createTestWeft, type TestWeft } from "../src/testing";

const CO = "cmp_larkspur";
const NOW = "2026-10-26T15:30:00.000Z";
let weft: TestWeft;
beforeAll(async () => {
  weft = await createTestWeft({ seed: false });
  await seedWorldProfile(weft, "rich");
  await weft.clock.set(NOW, 0);
}, 120_000);
afterAll(async () => { await weft.close(); });

const dana: HumanSession = { principalId: "usr_dana", companyId: CO, via: "ui", keyScope: null } as HumanSession;
async function tool<T = Record<string, unknown>>(command: string, args: Record<string, unknown>): Promise<T> {
  const out: ToolOutcome = await weft.executor.human.exec(dana, command, args);
  if (!(out.ok && out.status === "done")) throw new Error(`${command}: ${JSON.stringify(out).slice(0, 300)}`);
  return out.data as T;
}
type Row = Record<string, string | number>;

describe("one headcount on Oct 26", () => {
  it("is 47 employees (CA 22, NY 13, TX 12), with 3 contractors and 3 November hires named apart", async () => {
    const h = await companyHeadcount(weft.db, CO, "2026-10-26");
    expect(h).toEqual({ as_of: "2026-10-26", employees: 47, by_state: { CA: 22, NY: 13, TX: 12 }, contractors: 3, hires_not_started: 3 });
  });

  it("the SQL form of the definition counts the same people as the shared predicate, on any day", async () => {
    for (const day of ["2026-01-01", "2026-06-30", "2026-10-23", "2026-10-24", "2026-10-26", "2026-11-13", "2026-11-14", "2026-12-01"]) {
      const [r] = await weft.db.all<{ c: number }>(sql`SELECT count(*) AS c FROM workers w WHERE w.company_id = ${CO} AND ${employedOnSql(day)}`);
      expect(Number(r!.c), day).toBe((await companyHeadcount(weft.db, CO, day)).employees);
    }
  });

  it("GET /v1/stats, reports.query, the exec figures, comms grounding, the chat pack and the digest all say 47", async () => {
    const stats = (await (await weft.app.request("/v1/stats")).json()) as { employees: number; contractors: number };
    expect(stats).toMatchObject({ employees: 47, contractors: 3 });

    const byState = await tool<{ rows: Row[]; not_counted: unknown }>("reports.query", { metric: "headcount_by_state" });
    expect(Object.fromEntries(byState.rows.map((r) => [r.state, r.employees]))).toEqual({ CA: 22, NY: 13, TX: 12 });
    expect(byState.not_counted).toEqual({ contractors: 3, hires_not_started: 3 });
    const byDept = await tool<{ rows: Row[] }>("reports.query", { metric: "headcount_by_department" });
    expect(byDept.rows.reduce((a, r) => a + Number(r.employees), 0)).toBe(47);

    const weekly = await tool<{ headcount: number; by_state: Record<string, number>; contractors_count: number }>("reports.exec_figures", { kind: "weekly" });
    expect(weekly).toMatchObject({ headcount: 47, by_state: { CA: 22, NY: 13, TX: 12 }, contractors_count: 3 });

    const facts = await groundingFacts(weft.db as never, CO, NOW);
    expect(facts).toMatchObject({ employees_count: 47, contractors_count: 3, hires_not_started_count: 3, by_state: { CA: 22, NY: 13, TX: 12 } });

    const handle = await weft.executor.runs.openChatRun(dana, { threadId: null, surface: "human_ui", allowlist: registered(weft.executor.registry, ["proposals.list"])! });
    const pack = await createChatContextSource(weft.db).chat({ companyId: CO, runId: handle.runId });
    expect(pack.companySummary).toContain("headcount 47 employees on 2026-10-26 (CA 22, NY 13, TX 12); not counted: 3 contractors and 3 hires who have not started yet\n");
    // The deadline in company time with the time: 2026-10-29T00:00:00Z is Wed Oct 28 at 5 pm PT, not "2026-10-29".
    expect(pack.companySummary).toContain("pay_2026_10_30 payday 2026-10-30 approval deadline Wed, Oct 28, 5:00 PM PT");

    const digest = await PRECHECKS.people_digest!({ companyId: CO, now: NOW, triggerRef: "manual:probe", payload: { slot: "manual:probe" } }, weft.executor.readOnly);
    const text = (digest as { derivedArgs: Record<string, { text: string }> }).derivedArgs["comms.send_message"]!.text;
    expect(text).toContain("Weekly people digest: 47 employees on 2026-10-26 by work state (CA 22, NY 13, TX 12). Not counted: 3 contractors and 3 hires who have not started yet.");

    // The memory one-pager and the state dossiers count the same people, not workers by status ("CA 21 active, 2 onboarding").
    const mem = await digestSources(weft.db, CO, NOW, []);
    expect(mem.onePager!.headcount.map((f) => f.text)).toEqual(["47 employees on 2026-10-26", "CA 22 employees", "NY 13 employees", "TX 12 employees",
      "Not counted: 3 contractors and 3 hires who have not started yet"]);
    expect(mem.states.find((x) => x.code === "CA")!.facts[0]!.text).toBe("Employees 22 on 2026-10-26");
  });
});

describe("one payroll cost and one contractor month", () => {
  it("reports.query and reports.breakdown put each contractor payout in the month of its pay date", async () => {
    const cost = await tool<{ rows: Row[] }>("reports.query", { metric: "payroll_cost_by_month", from: "2026-01-01", to: "2026-10-26" });
    const split = await tool<{ rows: Row[] }>("reports.breakdown", { metric: "contractor_vs_employee_cost_by_month", from: "2026-01-01", to: "2026-10-26" });
    const a = Object.fromEntries(cost.rows.map((r) => [r.period, r.contractor_cents]));
    const b = Object.fromEntries(split.rows.map((r) => [r.period, r.contractor_cents]));
    expect(a).toEqual(b);
    // The Sep 30 payouts (delivered Oct 2) are September's cost; October has none yet.
    const [sep] = await weft.db.all<{ c: number }>(sql`SELECT sum(usd_cents) AS c FROM contractor_payments WHERE status = 'paid' AND scheduled_for = '2026-09-30'`);
    expect(Number(sep!.c)).toBeGreaterThan(0);
    expect(a["2026-09"]).toBe(Number(sep!.c));
    expect(a["2026-10"]).toBe(0);
  });

  it("the exec figures give the payroll_cost_by_month total for the same days, contractors included", async () => {
    const monthly = await tool<{ month: string; cost: { total_cost_cents: number; contractor_cents: number } }>("reports.exec_figures", { kind: "monthly" });
    const sep = (await tool<{ rows: Row[] }>("reports.query", { metric: "payroll_cost_by_month", from: "2026-09-01", to: "2026-09-30" })).rows[0]!;
    expect(monthly.month).toBe("2026-09");
    expect(monthly.cost).toMatchObject({ total_cost_cents: sep.total_cents, contractor_cents: sep.contractor_cents });
    const weekly = await tool<{ month: string; cost: { total_cost_cents: number } }>("reports.exec_figures", { kind: "weekly" });
    const oct = (await tool<{ rows: Row[] }>("reports.query", { metric: "payroll_cost_by_month", from: "2026-10-01" })).rows[0]!;
    expect(weekly.month).toBe("2026-10");
    expect(weekly.cost.total_cost_cents).toBe(oct.total_cents);
    expect(oct.period_label).toBe("Oct 2026 (to date)");
  });
});

describe("the exec report on Oct 26", () => {
  it("the monthly report covers September, the last complete month, compared with August with its sign kept", async () => {
    const f = await tool<Record<string, unknown> & { cost_change_pct: string; cost_change_display: string }>("reports.exec_figures", { kind: "monthly" });
    expect(f).toMatchObject({ month: "2026-09", to_date: false, complete: true, unprocessed_runs: [] });
    expect(f.cost_change_pct).not.toBeNull();
    expect(f.cost_change_display).toBe(`${f.cost_change_pct.startsWith("-") ? "" : "+"}${f.cost_change_pct}%`);
  });

  it("the Monday briefing labels October to date, does not compare it with September, and gives the deadline in PT", async () => {
    const f = await tool<Record<string, unknown>>("reports.exec_figures", { kind: "weekly" });
    expect(f).toMatchObject({ month: "2026-10", through: "2026-10-26", to_date: true, complete: false, cost_change_pct: null, cost_change_display: null,
      unprocessed_runs: [{ run_id: "pay_2026_10_30", payday: "2026-10-30", status: "draft" }] });
    expect(f.upcoming).toMatchObject({ next_run_id: "pay_2026_10_30", next_deadline: "2026-10-29T00:00:00.000Z", next_deadline_display: "Wed, Oct 28, 5:00 PM PT" });
    const text = execReportText(await execFigures(weft.db as never, CO, { kind: "weekly", asOf: "2026-10-26" }));
    expect(text).toContain("approval due by Wed, Oct 28, 5:00 PM PT");
    expect(text).toContain("October 2026 to date: 47 employees on 2026-10-26 (CA 22, NY 13, TX 12) and 3 contractors, who are not in the headcount");
    expect(text).toContain("the month is not over and the 2026-10-30 payroll is not processed yet, so it is not compared with September 2026");
    expect(text).toContain("Registrations not active: CO DOR (not registered), CO CDLE (not registered).");
    expect(text).not.toMatch(/CO CO |approval due 2026-10-29|down 48\.4%|at month end/);
  });
});

describe("time off taken", () => {
  it("counts days on or before today as taken and approved days ahead as scheduled", async () => {
    const r = await tool<{ rows: Row[] }>("reports.query", { metric: "time_off_minutes_by_month", from: "2026-01-01", to: "2026-12-31" });
    const minutes = async (from: string, to: string) => Number((await weft.db.all<{ m: number | null }>(sql`SELECT sum(abs(minutes)) AS m FROM time_off_ledger WHERE kind = 'use' AND effective_date BETWEEN ${from} AND ${to}`))[0]?.m ?? 0);
    // Grace's and Oscar's approved Thanksgiving days are ahead: November has nothing taken yet.
    expect(await minutes("2026-11-01", "2026-11-30")).toBeGreaterThan(0);
    expect(r.rows.find((x) => x.period === "2026-11")).toMatchObject({ minutes_used: 0, minutes_scheduled: await minutes("2026-11-01", "2026-11-30") });
    expect(r.rows.find((x) => x.period === "2026-10")).toMatchObject({ minutes_used: await minutes("2026-10-01", "2026-10-26"), minutes_scheduled: await minutes("2026-10-27", "2026-10-31") });
  });
});
