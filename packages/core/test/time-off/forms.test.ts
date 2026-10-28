// Time-off amounts in the forms people ask for (fix group read-figures): minutes, hours and 8-hour days, rounded to
// two places, and request totals per worker and policy.
import { describe, expect, it } from "vitest";
import { balanceForms, daysOf, hoursOf, REQUEST_TOTALS_BY, requestBalance, requestTotals, shownAvailable, timeForms, workerRef } from "../../src/time-off/forms";

describe("time-off forms", () => {
  it("converts minutes to hours and days of 480 minutes, two decimals", () => {
    expect([hoursOf(3_293), daysOf(3_293)]).toEqual([54.88, 6.86]);
    expect([hoursOf(5_340), daysOf(5_340)]).toEqual([89, 11.13]);
    expect([hoursOf(240), daysOf(240)]).toEqual([4, 0.5]);
    expect([hoursOf(0), daysOf(0)]).toEqual([0, 0]);
    expect(timeForms("requested", 1_440)).toEqual({ requested_hours: 24, requested_days: 3 });
  });

  it("gives a balance's available, used and held amounts in hours and days", () => {
    expect(balanceForms({ availableMinutes: 5_340, usedMinutes: 480, holdsMinutes: 1_440 })).toEqual({
      available_hours: 89, available_days: 11.13, used_hours: 8, used_days: 1, holds_hours: 24, holds_days: 3,
    });
  });

  it("gives a request's policy balance now and without that request, from today's available and what it holds", () => {
    expect(requestBalance(5_340, 1_440)).toEqual({ balance_now: { minutes: 5_340, hours: 89, days: 11.13 }, balance_without_this_request: { minutes: 6_780, hours: 113, days: 14.13 } });
    expect(requestBalance(960, 0)).toEqual({ balance_now: { minutes: 960, hours: 16, days: 2 }, balance_without_this_request: { minutes: 960, hours: 16, days: 2 } });
    // No ledger for the worker and policy: null, never a zero balance.
    expect(requestBalance(null, 480)).toEqual({ balance_now: null, balance_without_this_request: null });
  });

  it("two pending requests on one policy share the balance now; each adds back only its own minutes", () => {
    // 8,220 available today after holds of 1,440 (A) and 960 (B): A's figure without it is 9,660 and B's is 9,180.
    // Neither is a running balance: 9,660 is not "before A and B" (that is 10,620).
    const a = requestBalance(8_220, 1_440), b = requestBalance(8_220, 960);
    expect([a.balance_now, b.balance_now]).toEqual([{ minutes: 8_220, hours: 137, days: 17.13 }, { minutes: 8_220, hours: 137, days: 17.13 }]);
    expect([a.balance_without_this_request, b.balance_without_this_request]).toEqual([{ minutes: 9_660, hours: 161, days: 20.13 }, { minutes: 9_180, hours: 153, days: 19.13 }]);
    expect(Object.keys(a)).toEqual(["balance_now", "balance_without_this_request"]);
  });

  it("totals requests overall, and per worker and policy only when asked, largest first", () => {
    const rows = [
      { workerId: "wrk_1", policyId: "top_vac", requestedMinutes: 1_440, status: "approved" },
      { workerId: "wrk_2", policyId: "top_sick", requestedMinutes: 240, status: "taken" },
      { workerId: "wrk_1", policyId: "top_sick", requestedMinutes: 480, status: "pending" },
    ];
    const name = (id: string) => `W ${id}`, policy = (id: string) => `P ${id}`;
    const status = (s: string, minutes: number, count = 1) => ({ [s]: { count, requested_minutes: minutes, requested_hours: minutes / 60, requested_days: minutes / 480 } });
    expect(requestTotals(rows, [], name, policy)).toEqual({ totals: { count: 3, requested_minutes: 2_160, requested_hours: 36, requested_days: 4.5, by_status: { ...status("pending", 480), ...status("approved", 1_440), ...status("taken", 240) } } });
    const t = requestTotals(rows, [...REQUEST_TOTALS_BY], name, policy);
    expect(t.by_worker).toEqual([
      { worker: "W wrk_1", count: 2, requested_minutes: 1_920, requested_hours: 32, requested_days: 4, by_status: { ...status("pending", 480), ...status("approved", 1_440) } },
      { worker: "W wrk_2", count: 1, requested_minutes: 240, requested_hours: 4, requested_days: 0.5, by_status: status("taken", 240) },
    ]);
    expect(t.by_policy).toEqual([
      { policy: "P top_vac", count: 1, requested_minutes: 1_440, requested_hours: 24, requested_days: 3, by_status: status("approved", 1_440) },
      { policy: "P top_sick", count: 2, requested_minutes: 720, requested_hours: 12, requested_days: 1.5, by_status: { ...status("pending", 480), ...status("taken", 240) } },
    ]);
  });

  it("denied and cancelled requests are not time off: split out by status, never in count or hours, unless the read asked for that status", () => {
    // Oscar's 56 h read was 24 approved, 24 taken and 8 denied: the total is 48 h, the denied 8 h stays in by_status.
    const rows = [
      { workerId: "wrk_9", policyId: "top_vac", requestedMinutes: 1_440, status: "approved" },
      { workerId: "wrk_9", policyId: "top_vac", requestedMinutes: 1_440, status: "taken" },
      { workerId: "wrk_9", policyId: "top_vac", requestedMinutes: 480, status: "denied" },
    ];
    const t = requestTotals(rows, ["worker"], (id) => id, (id) => id) as { totals: Record<string, unknown>; by_worker: Record<string, unknown>[] };
    expect(t.totals).toMatchObject({ count: 2, requested_hours: 48, note: "count and hours leave out 1 denied or cancelled requests; by_status lists every status" });
    expect(t.by_worker[0]).toMatchObject({ count: 2, requested_hours: 48, by_status: { denied: { count: 1, requested_hours: 8 } } });
    const denied = requestTotals(rows.slice(2), [], (id) => id, (id) => id, { oneStatus: true }) as { totals: Record<string, unknown> };
    expect(denied.totals).toMatchObject({ count: 1, requested_hours: 8 });
    expect(denied.totals).not.toHaveProperty("note");
  });

  it("shows available never below the policy's floor, with what open requests hold beyond it apart", () => {
    // Ben: 0 unlocked, a 480-minute hold for a sick request blocked by the waiting period, a policy with no negative balance.
    expect(shownAvailable(-480, 0)).toEqual({ available: 0, overHeld: 480 });
    expect(shownAvailable(-480, 240)).toEqual({ available: -240, overHeld: 240 });
    expect(shownAvailable(960, 0)).toEqual({ available: 960, overHeld: 0 });
  });

  it("names a worker with the demo marker and the short id", () => {
    expect(workerRef({ id: "wrk_0010", firstName: "Ruth", lastName: "Okoro", preferredName: null })).toBe("Ruth Okoro (wrk_0010)");
  });
});

describe("holidaysNote", async () => {
  const { holidaysNote } = await import("../../src/commands/time-off");
  it("names the holidays a request spans and that they charge nothing", () => {
    const days = [{ date: "2026-11-23", holiday: false }, { date: "2026-11-26", holiday: true }, { date: "2026-11-27", holiday: true }];
    expect(holidaysNote(days)).toBe("Nov 26 and Nov 27 are company holidays, charged 0 hours");
    expect(holidaysNote(days.slice(0, 2))).toBe("Nov 26 is a company holiday, charged 0 hours");
    expect(holidaysNote(days.slice(0, 1))).toBeNull();
  });
});
