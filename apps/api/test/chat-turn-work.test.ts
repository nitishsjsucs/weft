// The chat turn's work line on the server (UI revamp features 2 and 4; contracts ext/chat-turn.ts): the run trace
// carries `work`, the time the run worked and what it read, changed, failed and left waiting, counted by code from the
// run's own steps and the proposals it filed, never from model text. Base world, scripted provider.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { RunTrace } from "@weft/contracts";
import { defaultScriptsDir, scriptedProvider, type WeftAgentRuntime } from "@weft/agent";
import { settings } from "@weft/db";
import { EMPTY_CURSOR, type AssistInput, type AssistRunAccepted } from "../../../packages/contracts/src/ext/assist";
import type { ChatTurnTraceExtras } from "../../../packages/contracts/src/ext/chat-turn";
import { createTestWeft, type TestWeft } from "../src/testing";

let weft: TestWeft;
beforeAll(async () => { weft = await createTestWeft({ provider: scriptedProvider({ scriptsDir: defaultScriptsDir() }) }); }, 120_000);
afterAll(async () => { await weft.close(); });

const page = (route: string): AssistInput => ({ screen: { route, title: "Weft", tab: null, items: [], intents: [], truncated: false, viewport: [1440, 900] }, cursor: EMPTY_CURSOR, records: [], trail: [] });
type Trace = RunTrace & ChatTurnTraceExtras & { cards: { proposalId: string; status: string }[]; handoff?: { to: string | null } | null };
const agent = () => weft.agent as unknown as WeftAgentRuntime;
const trace = async (id: string) => (await (await weft.app.request(`/v1/agent/runs/${id}/trace`, { headers: weft.uiHeaders("usr_dana") })).json()) as Trace;
async function ask(text: string, route: string, x: Record<string, unknown> = {}): Promise<Trace> {
  const res = await weft.app.request("/v1/agent/runs", { method: "POST", headers: { ...weft.uiHeaders("usr_dana"), "content-type": "application/json" }, body: JSON.stringify({ pageContext: null, text, recipe: "assist", assist: page(route), source: "panel", ...x }) });
  const accepted = (await res.json()) as AssistRunAccepted;
  expect(res.status, JSON.stringify(accepted)).toBe(202);
  await agent().settled(accepted.runId);
  const t = await trace(accepted.runId);
  if (!t.handoff?.to) return t;
  await agent().settled(t.handoff.to);
  return trace(t.handoff.to);
}

describe("the trace's work counts", () => {
  it("a grounded answer: the time it worked and the one record it read, the answer's own call left out", async () => {
    const t = await ask("How many paychecks need review on this draft?", "/app/payroll/pay_2026_10_30");
    expect(t.run.status).toBe("done");
    expect(t.work).toBeTruthy();
    const w = t.work!;
    expect(w.ms).not.toBeNull();
    expect(w.ms!).toBeGreaterThanOrEqual(0);
    expect(w.roundStartedAt).toBeNull();
    expect(w).toMatchObject({ reads: 1, changes: 0, pending: 0, failed: 0, steps: 1 });
    // It is the steps' own wall-clock span, never the simulated clock the run row keeps.
    const times = t.steps.map((s) => Date.parse(s.createdAt));
    expect(w.ms).toBe(Math.max(...times) - Math.min(...times));
  });

  it("a task that filed a change counts it as needing the person, and stops counting it once decided", async () => {
    await weft.db.insert(settings).values({ key: "agent.chat_can_propose", valueJson: "true" }).onConflictDoUpdate({ target: settings.key, set: { valueJson: "true" } });
    try {
      const t = await ask("Pay Hollis an off-cycle bonus for the October 1 to 15 period", "/app/people/wrk_0042", { threadId: "thr_chatturnwork0000001" });
      expect(t.run.status).toBe("waiting");
      const pending = t.cards.filter((c) => c.status === "pending").length;
      expect(pending).toBeGreaterThan(0);
      expect(t.work!.pending).toBe(pending);
      expect(t.work!.ms).not.toBeNull();
      const id = t.cards.find((c) => c.status === "pending")!.proposalId;
      const deny = await weft.app.request(`/v1/proposals/${id}/deny`, { method: "POST", headers: { ...weft.uiHeaders("usr_dana"), "content-type": "application/json" }, body: JSON.stringify({ reasonCode: "not_needed", note: null }) });
      expect(deny.status, await deny.clone().text()).toBeLessThan(300);
      expect((await trace(t.run.id)).work!.pending).toBe(pending - 1);
    } finally { await weft.db.delete(settings).where(sql`${settings.key} = 'agent.chat_can_propose'`); }
  });
});
