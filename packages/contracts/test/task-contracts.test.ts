// Narrated tasks, the contract checks beside present.test.ts: every list a task or the assistant runs with holds the
// 16-tool cap with no name twice, the assistant's reads swap notices.get for records.get and keep notices.list, every
// record kind's read is a read the registry names (the API test runs each one), each new link key passes checkRoute
// and refuses the wrong shape, and the scene queue's merge, move cap and dwell hold for longer runs than one segment.
import { describe, expect, it } from "vitest";
import { CHAT_ACT_TOOLS, CHAT_TASK_ACT_TOOLS, CHAT_TASK_READ_TOOLS, CHAT_TOOLS_W3, TASK_CODE_READS } from "../src/wave3";
import { ASSIST_READS, ASSIST_TOOLS, checkRoute, RECORD_READS, recordReadOf } from "../src/ext/assist";
import { coalesce, dwellFor, SCENE_MOVES_MAX, SCENE_RING_MAX, scenesOf, type Scene, type SceneStep } from "../src/ext/present";

/** Harness 5.3: no agent kind sees more than 16 tools (packages/agent loop.ts MAX_TOOLS and assertToolCap). */
const MAX_TOOLS = 16;

describe("the tool lists of a task and of the assistant", () => {
  it("hold exactly 16 names each, none twice, and the task lists add none of code's own reads", () => {
    for (const [name, list] of Object.entries({ CHAT_TASK_ACT_TOOLS, CHAT_TASK_READ_TOOLS, ASSIST_TOOLS })) {
      expect(list, name).toHaveLength(MAX_TOOLS);
      expect(new Set(list).size, `${name} has a name twice`).toBe(list.length);
    }
    for (const c of TASK_CODE_READS) for (const l of [CHAT_TASK_ACT_TOOLS, CHAT_TASK_READ_TOOLS, ASSIST_TOOLS]) expect(l as readonly string[]).not.toContain(c);
  });

  it("the task act list keeps chat's three proposal tools and memory.search; only the two swapped reads leave", () => {
    const act = CHAT_TASK_ACT_TOOLS as readonly string[];
    for (const t of ["payroll.propose_off_cycle", "expenses.decide", "time_off.decide", "memory.search", "comms.post_update", "records.get", "proposals.list"]) expect(act, t).toContain(t);
    expect(act).not.toContain("expenses.get");
    expect(act).not.toContain("agent.read_artifact");
    // The writes on the act list are chat's writes, no more (widening them is Nitish's decision, SPEC 9.13).
    const chatOnly = (CHAT_ACT_TOOLS as readonly string[]).filter((t) => !(CHAT_TOOLS_W3 as readonly string[]).includes(t));
    const taskOnly = act.filter((t) => !(CHAT_TASK_READ_TOOLS as readonly string[]).includes(t));
    expect(taskOnly.sort()).toEqual(chatOnly.filter((t) => t !== "expenses.get").sort());
    // The read list never carries a proposal tool.
    for (const t of ["payroll.propose_off_cycle", "expenses.decide", "time_off.decide"]) expect(CHAT_TASK_READ_TOOLS as readonly string[]).not.toContain(t);
  });

  it("the assistant reads records through records.get, keeps notices.list, and has no notices.get of its own", () => {
    expect(ASSIST_READS as readonly string[]).toContain("records.get");
    expect(ASSIST_READS as readonly string[]).toContain("notices.list");
    expect(ASSIST_READS as readonly string[]).not.toContain("notices.get");
    expect(ASSIST_TOOLS as readonly string[]).not.toContain("proposals.get");
    // A proposal comes through records.get: its prefix resolves to the proposal read, as a list of one id.
    expect(recordReadOf("prp_0007")).toEqual({ prefix: "prp_", command: "proposals.get", argName: "proposal_ids", list: true });
  });

  it("each record kind resolves to one read with an id argument, and a kind with none resolves to nothing", () => {
    for (const [prefix, r] of Object.entries(RECORD_READS)) {
      expect(prefix, prefix).toMatch(/^[a-z]{2,5}_$/);
      expect(r.command, prefix).toMatch(/^[a-z_]+\.[a-z_]+$/);
      expect(r.argName, prefix).toMatch(/_ids?$/);
      expect(recordReadOf(`${prefix}0001`)?.command, prefix).toBe(r.command);
    }
    // "rtr_" is never read as "rt_", nor "offr_" as anything shorter.
    expect(recordReadOf("rtr_mvltrbck090e90")?.command).toBe("routines.get_run");
    expect(recordReadOf("offr_0001")?.command).toBe("documents.get_offer");
    for (const id of ["ps_0001", "pyc_0001", "thr_0123456789abcdef", "run_0001", "nonsense", ""]) expect(recordReadOf(id), id).toBeNull();
  });
});

describe("the new link keys", () => {
  const good = [
    "/app/time-off?request=tor_0003", "/app/people?tab=offers&offer=offr_0001", "/app/people/wrk_0026?tab=documents&doc=doc_0001",
    "/app/audit?entry=act_0211", "/app/routines/rt_pre_payroll?run=rtr_mvltrbck090e90", "/app/compliance?tab=filings&filing=fil_0001",
    "/app/compliance?tab=registrations&account=txa_ny_dol", "/app/inbox?run=run_0001", "/app/inbox?proposals=prp_0001,prp_0002",
  ];
  const bad = [
    "/app/time-off?request=exp_0003", "/app/people?offer=offr_0001", "/app/audit?entry=wrk_0001", "/app/inbox?run=prp_0001",
    "/app/inbox?proposals=prp_0001,wrk_0002", `/app/inbox?proposals=${Array.from({ length: 7 }, (_, i) => `prp_000${i}`).join(",")}`,
    "https://example.com/app/inbox?run=run_0001", "/app/inbox?run=run_0001&evil=1",
  ];
  it("pass checkRoute with the ids they name, and the wrong shape of each is refused", () => {
    for (const r of good) {
      const c = checkRoute(r);
      expect(c, r).toMatchObject({ ok: true, route: r });
      expect((c as { ids: string[] }).ids.length, r).toBeGreaterThan(0);
    }
    for (const r of bad) expect(checkRoute(r).ok, r).toBe(false);
  });
});

describe("the scene queue over a longer task", () => {
  const ok = (data: unknown) => ({ outcome: { ok: true, status: "done", resultId: "res_0001", data, summary: "x", actionSeq: null, artifactRef: null, tainted: false, label: "synthetic" } });
  const read = (n: number, id: string): SceneStep => ({ n, parentN: 1, kind: "tool_call", stage: "dispatch", toolName: "people__get", toolArgs: { worker_id: id }, outcome: "ok", result: ok({ worker: { id, name: "A Person" } }) });
  const list = (n: number, ids: string[]): SceneStep => ({ n, parentN: 1, kind: "tool_call", stage: "dispatch", toolName: "people__search", toolArgs: {}, outcome: "ok", result: ok({ count: ids.length, workers: ids.map((id) => ({ id, name: "A Person" })) }) });
  const terminal = (n: number): SceneStep => ({ n, kind: "verify", stage: "terminal", toolName: null, toolArgs: null, outcome: "ok", result: null });

  it("merges back-to-back scenes on one route with rings up to three, and the eight-move cap counts per segment", () => {
    const merged = scenesOf([list(2, ["wrk_0001", "wrk_0002"]), list(3, ["wrk_0003", "wrk_0004"]), list(4, ["wrk_0005"])], { runId: "r" });
    const people = merged.filter((s) => s.route === "/app/people");
    expect(people).toHaveLength(1);
    expect((people[0]!.ring as { entityIds: string[] }).entityIds).toHaveLength(SCENE_RING_MAX);
    // Two segments of ten record reads each: each segment moves the page eight times, then counts the rest.
    const seg = (start: number) => Array.from({ length: 10 }, (_, i) => read(start + i, `wrk_${String(start + i).padStart(4, "0")}`));
    const two = scenesOf([...seg(10), terminal(30), ...seg(40)], { runId: "r" });
    for (const s of [0, 1]) {
      const mine = two.filter((x) => x.segment === s);
      expect(mine.filter((x) => x.route), `segment ${s}`).toHaveLength(SCENE_MOVES_MAX);
      expect(mine.at(-1)!.caption, `segment ${s}`).toBe("Read 2 more records");
    }
  });

  it("never merges across a different route, and a merged scene keeps the later caption and a dwell inside the bounds", () => {
    const base = { segment: 0, kind: "list", tool: "people.search", narrationRef: null } as const;
    const out = coalesce([
      { ...base, key: "a", n: 1, route: "/app/people", ring: { entityIds: ["wrk_0001"] }, caption: "first", dwellMs: dwellFor("first") },
      { ...base, key: "b", n: 2, route: "/app/expenses", ring: { entityIds: ["exp_0001"] }, caption: "second", dwellMs: dwellFor("second") },
      { ...base, key: "c", n: 3, route: "/app/people", ring: { entityIds: ["wrk_0002"] }, caption: "third", dwellMs: dwellFor("third") },
    ] as unknown as Scene[]);
    expect(out.map((s) => s.route)).toEqual(["/app/people", "/app/expenses", "/app/people"]);
    for (const s of out) expect(s.dwellMs).toBeGreaterThanOrEqual(1_600);
    const two = coalesce([
      { ...base, key: "a", n: 1, route: "/app/people", ring: { entityIds: ["wrk_0001"] }, caption: "first", dwellMs: 1_600 },
      { ...base, key: "b", n: 2, route: "/app/people", ring: { entityIds: ["wrk_0002"] }, caption: "second caption", dwellMs: 2_160 },
    ] as unknown as Scene[]);
    expect(two).toHaveLength(1);
    expect(two[0]!.caption).toBe("second caption");
    expect(two[0]!.dwellMs).toBeLessThanOrEqual(4_500);
  });

  it("the dwell grows 40 ms a character over caption and narration together, from 1600 to 4500 ms", () => {
    for (let n = 0; n <= 120; n += 7) {
      const d = dwellFor("c".repeat(n), "n".repeat(n));
      expect(d).toBe(Math.min(4_500, Math.max(1_600, 1_600 + 40 * 2 * n)));
    }
  });
});
