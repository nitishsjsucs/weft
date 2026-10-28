// The compliance calendar derives notice reply deadlines and the open enrollment close on every read, so a notice
// stored after the last refresh (the rich seed files its agency letters after the base calendar refresh) is on the
// calendar at once, and a later refresh stores the same row under its own id without a duplicate.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { notices, openEnrollment, workers, type Db } from "@weft/db";
import { idMinter } from "../src/shared/ids";
import { listCalendar, refreshCalendar } from "../src/compliance/calendar";
import { buildFixtureWorld, CO, openTempDb, TS } from "./payroll/fixture-world";

let db: Db;
let close: () => Promise<void>;
const TODAY = TS.slice(0, 10);

beforeAll(async () => {
  const t = await openTempDb();
  db = t.db; close = t.close;
  const ids = await buildFixtureWorld(db);
  await db.insert(notices).values({ id: "ntc_0009", companyId: CO, agency: "ca_edd", kind: "benefit_charge", formCode: "DE 428T", title: "Notice of benefit charges", receivedAt: "2026-09-21T16:00:00.000Z", respondBy: "2026-11-20", status: "in_review", fileName: "de428t.txt", bodyText: "Charges." });
  const active = (await db.select({ id: workers.id, status: workers.status }).from(workers)).filter((w) => w.status === "active").slice(0, 2);
  await db.insert(openEnrollment).values([{ id: "oen_0001", workerId: active[0]!.id, planYear: 2027, status: "elected", electedAt: TS }, { id: "oen_0002", workerId: active[1]!.id, planYear: 2027, status: "not_started" }]);
  expect(ids.all.length).toBeGreaterThan(2);
});
afterAll(async () => { await close(); });

describe("derived calendar rows", () => {
  it("a notice with a respond-by date and no stored row is on the calendar, and so is the open enrollment close", async () => {
    const rows = await listCalendar(db, CO, TODAY, { from: "2026-11-01", to: "2026-11-30" });
    expect(rows.find((r) => r.kind === "notice_response")).toMatchObject({ id: "cal_ntc_0009", subjectRef: "ntc_0009", dueOn: "2026-11-20", status: "upcoming", agency: "ca_edd" });
    expect(rows.find((r) => r.kind === "benefits_window_close")).toMatchObject({ id: "cal_oe_2027", dueOn: "2026-11-13", status: "upcoming", title: "Open enrollment for the 2027 plan year closes (1 of 2 employees have not chosen)" });
    expect((await listCalendar(db, CO, TODAY, { kind: "notice_response" })).map((r) => r.id)).toEqual(["cal_ntc_0009"]);
  });
  it("after a refresh stores the notice row, the read shows it once, under the stored id", async () => {
    await refreshCalendar(db, { newId: idMinter(db) as (p: string) => Promise<string>, now: TS }, CO, TODAY);
    const replies = await listCalendar(db, CO, TODAY, { kind: "notice_response" });
    expect(replies).toHaveLength(1);
    expect(replies[0]!.id).toMatch(/^cal_\d{4}$/);
    expect(replies[0]).toMatchObject({ subjectRef: "ntc_0009", dueOn: "2026-11-20" });
  });
  it("a 1099-NEC with no US contractor to report reads waived, and comes back once a US contractor is engaged", async () => {
    const nec = async () => (await listCalendar(db, CO, TODAY, { kind: "filing" })).find((r) => r.form === "1099_nec");
    expect(await nec()).toMatchObject({ status: "waived", title: "Form 1099-NEC for 2026 (not required: no US contractors)" });
    await db.insert(workers).values({ id: "wrk_0950", companyId: CO, employeeNumber: "CTR-0950", type: "contractor", workerType: "us_contractor", status: "active", firstName: "Dana", lastName: "Example", workEmail: "dana@larkspur.example", title: "Designer", timezone: "America/Los_Angeles", country: "US", startDate: "2026-03-01", endDate: null, createdAt: TS, updatedAt: TS });
    expect(await nec()).toMatchObject({ status: "upcoming", title: "Form 1099-NEC for 2026" });
  });
  it("the open enrollment close reads done once everyone has chosen, or once it has passed", async () => {
    expect((await listCalendar(db, CO, "2026-11-14", { kind: "benefits_window_close" }))[0]).toMatchObject({ status: "done" });
  });
});
