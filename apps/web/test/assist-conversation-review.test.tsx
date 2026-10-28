// The conversation's second review on the client (the conversation spec, sections 2, 4, 6, 8 and 10): the spoken lead
// sentence keeps a sentence whole across a colon and a "p.m."; the shape at the pointer reads the answer as the person
// reads it (no result ids), so client and server agree; a typed draft is kept when the mic starts; run errors read in
// the spec's words; a panel question in flight through a "Viewing as" switch lands nowhere; a spoken panel handoff is
// voiced; a show request asked in the overlay shows its answer at the pointer; and focus never falls to the page body
// or behind the modal overlay. Pure rules first, then the wiring in the source.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { answerForThread } from "../../../packages/contracts/src/ext/agent-page";
import { answerShape, SHORT_ANSWER } from "../../../packages/contracts/src/ext/assist";
import {
  cursorShape, DOCK_MIN_PX, draftTurn, leadSentence, panelOverlays, runErrorLine, spokenLine, type ShapeTrace,
} from "../src/components/assist/conversation-core";
import { CONVERSATION_COPY as C } from "../src/components/assist/copy";

const srcOf = (rel: string) => readFileSync(fileURLToPath(new URL(`../src/components/${rel}`, import.meta.url)), "utf8").replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
const between = (s: string, from: string, to: string) => s.slice(s.indexOf(from), s.indexOf(to, s.indexOf(from)));

describe("the spoken lead sentence", () => {
  it("a colon mid sentence is part of it: the negation before it is kept", () => {
    const answer = "None of these people has a pending raise: Lena Ortiz, Sam Lee and Ana Ruiz. Their last raises were in March.\n\nThe next review is in January, and each manager has the list.";
    expect(leadSentence(answer)).toBe("None of these people has a pending raise: Lena Ortiz, Sam Lee and Ana Ruiz.");
    // Spoken, the dialogue's summary: the answer's opening passage, the negation and its colon kept.
    expect(spokenLine({ shape: "long", summary: answer, tainted: false, cards: 0 })).toBe("None of these people has a pending raise: Lena Ortiz, Sam Lee and Ana Ruiz. Their last raises were in March.");
  });
  it("a.m., p.m. and U.S. end no sentence", () => {
    expect(leadSentence("Payroll closes at 5 p.m. on Thursday for everyone in the New York office. The bank pays Friday.")).toBe("Payroll closes at 5 p.m. on Thursday for everyone in the New York office.");
    expect(leadSentence("The deposit is due by 9 a.m. tomorrow for every state. Then the filing.")).toBe("The deposit is due by 9 a.m. tomorrow for every state.");
    expect(leadSentence("Every U.S. employee is paid on Friday this period. Contractors are paid Monday.")).toBe("Every U.S. employee is paid on Friday this period.");
  });
  it("a list's intro is skipped, whether it ends its line or its sentence", () => {
    expect(leadSentence("Three people need review:\n- Lena Ortiz\n- Sam Lee\nEach has a raise that is over the band.")).toBe("Each has a raise that is over the band.");
    expect(leadSentence("Done. Here is what I found:\n- Lena Ortiz [res_0001]\nBoth need a manager's approval before Friday.")).toBe("Both need a manager's approval before Friday.");
    // A short sentence before a list intro, then the intro on the same line: neither is the lead.
    expect(leadSentence("Yes. These are the ones:\n- a\n- b")).toBeNull();
  });
  it("is chosen from the answer as the person reads it: a parenthetical cite is never read out", () => {
    expect(spokenLine({ shape: "short", summary: "Lena Ortiz earns $82,000 a year. Her next raise is due in March. (res_0041)", tainted: false, cards: 0 }))
      .toBe("Lena Ortiz earns $82,000 a year. Her next raise is due in March.");
    expect(leadSentence("Lena Ortiz earns $82,000 a year (res_0041). Her next raise is due in March.\n- a")).toBe("Lena Ortiz earns $82,000 a year.");
  });
});

describe("the shape at the pointer agrees with the server's", () => {
  const trace = (summary: string, extra: Partial<ShapeTrace> = {}): ShapeTrace => {
    // The server's shape (apps/api agent.ts): answerShape on answerForThread(summary), no measure.
    const server = answerShape({ lane: "assist", tainted: false, cards: 0, chips: extra.closing?.chips.length ?? 0, choose: extra.closing?.choose ?? null, answer: answerForThread(summary) });
    return { shape: server, run: { summary, tainted: false }, cards: [], closing: null, ...extra };
  };
  const twoLines = () => SHORT_ANSWER.maxHeightPx;
  it("a cite after the last full stop is no third sentence on either side", () => {
    const t = trace("Lena Ortiz earns $82,000 a year. Her next raise is due in March. (res_0041)");
    expect(t.shape).toBe("short");
    expect(cursorShape(t, twoLines)).toBe("short");
    const bracket = trace("The October 30 payroll has 48 paychecks. Four need review. [res_0019]");
    expect([bracket.shape, cursorShape(bracket, twoLines)]).toEqual(["short", "short"]);
  });
  it("the measure is of the text the person reads, and still has the final say", () => {
    const seen: string[] = [];
    const t = trace("Payroll runs Friday, Oct 31. (results res_0001, res_0002)");
    expect(cursorShape(t, (text) => { seen.push(text); return 22; })).toBe("short");
    expect(seen).toEqual(["Payroll runs Friday, Oct 31."]);
    expect(cursorShape(t, () => SHORT_ANSWER.maxHeightPx + 1)).toBe("long");
  });
  it("the server's long is never made short", () => {
    const t = trace("One. Two. Three sentences here.");
    expect(t.shape).toBe("long");
    expect(cursorShape(t, () => 0)).toBe("long");
    expect(cursorShape({ ...trace("Short."), shape: undefined }, () => 0)).toBe("long");
  });
  it("the cursor shapes through the shared rule", () => {
    const assistant = srcOf("assist/assistant.tsx");
    expect(between(assistant, "const shapeOf = ", "// ---- the opt-in")).toContain("return cursorShape(t, (text) => measureAnswer(text, width));");
    expect(assistant).not.toMatch(/answer: t\.run\.summary/);
  });
});

describe("a typed draft when the mic starts", () => {
  it("keeps the draft, puts the live words after it, and holds the end of the turn for Enter", () => {
    const d = draftTurn("  how many people in NY ");
    expect(d.holds).toBe(true);
    expect(d.text("and in Boston")).toBe("how many people in NY and in Boston");
    expect(d.text("")).toBe("how many people in NY");
    const none = draftTurn("");
    expect(none.holds).toBe(false);
    expect(none.text("where is the audit log")).toBe("where is the audit log");
  });
  it("the panel composer and the cursor's fields pass what they hold when listening starts", () => {
    const panel = srcOf("app/agent/agent-panel.tsx");
    const listen = between(panel, "const startListening = (opts: { window?: boolean } = {}) => {", "const editLive = ");
    expect(listen).toContain("const draft = draftTurn(text);");
    expect(listen).toMatch(/onPartial: \(t, tl\) => \{ if \(!mine\(\)\) return; if \(t\) spoke\(\); if \(!typed\.current\) \{ setText\(draft\.text\(t\)\);/);
    expect(listen.indexOf("if (draft.holds)")).toBeLessThan(listen.indexOf("void assist.ask(t"));
    const assistant = srcOf("assist/assistant.tsx");
    const cursor = between(assistant, "const startListening = (draft: string = textRef.current, kind: VoiceKind = \"turn\") => {", "const editLive = ");
    expect(cursor).toContain("const typed = draftTurn(draft);");
    expect(cursor).toMatch(/setText\(typed\.text\(t\)\); setTail\(tl \?\? ""\)/);
    expect(cursor.indexOf("if (typed.holds && kind === \"turn\")")).toBeLessThan(cursor.indexOf("void ask(typed.text(t)"));
    // A composer opened by a double right-click starts empty, whatever the last one held.
    expect(assistant).toContain('if (opts.listen) startListening("", opts.listen);');
  });
});

describe("run errors read in the spec's words", () => {
  it("a failed POST says Something went wrong, except for a reason the person can act on", () => {
    expect(runErrorLine(new TypeError("Failed to fetch"))).toBe(C.runFailed);
    expect(runErrorLine({ tag: "INTERNAL", status: 500 })).toBe(C.runFailed);
    expect(runErrorLine({ tag: "RATE_LIMITED", status: 429 })).toBe(C.runBusy);
    expect(runErrorLine({ status: 429 })).toBe(C.runBusy);
    expect(runErrorLine({ tag: "BUDGET_EXCEEDED", status: 402 })).toBe(C.runBudget);
    expect(runErrorLine(null)).toBe(C.runFailed);
    for (const l of [C.runBusy, C.runBudget]) expect(l).not.toMatch(new RegExp(`[_:${String.fromCharCode(0x2013, 0x2014)}]`));
  });
  it("the card and the panel's row show the line, with the error's own text only in the tooltip", () => {
    const assistant = srcOf("assist/assistant.tsx");
    expect(assistant).not.toMatch(/exchange\.error : C\.runFailed/);
    expect(assistant).toContain('title={view === "error" ? exchange.error ?? undefined : undefined}>{view === "error" ? exchange.errorLine ?? C.runFailed : C.runFailed}</span>');
    expect(assistant).not.toMatch(/pushError\(errorText\(/);
    expect(assistant.match(/pushError\(runErrorLine\(e2?\), q, errorText\(e2?\)\)/g)).toHaveLength(3);
    const panel = srcOf("app/agent/agent-panel.tsx");
    // The panel's row is a quiet note (turn.tsx TurnNote) with the error's own text in its tooltip.
    expect(panel).toContain('<TurnNote key={m.id} kind="error" text={m.text ?? ""} title={m.detail}');
    expect(srcOf("app/agent-context.tsx")).toMatch(/pushError = useCallback\(\(text: string, retry\?: string, detail\?: string\)/);
  });
});

describe("a panel question in flight through a Viewing as switch", () => {
  const assistant = srcOf("assist/assistant.tsx");
  const askPanel = between(assistant, "const askPanel = async", "const answerAtPointer = ");
  it("checks the person and the signal after every await, before anything lands in the thread, and cancels the run", () => {
    expect(askPanel).toContain("const who = getPrincipal();");
    expect(askPanel).toContain("const gone = () => signal.aborted || getPrincipal() !== who;");
    // After the accept (and its retry), before addRun: the accepted run is cancelled.
    const accepted = askPanel.indexOf("if (gone()) { drop(runId); return; }");
    expect(accepted).toBeGreaterThan(askPanel.lastIndexOf('await client.post("/v1/agent/runs"'));
    expect(accepted).toBeLessThan(askPanel.indexOf("agentRef.current.addRun("));
    expect(askPanel).toMatch(/const drop = \(runId: string\) => \{ void client\.post\("\/v1\/agent\/runs\/:id\/cancel", \{ params: \{ id: runId \} \}\)/);
    // A failed POST for the previous person writes no error row into the new person's thread.
    expect(askPanel).toMatch(/catch \(e\) \{\s*if \(gone\(\)\) return;/);
    expect(askPanel).toMatch(/if \(!gone\(\)\) agentRef\.current\.pushError\(runErrorLine\(e2\)/);
  });
  it("the handoff loop re-checks after each wait and each read, before replaceRun and announceFiled", () => {
    const loop = between(askPanel, 'if (t.run.terminalReason === "HANDED_OFF")', "rememberChips(t, runThread);");
    expect(loop).toMatch(/await new Promise\(\(r\) => setTimeout\(r, 300\)\);\s*if \(gone\(\)\) return;\s*tr = \(await readTrace\(runId\)\) \?\? tr;\s*if \(gone\(\)\) return;/);
    expect(loop.lastIndexOf("if (gone()) return;")).toBeLessThan(loop.indexOf("replaceRun("));
    expect(askPanel).toMatch(/const stop = watchRun\(runId, \(w\) => \{\s*if \(gone\(\)\) return;/);
  });
});

describe("a spoken panel question that hands off", () => {
  it("says it is working on it in the panel, and the lead sentence once the chat run is done", () => {
    const assistant = srcOf("assist/assistant.tsx");
    const askPanel = between(assistant, "const askPanel = async", "const answerAtPointer = ");
    const loop = between(askPanel, 'if (t.run.terminalReason === "HANDED_OFF")', "rememberChips(t, runThread);");
    expect(loop).toContain("if (voiceRef.current) void say(C.working);");
    expect(loop).toContain("announceFiled(tr.handoff.to, { pointer: false, lead: true });");
    const filed = between(assistant, "const announceFiled = ", "const toPanel = ");
    expect(filed).toMatch(/if \(status === "done" && opts\.lead\) \{\s*if \(!voiceRef\.current \|\| document\.visibilityState !== "visible"\) return;/);
    expect(filed).toContain('void say(turnVoiceLine(t, "long", onAgentPage()));');
  });
});

describe("below the docked width the panel is a modal overlay", () => {
  it("overlays only when open, under 1280 px, and never on the Agent page", () => {
    expect(panelOverlays({ width: DOCK_MIN_PX - 1, open: true, agentPage: false })).toBe(true);
    expect(panelOverlays({ width: DOCK_MIN_PX, open: true, agentPage: false })).toBe(false);
    expect(panelOverlays({ width: 800, open: false, agentPage: false })).toBe(false);
    expect(panelOverlays({ width: 800, open: true, agentPage: true })).toBe(false);
  });
  it("a task or handoff moves focus into the overlay, and the card never sends it back behind the backdrop", () => {
    const assistant = srcOf("assist/assistant.tsx");
    // Below the docked width the panel does not open on its own: focus moves into it only when it is already open as the
    // overlay. At the desk it stays as the person has it while the pill works, and an open one follows the turn; the
    // pill flies into it once the turn settles (Nitish 2026-10-27), docked, never as an overlay.
    const toPanel = between(assistant, "const toPanel = ", "const watchAssist = ");
    expect(toPanel).toContain("if (deskNow()) { if (onAgentPage() || a.open) a.requestFocus(runId, false); }\n    else a.requestFocus(runId, a.open && !onAgentPage() && window.innerWidth < DOCK_MIN_PX);");
    expect(toPanel).not.toContain("setOpen(");
    expect(assistant).toContain("const deskNow = () => !sheetRef.current && (onAgentPage() || window.innerWidth >= DOCK_MIN_PX);");
    const close = between(assistant, "const closeAll = useCallback(", "const leaveAgentMode = ");
    const overlay = close.indexOf("if (panelOverlays({ width: window.innerWidth, open: agentRef.current.open");
    expect(overlay).toBeGreaterThan(close.indexOf("if (!restore || !focusIsOurs()) return;"));
    expect(overlay).toBeLessThan(close.indexOf("back.focus({ preventScroll: true })"));
    expect(close).toContain("panelComposer()?.focus({ preventScroll: true }); return;");
  });
  it("a show request asked in the overlay shows its answer at the pointer once its effects closed the panel", () => {
    const assistant = srcOf("assist/assistant.tsx");
    expect(assistant).toContain("if (clearOverlay()) onCleared?.();");
    const askPanel = between(assistant, "const askPanel = async", "const answerAtPointer = ");
    expect(askPanel).toContain("play(runId, w, tier, env(signal, reg, note), note, () => { cleared = true; });");
    expect(askPanel).toMatch(/void queue\.current\.then\(\(\) => \{ if \(cleared && !gone\(\)\) shownAt = answerAtPointer\(/);
    // A note an effect leaves after the overlay closed is on the card too.
    expect(askPanel).toMatch(/if \(shownAt !== null && shownAt === seq\.current\) addNote\(t\);/);
    const at = between(assistant, "const answerAtPointer = ", "// ---- \"Show me what happened\"");
    expect(at).toMatch(/if \(phaseRef\.current !== "idle" \|\| live\.current\.walk\) return null;/);
    expect(at).toMatch(/assistId: x\.runId, assist: x\.watch,[^\n]*shape: x\.shape, pick: null/);
  });
});

describe("focus never falls to the page body", () => {
  const assistant = srcOf("assist/assistant.tsx");
  it("when the Working block goes (Stop, or the answer arrived), focus moves to the reply field or the card", () => {
    const fx = between(assistant, "const viewSeen = useRef(view);", "useEffect(() => {\n    const ms = phase");
    expect(fx).toMatch(/if \(was !== "working" \|\| view === "working" \|\| phase !== "card"\) return;/);
    expect(fx).toMatch(/if \(a && a !== document\.body\) return;/);
    expect(fx).toContain("(card?.querySelector<HTMLElement>(`[data-testid=\"${ASSIST_TID.reply}\"]`) ?? card)?.focus({ preventScroll: true });");
  });
  it("the About chip's X leaves focus in the field, Read aloud keeps it where it is; Show me that restores it", () => {
    expect(assistant).toContain("onClick={() => { onClearAbout(); toField(); }}");
    // The card's speech stop is Read aloud itself (a Stop square while Weft speaks): it stays, so focus stays on it. The
    // follow-up field's Stop talking, a button that removed itself, is gone (option B card, Nitish 2026-10-27).
    expect(assistant).not.toContain("onStopTalking");
    expect(between(assistant, "export function CardActions(", "export function ReplyRow(")).toContain("{reading ? <Square /> : <Volume2 />}");
    // "Show me that" with one chip plays it after closing the card with focus restored. The card's own action row has
    // at most one Show me chip (chipsFor gives the cursor one); choices stay the panel's buttons.
    expect(assistant).toContain("if (plan.kind === \"play\") { closeAll(true); playChip(plan.chip); return; }");
    expect(assistant).not.toContain("closeAll(false); playChip(");
    expect(assistant.match(/data-testid=\{ASSIST_TID\.chip\}/g)).toHaveLength(1);
    expect(assistant).not.toContain("data-testid={ASSIST_TID.choice}");
  });
});

describe("live caption lines only while someone uses voice", () => {
  it("the composer, the reply row and the panel all render CaptionsLine only when voice is not idle", () => {
    const assistant = srcOf("assist/assistant.tsx");
    expect(assistant.match(/<CaptionsLine /g)).toHaveLength(3);
    expect(assistant.match(/\{voice !== "idle" \? <CaptionsLine mode=\{micMode\} className="px-1" \/> : null\}/g)).toHaveLength(2);
    // Hands-free's caption (option B) is drawn only while it hears, so its line needs no check of its own.
    expect(assistant).toContain('const pill = hearing && !edited && !sheet;');
    expect(assistant.match(/<CaptionsLine mode=\{micMode\} \/>/g)).toHaveLength(1);
  });
});
