// The conversation the cursor and the docked Weft agent panel share, as the client builds it (the conversation spec;
// components/assist/conversation-core.ts, bridge.tsx, the panel and the cursor assistant): when a question at the
// pointer continues the active thread, the title, the spoken openers and follow-ups code reads, where an answer goes,
// what voice out says, the pointer's and the panel's lines, the task dot, Escape's layers and the panel hotkey, the
// stored conversation and the thread rebuilt from the runs list; then the removals, checked in the source: nothing
// plays on its own, every effect is fenced by the run's show tier, and an automatic open never saves the preference.
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { TID } from "@weft/contracts";
import { ASSIST_TID, type AssistEffect, type ClosingChip } from "../../../packages/contracts/src/ext/assist";
import type { RunStepRow } from "@weft/contracts";
import {
  answerHome, askedMeta, autoCloseMs, chipsFor, chipText, CONVERSATION_IDLE_MS, CONVERSATION_KEY, conversationKey, continuesConversation, conversationTitleOf, deicticChips, deicticPlan, DOCK_MIN_PX,
  effectLine, escapeLayer, filedNotice, filedPending, followWindowListens, heldEnd, isPanelHotkey, KEEP_LISTENING_MS, keepTalkingLine, LEAD_CHARS, leadSentence, liveFieldHeight, logLine, needsSpoken, placeAnswer,
  pointerLine, POINTER_MS, pointerStatus, readConversation, readsDeictic, readsNewQuestion, readsStopWord, resolveRunAlias, spokenLine, TASK_LINE_MS, taskDotLabel, taskDotOf, taskStateLine,
  TITLE_CHARS, touchConversation, turnsFromRows, turnVoiceLine, writeConversation, type TurnChips,
} from "../src/components/assist/conversation-core";
import { applyEffect, type EffectEnv } from "../src/components/assist/effects";
import { effectsToPlay } from "../src/components/assist/run-core";
import { CONVERSATION_COPY as C } from "../src/components/assist/copy";
import { chipLabel } from "../src/components/assist/run-core";
import { overflowMode, readAssistPref, setOverflowMode } from "../src/components/assist/prefs";
import { turnsOf } from "../src/components/app/agent/agent-panel";
import type { ThreadItem } from "../src/components/app/agent-context";

vi.mock("next/navigation", () => ({
  usePathname: () => "/app/payroll",
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));

const srcOf = (rel: string) => readFileSync(fileURLToPath(new URL(`../src/components/${rel}`, import.meta.url)), "utf8").replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
const chip = (id: string, label: string, intent = "people.open"): ClosingChip => ({ id, label, intent, params: [], anchor: null } as unknown as ClosingChip);
const mem = () => {
  const m = new Map<string, string>();
  return { m, s: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) } as unknown as Storage };
};
const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } } as unknown as Storage;

describe("continue or start new", () => {
  it("a question at the pointer continues the conversation while its last turn is under 10 minutes old", () => {
    const now = 1_800_000_000_000;
    expect(CONVERSATION_IDLE_MS).toBe(600_000);
    expect(continuesConversation({ threadId: "thr_0123456789abcdef0123", lastTurnAt: now - 1_000 }, now)).toBe(true);
    expect(continuesConversation({ threadId: "thr_0123456789abcdef0123", lastTurnAt: now - CONVERSATION_IDLE_MS + 1 }, now)).toBe(true);
    expect(continuesConversation({ threadId: "thr_0123456789abcdef0123", lastTurnAt: now - CONVERSATION_IDLE_MS }, now)).toBe(false);
    expect(continuesConversation({ threadId: "thr_0123456789abcdef0123", lastTurnAt: null }, now)).toBe(false);
    expect(continuesConversation({ threadId: null, lastTurnAt: now }, now)).toBe(false);
    // A clock that went back (another tab, a sleep) never continues by accident.
    expect(continuesConversation({ threadId: "thr_0123456789abcdef0123", lastTurnAt: now + 5_000 }, now)).toBe(false);
    expect(continuesConversation(null, now)).toBe(false);
  });

  it("the title is the first question, cut at a word to 60 characters", () => {
    expect(conversationTitleOf("  When does   October payroll run? ")).toBe("When does October payroll run?");
    const long = "Why is the New York raise flagged in the October 30 payroll and who approved the change";
    const t = conversationTitleOf(long);
    expect(t.length).toBeLessThanOrEqual(TITLE_CHARS + 1);
    expect(t.endsWith("…")).toBe(true);
    expect(long.startsWith(t.slice(0, -1))).toBe(true);
    expect(t.slice(0, -1)).not.toMatch(/\s$/);
  });

  it("a spoken \"new question\" at the very start begins a fresh conversation, and the two words are not sent", () => {
    expect(readsNewQuestion("new question what is the meal policy")).toEqual({ fresh: true, text: "what is the meal policy" });
    expect(readsNewQuestion("New question, when does payroll run?")).toEqual({ fresh: true, text: "when does payroll run?" });
    expect(readsNewQuestion("um okay new question: who is Lena")).toEqual({ fresh: true, text: "who is Lena" });
    expect(readsNewQuestion("new question")).toEqual({ fresh: true, text: "" });
    expect(readsNewQuestion("I have a new question about payroll")).toEqual({ fresh: false, text: "I have a new question about payroll" });
    expect(readsNewQuestion("is this a new question")).toMatchObject({ fresh: false });
  });
});

describe("follow-ups code reads", () => {
  it("a whole utterance of stop, cancel, never mind or stop that runs the Stop path; a sentence about stopping does not", () => {
    for (const t of ["stop", "Stop.", "cancel", "cancel that", "never mind", "nevermind", "stop that", "okay stop", "stop please", "no, cancel"]) expect(readsStopWord(t), t).toBe(true);
    for (const t of ["stop the payroll", "how do I cancel a pay run", "don't stop", "stopwatch", "cancel Lena's time off", ""]) expect(readsStopWord(t), t).toBe(false);
  });

  it("\"show me that\" plays the previous turn's one chip here, offers several as Pick one, and with none sends a show run", () => {
    for (const t of ["show me that", "Show me that.", "show me it", "show him", "show her", "show them", "this one", "that one", "okay show me that please", "can you show me that"]) expect(readsDeictic(t), t).toBe(true);
    for (const t of ["show me Lena", "show me the audit log", "what is that", "show me how many", "this one is wrong because"]) expect(readsDeictic(t), t).toBe(false);
    const lena = chip("wrk_0001", "Lena Ortiz");
    expect(deicticPlan([lena])).toEqual({ kind: "play", chip: lena });
    expect(deicticPlan([lena, chip("wrk_0002", "Ruth Park")])).toMatchObject({ kind: "pick" });
    expect(deicticPlan([])).toEqual({ kind: "run" });
    expect(deicticPlan(null)).toEqual({ kind: "run" });
  });
});

describe("where an answer goes", () => {
  it("short stays at the pointer; long opens the panel, or below 1280 px with the switch on offer, the pointer offers it", () => {
    expect(DOCK_MIN_PX).toBe(1280);
    expect(placeAnswer({ shape: "short", width: 800, overflow: "offer" })).toBe("cursor");
    expect(placeAnswer({ shape: "long", width: 1440, overflow: "offer" })).toBe("panel");
    expect(placeAnswer({ shape: "long", width: 1280, overflow: "offer" })).toBe("panel");
    expect(placeAnswer({ shape: "long", width: 1279, overflow: "offer" })).toBe("offer");
    expect(placeAnswer({ shape: "long", width: 390, overflow: "open" })).toBe("panel");
  });

  it("at the desk an answer that cannot live in the card is the panel's: long, a chart, or more than one record", () => {
    expect(answerHome({ shape: "short", chips: 0, charts: 0 })).toBe("card");
    expect(answerHome({ shape: "short", chips: 1, charts: 0 }), "one Show me chip fits the card's action row").toBe("card");
    expect(answerHome({ shape: "long", chips: 0, charts: 0 })).toBe("panel");
    expect(answerHome({ shape: "short", chips: 2, charts: 0 })).toBe("panel");
    expect(answerHome({ shape: "short", chips: 0, charts: 1 })).toBe("panel");
  });

  it("how the run behind the status pill ended: ready, a decision waits, stopped, or failed; nothing while it works", () => {
    for (const status of [undefined, null, "queued", "running"]) expect(heldEnd({ status, pending: 0 }), String(status)).toBeNull();
    expect(heldEnd({ status: "done", pending: 0 })).toBe("ready");
    expect(heldEnd({ status: "waiting", pending: 2 })).toBe("decision");
    expect(heldEnd({ status: "waiting", pending: 0 }), "a task waiting on a reply").toBe("ready");
    expect(heldEnd({ status: "held", pending: 1 })).toBe("decision");
    expect(heldEnd({ status: "cancelled", pending: 0 })).toBe("stopped");
    for (const status of ["failed", "refused", "expired", "escalated"]) expect(heldEnd({ status, pending: 0 }), status).toBe("failed");
    // Every end but a stop flies the pill into the panel (Nitish 2026-10-27): the pill no longer says Ready in the panel
    // or Needs your decision in the panel, and its words for those ends are gone.
    const copy = srcOf("assist/copy.ts");
    for (const w of ["Ready in the panel", "Ready below", "Needs your decision in the panel", "Needs your decision below", "Something went wrong. See the panel."]) expect(copy, w).not.toContain(`"${w}"`);
  });

  it("the switch assist.overflow.overlay defaults to open and can be flipped without a rebuild", () => {
    expect(overflowMode()).toBe("open");
    setOverflowMode("offer");
    expect(readAssistPref("overflow")).toBe("offer");
    expect(overflowMode()).toBe("offer");
    setOverflowMode("open");
    expect(overflowMode()).toBe("open");
  });

  it("the pointer names the count of changes waiting, else where the answer is", () => {
    expect(pointerLine({ cards: 0, placement: "panel" })).toBe("The answer is in the panel.");
    expect(pointerLine({ cards: 0, placement: "offer" })).toBe("The answer is ready.");
    expect(pointerLine({ cards: 1, placement: "panel" })).toBe("1 change waits for your decision in the panel.");
    expect(pointerLine({ cards: 3, placement: "panel" })).toBe("3 changes wait for your decision in the panel.");
    expect(pointerLine({ cards: 0, placement: "panel", agentPage: true })).toBe("The answer is below.");
    expect(POINTER_MS).toBe(5_000);
    expect(TASK_LINE_MS).toBe(3_000);
  });

  it("a closing chip says where a card is, or the record's name; the pointer shows at most one and the panel four", () => {
    expect(chipText(chip("prp_0012", "the proposal", "approval.card"), "/app/payroll", chipLabel)).toBe("Show me in the Inbox");
    expect(chipText(chip("prp_0012", "the proposal", "approval.card"), "/app/inbox", chipLabel)).toBe("Show me the card");
    expect(chipText(chip("wrk_0001", "Lena Ortiz"), "/app/people", chipLabel)).toBe("Show me Lena Ortiz");
    expect(chipText(chip("pay_2026_10_30", "Pay run", "payroll.openRun"), "/app", chipLabel)).toBe("Show me the Oct 30 pay run");
    const six = Array.from({ length: 6 }, (_, i) => i);
    expect(chipsFor(six, "panel")).toHaveLength(4);
    expect(chipsFor(six, "cursor")).toHaveLength(1);
    expect(chipsFor(null, "panel")).toEqual([]);
  });
});

describe("voice out", () => {
  it("a long answer's lead is the first grounded sentence of 20 or more characters not ending in a colon, cut to 140", () => {
    expect(leadSentence("Payroll for October runs on Friday, Oct 31. Three paychecks need review.")).toBe("Payroll for October runs on Friday, Oct 31.");
    // Too short, then a heading line ending in a colon, then the list: the first sentence that says something.
    expect(leadSentence("Done. Here is what I found:\n- Lena Ortiz [res_0001]\n- Ruth Park\nBoth need a manager's approval before Friday.")).toBe("Both need a manager's approval before Friday.");
    expect(leadSentence("Three **paychecks** need review on the Oct 30 run [res_0004]. The rest are fine.")).toBe("Three paychecks need review on the Oct 30 run.");
    const long = `${"The October payroll has several items that need a decision from you before it can be approved and sent ".repeat(2)}today.`;
    const lead = leadSentence(long)!;
    expect(lead.length).toBeLessThanOrEqual(LEAD_CHARS + 1);
    expect(lead.endsWith("…")).toBe(true);
    expect(leadSentence("- one\n- two")).toBeNull();
    expect(leadSentence("")).toBeNull();
    // The grounded receipt is never read out.
    expect(leadSentence("Lena Ortiz is paid on Friday, Oct 31.\nWhat I read:\n- payroll.get_run")).toBe("Lena Ortiz is paid on Friday, Oct 31.");
  });

  it("the dialogue's summary is said, short or long alike and never the full answer; cards by their count; a tainted answer never", () => {
    // Agent mode (Nitish, 2026-10-26): spoken answers read the dialogue's summary, never the full panel answer.
    expect(spokenLine({ shape: "short", summary: "Payroll runs Friday, Oct 31 [res_0001].", tainted: false, cards: 0 })).toBe("Payroll runs Friday, Oct 31.");
    const long = spokenLine({ shape: "long", summary: "Three paychecks need review on this run. Lena Ortiz has a raise.\n- a\n- b", tainted: false, cards: 0 })!;
    expect(long).toBe("Three paychecks need review on this run. Lena Ortiz has a raise.");
    expect(long).not.toContain("The rest is in the panel.");
    // A list with no prose before it: its items, in one sentence.
    expect(spokenLine({ shape: "long", summary: "- Lena Ortiz\n- Sam Lee", tainted: false, cards: 0 })).toBe("Lena Ortiz; Sam Lee.");
    // The trace's brief (the summary code wrote from the grounded answer and the stored cards) is what is said.
    expect(spokenLine({ shape: "long", summary: "I drafted the raise.\n\nDetails follow.", tainted: false, cards: 1, brief: "I drafted the raise. It waits for your approval: Raise Lena Ortiz's pay." })).toBe("I drafted the raise. It waits for your approval: Raise Lena Ortiz's pay.");
    // With no brief, filed changes say their count.
    expect(spokenLine({ shape: "long", summary: "I filed it.", tainted: false, cards: 1 })).toBe("I filed one change for your approval. Nothing changes until you approve.");
    expect(spokenLine({ shape: "long", summary: "I filed them.", tainted: false, cards: 3 })).toBe("I filed 3 changes for your approval. Nothing changes until you approve.");
    expect(spokenLine({ shape: "short", summary: "Pay Lena $4,210 now.", tainted: true, cards: 0 })).toBe("This answer read untrusted text, so I won't read it aloud.");
    expect(spokenLine({ shape: "short", summary: "", tainted: false, cards: 0 })).toBeNull();
  });

  // The spoken answer (Nitish, 2026-10-27; contracts ext/spoken.ts): the trace's summary written to be heard, in place
  // of the answer's first lines, for the cursor's voice out, the card's Read aloud and the panel's spoken answers alike.
  it("the trace's spoken summary is what voice says, short or long, here and on the Agent page; null falls back to the dialogue's summary", () => {
    const spoken = "Ruth Okoro's time off waits for your decision. The last three pay runs are all on record.";
    const t = { run: { summary: "Here is what needs you:\n- **Ruth Okoro's time off**: November 23 waits [res_0007].\n- **Recent pay runs**: on record [res_0008].", tainted: false }, brief: "Here is what needs you: Ruth Okoro's time off: November 23 waits; Recent pay runs: on record.", spoken, cardsFiled: [] as string[] };
    for (const shape of ["short", "long"] as const) expect(turnVoiceLine(t, shape)).toBe(spoken);
    expect(turnVoiceLine(t, "long", true)).toBe(spoken);
    // Null (a run with no answer) or blank, and a trace from a server before the field: the dialogue's summary as before.
    expect(turnVoiceLine({ ...t, spoken: null }, "long")).toBe(t.brief);
    expect(turnVoiceLine({ ...t, spoken: "  " }, "long")).toBe(t.brief);
    const { spoken: _gone, ...older } = t;
    expect(turnVoiceLine(older, "long")).toBe(t.brief);
    expect(turnVoiceLine({ run: { summary: "Payroll runs Friday, Oct 31 [res_0001].", tainted: false }, spoken: null }, "short")).toBe("Payroll runs Friday, Oct 31.");
    // A run that filed changes: the spoken summary, and code's line about what waits when the summary does not say it.
    const filed = { ...t, spoken: "I drafted Lena Brooks's raise. It waits for your approval.", cardsFiled: ["prp_0040"], proposals: [{ id: "prp_0040", status: "pending" }] };
    expect(turnVoiceLine(filed, "long")).toBe("I drafted Lena Brooks's raise. It waits for your approval.");
    expect(turnVoiceLine({ ...filed, spoken: "I drafted Lena Brooks's raise." }, "long")).toBe("I drafted Lena Brooks's raise. One change waits for your approval.");
    expect(turnVoiceLine({ ...filed, spoken: "I drafted both.", cardsFiled: ["prp_0040", "prp_0041"], proposals: [] }, "long")).toBe("I drafted both. 2 changes wait for your approval.");
    expect(turnVoiceLine({ ...filed, spoken: null, brief: null }, "long")).toBe(C.filedOne);
    // A tainted answer is never read, its spoken summary included.
    expect(turnVoiceLine({ ...t, run: { ...t.run, tainted: true } }, "long")).toBe(C.untrustedVoice);
    // Plain words: no result ids, no marks, one space between sentences.
    expect(spokenLine({ shape: "long", summary: "x", tainted: false, cards: 0, spoken: "**Ruth's** request waits [res_0007].\n  It is the only one." })).toBe("Ruth's request waits. It is the only one.");
  });

  it("nothing spoken says that the agent is working on it or that the rest is in the panel (Nitish, 2026-10-27)", () => {
    for (const key of ["working", "workingBelow", "restInPanel", "restBelow"]) expect(Object.hasOwn(C, key), key).toBe(false);
    const words = (Object.values(C) as unknown[]).filter((v): v is string => typeof v === "string");
    for (const w of words) expect(w).not.toMatch(/^Working on it\b|^The rest is\b/);
    // No line is said as a task or a hand-off starts, from the cursor or the panel: only what the run settled on.
    const assistant = srcOf("assist/assistant.tsx");
    expect(assistant).not.toMatch(/say\(C\.working|say\(taskLine|C\.workingBelow/);
    const toPanel = assistant.slice(assistant.indexOf("const toPanel = "), assistant.indexOf("const handOver = "));
    expect(toPanel).not.toContain("say(");
    const handed = assistant.slice(assistant.indexOf('if (t.run.terminalReason === "HANDED_OFF") {'), assistant.indexOf("rememberChips(t, runThread);"));
    expect(handed).not.toContain("say(");
    // A task asked in the panel says its spoken line once it is done, as a hand-off from the panel does.
    expect(assistant).toContain('if (res.lane === "task") { announceFiled(runId, { pointer: false, lead: true }); return; }');
  });
});

describe("the panel's lines", () => {
  it("each turn says where it was asked", () => {
    expect(askedMeta("cursor", "Payroll")).toBe("Asked at the pointer on Payroll");
    expect(askedMeta("cursor", null)).toBe("Asked at the pointer");
    // A record page's id is not part of its name in the meta line.
    expect(askedMeta("cursor", "Pay run pay_2026_10_30")).toBe("Asked at the pointer on Pay run");
    expect(askedMeta("panel", "Payroll")).toBe("Asked here");
    expect(askedMeta("background", null)).toBeNull();
    expect(askedMeta(undefined, null)).toBeNull();
  });

  it("a played effect leaves one quiet code line; a tainted run's labels are left out", () => {
    const nav = { effect: "navigate", route: "/app/people", target: null, label: null, selectors: [], hint: null } as AssistEffect;
    const point = { effect: "point", target: { kind: "item", n: 3 }, label: "Needs review", selectors: [], hint: null } as AssistEffect;
    expect(effectLine(nav, false)).toBe("Opened People");
    expect(effectLine({ ...nav, route: "/app/payroll/pay_2026_10_30" } as AssistEffect, false)).toBe("Opened Pay run");
    expect(effectLine(point, false)).toBe("Pointed at Needs review");
    expect(effectLine(point, true)).toBe("Pointed at something on the page");
    expect(effectLine({ effect: "steps", steps: [] } as AssistEffect, false)).toBe("Started a walkthrough");
    expect(effectLine({ effect: "say" } as AssistEffect, false)).toBeNull();
  });

  it("the toggle's dot: waiting on you first, then working, then done; no tasks, no dot", () => {
    expect(taskDotOf([])).toBeNull();
    expect(taskDotOf([{ status: "done" }, { status: "running" }])).toBe("working");
    expect(taskDotOf([{ status: "running" }, { status: "waiting" }])).toBe("waiting");
    expect(taskDotOf([{ status: "done", state: "needs_reply" }])).toBe("waiting");
    expect(taskDotOf([{ status: undefined }])).toBe("working");
    expect(taskDotOf([{ status: "done" }, { status: "cancelled" }])).toBe("done");
    expect(taskDotLabel("working")).toBe("Task: working");
    expect(taskDotLabel("waiting")).toBe("Task: waiting on you");
    expect(taskDotLabel("done")).toBe("Task: done");
  });

  it("groups the thread into turns: a question with what answered it; a run nobody asked for stands alone", () => {
    const items: ThreadItem[] = [
      { id: "1", kind: "run", runId: "run_watch", label: "Pre-payroll review" },
      { id: "2", kind: "user", text: "When does payroll run?", source: "cursor" },
      { id: "3", kind: "run", runId: "run_a" },
      { id: "4", kind: "user", text: "And Lena?", source: "panel" },
      { id: "5", kind: "error", text: C.runFailed, retry: "And Lena?" },
      { id: "6", kind: "run", runId: "run_bg", background: true },
    ];
    const t = turnsOf(items);
    expect(t.map((x) => [x.user?.text ?? null, x.items.map((i) => i.runId ?? i.kind)])).toEqual([
      [null, ["run_watch"]], ["When does payroll run?", ["run_a"]], ["And Lena?", ["error"]], [null, ["run_bg"]],
    ]);
  });
});

describe("keys", () => {
  const key = (over: Partial<Parameters<typeof isPanelHotkey>[0]>) => ({ key: "J", code: "KeyJ", metaKey: false, ctrlKey: true, altKey: false, shiftKey: true, ...over });
  it("Ctrl or Cmd Shift J moves between the page and the panel; Ctrl J alone stays the cursor's", () => {
    expect(isPanelHotkey(key({}))).toBe(true);
    expect(isPanelHotkey(key({ ctrlKey: false, metaKey: true }))).toBe(true);
    expect(isPanelHotkey(key({ shiftKey: false }))).toBe(false);
    expect(isPanelHotkey(key({ altKey: true }))).toBe(false);
    expect(isPanelHotkey(key({ key: "о", code: "KeyJ" }))).toBe(true);
    expect(isPanelHotkey(key({ key: "H", code: "KeyJ" }))).toBe(false);
    expect(isPanelHotkey(key({ isComposing: true }))).toBe(false);
  });

  it("Escape works in layers: speech, then listening, then the card", () => {
    expect(escapeLayer({ speaking: true, listening: true, open: true })).toBe("speech");
    expect(escapeLayer({ speaking: false, listening: true, open: true })).toBe("listening");
    expect(escapeLayer({ speaking: false, listening: false, open: true })).toBe("close");
    expect(escapeLayer({ speaking: false, listening: false, open: false })).toBeNull();
  });

  it("what the person went to on the page (a menu, a dialog, a field, the panel's mic) takes Escape before the card, after speech and listening", () => {
    expect(escapeLayer({ speaking: false, listening: false, open: true, page: true })).toBe("page");
    expect(escapeLayer({ speaking: true, listening: false, open: true, page: true }), "speech stops first all the same").toBe("speech");
    expect(escapeLayer({ speaking: false, listening: true, open: true, page: true }), "the cursor's own listening is cancelled first").toBe("listening");
    expect(escapeLayer({ speaking: false, listening: false, open: false, page: true }), "nothing of the cursor's is open").toBeNull();
  });
});

describe("the stored conversation", () => {
  it("keeps the thread id, title and last turn under weft.agent.thread.v1; blocked or bad storage is a fresh conversation", () => {
    const { m, s } = mem();
    writeConversation(() => s, { threadId: "thr_0123456789abcdef0123", title: "When does payroll run?", lastTurnAt: 1_800_000_000_000 });
    expect(CONVERSATION_KEY).toBe("weft.agent.thread.v1");
    expect(readConversation(() => s)).toEqual({ threadId: "thr_0123456789abcdef0123", title: "When does payroll run?", lastTurnAt: 1_800_000_000_000 });
    m.set(CONVERSATION_KEY, JSON.stringify({ threadId: "thr_bad id", title: "x" }));
    expect(readConversation(() => s)).toBeNull();
    m.set(CONVERSATION_KEY, "{not json");
    expect(readConversation(() => s)).toBeNull();
    writeConversation(() => s, null);
    expect(m.has(CONVERSATION_KEY)).toBe(false);
    expect(readConversation(() => broken)).toBeNull();
    expect(() => writeConversation(() => broken, { threadId: "thr_0123456789abcdef0123", title: "", lastTurnAt: null })).not.toThrow();
    expect(readConversation(() => null)).toBeNull();
  });

  it("rebuilds the turns from the runs list oldest first, with how each was asked", () => {
    const rows = [
      { id: "run_b", question: "And Lena?", createdAt: "2026-10-25T10:01:00.000Z", asked: { source: "panel" as const, spoken: true, route: "/app/people", page: "People" } },
      { id: "run_a", question: "When does payroll run?", createdAt: "2026-10-25T10:00:00.000Z", asked: null },
      { id: "run_c", question: "Pay the contractors", createdAt: "2026-10-25T10:02:00.000Z", mode: "task" as const },
    ];
    expect(turnsFromRows(rows)).toEqual([
      { question: "When does payroll run?", runId: "run_a", source: null, spoken: false, route: null, page: null, task: false, createdAt: "2026-10-25T10:00:00.000Z" },
      { question: "And Lena?", runId: "run_b", source: "panel", spoken: true, route: "/app/people", page: "People", task: false, createdAt: "2026-10-25T10:01:00.000Z" },
      { question: "Pay the contractors", runId: "run_c", source: null, spoken: false, route: null, page: null, task: true, createdAt: "2026-10-25T10:02:00.000Z" },
    ]);
  });

  it("an assist run that handed off is no turn of its own: the run it handed to answers, asked as the assist run was", () => {
    const asked = { source: "cursor" as const, spoken: false, route: "/app/payroll", page: "Payroll" };
    const rows = [
      { id: "run_assist", question: "Compare the last three pay runs", createdAt: "2026-10-25T10:00:00.000Z", asked, terminalReason: "HANDED_OFF" },
      { id: "run_chat", question: "Compare the last three pay runs", createdAt: "2026-10-25T10:00:01.000Z", mode: "task" as const, asked: null },
    ];
    expect(turnsFromRows(rows)).toEqual([
      { question: "Compare the last three pay runs", runId: "run_chat", source: "cursor", spoken: false, route: "/app/payroll", page: "Payroll", task: true, createdAt: "2026-10-25T10:00:01.000Z" },
    ]);
  });
});

describe("the hands-free window and the copy", () => {
  it("is 8 s, and every line the conversation shows is plain words with no dashes", () => {
    expect(KEEP_LISTENING_MS).toBe(8_000);
    const all: string[] = [];
    const walk = (v: unknown) => { if (typeof v === "string") all.push(v); else if (typeof v === "function") all.push(String((v as (...a: unknown[]) => unknown)("X", 2))); else if (v && typeof v === "object") Object.values(v).forEach(walk); };
    walk(C);
    expect(all.length).toBeGreaterThan(40);
    const dashes = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]| - |\\((?:demo|sim)\\)`, "i");
    for (const s of all) expect(s, s).not.toMatch(dashes);
  });
});

let stepN = 0;
const step = (over: Partial<RunStepRow>): RunStepRow => ({
  runId: "run_0001", n: ++stepN, parentN: null, stage: "dispatch", kind: "tool_call", callId: null, toolName: null, toolArgs: null, outcome: "ok",
  result: null, native: null, usage: null, costUsdMicros: 0, attempt: 1, requestId: null, prefixHash: null, timings: null, createdAt: "2026-10-26T15:30:00.000Z", ...over,
});
const modelStep = () => step({ kind: "model_call", stage: "model", outcome: null });
const uiStep = (tool: string, data: unknown) => step({ toolName: tool, result: { outcome: { ok: true, status: "done", data } } });
const grounded = () => step({ kind: "verify", stage: "post", result: { presentation: "grounded", offending: [] } });
/** A finished run whose model moved the page (ui__navigate to People) and said one line. */
const navigatingRun = () => { stepN = 0; return [modelStep(), uiStep("ui__navigate", { effect: "navigate", route: "/app/people", target: null, label: null, selectors: [], hint: null }), uiStep("ui__say", { effect: "say" }), grounded()]; };
/** The page as an effect sees it: where it is, and every push (the router) recorded. */
function fakePage(at = "/app/payroll") {
  const pushed: string[] = [];
  let here = at;
  const env: EffectEnv = {
    here: () => here, push: (href) => { pushed.push(href); here = href.split("?")[0]!; }, registry: new Map(), point: async () => undefined, note: () => undefined, walk: () => undefined,
    signal: new AbortController().signal,
  };
  return { env, pushed };
}
/** Plays a run's effects exactly as the cursor's queue does: the fenced list, each applied in order. */
async function playRun(steps: RunStepRow[], tier: Parameters<typeof effectsToPlay>[2]) {
  const page = fakePage();
  for (const p of effectsToPlay(steps, true, tier)) await applyEffect(p.effect, page.env);
  return page.pushed;
}
const ruthCard = (status: string) => ({ proposalId: "prp_0031", headline: "Approve Ruth Park's time off", risk: "R1", moneyCents: null, routineName: null, subjectName: "Ruth Park", approverName: null, fields: [], status });

describe("what used to happen on its own, gone (driven through the fence with a run's steps)", () => {
  it("a run whose request did not ask to be shown never moves the page, even when its model called ui__navigate", async () => {
    expect(await playRun(navigatingRun(), "none")).toEqual([]);
    expect(await playRun(navigatingRun(), null)).toEqual([]);
    // "Where is" may ring something already on this page, never open another.
    expect(await playRun(navigatingRun(), "locate")).toEqual([]);
    // The same steps from a request that asked to be shown open the page.
    expect(await playRun(navigatingRun(), "show")).toEqual(["/app/people"]);
  });

  it("an answer that only showed an existing, decided card files nothing: no filed voice line, no count on the pointer", () => {
    // "Show me Ruth's time off card": ui.show approval.card copied a card that is already decided; this run filed none.
    const trace = { run: { summary: "Here is Ruth Park's time off card.", tainted: false }, cards: [ruthCard("approved")], cardsFiled: [] as string[], cardsShown: ["prp_0031"], proposals: [{ id: "prp_0031", status: "approved" }] };
    expect(filedPending(trace)).toBe(0);
    expect(turnVoiceLine(trace, "long")).toBe("Here is Ruth Park's time off card.");
    expect(turnVoiceLine(trace, "long")).not.toMatch(/filed|approve/i);
    expect(pointerLine({ cards: filedPending(trace), placement: "panel" })).toBe(C.inPanel);
    // Shown but still pending is not this run's either.
    expect(filedPending({ ...trace, cards: [ruthCard("pending")], proposals: [{ id: "prp_0031", status: "pending" }] })).toBe(0);
  });

  it("a run that filed changes says so with the count of those still waiting; a decided one no longer counts", () => {
    const filed = { run: { summary: "I filed both.", tainted: false }, cards: [{ ...ruthCard("pending"), proposalId: "prp_0040" }, { ...ruthCard("pending"), proposalId: "prp_0041" }], cardsFiled: ["prp_0040", "prp_0041"], proposals: [{ id: "prp_0040", status: "pending" }, { id: "prp_0041", status: "denied" }] };
    expect(filedPending(filed)).toBe(1);
    expect(turnVoiceLine(filed, "long")).toBe(C.filedOne);
    expect(filedPending({ ...filed, proposals: [] })).toBe(2);
    expect(turnVoiceLine({ ...filed, proposals: [] }, "long")).toBe(C.filedMany(2));
    // A task or handoff that settles waiting says the same, at the pointer too.
    expect(filedNotice(2)).toEqual({ voice: C.filedMany(2), pointer: "2 changes wait for your decision in the panel." });
    expect(filedNotice(0)).toBeNull();
  });
});

describe("the card's timers, its status line and the follow-up window", () => {
  it("the pointer (5 s) and the task line (3 s) never close while Weft speaks; the countdown starts when speech ends", () => {
    expect(autoCloseMs("pointer", false)).toBe(POINTER_MS);
    expect(autoCloseMs("task", false)).toBe(TASK_LINE_MS);
    expect(autoCloseMs("pointer", true)).toBeNull();
    expect(autoCloseMs("task", true)).toBeNull();
    expect(autoCloseMs("short", false)).toBeNull();
  });

  it("names the panel's key only while focus stayed where it was; on the Agent page the answer is below", () => {
    expect(pointerStatus({ focusMoved: false, agentPage: false })).toBe(C.srInPanel);
    expect(pointerStatus({ focusMoved: true, agentPage: false })).toBe("The answer is in the Weft agent panel.");
    expect(pointerStatus({ focusMoved: true, agentPage: false })).not.toMatch(/Shift J/);
    expect(pointerStatus({ focusMoved: false, agentPage: true })).toBe(C.below);
  });

  it("the follow-up window opens the mic only where live words can tell that anyone spoke, and a phone names its mic", () => {
    expect(followWindowListens("local")).toBe(true);
    expect(followWindowListens("live")).toBe(true);
    // A recorded clip would be sent for transcription whether or not anyone spoke.
    expect(followWindowListens("record")).toBe(false);
    expect(followWindowListens("none")).toBe(false);
    expect(keepTalkingLine(false)).toBe("Double right-click to keep talking.");
    expect(keepTalkingLine(true)).toBe("Press the mic to keep talking.");
  });

  it("live words grow the field up to four 24 px lines", () => {
    expect(liveFieldHeight(10)).toBe(32);
    expect(liveFieldHeight(56)).toBe(56);
    expect(liveFieldHeight(400)).toBe(104);
  });
});

describe("one person's conversation", () => {
  const now = 1_800_000_000_000;
  const lena = chip("wrk_0001", "Lena Ortiz");
  const last: TurnChips = { chips: [lena], threadId: "thr_0123456789abcdef0123", runId: "run_0007", at: now, principal: "usr_dana" };

  it("\"show me that\" plays only the previous turn's chip, in that conversation, for that person, inside 10 minutes", () => {
    expect(deicticChips(last, { threadId: "thr_0123456789abcdef0123", at: now + 60_000, principal: "usr_dana" })).toEqual([lena]);
    // Thirty minutes later, a fresh conversation, another person, or no conversation: the words are a normal run.
    expect(deicticChips(last, { threadId: "thr_0123456789abcdef0123", at: now + CONVERSATION_IDLE_MS, principal: "usr_dana" })).toBeNull();
    expect(deicticChips(last, { threadId: "thr_fffffffffffffffffff0", at: now + 1_000, principal: "usr_dana" })).toBeNull();
    expect(deicticChips(last, { threadId: "thr_0123456789abcdef0123", at: now + 1_000, principal: "usr_vic" })).toBeNull();
    expect(deicticChips(last, { threadId: null, at: now + 1_000, principal: "usr_dana" })).toBeNull();
    expect(deicticChips(null, { threadId: "thr_0123456789abcdef0123", at: now, principal: "usr_dana" })).toBeNull();
  });

  it("each person's stored conversation is their own: a switch or a reload never adopts another person's thread", () => {
    const { m, s } = mem();
    expect(conversationKey("usr_dana")).toBe("weft.agent.thread.v1:usr_dana");
    writeConversation(() => s, { threadId: "thr_0123456789abcdef0123", title: "Dana's question", lastTurnAt: now }, "usr_dana");
    expect(readConversation(() => s, "usr_dana")).toMatchObject({ threadId: "thr_0123456789abcdef0123" });
    expect(readConversation(() => s, "usr_vic")).toBeNull();
    // An entry that names another person, wherever it is, is not adopted.
    m.set(conversationKey("usr_vic"), m.get(conversationKey("usr_dana"))!);
    expect(readConversation(() => s, "usr_vic")).toBeNull();
  });

  it("a run that settles in the active conversation stamps its last turn (a slow turn keeps the window open)", () => {
    const a = { threadId: "thr_0123456789abcdef0123", title: "t", lastTurnAt: now - 12 * 60_000 };
    expect(continuesConversation(a, now)).toBe(false);
    const touched = touchConversation(a, "thr_0123456789abcdef0123", now);
    expect(touched.lastTurnAt).toBe(now);
    expect(continuesConversation(touched, now + 1_000)).toBe(true);
    // A run of another thread (or none) leaves it as it was.
    expect(touchConversation(a, "thr_fffffffffffffffffff0", now)).toBe(a);
    expect(touchConversation({ ...a, threadId: null }, null, now).lastTurnAt).toBe(a.lastTurnAt);
  });

  it("a handoff's chain is followed to the run that holds the turn now (the tour's chart is in the chat run's feed)", () => {
    const aliases = new Map([["run_assist", "run_chat"]]);
    expect(resolveRunAlias(aliases, "run_assist")).toBe("run_chat");
    expect(resolveRunAlias(aliases, "run_chat")).toBe("run_chat");
    expect(resolveRunAlias(new Map([["a", "b"], ["b", "a"]]), "a")).toMatch(/^[ab]$/);
  });
});

describe("the panel's log and its task rows", () => {
  it("announces an answer whose finish is news; never a turn rebuilt after a reload, a short pointer answer, or with voice out on", () => {
    const base = { sawWorking: true, working: false, lead: "Payroll runs Friday, Oct 31.", source: "panel", shape: "long", voiceOn: false };
    expect(logLine(base)).toBe("Weft agent: Payroll runs Friday, Oct 31.");
    // Already over when the panel mounted: read out only when it is a turn of this session (a long answer just sent here).
    expect(logLine({ ...base, sawWorking: false, rebuilt: false })).toBe("Weft agent: Payroll runs Friday, Oct 31.");
    expect(logLine({ ...base, sawWorking: false, rebuilt: true })).toBeNull();
    expect(logLine({ ...base, sawWorking: false })).toBeNull();
    expect(logLine({ ...base, working: true })).toBeNull();
    expect(logLine({ ...base, source: "cursor", shape: "short" })).toBeNull();
    expect(logLine({ ...base, source: "cursor", shape: "long" })).toBe("Weft agent: Payroll runs Friday, Oct 31.");
    expect(logLine({ ...base, voiceOn: true })).toBeNull();
  });

  it("a task row reads Working, Waiting for your decision on N cards, Continuing..., Finished", () => {
    expect(taskStateLine({ status: "running", pending: 0 })).toBe("Working");
    expect(taskStateLine({ status: "queued", pending: 0, woken: true })).toBe("Continuing...");
    expect(taskStateLine({ status: "waiting", pending: 2 })).toBe("Waiting for your decision on 2 cards");
    expect(taskStateLine({ status: "waiting", pending: 1 })).toBe("Waiting for your decision on 1 card");
    expect(taskStateLine({ status: "done", pending: 0 })).toBe("Finished");
    expect(taskStateLine({ status: "done", state: "needs_reply", pending: 0 })).toBe("Needs your reply");
  });
});

describe("what used to happen on its own, gone (checked in the source, as a supplement)", () => {
  const assistant = srcOf("assist/assistant.tsx");
  it("the cursor plays a run's effects only as its show tier allows, and never a closing chip by itself", () => {
    // The one fenced list (run-core effectsToPlay, driven with a run's steps above) is what the cursor plays from.
    expect(assistant).toMatch(/for \(const p of effectsToPlay\(w\.steps, isTerminal\(w\.run\?\.status\), tier\)\)/);
    expect(assistant).not.toMatch(/playableEffects\(/);
    // The approval card is never ringed or opened when a run ends: the finish() autoplay and the on-page rings are gone.
    expect(assistant).not.toMatch(/mayShowNow|useOnPageCards|approval\.card/);
    // playChip runs only from a press: a chip button, "Show me that", a pick, or the panel through the bridge.
    const calls = [...assistant.matchAll(/playChip\(([^)]*)\)/g)].map((m) => m[1]!.trim());
    for (const c of calls) expect(c, c).toMatch(/^(?:c|chip|plan\.chip|chip: ClosingChip.*|plan\.chip, .*|c, panelNote\(key)$/);
  });

  it("no presenter starts on its own: scenes play from Show me what happened, or with assist.presentScenes on for a show request", () => {
    const starts = [...assistant.matchAll(/replay\(([^)]*)\)/g)].map((m) => m[1]!.trim());
    expect(assistant).toContain("if (presentScenes() && (tier === \"show\" || tier === \"walk\")) replay(res.runId, { live: true });");
    expect(starts.length).toBeGreaterThan(0);
    // Captions are spoken only during a replay.
    expect(assistant).toMatch(/voiceRef\.current && v\.replaying && v\.scene/);
  });

  it("Continue in Agent, Open in Agent, Watch quietly and the task pill are retired from the cursor", () => {
    for (const s of ["ASSIST_TID.continue", "ASSIST_TID.openInAgent", "taskPill", "taskQuiet", "readQuiet", "clipAnswer"]) expect(assistant, s).not.toMatch(new RegExp(`${s.replace(".", "\\.")}\\b`));
    // Their test ids are gone from the contract too (the Continues chip, assist-continues, is the new one).
    for (const k of ["continue", "openInAgent", "taskPill", "taskQuiet"]) expect(Object.keys(ASSIST_TID), k).not.toContain(k);
    expect(srcOf("assist/task-card.tsx")).not.toMatch(/taskQuiet|openInAgent|onQuiet/);
  });

  it("an automatic open never writes weft.agentOpen, and the panel is never read as page content", () => {
    expect(srcOf("app/shell/app-shell.tsx")).toMatch(/if \(prefLoaded && !onAgentPage && !agent\.autoOpen\)/);
    expect(srcOf("assist/dom.ts")).toMatch(/OWN = "[^"]*\[data-agent-panel\]/);
    const panel = srcOf("app/agent/agent-panel.tsx");
    expect(panel).toContain("data-agent-panel=\"\"");
    expect(panel).not.toMatch(/DictateButton|Ask about this page|threadId: null/);
  });
});

describe("wiring the pure rules above reach (checked in the source, as a supplement)", () => {
  const assistant = srcOf("assist/assistant.tsx");
  const panel = srcOf("app/agent/agent-panel.tsx");
  it("the ear has no fallback, and the follow-up window never records a clip", () => {
    expect(assistant).toMatch(/"local", \{ noSpeechMs: null, fallback: false \}\)/);
    expect(assistant).toMatch(/if \(!followWindowListens\(mode\)\) \{ setFollowUntil\("ended"\); return; \}/);
    expect(assistant).not.toMatch(/mode === "record"\) \{ me\?\.stop\(\)/);
  });
  it("the card's reply field stops the send when clicked or typed in; the panel's Escape cancels listening and its mic stops speech first", () => {
    expect(assistant).toMatch(/onPointerDown=\{\(\) => \{ if \(live\) onEdit\(\); \}\}/);
    // Escape is the whole aside's while listening (the mic and Send too), and the window's when focus is on the page body.
    expect(panel).toMatch(/const onListeningKey = \(e: React\.KeyboardEvent\) => \{\s*if \(e\.key !== "Escape" \|\| e\.nativeEvent\.isComposing \|\| !listening\.current\) return;\s*e\.preventDefault\(\); e\.stopPropagation\(\); cancelListening\(\);/);
    expect(panel).toMatch(/<aside [^>]*onKeyDown=\{onListeningKey\}/);
    expect(panel).toMatch(/window\.addEventListener\("keydown", on\);/);
    expect(panel).toMatch(/const startListening = \(opts: \{ window\?: boolean \} = \{\}\) => \{\s*const draft = draftTurn\(text\);\s*assist\.stopSpeech\(\);/);
    expect(panel).toMatch(/if \(lastWorkingRef\.current\) \{ setText\(t\); return; \}/);
  });
  it("a request that cannot be built says the spec's run-failed line, and the dialogue has no timed close", () => {
    expect(assistant).toContain("throw new Error(C.runFailed)");
    expect(assistant).not.toContain("ASSIST_COPY.error");
    // Agent mode: the card carries the summary and Open in panel, so it stays until the person
    // dismisses it (Escape, its X, a press outside); no timer closes it.
    expect(assistant).not.toMatch(/autoCloseMs\(/);
    expect(assistant).not.toMatch(/\}, ms\);/);
  });
});

describe("the panel as it renders", () => {
  it("an empty conversation: the start copy, the follow-up composer and the new conversation button", async () => {
    const { AgentProvider } = await import("../src/components/app/agent-context");
    const { AgentPanel } = await import("../src/components/app/agent/agent-panel");
    const html = renderToStaticMarkup(<AgentProvider><AgentPanel id="agent-panel" /></AgentProvider>);
    expect(html).toContain(C.emptyBody);
    expect(html).toContain(`placeholder="${C.placeholder}"`);
    expect(html).toContain(`aria-label="${C.newConversation}"`);
    expect(html).toContain(`data-testid="${TID.agentComposer}"`);
    expect(html).toContain('role="log"');
    // No conversation yet: no Open on the Agent page.
    expect(html).not.toContain('data-testid="agent-open-page"');
  });
});
