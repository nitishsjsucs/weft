// The conversation's review fixes on the client (the conversation spec, screens 2, 3, 5, 7, 8 and 10): a spoken stop
// in the panel stops only a turn that works and never a task waiting on approval, and "never mind" in the keep
// listening window asks nothing; the words a mic shows by voice in mode (a recorded clip has no pause to end it);
// the voice and the pointer say "below" on the Agent page; a focus request is used once; a "Show me" chip pressed in
// the panel notes on its own turn; a run that failed or was stopped reads in the card's words with Retry; the reply
// row shows voice errors; Approved and Denied are announced; Ctrl or Cmd Shift J lands on the newest answer; the
// overlay is a modal dialog Escape closes; buttons that remove themselves leave focus in the field; the phone replay
// folds; viewing a conversation is not a turn in it. Pure rules first, then renders, then the wiring in the source.
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import type { ApprovalCardW3 } from "@weft/contracts";
import { ASSIST_TID, CONVERSATION_TID } from "../../../packages/contracts/src/ext/assist";
import {
  endedRow, filedNotice, focusToPlay, listenCopy, panelHotkeyTarget, pointerLine, readsStopWord, spokenLine, spokenStopPlan, turnVoiceLine,
} from "../src/components/assist/conversation-core";
import { ASSIST_COPY, CONVERSATION_COPY as C } from "../src/components/assist/copy";

vi.mock("next/navigation", () => ({
  usePathname: () => "/app/payroll",
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));

const srcOf = (rel: string) => readFileSync(fileURLToPath(new URL(`../src/components/${rel}`, import.meta.url)), "utf8").replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");

describe("a spoken stop in the panel", () => {
  it("stops the last turn only while it works and is not a task; a waiting task, a finished turn or a task is left alone", () => {
    expect(spokenStopPlan({ text: "stop", working: true, task: false })).toBe("stop");
    expect(spokenStopPlan({ text: "Never mind.", working: true, task: false })).toBe("stop");
    // A task waiting on 2 approval cards is not working: "never mind" or "cancel that" is dropped, never a cancel.
    for (const t of ["never mind", "cancel that", "stop", "okay stop"]) expect(spokenStopPlan({ text: t, working: false, task: true }), t).toBe("drop");
    // A task that works has its own Stop task: voice never stops it either.
    expect(spokenStopPlan({ text: "stop", working: true, task: true })).toBe("drop");
    // A turn that is over: nothing to stop, and the words are not a question.
    expect(spokenStopPlan({ text: "cancel", working: false, task: false })).toBe("drop");
    // Anything else is not a stop word.
    expect(spokenStopPlan({ text: "stop the payroll", working: true, task: false })).toBeNull();
    expect(spokenStopPlan({ text: "how do I cancel a pay run", working: false, task: false })).toBeNull();
  });

  it("the panel reads the stop word before it holds the words of a working turn, and the shared ask never cancels by voice", () => {
    const panel = srcOf("app/agent/agent-panel.tsx");
    const final = panel.slice(panel.indexOf("onFinal: (t) => {"), panel.indexOf("onError: (m) =>"));
    expect(final.indexOf("spokenStopPlan(")).toBeGreaterThan(0);
    expect(final.indexOf("spokenStopPlan(")).toBeLessThan(final.indexOf("if (lastWorkingRef.current)"));
    expect(final).toMatch(/if \(plan === "stop" && s\.lastRun\) stopLast\(s\.lastRun\)/);
    expect(panel).toMatch(/stopRef\.current = \{ lastRun, lastWorking, task: !!lastItem\?\.task \};/);
    const assistant = srcOf("assist/assistant.tsx");
    const askPanel = assistant.slice(assistant.indexOf("const askPanel = async"), assistant.indexOf("// ---- \"Show me what happened\""));
    expect(askPanel).toMatch(/if \(readsStopWord\(q\) && opts\.spoken\) return;/);
    // Its one cancel is for a run accepted after the turn was gone (another person viewing, a newer turn), never by voice.
    expect(askPanel.match(/\/cancel/g)).toHaveLength(1);
    expect(askPanel).toMatch(/const drop = \(runId: string\) => \{ void client\.post\("\/v1\/agent\/runs\/:id\/cancel"/);
    expect(askPanel.match(/\bdrop\(/g)).toHaveLength(1);
    expect(askPanel).toContain("if (gone()) { drop(runId); return; }");
  });

  it("at the pointer, a spoken stop with no turn working asks nothing, and the keep listening window closes on it", () => {
    const assistant = srcOf("assist/assistant.tsx");
    const ask = assistant.slice(assistant.indexOf("const ask = async"), assistant.indexOf("const stopTurn = () =>"));
    expect(ask.indexOf("readsStopWord(q)")).toBeGreaterThan(0);
    expect(ask.indexOf("readsStopWord(q)")).toBeLessThan(ask.indexOf('client.post("/v1/agent/runs"'));
    const follow = assistant.slice(assistant.indexOf("const openFollowWindow"), assistant.indexOf("const finish = (exId"));
    expect(follow).toMatch(/if \(readsStopWord\(t\)\) \{ setText\(""\); setFollowUntil\("ended"\); return; \}/);
    expect(readsStopWord("never mind")).toBe(true);
  });
});

describe("the words while the mic listens", () => {
  it("live words wait for the person (a pause never sends) and can be clicked; a recorded clip says to press Send", () => {
    expect(listenCopy("local")).toEqual({ placeholder: C.speakNow, hint: C.finishHint });
    expect(listenCopy("live")).toEqual({ placeholder: C.speakNow, hint: C.finishHint });
    expect(listenCopy("record")).toEqual({ placeholder: ASSIST_COPY.listening, hint: C.recordHint });
    expect(C.recordHint).toBe("Press Send when you finish. Esc to cancel.");
    expect(C.recordHint).not.toMatch(/pause/i);
  });
  it("the composer, the reply row and the panel all choose their words by mode, and the panel's Send ends a clip", () => {
    const assistant = srcOf("assist/assistant.tsx");
    const panel = srcOf("app/agent/agent-panel.tsx");
    expect(assistant).not.toMatch(/C\.speakNow|C\.finishHint/);
    expect(panel).not.toMatch(/C\.finishHint/);
    // Nothing that writes words for the person ends on a pause (Nitish, 2026-10-27): every listening waits for them.
    expect(C.speakNow).toBe("Speak now.");
    expect(C.finishHint).not.toMatch(/pause to send/i);
    expect(assistant).toContain('kind === "hands-free" ? HANDS_FREE_LISTEN : kind === "hold" ? HOLD_LISTEN : UNTIL_SENT_LISTEN');
    // The mic's own turn waits for the person; the follow-up window (Keep listening) never ends on a pause either.
    const sent = "}, opts.window ? browserVoiceInMode() : undefined, opts.window ? { ...FOLLOW_WINDOW_LISTEN, pauseEnds: false, quietStopMs: UNTIL_SENT_LISTEN.quietStopMs } : UNTIL_SENT_LISTEN);";
    expect(panel).toContain(sent);
    expect(panel).toMatch(/if \(!asked\.current\) \{ setText\(draft\.text\(t\)\)/);
    expect(srcOf("app/agent-page/agent-page.tsx")).toContain(sent);
    expect(assistant.match(/listenCopy\(micMode\)/g)).toHaveLength(2);
    expect(panel).toMatch(/listenCopy\(micMode\)\.hint/);
    // The panel's Send (composer.tsx SendStopButton), Enter and the mic end the turn and send what was heard.
    expect(panel).toContain("onSend={() => { if (listening.current) { sendHeard(); return; } send(); }}");
    expect(panel).toContain("const sendHeard = () => { if (!listening.current) return; typed.current = false; asked.current = true; listening.current.stop(); };");
  });
});

describe("on the Agent page, below", () => {
  const trace = (summary: string, extra: object = {}) => ({ run: { summary, tainted: false }, ...extra });
  it("voice says the summary there too, and filed changes are below, where the page shows them", () => {
    // Agent mode: spoken answers read the dialogue's summary (no "the rest is below" after it).
    expect(spokenLine({ shape: "long", summary: "Three paychecks need review on this run. Lena Ortiz has a raise.\n- a", tainted: false, cards: 0, agentPage: true })).toBe("Three paychecks need review on this run. Lena Ortiz has a raise.");
    expect(spokenLine({ shape: "long", summary: "", tainted: false, cards: 0, agentPage: true })).toBeNull();
    expect(spokenLine({ shape: "long", summary: "x", tainted: true, cards: 0, agentPage: true })).toBe(C.untrustedVoiceBelow);
    expect(spokenLine({ shape: "long", summary: "x", tainted: false, cards: 2, agentPage: true })).toBe(C.filedManyBelow(2));
    expect(turnVoiceLine(trace("Done.", { cardsFiled: ["prp_1"] }), "long", true)).toBe(C.filedOneBelow);
    expect(filedNotice(1, true)).toEqual({ voice: C.filedOneBelow, pointer: "1 change waits for your decision below." });
    expect(filedNotice(3, true)!.pointer).toBe("3 changes wait for your decision below.");
    expect(pointerLine({ cards: 2, placement: "panel", agentPage: true })).toBe("2 changes wait for your decision below.");
    // Elsewhere, the panel as before.
    expect(filedNotice(1)).toEqual({ voice: C.filedOne, pointer: C.waits(1) });
    expect(spokenLine({ shape: "long", summary: "", tainted: false, cards: 1 })).toBe(C.filedOne);
    for (const l of [C.untrustedVoiceBelow, C.filedOneBelow, C.filedManyBelow(4)]) expect(l).not.toMatch(new RegExp(`panel|[${String.fromCharCode(0x2013, 0x2014)}]`));
    // A tainted answer is never read, here or in the panel, and voice says only that, never where it is.
    expect(C.untrustedVoice).toBe("This answer read untrusted text, so I won't read it aloud.");
    expect(C.untrustedVoiceBelow).toBe(C.untrustedVoice);
    for (const l of [C.untrustedVoice, C.untrustedVoiceBelow]) expect(l).not.toMatch(/panel|below|marked/);
  });
  it("the cursor passes the page to the voice line and the filed notice", () => {
    const assistant = srcOf("assist/assistant.tsx");
    expect(assistant).toContain("const line = turnVoiceLine(heard, shape, onAgentPage());");
    expect(assistant).toContain("const notice = filedNotice(n, onAgentPage());");
  });
});

describe("a focus request is used once", () => {
  it("one that a view acted on is not played again by a later mount", () => {
    const used = new Set<number>();
    const f = { runId: "run_1", focus: true, n: 7 };
    expect(focusToPlay(f, used)).toBe(f);
    used.add(7);
    expect(focusToPlay(f, used)).toBeNull();
    expect(focusToPlay({ ...f, n: 8 }, used)).toEqual({ ...f, n: 8 });
    expect(focusToPlay(null, used)).toBeNull();
  });
  it("the panel and the Agent page both check and mark it; requests are numbered for the page's life", () => {
    const panel = srcOf("app/agent/agent-panel.tsx");
    const page = srcOf("app/agent-page/agent-page.tsx");
    const ctx = srcOf("app/agent-context.tsx");
    for (const s of [panel, page]) {
      expect(s).toMatch(/const f = focusToPlay\(agent\.focusTurn, agent\.usedFocus\);/);
      expect(s).toMatch(/agent\.markFocusUsed\(f\.n\)/);
    }
    expect(ctx).toMatch(/setFocusTurn\(\{ runId, focus, n: \+\+focusN \}\)/);
  });
});

describe("viewing a conversation is not a turn in it", () => {
  it("adoptThread leaves the 10 minute window shut; a question or a settled run opens it", () => {
    const ctx = srcOf("app/agent-context.tsx");
    const adopt = ctx.slice(ctx.indexOf("const adoptThread = useCallback"), ctx.indexOf("const beginTurn = useCallback"));
    expect(adopt).toMatch(/setActiveNow\(\{ threadId: id, title: title \? conversationTitleOf\(title\) : "", lastTurnAt: null \}\);/);
    expect(adopt).not.toContain("Date.now()");
  });
});

describe("a chip pressed in the panel notes on its own turn", () => {
  it("the panel's chips pass their turn, and the owner writes the note there", () => {
    const feed = srcOf("app/agent/run-feed.tsx");
    const panel = srcOf("app/agent/agent-panel.tsx");
    const assistant = srcOf("assist/assistant.tsx");
    expect(feed).toContain("assist.playChip(c, runId)");
    expect(feed).toContain("assist.playPlace(place, runId)");
    expect(panel).toContain("assist.playChip(c, pickNotes(m.id))");
    expect(panel).toContain("<TurnNotes noteKey={pickNotes(m.id)} />");
    expect(assistant).toMatch(/const panelNote = \(key: string \| undefined\) => \(key \? \(t: string\) => addPanelNote\(key, t\) : addNote\);/);
    expect(assistant).toMatch(/playChip: \(c, key\) => playChip\(c, panelNote\(key\)\), playPlace: \(pl, key\) => playPlace\(pl, panelNote\(key\)\)/);
  });
});

describe("a conversation run that ended without an answer", () => {
  it("failed, refused and expired read as the card's run failed line with Retry; cancelled as Stopped", async () => {
    expect(endedRow("failed")).toBe("failed");
    expect(endedRow("refused")).toBe("failed");
    expect(endedRow("expired")).toBe("failed");
    expect(endedRow("cancelled")).toBe("stopped");
    for (const s of ["done", "waiting", "running", "queued", undefined, "escalated"]) expect(endedRow(s), String(s)).toBeNull();
    const { EndedRow } = await import("../src/components/app/agent/run-feed");
    const failed = renderToStaticMarkup(<EndedRow ended="failed" reason="MODEL_ERROR" onRetry={() => undefined} />);
    expect(failed).toContain('role="alert"');
    expect(failed).toContain(C.runFailed);
    expect(failed).toContain(`data-testid="${CONVERSATION_TID.retry}"`);
    expect(failed).not.toMatch(/>failed|MODEL_ERROR</);
    const stopped = renderToStaticMarkup(<EndedRow ended="stopped" reason="USER_CANCELLED" onRetry={null} />);
    expect(stopped).toContain(C.stopped);
    expect(stopped).not.toContain("USER_CANCELLED");
  });
  it("the panel passes the turn's question for Retry, and its Stop says when the cancel did not go through", () => {
    const panel = srcOf("app/agent/agent-panel.tsx");
    expect(panel).toContain("question={t.user?.text}");
    expect(panel).toMatch(/\.catch\(\(\) => setStopFailed\(true\)\)/);
    expect(panel).toMatch(/\{stopFailed \? <p role="alert" data-testid=\{ASSIST_TID\.stopFailed\}[^>]*>\{ASSIST_COPY\.stopFailed\}<\/p> : null\}/);
    expect(panel).not.toContain(".catch(() => undefined)}");
  });
});

describe("the reply row on a short answer", () => {
  it("has the voice note's status region, the transcribing line, and the listening hint", async () => {
    const { ReplyRow } = await import("../src/components/assist/assistant");
    const props = {
      sheet: false, touch: false, text: "", setText: () => undefined, tail: "", voiceNote: { text: "No speech was heard. Try again, or type.", n: 1 }, follow: null, now: 0,
      edited: false, onEdit: () => undefined, onSend: () => undefined, onMic: () => undefined, onStopListening: () => undefined,
    };
    const idle = renderToStaticMarkup(<ReplyRow {...props} voice="idle" />);
    expect(idle).toMatch(new RegExp(`<p role="status" data-testid="${ASSIST_TID.voiceNote}"`));
    const writing = renderToStaticMarkup(<ReplyRow {...props} voice="transcribing" />);
    expect(writing).toContain(ASSIST_COPY.transcribing);
    const hearing = renderToStaticMarkup(<ReplyRow {...props} voice="listening" />);
    // Server rendered, no voice in mode is known yet: the live words' hint.
    expect(hearing).toContain(C.finishHint);
    expect(renderToStaticMarkup(<ReplyRow {...props} voice="listening" edited text="Where is" />)).toContain(C.editHint);
    // Listening, the row's buttons are the listening pill (Cancel, the bars, the time, Send), and the hint is for screen readers.
    expect(hearing).toContain(`data-testid="${ASSIST_TID.listenPill}"`);
    expect(hearing).toContain(`<p id="assist-reply-keys" class="sr-only">${C.finishHint}</p>`);
    expect(hearing).not.toContain(`data-testid="${ASSIST_TID.mic}"`);
  });
  it("the cursor passes its voice note to the reply row", () => {
    expect(srcOf("assist/assistant.tsx")).toMatch(/<ReplyRow [^]*?voiceNote=\{voiceNote\}/);
  });
});

describe("Approved and Denied are announced", () => {
  const card: ApprovalCardW3 = { proposalId: "prp_0012", headline: "Approve Lena Brooks's meal expense", risk: "R2", moneyCents: 4_210, routineName: null, subjectName: "Lena Brooks", approverName: "Dana Whitfield", fields: [], status: "pending" };
  it("the outcome's status region is there before the decision, and the card can hold focus after its buttons go", async () => {
    const { ApprovalCard } = await import("../src/components/app/agent/approval-card");
    const pending = renderToStaticMarkup(<ApprovalCard card={card} />);
    expect(pending).toMatch(/<p role="status" aria-live="polite" data-card-outcome="" class="[^"]*sr-only[^"]*"><\/p>/);
    expect(pending).toMatch(/tabindex="-1" data-testid="chat-card-prp_0012"/);
    const denied = renderToStaticMarkup(<ApprovalCard card={card} status="denied" />);
    expect(denied).toMatch(/<p role="status" aria-live="polite" data-card-outcome="" class="[^"]*">Denied<\/p>/);
    const approved = renderToStaticMarkup(<ApprovalCard card={card} status="approved" />);
    expect(approved).toMatch(/data-card-outcome="" class="[^"]*">Approved<\/p>/);
    // The frame is shadcn's outline Item (small), with Approve and Deny in its actions.
    expect(pending).toMatch(/data-slot="item" data-variant="outline" data-size="sm"[^>]*data-testid="chat-card-prp_0012"|data-testid="chat-card-prp_0012"[^>]*data-slot="item" data-variant="outline" data-size="sm"/);
    expect(pending).toContain('data-slot="item-header"');
    expect(pending).toContain('data-slot="item-title"');
    expect(pending).toMatch(/data-slot="item-actions"[^>]*>.*Approve.*Deny/s);
    // After a decision, focus moves to the card when it was on its buttons (or fell to the page body).
    expect(srcOf("app/agent/approval-card.tsx")).toMatch(/box\.current\.focus\(\{ preventScroll: true \}\)/);
  });
});

describe("keys and focus", () => {
  it("Ctrl or Cmd Shift J lands on the newest answer's heading when it is news, then the composer, then back", () => {
    const base = { inPanel: false, onHeading: false, latestRunId: "run_2", visitedRunId: "run_1", headingThere: true };
    expect(panelHotkeyTarget(base)).toBe("heading");
    expect(panelHotkeyTarget({ ...base, visitedRunId: "run_2" })).toBe("composer");
    expect(panelHotkeyTarget({ ...base, latestRunId: null })).toBe("composer");
    expect(panelHotkeyTarget({ ...base, headingThere: false })).toBe("composer");
    expect(panelHotkeyTarget({ ...base, inPanel: true, onHeading: true })).toBe("composer");
    expect(panelHotkeyTarget({ ...base, inPanel: true })).toBe("back");
    const shell = srcOf("app/shell/app-shell.tsx");
    expect(shell).toMatch(/document\.addEventListener\("focusin", onFocus\)/);
    expect(shell).toMatch(/heading\.focus\(\{ preventScroll: true \}\)/);
  });
  it("the overlay is a modal dialog: Escape closes it, Tab stays in it, focus goes back when it closes", () => {
    const shell = srcOf("app/shell/app-shell.tsx");
    expect(shell).toMatch(/role="dialog" aria-modal="true" aria-label=\{CONVERSATION_COPY\.panelTitle\}/);
    expect(shell).toMatch(/if \(e\.key === "Escape" && !e\.defaultPrevented\) \{ e\.preventDefault\(\); e\.stopPropagation\(\); onClose\(\); return; \}/);
    expect(shell).toMatch(/if \(e\.key !== "Tab"\) return;/);
    expect(shell).toMatch(/\[aria-controls="\$\{AGENT_PANEL_ID\}"\]/);
    expect(shell).toContain("<PanelOverlay onClose={() => agent.setOpen(false)}>");
  });
  it("buttons that remove themselves leave focus in the card's field", () => {
    const assistant = srcOf("assist/assistant.tsx");
    expect(assistant).toContain("onClick={() => { onTypeInstead(); toField(); }}");
    // The composer and hands-free's caption (option B) each clear the Continues line this way. The card's follow-up
    // field has no Continues line any more (option B card, Nitish 2026-10-27: its header names the conversation).
    expect(assistant.match(/onClick=\{\(\) => \{ onNewConversation\(\); toField\(\); \}\}/g)).toHaveLength(2);
    expect(assistant).toContain("onClick={() => { onStopListening(); toField(); }}");
    expect(assistant).toContain("onClick={() => { onClearReply(); toField(); }}");
  });
  it("after a send the panel drops the last voice turn's edit hint and note", () => {
    const panel = srcOf("app/agent/agent-panel.tsx");
    const send = panel.slice(panel.indexOf("function send("), panel.indexOf("const startListening"));
    expect(send).toMatch(/setEdited\(false\);\s*setVoiceNote\(null\);/);
    expect(panel).toMatch(/onChange=\{\(e\) => \{ if \(listening\.current\) editLive\(\); setVoiceNote\(null\); setText\(e\.target\.value\); \}\}/);
  });
});

describe("the replay on a phone folds", () => {
  it("Show less folds the replay's sheet, and tapping it opens it again", () => {
    const assistant = srcOf("assist/assistant.tsx");
    expect(assistant).toContain("collapsed={replayFolded} onExpand={(open) => setReplayFolded(!open)}");
    expect(assistant).not.toContain("onExpand={() => undefined}");
  });
});

describe("the panel's Recent answers", () => {
  it("read the conversation filter, which leaves archived conversations out, and drop any row marked archived", () => {
    const src = srcOf("app/agent/panel-start.tsx");
    expect(src).toContain('query: { trigger: "chat", limit: 100 }');
    expect(src).toContain("!r.thread?.archivedAt");
  });
});
