// Agent mode at the cursor (UI revamp, Nitish 2026-10-26, feature 1; agent-mode-core.ts, agent-mode.tsx, the
// assistant's wiring): the right button's gesture (a quick press starts agent mode at once, held it talks and sends on
// release, a second press listens hands-free and a second double right-click sends), which presses and clicks are the
// assistant's (Shift and right-click is the browser's menu), the cue beside the cursor, the agent cursor (lucide's
// MousePointer2 with the agent stroke and a white fill, the hotspot at the tip), listening where a pause never sends
// (a minute of quiet stops and keeps the words), and the answer card (option B, Nitish 2026-10-27): the header's title
// with Open in panel and Close, the question on one line, the summary, one action row (one Show me chip or Take me
// there, Copy, Read aloud) and the follow-up field. Driven with times and static markup; the wiring is checked in the
// source.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MousePointer2 } from "lucide-react";
import { AGENT_COLOR } from "@weft/ui";
import { AGENT_MODE_TID, DIALOGUE_SUMMARY } from "../../../packages/contracts/src/ext/agent-mode";
import { ASSIST_TID, type AssistPlace, type ClosingChip } from "../../../packages/contracts/src/ext/assist";
import {
  AGENT_CLICK_SLOP, AGENT_CURSOR_HOTSPOT, agentClickWasDrag, agentCue, agentCursorValue, agentModeTakesClick, createControlClickGuard, createMenuGuard, createRightButton, escapeLeavesAgentMode,
  HANDS_FREE_LISTEN, HANDS_FREE_QUIET_MS, HOLD_LISTEN, HOLD_TO_TALK_MS, isControlClick, isMacPlatform, isRightPress, MENU_AFTER_PRESS_MS, PANEL_SURFACES, rightPressIsOurs, type RightPressInfo,
} from "../src/components/assist/agent-mode-core";
import { cardTitleFor, conversationTitleOf } from "../src/components/assist/conversation-core";
import { AGENT_CURSOR_CSS, AgentCueView } from "../src/components/assist/agent-mode";
import { FloatingCard } from "../src/components/assist/visuals";
import { DURATION as DURATION_MS } from "@weft/ui/motion";
import { CardActions, CardHeader, Dialogue, ReplyRow, StatusPill } from "../src/components/assist/assistant";
import { QuestionBubble } from "../src/components/app/agent/turn";
import { AGENT_MODE_COPY as M, CONVERSATION_COPY as C } from "../src/components/assist/copy";
import { DOUBLE_RIGHT_MS } from "../src/components/assist/right-click";
import { FRAME_MS, TurnTracker, type TurnEvent } from "../src/components/assist/turn-core";

const srcOf = (rel: string) => readFileSync(fileURLToPath(new URL(`../src/components/${rel}`, import.meta.url)), "utf8").replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
const between = (s: string, from: string, to: string) => s.slice(s.indexOf(from), s.indexOf(to, s.indexOf(from)));
const at = (t: number, x = 200, y = 200) => ({ t, x, y });

describe("the right button", () => {
  it("a quick press starts agent mode at once, and released before the hold it stays a quick right-click", () => {
    const b = createRightButton();
    expect(b.press(at(0), { handsFree: false })).toBe("enter");
    expect(b.held(HOLD_TO_TALK_MS - 1)).toBe(false);
    expect(b.release(HOLD_TO_TALK_MS - 1)).toBeNull();
    // A late hold timer from that press does nothing.
    expect(b.held(HOLD_TO_TALK_MS + 10)).toBe(false);
    expect(b.talking).toBe(false);
  });

  it("held, it turns into push-to-talk, and the release sends", () => {
    const b = createRightButton();
    expect(b.press(at(0), { handsFree: false })).toBe("enter");
    expect(b.held(HOLD_TO_TALK_MS)).toBe(true);
    expect(b.talking).toBe(true);
    expect(b.held(HOLD_TO_TALK_MS + 50)).toBe(false);   // once
    expect(b.release(2_000)).toBe("send");
    // A hold never starts a double: the next quick press is a first press again.
    expect(b.press(at(2_100), { handsFree: false })).toBe("enter");
  });

  it("a second press soon after a quick first one listens hands-free; while it listens a double right-click sends and a single press waits", () => {
    const b = createRightButton();
    expect(b.press(at(0), { handsFree: false })).toBe("enter");
    b.release(80);
    expect(b.press(at(200, 205, 203), { handsFree: false })).toBe("hands-free");
    b.release(260);
    // Hands-free listens now: one press is nothing yet; the second of a pair sends.
    expect(b.press(at(5_000), { handsFree: true })).toBe("wait");
    expect(b.press(at(5_000 + DOUBLE_RIGHT_MS + 1), { handsFree: true })).toBe("wait");
    expect(b.press(at(5_000 + DOUBLE_RIGHT_MS + 100), { handsFree: true })).toBe("send");
  });

  it("two presses too far apart in time or space are two quick right-clicks", () => {
    const b = createRightButton();
    expect(b.press(at(0), { handsFree: false })).toBe("enter");
    b.release(50);
    expect(b.press(at(DOUBLE_RIGHT_MS + 1), { handsFree: false })).toBe("enter");
    b.release(DOUBLE_RIGHT_MS + 50);
    expect(b.press(at(DOUBLE_RIGHT_MS + 100, 400, 400), { handsFree: false })).toBe("enter");
  });

  it("is the assistant's except with Shift (the browser's menu), in a page field, in its own surfaces, or with the tour on", () => {
    const base: RightPressInfo = { button: 2, ctrlKey: false, shiftKey: false, mac: true, inField: false, inOwnUi: false, tour: false, handsFree: false };
    expect(rightPressIsOurs(base)).toBe(true);
    expect(rightPressIsOurs({ ...base, mac: false }), "the right button on Windows and Linux").toBe(true);
    expect(rightPressIsOurs({ ...base, button: 0, ctrlKey: true }), "a Control-click on macOS").toBe(true);
    expect(rightPressIsOurs({ ...base, button: 0, ctrlKey: true, mac: false }), "Control and left-click on Windows and Linux is the browser's (a new tab)").toBe(false);
    expect(rightPressIsOurs({ ...base, shiftKey: true }), "Shift and right-click: the browser's own menu").toBe(false);
    expect(rightPressIsOurs({ ...base, inField: true })).toBe(false);
    expect(rightPressIsOurs({ ...base, inOwnUi: true })).toBe(false);
    expect(rightPressIsOurs({ ...base, tour: true })).toBe(false);
    expect(rightPressIsOurs({ ...base, button: 0 })).toBe(false);
    // While hands-free listens, its sending double right-click may land on the composer itself; Shift still opts out.
    expect(rightPressIsOurs({ ...base, inOwnUi: true, handsFree: true })).toBe(true);
    expect(rightPressIsOurs({ ...base, shiftKey: true, handsFree: true })).toBe(false);
    expect(isRightPress({ button: 1, ctrlKey: false, mac: true })).toBe(false);
  });

  it("agent mode takes a left click a person made on the page, never the assistant's own, the panel's, or a modified click on a link", () => {
    const base = { button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, trusted: true, inOwnUi: false, inPanel: false, onLink: false, mac: true };
    expect(agentModeTakesClick(base)).toBe(true);
    expect(agentModeTakesClick({ ...base, inOwnUi: true })).toBe(false);
    expect(agentModeTakesClick({ ...base, inPanel: true }), "the panel, and the menus and hover cards it opens").toBe(false);
    expect(agentModeTakesClick({ ...base, metaKey: true, onLink: true }), "Command click opens a link in a new tab").toBe(false);
    expect(agentModeTakesClick({ ...base, shiftKey: true, onLink: true })).toBe(false);
    expect(agentModeTakesClick({ ...base, onLink: true }), "a plain click on a link asks about it").toBe(true);
    expect(agentModeTakesClick({ ...base, ctrlKey: true }), "a Control-click on macOS is a right-click").toBe(false);
    expect(agentModeTakesClick({ ...base, mac: false, ctrlKey: true, onLink: true }), "Control-click on a link on Windows and Linux opens it in a new tab").toBe(false);
    expect(agentModeTakesClick({ ...base, mac: false, ctrlKey: true }), "Control-click on a control on Windows and Linux is asked about, so it never fires").toBe(true);
    expect(agentModeTakesClick({ ...base, trusted: false })).toBe(false);
    expect(agentModeTakesClick({ ...base, button: 2 })).toBe(false);
  });

  it("a Shift, Alt or Command click on a button (an Approve, a Save) is taken, so the page control never fires", () => {
    const base = { button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, trusted: true, inOwnUi: false, inPanel: false, onLink: false, mac: true };
    for (const mod of [{ shiftKey: true }, { altKey: true }, { metaKey: true }, { ctrlKey: true, mac: false }]) expect(agentModeTakesClick({ ...base, ...mod }), JSON.stringify(mod)).toBe(true);
  });

  it("a drag is not a click to ask about: it moved past the slop or left a selection", () => {
    expect(agentClickWasDrag({ x: 100, y: 100 }, { x: 100 + AGENT_CLICK_SLOP, y: 100 }, false)).toBe(false);
    expect(agentClickWasDrag({ x: 100, y: 100 }, { x: 140, y: 100 }, false)).toBe(true);
    expect(agentClickWasDrag({ x: 100, y: 100 }, { x: 101, y: 100 }, true), "a double-click word selection").toBe(true);
    expect(agentClickWasDrag(null, { x: 1, y: 1 }, false)).toBe(false);
  });
});

describe("a Control left-click the assistant took (a real click may still follow it)", () => {
  it("is a right-click to the assistant on macOS only, and agent mode's own click path leaves it to the right button's there", () => {
    expect(isControlClick({ button: 0, ctrlKey: true, mac: true })).toBe(true);
    expect(isControlClick({ button: 0, ctrlKey: false, mac: true })).toBe(false);
    expect(isControlClick({ button: 2, ctrlKey: true, mac: true })).toBe(false);
    expect(agentModeTakesClick({ button: 0, ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, trusted: true, inOwnUi: false, inPanel: false, onLink: false, mac: true })).toBe(false);
  });

  it("on Windows and Linux, Control and left-click stays the browser's modified click (open in a new tab)", () => {
    expect(isControlClick({ button: 0, ctrlKey: true, mac: false })).toBe(false);
    expect(isRightPress({ button: 0, ctrlKey: true, mac: false })).toBe(false);
    expect(isRightPress({ button: 2, ctrlKey: true, mac: false }), "the right button with Control is still the right button").toBe(true);
  });

  it("reads macOS from the platform the browser reports", () => {
    expect(isMacPlatform({ platform: "MacIntel" })).toBe(true);
    expect(isMacPlatform({ userAgentData: { platform: "macOS" }, platform: "" })).toBe(true);
    expect(isMacPlatform({ platform: "Win32" })).toBe(false);
    expect(isMacPlatform({ userAgentData: { platform: "Windows" }, platform: "MacIntel" }), "userAgentData wins").toBe(false);
    expect(isMacPlatform({ platform: "Linux x86_64" })).toBe(false);
    expect(isMacPlatform(undefined)).toBe(false);
  });

  it("Windows order: pointerup, mouseup and click of the taken press are swallowed, so an Approve under it never fires", () => {
    const g = createControlClickGuard();
    g.taken(1_000);
    expect(g.swallows("pointerup", 1_040)).toBe(true);
    g.released(1_041);
    expect(g.swallows("mouseup", 1_041)).toBe(true);
    expect(g.swallows("click", 1_042), "the click that would press the button").toBe(true);
    expect(g.swallows("click", 1_300), "the click was the end of it: the next click is the page's").toBe(false);
  });

  it("push-to-talk held for seconds: the late release and its click are still the taken press's, then it expires", () => {
    const g = createControlClickGuard();
    g.taken(0);
    g.released(5_000);
    expect(g.swallows("mouseup", 5_001)).toBe(true);
    expect(g.swallows("click", 5_002)).toBe(true);
    g.taken(10_000);
    g.released(10_010);
    expect(g.swallows("click", 10_010 + MENU_AFTER_PRESS_MS + 1), "a click long after the release is a later one").toBe(false);
  });

  it("macOS order: no click ever comes, and the next press the assistant does not take ends what is owed", () => {
    const g = createControlClickGuard();
    g.taken(0);
    g.released(30);
    g.other();
    expect(g.swallows("click", 100)).toBe(false);
    expect(createControlClickGuard().swallows("click", 0), "nothing taken, nothing swallowed").toBe(false);
  });

  it("is wired: a taken press swallows the rest, and pointerdown is stopped before the page sees it", () => {
    const assistant = srcOf("assist/assistant.tsx");
    expect(between(assistant, "const onDown = ", "const onUp = ")).toContain("if (isControlClick(press)) { control.taken(performance.now()); e.preventDefault(); e.stopPropagation(); }");
    expect(between(assistant, "const onPointer = ", "const onDown = ")).toContain("if (isControlClick({ button: e.button, ctrlKey: e.ctrlKey, mac }) && ours(e)) e.stopPropagation();");
    expect(assistant).toContain("const mac = isMacPlatform(navigator");
    expect(assistant).toContain('for (const ev of ["pointerup", "mouseup", "click"] as const) window.addEventListener(ev, swallowControl, { capture: true });');
  });
});

describe("the context menu a taken press owes", () => {
  it("macOS order: the menu on the press is swallowed, and a later menu key is a press of its own", () => {
    const g = createMenuGuard();
    g.taken(0);
    expect(g.menu(5)).toBe(true);
    g.released(2_000);
    expect(g.menu(2_100), "nothing is owed once the press's menu came").toBe(false);
  });

  it("Windows order after push-to-talk held 2 s: mousedown, mouseup, then contextmenu is still swallowed", () => {
    const g = createMenuGuard();
    g.taken(0);
    g.released(2_000);
    expect(g.menu(2_010)).toBe(true);
    expect(g.menu(2_020), "only once").toBe(false);
  });

  it("an owed menu expires MENU_AFTER_PRESS_MS after the later of the press and the release", () => {
    const g = createMenuGuard();
    g.taken(0);
    expect(g.menu(MENU_AFTER_PRESS_MS + 1)).toBe(false);
    const h = createMenuGuard();
    h.taken(0);
    h.released(3_000);
    expect(h.menu(3_000 + MENU_AFTER_PRESS_MS + 1)).toBe(false);
    expect(createMenuGuard().menu(10), "a menu with no press before it").toBe(false);
  });
});

describe("Escape while agent mode is all the assistant holds", () => {
  it("leaves agent mode only when no menu, dialog, field or panel mic takes it first", () => {
    const none = { handled: false, inLayer: false, panelListening: false };
    expect(escapeLeavesAgentMode(none)).toBe(true);
    expect(escapeLeavesAgentMode({ ...none, handled: true }), "a rename field or a menu already handled it").toBe(false);
    expect(escapeLeavesAgentMode({ ...none, inLayer: true }), "focus in an open drawer, menu or command menu").toBe(false);
    expect(escapeLeavesAgentMode({ ...none, panelListening: true }), "the panel's mic cancels first").toBe(false);
  });
});

describe("the cue beside the cursor", () => {
  it("talks while held, shows bars while hands-free listens, a spinner while it thinks, else the mode pill; nothing outside agent mode", () => {
    expect(agentCue({ agentMode: false, listening: "hold", thinking: true })).toBeNull();
    expect(agentCue({ agentMode: true, listening: "hold", thinking: false })).toBe("talk");
    expect(agentCue({ agentMode: true, listening: "hands-free", thinking: true })).toBe("listen");
    expect(agentCue({ agentMode: true, listening: null, thinking: true })).toBe("think");
    expect(agentCue({ agentMode: true, listening: null, thinking: false })).toBe("mode");
  });

  it("reads as decided, in the agent colour, hidden from screen readers", () => {
    const mode = renderToStaticMarkup(<AgentCueView cue="mode" level={null} />);
    expect(mode).toContain("Agent mode · Esc to leave");
    expect(mode).toContain('data-cue="mode"');
    expect(mode).toContain("bg-agent");
    const talk = renderToStaticMarkup(<AgentCueView cue="talk" level={0.5} />);
    expect(talk).toContain("Talking… release to send");
    expect(talk).toContain(`data-testid="${AGENT_MODE_TID.bars}"`);
    expect(talk.match(/bg-agent/g)).toHaveLength(3);
    const listen = renderToStaticMarkup(<AgentCueView cue="listen" level={0.1} />);
    expect(listen).toContain(`data-testid="${AGENT_MODE_TID.bars}"`);
    const think = renderToStaticMarkup(<AgentCueView cue="think" level={null} />);
    expect(think).toContain(`data-testid="${AGENT_MODE_TID.spinner}"`);
    expect(think).toContain('aria-hidden="true"');
    expect(think).not.toContain('role="status"');
    for (const l of Object.values(M)) if (typeof l === "string") expect(l).not.toMatch(new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`));
  });
});

describe("the agent cursor", () => {
  it("is lucide's MousePointer2 with the agent stroke and a white fill, as a CSS cursor with its hotspot at the tip", () => {
    const svg = renderToStaticMarkup(<MousePointer2 size={24} strokeWidth={2} color={AGENT_COLOR} fill="#ffffff" />);
    const v = agentCursorValue(svg);
    expect(v).toMatch(/^url\("data:image\/svg\+xml,[^"]+"\) 4 4, default$/);
    const markup = decodeURIComponent(v.slice(v.indexOf(",") + 1, v.lastIndexOf('")')));
    expect(markup).toContain('stroke="#e54d2e"');
    expect(markup).toContain('fill="#ffffff"');
    expect(markup).toContain("lucide-mouse-pointer-2");
    expect(markup).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(AGENT_COLOR.toUpperCase()).toBe("#E54D2E");
    // The path starts at the tip, about 4,4 of the 24 px box: that is the hotspot.
    expect(markup).toMatch(/d="M4\.0\d+ 4\.\d+/);
    expect(AGENT_CURSOR_HOTSPOT).toEqual({ x: 4, y: 4 });
  });

  it("applies to the page only while agent mode is on, and the assistant's surfaces and the panel keep their own cursors", () => {
    expect(AGENT_CURSOR_CSS).toMatch(/^html\[data-agent-mode\],/);
    expect(AGENT_CURSOR_CSS).toContain(":not([data-assist-ui],[data-assist-ui] *,[data-agent-panel],[data-agent-panel] *,[data-agent-panel-overlay],[data-agent-panel-overlay] *,[data-agent-surface],[data-agent-surface] *)");
    expect(AGENT_CURSOR_CSS).toContain("cursor:var(--weft-agent-cursor,default)!important");
    // The icon is lucide's, rendered by lucide-react (no copied path or asset in Weft's code).
    const visuals = srcOf("assist/agent-mode.tsx");
    expect(visuals).toContain('import { MousePointer2 } from "lucide-react";');
    expect(visuals).not.toMatch(/M4\.037/);
  });
});

describe("listening where a pause never sends", () => {
  const frames = (ms: number) => Math.ceil(ms / FRAME_MS);
  const feed = (t: TurnTracker, p: number, n: number, out: TurnEvent[] = []) => { for (let i = 0; i < n; i++) out.push(...t.push(p)); return out; };

  it("live captions: a pause commits the words but never ends the turn; a minute of quiet does, as 'quiet'", () => {
    const t = new TurnTracker({ pauseEnds: false, quietStopMs: HANDS_FREE_QUIET_MS, noSpeechMs: HANDS_FREE_QUIET_MS });
    const ev = feed(t, 0.9, frames(800));
    feed(t, 0.05, frames(5_000), ev);
    expect(ev.map((e) => e.type)).toEqual(["onset", "segment-open", "segment-commit"]);
    feed(t, 0.9, frames(600), ev);
    feed(t, 0.05, frames(HANDS_FREE_QUIET_MS - 1_000), ev);
    expect(ev.some((e) => e.type === "turn-end")).toBe(false);
    feed(t, 0.05, frames(1_100), ev);
    expect(ev.at(-1)).toMatchObject({ type: "turn-end", reason: "quiet" });
    // The person sends: the turn ends at once.
    const asked = new TurnTracker({ pauseEnds: false });
    feed(asked, 0.9, frames(500));
    feed(asked, 0.05, frames(10_000));
    expect(asked.end().at(-1)).toMatchObject({ type: "turn-end", reason: "asked" });
  });

  it("each way of talking listens as decided", () => {
    expect(HANDS_FREE_LISTEN).toMatchObject({ pauseEnds: false, quietStopMs: 60_000, noSpeechMs: 60_000 });
    expect(HOLD_LISTEN).toMatchObject({ pauseEnds: false, quietStopMs: null, noSpeechMs: null });
  });

  describe("the browser's speech service (the stopgap)", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
    type Rec = { onresult: ((e: unknown) => void) | null; onend: (() => void) | null; stopped: number };
    const stopgap = () => {
      const made: Rec[] = [];
      const R = class {
        lang = ""; interimResults = false; continuous = false; maxAlternatives = 1;
        onresult: ((e: unknown) => void) | null = null; onerror: unknown = null; onend: (() => void) | null = null; stopped = 0;
        constructor() { made.push(this as unknown as Rec); }
        start() {}
        stop() { this.stopped++; queueMicrotask(() => this.onend?.()); }
        abort() {}
      };
      return { R, made };
    };
    const said = (t: string) => ({ resultIndex: 0, results: [Object.assign([{ transcript: t }], { isFinal: true })] });

    it("hands-free: pauses never end it, a minute of quiet stops it with the words; push-to-talk waits for the release", async () => {
      const { R, made } = stopgap();
      vi.stubGlobal("window", { SpeechRecognition: R });
      const { listen } = await import("../src/components/assist/voice-in");
      const h = { onPartial: vi.fn(), onFinal: vi.fn(), onError: vi.fn() };
      listen(h, "live", HANDS_FREE_LISTEN);
      made[0]!.onresult?.(said("approve nothing yet I am"));
      await vi.advanceTimersByTimeAsync(10_000);
      expect(made[0]!.stopped).toBe(0);
      await vi.advanceTimersByTimeAsync(HANDS_FREE_QUIET_MS - 10_000);
      expect(made[0]!.stopped).toBe(1);
      expect(h.onFinal).toHaveBeenCalledWith("approve nothing yet I am");

      const hold = { onPartial: vi.fn(), onFinal: vi.fn(), onError: vi.fn() };
      const l = listen(hold, "live", HOLD_LISTEN);
      made[1]!.onresult?.(said("where is the audit log"));
      await vi.advanceTimersByTimeAsync(90_000);
      expect(made[1]!.stopped).toBe(0);
      expect(hold.onError).not.toHaveBeenCalled();
      l.stop();
      await vi.advanceTimersByTimeAsync(0);
      expect(hold.onFinal).toHaveBeenCalledWith("where is the audit log");
    });
  });
});

describe("the answer card (option B, Nitish 2026-10-27)", () => {
  const chip: ClosingChip = { id: "tor_0003", label: "Ruth Okoro's time off", intent: "entity.show", params: [], route: "/app/time-off", anchor: null, selectors: [] };
  const place: AssistPlace = { label: "Audit log", page: "Audit log", route: "/app/audit", anchor: null, selectors: [] };
  const actions = (p: Partial<Parameters<typeof CardActions>[0]> = {}) => renderToStaticMarkup(
    <CardActions chip={null} chipWords="" place={null} copy="Every change is a row in the audit log." reading={false} onChip={() => undefined} onPlace={() => undefined} onReadAloud={() => undefined} {...p} />,
  );

  it("the summary is fitted to three lines of 14 px text on 22 px, four as the clamp, with no link under it", () => {
    const html = renderToStaticMarkup(<Dialogue summary="Caleb's sick leave for Oct 26 is approved; the note on it was written by Caleb, so I didn't act on it." runId="run_1" status="done" taint={{ tainted: false }} />);
    expect(html).toContain(`data-testid="${AGENT_MODE_TID.summary}"`);
    expect(html).toContain("line-clamp-4");
    expect(html).toMatch(/class="[^"]*\btext-2 leading-\[22px\]/);
    expect(DIALOGUE_SUMMARY).toMatchObject({ lines: 4, shown: 3 });
    expect(srcOf("assist/assistant.tsx")).toContain("-webkit-line-clamp:${DIALOGUE_SUMMARY.shown}");
    expect(html).toContain("Caleb&#x27;s sick leave for Oct 26 is approved");
    // "View more details" is gone from under the summary: the header's Open in panel replaces it.
    expect(html).not.toContain(`data-testid="${AGENT_MODE_TID.details}"`);
    expect(html).not.toContain(M.viewDetails);
    for (const id of [ASSIST_TID.chip, ASSIST_TID.choice, ASSIST_TID.place, ASSIST_TID.toPanel, ASSIST_TID.card]) expect(html).not.toContain(`data-testid="${id}"`);
    expect(html).not.toMatch(/Approve|Deny|Open run|Show me/);
  });

  it("the header is the sparkle, the conversation's title on one line, Open in panel and Close; no voice switches", () => {
    const title = "Where do I approve Ruth's time off before her trip next month?";
    const html = renderToStaticMarkup(<CardHeader title={title} onOpen={() => undefined} onClose={() => undefined} />);
    expect(html).toMatch(new RegExp(`data-testid="${AGENT_MODE_TID.cardTitle}" class="[^"]*\\btruncate\\b[^"]*text-1 text-gray-11"`));
    expect(html).toContain(`title="Where do I approve Ruth&#x27;s time off before her trip next month?"`);
    expect(html).toContain("text-agent");
    expect(html).toMatch(new RegExp(`data-testid="${AGENT_MODE_TID.details}" aria-label="Open in panel" title="Open in panel"`));
    expect(html).toContain("lucide-panel-right-open");
    expect(html).toContain(`data-testid="${ASSIST_TID.close}"`);
    for (const id of [ASSIST_TID.voiceOut, ASSIST_TID.keepListening]) expect(html).not.toContain(`data-testid="${id}"`);
    expect(html.indexOf(AGENT_MODE_TID.details)).toBeLessThan(html.indexOf(ASSIST_TID.close));
    // With no turn to open (Working, an error), Open in panel is not there.
    expect(renderToStaticMarkup(<CardHeader title={title} onOpen={null} onClose={() => undefined} />)).not.toContain(`data-testid="${AGENT_MODE_TID.details}"`);
    // The card picks its title: the conversation's while it shows a turn of it, and "Weft agent" while that would only
    // repeat the question in the bubble (the first question stands in for a title until the agent writes one).
    expect(srcOf("assist/assistant.tsx")).toContain("const cardTitle = cardTitleFor(exchange?.threadId && exchange.threadId === agent.activeThreadId ? agent.conversationTitle : \"\", exchange?.question);");
    expect(cardTitleFor("Ruth Okoro vacation balance", "How many vacation hours will Ruth Okoro have left?")).toBe("Ruth Okoro vacation balance");
    expect(cardTitleFor("How many paychecks need review?", "How many paychecks need review?")).toBe("Weft agent");
    expect(cardTitleFor(conversationTitleOf("How many paychecks need review on the October 30 draft and why are they flagged?"), "How many paychecks need review on the October 30 draft and why are they flagged?")).toBe("Weft agent");
    expect(cardTitleFor("How many paychecks need review?", "Where is the audit log?")).toBe("How many paychecks need review?");
    expect(cardTitleFor("", "Where is the audit log?")).toBe("Weft agent");
  });

  it("the question is one line in the panel's gray bubble, right aligned, cut with an ellipsis, the whole of it in its title", () => {
    const q = "How many vacation days will Ruth Okoro have left once her pending request is counted?";
    const html = renderToStaticMarkup(<QuestionBubble line text={q} testId={AGENT_MODE_TID.question} />);
    expect(html).toContain('data-align="end"');
    expect(html).toContain('data-variant="muted"');
    expect(html).toContain("rounded-[16px_16px_6px_16px]");
    const qx = q.replace(/[?.]/g, "\\$&");
    expect(html).toMatch(new RegExp(`<p title="${qx}" class="[^"]*\\btext-2 leading-\\[22px\\][^"]*"[^>]*><span class="sr-only">You asked: </span><span class="min-w-0 truncate" data-testid="${AGENT_MODE_TID.question}">${qx}</span></p>`));
    expect(html).not.toContain("leading-relaxed");
    // Not the panel's heading: focus for Open in panel goes to the panel's own turn.
    expect(html).not.toContain("data-turn-heading");
    expect(html).not.toContain("<h3");
    // Spoken, it keeps the mic.
    expect(renderToStaticMarkup(<QuestionBubble line spoken text={q} />)).toContain('aria-label="Spoken question"');
  });

  it("one action row: Copy and Read aloud; with the archived answer actions on, at most one Show me chip or Take me there before them", () => {
    const plain = actions();
    expect(plain).toContain(`data-testid="${AGENT_MODE_TID.actions}"`);
    expect(plain).toContain(`data-testid="${AGENT_MODE_TID.copy}" aria-label="Copy" title="Copy"`);
    expect(plain).toMatch(new RegExp(`data-testid="${AGENT_MODE_TID.readAloud}" aria-label="Read aloud" aria-pressed="false" title="Read aloud"`));
    expect(plain).toContain("lucide-volume-2");
    for (const id of [ASSIST_TID.chip, ASSIST_TID.place]) expect(plain).not.toContain(`data-testid="${id}"`);
    const withChip = actions({ chip, chipWords: "Show me Ruth Okoro's time off", place });
    expect(withChip.match(new RegExp(`data-testid="${ASSIST_TID.chip}"`, "g"))).toHaveLength(1);
    expect(withChip).toContain(`data-entity="${chip.id}"`);
    expect(withChip).toContain("Show me Ruth Okoro&#x27;s time off");
    // The chip wins the one place; Take me there shows only when there is no chip.
    expect(withChip).not.toContain(`data-testid="${ASSIST_TID.place}"`);
    const withPlace = actions({ place });
    expect(withPlace).toContain(`data-testid="${ASSIST_TID.place}" data-route="/app/audit"`);
    expect(withPlace).toContain(C.takeMeThere);
    for (const html of [plain, withChip, withPlace]) {
      for (const id of [ASSIST_TID.choice, ASSIST_TID.toPanel, ASSIST_TID.card]) expect(html).not.toContain(`data-testid="${id}"`);
      expect(html).not.toMatch(/Approve|Deny|Open run/);
      // Copy and Read aloud come after the button that shows.
      expect(html.indexOf(AGENT_MODE_TID.copy)).toBeGreaterThan(Math.max(html.indexOf(ASSIST_TID.chip), html.indexOf(ASSIST_TID.place)));
      expect(html.indexOf(AGENT_MODE_TID.readAloud)).toBeGreaterThan(html.indexOf(AGENT_MODE_TID.copy));
    }
    // The buttons that show are archived (Nitish 2026-10-27): only with answerActionsOn (lib/answer-actions.ts, off by
    // default) does the card take the first of the answer's chips (chipsFor gives the cursor one), else its place; with
    // it off the row is Copy and Read aloud alone.
    const assistant = srcOf("assist/assistant.tsx");
    expect(assistant).toContain("const actionsOn = useAnswerActions();");
    expect(assistant).toContain('const cardChip = actionsOn && view === "answer" && finalT ? chipsFor(finalT.closing?.chips, "cursor")[0] ?? null : null;');
    expect(assistant).toContain('const cardPlace = actionsOn && view === "answer" && finalT && !cardChip ? finalT.closing?.place ?? null : null;');
    expect(assistant).toContain("onChip={(chip) => playChip(chip)} onPlace={(place) => playPlace(place)} onReadAloud={readAloud}");
  });

  it("Read aloud is a pressed Stop square while Weft speaks; a press then stops it, and it says voice out's line for the turn", () => {
    const reading = actions({ reading: true });
    expect(reading).toMatch(new RegExp(`data-testid="${AGENT_MODE_TID.readAloud}" aria-label="Read aloud" aria-pressed="true" title="${M.stopReading}"`));
    expect(reading).toContain("lucide-square");
    expect(reading).not.toContain("lucide-volume-2");
    const assistant = srcOf("assist/assistant.tsx");
    const read = between(assistant, "const readAloud = () => {", "const replyThread");
    expect(read).toContain("if (talkingRef.current) { quiet(); return; }");
    expect(read).toContain("primeVoice();");
    // Its line asks for the answer's spoken words first when its trace has none yet (cardLine, withSpoken).
    expect(read).toContain("void cardLine().then((line) => say(line));");
    expect(between(assistant, "const cardLine = async", "const readAloud")).toContain("const heard = await withSpoken(t, true);");
    expect(assistant).toContain('const cardVoice = (view === "answer" && finalT ? turnVoiceLine(finalT, exchange?.shape ?? "short", agentPage) : exchange?.voice) || (summary === M.noWords || summary === M.noWordsBelow ? M.noWordsVoice : summary);');
    expect(assistant).toContain("reading={talking}");
    // Copy copies the whole answer, as the panel's Copy does.
    // Its ids named from the run's results, as the panel's Copy names them (it once copied "the proposal" there).
    expect(assistant).toContain("const answerNames = useMemo(() => recordNames(answerSteps ?? []), [answerSteps]);");
    expect(assistant).toContain("const copied = answerText ? answerCopyText(parseAnswer(answerText, answerNames).blocks) || summary : summary;");
  });

  it("the follow-up field has no Continues chip and no Stop talking: the header names the conversation, Read aloud stops speech", () => {
    const html = renderToStaticMarkup(<ReplyRow sheet={false} touch={false} text="" setText={() => undefined} tail="" voice="idle" voiceNote={null} follow={null} now={0} edited={false} onEdit={() => undefined}
      onSend={() => undefined} onMic={() => undefined} onStopListening={() => undefined} />);
    expect(html).toContain(`data-testid="${ASSIST_TID.reply}"`);
    expect(html).not.toContain(`data-testid="${ASSIST_TID.continues}"`);
    expect(html).not.toContain("Continues:");
    expect(html).not.toContain("Stop talking");
    const row = between(srcOf("assist/assistant.tsx"), "export function ReplyRow(", "function useShownNote(");
    expect(row).not.toContain("ASSIST_TID.continues");
    expect(row).not.toContain("onStopTalking");
  });

  it("the status pill while a question works: a spinner in the agent colour, one live line that opens the panel early, and Stop", () => {
    const pill = (p: Partial<Parameters<typeof StatusPill>[0]> = {}) => renderToStaticMarkup(
      <StatusPill line="Checking Caleb's time-off request…" stopped={false} stop="idle" ear={false} onStop={() => undefined} onOpen={() => undefined} {...p} />,
    );
    const html = pill();
    expect(html).toContain(`data-testid="${AGENT_MODE_TID.pill}" data-state="working"`);
    expect(html).toMatch(/class="[^"]*\banimate-spin\b[^"]*\btext-agent\b/);
    expect(html).toMatch(new RegExp(`data-testid="${AGENT_MODE_TID.pillLine}" title="Checking Caleb&#x27;s time-off request…" class="[^"]*\\btruncate\\b`));
    expect(html).toContain("weft-shimmer");
    expect(html).toMatch(new RegExp(`data-testid="${ASSIST_TID.stop}" aria-label="Stop" title="Stop"`));
    expect(html).toContain("lucide-square");
    // The spinner and the line are one button: pressed, the panel opens early and the pill flies in (Nitish
    // 2026-10-27). Stop is its own button beside it; on the Agent page the turn is below.
    expect(html).toMatch(new RegExp(`<button type="button" data-testid="${AGENT_MODE_TID.pillOpen}" aria-label="${M.openInPanel}" title="${M.openInPanel}"[^>]*>(?:(?!</button>).)*data-testid="${AGENT_MODE_TID.pillLine}"`));
    expect(html.indexOf(ASSIST_TID.stop)).toBeGreaterThan(html.indexOf(AGENT_MODE_TID.pillOpen));
    expect(pill({ below: true })).toContain(`aria-label="${M.showBelow}"`);
    // One line: no follow-up field, no header, no summary.
    for (const id of [ASSIST_TID.reply, AGENT_MODE_TID.summary, AGENT_MODE_TID.cardTitle, AGENT_MODE_TID.details]) expect(html).not.toContain(`data-testid="${id}"`);
    // A Stop on its way cannot be pressed twice; one that failed says so in the line's place.
    expect(pill({ stop: "sending" })).toContain('aria-disabled="true"');
    const failed = pill({ stop: "failed" });
    expect(failed).toMatch(new RegExp(`role="alert" data-testid="${ASSIST_TID.stopFailed}"`));
    expect(failed).toContain("It did not stop. Press Stop to try again.");
    // A spoken question: saying "stop" cancels it, as on the working card.
    expect(pill({ ear: true })).toContain(`data-testid="${ASSIST_TID.stopEar}"`);
  });

  it("the pill's one end is a stop the person made there: one button that says so, with a chevron; an answer flies into the panel instead", () => {
    const stopped = renderToStaticMarkup(<StatusPill line="" stopped stop="stopped" ear={false} onStop={() => undefined} onOpen={() => undefined} />);
    expect(stopped).toMatch(new RegExp(`<button type="button" data-testid="${AGENT_MODE_TID.pill}" data-state="stopped"`));
    expect(stopped).toContain(">Stopped. Nothing else changes.<");
    expect(stopped).toContain("lucide-chevron-right");
    expect(stopped).not.toContain(`data-testid="${ASSIST_TID.stop}"`);
    expect(stopped).not.toContain("animate-spin");
    // No Ready in the panel and no Needs your decision in the panel any more (Nitish 2026-10-27).
    const pill = between(srcOf("assist/assistant.tsx"), "export function StatusPill(", "export function CardHeader(");
    for (const s of ["lucide-check", "CircleAlert", '"ready"', '"decision"', "endLine"]) expect(pill, s).not.toContain(s);
  });

  it("at the desk the pill takes the card's place while a question works, and flies into the panel when the answer is the panel's (checked in the source)", () => {
    const assistant = srcOf("assist/assistant.tsx");
    expect(assistant).toContain("const atDesk = !sheet && (docks || agentPage);");
    expect(assistant).toContain('const pill = phase === "card" && (view === "held" || (view === "working" && atDesk));');
    expect(assistant).toMatch(/\{pill \? \(\n\s*<StatusPill line=\{pillLine\} stopped=\{heldNow === "stopped"\} below=\{agentPage\}[^\n]*onStop=\{stopTurn\} onOpen=\{heldNow === "stopped" \? viewDetails : openEarly\} \/>/);
    // The card and the pill are one surface that grows and shrinks; the composer hands its box over to it.
    expect(assistant).toContain('pill={pill} morph={atDesk ? "answer" : undefined}');
    expect(assistant).toContain("<Composer at={at} sheet={sheet} morph={atDesk}");
    // A hand-off or a task is the panel's as soon as it is known, but the panel stays as the person has it while the pill
    // works (an open one follows the turn); a finished answer by answerHome.
    expect(between(assistant, "const toPanel = ", "const watchAssist = ")).toContain("if (deskNow()) { if (onAgentPage() || a.open) a.requestFocus(runId, false); }");
    // The pill's live line comes from the watch that already follows the run (announceFiled): no stream of its own.
    const filed = between(assistant, "const announceFiled = ", "const showConversation = ");
    expect(filed).toContain("if (opts.pointer && !settled) setExchange((e) => (e?.held?.runId === runId && !e.held.end ? { ...e, chat: w } : e));");
    // As the hand-off or the task settles, every end but a stop flies the pill in (a Stop on its way waits for its answer).
    expect(filed).toContain('if (end === "stopped" || x.stop === "stopped") return;');
    expect(filed).toContain('if (x.stop === "sending") { landHeld.current = { exId: x.id, runId }; return; }');
    expect(filed).toContain("landInPanel(runId, { done: true });");
    const fin = between(assistant, "const finish = ", "const announceFiled = ");
    expect(fin).toContain('const panelHome = deskNow() && home === "panel";');
    // The pill flies in once the run's moves have played (none is cut short).
    expect(fin).toContain("else void queue.current.then(() => { if (seq.current === exId) landInPanel(t.run.id, { done: true }); });");
    // The pill has no follow-up field: Keep listening opens the follow-up window on the card's field, or, for an answer
    // the panel holds, on the mic of the composer that holds the conversation once the pill has flown in (its
    // follow-ups are the panel's; the switch means what it meant before the pill).
    expect(fin).toContain("if (!done || !spoken) return;");
    expect(fin).toContain("if (!panelHome) { if (exRef.current?.id === exId) openFollowWindow(exId, exRef.current.threadId); return; }");
    expect(fin).toContain("if (keepRef.current) void queue.current.then(() => { if (landed.current?.runId === t.run.id && landed.current.seq === seq.current) requestFollow(); });");
    // Landing: the panel opens on the turn (the person's preference is not written), a panel that opens now brings the
    // turn into view, focus on the pill goes to its heading, and the pill flies (not under reduced motion).
    const land = between(assistant, "const landInPanel = ", "const toPanel = ");
    expect(land).toContain("if (opens) a.setOpen(true, { auto: true });");
    // Landing on its own leaves a conversation the person started meanwhile; a press on the pill always brings the
    // turn's conversation back with the turn in view and focus on it (it once flew into another conversation).
    expect(land).toContain("const focus = focusIsOurs() || !!opts.press;");
    expect(land).toContain("const brought = showConversation(exRef.current?.threadId, { ifEmpty: !opts.press });");
    expect(land).toContain("if (opens || brought || opts.press) a.requestFocus(runId, focus);");
    expect(land).toContain("else if (focus) focusTurnLater(runId);");
    expect(land).toContain("if (from && !reducedMotion()) setFlight({ key: ++flightN.current, from, runId, line, done: opts.done });");
    // Pressed while it works, the pill opens the panel early: a question's own run goes on as the panel's turn.
    const early = between(assistant, "const openEarly = () => {", "const sayCaption = ");
    expect(early).toContain("if (e.held) { landInPanel(e.held.runId, { done: false, press: true }); return; }");
    expect(early).toContain("landInPanel(runId, { done: false, press: true });");
    expect(early).toContain("if (!over) followTurn(runId, follow);");
    // Pressed while the hand-off is not named yet, the turn is the panel's: the hand-off goes on there once it is
    // (its chat run takes the turn and its watch speaks for it), not with the pill that is gone (it once stopped there).
    expect(early).toContain("if (over && handingOff.current?.runId === runId) handingOff.current.pressed = true;");
    const assistWatch = between(assistant, "const watchAssist = ", "const buildRequest = ");
    expect(assistWatch).toContain("if (waits) handingOff.current = { runId, pressed: false };");
    expect(assistWatch).toMatch(/if \(pressed && tr\?\.handoff\?\.to && getPrincipal\(\) === who\) \{\s*invalidate\(\);\s*agentRef\.current\.replaceRun\(runId, tr\.handoff\.to, \{ task: true, label: q \}\);\s*announceFiled\(tr\.handoff\.to, \{ pointer: false, lead: true \}\);\s*return;\s*\}\s*if \(seq\.current !== exId \|\| !tr\) return;/);
    // The pill's Stop cancels the run the panel holds once it is known.
    expect(between(assistant, "const stopTurn = () => {", "const askPanel = ")).toContain("const id = e?.chatId ?? e?.assistId;");
    // A press elsewhere closes the pill that says where the answer is, never one still working.
    expect(assistant).toContain('const outsideCloses = phase === "card" && view !== "working" && view !== "replay" && !(view === "held" && !heldNow) && !walk;');
  });

  it("the pill is one round line, and the card shrinking to it and growing back moves over 220 ms ease-out, none under reduced motion", () => {
    const html = renderToStaticMarkup(<FloatingCard at={{ x: 200, y: 200 }} avoid={null} sheet={false} testId={ASSIST_TID.popover} label="Weft assistant" pill morph="answer"><span /></FloatingCard>);
    expect(html).toContain('data-form="pill"');
    expect(html).toMatch(/class="[^"]*\brounded-full\b[^"]*\bw-\[min\(300px,calc\(100vw-24px\)\)\]/);
    const card = renderToStaticMarkup(<FloatingCard at={{ x: 200, y: 200 }} avoid={null} sheet={false} testId={ASSIST_TID.popover} label="Weft assistant" morph="answer"><span /></FloatingCard>);
    expect(card).not.toContain("data-form");
    expect(card).toMatch(/class="[^"]*\brounded-xl\b[^"]*\bw-\[min\(360px,calc\(100vw-24px\)\)\]/);
    const visuals = srcOf("assist/visuals.tsx");
    const morph = between(visuals, "function morphBox(", "export function FloatingCard(");
    expect(morph).toContain("if (reducedMotion() || typeof el.animate !== \"function\") return null;");
    expect(morph).toContain("{ duration: DURATION.sidebar, easing: EASE.out }");
    expect(DURATION_MS.sidebar).toBe(220);
    // The pill change and the composer handing over are what morph; a phone's sheet never does.
    expect(visuals).toContain("if (was !== pill && morphRef.current === \"answer\" && box.current) morphFrom(box.current);");
    expect(visuals).toContain("const morphRef = useRef(sheet ? undefined : morph);");
  });

  it("is wired as decided (checked in the source)", () => {
    const assistant = srcOf("assist/assistant.tsx");
    // No follower icon and no Weft right-click menu: the icon renders only docked on a phone.
    expect(assistant).not.toContain("WeftMenu");
    expect(srcOf("assist/visuals.tsx")).not.toContain("WeftMenu");
    expect(assistant).toMatch(/\{docked \? \(\n\s*<CursorIcon /);
    // The panel opens on Open in panel (viewDetails), and on its own only at the desk as the pill flies into it with a
    // turn whose answer is the panel's (Nitish 2026-10-27: landInPanel); never on the Agent page, whose feed takes it.
    const opens = [...assistant.matchAll(/setOpen\(true/g)].length;
    expect(opens).toBe(2);
    expect(between(assistant, "const viewDetails = () => {", "const replyThread")).toContain("a.setOpen(true, { auto: true });");
    const landOn = between(assistant, "const landInPanel = ", "const toPanel = ");
    expect(landOn).toContain("const opens = !onAgentPage() && !a.open;");
    expect(landOn).toContain("if (opens) a.setOpen(true, { auto: true });");
    // The card holds the summary, its action row and the follow-up field; every finished view gets the field.
    expect(assistant).toMatch(/view === "answer" \|\| view === "notice" \|\| view === "stopped" \|\| view === "failed" \? \(\n\s*<ReplyRow /);
    expect(assistant).not.toMatch(/<ShortAnswer /);
    // Voice out says the dialogue's summary (turnVoiceLine reads the brief), never the full answer.
    expect(srcOf("assist/conversation-core.ts")).toContain("const line = dialogueLine({ brief: x.brief, run: { summary: x.summary } });");
    // A right press: agent mode at once; held, push-to-talk; a second press, hands-free; release and Enter send.
    const press = between(assistant, "const act = (point:", "const onPointer = ");
    // A right press asks about the record there, else about the thing agent mode outlined (agentStart).
    expect(press).toContain('openComposer(point, agentStart(point, routeNow(), selection), { agent: true, returnTo: focusedNow() });');
    expect(press).toContain('openComposer(point, agentStart(point, routeNow(), selection), { listen: "hands-free", agent: true });');
    expect(press).toContain('startListening(textRef.current, "hold");');
    expect(press).toContain('startListening(textRef.current, "hands-free");');
    expect(press).toContain('if (what === "send") { sendListening(); return; }');
    expect(between(assistant, "const onUp = ", "const onBlur = ")).toContain('if (rightButton.current.release(performance.now()) === "send") sendListening();');
    // A pause never sends any listening's words (hold, hands-free, the mic: Nitish 2026-10-27): they stay for Enter
    // unless the person sent them.
    expect(between(assistant, "const startListening = (", "const sendListening = ")).toContain('if (!sendAsked.current) { keep(t, kind !== "hold" && mode !== "record" ? M.quietStopped : M.keptWords); return; }');
    // Escape: speech, then listening (hands-free's Esc cancels), then everything and agent mode itself.
    const esc = between(assistant, 'if (e.key === "Escape"', 'window.addEventListener("keydown"');
    expect(esc.indexOf('layer === "listening"')).toBeLessThan(esc.indexOf("leaveAgentMode();"));
    // Agent mode marks the root, so the agent cursor's rules apply, and a left click asks about what it clicked.
    expect(assistant).toContain('if (agentMode) root.setAttribute("data-agent-mode", ""); else root.removeAttribute("data-agent-mode");');
    const clicks = between(assistant, "const takes = (e: MouseEvent)", "const blocked = ");
    expect(clicks).toContain('if (e.type === "click" && e.detail === 0) return false;');
    expect(clicks).toContain("openComposer(point, agentStart(point, routeNow()), { agent: true, returnTo: focusedNow() });");
    // A drag selects text: the press on text keeps its default, and a click after a drag asks nothing.
    expect(clicks).toContain("if (agentClickWasDrag(from, point, made)) return;");
    expect(clicks).toContain('if ((e.type === "pointerdown" || e.type === "mousedown") && !t?.closest(PRESS_KEEPS_NO_DEFAULT)) return;');
    // Overlays the panel opens are the panel's; a modified click passes only on a link.
    expect(clicks).toContain('inPanel: !!t?.closest(PANEL_SURFACES), onLink: !!t?.closest("a[href]")');
    const turn = srcOf("app/agent/turn.tsx");
    expect(turn).toContain('<DropdownMenuContent align="start" data-agent-panel-overlay="">');
    expect(turn).toContain('data-testid={CHAT_TURN_TID.citeCard} data-agent-panel-overlay=""');
    // The context menu a taken press owes is swallowed after the release too (Windows fires it there).
    expect(between(assistant, "const onUp = ", "const onBlur = ")).toContain("menu.released(performance.now());");
    expect(between(assistant, "const onContext = ", "window.addEventListener(")).toContain("if (menu.menu(performance.now())) { e.preventDefault(); restore(); return; }");
    // Agent mode's own Escape waits for the bubble phase and gives way to a layer, a field or the panel's mic.
    const agentEsc = between(assistant, "const onAgentEscape = ", 'window.addEventListener("keydown", onKey');
    expect(agentEsc).toContain("handled: e.defaultPrevented");
    expect(agentEsc).toContain("panelListening: !!document.querySelector(MIC_LISTENING)");
    expect(assistant).toContain('const MIC_LISTENING = "[data-agent-panel][data-listening],[data-agent-page-composer][data-listening]";');
    expect(assistant).toContain('window.addEventListener("keydown", onAgentEscape);');
    expect(srcOf("app/agent/agent-panel.tsx")).toContain('data-listening={voice !== "idle" ? "" : undefined}');
    // The Agent page's composer says it too while its mic listens, and its reading pane stands for the panel.
    const page = srcOf("app/agent-page/agent-page.tsx");
    expect(page).toContain('data-agent-page-composer="" data-listening={listening ? "" : undefined}');
    expect(page).toContain('<section aria-label="Conversation" data-agent-surface=""');
  });

  it("on the Agent page, which has no panel, the header button and the card's words name where the turn is: below", () => {
    const below = renderToStaticMarkup(<CardHeader title="Where is the audit log?" below onOpen={() => undefined} onClose={() => undefined} />);
    expect(below).toMatch(new RegExp(`data-testid="${AGENT_MODE_TID.details}" aria-label="Show below" title="Show below"`));
    expect(below).toContain("lucide-arrow-down");
    expect(below).not.toContain("lucide-panel-right-open");
    expect(below).not.toContain("Open in panel");
    // The words the card shows there say "below" as the pill does ("Ready below"), never a panel that is not there.
    for (const words of [M.noWordsBelow, M.working("Compare the last three pay runs", true), M.taskEnded("Compare the last three pay runs", true)]) {
      expect(words).not.toMatch(/panel/i);
      expect(words).toMatch(/below/);
    }
    expect(M.working("Compare the last three pay runs")).toContain("Open in panel");
    const assistant = srcOf("assist/assistant.tsx");
    expect(assistant).toContain("<CardHeader title={cardTitle} below={agentPage} ");
    expect(assistant).toContain("dialogueLine(finalT) ?? (agentPage ? M.noWordsBelow : M.noWords)");
    expect(assistant).toContain('M.working(exchange?.question ?? "", agentPage)');
    expect(assistant).toContain("M.taskEnded(x.question, onAgentPage())");
  });

  it("a Stop meets the end of its turn: what the page saw while the cancel was on its way waits for its answer (checked in the source)", () => {
    const assistant = srcOf("assist/assistant.tsx");
    // An answer that lands while Stop is on its way is kept, not dropped: the cancel's answer plays it when the run had
    // already ended (the pill never spins on Working with nothing left to come).
    const fin = between(assistant, "const finish = ", "const announceFiled = ");
    expect(fin).toContain("if (closingWaits(t.run.status, stop)) { closingHeld.current = { exId, t }; return; }");
    const stop = between(assistant, "const stopTurn = () => {", "const askPanel = ");
    expect(stop).toContain("answered(stopAfterCancel(r?.status, r?.terminalReason));");
    expect(stop).toContain('if (stop === "stopped") return;');
    expect(stop).toContain("if (closing?.exId === exId) finish(exId, closing.t, stop);");
    // A hand-off the page saw only after Stop: the panel does not open and nothing says it works (the server's cancel
    // stops the chat run too); a cancel that did not go through hands it over then.
    const hand = between(assistant, "if (tr.handoff?.to) {", "finish(exId, tr);");
    expect(hand).toContain('if (stop === "sending" || stop === "stopped") { if (stop === "sending") handoffHeld.current = { exId, to }; return; }');
    expect(hand.indexOf("handoffHeld.current")).toBeLessThan(hand.indexOf("handOver(exId, to);"));
    expect(stop).toContain("if (handoff?.exId === exId) { handOver(exId, handoff.to); return; }");
    expect(between(assistant, "const handOver = ", "const watchAssist = ")).toContain("toPanel(to);");
  });

  it("Escape, Read aloud, the status region and focus after the pill's Stop (checked in the source)", () => {
    const assistant = srcOf("assist/assistant.tsx");
    // What the person went to while the pill is up takes its own Escape first (a mic listening in the panel or the
    // Agent page composer, or a menu, a dialog or a field they went to in this turn); the bubble phase closes the
    // cursor's only if nothing there took the key.
    const key = between(assistant, "const onKey = (e: KeyboardEvent) => {", "const onAgentEscape = ");
    expect(key).toContain("const page = !!document.querySelector(MIC_LISTENING) || (wentOut.current === seq.current && onPageLayer(e));");
    expect(key).toContain('if (layer === "page") { pageFirst = e; return; }');
    expect(key.indexOf('if (layer === "page")')).toBeLessThan(key.indexOf("e.stopPropagation();"));
    const pageEsc = between(assistant, "const onAgentEscape = ", 'window.addEventListener("keydown", onKey');
    expect(pageEsc).toContain("if (!deferred && !agentModeRef.current) return;");
    expect(pageEsc).toContain("if (!escapeLeavesAgentMode({ handled: e.defaultPrevented, inLayer, panelListening: !!document.querySelector(MIC_LISTENING) })) return;");
    // Read aloud closes the card's own mic before Weft speaks (capture is closed while Weft speaks).
    const read = between(assistant, "const readAloud = () => {", "const replyThread");
    expect(read.indexOf("listening.current.cancel(); listening.current = null;")).toBeGreaterThan(-1);
    expect(read.indexOf("listening.current.cancel();")).toBeLessThan(read.indexOf("void cardLine().then((line) => say(line));"));
    expect(read).toContain('setFollowUntil((f) => (f === null ? f : "ended"));');
    // A new question owns the one status region: the last ring goes, and the label its own region said goes with it
    // (the ring says its label itself since the arrow and its bubble went, Nitish 2026-10-27).
    expect(between(assistant, "const ask = async (", "const exId = ++seq.current;")).toContain("setPointer(null); setWalk(null);");
    // The pill that turns into its stopped button takes focus there when focus was in it, also when the focused Stop
    // went with the working line (focus then falls to the page body).
    const pill = between(assistant, "export function StatusPill(", "export function CardHeader(");
    expect(pill).toContain("queueMicrotask(() => { if (from.isConnected) focusIn.current = false; });");
    expect(pill).toContain('if (b.closest("[data-assist-ui]")?.contains(a) || (focusIn.current && (!a || a === document.body))) b.focus({ preventScroll: true });');
    expect(pill.match(/onFocus=\{onFocus\} onBlur=\{onBlur\}/g)).toHaveLength(2);
  });

  it("is about the thing agent mode outlined when it is no record: the start carries it as the focused control and names the chip", () => {
    const ctx = srcOf("assist/context.ts");
    expect(ctx.slice(ctx.indexOf("export function agentStart("))).toContain("const el = thingAt(at.x, at.y, route);");
    expect(ctx).toContain("return { ...start, focus: el, thing: { el, kind: kindOf(el),");
    const assistant = srcOf("assist/assistant.tsx");
    expect(assistant).toContain("setAbout(start.under ?? (start.thing ? { kind: start.thing.kind, label: start.thing.label } : null));");
  });

  it("the Agent page's reading pane and the dimmed backdrop are panel surfaces: their clicks are theirs, never asked about", () => {
    expect(PANEL_SURFACES.split(",")).toEqual(["[data-agent-panel]", "[data-agent-panel-overlay]", "[data-agent-surface]"]);
  });
});
