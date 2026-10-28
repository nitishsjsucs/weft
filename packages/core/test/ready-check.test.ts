// The New Hire Ready Check asks for the accounts the hire's department gets (GitHub only for Engineering and Hardware,
// as IT provisioning creates them), and the I-9 is HR's, as the checklist task says.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { itAccounts, workers, type Db } from "@weft/db";
import { readyCheck } from "../src/parity/ready-check";
import { buildFixtureWorld, CO, openTempDb, TS } from "./payroll/fixture-world";

let db: Db;
let close: () => Promise<void>;
let ids: string[];

beforeAll(async () => {
  const t = await openTempDb();
  db = t.db; close = t.close;
  ids = (await buildFixtureWorld(db)).all.slice(0, 2);
  // Two hires starting tomorrow, one in Go-to-market and one in Engineering, each with Google Workspace and chat only.
  for (const [k, id] of ids.entries()) {
    await db.update(workers).set({ status: "onboarding", startDate: "2026-10-27", departmentId: k === 0 ? "dpt_gtm" : "dpt_engineering" }).where(eq(workers.id, id));
    for (const system of ["google_ws", "chat"]) await db.insert(itAccounts).values({ id: `ita_${k}${system}`, workerId: id, system, handle: `h${k}`, status: "active" });
  }
});
afterAll(async () => { await close(); });

describe("ready check accounts", () => {
  it("GitHub is required only of an Engineering or Hardware hire", async () => {
    const r = await readyCheck(db, CO, TS.slice(0, 10), { businessDays: 3 });
    const by = new Map(r.hires.map((h) => [h.worker_id, h]));
    expect(by.get(ids[0]!)!.items.find((x) => x.item === "accounts_active")!.ok).toBe(true);
    expect(by.get(ids[1]!)!.items.find((x) => x.item === "accounts_active")!.ok).toBe(false);
    expect(by.get(ids[0]!)!.items.find((x) => x.item === "i9_done")!.owner).toBe("HR");
  });
});
