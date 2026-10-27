// Untrusted-content flagging is archived (Nitish, 2026-10-26; contracts ext/untrusted-flag.ts). Under Nitish's update of
// 17:20 PDT, every change the agent decides on in a conversation (chat, the cursor assistant, tasks) needs approval,
// while scheduled and event routines keep their auto-allowed sends. GP3 and GP4 on the shipped default (the flag off):
// the weekly people digest posts on its own and the new hire's accounts and welcome run on their own, untainted, while
// the registrations and the laptop wait as before. The same internal message from a conversation waits in the Inbox.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { AgentRunRow, RoutineRun, ToolOutcome } from "@weft/contracts";
import { createTestWeft, type TestWeft } from "./helpers";

const NOOR_OFFER = "offr_0001";
const session = { principalId: "usr_dana", companyId: "cmp_larkspur", via: "ui" as const, keyScope: null };

let weft: TestWeft;
beforeAll(async () => { weft = await createTestWeft(); });
afterAll(async () => { await weft.close(); });

const settled = (id: string) => (weft.agent as unknown as { settled(id: string): Promise<AgentRunRow> }).settled(id);
const get = async <T>(path: string) => (await (await weft.app.request(path, { headers: weft.uiHeaders("usr_dana") })).json()) as T;
const pending = () => weft.db.all<{ id: string; command: string; tainted_by: string | null; content_json: string }>(sql`SELECT id, command, tainted_by, content_json FROM proposals WHERE status = 'pending' ORDER BY id`);
async function approve(id: string): Promise<void> {
  const d = await weft.executor.human.decide({ proposalId: id, decision: "approve", reasonCode: null, note: null, session });
  if (!d.ok) throw new Error(`${id}: ${d.code} ${d.message}`);
  expect(d.outcome?.ok && d.outcome.status, id).toBe("done");
}

describe("with untrusted-content flagging archived (the default)", () => {
  it("the setting is off", async () => {
    expect(await get<Record<string, unknown>>("/v1/settings/agent")).toMatchObject({ untrustedFlagging: false });
  });

  it("GP4: the weekly people digest posts to #people-ops on its own", async () => {
    await weft.clock.advance("2026-10-26T16:00:00.000Z");
    await weft.scheduler.tick();
    const [run] = (await get<{ data: RoutineRun[] }>("/v1/routines/rt_people_digest/runs")).data;
    const agentRun = await settled(run!.agentRunId!);
    expect(agentRun).toMatchObject({ status: "done", tainted: false });
    expect((await pending()).filter((p) => p.command === "comms.send_message")).toEqual([]);
    const chat = await get<{ text: string }[]>(`/v1/sim/chat?channel=${encodeURIComponent("#people-ops")}`);
    expect(chat.some((m) => m.text.includes("Weekly people digest"))).toBe(true);
    const sent = await weft.db.all<{ n: number }>(sql`SELECT count(*) AS n FROM actions WHERE command = 'comms.send_message'`);
    expect(sent[0]!.n).toBe(1);
  });

  it("GP3: the new hire's three accounts and the welcome run on their own; the registrations and the laptop wait", async () => {
    const res = await weft.app.request(`/v1/offers/${NOOR_OFFER}/accept`, { method: "POST", headers: { ...weft.uiHeaders("usr_dana"), "content-type": "application/json" } });
    const accepted = (await res.json()) as ToolOutcome;
    if (!accepted.ok || accepted.status !== "done") throw new Error(JSON.stringify(accepted));
    const noor = (accepted.data as { worker_id: string }).worker_id;
    const welcomes = async () => (await weft.sims.chat.list("#new-hires")).filter((m) => !m.inbound && m.author === "Weft agent");
    const before = (await welcomes()).length;
    let agentRunId: string | null = null;
    for (let i = 0; i < 20 && !agentRunId; i++) {
      await weft.scheduler.tick();
      const rows = await weft.db.all<{ agent_run_id: string | null }>(sql`SELECT agent_run_id FROM routine_runs WHERE routine_id = 'rt_new_hire' ORDER BY rowid`);
      agentRunId = rows.at(-1)?.agent_run_id ?? null;
    }
    if (!agentRunId) throw new Error("GP3: offer.accepted did not fire rt_new_hire");
    expect(await settled(agentRunId)).toMatchObject({ status: "waiting", tainted: false });

    const cards = await pending();
    expect(cards.map((p) => p.command).sort()).toEqual(["it.order_device", "tax.register_state_account", "tax.register_state_account"]);
    expect(cards.every((p) => p.tainted_by === null)).toBe(true);
    const accounts = await weft.db.all<{ system: string }>(sql`SELECT system FROM it_accounts WHERE worker_id = ${noor} ORDER BY system`);
    expect(accounts.map((a) => a.system)).toEqual(["chat", "github", "google_ws"]);
    expect((await welcomes()).length).toBe(before + 1);

    for (const p of cards) await approve(p.id);
    expect(await weft.executor.verifyChain()).toMatchObject({ ok: true, gaps: [], badSeq: null });
  });

  it("the same internal message from a conversation (chat, the cursor assistant or a task) waits in the Inbox", async () => {
    const h = await weft.executor.runs.openChatRun(session, { threadId: null, surface: "human_ui" });
    const sentBefore = await weft.db.all<{ n: number }>(sql`SELECT count(*) AS n FROM actions WHERE command = 'comms.send_message'`);
    const out = await weft.executor.agent.exec(h, { callId: "a", command: "comms.send_message", args: { channel: "#people-ops", text: "Payroll is on track" } });
    expect(out).toMatchObject({ ok: true, status: "pending_approval", tainted: false });
    const card = (await pending()).filter((p) => p.command === "comms.send_message");
    expect(card).toHaveLength(1);
    expect(card[0]!.tainted_by).toBeNull();
    const sentAfter = await weft.db.all<{ n: number }>(sql`SELECT count(*) AS n FROM actions WHERE command = 'comms.send_message'`);
    expect(sentAfter[0]!.n).toBe(sentBefore[0]!.n);
    await approve(card[0]!.id);
    const chat = await get<{ text: string }[]>(`/v1/sim/chat?channel=${encodeURIComponent("#people-ops")}`);
    expect(chat.some((m) => m.text.includes("Payroll is on track"))).toBe(true);
  });
});
