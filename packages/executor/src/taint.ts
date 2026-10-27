// Taint (harness 6.2). run_taint is written only here. Every exec reads it fresh inside the call.
// Untrusted-content flagging is archived (Nitish, 2026-10-26; contracts ext/untrusted-flag.ts): while the company
// setting is off (the default) no run is ever tainted. initTaint writes a clean row, markTainted writes nothing,
// readTaint reads every run as clean (a row marked before the switch included), and threadTaint (runs.ts) gives a
// follow-up nothing. Untrusted text is still wrapped with the run nonce (untrusted.ts): the model reads it as data.
import { eq, sql } from "drizzle-orm";
import { runTaint, type DbTx } from "@weft/db";
import { UNTRUSTED_FLAG_DEFAULT, UNTRUSTED_FLAG_SETTING } from "../../contracts/src/ext/untrusted-flag";
import { readSetting } from "./store";

export interface TaintState { tainted: boolean; taintedBy: string | null; sinceStep: number | null }

const CLEAN: TaintState = { tainted: false, taintedBy: null, sinceStep: null };

/** Whether untrusted-content flagging is on (settings row agent.untrusted_flagging; a missing row is off). */
export async function untrustedFlagging(db: DbTx): Promise<boolean> {
  return (await readSetting<unknown>(db, UNTRUSTED_FLAG_SETTING, UNTRUSTED_FLAG_DEFAULT)) === true;
}

export async function readTaint(db: DbTx, runId: string): Promise<TaintState> {
  if (!(await untrustedFlagging(db))) return { ...CLEAN };
  const [row] = await db.select().from(runTaint).where(eq(runTaint.runId, runId)).limit(1);
  return row ? { tainted: row.tainted, taintedBy: row.taintedBy, sinceStep: row.sinceStep } : { ...CLEAN };
}

/** Initial row at run open. With flagging off the run opens clean whatever its source. */
export async function initTaint(tx: DbTx, runId: string, by: string | null): Promise<void> {
  const src = by !== null && (await untrustedFlagging(tx)) ? by : null;
  await tx.insert(runTaint).values({ runId, tainted: src !== null, taintedBy: src, sinceStep: src !== null ? 0 : null });
}

/**
 * Marks the run tainted. The first source is kept; later sources do not overwrite it. Returns whether it marked the
 * run: false while flagging is off, and the caller then leaves its call scope clean too.
 */
export async function markTainted(tx: DbTx, runId: string, by: string, step: number): Promise<boolean> {
  if (!(await untrustedFlagging(tx))) return false;
  await tx.run(sql`INSERT INTO run_taint (run_id, tainted, tainted_by, since_step) VALUES (${runId}, 1, ${by}, ${step})
    ON CONFLICT(run_id) DO UPDATE SET tainted = 1, tainted_by = COALESCE(run_taint.tainted_by, excluded.tainted_by),
    since_step = COALESCE(run_taint.since_step, excluded.since_step)`);
  // Read-only mirror for the UI (agent_runs belongs to the brain; the row may not exist yet).
  await tx.run(sql`UPDATE agent_runs SET tainted = 1, tainted_by = COALESCE(tainted_by, ${by}) WHERE id = ${runId}`);
  return true;
}
