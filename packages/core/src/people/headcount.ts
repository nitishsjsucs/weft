// The one headcount definition (contracts ext/fx-headcount.ts) over the database: employees employed on a day, with
// contractors and hires who have not started counted apart. Reports, the exec figures, comms grounding, the chat pack
// and GET /v1/stats all read it from here, so every surface gives the same number for the same day.
import { eq, sql } from "drizzle-orm";
import { workers, type DbTx } from "@weft/db";
import { headcountOf, OFF_ROLL_STATUSES, type Headcount } from "../../../contracts/src/ext/fx-headcount";

export { contractorOn, employedOn, headcountOf, notCountedText, notStartedOn, type Headcount, type RollWorker } from "../../../contracts/src/ext/fx-headcount";

/** The company's headcount on `day` (YYYY-MM-DD, the company's calendar day). */
export async function companyHeadcount(tx: DbTx, companyId: string, day: string): Promise<Headcount> {
  const rows = await tx.select({ type: workers.type, status: workers.status, startDate: workers.startDate, endDate: workers.endDate, workState: workers.workState })
    .from(workers).where(eq(workers.companyId, companyId));
  return headcountOf(rows, day);
}

/**
 * employedOn as a SQL condition on the workers table aliased `w`, for the reports that group in SQL (by state, by
 * department, headcount per period). test/people/headcount.test.ts holds the two to the same people on the seed.
 */
export const employedOnSql = (day: string) =>
  sql`w.type = 'employee' AND w.status NOT IN (${sql.join(OFF_ROLL_STATUSES.map((s) => sql`${s}`), sql`, `)}) AND w.start_date <= ${day} AND (w.end_date IS NULL OR w.end_date >= ${day})`;
