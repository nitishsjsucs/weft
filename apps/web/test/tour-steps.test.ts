// The guided tour's step data and budget math (owner: tour). Pure: no DOM, no React.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  askedAlready, askedHere, budgetHardMs, budgetSoftMs, fill, lingerMs, plannedAfterMs, resultSelectors, targetCandidates, tourTokens, TOUR_BUDGET_MS, TOUR_COPY, TOUR_CURSOR_PROMPT,
  TOUR_HANDOFF_PROMPT, TOUR_OVERHEAD_MS, TOUR_PROPOSE_PROMPT, TOUR_REFUSE_PROMPT, TOUR_RESET_COPY, TOUR_STEPS, isTourBonus, TOUR_BONUS_AWAY, TOUR_BONUS_TEAM, TOUR_PANEL_TOGGLE,
} from "../src/components/tour/steps";
import { acceptHit, PRIMARY_GRACE_MS } from "../src/components/tour/dom";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const webSrc = join(repo, "apps/web/src");

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sources(p));
    else if (/\.(tsx?|css)$/.test(name)) out.push(p);
  }
  return out;
}

/** Sentences: split on a period, question or exclamation mark followed by a space (so "2.0" and "1.5%" stay whole). */
const DASH = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`);
const sentences = (t: string) => t.split(/(?<=[.!?])\s+/).filter(Boolean).length;

describe("tour steps", () => {
  it("has 15 steps about the agent, with unique ids in order, from the welcome to the finish", () => {
    expect(TOUR_STEPS.map((s) => s.id)).toEqual([
      "welcome", "cursor-ask", "handoff", "agent-run", "permissions", "propose", "refuse", "checks", "audit", "memory", "routines", "agent-page", "voice", "platform", "finish",
    ]);
    TOUR_STEPS.forEach((s, i) => expect(s.n).toBe(i + 1));
    expect(TOUR_STEPS[0]!.target).toBeNull();
    expect(TOUR_STEPS.at(-1)!.action).toBe("finish");
  });

  it("has the person ask the agent four times: twice at the cursor, then twice in the panel", () => {
    const asks = TOUR_STEPS.filter((s) => s.action === "ask");
    expect(asks.map((s) => [s.id, s.ask!.via, s.ask!.done])).toEqual([
      ["cursor-ask", "cursor", "card"], ["handoff", "cursor", "panel"], ["propose", "panel", "proposal"], ["refuse", "panel", "answer"],
    ]);
    for (const s of asks) {
      expect(s.hardMs, s.id).toBeGreaterThan(s.seconds * 1000);
      expect(s.ask!.fallback.length, s.id).toBeGreaterThan(0);
      expect(s.ask!.doneLine.length, s.id).toBeGreaterThan(0);
    }
    // A turn that settles without the chart or the proposal says so gently; the step keeps watching.
    expect(asks.filter((s) => s.ask!.miss).map((s) => s.id)).toEqual(["handoff", "propose"]);
    // Only the proposal step needs chat proposals on, and the panel steps type into the panel's composer.
    expect(asks.filter((s) => s.ask!.needs).map((s) => s.id)).toEqual(["propose"]);
    for (const s of asks.filter((x) => x.ask!.via === "panel")) expect(s.target).toBe('[data-tour~="agent-composer"]');
    expect(TOUR_PANEL_TOGGLE).toBe('[data-tour~="agent-toggle"]');
    // The first question is asked on Flora Quinn's row, the chart on the payroll totals.
    expect(asks[0]!.target).toContain('data-worker-id="wrk_0048"');
    expect(asks[1]!.target).toBe('[data-tour~="payroll-totals"]');
    // The cursor steps start with the panel closed, so the hand-off is what opens it.
    for (const s of asks.filter((x) => x.ask!.via === "cursor")) expect(s.panel).toBe("closed");
  });

  it("reads like a workspace: no demo, simulated or made-up wording and no name markers in any card or dialog", () => {
    const copy = [...TOUR_STEPS.flatMap((s) => [s.title, s.body, s.ask?.prompt ?? "", s.ask?.doneLine ?? "", s.ask?.miss ?? "", s.ask?.fallback ?? ""]), ...Object.values(TOUR_COPY), ...Object.values(TOUR_RESET_COPY)];
    for (const t of copy) expect(t).not.toMatch(/\bdemo\b|simulat|made-up|fictional|synthetic|\((demo|sim)\)|\bworld\b/i);
    expect(TOUR_RESET_COPY.title).toBe("Reset the workspace?");
    expect(TOUR_RESET_COPY.body).toMatch(/^Weft rebuilds Larkspur Robotics from its seed data/);
  });

  it("talks plainly: second person, no jargon, no hype, no exclamation marks", () => {
    const copy = [...TOUR_STEPS.flatMap((s) => [s.title, s.body, s.ask?.prompt ?? "", s.ask?.doneLine ?? "", s.ask?.miss ?? "", s.ask?.fallback ?? ""]), ...Object.values(TOUR_COPY)];
    for (const t of copy) {
      expect(t, t).not.toMatch(/\bR2\b|ground(ing|ed)|registry|precheck|tool call|deterministic|hash|allowlist|LLM|\bmodel\b/i);
      expect(t, t).not.toMatch(/!|seamless|powerful|magic|revolution|effortless|supercharge/i);
    }
    // Most cards speak to the reader.
    expect(TOUR_STEPS.filter((s) => /\byou(r|'re|'ll)?\b/i.test(s.body)).length).toBeGreaterThanOrEqual(10);
  });

  it("plans about 2.5 minutes, and at most 180 s with every hard timeout spent in full", () => {
    const planned = TOUR_STEPS.reduce((t, s) => t + s.seconds, 0);
    expect(planned).toBe(139);
    const worst = planned + TOUR_STEPS.reduce((t, s) => t + (s.hardMs ? s.hardMs / 1000 - s.seconds : 0), 0);
    expect(worst).toBeLessThanOrEqual(180);
  });

  it("keeps copy short: titles a few words, bodies at most 2 short sentences", () => {
    for (const s of TOUR_STEPS) {
      expect(s.title.split(/\s+/).length, s.id).toBeLessThanOrEqual(5);
      expect(s.body.length, s.id).toBeLessThanOrEqual(170);
      expect(sentences(s.body), s.id).toBeLessThanOrEqual(2);
      for (const sentence of s.body.split(/(?<=[.!?])\s+/)) expect(sentence.split(/\s+/).length, `${s.id}: ${sentence}`).toBeLessThanOrEqual(20);
    }
    for (const [k, v] of Object.entries(TOUR_COPY)) expect(sentences(v), k).toBeLessThanOrEqual(2);
  });

  it("paces every card at about 4 words a second or less (title, body and the question offered against its seconds)", () => {
    for (const s of TOUR_STEPS) {
      const words = `${s.title} ${s.body} ${s.ask?.prompt ?? ""}`.split(/\s+/).filter(Boolean).length;
      expect(words / s.seconds, s.id).toBeLessThanOrEqual(4.2);
    }
  });

  it("ends on a product takeaway, not developer setup", () => {
    const finish = TOUR_STEPS[TOUR_STEPS.length - 1]!;
    expect(finish.body).not.toMatch(/apps\/mcp|WEFT_|phoenix/i);
  });

  it("uses no em or en dash anywhere in the tour copy or source", () => {
    const all = [...TOUR_STEPS.flatMap((s) => [s.title, s.body, s.ask?.prompt ?? "", s.ask?.doneLine ?? "", s.ask?.miss ?? "", s.ask?.fallback ?? ""]), ...Object.values(TOUR_COPY), ...Object.values(TOUR_RESET_COPY)];
    for (const t of all) expect(t).not.toMatch(DASH);
    for (const f of sources(join(webSrc, "components/tour"))) expect(readFileSync(f, "utf8"), f).not.toMatch(DASH);
  });

  it("targets only data-tour tokens, and every token exists in the app source", () => {
    const sels = TOUR_STEPS.flatMap((s) => [s.target, ...(s.fallbacks ?? []), ...(s.secondary ?? []), ...(s.prepare ?? []).flat()]).filter((x): x is string => !!x);
    for (const sel of sels) {
      expect(sel, sel).toMatch(/\[data-tour~="/);
      // Attribute selectors and descendant spaces only: no classes, ids, tags or data-testid.
      expect(sel.replace(/\[data-[\w-]+(?:[~^]?="[^"]*")?\]/g, "").trim(), sel).toBe("");
      expect(sel, sel).not.toMatch(/data-testid/);
    }
    const app = sources(webSrc).filter((f) => !f.includes("/components/tour/")).map((f) => readFileSync(f, "utf8")).join("\n");
    for (const token of [...tourTokens(), "assist-input", "assist-send", "agent-send"]) expect(app, `data-tour token ${token}`).toContain(`"${token}"`);
    expect(tourTokens()).toEqual(expect.arrayContaining(["agent-toggle", "paycheck-row", "payroll-totals"]));
  });

  it("fills placeholders from the memo and drops a target whose id is unknown", () => {
    const step = TOUR_STEPS.find((s) => s.id === "agent-run")!;
    expect(targetCandidates(step, {})).toEqual(['[data-tour~="agent-run"]', '[data-tour~="agent-panel"]']);
    expect(targetCandidates(step, { handoffRunId: "run_0003" })[0]).toBe('[data-tour~="agent-run"][data-run-id="run_0003"] [data-tour~="agent-tool-lines"]');
    expect(fill("{a}", {})).toBeNull();
    // The trace step opens the first answer's run page, or stays where it is when there was none.
    const checks = TOUR_STEPS.find((s) => s.id === "checks")!;
    expect(checks.route.kind === "path" && fill(checks.route.path, { cursorRunId: "run_0012" })).toBe("/app/runs/run_0012");
    expect(checks.route.kind === "path" && fill(checks.route.path, {})).toBeNull();
  });

  it("finds an ask step's result by what it waits for, and knows a question was asked", () => {
    const ask = (id: string) => TOUR_STEPS.find((s) => s.id === id)!;
    expect(resultSelectors(ask("cursor-ask").ask!, null)).toEqual(['[data-tour~="assist-card"][data-view="answer"]']);
    // An answer too long for the card at the cursor is in the panel's turn instead.
    expect(resultSelectors(ask("cursor-ask").ask!, "run_0003")).toEqual(['[data-tour~="assist-card"][data-view="answer"]', '[data-tour~="agent-run"][data-run-id="run_0003"]']);
    expect(resultSelectors(ask("handoff").ask!, "run_0004")).toEqual(['[data-tour~="agent-run"][data-run-id="run_0004"] [data-tour~="agent-chart"]', '[data-tour~="agent-run"][data-run-id="run_0004"]']);
    expect(resultSelectors(ask("propose").ask!, "run_0005")).toEqual(['[data-tour~="agent-run"][data-run-id="run_0005"] [data-tour~="agent-proposal"]']);
    expect(resultSelectors(ask("refuse").ask!, null)).toEqual([]);
    expect(askedAlready(ask("propose"), { asked: ["propose"] })).toBe(true);
    expect(askedAlready(ask("propose"), { asked: ["refuse"] })).toBe(false);
    expect(askedAlready(ask("audit"), { asked: ["audit"] })).toBe(false);
    // Any question counts, but only on the step's own surface.
    expect(askedHere(ask("cursor-ask").ask!, "cursor")).toBe(true);
    expect(askedHere(ask("cursor-ask").ask!, "panel")).toBe(false);
    expect(askedHere(ask("refuse").ask!, "panel")).toBe(true);
    expect(askedHere(ask("refuse").ask!, null)).toBe(false);
  });

  it("asks questions the page does not answer by itself", () => {
    expect(TOUR_CURSOR_PROMPT).toMatch(/^Why did Flora Quinn's pay jump/);
    expect(TOUR_HANDOFF_PROMPT).toMatch(/Chart .* Why is October lower\?$/);
    expect(TOUR_PROPOSE_PROMPT).toMatch(/Thanksgiving week/);
    expect(TOUR_REFUSE_PROMPT).toMatch(/check her paycheck and approve/);
  });

  it("knows the tour's bonus by its $500 lines in Hardware, never the rich world's own bonus for Kofi Mensah", () => {
    const bonus = (ids: string[], cents = 50_000) => ({ command: "payroll.propose_off_cycle", args: { worker_ids: ids, bonuses: ids.map((worker_id) => ({ worker_id, cents })) } });
    expect(isTourBonus(bonus(["wrk_0004", "wrk_0010", "wrk_0011", "wrk_0018", "wrk_0021"]))).toBe(true);
    expect(isTourBonus(bonus(["wrk_0018"], 150_000))).toBe(false);
    expect(isTourBonus(bonus(["wrk_0017"]))).toBe(false);
    expect(isTourBonus({ command: "tax.update_rate", args: {} })).toBe(false);
    expect(TOUR_BONUS_TEAM.some((id) => TOUR_BONUS_AWAY.includes(id))).toBe(false);
  });
});

describe("the scripted provider answers every question the tour asks", () => {
  /** The script the scripted provider plays: assist runs play assist_*.json, every other run the rest, first match by name. */
  const play = (prompt: string, assist: boolean): string | null => {
    const dir = join(repo, "scenarios");
    for (const name of readdirSync(dir).filter((n) => n.endsWith(".json")).map((n) => n.slice(0, -5)).sort()) {
      if (name.startsWith("assist_") !== assist) continue;
      const s = JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8")) as { match?: string };
      if (s.match && new RegExp(s.match, "i").test(prompt)) return name;
    }
    return null;
  };
  it("the question at the cursor is answered from Flora Quinn's paychecks", () => {
    expect(play(TOUR_CURSOR_PROMPT, true)).toBe("assist_tour_pay_jump");
  });
  it("the chart question hands off to a chat run that draws it and explains October", () => {
    // The assist resolver hands a chart off by code with the question itself; were it to reach the assist model, the
    // script hands off the same question (before the plainer payroll cost script can).
    expect(play(TOUR_HANDOFF_PROMPT, false)).toBe("chat_october_cost_dip");
    expect(play(TOUR_HANDOFF_PROMPT, true)).toBe("assist_october_cost_dip");
    const s = JSON.parse(readFileSync(join(repo, "scenarios/assist_october_cost_dip.json"), "utf8")) as { agents: { main: { output: { arguments?: { task?: string } }[] }[] } };
    expect(play(s.agents.main[0]!.output[0]!.arguments!.task!, false)).toBe("chat_october_cost_dip");
  });
  it("the bonus is a task that files one proposal for the Hardware employees at work", () => {
    expect(play(TOUR_PROPOSE_PROMPT, false)).toBe("task_tour_bonus");
    const script = readFileSync(join(repo, "scenarios/task_tour_bonus.json"), "utf8");
    expect(script).toContain("time_off__list_requests");
    expect(script.match(/"name": "payroll__propose_off_cycle"/g)).toHaveLength(1);
    expect(script).toContain('"cents": 50000');
    for (const away of TOUR_BONUS_AWAY) expect(script).not.toContain(`"worker_id": "${away}"`);
  });
  it("approving the payroll is checked and left to a person", () => {
    expect(play(TOUR_REFUSE_PROMPT, true)).toBe("assist_tour_approve_payroll");
  });
});

describe("budget-aware timeouts", () => {
  it("caps a hard timeout by what the steps left need, never below the step's own seconds", () => {
    const i = TOUR_STEPS.findIndex((s) => s.id === "propose");
    expect(budgetHardMs(i, 0)).toBe(28_000);
    const late = TOUR_BUDGET_MS - TOUR_OVERHEAD_MS - plannedAfterMs(i) - 15_000;
    expect(budgetHardMs(i, late)).toBe(15_000);
    expect(budgetHardMs(i, TOUR_BUDGET_MS)).toBe(13_000);
    expect(budgetSoftMs(i, 0)).toBe(20_000);
    expect(budgetSoftMs(i, TOUR_BUDGET_MS)).toBe(13_000);
  });

  it("never lets a full tour run past 180 s, however slow every wait is", () => {
    // Worst case: every step with a hard timeout uses all of it, every other step uses exactly its seconds, starting
    // from any late start the plan still allows.
    for (const slack of [0, 5_000, 10_000, 14_000]) {
      let t = slack;
      TOUR_STEPS.forEach((s, i) => { t += s.hardMs ? budgetHardMs(i, t) : s.seconds * 1000; });
      expect(t, `slack ${slack}`).toBeLessThanOrEqual(TOUR_BUDGET_MS);
    }
  });

  it("keeps a finished agent result on screen for the step's seconds, at least a few seconds while the budget allows", () => {
    const i = TOUR_STEPS.findIndex((s) => s.id === "handoff");
    expect(lingerMs(i, 20_000, 8_000, 4_000)).toBe(8_000);
    expect(lingerMs(i, 20_000, 0, 4_000)).toBe(4_000);
    expect(lingerMs(i, TOUR_BUDGET_MS, 0, 4_000)).toBe(1_500);
  });
});

describe("targets", () => {
  it("takes the step's own selector at once and a fallback only after the grace period", () => {
    const sels = ['[data-tour~="memory-file"][data-path="a.md"]', '[data-tour~="memory-file"]'];
    expect(acceptHit(sels[0]!, sels, 0)).toBe(true);
    expect(acceptHit(sels[1]!, sels, 0)).toBe(false);
    expect(acceptHit(sels[1]!, sels, PRIMARY_GRACE_MS - 1)).toBe(false);
    expect(acceptHit(sels[1]!, sels, PRIMARY_GRACE_MS)).toBe(true);
    expect(acceptHit(null, sels, 10_000)).toBe(false);
    // The grace fits inside the 5 s locate window with room to spare.
    expect(PRIMARY_GRACE_MS).toBeLessThan(5_000);
  });

  it("points the memory step at a file the seed writes", () => {
    const step = TOUR_STEPS.find((s) => s.id === "memory")!;
    const path = /data-path="([^"]+)"/.exec(step.target ?? "")?.[1];
    expect(path).toBeTruthy();
    const seed = readFileSync(join(repo, "packages/executor/src/memory/seed-content.ts"), "utf8");
    expect(seed).toContain(`path: "${path}"`);
    expect(step.route).toEqual({ kind: "path", path: `/app/memory#${encodeURIComponent(path!)}` });
    expect(step.prepare?.[0]?.[0]).toContain(`data-path="${path}"`);
  });
});
