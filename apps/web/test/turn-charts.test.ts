// A reports.query result draws a chart in the turn only when the person's question asks for one (Nitish, 2026-10-27):
// "Can you explain the approvals that are waiting for me" also ran reports.query and drew payroll cost by month under
// its answer. Otherwise the report is an ordinary source; a routine's run, which answers no question, draws as before.
import { describe, expect, it } from "vitest";
import type { RunStepRow } from "@weft/contracts";
import { asksForChart, chartsFor } from "../src/components/app/agent/run-steps";

let n = 0;
const row = (x: Partial<RunStepRow>): RunStepRow => ({
  runId: "run_0058", n: ++n, parentN: null, stage: "dispatch", kind: "tool_call", callId: null, toolName: null, toolArgs: null, outcome: "ok", result: null, native: null,
  usage: null, costUsdMicros: 0, attempt: 1, requestId: null, prefixHash: null, timings: null, createdAt: "2026-10-27T17:00:00.000Z", ...x,
});
const report = {
  metric: "payroll_cost_by_month", from: "2026-09-01", to: "2026-10-31", artifactRef: null,
  rows: [{ period: "2026-09", gross_cents: 41_200_00 }, { period: "2026-10", gross_cents: 42_100_00 }],
  chart: { kind: "stacked_bar", title: "Payroll cost by month", x: { key: "period", label: "Month" }, series: [{ key: "gross_cents", label: "Gross pay", unit: "cents" }] },
};
const steps = (): RunStepRow[] => [
  row({ kind: "context", stage: "assemble", result: { pack: true } }),
  row({ toolName: "proposals__list", result: { outcome: { ok: true, status: "done", data: { status: "pending", count: 8, proposals: [] } } } }),
  row({ toolName: "reports__query", result: { outcome: { ok: true, status: "done", data: report } } }),
];

describe("a chart only when the question asks for one", () => {
  it("draws for \"Show payroll cost by month\" and not for the approvals question whose run also ran reports.query", () => {
    expect(chartsFor(steps(), "Show payroll cost by month").map((r) => "report" in r && r.report.metric)).toEqual(["payroll_cost_by_month"]);
    expect(chartsFor(steps(), "Can you explain the approvals that are waiting for me")).toEqual([]);
  });

  it("asks for one: a chart or graph, a trend, or a breakdown by month, by state, by department or over time", () => {
    for (const q of ["Chart headcount for this year", "Graph the turnover rate", "What is the trend in time off?", "Show headcount by state", "Break payroll down by department",
      "How has headcount changed over time?", "Payroll cost over the last six months", "Expenses per month this quarter", "Compare payroll month over month"]) {
      expect(asksForChart(q), q).toBe(true);
    }
    for (const q of ["Can you explain the approvals that are waiting for me", "What is our payroll cost this month?", "Why did payroll rise?", "How many people are in NY?",
      "What changed over the last pay run?", "Summarize the October payroll", "", null, undefined]) {
      expect(asksForChart(q), String(q)).toBe(false);
    }
  });

  it("a routine's run answers no question: its reports draw as before; no report, no chart", () => {
    expect(chartsFor(steps(), null, true)).toHaveLength(1);
    expect(chartsFor(steps(), undefined)).toEqual([]);
    expect(chartsFor(steps().slice(0, 2), "Show payroll cost by month")).toEqual([]);
  });
});
