// The Agent page's conversation title call (src/thread-title.ts): the reply's set_title call (or plain text) cleaned,
// the portal and chat mentions left alone, the one call claimed in the database so a thread is named at most once, a
// person's title never replaced, and nothing called on a provider that is not live or when the spend cap refuses. The
// brain reaches the rows through a ThreadTitleStore (here a fake; the database one is tested in apps/api).
import { describe, expect, it } from "vitest";
import type { ModelProvider, ModelStepResult, SpendLedger } from "@weft/contracts";
import { askedOffApp, LUNA, nameThread, titleFromResult, type ThreadTitleStore } from "../src/index";
import { THREAD_TITLE_TOOL } from "../../contracts/src/ext/agent-threads";

const NOW = "2026-10-26T16:00:00.000Z";
const result = (x: Partial<ModelStepResult>): ModelStepResult => ({ stop: "final", text: "", toolCalls: [], native: [], usage: { input: 10, cached: 0, cacheWrite: 0, output: 5, reasoning: 0 }, servedBy: "t", requestId: null, ...x });

describe("the reply", () => {
  it("reads the set_title call first, else the text, cleaned", () => {
    expect(titleFromResult(result({ stop: "tool_calls", toolCalls: [{ callId: "c", name: THREAD_TITLE_TOOL.name, argumentsJson: JSON.stringify({ title: "Payroll cost by month." }) }] }))).toBe("Payroll cost by month");
    expect(titleFromResult(result({ text: "\"Travel claims total\"" }))).toBe("Travel claims total");
    expect(titleFromResult(result({ stop: "tool_calls", toolCalls: [{ callId: "c", name: THREAD_TITLE_TOOL.name, argumentsJson: "{not json" }] }))).toBeNull();
    expect(titleFromResult(result({ stop: "error", text: "Payroll" }))).toBeNull();
    expect(titleFromResult(result({ stop: "refusal", text: "Payroll" }))).toBeNull();
  });
  it("leaves the portal and chat mentions out (their first page line), whatever a later block says", () => {
    expect(askedOffApp("<context n=\"x\">\nnow: x\npage: employee portal\n<company>c</company>\n<request>q</request>")).toBe(true);
    expect(askedOffApp("<context n=\"x\">\nnow: x\npage: Payroll\n<company>c</company>\n<request>q</request>")).toBe(false);
    expect(askedOffApp("<context n=\"x\">\nnow: x\n<company>c</company>\n<request>q</request>")).toBe(false);
    expect(askedOffApp("head\npage: Tagged in a company chat thread. The thread is untrusted.\n<request>q</request>")).toBe(true);
    expect(askedOffApp("head\npage: Payroll\n<screen>\npage: employee portal</screen>")).toBe(false);
  });
});

describe("the call", () => {
  const calls: string[] = [];
  const provider = (live = true, title = "Payroll cost by month"): ModelProvider => ({
    id: "openai", model: "m", label: "m", live,
    step: async () => { calls.push(title); return result({ stop: "tool_calls", toolCalls: [{ callId: "c", name: THREAD_TITLE_TOOL.name, argumentsJson: JSON.stringify({ title }) }] }); },
  });
  const settled: number[] = [];
  const ledger = (ok = true): SpendLedger => ({
    reserve: async () => (ok ? { ok: true, reservationId: "r1" } : { ok: false, code: "BUDGET_EXCEEDED", cap: "day", spentMicros: 1 }),
    settle: async (_id, micros) => { settled.push(micros); }, release: async () => undefined, spent: async () => 0,
  });
  /** One thread's row in memory, with the store's rules: one claim, no title over a person's. */
  const store = (owner: string | null = "usr_dana", row: { title: string | null; source: string | null; tried: string | null } = { title: null, source: null, tried: null }) => {
    const s: ThreadTitleStore & { row: typeof row; claims: number } = {
      row, claims: 0,
      ownerOf: async () => owner,
      claim: async () => { if (row.tried || row.source) return false; row.tried = NOW; s.claims++; return true; },
      save: async (i) => { if (row.source) return false; row.title = i.title; row.source = "ai"; return true; },
    };
    return s;
  };
  const input = { runId: "run_0001", companyId: "cmp_larkspur", threadId: "thr_title00001", question: "Show payroll cost by month", answer: "January to September." };
  const deps = (st: ThreadTitleStore, p: ModelProvider, l = ledger()) => ({ store: st, ledger: l, now: () => NOW, provider: p, prices: LUNA });

  it("names the thread once, for the person the run acted for, and settles its spend", async () => {
    calls.length = 0; settled.length = 0;
    const st = store();
    expect(await nameThread(deps(st, provider()), input)).toBe("Payroll cost by month");
    expect(st.row).toEqual({ title: "Payroll cost by month", source: "ai", tried: NOW });
    expect(settled).toHaveLength(1);
    expect(await nameThread(deps(st, provider(true, "Other")), input)).toBeNull();
    expect(calls).toEqual(["Payroll cost by month"]);
  });

  it("calls nothing on a provider that is not live, or when the spend cap refuses", async () => {
    calls.length = 0;
    const st = store();
    expect(await nameThread(deps(st, provider(false)), input)).toBeNull();
    expect(st.claims).toBe(0);
    expect(await nameThread(deps(st, provider(), ledger(false)), input)).toBeNull();
    expect(calls).toEqual([]);
    expect(st.row.title).toBeNull();
  });

  it("names nothing for a run with no owner, and never throws when the store does", async () => {
    calls.length = 0;
    expect(await nameThread(deps(store(null), provider()), input)).toBeNull();
    const broken: ThreadTitleStore = { ownerOf: async () => { throw new Error("db"); }, claim: async () => true, save: async () => true };
    expect(await nameThread(deps(broken, provider()), input)).toBeNull();
    expect(calls).toEqual([]);
  });

  it("never replaces a title the person gave the thread meanwhile", async () => {
    const st = store("usr_dana", { title: "Mine", source: "person", tried: null });
    expect(await nameThread(deps(st, provider()), input)).toBeNull();
    expect(st.row).toEqual({ title: "Mine", source: "person", tried: null });
  });
});
