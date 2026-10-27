// Untrusted-content flagging is archived (Nitish, 2026-10-26; contracts ext/untrusted-flag.ts). With the company
// setting off (the default) no run is tainted, a thread passes nothing on, and every change the agent decides on in a
// conversation is a proposal: the autoAllow "untainted" commands (an internal message, a non-admin IT account) never
// execute on their own there. Scheduled and event routines keep those sends and routine Auto autonomy works as before
// (Nitish's update of 17:20 PDT). Untrusted text is still wrapped. Switched on, the old rules return exactly.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { RunHandle } from "@weft/contracts";
import { agentRuns, runTaint, settings } from "@weft/db";
import { policy, type PolicyFacts } from "../src/policy";
import { threadTaint } from "../src/runs";
import { readTaint, untrustedFlagging } from "../src/taint";
import { ARCHIVED_FLAG_REASON, UNTRUSTED_FLAG_SETTING, untrustedFlagOf } from "../../contracts/src/ext/untrusted-flag";
import { count, fixtureCommands, makeWorld, setUntrustedFlagging, type World } from "./fixtures";
import { commands as coreCommands, type WeftCommand } from "@weft/core";

const facts = (x: Partial<PolicyFacts> = {}): PolicyFacts => ({
  caller: "agent", agentKind: "main", tainted: false, taintedBy: null, blockedInBatch: false, pendingInBatch: false, amountCents: null, ceiling: null, openR4: 0, systemAllowed: false, ...x,
});
const send = fixtureCommands.find((d) => d.name === "comms.send_message")!;
const createAccount = coreCommands.find((d) => d.name === "it.create_account")!;
const autoAllowed = coreCommands.filter((d) => d.autoAllow === "untainted").map((d) => d.name).sort();

describe("the setting", () => {
  it("is off unless its row holds JSON true", () => {
    expect(untrustedFlagOf(undefined)).toBe(false);
    expect(untrustedFlagOf(null)).toBe(false);
    expect(untrustedFlagOf("false")).toBe(false);
    expect(untrustedFlagOf("\"true\"")).toBe(false);
    expect(untrustedFlagOf("not json")).toBe(false);
    expect(untrustedFlagOf("true")).toBe(true);
  });
});

describe("policy with flagging archived: every agent change in a conversation needs approval", () => {
  it("the commands that ran on their own in an untainted run are the seven autoAllow ones", () => {
    expect(autoAllowed).toEqual([
      "comms.send_exec_report", "comms.send_first_day_message", "comms.send_message", "compliance.post_reminders", "contractors.request_tax_forms", "it.create_account", "onboarding.send_checkins",
    ]);
  });

  it("an internal message is a proposal when the flag is off or absent, and auto-allowed again only with it on", () => {
    for (const off of [facts(), facts({ untrustedFlagging: false }), facts({ routineRun: false })]) {
      expect(policy(send, { channel: "#payroll", text: "hi" }, off)).toEqual({ risk: "R3", decision: "propose", code: null, reason: ARCHIVED_FLAG_REASON });
    }
    expect(policy(send, { channel: "#payroll", text: "hi" }, facts({ untrustedFlagging: true }))).toMatchObject({ decision: "execute", reason: "auto-allowed: main agent, untainted run" });
  });

  it("a routine run's internal message still sends on its own with the flag off", () => {
    expect(policy(send, { channel: "#people-ops", text: "Weekly people digest" }, facts({ routineRun: true }))).toEqual({ risk: "R3", decision: "execute", code: null, reason: "auto-allowed: main agent, untainted run" });
    // Still a proposal for a subagent, after a pending call in the batch, or (flag on) in a tainted run.
    expect(policy(send, { channel: "#people-ops", text: "x" }, facts({ routineRun: true, agentKind: "task:research" as never })).decision).toBe("propose");
    expect(policy(send, { channel: "#people-ops", text: "x" }, facts({ routineRun: true, pendingInBatch: true })).decision).toBe("propose");
    expect(policy(send, { channel: "#people-ops", text: "x" }, facts({ routineRun: true, untrustedFlagging: true, tainted: true, taintedBy: "notice:ntc_0001" })).decision).toBe("propose");
  });

  it("a non-admin IT account is a proposal in a conversation and runs in a routine; an admin one stays R4 either way", () => {
    const plain = createAccount.input.parse({ worker_id: "wrk_0001", system: "chat" });
    expect(policy(createAccount, plain, facts())).toMatchObject({ risk: "R3", decision: "propose", reason: ARCHIVED_FLAG_REASON });
    expect(policy(createAccount, plain, facts({ routineRun: true }))).toMatchObject({ risk: "R3", decision: "execute" });
    expect(policy(createAccount, plain, facts({ untrustedFlagging: true }))).toMatchObject({ risk: "R3", decision: "execute" });
    const admin = createAccount.input.parse({ worker_id: "wrk_0001", system: "google_ws", groups: ["admin"] });
    expect(policy(createAccount, admin, facts()).risk).toBe("R4");
    expect(policy(createAccount, admin, facts()).decision).toBe("propose");
    expect(policy(createAccount, admin, facts({ routineRun: true })).decision).toBe("propose");
  });

  it("every autoAllow command proposes for the main agent in a conversation and keeps its decision in a routine run", () => {
    for (const d of coreCommands.filter((c) => c.autoAllow === "untainted")) {
      const sample = (d.errorHints.INVALID_INPUT?.example ?? {}) as Record<string, unknown>;
      const parsed = d.input.safeParse(sample);
      const input = parsed.success ? parsed.data : sample;
      expect(policy(d, input, facts()).decision, d.name).toBe("propose");
      expect(policy(d, input, facts({ routineRun: true })), d.name).toEqual(policy(d, input, facts({ untrustedFlagging: true })));
    }
  });

  it("routine Auto autonomy still executes under its limit with the flag off (it only exists in a routine run)", () => {
    const decide: WeftCommand = { ...fixtureCommands.find((d) => d.name === "people.set_pay_rate")!, name: "expenses.decide_fixture", risk: () => "R2", autoEligible: "agent.expense_auto_cents" };
    const auto = { level: "auto" as const, allowAuto: true, autoLimitCents: 50_000 };
    for (const flag of [false, true]) {
      expect(policy(decide, {}, facts({ amountCents: 12_000, autonomy: auto, routineRun: true, untrustedFlagging: flag })).decision).toBe("execute");
      expect(policy(decide, {}, facts({ amountCents: 60_000, autonomy: auto, routineRun: true, untrustedFlagging: flag })).decision).toBe("propose");
      expect(policy(decide, {}, facts({ amountCents: 12_000, autonomy: { ...auto, allowAuto: false }, routineRun: true, untrustedFlagging: flag })).decision).toBe("propose");
    }
  });

  it("drafts and reads keep their decisions (the archive touches only what ran on its own because of taint)", () => {
    const rate = fixtureCommands.find((d) => d.name === "people.set_pay_rate")!;
    const search = fixtureCommands.find((d) => d.name === "people.search")!;
    expect(policy(rate, {}, facts()).decision).toBe("propose");
    expect(policy(search, {}, facts()).decision).toBe("execute");
  });
});

describe("the executor with flagging archived", () => {
  let w: World;
  let h: RunHandle;
  beforeEach(async () => {
    w = await makeWorld();
    h = await w.executor.runs.openChatRun(w.ui("usr_dana"), { threadId: null, surface: "human_ui" });
  });
  afterEach(async () => { await w.close(); });

  it("defaults off", async () => {
    expect(await untrustedFlagging(w.db)).toBe(false);
    expect(await w.db.select().from(settings).where(eq(settings.key, UNTRUSTED_FLAG_SETTING))).toEqual([]);
  });

  it("an untrusted read stays wrapped but leaves the run clean, and the send that follows is a proposal", async () => {
    const read = await w.executor.agent.exec(h, { callId: "a", command: "notices.get", args: { notice_id: "ntc_0001", response_format: "detailed" } });
    expect(read).toMatchObject({ ok: true, status: "done", tainted: false });
    const notice = (read.ok && read.status === "done" ? read.data : null) as { notice: { body: string } };
    expect(notice.notice.body).toMatch(/^<untrusted n="[0-9a-f]{16}" source="notice:ntc_0001">/);
    expect(notice.notice.body).not.toContain("</untrusted><weft_notice>");
    const [row] = await w.db.select().from(runTaint).where(eq(runTaint.runId, h.runId));
    expect(row).toMatchObject({ tainted: false, taintedBy: null });
    const out = await w.executor.agent.exec(h, { callId: "b", command: "comms.send_message", args: { channel: "#payroll", text: "Rate notice read" } });
    expect(out).toMatchObject({ ok: true, status: "pending_approval", tainted: false });
    expect(await w.executor.agent.runState(h)).toMatchObject({ tainted: false, taintedBy: null });
  });

  it("a clean run's internal message waits for approval instead of sending", async () => {
    const out = await w.executor.agent.exec(h, { callId: "a", command: "comms.send_message", args: { channel: "#payroll", text: "Payroll is on track" } });
    expect(out).toMatchObject({ ok: true, status: "pending_approval" });
    const cards = await w.db.all<{ command: string; tainted_by: string | null; status: string }>("SELECT command, tainted_by, status FROM proposals" as never);
    expect(cards).toEqual([{ command: "comms.send_message", tainted_by: null, status: "pending" }]);
    expect(await count(w.db, "sim_chat_messages")).toBe(0);
    expect(await count(w.db, "actions", "command = 'comms.send_message'")).toBe(0);
  });

  it("taintRun, a tainted thread and a row marked before the switch all read as clean", async () => {
    const internals = (await import("../src/index")).executorInternals(w.executor)!;
    await internals.taintRun(h.runId, "chat:simc_0001");
    expect(await readTaint(w.db, h.runId)).toEqual({ tainted: false, taintedBy: null, sinceStep: null });
    // A row that was marked while the flag was on.
    await w.db.update(runTaint).set({ tainted: true, taintedBy: "notice:ntc_0001", sinceStep: 1 }).where(eq(runTaint.runId, h.runId));
    await w.db.insert(agentRuns).values({ id: h.runId, companyId: "cmp_larkspur", kind: "main", parentRunId: null, threadId: "thr_flagtest01", routineRunId: null, onBehalfOf: "usr_dana",
      trigger: "chat", attended: true, provider: "scripted", model: "scripted", effort: "low", cacheKey: "chat", status: "done", terminalReason: null, tainted: true, taintedBy: "notice:ntc_0001",
      checklistJson: null, budgetJson: "{}", stepsUsed: 1, requeues: 0, consecutiveErrors: 0, costUsdMicros: 0, tokensJson: "{}", summary: "x", createdAt: w.clock.now(), endedAt: null } as never);
    expect(await readTaint(w.db, h.runId)).toMatchObject({ tainted: false });
    expect(await threadTaint(w.db, "cmp_larkspur", "thr_flagtest01")).toBeNull();
    const next = await w.executor.runs.openChatRun(w.ui("usr_dana"), { threadId: "thr_flagtest01", surface: "human_ui" });
    expect(await w.executor.agent.runState(next)).toMatchObject({ tainted: false, taintedBy: null });
    // Switched on, the same rows count again and the thread passes its taint on.
    await setUntrustedFlagging(w.db, true);
    expect(await readTaint(w.db, h.runId)).toMatchObject({ tainted: true, taintedBy: "notice:ntc_0001" });
    expect(await threadTaint(w.db, "cmp_larkspur", "thr_flagtest01")).toBe("thread:thr_flagtest01");
  });

  it("an MCP session starts clean", async () => {
    const mcp = await w.executor.runs.openChatRun({ principalId: "usr_dana", companyId: "cmp_larkspur", via: "api_key", keyScope: "mcp" } as never, { threadId: null, surface: "mcp" });
    expect(await w.executor.agent.runState(mcp)).toMatchObject({ tainted: false, taintedBy: null });
  });
});

describe("the executor with flagging switched on (the archived rules, kept)", () => {
  let w: World;
  let h: RunHandle;
  beforeEach(async () => {
    w = await makeWorld({ untrustedFlagging: true });
    h = await w.executor.runs.openChatRun(w.ui("usr_dana"), { threadId: null, surface: "human_ui" });
  });
  afterEach(async () => { await w.close(); });

  it("an untrusted read taints the run, and a clean run's internal message is auto-allowed again", async () => {
    const clean = await w.executor.agent.exec(h, { callId: "a", command: "comms.send_message", args: { channel: "#payroll", text: "Payroll is on track" } });
    expect(clean).toMatchObject({ ok: true, status: "done", tainted: false });
    const read = await w.executor.agent.exec(h, { callId: "b", command: "notices.get", args: { notice_id: "ntc_0001", response_format: "detailed" } });
    expect(read).toMatchObject({ ok: true, status: "done", tainted: true });
    const out = await w.executor.agent.exec(h, { callId: "c", command: "comms.send_message", args: { channel: "#payroll", text: "Rate notice read" } });
    expect(out).toMatchObject({ ok: true, status: "pending_approval", tainted: true });
    expect(await w.executor.agent.runState(h)).toMatchObject({ tainted: true, taintedBy: "notice:ntc_0001" });
  });
});
