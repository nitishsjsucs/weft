// Untrusted-content flagging is archived (Nitish, 2026-10-26; contracts ext/untrusted-flag.ts). On the API: the setting
// reads off by default on GET /v1/settings/agent and only an admin in the UI can switch it; while it is off a thread
// passes no taint on and an earlier turn marked tainted still counts as a turn (no thread inheritance); switched on,
// the old rule returns. Base world, scripted provider.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { RunTrace } from "@weft/contracts";
import { agentRuns, runTaint, settings } from "@weft/db";
import { UNTRUSTED_FLAG_SETTING } from "../../../packages/contracts/src/ext/untrusted-flag";
import { createTestWeft, setUntrustedFlagging, type TestWeft } from "../src/testing";

let weft: TestWeft;
let seq = 0;
const thread = () => `thr_flag${String(++seq).padStart(6, "0")}`;
beforeAll(async () => { weft = await createTestWeft(); }, 120_000);
afterAll(async () => { await weft.close(); });

const call = async (method: string, path: string, body?: unknown, who = "usr_dana") => {
  const res = await weft.app.request(path, { method, headers: { ...weft.uiHeaders(who), "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null };
};
async function ask(text: string, threadId: string): Promise<string> {
  const r = await call("POST", "/v1/agent/runs", { text, pageContext: null, threadId });
  const runId = String(r.json?.runId ?? "");
  await (weft.agent as unknown as { settled(id: string): Promise<unknown> }).settled(runId);
  return runId;
}
async function earlierOf(runId: string): Promise<string> {
  const t = (await call("GET", `/v1/agent/runs/${runId}/trace`)).json as unknown as RunTrace;
  const pack = String((t.steps.find((s) => s.kind === "context")?.result as { text?: string } | null)?.text ?? "");
  const i = pack.indexOf("<earlier_conversation");
  return i < 0 ? "" : pack.slice(i, pack.indexOf("</earlier_conversation>") + 23);
}
/** Marks a finished run tainted the way the flag left it before it was archived (both the executor row and the mirror). */
async function markedBefore(runId: string): Promise<void> {
  await weft.db.update(runTaint).set({ tainted: true, taintedBy: "chat:simc_0001", sinceStep: 1 }).where(eq(runTaint.runId, runId));
  await weft.db.update(agentRuns).set({ tainted: true, taintedBy: "chat:simc_0001" }).where(eq(agentRuns.id, runId));
}

describe("the setting on GET and PUT /v1/settings/agent", () => {
  it("reads off by default, and only an admin in the UI can switch it", async () => {
    expect((await call("GET", "/v1/settings/agent")).json).toEqual({ chatCanPropose: false, allowAutoAutonomy: false, untrustedFlagging: false });
    expect(await weft.db.select().from(settings).where(eq(settings.key, UNTRUSTED_FLAG_SETTING))).toEqual([]);
    expect((await call("PUT", "/v1/settings/agent", { untrustedFlagging: true }, "usr_sam")).status).toBe(403);
    expect((await call("PUT", "/v1/settings/agent", { untrustedFlagging: "yes" })).status).toBe(400);
    expect((await call("PUT", "/v1/settings/agent", { untrustedFlagging: true })).json).toEqual({ chatCanPropose: false, allowAutoAutonomy: false, untrustedFlagging: true });
    expect((await call("PUT", "/v1/settings/agent", { untrustedFlagging: false })).json).toMatchObject({ untrustedFlagging: false });
    const audit = await weft.db.all<{ command: string }>("SELECT command FROM actions WHERE command = 'settings.set_agent_settings'" as never);
    expect(audit.length).toBe(2);
  });
});

describe("a conversation with flagging archived", () => {
  it("a turn marked tainted still counts as a turn, and the follow-up starts clean", async () => {
    const t = thread();
    const first = await ask("Show payroll cost by month", t);
    await markedBefore(first);
    const follow = await ask("And for September?", t);
    const [taint] = await weft.db.select().from(runTaint).where(eq(runTaint.runId, follow));
    expect(taint).toMatchObject({ tainted: false, taintedBy: null });
    expect((await weft.db.select().from(agentRuns).where(eq(agentRuns.id, follow)))[0]!.tainted).toBe(false);
    expect(await earlierOf(follow)).toContain("Show payroll cost by month");
  });

  it("switched on, the same marked turn taints the follow-up and gives it nothing", async () => {
    await setUntrustedFlagging(weft.db, true);
    try {
      const t = thread();
      const first = await ask("Show payroll cost by month", t);
      await markedBefore(first);
      const follow = await ask("And for September?", t);
      const [taint] = await weft.db.select().from(runTaint).where(eq(runTaint.runId, follow));
      expect(taint).toMatchObject({ tainted: true, taintedBy: `thread:${t}` });
      expect(await earlierOf(follow)).toBe("");
    } finally {
      await setUntrustedFlagging(weft.db, false);
    }
  });
});
