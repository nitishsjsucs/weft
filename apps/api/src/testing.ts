// Test harness (SPEC 9.0): createTestWeft() builds a seeded world on a temp data dir with a frozen clock and the
// scripted provider; uiHeaders() adds x-weft-principal and the generated x-weft-proxy. Re-exported by tests/scenarios/helpers.ts.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelProvider } from "@weft/contracts";
import { seedWorld } from "@weft/seed";
import { createWeft, type Weft } from "./compose";
import type { CreateWeftOptions } from "./assemble";
import { settings, type Db } from "@weft/db";
import { UNTRUSTED_FLAG_SETTING } from "../../../packages/contracts/src/ext/untrusted-flag";

export interface TestWeft extends Weft { uiHeaders(principalId: string): Record<string, string> }
/**
 * `untrustedFlagging`: switches the archived untrusted-content flag (contracts ext/untrusted-flag.ts) on or off after
 * the seed; tests that exercise taint, autoAllow or auto autonomy turn it on. Omitted, the shipped default (off).
 */
export interface CreateTestWeftOptions { seed?: boolean; provider?: ModelProvider; admitRun?: CreateWeftOptions["admitRun"]; untrustedFlagging?: boolean }

let current: TestWeft | null = null;

export async function createTestWeft(opts: CreateTestWeftOptions = {}): Promise<TestWeft> {
  const dataDir = mkdtempSync(join(tmpdir(), "weft-test-"));
  const weft = await createWeft({ dataDir, testMode: true, provider: opts.provider, ...(opts.admitRun ? { admitRun: opts.admitRun } : {}) });
  if (opts.seed ?? true) await seedWorld(weft);
  if (opts.untrustedFlagging !== undefined) await setUntrustedFlagging(weft.db, opts.untrustedFlagging);
  await weft.clock.set("2026-10-26T15:30:00.000Z", 0);
  const close = weft.close.bind(weft);
  const t: TestWeft = Object.assign(weft, {
    uiHeaders: (principalId: string) => ({ "x-weft-principal": principalId, "x-weft-proxy": weft.proxySecret }),
    async close() { await close(); rmSync(dataDir, { recursive: true, force: true }); if (current === t) current = null; },
  });
  current = t;
  return t;
}

/** Switches the archived untrusted-content flag in a test world (a settings row; a reset re-seeds without it). */
export async function setUntrustedFlagging(db: Db, on: boolean): Promise<void> {
  const valueJson = JSON.stringify(on);
  await db.insert(settings).values({ key: UNTRUSTED_FLAG_SETTING, valueJson }).onConflictDoUpdate({ target: settings.key, set: { valueJson } });
}

/** Headers for a proxy-authenticated UI request as `principalId`, using the latest createTestWeft() world. */
export function uiHeaders(principalId: string, weft: Pick<Weft, "proxySecret"> | null = current): Record<string, string> {
  if (!weft) throw new Error("uiHeaders: call createTestWeft() first");
  return { "x-weft-principal": principalId, "x-weft-proxy": weft.proxySecret };
}
