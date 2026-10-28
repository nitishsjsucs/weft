// /v1 stats (public): live counts for the landing page and Home. Owner: t2-world.
import { Hono } from "hono";
import { sql } from "drizzle-orm";
import type { Stats } from "@weft/contracts";
import { headcountOf, ptDateOf } from "@weft/core";
import { workers } from "@weft/db";
import type { Weft, WeftEnv } from "../http/context";

export const SIMULATED_AGENCIES = 7;

export function statsRoutes(weft: Weft): Hono<WeftEnv> {
  const r = new Hono<WeftEnv>();
  r.get("/v1/stats", async (c) => {
    const count = async (q: ReturnType<typeof sql>) => Number((await weft.db.all<{ n: number }>(q))[0]?.n ?? 0);
    // Employees employed today and contractors engaged today: the one headcount definition (core people/headcount.ts),
    // so the landing page and stats.json say what Home, Reports and the digest say. Hires who have not started and
    // leavers past their last day are not employees yet or any more.
    const h = headcountOf(await weft.db.select({ type: workers.type, status: workers.status, startDate: workers.startDate, endDate: workers.endDate, workState: workers.workState }).from(workers), ptDateOf(weft.clock.now()));
    const body: Stats = {
      employees: h.employees,
      contractors: h.contractors,
      simulatedAgencies: SIMULATED_AGENCIES,
      runsLogged: await count(sql`SELECT COUNT(*) AS n FROM agent_runs`),
      actionsLogged: await count(sql`SELECT COUNT(*) AS n FROM actions`),
      realAgenciesContacted: 0,
      payrollsProcessed: await count(sql`SELECT COUNT(*) AS n FROM payroll_runs WHERE status = 'processed'`),
    };
    return c.json(body);
  });
  return r;
}
