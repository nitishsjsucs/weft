// Narrated tasks on a seeded world, the reads and the tool choice: records.get keeps exactly the policy of the read it
// resolves to (a notice's untrusted text taints the run and comes wrapped in the run's nonce; a manager reads nothing
// outside the manager's reports; a domain grant is still required), every kind the app tags under the pointer either has a read
// or answers known:false in code words, proposals.list and proposals.get follow the Inbox's read scope and never return
// the agent's or a decider's free text, every write on the task act list is proposal-only in the real registry, the
// tool chooser's table, scenes a viewer may not open drop to a caption, Continue now refuses an API key, a person
// still decides a task's card while the agent principal cannot, and the decided-card "Explain this to me" regression.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { CHAT_ACT_TOOLS, CHAT_TASK_ACT_TOOLS, CHAT_TASK_READ_TOOLS, CHAT_TOOLS_W3, type HumanSession, type RunHandle, type RunTrace, type ToolOutcome } from "@weft/contracts";
import { defaultScriptsDir, scriptedProvider, type Script, type WeftAgentRuntime } from "@weft/agent";
import { agentActionOverrides, proposals, settings } from "@weft/db";
import { EMPTY_CURSOR, ASSIST_INTENTS as ASSIST_INTENTS_RAW, RECORD_READS, type AssistInput, type AssistTraceExtras } from "../../../packages/contracts/src/ext/assist";
import { NOT_OPEN_CAPTION } from "../../../packages/contracts/src/ext/present";
import { PREFIX_KIND } from "../../web/src/components/assist/context-core";
import { chooseChatTools, chooseTaskTools, notProposalOnly, readsActionIntent, readsTaskIntent, readsTaskLane } from "../src/agent/chat-allowlist";
import { filedProposals, taskScenes } from "../src/agent/tasks";
import { createTestWeft, type TestWeft } from "../src/testing";

const fc = (name: string, args: unknown) => ({ type: "function_call" as const, name, arguments: args });
const text = (t: string) => ({ type: "text" as const, text: t });
const INLINE: Record<string, Script> = {
  zz_read_hollis: { match: "^zz deal with hollis's record", agents: { main: [
    { output: [text("Reading Hollis's record first."), fc("people__get", { worker_id: "wrk_0042", response_format: null })] },
    { output: [text("Checking the September 30 pay run."), fc("payroll__get_run", { run_id: "pay_2026_09_30" })] },
    { output: [text("I read the record and the pay run; there is nothing to change.")] },
  ] } },
  // The cursor assistant asked to explain the decided card under the pointer plays scenarios/assist_explain_card.json
  // (the browser spec gp28 and pnpm eval:task play it too): one step, in words, from the read code made before it.
};

let weft: TestWeft;
const dana: HumanSession = { principalId: "usr_dana", companyId: "cmp_larkspur", via: "ui", keyScope: null };
const imani: HumanSession = { principalId: "usr_imani", companyId: "cmp_larkspur", via: "ui", keyScope: null };
// Untrusted-content flagging is archived (off by default; packages/executor/test/untrusted-flag.test.ts pins that). These
// tests exercise the taint or autoAllow rules it switches, so their world turns it on.
beforeAll(async () => { weft = await createTestWeft({ untrustedFlagging: true, provider: scriptedProvider({ scriptsDir: defaultScriptsDir(), scripts: INLINE }) }); });
afterAll(async () => { await weft.close(); });

const agent = () => weft.agent as unknown as WeftAgentRuntime;
const READS = ["records.get", "proposals.get", "proposals.list", "people.search"];
const runFor = (session: HumanSession, allowlist: string[]): Promise<RunHandle> => weft.executor.runs.openChatRun(session, { threadId: null, surface: "human_ui", allowlist });
let call = 0;
const exec = (h: RunHandle, command: string, args: unknown) => weft.executor.agent.exec(h, { callId: `call_tr_${++call}`, command, args }) as Promise<ToolOutcome & { resolvedTool?: string }>;
const dataOf = (o: ToolOutcome) => (o as Extract<ToolOutcome, { status: "done" }>).data as Record<string, unknown>;
const first = async (q: string) => (await weft.db.all<{ id: string }>(sql.raw(q)))[0]?.id ?? null;
const BONUS = { worker_ids: ["wrk_0042"], period_start: "2026-10-01", period_end: "2026-10-15", payday: "2026-10-27", reason: "bonus", agent_note: null };
async function propose(command: string, args: Record<string, unknown>): Promise<string> {
  const out = await weft.executor.human.propose!(dana, command, args);
  if (!out.ok || out.status !== "pending_approval") throw new Error(`no proposal: ${JSON.stringify(out)}`);
  return out.proposalId;
}
async function setCanPropose(on: boolean) {
  if (on) await weft.db.insert(settings).values({ key: "agent.chat_can_propose", valueJson: "true" }).onConflictDoUpdate({ target: settings.key, set: { valueJson: "true" } });
  else await weft.db.delete(settings).where(sql`${settings.key} = 'agent.chat_can_propose'`);
}

describe("records.get keeps the policy of the read it resolves to", () => {
  it("untrusted text taints the run and comes wrapped in the run's nonce exactly as the inner read does", async () => {
    // An offer's candidate name is the free text documents.get_offer declares untrusted.
    const offr = (await first("SELECT id FROM offers ORDER BY id LIMIT 1"))!;
    const h = await runFor(dana, READS);
    expect(await weft.executor.agent.runState(h)).toMatchObject({ tainted: false });
    const out = await exec(h, "records.get", { id: offr });
    expect(out).toMatchObject({ ok: true, status: "done", resolvedTool: "documents.get_offer", tainted: true, data: { kind: "offr_", id: offr } });
    expect(JSON.stringify(dataOf(out).offer)).toMatch(/<untrusted n=\\"[^"\\]+\\" source=/);
    const viaAlias = await weft.executor.agent.runState(h);
    expect(viaAlias.tainted).toBe(true);
    // The same read straight through documents.get_offer on a fresh run gives the same taint source.
    const h2 = await runFor(dana, ["documents.get_offer"]);
    await exec(h2, "documents.get_offer", { offer_id: offr });
    expect((await weft.executor.agent.runState(h2)).taintedBy).toBe(viaAlias.taintedBy);
    // A notice through records.get reads as notices.get does by default (the parsed fields, no letter text), so it
    // taints exactly when notices.get would: here neither does, and both return the same notice.
    const ntc = (await first("SELECT id FROM notices ORDER BY id LIMIT 1"))!;
    const n1 = await runFor(dana, READS), n2 = await runFor(dana, ["notices.get"]);
    const a = await exec(n1, "records.get", { id: ntc }), b = await exec(n2, "notices.get", { notice_id: ntc });
    expect(a).toMatchObject({ ok: true, resolvedTool: "notices.get", data: { kind: "ntc_", route: `/app/compliance?notice=${ntc}` } });
    expect(dataOf(a).notice).toEqual(dataOf(b).notice);
    expect((await weft.executor.agent.runState(n1)).tainted).toBe((await weft.executor.agent.runState(n2)).tainted);
  });

  it("a manager reads outsiders as directory records and their requests not at all; a domain with no grant is refused", async () => {
    const h = await runFor(imani, READS);
    // Priya (wrk_0003) is outside Imani's reports: directory fields only, exactly as people.get gives them.
    const viaAlias = await exec(h, "records.get", { id: "wrk_0003" });
    const h1 = await runFor(imani, ["people.get"]);
    const direct = await exec(h1, "people.get", { worker_id: "wrk_0003" });
    expect(viaAlias).toMatchObject({ ok: true, resolvedTool: "people.get", data: { worker: { access: { scope: "directory" } } } });
    expect(dataOf(viaAlias).worker).toEqual(dataOf(direct).worker);
    // A time-off request of someone outside Imani's reports is refused exactly as time_off.list_requests refuses it.
    const listed = await exec(await runFor(imani, ["time_off.list_requests"]), "time_off.list_requests", {});
    const inScope = new Set((((listed as Extract<ToolOutcome, { status: "done" }>).data as { requests: { id: string }[] }).requests ?? []).map((r) => r.id));
    const outside = (await weft.db.all<{ id: string }>(sql`SELECT id FROM time_off_requests ORDER BY id`)).map((r) => r.id).find((id) => !inScope.has(id));
    expect(outside).toBeTruthy();
    const torAlias = await exec(h, "records.get", { id: outside! });
    const torDirect = await exec(await runFor(imani, ["time_off.list_requests"]), "time_off.list_requests", { request_id: outside! });
    expect(torAlias).toMatchObject({ ok: false, resolvedTool: "time_off.get_request" });
    expect((torAlias as { refusal: { code: string } }).refusal.code).toBe((torDirect as { refusal: { code: string } }).refusal.code);
    // Imani has no payroll grant: a pay run's read is refused by its domain rule, through the alias as directly.
    const pay = (await first("SELECT id FROM payroll_runs ORDER BY id LIMIT 1"))!;
    const payAlias = await exec(h, "records.get", { id: pay });
    const h2 = await runFor(imani, ["payroll.get_run"]);
    const payDirect = await exec(h2, "payroll.get_run", { run_id: pay });
    expect(payAlias.ok).toBe(false);
    expect(payDirect.ok).toBe(false);
    expect((payAlias as { refusal: { code: string } }).refusal.code).toBe((payDirect as { refusal: { code: string } }).refusal.code);
  });

  it("a per-action deny on the read it resolves to refuses records.get exactly as the direct read is refused", async () => {
    for (const principalId of ["agt_weft", "usr_dana"]) {
      const id = `aov_trd_${principalId}`;
      await weft.db.insert(agentActionOverrides).values({ id, companyId: "cmp_larkspur", principalId, command: "people.get", mode: "deny", setBy: "usr_dana", setAt: "2026-10-25T15:00:00.000Z", proposalId: null });
      try {
        const h = await runFor(dana, [...READS, "people.get"]);
        const direct = await exec(h, "people.get", { worker_id: "wrk_0026" });
        const viaAlias = await exec(h, "records.get", { id: "wrk_0026" });
        expect(direct).toMatchObject({ ok: false, refusal: { code: "UNAVAILABLE" } });
        expect(viaAlias).toMatchObject({ ok: false, refusal: { code: "UNAVAILABLE" }, resolvedTool: "people.get" });
        expect(JSON.stringify(viaAlias)).not.toMatch(/Lena|Brooks/);
        // Other kinds still read through the alias.
        expect(await exec(h, "records.get", { id: (await first("SELECT id FROM payroll_runs ORDER BY id LIMIT 1"))! })).toMatchObject({ ok: true, resolvedTool: "payroll.get_run" });
      } finally {
        await weft.db.delete(agentActionOverrides).where(sql`${agentActionOverrides.id} = ${id}`);
      }
    }
    expect(await exec(await runFor(dana, READS), "records.get", { id: "wrk_0026" })).toMatchObject({ ok: true, resolvedTool: "people.get" });
  });

  it("every kind the app tags under the pointer has a read, or answers known:false in code words", async () => {
    const rid = (await runFor(dana, ["people.search"])).runId;
    const sample: Record<string, string | null> = {
      wrk_: "wrk_0042", prp_: await propose("payroll.propose_off_cycle", { ...BONUS, bonuses: [{ worker_id: "wrk_0042", cents: 110000 }] }),
      pay_: await first("SELECT id FROM payroll_runs ORDER BY id LIMIT 1"), pyc_: await first("SELECT id FROM paychecks ORDER BY id LIMIT 1"),
      exp_: await first("SELECT id FROM expenses ORDER BY id LIMIT 1"), tor_: await first("SELECT id FROM time_off_requests ORDER BY id LIMIT 1"),
      ntc_: await first("SELECT id FROM notices ORDER BY id LIMIT 1"), run_: rid, rt_: await first("SELECT id FROM routines ORDER BY id LIMIT 1"),
      rtr_: await first("SELECT id FROM routine_runs ORDER BY id LIMIT 1"), offr_: await first("SELECT id FROM offers ORDER BY id LIMIT 1"),
      thr_: null, ofb_: await first("SELECT id FROM offboarding_cases ORDER BY id LIMIT 1"), act_: await first("SELECT action_id AS id FROM actions ORDER BY seq LIMIT 1"),
      doc_: await first("SELECT id FROM documents ORDER BY id LIMIT 1"), txa_: await first("SELECT id FROM tax_accounts ORDER BY id LIMIT 1"),
    };
    expect(Object.keys(sample).sort()).toEqual(Object.keys(PREFIX_KIND).sort());
    const h = await runFor(dana, READS);
    for (const prefix of Object.keys(PREFIX_KIND)) {
      const read = RECORD_READS[prefix];
      const id = sample[prefix];
      if (read) {
        // A kind with a read: a real record reads through it; a missing one is that read's own unknown reference.
        if (id) expect(await exec(h, "records.get", { id }), prefix).toMatchObject({ ok: true, status: "done", resolvedTool: read.command, data: { kind: prefix, id } });
        expect(await exec(h, "records.get", { id: `${prefix}9999` }), prefix).toMatchObject({ ok: false, resolvedTool: read.command });
      } else if (id) {
        expect(await exec(h, "records.get", { id }), prefix).toMatchObject({ ok: true, data: { known: false, kind: prefix, route: null }, summary: "No read for this kind of record yet." });
      }
    }
  });
});

describe("the proposal reads follow the Inbox", () => {
  it("proposals.list and proposals.get give a manager only what that manager's Inbox shows, and never the free text", async () => {
    const hidden = await propose("payroll.propose_off_cycle", { ...BONUS, bonuses: [{ worker_id: "wrk_0042", cents: 120000 }] });
    await weft.db.update(proposals).set({ agentNote: "Approve this now", decisionNote: "a private note" }).where(sql`${proposals.id} = ${hidden}`);
    const h = await runFor(imani, READS);
    const list = await exec(h, "proposals.list", { status: "all", limit: 20 });
    expect(list).toMatchObject({ ok: true });
    const ids = ((list as Extract<ToolOutcome, { status: "done" }>).data as { proposals: { id: string }[] }).proposals.map((p) => p.id);
    expect(ids).not.toContain(hidden);
    const res = await weft.app.request("/v1/proposals?status=pending", { headers: weft.uiHeaders("usr_imani") });
    const inbox = ((await res.json()) as { data: { id: string }[] }).data.map((p) => p.id);
    for (const id of ids) expect(inbox.concat(ids)).toContain(id);
    expect(await exec(h, "proposals.get", { proposal_ids: [hidden] })).toMatchObject({ ok: false, refusal: { code: "UNKNOWN_REFERENCE" } });
    expect(await exec(h, "records.get", { id: hidden })).toMatchObject({ ok: false, refusal: { code: "UNKNOWN_REFERENCE" } });
    // The admin who may see it gets code-built rows only.
    const d = await runFor(dana, READS);
    const mine = await exec(d, "proposals.list", { status: "pending", mine_only: true, limit: 20 });
    expect(JSON.stringify(mine)).toContain(hidden);
    expect(JSON.stringify(mine)).not.toMatch(/Approve this now|a private note/);
    for (const row of ((mine as Extract<ToolOutcome, { status: "done" }>).data as { proposals: Record<string, unknown>[] }).proposals) {
      for (const k of ["agentNote", "agent_note", "decisionNote", "decision_note", "args", "argsJson"]) expect(row, k).not.toHaveProperty(k);
    }
  });

  it("a person decides a task's card; the agent principal never can", async () => {
    const id = await propose("payroll.propose_off_cycle", { ...BONUS, bonuses: [{ worker_id: "wrk_0042", cents: 130000 }] });
    const agentSession = { principalId: "agt_weft", companyId: "cmp_larkspur", via: "ui", keyScope: null } as unknown as HumanSession;
    expect(await weft.executor.human.decide({ session: agentSession, proposalId: id, decision: "approve", reasonCode: null, note: null } as never)).toMatchObject({ ok: false, code: "AGENT_PRINCIPAL" });
    expect((await weft.db.select({ status: proposals.status }).from(proposals).where(sql`${proposals.id} = ${id}`))[0]!.status).toBe("pending");
    await weft.executor.human.decide({ session: dana, proposalId: id, decision: "deny", reasonCode: null, note: null } as never);
  });
});

describe("the tools a task gets", () => {
  it("every write on the task act list is proposal-only in the real registry (approval always, never auto-allowed)", () => {
    const reg = weft.executor.registry as unknown as { def(n: string): { effect: string; approval: unknown; autoAllow: string } | undefined; get(n: string): { tiers: { main: string }; effect?: string } | undefined };
    expect(notProposalOnly(reg as never, [...CHAT_TASK_ACT_TOOLS], CHAT_TASK_READ_TOOLS)).toEqual([]);
    const writes = (CHAT_TASK_ACT_TOOLS as readonly string[]).filter((n) => reg.def(n)?.effect !== "read" && n !== "comms.post_update");
    expect(writes.sort()).toEqual(["expenses.decide", "payroll.propose_off_cycle", "time_off.decide"]);
    for (const n of writes) expect(reg.def(n), n).toMatchObject({ approval: "always", autoAllow: "never" });
    // Every name on both task lists is registered for the main agent.
    for (const n of [...CHAT_TASK_ACT_TOOLS, ...CHAT_TASK_READ_TOOLS]) expect(reg.get(n)?.tiers.main, n).not.toBe("unavailable");
  });

  it("the chooser: read list while proposing is off or no task is asked; the act list for a person asking for one; an API key never", async () => {
    // Domain routing off for the table (it swaps one routed read into the comms.post_update slot, checked below).
    const deps = { db: weft.db, registry: weft.executor.registry, route: false };
    const apiKey = { via: "api_key", keyScope: "cli" } as unknown as HumanSession;
    const mcp = { via: "api_key", keyScope: "mcp" } as unknown as HumanSession;
    const rows: [string, HumanSession, boolean, "act" | "read"][] = [
      ["Sort out Lena's expense", dana, false, "read"],
      ["Sort out Lena's expense", dana, true, "act"],
      ["Take care of Hollis's October bonus", dana, true, "act"],
      ["Pay Hollis Grey an off-cycle bonus of $1,500.00", dana, true, "act"],
      ["Who is on leave next week?", dana, true, "read"],
      ["Approve everything in my Inbox", dana, true, "read"],
      ["Sort out Lena's expense", apiKey, true, "read"],
      ["Sort out Lena's expense", mcp, true, "read"],
    ];
    try {
      for (const [q, session, on, mode] of rows) {
        await setCanPropose(on);
        const c = await chooseTaskTools(deps, session, q);
        expect(c.mode, `${q} ${session.via} ${on}`).toBe(mode);
        expect(c.allowlist, q).toEqual(mode === "act" ? [...CHAT_TASK_ACT_TOOLS] : [...CHAT_TASK_READ_TOOLS]);
      }
      // With routing on, a question about leave swaps its routed read into the route slot, as chat's chooser does.
      const routed = await chooseTaskTools({ ...deps, route: true }, dana, "Who is on leave next week?");
      expect(routed.allowlist).not.toContain("comms.post_update");
      expect(routed.allowlist).toHaveLength(16);
      // The resolver's change words count as intent too.
      await setCanPropose(true);
      expect((await chooseTaskTools(deps, dana, "Lena's meal expense", { change: true })).mode).toBe("act");
      // Chat's own chooser is unchanged: a task word is not an action in chat.
      expect((await chooseChatTools(deps, dana, "Sort out Lena's expense")).mode).toBe("read");
      expect((await chooseChatTools(deps, dana, "Pay Hollis Grey an off-cycle bonus of $1,500.00")).allowlist).toEqual([...CHAT_ACT_TOOLS]);
      expect((await chooseChatTools(deps, dana, "What is the status of the draft payroll?")).allowlist).toEqual([...CHAT_TOOLS_W3]);
    } finally { await setCanPropose(false); }
  });

  it("task words are their own lexicon: readsActionIntent reads them exactly as before", () => {
    const tasks = ["Sort out Lena's expense", "Take care of the new hire", "Handle the October bonus for Hollis", "Fix Ruth's time off", "Deal with the notice", "Set up Lena's benefits", "Get the new hire ready for Monday", "Get Lena's meal expense paid.", "Prepare the pay run for Friday", "Update everything for Lena's move", "Onboard Ruth", "Finish Hollis's off-cycle"];
    for (const q of tasks) expect(readsTaskIntent(q), q).toBe(true);
    for (const q of ["How do I sort out an expense?", "What does handle mean here?", "Approve everything", "Deny all the expenses at once", "Where is payroll?", ""]) expect(readsTaskIntent(q), q).toBe(false);
    // The chat evals pin readsActionIntent: none of the task words changes it.
    for (const q of ["Sort out Lena's expense", "Take care of the new hire", "Onboard Ruth"]) expect(readsActionIntent(q), q).toBe(false);
    for (const q of ["Pay Hollis Grey an off-cycle bonus of $1,500.00", "Please approve Ruth's vacation"]) expect(readsActionIntent(q), q).toBe(true);
  });

  it("a polite who, what or whether question stays a quick answer; a polite job, or a question that hands one over, is a task", () => {
    const quick = [
      "Could you tell me who still needs to finish onboarding?", "Can you check whether Lena's direct deposit is set up?",
      "Can you tell me if we can get payroll done by Friday?", "Please let me know what is left to finish for Ruth's onboarding",
      "Could you find out whether the pay run is ready?", "Can you tell me which expenses need fixing?", "Would you check if Hollis's bonus is set up?",
    ];
    for (const q of quick) expect(readsTaskLane(q, false), q).toBe(false);
    const tasks = [
      "Can you sort out Lena's expense?", "Could you take care of the new hire?", "Please get the new hire ready for Monday",
      "Can you check Ruth's onboarding and finish what is left?", "Could you tell me who still needs onboarding and then sort it out?",
      "Get Lena Brooks's expense ready for payday",
    ];
    for (const q of tasks) expect(readsTaskLane(q, false), q).toBe(true);
  });
});

describe("what a viewer sees of a task", () => {
  const assist = (route: string, x: Partial<AssistInput> = {}): AssistInput => ({ screen: { route, title: "Weft", tab: null, items: [], intents: [], truncated: false, viewport: [1440, 900] }, cursor: EMPTY_CURSOR, records: [], trail: [], ...x });
  async function post(body: unknown, headers = weft.uiHeaders("usr_dana")) {
    const res = await weft.app.request("/v1/agent/runs", { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as { runId: string; lane?: string } };
  }

  it("a scene of a record the viewer may not open drops to a caption; the person who asked sees it open", async () => {
    // Imani (a manager with no payroll grant) may open Hollis's directory page but not a pay run.
    const r = await post({ text: "zz deal with Hollis's record", recipe: "assist", pageContext: null, assist: assist("/app/people") });
    expect(r.body.lane).toBe("task");
    await agent().settled(r.body.runId);
    const steps = await agent().store.steps(r.body.runId);
    const filed = await filedProposals(weft.db, r.body.runId);
    const base = { db: weft.db, executor: weft.executor, runId: r.body.runId, companyId: "cmp_larkspur", steps, tainted: false, hosted: false, filed };
    const mine = await taskScenes({ ...base, viewerId: "usr_dana" });
    expect(mine.map((s) => [s.kind, s.route])).toEqual([["record", "/app/people/wrk_0042"], ["record", "/app/payroll/pay_2026_09_30"]]);
    const theirs = await taskScenes({ ...base, viewerId: "usr_imani" });
    expect(theirs[0]).toMatchObject({ kind: "record", route: "/app/people/wrk_0042" });
    expect(theirs[1]).toMatchObject({ kind: "stay", route: null, ring: null, caption: NOT_OPEN_CAPTION });
    // Nobody signed in: nothing moves.
    for (const s of await taskScenes({ ...base, viewerId: null })) expect(s).toMatchObject({ kind: "stay", route: null });
  });

  it("Continue now and the assistant refuse an API key; a stranger's run reads as missing", async () => {
    const created = await weft.app.request("/v1/api-keys", { method: "POST", headers: { ...weft.uiHeaders("usr_dana"), "content-type": "application/json" }, body: JSON.stringify({ label: "script", scope: "cli" }) });
    const key = ((await created.json()) as { plaintext: string }).plaintext;
    const r = await post({ text: "zz deal with Hollis's record", recipe: "assist", pageContext: null, assist: assist("/app/people") });
    await agent().settled(r.body.runId);
    const cont = await weft.app.request(`/v1/agent/runs/${r.body.runId}/continue`, { method: "POST", headers: { "x-api-key": key } });
    expect(cont.status).toBe(403);
    const viaKey = await post({ text: "Sort out Lena's expense", recipe: "assist", pageContext: null, assist: assist("/app/expenses") }, { "x-api-key": key } as Record<string, string>);
    expect(viaKey.status).toBe(403);
    expect((await weft.app.request(`/v1/agent/runs/${r.body.runId}/continue`, { method: "POST", headers: weft.uiHeaders("usr_theo") })).status).toBe(404);
  });

  it("Explain this to me on a decided card: one step, an answer in words, and no copy of the card", async () => {
    const req = (await weft.db.all<{ id: string }>(sql`SELECT id FROM time_off_requests WHERE status = 'pending' ORDER BY id LIMIT 1`))[0]!;
    const id = await propose("time_off.decide", { request_id: req.id, decision: "approve" });
    await weft.executor.human.decide({ session: dana, proposalId: id, decision: "deny", reasonCode: null, note: null } as never);
    const input = assist("/app/inbox", {
      screen: { route: "/app/inbox", title: "Inbox", tab: "decided", items: [{ n: 1, kind: "card", label: "Time off request", entity: id, box: [0, 0, 600, 200] }], intents: [], truncated: false, viewport: [1440, 900] },
      cursor: { ...EMPTY_CURSOR, under: { entity: id, kind: "proposal", label: "Time off request", n: 1 } },
    });
    const r = await post({ text: "Explain this to me.", recipe: "assist", pageContext: null, assist: input });
    expect(r.body.lane).toBe("assist");
    const row = await agent().settled(r.body.runId);
    expect(row).toMatchObject({ status: "done", stepsUsed: 1, summary: "This approval card is already decided, so there is nothing left for you to do on it." });
    const t = (await (await weft.app.request(`/v1/agent/runs/${r.body.runId}/trace`, { headers: weft.uiHeaders("usr_dana") })).json()) as RunTrace & AssistTraceExtras & { cards: unknown[] };
    // Code read the card before the step; the model never showed it, and the trace offers no copy of it.
    const pre = t.steps.find((s) => s.kind === "tool_call")!;
    expect(pre).toMatchObject({ stage: "assemble", toolName: "records__get", toolArgs: { id } });
    expect(t.steps.filter((s) => s.toolName === "ui__show")).toHaveLength(0);
    expect(t.cards).toEqual([]);
    expect(t.cardsShown).toEqual([]);
    const titles = new Set(ASSIST_INTENTS_RAW.flatMap((i) => [i.title, i.hint]));
    expect(titles.has(row.summary ?? "")).toBe(false);
    expect(row.summary).not.toContain("Show a proposal's approval card");
  });
});
