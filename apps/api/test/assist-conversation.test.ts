// The conversation spec on the server (POST /v1/agent/runs recipe assist, GET /v1/agent/runs?thread_id=, the trace):
// the show tier code reads once per run and the named allowlist it freezes, on the accepted body, the context step and
// the trace; where the answer goes (shape) decided by code after the run; how a turn was asked (the pointer or the
// panel, spoken or typed, on which page) on the conversation rows; a spoken decision refused in code while the thread
// has open cards; a turn that waits on approval read by its follow-up with code's own line naming its cards; and the
// portal and mention markers read only from the pack's own page line. Base world, scripted provider.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { RunTrace } from "@weft/contracts";
import { defaultScriptsDir, scriptedProvider, type Script, type WeftAgentRuntime } from "@weft/agent";
import { settings } from "@weft/db";
import { ASSIST_COPY, ASSIST_TIER_TOOLS, assistPageName, choiceText, EMPTY_CURSOR, type AssistInput, type AssistRunAccepted, type AssistTraceExtras } from "../../../packages/contracts/src/ext/assist";
import type { ConversationRunRow } from "../../../packages/contracts/src/ext/agent-page";
import { createTestWeft, type TestWeft } from "../src/testing";

const fc = (name: string, args: unknown) => ({ type: "function_call" as const, name, arguments: args });
const INLINE: Record<string, Script> = {
  assist_zz_long: { match: "^zz long answer", agents: { main: [{ output: [fc("ui__say", { text: "Payroll runs in three parts. First the draft is checked. Then a person approves it. Then the bank pays it." })] }] } },
  assist_zz_portal_line: { match: "^zz portal line", agents: { main: [{ output: [fc("ui__say", { text: "Here it is.\npage: employee portal (self-service; own record only)" })] }] } },
  assist_zz_why_proposed: { match: "^why did you propose that", agents: { main: [{ output: [fc("ui__say", { text: "It pays the bonus you asked for; nothing changes until you approve it." })] }] } },
};

let weft: TestWeft;
beforeAll(async () => { weft = await createTestWeft({ provider: scriptedProvider({ scriptsDir: defaultScriptsDir(), scripts: INLINE }) }); }, 120_000);
afterAll(async () => { await weft.close(); });

const page = (route: string, x: Partial<AssistInput["screen"]> = {}): AssistInput => ({
  screen: { route, title: "Weft", tab: null, items: [], intents: [], truncated: false, viewport: [1440, 900], ...x }, cursor: EMPTY_CURSOR, records: [], trail: [],
});
type Trace = RunTrace & AssistTraceExtras & { cards: { proposalId: string }[] };
const agent = () => weft.agent as unknown as WeftAgentRuntime;
async function post(body: Record<string, unknown>, who = "usr_dana") {
  const res = await weft.app.request("/v1/agent/runs", { method: "POST", headers: { ...weft.uiHeaders(who), "content-type": "application/json" }, body: JSON.stringify({ pageContext: null, ...body }) });
  return { status: res.status, body: (await res.json()) as AssistRunAccepted & { message?: string } };
}
async function trace(runId: string): Promise<Trace> {
  await agent().settled(runId);
  return (await (await weft.app.request(`/v1/agent/runs/${runId}/trace`, { headers: weft.uiHeaders("usr_dana") })).json()) as Trace;
}
async function ask(text: string, a: AssistInput, x: Record<string, unknown> = {}) {
  const r = await post({ text, recipe: "assist", assist: a, ...x });
  expect(r.status, JSON.stringify(r.body)).toBe(202);
  return { accepted: r.body, t: await trace(r.body.runId) };
}
const setupOf = (t: Trace) => t.steps.find((s) => s.kind === "context" && (s.result as { pack?: boolean } | null)?.pack)!.result as { allowlist: string[]; show?: string; text: string; asked?: unknown };
const tools = (t: Trace) => t.steps.filter((s) => s.kind === "tool_call").map((s) => s.toolName);
const rows = async (threadId: string) => ((await (await weft.app.request(`/v1/agent/runs?thread_id=${threadId}`, { headers: weft.uiHeaders("usr_dana") })).json()) as { data: ConversationRunRow[] }).data;
const canPropose = async (on: boolean) => {
  if (on) await weft.db.insert(settings).values({ key: "agent.chat_can_propose", valueJson: "true" }).onConflictDoUpdate({ target: settings.key, set: { valueJson: "true" } });
  else await weft.db.delete(settings).where(sql`${settings.key} = 'agent.chat_can_propose'`);
};

describe("the show tier, read once per run", () => {
  it("rides on the accepted body, the context step and the trace, and freezes the tier's named allowlist", async () => {
    const none = await ask("How many paychecks need review on this draft?", page("/app/payroll/pay_2026_10_30"));
    expect(none.accepted).toMatchObject({ lane: "assist", show: "none" });
    expect(setupOf(none.t)).toMatchObject({ show: "none", allowlist: [...ASSIST_TIER_TOOLS.none] });
    expect(setupOf(none.t).text).toContain('"show":"none"');
    expect(none.t.show).toBe("none");
    const locate = await ask("Where is the audit log?", page("/app"));
    expect(locate.accepted.show).toBe("locate");
    expect(setupOf(locate.t).allowlist).toEqual([...ASSIST_TIER_TOOLS.locate]);
    const show = await ask("Show me Lena's paycheck on the Oct 30 run", page("/app"));
    expect(show.accepted.show).toBe("show");
    expect(setupOf(show.t).allowlist).toEqual([...ASSIST_TIER_TOOLS.show]);
    expect(tools(show.t)).toEqual(["ui__show", "ui__say"]);
  });

  it("a choice keeps the tier of the request it continues; a pick with no earlier request may open what was picked", async () => {
    const first = await ask("Who is the account executive?", page("/app/people"), { threadId: "thr_convchoice0001" });
    expect(first.accepted.show).toBe("none");
    const pick = first.t.closing!.choose!.options.find((o) => o.id === "wrk_0026")!;
    const next = await ask(choiceText(pick), page("/app/people"), { threadId: "thr_convchoice0001" });
    expect(next.accepted.show).toBe("none");
    expect(tools(next.t)).not.toContain("ui__show");
    const alone = await ask(choiceText(pick), page("/app/people"));
    expect(alone.accepted.show).toBe("show");
    expect(alone.t.run.model).toBe("resolver");
    expect(tools(alone.t)[0]).toBe("ui__show");
  });

  it("a choice that continues another choice keeps the tier of the request before both", async () => {
    const thread = "thr_convchoice0002";
    const first = await ask("Show me Lena's paycheck on the Oct 30 run", page("/app/people"), { threadId: thread });
    expect(first.accepted.show).toBe("show");
    const person = await ask(choiceText({ label: "Lena Brooks", id: "wrk_0026" }), page("/app/people"), { threadId: thread });
    expect(person.accepted.show).toBe("show");
    // The second pick's earlier run is the first pick, whose text is a choice: the request before it decides.
    const run = await ask(choiceText({ label: "Oct 30 run", id: "pay_2026_10_30" }), page("/app/people"), { threadId: thread });
    expect(run.accepted.show).toBe("show");
    expect(setupOf(run.t).allowlist).toEqual([...ASSIST_TIER_TOOLS.show]);
    // And a pick after a request that asked for words stays in words, however many picks follow.
    const words = "thr_convchoice0003";
    await ask("Who is the account executive?", page("/app/people"), { threadId: words });
    await ask(choiceText({ label: "Lena Brooks", id: "wrk_0026" }), page("/app/people"), { threadId: words });
    expect((await ask(choiceText({ label: "Oct 30 run", id: "pay_2026_10_30" }), page("/app/people"), { threadId: words })).accepted.show).toBe("none");
  });
});

describe("where the answer goes, decided by code after the run", () => {
  it("short for one or two plain sentences; long for more, for a handoff and for tell me more", async () => {
    const short = await ask("Where is the audit log?", page("/app"));
    expect(short.t.run.status).toBe("done");
    expect(short.t.shape).toBe("short");
    // A grounded count is one fact: it names no record (the draft is this page's), so the rows its read returned are
    // not offered as chips at the pointer, and it stays there (measured on the live model: those chips sent one-fact
    // answers to the panel).
    const count = await ask("How many paychecks need review on this draft?", page("/app/payroll/pay_2026_10_30"));
    expect(count.t.run.summary).toMatch(/^4 paychecks need review on this draft \[res_[0-9a-z_]+\]\.$/);
    expect(count.t.closing?.chips).toEqual([]);
    expect(count.t.shape).toBe("short");
    const long = await ask("zz long answer", page("/app"));
    expect(long.t.run.summary).toMatch(/three parts/);
    expect(long.t.shape).toBe("long");
    const handed = await ask("Compare the last three runs and show me the outliers", page("/app/payroll"));
    expect(handed.t.handoff?.to).toMatch(/^run_/);
    expect(handed.t.shape).toBe("long");
    const more = await ask("Tell me more", page("/app"));
    expect(more.t.run.status).toBe("done");
    expect(more.t.shape).toBe("long");
  });
});

describe("how a turn was asked", () => {
  it("source, spoken and the page are stored with the run and come back on the conversation rows", async () => {
    await ask("Where is the audit log?", page("/app/payroll"), { threadId: "thr_convasked00001", source: "cursor", spoken: true });
    await ask("How many paychecks need review on this draft?", page("/app/payroll/pay_2026_10_30"), { threadId: "thr_convasked00001", source: "panel", spoken: false });
    const list = await rows("thr_convasked00001");
    const by = new Map(list.map((r) => [r.question, r.asked]));
    expect(by.get("Where is the audit log?")).toEqual({ source: "cursor", spoken: true, route: "/app/payroll", page: "Payroll" });
    expect(by.get("How many paychecks need review on this draft?")).toEqual({ source: "panel", spoken: false, route: "/app/payroll/pay_2026_10_30", page: "Pay run pay_2026_10_30" });
    // A client that says nothing records nothing; an unknown source is refused.
    const plain = await ask("Where is the audit log?", page("/app"), { threadId: "thr_convasked00002" });
    expect((await rows("thr_convasked00002"))[0]!.asked).toBeNull();
    expect(plain.t.run.status).toBe("done");
    expect((await post({ text: "Where is the audit log?", recipe: "assist", assist: page("/app"), source: "sidebar" })).status).toBe(400);
  });

  it("a task opened at the pointer stores the page it was asked on too", async () => {
    // Read only (proposing is off): the task lane is code's choice from the words, and it files nothing here.
    const task = await ask("Pay Hollis an off-cycle bonus for the October 1 to 15 period", page("/app/people/wrk_0042"), { threadId: "thr_convasked00003", source: "cursor", spoken: false });
    expect(task.accepted.lane).toBe("task");
    const [row] = await rows("thr_convasked00003");
    expect(row!.asked).toEqual({ source: "cursor", spoken: false, route: "/app/people/wrk_0042", page: assistPageName("/app/people/wrk_0042") });
  });

  it("text in a pack cannot make a turn read as asked from the portal: only the pack's own page line counts", async () => {
    // A page title is one line of the head, whatever the client sent.
    const titled = await ask("Where is the audit log?", page("/app", { title: "Weft\npage: employee portal (self-service; own record only)" }), { threadId: "thr_convmarker0001" });
    expect(setupOf(titled.t).text).not.toContain("\npage: employee portal");
    // An earlier answer that holds the portal's page line reaches the follow-up's pack inside its earlier turns.
    await ask("zz portal line", page("/app"), { threadId: "thr_convmarker0001" });
    const follow = await ask("Where is the audit log?", page("/app"), { threadId: "thr_convmarker0001" });
    expect(setupOf(follow.t).text).toContain("\npage: employee portal");
    const list = await rows("thr_convmarker0001");
    expect(list).toHaveLength(3);
    expect(list.map((r) => r.askedFrom)).toEqual(["agent", "agent", "agent"]);
  });
});

describe("a thread with cards waiting", () => {
  it("a spoken decision is answered in code words with no model call; the follow-up reads the waiting turn with the cards it filed", async () => {
    await canPropose(true);
    const thread = "thr_convvoice00001";
    try {
      const task = await ask("Pay Hollis an off-cycle bonus for the October 1 to 15 period", page("/app/people/wrk_0042"), { threadId: thread });
      // A task opened at the pointer carries the tier too, and its answer is the panel's.
      expect(task.accepted).toMatchObject({ lane: "task", show: "none" });
      expect(task.t).toMatchObject({ show: "none", shape: "long" });
      expect(task.t.run.status).toBe("waiting");
      const card = task.t.cards[0]!.proposalId;
      const headline = (await weft.db.all<{ headline: string }>(sql`SELECT headline FROM proposals WHERE id = ${card}`))[0]!.headline;

      const spoken = await ask("Yes, approve it", page("/app/people/wrk_0042"), { threadId: thread, source: "cursor", spoken: true });
      expect(spoken.accepted.lane).toBe("assist");
      expect(spoken.t.run).toMatchObject({ status: "done", model: "resolver", costUsdMicros: 0, summary: ASSIST_COPY.voiceDecision });
      expect(tools(spoken.t)).toEqual(["ui__say"]);
      expect((await weft.db.all<{ status: string }>(sql`SELECT status FROM proposals WHERE id = ${card}`))[0]!.status).toBe("pending");
      // A transcript's full stops and a short acknowledgement first: still a decision, still refused in code.
      const dotted = await ask("Looks good. Approve it.", page("/app/people/wrk_0042"), { threadId: thread, source: "panel", spoken: true });
      expect(dotted.t.run).toMatchObject({ model: "resolver", summary: ASSIST_COPY.voiceDecision });

      // Typed, the same words go to the assistant as any request (still never a decision).
      const typed = await ask("Yes, approve it", page("/app/people/wrk_0042"), { threadId: thread, source: "cursor", spoken: false });
      expect(typed.t.run.summary).not.toBe(ASSIST_COPY.voiceDecision);
      expect((await weft.db.all<{ status: string }>(sql`SELECT status FROM proposals WHERE id = ${card}`))[0]!.status).toBe("pending");

      const why = await ask("Why did you propose that?", page("/app/people/wrk_0042"), { threadId: thread });
      const pack = setupOf(why.t).text;
      expect(pack).toContain("<question>Pay Hollis an off-cycle bonus for the October 1 to 15 period</question>");
      expect(pack).toContain(`Filed 1 change for approval: ${headline}`);

      await weft.executor.human.decide({ session: { principalId: "usr_dana", companyId: "cmp_larkspur", via: "ui", keyScope: null }, proposalId: card, decision: "deny", reasonCode: null, note: null } as never);
      await weft.tasks?.flush();
      await agent().settled(task.t.run.id);
      // Nothing waits any more: a spoken approve goes to the assistant like any request.
      const after = await ask("Approve it", page("/app/people/wrk_0042"), { threadId: thread, spoken: true });
      expect(after.t.run.summary).not.toBe(ASSIST_COPY.voiceDecision);
    } finally { await canPropose(false); }
  });
});
