// The Agent page's stored conversations on the API (UI revamp feature 4b; packages/contracts/src/ext/agent-threads.ts):
// GET /v1/agent/runs adds each conversation row's thread facts and waiting changes, leaves archived conversations out of
// trigger=chat (archived=1 lists only them; thread_id reads either), and background rows gain `pending`; PUT
// /v1/agent/threads/:id renames and archives the person's own thread only; the scripted provider writes no title, so
// the first question stays the title; on a live provider one small call names the thread after its first answer,
// never twice and never over the person's own title. agent_threads is empty on a seeded world, so the digest skips it.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { ModelProvider, ModelStepRequest } from "@weft/contracts";
import { agentThreads, settings } from "@weft/db";
import { defaultScriptsDir, scriptedProvider } from "@weft/agent";
import { dumpDb } from "@weft/seed";
import { W3_SETTINGS } from "@weft/contracts";
import type { ConversationRunRow } from "../../../packages/contracts/src/ext/agent-page";
import { THREAD_TITLE_PROMPT, THREAD_TITLE_TOOL, type AgentRunListExtras, type AgentThreadMeta } from "../../../packages/contracts/src/ext/agent-threads";
import { createTestWeft, type TestWeft } from "../src/testing";

type Row = ConversationRunRow & AgentRunListExtras;
const DANA = "usr_dana", THEO = "usr_theo";
let seq = 0;
const thread = () => `thr_meta${String(++seq).padStart(6, "0")}`;

function helpers(get: () => TestWeft) {
  const ask = async (text: string, threadId: string, who = DANA, settle = true) => {
    const w = get();
    const res = await w.app.request("/v1/agent/runs", { method: "POST", headers: { ...w.uiHeaders(who), "content-type": "application/json" }, body: JSON.stringify({ text, pageContext: null, threadId }) });
    const body = (await res.json()) as { runId: string };
    const rt = w.agent as unknown as { settled: (id: string) => Promise<unknown> };
    if (settle) await rt.settled(body.runId);
    return body.runId;
  };
  const list = async (query: string, who = DANA): Promise<Row[]> => {
    const w = get();
    const res = await w.app.request(`/v1/agent/runs${query}`, { headers: w.uiHeaders(who) });
    expect(res.status, query).toBe(200);
    return ((await res.json()) as { data: Row[] }).data;
  };
  const put = async (threadId: string, body: unknown, who = DANA): Promise<{ status: number; json: Record<string, unknown> }> => {
    const w = get();
    const res = await w.app.request(`/v1/agent/threads/${threadId}`, { method: "PUT", headers: { ...w.uiHeaders(who), "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };
  const stored = async (threadId: string) => (await get().db.select().from(agentThreads).where(eq(agentThreads.id, threadId)).limit(1))[0] ?? null;
  return { ask, list, put, stored };
}

describe("on the scripted provider", () => {
  let weft: TestWeft;
  const h = helpers(() => weft);
  beforeAll(async () => { weft = await createTestWeft(); }, 120_000);
  afterAll(async () => { await weft.close(); });

  it("a seeded world has no stored thread, and the digest leaves the empty table out", async () => {
    expect(await weft.db.select().from(agentThreads)).toEqual([]);
    expect(Object.keys(await dumpDb(weft.db))).not.toContain("agent_threads");
  });

  it("writes no title: the row carries no thread facts and the first question stays the title", async () => {
    const t = thread();
    const runId = await h.ask("Show payroll cost by month", t);
    await (weft.agent as unknown as { idle: () => Promise<void> }).idle();
    const rows = await h.list(`?thread_id=${t}`);
    expect(rows.map((r) => r.id)).toEqual([runId]);
    expect(rows[0]!.thread).toBeNull();
    expect(rows[0]!.pending).toBe(0);
    expect(await h.stored(t)).toBeNull();
  });

  it("renames a thread, clears the name back to the first question, and refuses what is not the person's", async () => {
    const t = thread();
    await h.ask("Why is the NY raise flagged in the Oct 30 payroll?", t);
    const renamed = await h.put(t, { title: "  NY raise   question " });
    expect(renamed.status).toBe(200);
    expect(renamed.json).toEqual({ id: t, title: "NY raise question", titleSource: "person", archivedAt: null } satisfies AgentThreadMeta);
    const rows = await h.list("?trigger=chat&limit=100");
    expect(rows.find((r) => r.threadId === t)?.thread?.title).toBe("NY raise question");
    expect((await h.put(t, { title: null })).json).toMatchObject({ title: null, titleSource: null });
    // Not theirs, not there, or not a change: refused, and nothing is written for someone else.
    expect((await h.put(t, { title: "Mine now" }, THEO)).status).toBe(404);
    expect((await h.put("thr_meta_nobody_here", { title: "x" })).status).toBe(404);
    expect((await h.put("not_a_thread", { title: "x" })).status).toBe(400);
    expect((await h.put(t, {})).status).toBe(400);
    expect((await h.put(t, { title: "   " })).status).toBe(400);
    expect((await h.put(t, { title: "x", extra: 1 })).status).toBe(400);
    expect((await h.stored(t))?.ownerId).toBe(DANA);
  });

  it("a row of the same thread id that is another company's or person's is never read back or changed", async () => {
    const t = thread();
    await h.ask("Who starts next week?", t);
    // Thread ids are chosen by the client and agent_threads.id is global: another tenant's row already holds this one.
    await weft.db.insert(agentThreads).values({ id: t, companyId: "cmp_other", ownerId: "usr_other", title: "Another tenant's title", titleSource: "person", archivedAt: "2026-10-20T10:00:00.000Z", createdAt: "2026-10-20T10:00:00.000Z", updatedAt: "2026-10-20T10:00:00.000Z" });
    const renamed = await h.put(t, { title: "Mine" });
    expect(renamed.status).toBe(404);
    expect(JSON.stringify(renamed.json)).not.toContain("Another tenant");
    expect((await h.put(t, { archived: true })).status).toBe(404);
    expect(await h.stored(t)).toMatchObject({ companyId: "cmp_other", ownerId: "usr_other", title: "Another tenant's title", archivedAt: "2026-10-20T10:00:00.000Z" });
  });

  it("archive hides a conversation from the list and keeps every run; the Archived filter and thread_id still read it", async () => {
    const t = thread();
    const runId = await h.ask("What do the travel claims add up to?", t);
    const archived = await h.put(t, { archived: true });
    expect(archived.status).toBe(200);
    expect(archived.json.archivedAt).toBe(weft.clock.now());
    expect((await h.list("?trigger=chat&limit=100")).some((r) => r.threadId === t)).toBe(false);
    const only = await h.list("?trigger=chat&limit=100&archived=1");
    expect(only.length).toBeGreaterThan(0);
    expect(only.every((r) => r.threadId === t || r.thread?.archivedAt)).toBe(true);
    expect(only.find((r) => r.id === runId)?.thread?.archivedAt).toBe(weft.clock.now());
    expect((await h.list(`?thread_id=${t}`)).map((r) => r.id)).toEqual([runId]);
    expect((await weft.app.request(`/v1/agent/runs/${runId}`, { headers: weft.uiHeaders(DANA) })).status).toBe(200);
    // Theo's list is his own: Dana's archive changes nothing there.
    expect((await h.list("?trigger=chat&limit=100&archived=1", THEO)).length).toBe(0);
    expect((await h.put(t, { archived: false })).json.archivedAt).toBeNull();
    expect((await h.list("?trigger=chat&limit=100")).some((r) => r.threadId === t)).toBe(true);
    expect((await weft.app.request("/v1/agent/runs?trigger=chat&archived=yes", { headers: weft.uiHeaders(DANA) })).status).toBe(400);
  });

  it("delete takes a conversation out of every list, Archived too, and it no longer opens; its runs stay for the audit log", async () => {
    const t = thread();
    const runId = await h.ask("What does our expense policy say about meals?", t);
    const other = thread();
    await h.ask("Who is out next month?", other);
    // Not the person's: Theo cannot delete Dana's conversation.
    expect((await h.put(t, { deleted: true }, THEO)).status).toBe(404);
    // Delete is one way: false is refused.
    expect((await h.put(t, { deleted: false })).status).toBe(400);
    const gone = await h.put(t, { deleted: true });
    expect(gone.status).toBe(200);
    expect(gone.json.deletedAt).toBe(weft.clock.now());
    expect((await h.list("?trigger=chat&limit=100")).some((r) => r.threadId === t)).toBe(false);
    expect((await h.list("?trigger=chat&limit=100")).some((r) => r.threadId === other)).toBe(true);
    // An archived conversation that is then deleted is not under Archived either.
    expect((await h.put(other, { archived: true })).status).toBe(200);
    expect((await h.put(other, { deleted: true })).status).toBe(200);
    expect((await h.list("?trigger=chat&limit=100&archived=1")).some((r) => r.threadId === t || r.threadId === other)).toBe(false);
    expect(await h.list(`?thread_id=${t}`)).toEqual([]);
    // The run itself is kept: the audit log and the run page still read it.
    expect((await weft.app.request(`/v1/agent/runs/${runId}`, { headers: weft.uiHeaders(DANA) })).status).toBe(200);
    expect((await h.stored(t))?.deletedAt).toBe(weft.clock.now());
  });

  it("counts the changes a turn filed that still wait for a decision, on conversations and on background runs", async () => {
    await weft.db.insert(settings).values({ key: W3_SETTINGS.chatCanPropose, valueJson: "true" }).onConflictDoUpdate({ target: settings.key, set: { valueJson: "true" } });
    const t = thread();
    const runId = await h.ask("Pay Hollis Grey an off-cycle bonus of $1,500.00 with payday Oct 27", t);
    const row = (await h.list(`?thread_id=${t}`)).find((r) => r.id === runId)!;
    // A chat turn that filed a card can end done: the card, not the status, is what waits for the person.
    expect(row.pending).toBe(1);
    expect((await h.list("?trigger=chat&limit=100")).find((r) => r.id === runId)?.pending).toBe(1);
    const bg = await h.list("?trigger=background&limit=50");
    expect(bg.every((r) => typeof r.pending === "number")).toBe(true);
    // The unfiltered list is exactly as before: no extras.
    expect((await h.list("?limit=5")).every((r) => !("pending" in r))).toBe(true);
  });
});

describe("on a live provider", () => {
  let weft: TestWeft;
  const h = helpers(() => weft);
  const titleCalls: ModelStepRequest[] = [];
  beforeAll(async () => {
    const base = scriptedProvider({ scriptsDir: defaultScriptsDir() });
    // The scripted answers, marked live so the runtime makes its title call; the title call gets a tool call back.
    const live: ModelProvider = {
      ...base, live: true,
      step: async (req) => {
        if (req.frozenPrompt !== THREAD_TITLE_PROMPT) return base.step(req);
        titleCalls.push(req);
        return {
          stop: "tool_calls", text: "", native: [], servedBy: "test", requestId: null, usage: { input: 120, cached: 0, cacheWrite: 0, output: 12, reasoning: 0 },
          toolCalls: [{ callId: "c1", name: THREAD_TITLE_TOOL.name, argumentsJson: JSON.stringify({ title: "\u201cPayroll cost by month, 2026.\u201d" }) }],
        };
      },
    };
    weft = await createTestWeft({ provider: live });
  }, 120_000);
  afterAll(async () => { await weft.close(); });

  const titled = async (threadId: string) => {
    for (let i = 0; i < 100; i++) {
      const r = await h.stored(threadId);
      if (r?.title) return r;
      await new Promise((ok) => setTimeout(ok, 20));
    }
    return h.stored(threadId);
  };

  it("names the thread once after its first answer, from the question and the answer as data", async () => {
    const t = thread();
    await h.ask("Show payroll cost by month", t);
    const row = await titled(t);
    expect(row).toMatchObject({ title: "Payroll cost by month, 2026", titleSource: "ai", ownerId: DANA });
    expect(titleCalls).toHaveLength(1);
    const req = titleCalls[0]!;
    expect(req.tools.map((x) => x.name)).toEqual([THREAD_TITLE_TOOL.name]);
    expect(req.history).toHaveLength(1);
    expect((req.history[0] as { text: string }).text).toContain("<question>Show payroll cost by month</question>");
    expect((req.history[0] as { text: string }).text).toContain("<answer>");
    expect((await h.list(`?thread_id=${t}`))[0]!.thread).toMatchObject({ title: "Payroll cost by month, 2026", titleSource: "ai" });
    // A follow-up makes no second call.
    await h.ask("And for September?", t);
    await (weft.agent as unknown as { idle: () => Promise<void> }).idle();
    await new Promise((ok) => setTimeout(ok, 100));
    expect(titleCalls).toHaveLength(1);
  });

  it("never replaces the person's own title", async () => {
    const t = thread();
    const runId = await h.ask("What do the travel claims add up to?", t, DANA, false);
    expect((await h.put(t, { title: "Travel claims" })).status).toBe(200);
    await (weft.agent as unknown as { settled: (id: string) => Promise<unknown> }).settled(runId);
    await new Promise((ok) => setTimeout(ok, 100));
    expect(await h.stored(t)).toMatchObject({ title: "Travel claims", titleSource: "person" });
    expect(titleCalls.some((r) => (r.history[0] as { text: string }).text.includes("travel claims"))).toBe(false);
  });
});
