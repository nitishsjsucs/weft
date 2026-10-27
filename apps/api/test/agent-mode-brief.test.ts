// Agent mode's dialogue summary on the server (UI revamp feature 1; contracts ext/agent-mode.ts): once a run has
// answered, its trace carries `brief`, the grounded answer's opening sentences cut to four lines, with what still waits
// for a decision added from the stored cards the run filed. The panel keeps the full answer (run.summary). Base world,
// scripted provider.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { RunTrace } from "@weft/contracts";
import { defaultScriptsDir, scriptedProvider, type Script, type WeftAgentRuntime } from "@weft/agent";
import { settings } from "@weft/db";
import { EMPTY_CURSOR, type AssistInput, type AssistRunAccepted, type AssistTraceExtras } from "../../../packages/contracts/src/ext/assist";
import { DIALOGUE_SUMMARY, type AgentModeTraceExtras } from "../../../packages/contracts/src/ext/agent-mode";
import { createTestWeft, type TestWeft } from "../src/testing";

const fc = (name: string, args: unknown) => ({ type: "function_call" as const, name, arguments: args });
const INLINE: Record<string, Script> = {
  assist_zz_brief_long: { match: "^zz brief long", agents: { main: [{ output: [fc("ui__say", { text: "Payroll runs in three parts this month. The draft is checked first.\n\n- Then a person approves it.\n- Then the bank pays it." })] }] } },
};

let weft: TestWeft;
beforeAll(async () => { weft = await createTestWeft({ provider: scriptedProvider({ scriptsDir: defaultScriptsDir(), scripts: INLINE }) }); }, 120_000);
afterAll(async () => { await weft.close(); });

const page = (route: string): AssistInput => ({ screen: { route, title: "Weft", tab: null, items: [], intents: [], truncated: false, viewport: [1440, 900] }, cursor: EMPTY_CURSOR, records: [], trail: [] });
type Trace = RunTrace & AssistTraceExtras & AgentModeTraceExtras & { cards: { proposalId: string; headline: string; status: string }[] };
const agent = () => weft.agent as unknown as WeftAgentRuntime;
async function ask(text: string, a: AssistInput, x: Record<string, unknown> = {}): Promise<{ accepted: AssistRunAccepted; t: Trace }> {
  const res = await weft.app.request("/v1/agent/runs", { method: "POST", headers: { ...weft.uiHeaders("usr_dana"), "content-type": "application/json" }, body: JSON.stringify({ pageContext: null, text, recipe: "assist", assist: a, ...x }) });
  const accepted = (await res.json()) as AssistRunAccepted;
  expect(res.status, JSON.stringify(accepted)).toBe(202);
  await agent().settled(accepted.runId);
  const t = (await (await weft.app.request(`/v1/agent/runs/${accepted.runId}/trace`, { headers: weft.uiHeaders("usr_dana") })).json()) as Trace;
  return { accepted, t };
}

describe("the dialogue's brief on the trace", () => {
  it("is a short answer as the person reads it: no result ids", async () => {
    const { t } = await ask("How many paychecks need review on this draft?", page("/app/payroll/pay_2026_10_30"));
    expect(t.run.summary).toMatch(/\[res_[0-9a-z_]+\]/);
    expect(t.brief).toBe("4 paychecks need review on this draft.");
  });

  it("is a long answer's opening passage, while the panel keeps the whole answer", async () => {
    const { t } = await ask("zz brief long", page("/app"));
    expect(t.run.summary).toContain("Then the bank pays it.");
    expect(t.brief).toBe("Payroll runs in three parts this month. The draft is checked first.");
    expect(t.brief!.length).toBeLessThanOrEqual(DIALOGUE_SUMMARY.chars);
  });

  it("names what waits for a decision when a task filed a change, from the stored card", async () => {
    await weft.db.insert(settings).values({ key: "agent.chat_can_propose", valueJson: "true" }).onConflictDoUpdate({ target: settings.key, set: { valueJson: "true" } });
    try {
      const { accepted, t } = await ask("Pay Hollis an off-cycle bonus for the October 1 to 15 period", page("/app/people/wrk_0042"), { threadId: "thr_agentmodebrief01" });
      expect(accepted.lane).toBe("task");
      expect(t.run.status).toBe("waiting");
      expect(t.cards.length).toBeGreaterThan(0);
      expect(t.brief).toBeTruthy();
      expect(t.brief!.length).toBeLessThanOrEqual(DIALOGUE_SUMMARY.chars);
      expect(t.brief).toMatch(/approv/i);
      expect(t.brief).not.toMatch(/\b(?:res|prp)_[0-9a-z]/);
    } finally { await weft.db.delete(settings).where(sql`${settings.key} = 'agent.chat_can_propose'`); }
  });
});
