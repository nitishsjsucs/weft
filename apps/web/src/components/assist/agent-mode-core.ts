// Agent mode at the cursor, the pure parts (UI revamp, Nitish 2026-10-26, feature 1; contracts ext/agent-mode.ts).
// The right button is the way in: a quick press starts agent mode at once (no menu), holding it talks (push-to-talk,
// sent on release), and a second press soon after the first listens hands-free (pauses never send; a second double
// right-click or Enter sends). Here are the gesture's state machine (driven with times, as vitest does), what listens
// how, the cue beside the cursor, the agent cursor's CSS value and which right-clicks are the assistant's at all.
import { DOUBLE_RIGHT_MS, DOUBLE_RIGHT_SLOP, isDoubleRightClick, type Press } from "./right-click";

/** A press held this long is push-to-talk; released sooner, it was a quick right-click (agent mode only). */
export const HOLD_TO_TALK_MS = 300;
/** Hands-free listening stops after this much silence and keeps the words unsent. */
export const HANDS_FREE_QUIET_MS = 60_000;
/** Hands-free listening's longest turn (then it stops and keeps the words, as for a long quiet). */
export const HANDS_FREE_MAX_MS = 180_000;
/** Push-to-talk's longest hold. */
export const HOLD_MAX_MS = 120_000;

/** How each way of talking listens: a pause never sends; the person does (release, a double right-click, Enter). */
export const HANDS_FREE_LISTEN = { pauseEnds: false, quietStopMs: HANDS_FREE_QUIET_MS, noSpeechMs: HANDS_FREE_QUIET_MS, maxTurnMs: HANDS_FREE_MAX_MS } as const;
export const HOLD_LISTEN = { pauseEnds: false, quietStopMs: null, noSpeechMs: null, maxTurnMs: HOLD_MAX_MS } as const;
/**
 * Every other listening (the composer's mic, a short answer's follow-up field, the panel's and the Agent page's mic)
 * waits for the person too, as hands-free does: a pause never ends it, the person sends (Send, Enter, the mic again),
 * and a minute of quiet stops it with the words kept for Enter (Nitish, 2026-10-27: "leave it up to the user to choose
 * when to stop transcribing").
 */
export const UNTIL_SENT_LISTEN = HANDS_FREE_LISTEN;

/** Which listening is on: push-to-talk ("hold"), hands-free, or a plain turn the mic button started ("turn"). */
export type VoiceKind = "hold" | "hands-free" | "turn";

/** What a press of the right button does. */
export type PressAction =
  /** Agent mode starts (or moves) here, with the composer about the thing under the cursor. */
  | "enter"
  /** The second press of a double right-click: hands-free listening starts in the composer. */
  | "hands-free"
  /** A double right-click while hands-free listens: the words are sent. */
  | "send"
  /** The first press of what may be a double right-click while hands-free listens: nothing yet. */
  | "wait";

export interface RightButton {
  /** A press; `handsFree`: hands-free listening is on now. */
  press(p: Press, now: { handsFree: boolean }): PressAction;
  /** The hold timer fired at `t`: true when this press is still held and becomes push-to-talk. */
  held(t: number): boolean;
  /** The button came up: "send" when the press was push-to-talk (release sends), else null. */
  release(t: number): "send" | null;
  /** Whether the current press is push-to-talk. */
  readonly talking: boolean;
  reset(): void;
}

/**
 * The right button's gesture. A press starts agent mode at once, so a single right-click has no delay; held for
 * HOLD_TO_TALK_MS it turns into push-to-talk, and a second press within DOUBLE_RIGHT_MS and DOUBLE_RIGHT_SLOP px of a
 * quick first one into hands-free. While hands-free listens, a double right-click sends and a single press does
 * nothing. A held press never starts a double.
 */
export function createRightButton(windowMs = DOUBLE_RIGHT_MS, slop = DOUBLE_RIGHT_SLOP, holdMs = HOLD_TO_TALK_MS): RightButton {
  let last: Press | null = null;
  let down: number | null = null;
  let talking = false;
  return {
    press(p, now) {
      const double = isDoubleRightClick(last, p, windowMs, slop);
      if (now.handsFree) {
        if (double) { last = null; return "send"; }
        last = p;
        return "wait";
      }
      if (double) { last = null; down = null; talking = false; return "hands-free"; }
      last = p;
      down = p.t;
      talking = false;
      return "enter";
    },
    held(t) {
      if (down === null || talking || t - down < holdMs) return false;
      talking = true;
      last = null;
      return true;
    },
    release() {
      const was = talking;
      down = null;
      talking = false;
      return was ? "send" : null;
    },
    get talking() { return talking; },
    reset() { last = null; down = null; talking = false; },
  };
}

/** The cue beside the cursor while agent mode is on. */
export type AgentCue = "talk" | "listen" | "think" | "mode";
/**
 * Push-to-talk shows "Talking… release to send" with the level bars; hands-free listening the level bars; a turn that
 * works a small spinner; otherwise the "Agent mode · Esc to leave" pill. Nothing outside agent mode.
 */
export function agentCue(s: { agentMode: boolean; listening: VoiceKind | null; thinking: boolean }): AgentCue | null {
  if (!s.agentMode) return null;
  if (s.listening === "hold") return "talk";
  if (s.listening) return "listen";
  if (s.thinking) return "think";
  return "mode";
}

/** The agent cursor's hotspot: the tip of the arrow (the icon's path starts there, at about 4,4 of its 24 px box). */
export const AGENT_CURSOR_HOTSPOT = { x: 4, y: 4 } as const;
/**
 * The CSS cursor value for the agent cursor, from the icon's own rendered SVG markup (lucide's MousePointer2, drawn
 * by lucide-react with the agent stroke and a white fill): a data URI with the hotspot at the tip, falling back to
 * the default arrow where a custom cursor cannot show.
 */
export function agentCursorValue(svg: string): string {
  const markup = svg.includes("xmlns=") ? svg : svg.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"');
  return `url("data:image/svg+xml,${encodeURIComponent(markup)}") ${AGENT_CURSOR_HOTSPOT.x} ${AGENT_CURSOR_HOTSPOT.y}, default`;
}

/**
 * Whether the browser runs on macOS (or iOS), where a Control-click is a right-click. Elsewhere Control and left-click
 * is the browser's own modified click (open a link in a new tab), never the assistant's. Reads the platform the
 * browser reports (`navigator.userAgentData.platform`, else `navigator.platform`).
 */
export function isMacPlatform(nav: { platform?: string; userAgentData?: { platform?: string } } | null | undefined): boolean {
  return /mac|iphone|ipad|ipod/i.test(nav?.userAgentData?.platform || nav?.platform || "");
}

/** The parts of a right press the assistant reads. */
export interface RightPressInfo {
  /** button 2, or on macOS button 0 with Control (a Control-click there is a right-click). */
  button: number; ctrlKey: boolean; shiftKey: boolean;
  /** The browser runs on macOS (isMacPlatform). */
  mac: boolean;
  /**
   * The press was in a page field (an input, a text area, a select, editable text), or in the assistant's own UI (the
   * guided tour's card counts: its clicks are the tour's). A running tour leaves right-clicks to the assistant, so a
   * person taking the tour asks the agent themselves.
   */
  inField: boolean; inOwnUi: boolean;
  /** Hands-free listening is on (its second double right-click may land anywhere, the dialogue too). */
  handsFree: boolean;
}
/** A press of the right button (or, on macOS, a Control-click). */
export const isRightPress = (e: Pick<RightPressInfo, "button" | "ctrlKey" | "mac">): boolean => e.button === 2 || isControlClick(e);
/**
 * Whether a right press is the assistant's: never with Shift (the browser's own menu), never in
 * a page field (the browser's menu has paste and spelling there), and in the assistant's own surfaces only while
 * hands-free listens.
 */
export function rightPressIsOurs(e: RightPressInfo): boolean {
  if (!isRightPress(e) || e.shiftKey) return false;
  if (e.handsFree) return true;
  return !e.inField && !e.inOwnUi;
}

/**
 * The agent panel and the overlays it opens. Its menus and hover cards render in portals on the body, outside the
 * panel, so they carry data-agent-panel-overlay: agent mode treats them as the panel (their clicks are theirs).
 * data-agent-surface marks what stands for the panel without being the assistant's own (the screen map still reads
 * it): the Agent page's reading pane and composer (the page follows the panel's anatomy, its Approve, Copy and Retry
 * work in agent mode as the panel's do) and the dimmed backdrop of the overlay panel (a click there closes the panel).
 */
export const PANEL_SURFACES = "[data-agent-panel],[data-agent-panel-overlay],[data-agent-surface]";

/** The parts of a left click agent mode reads. */
export interface AgentClickInfo {
  button: number; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; trusted: boolean; inOwnUi: boolean;
  /** In the agent panel, or in a menu or hover card the panel opened (they render in portals, marked as the panel's). */
  inPanel: boolean;
  /** On a link (inside an `a[href]`). */
  onLink: boolean;
  /** The browser runs on macOS (isMacPlatform): a Control-click there is a right-click. */
  mac: boolean;
}
/**
 * Whether agent mode takes a click on the page (asks about what was clicked instead): a left click a person made,
 * outside the assistant's own surfaces and the agent panel. Only a link keeps a modified click (Command, or Control
 * on Windows and Linux, opens it in a new tab; Shift and Alt too); on anything else a modified click is asked about,
 * so no page control fires. On macOS a Control-click is a right-click (the right button's own path).
 */
export function agentModeTakesClick(e: AgentClickInfo): boolean {
  if (!e.trusted || e.button !== 0 || (e.ctrlKey && e.mac) || e.inOwnUi || e.inPanel) return false;
  return !((e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) && e.onLink);
}

/** Farther than this between the press and the click, it was a drag (a text selection), not a click to ask about. */
export const AGENT_CLICK_SLOP = 4;
/**
 * Whether a click agent mode would take was a drag instead: the pointer moved more than AGENT_CLICK_SLOP px since the
 * press, or the press made a new text selection (`selectionMade`: not collapsed, and not the one before the press). A drag selects text as usual (so Cmd+C copies) and asks nothing.
 */
export function agentClickWasDrag(down: { x: number; y: number } | null, up: { x: number; y: number }, selectionMade: boolean): boolean {
  if (selectionMade) return true;
  return !!down && Math.hypot(up.x - down.x, up.y - down.y) > AGENT_CLICK_SLOP;
}

/**
 * A Control left-click (button 0 with Control) on macOS, where it is a right-click: the assistant's. On Windows and
 * Linux it is the browser's own modified click (a link opens in a new tab), so it is not a right press there.
 */
export const isControlClick = (e: Pick<RightPressInfo, "button" | "ctrlKey" | "mac">): boolean => e.mac && e.button === 0 && e.ctrlKey;
/**
 * The events a Control left-click the assistant took still owes. macOS turns that press into a context menu and fires
 * no click, but a browser or a driver can still follow it with a real pointerup, mouseup and click, which would press
 * the page control under it (an Approve, a Delete) while the composer opens beside it. Those are swallowed, so a
 * Control-click never both asks and acts: until the click, or for MENU_AFTER_PRESS_MS after the release (a held
 * push-to-talk press releases late). The next press the assistant does not take ends it (often no click ever comes).
 */
export interface ControlClickGuard {
  /** The assistant took a Control left-click at `t`. */
  taken(t: number): void;
  /** That press came up at `t`. */
  released(t: number): void;
  /** A press the assistant did not take: nothing is owed any more. */
  other(): void;
  /** A pointerup, mouseup or click at `t`: true when it belongs to the taken press (swallow it). A click ends it. */
  swallows(type: string, t: number): boolean;
}
export function createControlClickGuard(windowMs = MENU_AFTER_PRESS_MS): ControlClickGuard {
  let since: number | null = null;
  let up = false;
  return {
    taken(t) { since = t; up = false; },
    released(t) { if (since !== null) { since = t; up = true; } },
    other() { since = null; },
    swallows(type, t) {
      if (since === null) return false;
      if (up && t - since > windowMs) { since = null; return false; }
      if (type === "click") since = null;
      return true;
    },
  };
}

/** The context menu event that follows a press the assistant took is the assistant's too, for at most this long. */
export const MENU_AFTER_PRESS_MS = 1_500;
/**
 * The context menu owed to a right press the assistant took. macOS and Linux fire contextmenu on the press, Windows on
 * the release, so a held push-to-talk press is followed by its menu event after the hold. The owed menu is swallowed
 * once, within MENU_AFTER_PRESS_MS of the press or of the release, whichever is later; a menu with nothing owed (the
 * keyboard's menu key, or one a script sends) is a press of its own.
 */
export interface MenuGuard {
  /** The assistant took a right press at `t`. */
  taken(t: number): void;
  /** That press came up at `t`. */
  released(t: number): void;
  /** A contextmenu event at `t`: true when it is the one owed (swallow it, act on nothing). */
  menu(t: number): boolean;
}
export function createMenuGuard(windowMs = MENU_AFTER_PRESS_MS): MenuGuard {
  let owedAt: number | null = null;
  return {
    taken(t) { owedAt = t; },
    released(t) { if (owedAt !== null) owedAt = t; },
    menu(t) {
      const owed = owedAt !== null && t - owedAt < windowMs;
      owedAt = null;
      return owed;
    },
  };
}

/** What agent mode's Escape sees when agent mode is the only thing the assistant holds open. */
export interface AgentEscapeInfo {
  /** Something before the window already handled this Escape (a menu, a dialog, a field, the panel's mic). */
  handled: boolean;
  /** Focus or the target is inside an open layer that closes on Escape (a dialog, a menu, a popover, a listbox). */
  inLayer: boolean;
  /** The agent panel's mic is listening (its Escape cancels that). */
  panelListening: boolean;
}
/** Whether that Escape leaves agent mode: only when no open layer, field or mic on the page takes it first. */
export const escapeLeavesAgentMode = (e: AgentEscapeInfo): boolean => !e.handled && !e.inLayer && !e.panelListening;
