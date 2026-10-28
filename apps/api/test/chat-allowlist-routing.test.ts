// Wave 4 chat domain routing (docs/evals/error-analysis.md FM2): the comms.post_update slot, which chat is never
// offered, carries one domain read chosen by code from the person's words. Round 2 (round1-analysis.md R5, R6): the
// integrations domain also swaps integrations.status into the tax registrations slot, and a contractors route brings
// contractors.list_payouts. Read-only, at most 16 names, frozen in the run's allowlist when the run opens. Scripted
// provider only; nothing here calls a live model.
// Data lanes (2026-10-28): every screen's own reads are routed too, and a narrated task or the cursor's hand-off whose
// words name no domain takes the domain of the page it was asked on.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { CHAT_ACT_TOOLS, CHAT_DOMAIN_ROUTES, CHAT_ROUTE_SLOT, CHAT_ROUTE_SPARE, CHAT_TASK_READ_TOOLS, CHAT_TOOLS_W3, W3_SETTINGS } from "@weft/contracts";
import { execRuns, settings } from "@weft/db";
import { createTestWeft, type TestWeft } from "../src/testing";
import { chooseChatTools, chooseTaskTools, pageDomain, registered, routedDomain, routeInto } from "../src/agent/chat-allowlist";

/**
 * Routed reads the tool fixes add on another branch (offers.list, payroll.get_paycheck). Until they are registered
 * their routes route nothing; once registered they are held to every rule below. Remove a name here when it lands.
 */
const PENDING = new Set<string>(["offers.list", "payroll.get_paycheck"]);

let weft: TestWeft;
beforeAll(async () => { weft = await createTestWeft(); });
afterAll(async () => { await weft.close(); });

const session = (principalId: string) => ({ principalId, companyId: "cmp_larkspur", via: "ui" as const, keyScope: null });
async function setCanPropose(on: boolean) {
  await weft.db.insert(settings).values({ key: W3_SETTINGS.chatCanPropose, valueJson: JSON.stringify(on) }).onConflictDoUpdate({ target: settings.key, set: { valueJson: JSON.stringify(on) } });
}
type Def = { effect: string; approval: unknown; autoAllow: string };
const reg = () => weft.executor.registry as typeof weft.executor.registry & { def(n: string): Def | undefined };

describe("routedDomain", () => {
  it("names the domain a request asks about, and nothing for other questions", () => {
    expect(routedDomain("Did the benefits carrier overbill us this month?")?.tool).toBe("benefits.list_findings");
    expect(routedDomain("Are our benefits invoices right?")?.tool).toBe("benefits.list_findings");
    expect(routedDomain("Fix the Workday conflict for Ruth.")?.tool).toBe("integrations.list_sync_items");
    expect(routedDomain("Is the Greenhouse sync healthy?")?.tool).toBe("integrations.list_sync_items");
    expect(routedDomain("Who's out next week?")?.tool).toBe("time_off.team_calendar");
    expect(routedDomain("Is anyone on leave in Engineering?")?.tool).toBe("time_off.team_calendar");
    for (const t of ["How much are we paying our contractors this month?", "Which payouts are still pending?", "What is owed to the contractor in Lisbon?", "Did the pay-out to Ines go through?"]) {
      expect(routedDomain(t)?.tool, t).toBe("contractors.list_payouts");
    }
    // Earlier routes win ties: a carrier bill that is owed is a benefits question.
    expect(routedDomain("What do we owe the benefits carrier?")?.tool).toBe("benefits.list_findings");
    for (const t of ["Is Noor ready for Monday?", "Who approved the last payroll?", "Why did payroll go up in Q3?", "What is Priya Raman's current salary?", "Is it done?", "", "   "]) {
      expect(routedDomain(t), t).toBeNull();
    }
  });

  it("names every screen's own area: the audit's questions each reach a read of their data", () => {
    const cases: [string, string][] = [
      ["What's left on Imani's offboarding?", "offboarding.list_cases"],
      ["Run Imani's final pay.", "offboarding.list_cases"],
      ["Why did Hollis's gross change?", "payroll.get_paycheck"],
      ["What was deducted from Lena's paycheck?", "payroll.get_paycheck"],
      ["Why did Priya's net pay go up on Oct 15?", "payroll.get_paycheck"],
      ["How many vacation days does Ruth have left?", "time_off.get_balance"],
      ["Is Thanksgiving a paid holiday?", "time_off.get_balance"],
      ["Who hasn't elected benefits yet?", "benefits.list_open_enrollment"],
      ["Is there anything important in benefits?", "benefits.list_open_enrollment"],
      ["Who is overdue on harassment training?", "training.list_assignments"],
      ["Which laptops are still unassigned?", "it.list_devices"],
      ["What is pending in IT?", "it.list_devices"],
      ["Which offers are still open?", "offers.list"],
      ["What is waiting in hiring?", "offers.list"],
      ["Are there any open hand-offs to the tax specialist?", "handoffs.list"],
      ["Which routines are enabled?", "routines.list"],
      ["Who can approve payroll?", "settings.permission_matrix"],
      ["What's overdue on the compliance calendar?", "compliance.calendar"],
      ["Is the Q3 941 filed?", "compliance.calendar"],
      ["Show payroll cost by state", "reports.breakdown"],
      // Routes before these keep their words: who is out, contractors, sync.
      ["Who is out today?", "time_off.team_calendar"],
      ["Are there any open sync conflicts?", "integrations.list_sync_items"],
    ];
    for (const [t, tool] of cases) expect(routedDomain(t)?.tool, t).toBe(tool);
    // "IT" counts only in capitals; "it" is everyday English.
    expect(routedDomain("Is it pending?")).toBeNull();
  });

  it("every route is a registered read the main agent can use (a pending one is not registered yet, so it routes nothing)", () => {
    for (const r of CHAT_DOMAIN_ROUTES) {
      if (PENDING.has(r.tool) && !reg().get(r.tool)) continue;
      expect(reg().def(r.tool)?.effect, r.tool).toBe("read");
      expect(reg().get(r.tool)?.tiers.main, r.tool).toBe("executable");
    }
    // Each routed name is listed once, and each domain has its anchor in the comms.post_update slot.
    expect(new Set(CHAT_DOMAIN_ROUTES.map((r) => r.tool)).size).toBe(CHAT_DOMAIN_ROUTES.length);
    for (const d of new Set(CHAT_DOMAIN_ROUTES.map((r) => r.domain))) {
      expect(CHAT_DOMAIN_ROUTES.find((r) => r.domain === d)?.slot, d).toBe(CHAT_ROUTE_SLOT);
    }
  });

  it("a pending route that is not registered fails closed: nothing routed, the list unchanged", () => {
    const names = registered(reg(), CHAT_TOOLS_W3)!;
    for (const t of ["Which offers are still open?", "What was deducted from Lena's paycheck?"]) {
      const tool = routedDomain(t)!.tool;
      if (reg().get(tool)) continue;
      expect(routeInto(reg(), names, t), t).toEqual({ names, routed: null });
    }
  });
});

describe("pageDomain: the page a cursor question was asked on", () => {
  it("names the page's own area, by tab where a page holds several, and none for a page the default lists read", () => {
    const cases: [string, string | null][] = [
      ["/app/it", "it.list_devices"], ["/app/benefits", "benefits.list_open_enrollment"], ["/app/benefits?tab=reconciliation", "benefits.list_findings"],
      ["/app/time-off", "time_off.team_calendar"], ["/app/time-off?tab=balances", "time_off.get_balance"], ["/app/contractors", "contractors.list_payouts"],
      ["/app/hiring", "offers.list"], ["/app/people?tab=offers", "offers.list"], ["/app/integrations", "integrations.list_sync_items"],
      ["/app/offboarding", "offboarding.list_cases"], ["/app/offboarding/ofb_0001", "offboarding.list_cases"], ["/app/routines", "routines.list"],
      ["/app/routines/rt_payroll_reminder", "routines.list"], ["/app/settings/permissions", "settings.permission_matrix"], ["/app/reports", "reports.breakdown"],
      ["/app/compliance?tab=calendar", "compliance.calendar"], ["/app/compliance?tab=training", "training.list_assignments"], ["/app/compliance?tab=handoffs", "handoffs.list"],
      ["/app/inbox?tab=handoffs", "handoffs.list"], ["/app/people/wrk_0026?tab=it", "it.list_devices"], ["/app/people/wrk_0026?tab=time-off", "time_off.get_balance"],
      ["/app/payroll/pay_2026_10_30", "payroll.get_paycheck"],
      // The default lists read these already (registrations, rates and notices are the compliance default tabs).
      ["/app", null], ["/app/inbox", null], ["/app/people", null], ["/app/people/wrk_0026", null], ["/app/payroll", null], ["/app/expenses", null],
      ["/app/compliance", null], ["/app/compliance?tab=rates", null], ["/app/nowhere", null], ["", null],
    ];
    for (const [route, tool] of cases) expect(pageDomain(route)?.tool ?? null, route).toBe(tool);
  });

  it("a task asked on a page takes its read when the words name no domain; the words win when they do", async () => {
    await setCanPropose(false);
    const deps = { db: weft.db, registry: reg() };
    const base = registered(reg(), CHAT_TASK_READ_TOOLS)!;
    const it_ = await chooseTaskTools(deps, session("usr_dana"), "Which ones are still unassigned?", { page: "/app/it" });
    expect(it_.routed).toEqual({ domain: "it_assets", tool: "it.list_devices", tools: ["it.list_devices", "it.list_accounts"] });
    expect(it_.allowlist!.length).toBe(base.length);
    expect(it_.allowlist!.indexOf("it.list_devices")).toBe(base.indexOf(CHAT_ROUTE_SLOT));
    expect(it_.allowlist!.filter((n) => reg().def(n)?.effect !== "read")).toEqual([]);
    // The words name another area: the words win.
    expect((await chooseTaskTools(deps, session("usr_dana"), "Who is out today?", { page: "/app/it" })).routed?.tool).toBe("time_off.team_calendar");
    // No page, or a page the default lists read: nothing routed.
    expect((await chooseTaskTools(deps, session("usr_dana"), "Which ones are still unassigned?")).routed).toBeNull();
    expect((await chooseTaskTools(deps, session("usr_dana"), "Which ones are still unassigned?", { page: "/app/inbox" })).routed).toBeNull();
    // Chat's own chooser reads only the words.
    expect((await chooseChatTools(deps, session("usr_dana"), "Which ones are still unassigned?")).routed).toBeNull();
  });
});

describe("chooseChatTools with routing", () => {
  it("swaps the routed read into the comms.post_update slot: still 16 at most, still read-only", async () => {
    await setCanPropose(false);
    const base = registered(reg(), CHAT_TOOLS_W3)!;
    for (const [text, tool] of [
      ["Did the benefits carrier overbill us this month?", "benefits.list_findings"], ["Fix the Workday conflict for Ruth.", "integrations.list_sync_items"], ["Who's out next week?", "time_off.team_calendar"],
      ["How much are we paying our contractors this month?", "contractors.list_payouts"], ["Which offboarding cases are still open?", "offboarding.list_cases"], ["How many vacation days does Ruth have left?", "time_off.get_balance"],
      ["Who hasn't elected benefits yet?", "benefits.list_open_enrollment"], ["Who is overdue on harassment training?", "training.list_assignments"], ["Which laptops are still unassigned?", "it.list_devices"],
      ["Are there any open hand-offs?", "handoffs.list"], ["Which routines are enabled?", "routines.list"], ["Who can approve payroll?", "settings.permission_matrix"],
      ["What's overdue on the compliance calendar?", "compliance.calendar"], ["Show payroll cost by state", "reports.breakdown"],
    ] as const) {
      const c = await chooseChatTools({ db: weft.db, registry: reg() }, session("usr_dana"), text);
      const domain = CHAT_DOMAIN_ROUTES.find((r) => r.tool === tool)!.domain;
      expect(c.mode, text).toBe("read");
      expect(c.routed, text).toEqual({ domain, tool, tools: CHAT_DOMAIN_ROUTES.filter((r) => r.domain === domain).map((r) => r.tool) });
      expect(c.allowlist!.length).toBeLessThanOrEqual(16);
      expect(c.allowlist!.length).toBe(base.length);
      expect(c.allowlist).toContain(tool);
      expect(c.allowlist).not.toContain(CHAT_ROUTE_SLOT);
      // Same position, so every other name keeps its place.
      expect(c.allowlist!.indexOf(tool)).toBe(base.indexOf(CHAT_ROUTE_SLOT));
      // Read-only: every name on a routed default run is a read.
      expect(c.allowlist!.filter((n) => reg().def(n)?.effect !== "read")).toEqual([]);
    }
  });

  it("the integrations route also swaps integrations.status into the tax registrations slot (R5)", async () => {
    await setCanPropose(false);
    const base = registered(reg(), CHAT_TOOLS_W3)!;
    const c = await chooseChatTools({ db: weft.db, registry: reg() }, session("usr_dana"), "Is Workday in sync for the new hires?");
    expect(c.routed).toEqual({ domain: "integrations_sync", tool: "integrations.list_sync_items", tools: ["integrations.list_sync_items", "integrations.status"] });
    expect(c.allowlist!.length).toBe(base.length);
    expect(c.allowlist!.indexOf("integrations.list_sync_items")).toBe(base.indexOf(CHAT_ROUTE_SLOT));
    expect(c.allowlist!.indexOf("integrations.status")).toBe(base.indexOf(CHAT_ROUTE_SPARE));
    expect(c.allowlist).not.toContain(CHAT_ROUTE_SPARE);
    expect(c.allowlist!.filter((n) => reg().def(n)?.effect !== "read")).toEqual([]);
    // The other one-read routes leave the tax registrations read in place.
    for (const text of ["Did the carrier overbill us?", "Who's out next week?", "Which payouts are still pending?", "Which offboarding cases are open?", "Who is overdue on training?"]) {
      expect((await chooseChatTools({ db: weft.db, registry: reg() }, session("usr_dana"), text)).allowlist, text).toContain(CHAT_ROUTE_SPARE);
    }
  });

  it("the new two-read domains take the spare slot too, unless the request names tax words", async () => {
    await setCanPropose(false);
    for (const [text, tools] of [
      ["Is the Q3 941 filed?", ["compliance.calendar", "tax.list_filings"]],
      ["Which laptops are still unassigned?", ["it.list_devices", "it.list_accounts"]],
      ["Who hasn't elected benefits yet?", ["benefits.list_open_enrollment", "benefits.list_windows"]],
      ["How many vacation days does Ruth have left?", ["time_off.get_balance", "time_off.list_policies"]],
      ["Which routines are enabled?", ["routines.list", "routines.gallery"]],
    ] as const) {
      const c = await chooseChatTools({ db: weft.db, registry: reg() }, session("usr_dana"), text);
      expect(c.routed?.tools, text).toEqual([...tools]);
      expect(c.allowlist, text).not.toContain(CHAT_ROUTE_SPARE);
      expect(c.allowlist!.length).toBeLessThanOrEqual(16);
    }
    // A tax word keeps the registrations read: the compliance calendar comes alone.
    const tax = await chooseChatTools({ db: weft.db, registry: reg() }, session("usr_dana"), "Which tax filings are overdue?");
    expect(tax.routed?.tools).toEqual(["compliance.calendar"]);
    expect(tax.allowlist).toContain(CHAT_ROUTE_SPARE);
  });

  it("a request that names tax words keeps the tax registrations read: only the anchor read is routed", async () => {
    const c = await chooseChatTools({ db: weft.db, registry: reg() }, session("usr_dana"), "Is the Workday sync done, and are we registered for withholding in CO?");
    expect(c.routed).toEqual({ domain: "integrations_sync", tool: "integrations.list_sync_items", tools: ["integrations.list_sync_items"] });
    expect(c.allowlist).toContain(CHAT_ROUTE_SPARE);
    expect(c.allowlist).not.toContain("integrations.status");
  });

  it("an unrouted question keeps the wave 3 list, and route: false turns routing off", async () => {
    const plain = await chooseChatTools({ db: weft.db, registry: reg() }, session("usr_dana"), "Who approved the last payroll?");
    expect(plain.routed).toBeNull();
    expect(plain.allowlist).toEqual(registered(reg(), CHAT_TOOLS_W3));
    const off = await chooseChatTools({ db: weft.db, registry: reg(), route: false }, session("usr_dana"), "Who's out next week?");
    expect(off.routed).toBeNull();
    expect(off.allowlist).toEqual(registered(reg(), CHAT_TOOLS_W3));
  });

  it("fails closed: a route the registry lacks, cannot offer, or registers as a write is never swapped in", () => {
    const names = registered(reg(), CHAT_TOOLS_W3)!;
    const asWrite = { get: (n: string) => (n === "benefits.list_findings" ? { tiers: { main: "executable" }, effect: "write" } : reg().get(n)), def: (n: string) => (n === "benefits.list_findings" ? { effect: "write", approval: "never", autoAllow: "never" } : reg().def(n)) };
    expect(routeInto(asWrite, names, "Did the carrier overbill us?")).toEqual({ names, routed: null });
    const missing = { get: (n: string) => (n === "time_off.team_calendar" ? undefined : reg().get(n)) };
    expect(routeInto(missing, names, "Who's out next week?")).toEqual({ names, routed: null });
    const hidden = { get: (n: string) => (n === "integrations.list_sync_items" ? { tiers: { main: "unavailable" }, effect: "read" } : reg().get(n)) };
    expect(routeInto(hidden, names, "Fix the Workday conflict")).toEqual({ names, routed: null });
    expect(routeInto(undefined, names, "Who's out next week?")).toEqual({ names, routed: null });
    // A list without the slot never grows.
    const noSlot = names.filter((n) => n !== CHAT_ROUTE_SLOT);
    expect(routeInto(reg(), noSlot, "Who's out next week?")).toEqual({ names: noSlot, routed: null });
    // Per read: a second read that fails leaves its slot alone and the anchor still routes...
    const noStatus = { get: (n: string) => (n === "integrations.status" ? undefined : reg().get(n)) };
    const one = routeInto(noStatus, names, "Is Workday in sync?");
    expect(one.routed).toEqual({ domain: "integrations_sync", tool: "integrations.list_sync_items", tools: ["integrations.list_sync_items"] });
    expect(one.names).toContain(CHAT_ROUTE_SPARE);
    // ...but without the anchor nothing is routed, not even a second read that would pass.
    const noAnchor = { get: (n: string) => (n === "integrations.list_sync_items" ? undefined : reg().get(n)) };
    expect(routeInto(noAnchor, names, "Is Workday in sync?")).toEqual({ names, routed: null });
    // A list that never had the slot cannot be routed into by the second read alone either.
    expect(routeInto(reg(), noSlot, "Is Workday in sync?")).toEqual({ names: noSlot, routed: null });
  });

  it("the chat_can_propose variant routes the same read and keeps every act write proposal-only", async () => {
    await setCanPropose(true);
    try {
      const c = await chooseChatTools({ db: weft.db, registry: reg() }, session("usr_dana"), "Please fix the Workday conflict for Ruth");
      expect(c.mode).toBe("act");
      expect(c.routed?.tool).toBe("integrations.list_sync_items");
      // The act list has no tax registrations slot, so the second read is not routed in act mode.
      expect(c.routed?.tools).toEqual(["integrations.list_sync_items"]);
      expect(c.allowlist).not.toContain("integrations.status");
      expect(c.allowlist!.length).toBeLessThanOrEqual(16);
      expect(c.allowlist).not.toContain(CHAT_ROUTE_SLOT);
      const writes = c.allowlist!.filter((n) => reg().def(n)?.effect !== "read");
      expect(writes.every((n) => (CHAT_ACT_TOOLS as readonly string[]).includes(n))).toBe(true);
      for (const n of writes) expect(reg().def(n)).toMatchObject({ approval: "always", autoAllow: "never" });
    } finally {
      await setCanPropose(false);
    }
  });

  it("a live provider keeps the routed reads (their schemas pass the strict check)", async () => {
    for (const text of [
      "Did the carrier overbill us?", "Fix the Workday conflict", "Who's out next week?", "Which payouts are still pending?", "Which offboarding cases are open?",
      "How many vacation days does Ruth have left?", "Who hasn't elected benefits yet?", "Who is overdue on training?", "Which laptops are unassigned?",
      "Any open hand-offs?", "Which routines are enabled?", "Who can approve payroll?", "Is the Q3 941 filed?", "Show payroll cost by state",
    ]) {
      const c = await chooseChatTools({ db: weft.db, registry: reg(), liveProvider: true }, session("usr_dana"), text);
      expect(c.dropped, text).toEqual([]);
      expect(c.routed, text).not.toBeNull();
    }
    const both = await chooseChatTools({ db: weft.db, registry: reg(), liveProvider: true }, session("usr_dana"), "Fix the Workday conflict");
    expect(both.routed?.tools).toEqual(["integrations.list_sync_items", "integrations.status"]);
  });
});

describe("POST /v1/agent/runs freezes the routed list in the run", () => {
  it("the run's allowlist holds the routed read, and a call to it is allowed while comms.post_update is not", async () => {
    const res = await weft.app.request("/v1/agent/runs", { method: "POST", headers: { ...weft.uiHeaders("usr_dana"), "content-type": "application/json" }, body: JSON.stringify({ text: "Did the benefits carrier overbill us this month?", pageContext: null }) });
    expect(res.status).toBe(202);
    const { runId } = (await res.json()) as { runId: string };
    // The runtime settles runs (the AgentRuntime type does not list it); wait so the scripted run ends before close.
    const rt = weft.agent as unknown as { settled?: (id: string) => Promise<unknown> };
    if (typeof rt.settled === "function") await rt.settled(runId);
    const [row] = await weft.db.select().from(execRuns).where(eq(execRuns.id, runId)).limit(1);
    const frozen = JSON.parse(String((row as { allowlistJson?: string }).allowlistJson ?? "null")) as string[] | null;
    expect(frozen).toContain("benefits.list_findings");
    expect(frozen).not.toContain(CHAT_ROUTE_SLOT);
    expect(frozen!.length).toBeLessThanOrEqual(16);
    // The executor enforces the frozen list: the routed read runs, the swapped-out slot is refused.
    const h = await weft.executor.runs.openChatRun(session("usr_dana"), { threadId: null, surface: "human_ui", allowlist: frozen! });
    const ok = await weft.executor.agent.exec(h, { callId: "c1", command: "benefits.list_findings", args: {} });
    expect(ok.ok).toBe(true);
    const no = await weft.executor.agent.exec(h, { callId: "c2", command: "comms.post_update", args: { text: "hi" } });
    expect(!no.ok && no.refusal.code).toBe("UNAVAILABLE");
  });

  it("an integrations run freezes both reads; the swapped-out tax registrations read is refused", async () => {
    const res = await weft.app.request("/v1/agent/runs", { method: "POST", headers: { ...weft.uiHeaders("usr_dana"), "content-type": "application/json" }, body: JSON.stringify({ text: "Is Workday in sync?", pageContext: null }) });
    expect(res.status).toBe(202);
    const { runId } = (await res.json()) as { runId: string };
    const rt = weft.agent as unknown as { settled?: (id: string) => Promise<unknown> };
    if (typeof rt.settled === "function") await rt.settled(runId);
    const [row] = await weft.db.select().from(execRuns).where(eq(execRuns.id, runId)).limit(1);
    const frozen = JSON.parse(String((row as { allowlistJson?: string }).allowlistJson ?? "null")) as string[];
    expect(frozen).toEqual(expect.arrayContaining(["integrations.list_sync_items", "integrations.status"]));
    expect(frozen).not.toContain(CHAT_ROUTE_SPARE);
    expect(frozen.length).toBeLessThanOrEqual(16);
    const h = await weft.executor.runs.openChatRun(session("usr_dana"), { threadId: null, surface: "human_ui", allowlist: frozen });
    const st = await weft.executor.agent.exec(h, { callId: "c1", command: "integrations.status", args: {} });
    expect(st.ok).toBe(true);
    const sync = await weft.executor.agent.exec(h, { callId: "c2", command: "integrations.list_sync_items", args: { vendor: "workday", status: "all" } });
    expect(sync.ok && (sync as { data?: { vendors?: unknown } }).data).toBeTruthy();
    const tax = await weft.executor.agent.exec(h, { callId: "c3", command: "tax.list_registrations", args: {} });
    expect(!tax.ok && tax.refusal.code).toBe("UNAVAILABLE");
  });
});
