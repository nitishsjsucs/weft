// The chat turn's work counts (ext/chat-turn.ts, UI revamp features 2 and 4): the time a run worked, summed over its
// rounds from its own steps' wall-clock times, and what it read, changed, failed and left waiting, counted by code.
// The assistant's own presentation calls are effects, never tool work. Pure.
import { describe, expect, it } from "vitest";
import { CHAT_TURN_TID, isPresentationTool, TURN_ACTIONS_MAX, turnWork, type WorkStep } from "../src/ext/chat-turn";

const T0 = Date.parse("2026-10-26T17:00:00.000Z");
const at = (ms: number) => new Date(T0 + ms).toISOString();
let n = 0;
const step = (ms: number, x: Partial<WorkStep>): WorkStep => ({ n: ++n, stage: "dispatch", kind: "context", toolName: null, outcome: null, result: null, createdAt: at(ms), ...x });
const tool = (ms: number, toolName: string, outcome: WorkStep["outcome"], actionSeq: number | null = null): WorkStep =>
  step(ms, { kind: "tool_call", toolName, outcome, result: { outcome: { ok: outcome === "ok", actionSeq } } });
const terminal = (ms: number) => step(ms, { stage: "terminal", kind: "verify", outcome: "ok" });

describe("what a run did, for its work line", () => {
  it("counts the reads, the changes that ran, the failed steps and the proposals still waiting", () => {
    n = 0;
    const steps = [
      step(0, { stage: "assemble" }),
      step(200, { stage: "model", kind: "model_call", outcome: "ok" }),
      tool(1_000, "people__get", "ok"),
      tool(1_100, "time_off__get_request", "ok"),
      tool(1_200, "people__set_pay_rate", "pending:prp_0001"),
      tool(1_300, "comms__send_message", "ok", 412),
      tool(1_400, "payroll__get_run", "error"),
      tool(1_500, "reports__query", "refused:UNAVAILABLE"),
      tool(1_600, "ui__say", "ok"),
      terminal(4_200),
    ];
    const w = turnWork(steps, [{ status: "pending" }, { status: "executed" }]);
    expect(w).toEqual({ ms: 4_200, roundStartedAt: null, reads: 2, changes: 1, failed: 2, pending: 1, steps: 6 });
  });

  it("sums the rounds of a task a decision woke, leaving out the time it waited for the person", () => {
    n = 0;
    const steps = [step(0, {}), tool(500, "people__get", "ok"), terminal(3_000), step(60_000, {}), tool(61_000, "tasks__brief", "ok"), terminal(62_500)];
    expect(turnWork(steps).ms).toBe(5_500);
  });

  it("while a round is open: no total yet, and when the open round started (for the live timer)", () => {
    n = 0;
    const steps = [step(0, {}), terminal(2_000), step(10_000, {}), tool(10_400, "people__get", "ok")];
    const w = turnWork(steps);
    expect(w.ms).toBeNull();
    expect(w.roundStartedAt).toBe(at(10_000));
    expect(turnWork([]).ms).toBeNull();
    expect(turnWork([]).roundStartedAt).toBeNull();
  });

  it("reads the steps in their own order, whatever order they arrive in", () => {
    n = 0;
    const steps = [step(0, {}), tool(300, "people__get", "ok"), terminal(1_300)];
    expect(turnWork([...steps].reverse())).toEqual(turnWork(steps));
  });

  it("the assistant's own presentation calls are effects, not tool work", () => {
    expect(isPresentationTool("ui__navigate")).toBe(true);
    expect(isPresentationTool("people__get")).toBe(false);
    expect(isPresentationTool(null)).toBe(false);
  });

  it("names the turn's parts for tests and caps the action row at four", () => {
    expect(TURN_ACTIONS_MAX).toBe(4);
    expect(new Set(Object.values(CHAT_TURN_TID)).size).toBe(Object.keys(CHAT_TURN_TID).length);
  });
});
