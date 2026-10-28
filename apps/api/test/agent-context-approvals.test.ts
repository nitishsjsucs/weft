// The chat context's approvals count (answers, Nitish 2026-10-27): the company line said "pending approvals: 10", a
// count that took in the Inbox's suggestions, while proposals.list for the same person read 8, and the live model
// opened "Eight approvals are pending for Vic Akisole, not ten." The line now counts the approvals waiting on the
// person the run acts for, exactly what their own proposals.list and Inbox Pending tab hold, and the open-loops board
// marks its suggestions so its rows and the count add up. On the rich world, scripted provider only.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { HumanSession, ToolOutcome } from "@weft/contracts";
import { proposals } from "@weft/db";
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
  return { runId: handle.runId, listed: (out.data as { count: number; more: boolean }) };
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
  });

  it("is narrowed with the person's Inbox: a manager's count is her own proposals.list count", async () => {
    const { runId, listed } = await runFor("usr_imani");
    const c = await createChatContextSource(weft.db).chat({ companyId: "cmp_larkspur", runId });
    expect(c.companySummary).toContain(`pending approvals for you: ${listed.count}\n`);
  });
});
