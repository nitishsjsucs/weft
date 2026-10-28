// The chat context's approvals count (answers, Nitish 2026-10-27): the company line said "pending approvals: 10", a
// count that took in the Inbox's suggestions, while proposals.list for the same person read 8, and the live model
// opened "Eight approvals are pending for Vic Akisole, not ten." The line now counts the approvals waiting on the
// person the run acts for: the cards of their own proposals.list and Inbox Pending tab that they can decide (the data
// audit found a manager told of approvals "for you" she could not approve); the rest are counted as waiting on others.
// The open-loops board marks its suggestions so its rows and the counts add up, and the payroll drafts and notices
// lines are shared only with a person who can view payroll and tax. On the rich world, scripted provider only.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import type { HumanSession, ToolOutcome } from "@weft/contracts";
import { proposals, timeOffRequests } from "@weft/db";
import { approvalCardOf } from "@weft/executor";
import { seedWorldProfile } from "@weft/seed/profile";
import { registered } from "../src/agent/chat-allowlist";
import { createChatContextSource } from "../src/routes/agent";
import { createTestWeft, type TestWeft } from "../src/testing";

let weft: TestWeft;

beforeAll(async () => {
  weft = await createTestWeft({ seed: false });
  await seedWorldProfile(weft, "rich");
  await weft.clock.set("2026-10-26T15:30:00.000Z", 0);
}, 120_000);
afterAll(async () => { await weft.close(); });

let n = 0;
/** A chat run for `principalId` with proposals.list, and what that read returns for the pending cards. */
async function runFor(principalId: string) {
  const session = { principalId, companyId: "cmp_larkspur", via: "ui", keyScope: null } as HumanSession;
  const handle = await weft.executor.runs.openChatRun(session, { threadId: null, surface: "human_ui", allowlist: registered(weft.executor.registry, ["proposals.list"])! });
  const out: ToolOutcome = await weft.executor.agent.exec(handle, { callId: `c${++n}`, command: "proposals.list", args: { status: "pending", limit: 20 } });
  if (!(out.ok && out.status === "done")) throw new Error(JSON.stringify(out).slice(0, 300));
  return { runId: handle.runId, listed: (out.data as { count: number; more: boolean; proposals: { id: string; command: string | null }[] }) };
}

describe("the chat context's approvals count", () => {
  it("is the count of approvals waiting on the person, the one proposals.list gives them, with no suggestions in it", async () => {
    const pending = await weft.db.select({ kind: proposals.kind }).from(proposals).where(and(eq(proposals.companyId, "cmp_larkspur"), eq(proposals.status, "pending")));
    const suggestions = pending.filter((p) => p.kind === "suggestion").length;
    expect(suggestions).toBeGreaterThan(0);
    const { runId, listed } = await runFor("usr_dana");
    expect(listed.more).toBe(false);
    expect(listed.count).toBe(pending.length - suggestions);
    const c = await createChatContextSource(weft.db).chat({ companyId: "cmp_larkspur", runId });
    expect(c.actingFor).toContain("Vic Akisole");
    expect(c.companySummary).toContain(`pending approvals for you: ${listed.count}\n`);
    expect(c.companySummary).not.toMatch(/pending approvals: \d/);
    // The board still shows every open loop, and says which are suggestions, so its rows and the count add up.
    expect(c.openLoops).toHaveLength(pending.length);
    expect(c.openLoops.filter((l) => l.title.startsWith("Suggestion: "))).toHaveLength(suggestions);
    expect(c.openLoops.filter((l) => !l.title.startsWith("Suggestion: "))).toHaveLength(listed.count);
    // Each row names who decides it, as its approval card does, never the person it was filed on behalf of: a time-off
    // card routed to Imani Ferreira is hers to decide, though it was filed for Vic.
    const rows = await weft.db.select().from(proposals).where(and(eq(proposals.companyId, "cmp_larkspur"), eq(proposals.status, "pending")));
    for (const l of c.openLoops) expect(l.owner).toBe((await approvalCardOf(weft.db, rows.find((r) => r.id === l.id)!)).approverName ?? "people ops");
    const routedToImani = (await weft.db.select({ id: timeOffRequests.id }).from(timeOffRequests).where(eq(timeOffRequests.approverPrincipalId, "usr_imani"))).map((r) => r.id);
    const imaniCards = rows.filter((r) => r.command === "time_off.decide" && routedToImani.includes((JSON.parse(r.argsJson ?? "{}") as { request_id?: string }).request_id ?? ""));
    for (const r of imaniCards) expect(c.openLoops.find((l) => l.id === r.id)?.owner).toBe("Imani Ferreira");
    expect(c.openLoops.some((l) => /^(usr|agt|rt)_/.test(l.owner))).toBe(false);
  });

  it("proposals.list reads every Inbox tab: suggestions by kind, decided cards of both kinds, and says what a kind filter left out", async () => {
    const session = { principalId: "usr_dana", companyId: "cmp_larkspur", via: "ui", keyScope: null } as HumanSession;
    const handle = await weft.executor.runs.openChatRun(session, { threadId: null, surface: "human_ui", allowlist: registered(weft.executor.registry, ["proposals.list"])! });
    const list = async (args: Record<string, unknown>) => {
      const out: ToolOutcome = await weft.executor.agent.exec(handle, { callId: `c${++n}`, command: "proposals.list", args: { limit: 20, ...args } });
      if (!(out.ok && out.status === "done")) throw new Error(JSON.stringify(out).slice(0, 300));
      return out.data as { kind: string; count: number; other_kind?: number; proposals: { kind: string; status: string }[] };
    };
    const rows = await weft.db.select({ kind: proposals.kind, status: proposals.status }).from(proposals).where(eq(proposals.companyId, "cmp_larkspur"));
    const pendingSuggestions = rows.filter((p) => p.status === "pending" && p.kind === "suggestion").length;
    const approvals = await list({ status: "pending" });
    expect(approvals).toMatchObject({ kind: "action", other_kind: pendingSuggestions });
    const suggestions = await list({ status: "pending", kind: "suggestion" });
    expect(suggestions.count).toBe(pendingSuggestions);
    expect(suggestions.proposals.every((p) => p.kind === "suggestion")).toBe(true);
    const decided = await list({ status: "decided" });
    expect(decided.kind).toBe("all");
    expect(decided.count).toBe(Math.min(20, rows.filter((p) => p.status !== "pending").length));
    expect(decided.proposals.every((p) => p.status !== "pending")).toBe(true);
  });

  it("a manager's count is the cards of her own proposals.list she can decide; the rest wait on others", async () => {
    const { runId, listed } = await runFor("usr_imani");
    expect(listed.more).toBe(false);
    // She holds approve on no domain, so hers are the time-off cards whose request is routed to her.
    const timeOff = listed.proposals.filter((p) => p.command === "time_off.decide");
    const rows = timeOff.length ? await weft.db.select({ args: proposals.argsJson, id: proposals.id }).from(proposals).where(inArray(proposals.id, timeOff.map((p) => p.id))) : [];
    const tors = rows.map((r) => (JSON.parse(r.args ?? "{}") as { request_id: string }).request_id);
    const routed = tors.length ? await weft.db.select({ id: timeOffRequests.id, approver: timeOffRequests.approverPrincipalId }).from(timeOffRequests).where(inArray(timeOffRequests.id, tors)) : [];
    const mine = routed.filter((r) => r.approver === "usr_imani").length;
    const c = await createChatContextSource(weft.db).chat({ companyId: "cmp_larkspur", runId });
    expect(c.companySummary).toContain(`pending approvals for you: ${mine}\n`);
    if (listed.count > mine) expect(c.companySummary).toContain(`pending approvals waiting on others: ${listed.count - mine}\n`);
    else expect(c.companySummary).not.toContain("waiting on others");
  });

  it("shares the payroll drafts and the notices only with a person who can view payroll and tax", async () => {
    const imani = await createChatContextSource(weft.db).chat({ companyId: "cmp_larkspur", runId: (await runFor("usr_imani")).runId });
    expect(imani.companySummary).toContain("open payroll drafts: not shared with your role\n");
    expect(imani.companySummary).toMatch(/open notices: not shared with your role$/m);
    expect(imani.companySummary).not.toMatch(/pay_\d|ntc_\d/);
    const vic = await createChatContextSource(weft.db).chat({ companyId: "cmp_larkspur", runId: (await runFor("usr_dana")).runId });
    expect(vic.companySummary).toMatch(/open payroll drafts: pay_/);
    expect(vic.companySummary).not.toContain("not shared");
  });
});
