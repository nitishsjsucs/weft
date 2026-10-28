// The action buttons under an agent answer are archived (Nitish, 2026-10-27; lib/answer-actions.ts): Show me <record>,
// Show me what happened, Show me in the Inbox and Show me the card, Take me there, the "Which one did you mean" choices
// and the spoken "show me that", in the cursor's card, the panel and the Agent page. One switch, off by default and on
// only while localStorage weft.flags.answerActions is "on", keeps their code. Copy, Retry, Read aloud, Approve and
// Deny, and a task's Continue now and Stop task stay. The pill's flight into the panel is checked here too (its
// static render and its motion values). Pure helpers, static renders and the source.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DURATION, EASE } from "@weft/ui/motion";
import { AGENT_MODE_TID } from "../../../packages/contracts/src/ext/agent-mode";
import { ASSIST_TID } from "../../../packages/contracts/src/ext/assist";
import { ANSWER_ACTIONS_KEY, answerActionsOn } from "../src/lib/answer-actions";
import { PillFlight } from "../src/components/assist/flight";
import { AGENT_MODE_COPY as M } from "../src/components/assist/copy";
import { pickOptions } from "../src/components/assist/conversation-core";

const srcOf = (rel: string) => readFileSync(fileURLToPath(new URL(`../src/${rel}`, import.meta.url)), "utf8").replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
const between = (s: string, from: string, to: string) => s.slice(s.indexOf(from), s.indexOf(to, s.indexOf(from)));

/** A window whose localStorage holds `value` for the switch (or throws, as a blocked one does). */
function withStorage(value: string | null | "throws"): void {
  const storage = { getItem: (k: string) => { if (value === "throws") throw new Error("blocked"); return k === ANSWER_ACTIONS_KEY ? value : null; } };
  vi.stubGlobal("window", { localStorage: storage, addEventListener: () => undefined, removeEventListener: () => undefined });
}
afterEach(() => { vi.unstubAllGlobals(); });

describe("the switch", () => {
  it("is off by default, on only for the exact value on, and off when storage is blocked or there is no window", () => {
    expect(ANSWER_ACTIONS_KEY).toBe("weft.flags.answerActions");
    expect(answerActionsOn(), "no window (a server render)").toBe(false);
    withStorage(null);
    expect(answerActionsOn()).toBe(false);
    for (const v of ["off", "true", "1", "On", ""]) { withStorage(v); expect(answerActionsOn(), v).toBe(false); }
    withStorage("on");
    expect(answerActionsOn()).toBe(true);
    withStorage("throws");
    expect(answerActionsOn()).toBe(false);
  });

  it("has no UI: nothing in the app writes it", () => {
    const files = ["components/assist/assistant.tsx", "components/app/agent/run-feed.tsx", "components/assist/task-card.tsx", "components/app/agent/agent-panel.tsx", "components/app/agent-page/agent-page.tsx", "components/app/shell/app-shell.tsx"];
    for (const f of files) expect(srcOf(f), f).not.toMatch(/setItem\([^)]*answerActions|ANSWER_ACTIONS_KEY/);
  });
});

describe("the action buttons are behind it everywhere", () => {
  it("the cursor's card: no Show me chip or Take me there unless on, and a choice names its candidates in words", () => {
    const a = srcOf("components/assist/assistant.tsx");
    expect(a).toContain("const actionsOn = useAnswerActions();");
    expect(a).toContain('const cardChip = actionsOn && view === "answer" && finalT ? chipsFor(finalT.closing?.chips, "cursor")[0] ?? null : null;');
    expect(a).toContain('const cardPlace = actionsOn && view === "answer" && finalT && !cardChip ? finalT.closing?.place ?? null : null;');
    // The line goes under the answer, which always shows: it once took the answer's place whenever closingShow offered
    // a choice, a yes or no follow-up question included.
    expect(a).toContain('const choices = !actionsOn && view === "answer" ? pickOptions(finalT?.closing?.choose) : [];');
    expect(a).toContain('const chooseWords = choices.length ? M.which(choices.map((c) => chipLabel(c))) : "";');
    expect(a).toContain('const summary = view === "answer" && finalT ? dialogueLine(finalT) ?? (agentPage ? M.noWordsBelow : M.noWords)');
    expect(a).toContain("{chooseWords ? <p data-testid={AGENT_MODE_TID.chooseLine}");
    expect(M.which(["Avery Chen", "Jordan Lee"])).toBe("Which one did you mean: Avery Chen or Jordan Lee? Type or say it.");
  });

  it("a choice is named only for a closing question that asks to pick: which one, who, or two of the options by name", () => {
    const opt = (id: string, label: string) => ({ id, label, intent: "people.open", params: [], route: null, anchor: null, selectors: [] });
    const runs = [opt("pay_2026_10_30", "the Oct 30 pay run"), opt("pay_2026_10_15", "the Oct 15 pay run"), opt("pay_2026_09_30", "the Sep 30 pay run")];
    const people = [opt("wrk_0004", "Avery Chen"), opt("wrk_0017", "Jordan Lee")];
    // A yes or no follow-up after a read of three pay runs picks nothing.
    expect(pickOptions({ question: "The Oct 30 run is still a draft; the two before it were processed on time [res_0001]. Would you like me to check its flagged paychecks?", options: runs })).toEqual([]);
    expect(pickOptions({ question: "Two people are account executives. Which one do you mean?", options: people })).toEqual(people);
    expect(pickOptions({ question: "Should I open Avery Chen or Jordan Lee?", options: people })).toEqual(people);
    expect(pickOptions({ question: "Should I check the October 30 run or the October 15 run?", options: runs })).toEqual(runs);
    expect(pickOptions(null)).toEqual([]);
    expect(pickOptions({ question: "Which one?", options: people.slice(0, 1) })).toEqual([]);
  });

  it("the spoken or typed \"show me that\" replays nothing unless on: the words are a question like any other, at the cursor and in the panel", () => {
    const a = srcOf("components/assist/assistant.tsx");
    const ask = between(a, "const ask = async (", "const stopTurn = ");
    expect(ask).toContain("const chips = !opts.choice && answerActionsOn() && readsDeictic(q) ? deicticChips(");
    const panel = between(a, "const askPanel = async (", "const followTurn = ");
    expect(panel).toContain("const chips = answerActionsOn() && readsDeictic(q) ? deicticChips(");
    // Every other reading of the previous turn's chips goes through those two.
    expect([...a.matchAll(/readsDeictic\(/g)]).toHaveLength(2);
  });

  it("the panel and the Agent page (one RunFeed): the choices, Show me chips, Take me there and Show me what happened only when on; a task's Continue now and Stop task always", () => {
    const f = srcOf("components/app/agent/run-feed.tsx");
    expect(f).toContain("const actionsOn = useAnswerActions();");
    expect(f).toContain("for (const o of actionsOn ? choices : []) {");
    expect(f).toContain("for (const c of actionsOn ? shownChips : []) {");
    expect(f).toContain("if (actionsOn && place) actions.push(");
    expect(f).toContain("if (actionsOn && scenes.length && !working) actions.push({ key: \"replay\"");
    // Not behind it: Continue now and Stop task.
    const task = between(f, "if (task && !background) {", "const choices = ");
    expect(task).toMatch(/if \(status === "waiting" && !lastRound\(w\.task\)\) \{\s*actions\.push\(\{ key: "continue"/);
    expect(task).toMatch(/if \(status && !taskOver\(status\)\) \{\s*actions\.push\(\{ key: "stop"/);
    // A question over a few candidates names them for the person to type or say.
    expect(f).toContain("const picks = pickOptions(closing?.choose);");
    expect(f).toContain(`{!actionsOn && picks.length ? <p data-testid={AGENT_MODE_TID.chooseLine}`);
    expect(f).toContain("label={actionsOn && closing?.choose ? ASSIST_COPY.choose : undefined}");
    // The Agent page's turns are the same RunFeed.
    expect(srcOf("components/app/agent-page/agent-page.tsx")).toContain('import { RunFeed } from "../agent/run-feed";');
  });

  it("the cursor's replay card: Show me what happened, the finale's Show me and the record chips only when on", () => {
    const t = srcOf("components/assist/task-card.tsx");
    expect(t).toContain("const actionsOn = useAnswerActions();");
    expect(t).toContain("{v.finaleChip && actionsOn ? (");
    expect(t).toContain("{actionsOn && !live && scenes.length && !v.replaying ? <Btn testId={ASSIST_TID.taskReplay}");
    expect(t).toContain('const chips = over && !atCursor && actionsOn ? (t?.closing?.chips ?? [])');
  });
});

describe("the pill's flight into the panel", () => {
  const plan = { key: 1, from: { left: 600, top: 300, right: 900, bottom: 336 }, runId: "run_0042", line: "Reading 3 pay runs…", done: true };

  it("is only a picture: hidden from assistive tech, never clickable, starting on the pill's rect with its line", () => {
    const html = renderToStaticMarkup(<PillFlight plan={plan} onDone={() => undefined} />);
    expect(html).toMatch(new RegExp(`aria-hidden="true" data-assist-ui="" data-testid="${AGENT_MODE_TID.flight}" data-run-id="run_0042"`));
    expect(html).toMatch(/class="[^"]*\bpointer-events-none\b[^"]*\bfixed\b[^"]*\brounded-full\b/);
    expect(html).toContain("left:600px;top:300px;width:300px;height:36px");
    expect(html).toContain("Reading 3 pay runs…");
    // Its answer is in: a check, not the spinner; pressed early, the spinner.
    expect(html).toContain("lucide-check");
    const early = renderToStaticMarkup(<PillFlight plan={{ ...plan, done: false }} onDone={() => undefined} />);
    expect(early).toContain("animate-spin");
    expect(early).not.toContain("lucide-check");
    for (const id of [ASSIST_TID.stop, AGENT_MODE_TID.pillOpen]) expect(html).not.toContain(`data-testid="${id}"`);
  });

  it("moves from the pill's rect to the turn's over the decided 450 to 600 ms ease-out, and lands on the turn the panel or the Agent page shows", () => {
    expect(DURATION.fly).toBeGreaterThanOrEqual(450);
    expect(DURATION.fly).toBeLessThanOrEqual(600);
    const f = srcOf("components/assist/flight.tsx");
    expect(f).toContain("{ duration: DURATION.fly, easing: EASE.out, fill: \"forwards\" }");
    expect(EASE.out).toBe("cubic-bezier(.23,1,.32,1)");
    expect(f).toContain('document.querySelector<HTMLElement>(`[data-agent-panel] article[data-turn-run~="${id}"]`)');
    expect(f).toContain('document.querySelector<HTMLElement>(`[data-testid="${AGENT_PAGE_TID.turn}"][data-run-id="${id}"]`)');
    // Under reduced motion nothing flies: the cursor never mounts it.
    expect(srcOf("components/assist/assistant.tsx")).toContain("if (from && !reducedMotion()) setFlight(");
  });
});
