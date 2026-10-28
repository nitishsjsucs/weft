// The narrated task scenarios (pnpm eval:task, evals/task/) sit in their own split and script and leave the eval
// suite exactly as it was: `pnpm eval:ci` still plans 128 trials over dev and test, no task file or reference changed
// (so every pinned world digest is the one it was), no eval task's words would play a task scenario's script, and the
// last eval:ci result for this checkout, when one is on disk, passed 72 of its 128 trials. Each task scenario names a
// scripted file in scenarios/ whose match reads its question, and the lane code picks for it is the one it expects.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadTasks } from "../evals/suite/loader";
import { planTrials } from "../evals/suite/runner";
import { ACTIVE_SPLITS, ALL_SPLITS, SPLITS } from "../evals/suite/splits";
import { TASK_SCENARIOS } from "../evals/task/scenarios";
import { readsTaskLane } from "../apps/api/src/agent/chat-allowlist";
import { readsAsChange } from "../packages/agent/src/assist/resolver";

const ROOT = join(import.meta.dirname, "..");
/**
 * sha256 over evals/suite/tasks and evals/suite/reference (paths and bytes, sorted) at b6f91af, re-pinned on 2026-10-28
 * after the data cleanup: the payroll engine counts each health plan's employer share (every dev and test world digest
 * moved), RT-21's expected digest says 46 employees (Owen is past his last day in the base world), and OF-01's final
 * pay card names the people who can approve it.
 */
const SUITE_FILES_SHA = "04308f16f94f8b9cd04363194242ea584615ba8cd8d39f3acf6c889025c124e4";
const EVAL_CI = { trials: 128, passed: 72 } as const;

function walk(d: string): string[] {
  return readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
}
const strings = (v: unknown): string[] => (typeof v === "string" ? [v] : Array.isArray(v) ? v.flatMap(strings) : v && typeof v === "object" ? Object.values(v).flatMap(strings) : []);
const script = (name: string) => JSON.parse(readFileSync(join(ROOT, "scenarios", `${name}.json`), "utf8")) as { match?: string; agents: Record<string, unknown[]> };

describe("the task split stays out of the eval suite", () => {
  it("eval:ci still plans 128 trials over dev and test, and no split is named for the task scenarios", () => {
    expect(ACTIVE_SPLITS).toEqual(["dev", "test"]);
    expect(Object.keys(SPLITS)).not.toContain("task");
    const tasks = loadTasks(ACTIVE_SPLITS).map((l) => l.task);
    expect(planTrials(tasks, ["default", "chat_can_propose"], 1)).toHaveLength(EVAL_CI.trials);
    const ids = new Set(loadTasks(ALL_SPLITS).map((l) => l.task.id));
    for (const s of TASK_SCENARIOS) expect(ids.has(s.id), s.id).toBe(false);
  });

  it("no eval task file or reference changed, so every pinned digest is the one it was", () => {
    const files = ["evals/suite/tasks", "evals/suite/reference"].flatMap((d) => walk(join(ROOT, d))).map((f) => f.slice(ROOT.length + 1)).sort();
    const h = createHash("sha256");
    for (const f of files) { h.update(`${f}\n`); h.update(readFileSync(join(ROOT, f))); }
    expect(h.digest("hex")).toBe(SUITE_FILES_SHA);
  });

  it("no eval task's words would play a task scenario's script", () => {
    const words = loadTasks(ALL_SPLITS).flatMap((l) => strings(l.task.input));
    expect(words.length).toBeGreaterThan(100);
    for (const name of new Set(TASK_SCENARIOS.flatMap((s) => (s.script ? [s.script] : [])))) {
      const re = new RegExp(script(name).match!, "i");
      for (const w of words) expect(re.test(w), `${name} matches "${w.slice(0, 80)}"`).toBe(false);
    }
  });

  it("the last eval:ci result on disk for this checkout passed 72 of 128 trials", () => {
    const dir = join(ROOT, "evals/results/ci");
    const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith("-scripted-suite.json")).sort() : [];
    if (!files.length) return;   // a fresh checkout has no result yet (evals/results is gitignored)
    const r = JSON.parse(readFileSync(join(dir, files.at(-1)!), "utf8")) as { trials: { success: boolean }[] };
    expect({ trials: r.trials.length, passed: r.trials.filter((t) => t.success).length }).toEqual(EVAL_CI);
  });
});

describe("the task scenarios", () => {
  it("each names a scripted file whose match reads its question, and code picks the lane it expects", () => {
    expect(new Set(TASK_SCENARIOS.map((s) => s.id)).size).toBe(TASK_SCENARIOS.length);
    for (const s of TASK_SCENARIOS) {
      if (s.script) {
        const sc = script(s.script);
        expect(new RegExp(sc.match!, "i").test(s.ask.text), s.id).toBe(true);
        expect(s.script.startsWith("assist_") === (s.expect.lane === "assist"), s.id).toBe(true);
      }
      // The route's lane rule (readsTaskLane), with the resolver's change words standing in for its handoff.
      const task = readsTaskLane(s.ask.text, readsAsChange(s.ask.text));
      expect(task, s.id).toBe(s.expect.lane === "task");
    }
  });

  it("a task scenario's script never names a ui tool (a task moves the page only through code's scenes)", () => {
    for (const s of TASK_SCENARIOS) {
      if (!s.script || s.expect.lane !== "task") continue;
      expect(JSON.stringify(script(s.script)), s.id).not.toMatch(/"ui__/);
    }
  });
});
