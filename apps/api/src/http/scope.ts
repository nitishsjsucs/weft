// The read scope for routes that read the database directly instead of running a read command (the commands narrow
// themselves through packages/core/src/people/scope.ts). Same rule on every surface: the People and payroll roles
// read every record; anyone else (a manager first) reads full records only for themself and their direct and
// indirect reports. A domain the person's grants close (payroll: none, tax: none, benefits: none) closes every read
// in it, for every role: a payroll admin with benefits: none reads no benefits route, as benefits.* refuses them.
import type { Context } from "hono";
import { and, eq } from "drizzle-orm";
import { Forbidden } from "@weft/contracts";
import { readScopeFor, type ReadScope } from "@weft/core";
import { principals } from "@weft/db";
import type { Weft, WeftEnv } from "./context";

/** The narrowing for the session's person, or null when they read full records. */
export function viewerScope(weft: Weft, c: Context<WeftEnv>): Promise<ReadScope | null> {
  const s = c.var.session;
  return readScopeFor(weft.db, s?.companyId ?? "cmp_larkspur", s?.principalId ?? null);
}

/**
 * Refuses the session's person when their grants close `domain`, as the executor refuses the same read as a command
 * ("needs view on tax; the effective grant is none"). Read from the person's own grants, so it holds for the roles
 * readScopeFor does not narrow (admin, payroll_admin, hr_manager) too. An unknown principal holds no grant.
 */
export async function needDomain(weft: Weft, c: Context<WeftEnv>, domain: string, what: string): Promise<void> {
  const s = c.var.session;
  if (!s) return;
  const [p] = await weft.db.select({ display: principals.display, grantsJson: principals.grantsJson }).from(principals)
    .where(and(eq(principals.id, s.principalId), eq(principals.companyId, s.companyId))).limit(1);
  let grant: string | undefined;
  try { grant = (JSON.parse(p?.grantsJson ?? "{}") as Record<string, string>)[domain]; } catch { grant = undefined; }
  if (!grant || grant === "none") {
    throw new Forbidden(`${p?.display ?? s.principalId} cannot view ${what}: the ${domain} domain is not shared with their role`, { code: "NOT_PERMITTED", domain });
  }
}
