// Who decides a proposal and who its card names (packages/contracts/src/ext/fx-approvals.ts). The audit found every
// pending card naming the routine owner (Nitish) as its approver while the time-off request it decides was routed to the
// worker's manager, and that manager (people: view) could not decide it from the Inbox although time_off.decide lets
// her decide a direct report's request. Now the card names the routed approver, the routed manager decides it with
// people: view, and nothing else widens. Base world; the requests are found by their routing, not by seeded ids.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { HumanSession, ToolOutcome } from "@weft/contracts";
import { principals, proposals, timeOffRequests, workers } from "@weft/db";
import { approvalCardOf } from "@weft/executor";
import { createTestWeft, type TestWeft } from "../src/testing";

let weft: TestWeft;
const session = (principalId: string): HumanSession => ({ principalId, companyId: "cmp_larkspur", via: "ui", keyScope: null } as HumanSession);

let r: Awaited<ReturnType<typeof routing>>;
beforeAll(async () => { weft = await createTestWeft(); r = await routing(); });
afterAll(async () => { await weft.close(); });

let n = 0;
/** What Nitish's chat run files: the agent's call is a proposal on behalf of Nitish. */
async function propose(command: string, args: unknown): Promise<string> {
  const handle = await weft.executor.runs.openChatRun(session("usr_dana"), { threadId: null, surface: "human_ui" });   // no allowlist: a test handle
  const out: ToolOutcome = await weft.executor.agent.exec(handle, { callId: `d${++n}`, command, args });
  if (!(out.ok && out.status === "pending_approval")) throw new Error(JSON.stringify(out).slice(0, 300));
  return out.proposalId;
}
const decide = async (who: string, id: string, decision: "approve" | "deny") => {
  const res = await weft.app.request(`/v1/proposals/${id}/${decision}`, { method: "POST", headers: { ...weft.uiHeaders(who), "content-type": "application/json" }, body: JSON.stringify(decision === "deny" ? { reasonCode: "not_needed" } : {}) });
  return { status: res.status, body: (await res.json()) as { ok?: boolean; code?: string; proposal?: { status: string; decidedBy: string } } };
};
const card = async (id: string) => approvalCardOf(weft.db, (await weft.db.select().from(proposals).where(eq(proposals.id, id)).limit(1))[0]!);

/** A manager with a Weft login, the pending requests routed to her for her direct reports, and one routed elsewhere. */
async function routing() {
  const ws = await weft.db.select({ id: workers.id, managerId: workers.managerId }).from(workers);
  const reqs = await weft.db.select().from(timeOffRequests).where(eq(timeOffRequests.status, "pending"));
  const people = await weft.db.select().from(principals).where(and(eq(principals.kind, "human"), eq(principals.role, "manager")));
  for (const m of people) {
    const direct = reqs.filter((r) => r.approverPrincipalId === m.id && ws.find((w) => w.id === r.workerId)?.managerId === m.workerId);
    const clean = direct.find((r) => !(JSON.parse(r.checksJson) as { severity: string }[]).some((c) => c.severity === "block"));
    const elsewhere = reqs.find((r) => r.approverPrincipalId !== m.id && ws.find((w) => w.id === r.workerId)?.managerId !== m.workerId);
    const report = ws.find((w) => w.managerId === m.workerId);
    if (clean && elsewhere && report) return { manager: m, clean, elsewhere, report: report.id };
  }
  throw new Error("no manager with a clean request routed to them");
}

describe("a time-off card's approver", () => {
  it("an admin, holding approve on people, still decides a card routed to the manager", async () => {
    const id = await propose("time_off.decide", { request_id: r.clean.id, decision: "deny", note: "Not this week" });
    expect((await card(id)).approverName).toBe(r.manager.display);
    const out = await decide("usr_dana", id, "deny");
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(out.body.proposal).toMatchObject({ status: "denied", decidedBy: "usr_dana" });
    const [still] = await weft.db.select({ status: timeOffRequests.status }).from(timeOffRequests).where(eq(timeOffRequests.id, r.clean.id));
    expect(still!.status).toBe("pending");
  });

  it("is the request's routed approver, who decides it with people: view", async () => {
    expect(JSON.parse(r.manager.grantsJson).people).toBe("view");
    const id = await propose("time_off.decide", { request_id: r.clean.id, decision: "approve", note: "Covered" });
    expect((await card(id)).approverName).toBe(r.manager.display);
    const listed = await weft.executor.human.exec(session(r.manager.id), "proposals.get", { proposal_ids: [id] });
    expect(listed.ok && listed.status === "done" && (listed.data as { proposals: { approver_name: string }[] }).proposals[0]!.approver_name).toBe(r.manager.display);
    // The Inbox and Home read who decides it from the route (viewerDecides), with the same rule.
    const viewer = async (who: string) => ((await (await weft.app.request(`/v1/proposals/${id}`, { headers: weft.uiHeaders(who) })).json()) as { viewerDecides: boolean }).viewerDecides;
    expect(await viewer(r.manager.id)).toBe(true);
    expect(await viewer("usr_dana")).toBe(true);
    const [hr] = await weft.db.select().from(principals).where(eq(principals.role, "hr_manager"));
    expect(await viewer(hr!.id)).toBe(false);
    const page = (await (await weft.app.request("/v1/proposals?status=pending&limit=100", { headers: weft.uiHeaders(r.manager.id) })).json()) as { data: { id: string; viewerDecides: boolean }[] };
    expect(page.data.find((p) => p.id === id)?.viewerDecides).toBe(true);
    const out = await decide(r.manager.id, id, "approve");
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(out.body.proposal).toMatchObject({ status: "executed", decidedBy: r.manager.id });
    const [after] = await weft.db.select().from(timeOffRequests).where(eq(timeOffRequests.id, r.clean.id));
    expect(after).toMatchObject({ status: "approved", decidedBy: r.manager.id });
    expect((await card(id)).approverName).toBe(r.manager.display);   // decided: the person who decided it
  });

  it("gives nobody else a new right: not the manager on a request routed elsewhere or on another people card, not an HR manager", async () => {
    const elsewhere = await propose("time_off.decide", { request_id: r.elsewhere.id, decision: "deny", note: "Overlaps the launch" });
    expect((await card(elsewhere)).approverName).not.toBe(r.manager.display);
    expect((await decide(r.manager.id, elsewhere, "approve")).body).toMatchObject({ code: "WRONG_ROLE" });
    expect((await decide(r.manager.id, elsewhere, "deny")).body).toMatchObject({ code: "WRONG_ROLE" });
    const [hr] = await weft.db.select().from(principals).where(eq(principals.role, "hr_manager"));
    expect((await decide(hr!.id, elsewhere, "approve")).body).toMatchObject({ code: "WRONG_ROLE" });
    const profile = await propose("people.set_pay_rate", { worker_id: r.report, amount_cents: 15_000_000, effective_from: "2026-12-01" });
    expect((await decide(r.manager.id, profile, "approve")).body).toMatchObject({ code: "WRONG_ROLE" });
    const page = (await (await weft.app.request("/v1/proposals?status=pending&limit=100", { headers: weft.uiHeaders(r.manager.id) })).json()) as { data: { id: string; viewerDecides: boolean }[] };
    expect(page.data.filter((p) => [elsewhere, profile].includes(p.id)).every((p) => p.viewerDecides === false)).toBe(true);
  });
});

describe("any other card's approver", () => {
  it("is everyone who holds approve on its domain, never the person it was filed for", async () => {
    const id = await propose("people.set_pay_rate", { worker_id: r.report, amount_cents: 15_100_000, effective_from: "2026-12-15" });
    const people = (await weft.db.select().from(principals).where(eq(principals.kind, "human"))).filter((p) => JSON.parse(p.grantsJson).people === "approve");
    const shown = (await card(id)).approverName ?? "";
    for (const p of people) expect(shown).toContain(p.display);
    const [filed] = await weft.db.select().from(proposals).where(eq(proposals.id, id));
    const [asker] = await weft.db.select().from(principals).where(eq(principals.id, filed!.onBehalfOf!));
    if (!people.some((p) => p.id === asker!.id)) expect(shown).not.toContain(asker!.display);
  });
});
