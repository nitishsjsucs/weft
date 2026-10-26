// The cursor assistant never shows a card again that is already on the page (SPEC 9.12 and 9.13, the explain fix):
// an approval card the request's screen map lists is refused ALREADY_ON_SCREEN and the trace offers no copy of it,
// while the same card shown from a page without it comes back as a shown card the person can decide from the popover.
// Its own seeded world, so the first proposal filed here is prp_0001 and the scripts can name it.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { HumanSession, RunTrace } from "@weft/contracts";
import { defaultScriptsDir, scriptedProvider, type Script, type WeftAgentRuntime } from "@weft/agent";
import { EMPTY_CURSOR, type AssistInput, type AssistTraceExtras } from "../../../packages/contracts/src/ext/assist";
import { createTestWeft, type TestWeft } from "../src/testing";

const fc = (name: string, args: unknown) => ({ type: "function_call" as const, name, arguments: args });
const show = fc("ui__show", { intent: "approval.card", params: [{ name: "proposalId", value: "prp_0001" }] });
const INLINE: Record<string, Script> = {
  assist_aa_show_card: { match: "^zz, show me that approval card", agents: { main: [
    { output: [show, fc("ui__say", { text: "Here is the card for you to decide." })] },
    { output: [fc("ui__say", { text: "It is on the page already." })] },
  ] } },
};

let weft: TestWeft;
const dana: HumanSession = { principalId: "usr_dana", companyId: "cmp_larkspur", via: "ui", keyScope: null };
beforeAll(async () => { weft = await createTestWeft({ provider: scriptedProvider({ scriptsDir: defaultScriptsDir(), scripts: INLINE }) }); });
afterAll(async () => { await weft.close(); });

const agent = () => weft.agent as unknown as WeftAgentRuntime;
const screen = (route: string, items: AssistInput["screen"]["items"]): AssistInput => ({ screen: { route, title: "Weft", tab: null, items, intents: [], truncated: false, viewport: [1440, 900] }, cursor: EMPTY_CURSOR, records: [], trail: [] });
async function ask(input: AssistInput) {
  const res = await weft.app.request("/v1/agent/runs", { method: "POST", headers: { ...weft.uiHeaders("usr_dana"), "content-type": "application/json" }, body: JSON.stringify({ text: "zz, show me that approval card", recipe: "assist", pageContext: null, assist: input }) });
  const { runId } = (await res.json()) as { runId: string };
  await agent().settled(runId);
  const t = (await (await weft.app.request(`/v1/agent/runs/${runId}/trace`, { headers: weft.uiHeaders("usr_dana") })).json()) as RunTrace & AssistTraceExtras & { cards: { proposalId: string }[] };
  return { runId, t };
}

describe("a card already on the page", () => {
  it("is refused ALREADY_ON_SCREEN and never offered as a copy; from another page the same card is shown once", async () => {
    const req = (await weft.db.all<{ id: string }>(sql`SELECT id FROM time_off_requests WHERE status = 'pending' ORDER BY id LIMIT 1`))[0]!;
    const out = await weft.executor.human.propose!(dana, "time_off.decide", { request_id: req.id, decision: "approve" });
    expect(out).toMatchObject({ ok: true, status: "pending_approval", proposalId: "prp_0001" });
    // On the Inbox with the card in the screen map: refused, the run goes on and answers in words, no copy.
    const on = await ask(screen("/app/inbox", [{ n: 1, kind: "card", label: "Time off request", entity: "prp_0001", box: [0, 0, 600, 200] }]));
    expect(on.t.steps.find((s) => s.toolName === "ui__show")?.outcome).toBe("refused:ALREADY_ON_SCREEN");
    expect(on.t.cards).toEqual([]);
    expect(on.t.cardsShown).toEqual([]);
    expect(on.t.run).toMatchObject({ status: "done", summary: "It is on the page already." });
    // From Home, where the card is not on the page: shown, and the trace carries it as a shown card.
    const off = await ask(screen("/app", []));
    expect(off.t.steps.find((s) => s.toolName === "ui__show")?.outcome).toBe("ok");
    expect(off.t.cardsShown).toEqual(["prp_0001"]);
    expect(off.t.cards.map((c) => c.proposalId)).toEqual(["prp_0001"]);
    expect(off.t.cardsFiled).toEqual([]);
  });
});
