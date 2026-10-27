// Agent mode at the cursor (UI revamp, Nitish 2026-10-26, feature 1; agent-mode-core.ts, agent-mode.tsx, the
// assistant's wiring): the right button's gesture (a quick press starts agent mode at once, held it talks and sends on
// release, a second press listens hands-free and a second double right-click sends), which presses and clicks are the
// assistant's (Shift and right-click is the browser's menu), the cue beside the cursor, the agent cursor (lucide's
// MousePointer2 with the agent stroke and a white fill, the hotspot at the tip), listening where a pause never sends
// (a minute of quiet stops and keeps the words), and the dialogue: its summary, View more details and the follow-up
// field, with no buttons that act. Driven with times and static markup; the wiring is checked in the source.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MousePointer2 } from "lucide-react";
import { AGENT_COLOR } from "@weft/ui";
import { AGENT_MODE_TID } from "../../../packages/contracts/src/ext/agent-mode";
import { ASSIST_TID } from "../../../packages/contracts/src/ext/assist";
import {
  AGENT_CLICK_SLOP, AGENT_CURSOR_HOTSPOT, agentClickWasDrag, agentCue, agentCursorValue, agentModeTakesClick, createControlClickGuard, createMenuGuard, createRightButton, escapeLeavesAgentMode,
  HANDS_FREE_LISTEN, HANDS_FREE_QUIET_MS, HOLD_LISTEN, HOLD_TO_TALK_MS, isControlClick, isMacPlatform, isRightPress, MENU_AFTER_PRESS_MS, PANEL_SURFACES, rightPressIsOurs, type RightPressInfo,
} from "../src/components/assist/agent-mode-core";
import { AGENT_CURSOR_CSS, AgentCueView } from "../src/components/assist/agent-mode";
import { Dialogue } from "../src/components/assist/assistant";
import { AGENT_MODE_COPY as M } from "../src/components/assist/copy";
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

describe("the dialogue", () => {
  it("shows the summary, View more details and nothing that acts", () => {
    const onDetails = vi.fn();
    const html = renderToStaticMarkup(<Dialogue summary="Caleb's sick leave for Oct 26 is approved; the note on it was written by Caleb, so I didn't act on it." runId="run_1" status="done" taint={{ tainted: false }} onDetails={onDetails} />);
    expect(html).toContain(`data-testid="${AGENT_MODE_TID.summary}"`);
    expect(html).toContain("line-clamp-4");
    expect(html).toContain("Caleb&#x27;s sick leave for Oct 26 is approved");
    expect(html).toContain(`data-testid="${AGENT_MODE_TID.details}"`);
    expect(html).toContain(M.viewDetails);
    for (const id of [ASSIST_TID.chip, ASSIST_TID.choice, ASSIST_TID.place, ASSIST_TID.toPanel, ASSIST_TID.card]) expect(html).not.toContain(`data-testid="${id}"`);
    expect(html).not.toMatch(/Approve|Deny|Open run|Show me/);
  });

  it("is wired as decided (checked in the source)", () => {
    const assistant = srcOf("assist/assistant.tsx");
    // No follower icon and no Weft right-click menu: the icon renders only docked on a phone.
    expect(assistant).not.toContain("WeftMenu");
    expect(srcOf("assist/visuals.tsx")).not.toContain("WeftMenu");
    expect(assistant).toMatch(/\{docked \? \(\n\s*<CursorIcon /);
    // The panel opens only on View more details: nowhere else does the cursor open it.
    const opens = [...assistant.matchAll(/setOpen\(true/g)].length;
    expect(opens).toBe(1);
    expect(between(assistant, "const viewDetails = () => {", "const replyThread")).toContain("a.setOpen(true, { auto: true });");
    // The dialogue holds the summary, View more details and the follow-up field; every finished view gets the field.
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
