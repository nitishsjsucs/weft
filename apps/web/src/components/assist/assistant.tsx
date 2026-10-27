"use client";
// The cursor assistant (research/cursor-assistant.md; the conversation spec; the manifest is packages/contracts/src/
// ext/assist.ts; agent mode is ext/agent-mode.ts and agent-mode-core.ts). Mounted once in the app shell, so the
// marketing pages and the portal keep the browser's own menu. It is the quick way into the conversation the docked
// Weft agent panel holds. A quick right-click starts agent mode at once (UI revamp, Nitish 2026-10-26): the cursor
// becomes the agent cursor, a composer opens next to it about the thing under it, the thing under the cursor is
// outlined, and a left click asks about what it clicks instead of clicking the page, until Esc. Holding the right
// button talks (sent on release); a double right-click listens hands-free (pauses never send; a second double
// right-click or Enter sends; Esc cancels; a minute of quiet stops and keeps the words). Shift and right-click is the
// browser's own menu. Ctrl or Cmd J opens the composer from the keyboard, and a phone keeps its docked icon (it has no
// right button). Every question is an `assist` run (POST /v1/agent/runs) in the active thread, with the screen map, the
// cursor context, the records the page holds and the trail, and every turn is written into the panel's thread too.
// The answer is a dialogue next to the cursor: its summary (three to four lines that always say what it is about),
// "View more details", which opens the panel on the full answer (the panel never opens on its own), and a follow-up
// field; the follow-up actions (Show me, approval cards, Open run) are the panel's alone. Voice out reads the summary.
// Nothing moves the page unless the request asked to be shown (the run's show tier, enforced by the server's allowlist
// and again here by tierPlays) or the person presses a "Show me" button in the panel. This component is also the one
// owner of the ask path, the effect queue and voice out, which the panel reaches through bridge.tsx. Nothing here
// approves, submits, saves, deletes, sends or runs anything: a change is a proposal and its approval card, in the
// panel, is the person's to press, and voice never approves.
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ArrowUp, Ear, EarOff, Mic, Sparkles, Square, Volume2, VolumeX, X } from "lucide-react";
import { ShimmerText } from "@weft/ui/components";
import { cn } from "@weft/ui";
import { TID, W3_TOPBAR_SHELL_DOM } from "@weft/contracts";
import {
  ASSIST_ANCHORS, ASSIST_TID, checkIntent, checkRoute, fillSelectors, isShowTier, SHORT_ANSWER,
  type AssistPlace, type AssistRunAccepted, type ClosingChip, type EntityRef, type ShowTier, type WalkStepEffect,
} from "../../../../../packages/contracts/src/ext/assist";
import { AGENT_MODE_TID, fitDialogue } from "../../../../../packages/contracts/src/ext/agent-mode";
import type { Scene } from "../../../../../packages/contracts/src/ext/present";
import { client, errorText, getPrincipal, invalidate, mountedQueries, PRINCIPALS, rawFetch, usePrincipal } from "@/lib/api/hooks";
import { isTerminal, watchRun, type RunWatch } from "@/lib/api/sse";
import { HOSTED } from "@/lib/hosted/flags";
import { normalizePath } from "@/lib/pathname";
import { setUrlState } from "@/lib/url-state";
import { useTour } from "../tour/tour-provider";
import { TourRing } from "../tour/tour-ring";
import { reducedMotion } from "../tour/dom";
import { useAgent } from "../app/agent-context";
import type { Rect } from "../tour/geometry";
import { answerPlain } from "../app/agent/answer";
import { stepSummary } from "../app/agent/run-steps";
import { taintText } from "../app/agent/untrusted";
import { shownTaint, useUntrustedFlagging } from "@/lib/untrusted-flag";
import { selectionFromSearch } from "../app/agent-page/threads";
import { AGENT_MODE_COPY as M, ASSIST_COPY, CONVERSATION_COPY as C, TASK_COPY } from "./copy";
import { agentStart, buildCursor, captureStart, keyboardStart, lastPointer, startCursorTracking, type CursorStart } from "./context";
import { openLayer, OWN, readScreen, selectedText, thingAt, type Registered } from "./dom";
import { applyEffect, type EffectEnv } from "./effects";
import { offeredIntents } from "./intents";
import { presentScenes, setAssistPref, useAssistIcon, useAssistVoice, useKeepListening } from "./prefs";
import { summarizeRecords } from "./records-core";
import {
  agentClickWasDrag, agentCue, agentModeTakesClick, createControlClickGuard, createMenuGuard, createRightButton, escapeLeavesAgentMode, HANDS_FREE_LISTEN, HOLD_LISTEN, UNTIL_SENT_LISTEN,
  HOLD_TO_TALK_MS, isControlClick, isMacPlatform, isRightPress, PANEL_SURFACES, rightPressIsOurs, type VoiceKind,
} from "./agent-mode-core";
import { AgentCueNearCursor, AgentCursor, AgentOutline } from "./agent-mode";
import { chipLabel, effectsToPlay, effectTrailLabel, fitAssistRequest, progressSteps, refusedChange, type AssistTrace } from "./run-core";
import { closingPlays, composing, iconHidden, isAssistHotkey, sheetReserve, stopAfterCancel, type StopState } from "./surface-core";
import { pushTrail, startTrail, syncTrail, trailEvents } from "./trail";
import { AssistPointer, CursorIcon, FloatingCard, InLayer, useLayerHost, useTrackedRect } from "./visuals";
import { browserNoVoiceMessage, browserVoiceInMode, dictationKnown, listen, useVoiceInMode, type Listening } from "./voice-in";
import { CaptionsLine, clockOf, LevelMeter, LevelWave, LiveWords, liveFieldClass, useElapsed, useMicTitle } from "./live-words";
import { primeVoice, speak, stopSpeaking } from "./voice-out";
import { WalkPlayer } from "./walk";
import { IDLE_VIEW, TaskPresenter, type PresenterView } from "./presenter";
import { cardHeld, holdOn, isTakeOver, lastSegment, NO_HOLD, spokenCaption, watching, type CardHold } from "./presenter-core";
import { TaskCard } from "./task-card";
import { useAddAssistNote, useRegisterAssistOwner, type AskOptions } from "./bridge";
import {
  continuesConversation, cursorShape, deicticChips, deicticPlan, dialogueLine, DOCK_MIN_PX, draftTurn, escapeLayer, filedNotice, filedPending, FOLLOW_WINDOW_LISTEN, followWindowListens, KEEP_LISTENING_MS,
  keepTalkingLine, listenCopy, liveFieldHeight, pageOfRoute, panelOverlays, readsDeictic, readsNewQuestion, readsStopWord, runErrorLine, turnVoiceLine, type TurnChips,
} from "./conversation-core";

/** Open layers that close on Escape themselves (a drawer, the command menu, a menu, a popover, a listbox). */
const OPEN_LAYER = "[role=dialog],[role=alertdialog],[role=menu],[role=listbox],[data-radix-popper-content-wrapper]";
/** In agent mode a press on these is cancelled (no focus, no drag, no action); on anything else it may select text. */
const PRESS_KEEPS_NO_DEFAULT = "a[href],button,input,select,textarea,label,summary,img,[role=button],[role=tab],[role=menuitem],[role=checkbox],[role=switch],[role=option],[contenteditable]:not([contenteditable='false']),[draggable='true']";

function useMedia(q: string): boolean {
  const [m, setM] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [q]);
  return m;
}

/** A run is over for the card: finished, or waiting on a person's approval. */
const ended = (s: string | undefined) => isTerminal(s as never) || s === "waiting" || s === "held";
/** A watched run is a narrated task: the lane said so, or its run row or trace does. */
const isTaskWatch = (w: RunWatch | null | undefined): boolean => !!w && (w.run?.mode === "task" || !!w.task || !!(w.trace as AssistTrace | null)?.task);
const traceOf = (w: RunWatch | null): AssistTrace | null => (w?.trace as AssistTrace | null) ?? null;
const AGENT_PAGE = "/app/agent";

/**
 * The height an answer takes at the card's text width (the DOM measure has the final say on a short answer): its
 * plain text in the card's type, off screen.
 */
function measureAnswer(text: string, width: number): number {
  try {
    const el = document.createElement("div");
    el.className = "text-2 leading-[22px] break-words";
    el.style.cssText = `position:fixed;left:-10000px;top:0;width:${width}px;visibility:hidden;pointer-events:none`;
    el.textContent = answerPlain(text);
    document.body.appendChild(el);
    const h = el.getBoundingClientRect().height;
    el.remove();
    return h;
  } catch { return 0; }
}

interface Exchange {
  id: number;
  question: string;
  threadId: string;
  spoken: boolean;
  assistId: string | null;
  assist: RunWatch | null;
  chatId: string | null;
  chat: RunWatch | null;
  /** The run was not started: the error's own text (the line's tooltip), and the line the card shows (runErrorLine). */
  error: string | null;
  errorLine?: string;
  stop: StopState;
  /** "task": a narrated task (or a handoff), held in the panel; "replay": "Show me what happened" on the card. */
  lane: "assist" | "task" | "replay";
  tier: ShowTier | null;
  /** The finished answer's shape for the panel's log (null while it works); the dialogue shows either one. */
  shape: "short" | "long" | null;
  /** "Show me that" with several chips from the previous turn: the dialogue asks which one; the buttons are the panel's. */
  pick: ClosingChip[] | null;
  /**
   * The dialogue's summary when it is not a finished assist answer's (a task or handoff that settled waiting on the
   * changes it filed: its trace's brief), and the run "View more details" opens the panel on.
   */
  summary?: string | null;
  detailsRun?: string | null;
}

/** The API refused the thread a request named (another person's conversation): it answers 404 as if it did not exist. */
const refusedThread = (e: unknown): boolean => (e as { status?: unknown } | null)?.status === 404;

/** While live words arrive, the field grows with them up to four lines; older lines then scroll up. */
function useLiveGrow(field: React.RefObject<HTMLTextAreaElement | null>, on: boolean, text: string, tail: string, linePx = 24, padPx = 8): void {
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    if (!on) { el.style.height = ""; return; }
    el.style.height = "auto";
    el.style.height = `${liveFieldHeight(el.scrollHeight, linePx, padPx)}px`;
    el.scrollTop = el.scrollHeight;
    // The layer that draws the words (LiveWords, laid out before this resize) follows the field's scroll.
    const layer = el.parentElement?.querySelector<HTMLElement>(`[data-testid="${ASSIST_TID.liveWords}"]`);
    if (layer) layer.scrollTop = el.scrollTop;
  }, [field, on, text, tail, linePx, padPx]);
}
interface Pointing { key: number; target: HTMLElement; label: string; from: { x: number; y: number }; done: () => void }

/**
 * A modal app menu (a Radix dropdown such as the persona menu) traps focus and turns the page's pointer events off, so
 * the assistant's composer could not be clicked or typed into beside it: it is closed first, as a right-click outside
 * it would close it (a right-click, so Radix leaves focus where the assistant puts it).
 */
function closeAppMenu(): void {
  if (![...document.querySelectorAll("[role=menu][data-state=open]")].some((m) => !m.closest("[data-assist-ui]"))) return;
  try { document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 2, pointerType: "mouse" })); } catch { /* old engine */ }
}

/** What the composer's About chip names: a record (its entity), or a control agent mode outlined (no entity). */
type AboutRef = Pick<EntityRef, "kind" | "label"> & { entity?: string };

/**
 * A mic on the page that is listening: the agent panel's, or the Agent page composer's. Its own Escape cancels it, so
 * agent mode's Escape waits for it (the assistant's listener runs first, and the mic's ignores a handled key).
 */
const MIC_LISTENING = "[data-agent-panel][data-listening],[data-agent-page-composer][data-listening]";

/** Focus is on nothing (the page body) or on one of the assistant's own surfaces, so closing them may move it back. */
const focusIsOurs = (): boolean => {
  const a = document.activeElement;
  return !a || a === document.body || !!a.closest("[data-assist-ui]");
};

/** The focused element worth returning to (not the page body, not the assistant's own surfaces). */
const focusedNow = (): HTMLElement | null => {
  const a = document.activeElement;
  return a instanceof HTMLElement && a !== document.body && !a.closest("[data-assist-ui]") ? a : null;
};

/**
 * The panel's composer, when the panel overlays the page: focus that would go back behind the modal overlay goes here
 * instead (a keyboard user would be outside the dialog, among controls nobody can see).
 */
const panelComposer = (): HTMLElement | null =>
  document.getElementById(W3_TOPBAR_SHELL_DOM.agentPanel)?.querySelector<HTMLElement>(`[data-testid="${TID.agentComposer}"]`) ?? null;

export function CursorAssistant({ pathname }: { pathname: string }) {
  const router = useRouter();
  const tour = useTour();
  const agent = useAgent();
  const agentRef = useRef(agent);
  agentRef.current = agent;
  const addPanelNote = useAddAssistNote();
  const iconOn = useAssistIcon();
  const voiceOn = useAssistVoice();
  const keepListening = useKeepListening();
  const docked = useMedia("(hover: none) and (pointer: coarse)");
  const sheet = useMedia("(max-width: 767px)");
  const host = useLayerHost();

  const [phase, setPhase] = useState<"idle" | "composer" | "card">("idle");
  const [at, setAt] = useState<{ x: number; y: number }>({ x: 120, y: 120 });
  /** Agent mode (a quick right-click starts it, Esc ends it): the agent cursor, the outline, click to ask. */
  const [agentMode, setAgentMode] = useState(false);
  const agentModeRef = useRef(agentMode);
  agentModeRef.current = agentMode;
  /** What agent mode outlines under the cursor. */
  const [outlined, setOutlined] = useState<Element | null>(null);
  /** Which listening is on (push-to-talk, hands-free, or a turn the mic started), for the cue and for what ends it. */
  const [listenKind, setListenKindNow] = useState<VoiceKind | null>(null);
  const listenKindRef = useRef<VoiceKind | null>(null);
  const setListenKind = (k: VoiceKind | null) => { listenKindRef.current = k; setListenKindNow(k); };
  /** The person asked to send what hands-free or push-to-talk heard (release, a double right-click, Enter). */
  const sendAsked = useRef(false);
  /**
   * Words hands-free or push-to-talk heard and kept unsent (a minute of quiet): Enter sends them as spoken, as long as
   * nobody typed over them (a spoken decision stays refused in code however it is sent).
   */
  const keptVoice = useRef<string | null>(null);
  const spokenIfKept = (t: string): boolean => keptVoice.current !== null && t.trim() === keptVoice.current;
  /** What a screen reader hears as agent mode starts and ends. */
  const [modeSaid, setModeSaid] = useState("");
  /** What the composer is about: a record, or the control agent mode outlined (no entity). */
  const [about, setAbout] = useState<AboutRef | null>(null);
  /** The composer continues the active conversation (the Continues chip); its X starts a new one. */
  const [continuing, setContinuing] = useState(false);
  /** The composer answers a task that ended on a question (the task chip). */
  const [replying, setReplying] = useState(false);
  const [text, setText] = useState("");
  const textRef = useRef(text);
  textRef.current = text;
  /** The live words' tentative tail (drawn in gray at the end of `text` while listening). */
  const [tail, setTail] = useState("");
  /** The microphone's level for the meter, while live captions listen. */
  const [level, setLevel] = useState<number | null>(null);
  const [voice, setVoice] = useState<"idle" | "listening" | "transcribing">("idle");
  // Numbered, so the same note again (a second try with no microphone) is written again and read out again.
  const [voiceNote, setVoiceNoteNow] = useState<VoiceNote | null>(null);
  const noteN = useRef(0);
  const setVoiceNote = (t: string | null) => setVoiceNoteNow(t ? { text: t, n: ++noteN.current } : null);
  const [exchange, setExchange] = useState<Exchange | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [pointer, setPointer] = useState<Pointing | null>(null);
  // What the pointer showed, for screen readers: written into the card's status region once it arrives.
  const [said, setSaid] = useState("");
  const [walk, setWalk] = useState<WalkStepEffect[] | null>(null);
  // Each walkthrough is its own player (its key): a second one in the same run starts at its step 1.
  const [walkKey, setWalkKey] = useState(0);
  const [speech, setSpeech] = useState<string | null>(null);
  /** Weft is speaking (Stop talking, Escape's first layer, the manual barge-in of a right-click). */
  const [talking, setTalking] = useState(false);
  /** The opt-in follow-up window after a spoken answer: when it ends, or "ended" once it closed. */
  const [followUntil, setFollowUntil] = useState<number | "ended" | null>(null);
  /** The words in the live text were clicked into or typed over: the end of the turn does not send them. */
  const [edited, setEdited] = useState(false);
  const editedRef = useRef(false);
  editedRef.current = edited;
  // "Show me what happened": a narrated task's scenes again, on the card.
  const [taskView, setTaskView] = useState<PresenterView>(IDLE_VIEW);
  /** On a phone, the replay's sheet folds to a two-line strip ("Show less") and opens again when tapped. */
  const [replayFolded, setReplayFolded] = useState(false);
  const principal = usePrincipal();
  const admin = (PRINCIPALS as readonly { id: string; role: string }[]).find((x) => x.id === principal)?.role === "admin";

  const startRef = useRef<CursorStart>({ under: null, selection: null, focus: null });
  const registry = useRef<Map<number, Registered>>(new Map());
  const ctrl = useRef(new AbortController());
  /** The panel's turns have their own signal: closing the card never stops what a panel turn shows. */
  const panelCtrl = useRef(new AbortController());
  const seq = useRef(0);
  const stops = useRef<(() => void)[]>([]);
  const panelStops = useRef<(() => void)[]>([]);
  const handled = useRef(new Set<string>());
  const played = useRef(new Set<string>());
  const queue = useRef<Promise<void>>(Promise.resolve());
  const listening = useRef<Listening | null>(null);
  /** While a spoken question works, live captions listen for "stop" (the working card says so). */
  const ear = useRef<Listening | null>(null);
  const [earOpen, setEarOpen] = useState(false);
  const speakCtrl = useRef<AbortController | null>(null);
  const returnFocus = useRef<Element | null>(null);
  const rightButton = useRef(createRightButton());
  const pointKey = useRef(0);
  /**
   * The previous finished turn's closing chips, with its thread, run, time and person: "show me that" plays its one
   * chip here, with no run, only while the question continues that turn's conversation (deicticChips).
   */
  const lastChips = useRef<TurnChips | null>(null);
  const rememberChips = (t: AssistTrace, threadId: string | null) => {
    const chips = t.closing?.chips ?? [];
    lastChips.current = chips.length ? { chips, threadId, runId: t.run.id, at: Date.now(), principal: getPrincipal() } : null;
  };
  const routerRef = useRef(router);
  routerRef.current = router;
  const exRef = useRef(exchange);
  exRef.current = exchange;
  const atRef = useRef(at);
  atRef.current = at;
  const sheetRef = useRef(sheet);
  sheetRef.current = sheet;
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const talkingRef = useRef(talking);
  talkingRef.current = talking;
  const continuingRef = useRef(continuing);
  continuingRef.current = continuing;
  const replyingRef = useRef(replying);
  replyingRef.current = replying;
  const presenter = useRef<TaskPresenter | null>(null);
  const hover = useRef<CardHold>(NO_HOLD);
  const lastInput = useRef(0);
  const touched = useRef(false);
  const voiceRef = useRef(voiceOn);
  voiceRef.current = voiceOn;
  const keepRef = useRef(keepListening);
  keepRef.current = keepListening;

  // ---- feeders: the pointer and hover trail, the interaction trail ------------------------------------------------
  useEffect(() => startCursorTracking(() => `${normalizePath(window.location.pathname)}${window.location.search}`), []);
  useEffect(() => startTrail(), []);
  useEffect(() => { syncTrail(); setPointer(null); }, [pathname]);

  const addNote = useCallback((t: string) => setNotes((n) => (n.includes(t) ? n : [...n, t])), []);

  const stopWatching = () => { for (const s of stops.current.splice(0)) s(); };
  const closeEar = () => { ear.current?.cancel(); ear.current = null; setEarOpen(false); };
  const quiet = () => { speakCtrl.current?.abort(); speakCtrl.current = null; stopSpeaking(); setTalking(false); setSpeech(null); };

  /** The replay ends: its scenes stop, its rings and pointer go. */
  const endPresenter = () => {
    presenter.current?.dispose();
    presenter.current = null;
    hover.current = NO_HOLD;
    setTaskView(IDLE_VIEW);
  };

  /**
   * Ends everything the cursor has open: effects in flight, listening, speech, the pointer, the card. Agent mode itself
   * stays on until Esc (leaveAgentMode).
   * `keepSpeech`: a line Weft is saying goes on to its end (a phone's long answer, whose sheet closes for the panel).
   */
  const closeAll = useCallback((restore = true, opts: { keepSpeech?: boolean } = {}) => {
    ctrl.current.abort();
    ctrl.current = new AbortController();
    stopWatching();
    listening.current?.cancel();
    listening.current = null;
    setListenKind(null);
    sendAsked.current = false;
    keptVoice.current = null;
    closeEar();
    if (!opts.keepSpeech) quiet();
    seq.current++;
    // An assist run still working is interrupted. One that handed off before its end was seen is cancelled too: the
    // server stops the chat run it opened, since the person never saw that handoff. Once the handoff is known the chat
    // run keeps going in the panel.
    const e = exRef.current;
    const seen = e?.assist?.run;
    if (e?.assistId && !e.chatId && (!ended(seen?.status) || seen?.terminalReason === "HANDED_OFF")) void client.post("/v1/agent/runs/:id/cancel", { params: { id: e.assistId } }).catch(() => undefined);
    endPresenter();
    setExchange(null);
    setPhase("idle"); setPointer(null); setSaid(""); setWalk(null); setNotes([]); setVoice("idle"); setVoiceNote(null); setText(""); setTail(""); setLevel(null); setReplying(false); setContinuing(false);
    setFollowUntil(null); setEdited(false);
    const back = returnFocus.current;
    returnFocus.current = null;
    // Only from the assistant's own surfaces (or nowhere): a field the person moved to while the card was open keeps it.
    // While the panel overlays the page (a modal dialog), the page behind it is out of reach: focus goes into the
    // panel instead of back to a control behind the backdrop.
    if (!restore || !focusIsOurs()) return;
    if (panelOverlays({ width: window.innerWidth, open: agentRef.current.open, agentPage: normalizePath(window.location.pathname) === AGENT_PAGE })) { panelComposer()?.focus({ preventScroll: true }); return; }
    if (back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** Agent mode ends: the normal cursor and clicks come back, and what it had open closes. */
  const leaveAgentMode = useCallback((restore = true) => {
    closeAll(restore);
    if (!agentModeRef.current) return;
    agentModeRef.current = false;
    setAgentMode(false);
    setOutlined(null);
    setModeSaid(M.srLeft);
  }, [closeAll]);
  useEffect(() => { if (tour.active) leaveAgentMode(false); }, [tour.active, leaveAgentMode]);
  // While agent mode is on the root element says so: the agent cursor's rules (agent-mode.tsx) apply to the page.
  useEffect(() => {
    const root = document.documentElement;
    if (agentMode) root.setAttribute("data-agent-mode", ""); else root.removeAttribute("data-agent-mode");
    return () => root.removeAttribute("data-agent-mode");
  }, [agentMode]);
  // Leaving the app shell ends everything: watches, the microphone, speech, effects, and an assist run still working.
  useEffect(() => () => { closeAll(false); for (const s of panelStops.current.splice(0)) s(); panelCtrl.current.abort(); }, [closeAll]);

  const routeNow = () => `${normalizePath(window.location.pathname)}${window.location.search}`;
  const onAgentPage = () => normalizePath(window.location.pathname) === AGENT_PAGE;

  /**
   * `returnTo`: where focus goes when the composer or its card closes (what had focus before the right-click). `agent`:
   * the composer opens in agent mode (a right-click, a click in agent mode), which then lasts until Esc.
   */
  const openComposer = useCallback((point: { x: number; y: number }, start: CursorStart, opts: { listen?: VoiceKind; returnTo?: HTMLElement | null; agent?: boolean } = {}) => {
    const focus = opts.returnTo !== undefined ? opts.returnTo : focusedNow();
    if (opts.agent && !agentModeRef.current) { agentModeRef.current = true; setAgentMode(true); setModeSaid(M.srEntered); }
    closeAppMenu();
    closeAll(false);
    const a = agentRef.current;
    // A task in this conversation that ended on a question: what is typed next is its answer (the server continues
    // the task in the same thread). Else, within 10 minutes of the last turn, the question continues the conversation.
    setReplying(a.replyTask);
    setContinuing(!a.replyTask && (onAgentPage() ? selectionFromSearch(window.location.search).kind === "thread" : continuesConversation({ threadId: a.activeThreadId, lastTurnAt: a.lastTurnAt }, Date.now())));
    returnFocus.current = focus;
    startRef.current = start;
    setAt(point);
    setAbout(start.under ?? (start.thing ? { kind: start.thing.kind, label: start.thing.label } : null));
    setPhase("composer");
    if (opts.listen) startListening("", opts.listen);
  }, [closeAll]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- effects ---------------------------------------------------------------------------------------------------
  const pointerFrom = () => { const p = lastPointer(); return p ? { x: p.x + 18, y: p.y + 22 } : { ...atRef.current }; };
  /** The room the phone's bottom sheet takes, at its largest, so a target is brought into view above it. */
  const sheetRoom = () => (sheetRef.current && phaseRef.current !== "idle" ? sheetReserve(window.innerHeight) : 0);
  /** Below the docked width the panel covers the page: it closes before anything on the page is shown. */
  const clearOverlay = (): boolean => {
    if (window.innerWidth >= DOCK_MIN_PX || !agentRef.current.open) return false;
    agentRef.current.setOpen(false);
    return true;
  };
  /**
   * An effect's world, fixed when the effect is queued: the run's signal and its screen map registry. Once that run is
   * dismissed or a new question starts, its signal is aborted, so a queued or running effect moves, points, opens and
   * notes nothing more, and never resolves its @n against another page's map.
   */
  const env = (signal: AbortSignal, reg: Map<number, Registered>, note: (t: string) => void): EffectEnv => ({
    here: routeNow,
    push: (href) => { if (!signal.aborted) routerRef.current.push(href); },
    registry: reg,
    point: (el, label) => (signal.aborted ? Promise.resolve() : new Promise<void>((resolve) => {
      const done = () => resolve();
      setSaid("");
      setPointer({ key: ++pointKey.current, target: el, label, from: pointerFrom(), done });
      // The glide is 420 ms; a pointer that never reports arriving (a hidden tab) does not hold the queue.
      setTimeout(done, 1_500);
      signal.addEventListener("abort", done, { once: true });
    })),
    note: (t) => { if (!signal.aborted) note(t); },
    // A walkthrough rings its own steps: a point played before it in the same run leaves with its ring and label.
    walk: (steps) => { if (!signal.aborted) { setPointer(null); setWalkKey((k) => k + 1); setWalk(steps); } },
    signal,
    sheetRoom,
  });
  /** Queues an effect with its run's signal and registry as they are now; it is skipped if that run ended by then. */
  const enqueue = (key: string, e: EffectEnv, run: (e: EffectEnv) => Promise<void>) => {
    if (played.current.has(key)) return;
    played.current.add(key);
    queue.current = queue.current.then(() => (e.signal.aborted ? undefined : run(e))).catch(() => undefined);
  };
  /**
   * The run's settled, grounded effects, fenced by its show tier (tierPlays: nothing on "none", only a ring on
   * "locate"), the second guard after the server's allowlist. A run with no tier recorded plays nothing.
   */
  const play = (runId: string, w: RunWatch, tier: ShowTier | null, e: EffectEnv, note: (t: string) => void, onCleared?: () => void) => {
    for (const p of effectsToPlay(w.steps, isTerminal(w.run?.status), tier)) {
      enqueue(`${runId}:${p.n}`, e, async (x) => {
        if (clearOverlay()) onCleared?.();
        await applyEffect(p.effect, x);
        if (x.signal.aborted) return;
        const line = effectTrailLabel(p.effect, !!w.run?.tainted);
        if (line) pushTrail("effect", line);
      });
    }
    if (refusedChange(w.steps)) note(ASSIST_COPY.refused);
  };

  /** A chip's show, checked again here against the manifest (a global intent, a route in the nav registry). */
  const playChip = (chip: ClosingChip, note: (t: string) => void = addNote) => {
    const c = checkIntent(chip.intent, chip.params, []);
    if (!c.ok || c.def.scope !== "global") return;
    const r = c.route ? checkRoute(c.route, { hosted: HOSTED }) : null;
    if (r && !r.ok) return;
    const anchor = chip.anchor && Object.hasOwn(ASSIST_ANCHORS, chip.anchor) ? chip.anchor : null;
    const selectors = anchor ? fillSelectors(ASSIST_ANCHORS[anchor]!.selectors, c.params) : [];
    clearOverlay();
    enqueue(`chip:${chip.id}:${++pointKey.current}`, env(ctrl.current.signal, registry.current, note), (e) => applyEffect({ effect: "show", via: "intent", intent: c.def.id, params: c.params, route: r ? r.route : null, anchor, selectors, label: chip.label.slice(0, 40) }, e));
  };
  /** "Take me there": the place's registry route (checked again), then its anchor ringed once the page is open. */
  const playPlace = (place: AssistPlace, note: (t: string) => void = addNote) => {
    const r = checkRoute(place.route, { hosted: HOSTED });
    if (!r.ok) return;
    // An anchor on a control that changes data is never ringed: the page opens, and the person finds the control.
    const anchor = place.anchor && Object.hasOwn(ASSIST_ANCHORS, place.anchor) && !ASSIST_ANCHORS[place.anchor]!.mutating ? place.anchor : null;
    const def = anchor ? ASSIST_ANCHORS[anchor]! : null;
    clearOverlay();
    enqueue(`place:${r.route}:${++pointKey.current}`, env(ctrl.current.signal, registry.current, note), (e) => applyEffect({
      effect: "navigate", route: r.route, target: anchor ? { kind: "anchor", anchor } : null, label: def?.label ?? null, selectors: def ? fillSelectors(def.selectors, {}) : [], hint: null,
    }, e));
  };

  /** Says a line (voice out's chain); resolves true when it was said to the end. */
  const say = useCallback(async (line: string | null | undefined): Promise<boolean> => {
    if (!line) return false;
    speakCtrl.current?.abort();
    const c = new AbortController();
    speakCtrl.current = c;
    setSpeech(null);
    setTalking(true);
    const used = await speak(line, { signal: c.signal, onProgress: (p) => setSpeech(ASSIST_COPY.voiceDownloading(Math.min(100, Math.round((p.loaded / Math.max(1, p.total)) * 100)))) });
    if (speakCtrl.current === c) { speakCtrl.current = null; setTalking(false); }
    if (!c.signal.aborted) setSpeech(used ? null : ASSIST_COPY.voiceUnavailable);
    return !!used && !c.signal.aborted;
  }, []);

  /** The trace once more (its last step may land a moment after the run row says it ended). */
  const readTrace = async (runId: string): Promise<AssistTrace | null> => {
    try {
      const res = await rawFetch(`/api/v1/agent/runs/${encodeURIComponent(runId)}/trace`, { headers: { accept: "application/json", "x-weft-principal": getPrincipal() } });
      return res.ok ? ((await res.json()) as AssistTrace) : null;
    } catch { return null; }
  };

  /** Where a finished answer belongs: the server's shape, and for a short one the DOM measure at the card's text width. */
  const shapeOf = (t: AssistTrace): "short" | "long" => {
    const width = sheetRef.current ? Math.max(200, window.innerWidth - 32 - 24) : SHORT_ANSWER.cardTextPx;
    return cursorShape(t, (text) => measureAnswer(text, width));
  };

  // ---- the opt-in follow-up window ----------------------------------------------------------------------------
  /** After a spoken answer to a spoken question, with the setting on: the mic opens for 8 s; silence closes it quietly. */
  const openFollowWindow = (exId: number, threadId: string) => {
    if (!keepRef.current || seq.current !== exId || phaseRef.current !== "card") return;
    const mode = browserVoiceInMode();
    // Only live words can tell that anyone spoke. A recorded clip would be sent for transcription whether or not
    // anyone did (and come back as "Thank you." for silence, asked as a question): in record mode the window does
    // not open, and the card says how to keep talking.
    if (!followWindowListens(mode)) { setFollowUntil("ended"); return; }
    const until = Date.now() + KEEP_LISTENING_MS;
    setFollowUntil(until);
    setText("");
    setEdited(false);
    sendAsked.current = false;
    let heard = false;
    let me: Listening | null = null;
    const mine = () => listening.current === me;
    // Silence for the whole window closes it without a word; once someone speaks, the turn runs to its own end.
    const timer = setTimeout(() => {
      if (!mine() || heard) return;
      me?.cancel(); listening.current = null; setVoice("idle"); setFollowUntil("ended");
    }, KEEP_LISTENING_MS);
    me = listen({
      onPartial: (t, tl) => { if (!mine()) return; if (t) heard = true; if (editedRef.current) return; setText(t); setTail(tl ?? ""); },
      onSpeech: () => { if (mine()) heard = true; },
      onLevel: (l) => { if (mine()) setLevel(l); },
      onFinal: (t) => {
        clearTimeout(timer);
        if (!mine()) return;
        listening.current = null; setFollowUntil(null); setTail("");
        // Clicked into or typed over: the words stay for Enter.
        if (editedRef.current) { setText((cur) => cur || t); return; }
        // "Never mind", "stop": the window closes, and nothing is asked.
        if (readsStopWord(t)) { setText(""); setFollowUntil("ended"); return; }
        // A pause never sends: listening that ended without the person sending keeps the words for Enter.
        if (!sendAsked.current) { setText(t); setEdited(true); editedRef.current = true; setVoiceNote(M.quietStopped); setFollowUntil("ended"); return; }
        sendAsked.current = false;
        void ask(t, { threadId, spoken: true });
      },
      // A window that heard nothing closes without a word (no "nothing was heard" note), and its tracks stop.
      onError: () => { clearTimeout(timer); if (!mine()) return; listening.current = null; setVoice("idle"); setTail(""); setFollowUntil("ended"); },
      onState: (s) => { if (!mine()) return; setVoice(s); if (s !== "listening") setLevel(null); },
    }, mode, { ...FOLLOW_WINDOW_LISTEN, pauseEnds: false, quietStopMs: UNTIL_SENT_LISTEN.quietStopMs });
    listening.current = me;
  };

  /**
   * A cursor turn is over: the dialogue shows its summary (agent mode, feature 1), short or long alike, with "View more
   * details" for the panel, which never opens on its own; voice out says that summary, never the full answer. Nothing
   * moves the page: what used to play on its own (an approval card ringed in the Inbox) is a button in the panel.
   */
  const finish = (exId: number, t: AssistTrace) => {
    if (seq.current !== exId) return;
    rememberChips(t, exRef.current?.threadId || null);
    const e = exRef.current;
    if (!closingPlays(t.run.status, e?.stop ?? "idle")) return;
    if (t.run.status !== "done" && t.run.status !== "waiting") { agentRef.current.setShape(t.run.id, "long"); return; }
    const shape = shapeOf(t);
    agentRef.current.setShape(t.run.id, shape);
    setExchange((x) => (x && x.id === exId ? { ...x, shape } : x));
    if (voiceRef.current) {
      // The dialogue's summary, which says what waits for a decision from the run's own filed cards.
      const line = turnVoiceLine(t, shape, onAgentPage());
      void say(line).then((done) => { if (done && exRef.current?.id === exId && exRef.current.spoken) openFollowWindow(exId, exRef.current.threadId); });
    }
  };

  /** "Working on it in the panel." (on the Agent page, which has no panel: below). */
  const taskLine = () => (onAgentPage() ? C.workingBelow : C.working);

  /**
   * A task or handoff that settles waiting on the changes it filed says so: voice out speaks the filed line (when it is
   * on and the tab is visible), and, from the pointer, the dialogue shows the run's summary (its trace's brief, which
   * names what waits) in place of its "Working on" line, or on its own when nothing else is open. Counts are the run's
   * own filed cards, still pending. A task from the pointer that ends done shows its summary in the dialogue too, if
   * the dialogue still shows it. `lead`: a panel turn that handed off, whose answer nobody hears otherwise: when the
   * chat run ends done, voice out says its summary (on and visible only, as for the filed line).
   */
  const announceFiled = (runId: string, opts: { pointer: boolean; lead?: boolean }) => {
    let settled = false;
    let stop: (() => void) | null = null;
    /** The dialogue shows this task's "Working on" line now. */
    const showsTask = () => { const x = exRef.current; return phaseRef.current === "card" && x?.lane === "task" && x.chatId === runId; };
    stop = watchRun(runId, (w) => {
      const status = w.run?.status;
      if (settled || !status || !ended(status)) return;
      settled = true;
      queueMicrotask(() => stop?.());
      if (status === "done" && opts.lead) {
        if (!voiceRef.current || document.visibilityState !== "visible") return;
        void (async () => {
          const seen = traceOf(w);
          const t = seen?.run?.summary ? seen : (await readTrace(runId)) ?? seen;
          if (t && voiceRef.current) void say(turnVoiceLine(t, "long", onAgentPage()));
        })();
        return;
      }
      if (status === "done" && opts.pointer) {
        void (async () => {
          const seen = traceOf(w);
          const t = seen?.brief || seen?.run?.summary ? seen : (await readTrace(runId)) ?? seen;
          // A done task with no prose of its own still stops saying it works.
          const line = (t ? dialogueLine(t) : null) ?? M.noWords;
          if (!showsTask()) return;
          const x = exRef.current!;
          setExchange((e) => (e && e.id === x.id ? { ...e, summary: line } : e));
          if (t && voiceRef.current && document.visibilityState === "visible") void say(turnVoiceLine(t, "long", onAgentPage()));
        })();
        return;
      }
      if (status !== "waiting") {
        // A task from the pointer that failed or was stopped: the dialogue no longer says it is working.
        if (status !== "done" && opts.pointer && showsTask()) { const x = exRef.current!; setExchange((e) => (e && e.id === x.id ? { ...e, summary: M.taskEnded(x.question) } : e)); }
        return;
      }
      void (async () => {
        const seen = traceOf(w);
        const t = seen?.cardsFiled ? seen : (await readTrace(runId)) ?? seen;
        const n = filedPending(t);
        const notice = filedNotice(n, onAgentPage());
        if (!notice || document.visibilityState !== "visible") return;
        if (voiceRef.current) void say(notice.voice);
        if (!opts.pointer) return;
        const line = (t ? dialogueLine(t) : null) ?? notice.pointer;
        if (showsTask()) { const x = exRef.current!; setExchange((e) => (e && e.id === x.id ? { ...e, summary: line } : e)); return; }
        if (phaseRef.current !== "idle" || live.current.walk) return;
        const exId = ++seq.current;
        setExchange({ id: exId, question: "", threadId: agentRef.current.activeThreadId ?? "", spoken: false, assistId: null, assist: null, chatId: runId, chat: null, error: null, stop: "idle", lane: "task", tier: null, shape: "long", pick: null, summary: line, detailsRun: runId });
        setPhase("card");
      })();
    });
    panelStops.current.push(() => stop?.());
  };

  /**
   * A task or a handoff is the conversation's: the dialogue says what it works on, and "View more details" opens the
   * panel on it (it never opens on its own). The panel, or the Agent page's feed, is scrolled to the task's turn; focus
   * moves into the panel only when it is already open as a modal overlay below the docked width.
   */
  const toPanel = (runId: string) => {
    const a = agentRef.current;
    a.requestFocus(runId, a.open && !onAgentPage() && window.innerWidth < DOCK_MIN_PX);
    if (voiceRef.current) void say(taskLine());
    announceFiled(runId, { pointer: true });
  };

  const watchAssist = (exId: number, runId: string, tier: ShowTier | null) => {
    // A note an effect leaves is on the card and on the turn in the panel, where a long answer is read.
    const note = (t: string) => { addNote(t); addPanelNote(runId, t); };
    stops.current.push(watchRun(runId, (w) => {
      if (seq.current !== exId) return;
      setExchange((e) => (e && e.id === exId ? { ...e, assist: w } : e));
      play(runId, w, tier, env(ctrl.current.signal, registry.current, note), note);
      const t = traceOf(w);
      if (!t || !isTerminal(t.run.status) || handled.current.has(runId)) return;
      handled.current.add(runId);
      // The answer is in: the microphone that listened for "stop" closes before anything is said.
      closeEar();
      void (async () => {
        let tr: AssistTrace | null = t;
        // HANDED_OFF names the chat run on its terminal step, which may not be in this read yet.
        for (let i = 0; tr && tr.run.terminalReason === "HANDED_OFF" && !tr.handoff?.to && i < 6; i++) {
          await new Promise((r) => setTimeout(r, 300));
          tr = (await readTrace(runId)) ?? tr;
        }
        if (seq.current !== exId || !tr) return;
        if (tr !== t) { setExchange((e) => (e && e.id === exId && e.assist ? { ...e, assist: { ...e.assist, trace: tr } } : e)); play(runId, { ...w, steps: tr.steps, run: tr.run }, tier, env(ctrl.current.signal, registry.current, note), note); }
        invalidate();
        if (tr.handoff?.to) {
          // The handoff's chat run takes the assist run's place in the thread, and the panel holds it.
          const to = tr.handoff.to;
          agentRef.current.replaceRun(runId, to, { task: true, label: exRef.current?.question });
          setExchange((e) => (e && e.id === exId ? { ...e, chatId: to, lane: "task" } : e));
          toPanel(to);
          return;
        }
        finish(exId, tr);
      })();
    }));
  };

  /** The screen as it is now, as an assist request for `text` in `threadId`. */
  const buildRequest = (q: string, threadId: string, opts: { under?: EntityRef | null; source: "cursor" | "panel"; spoken: boolean; start?: CursorStart }) => {
    const path = normalizePath(window.location.pathname);
    const search = window.location.search;
    const read = readScreen(`${path}${search}`, { intents: offeredIntents(path) });
    const start = opts.start ?? { under: null, selection: null, focus: null };
    const cursor = buildCursor({ ...start, under: opts.under !== undefined ? opts.under : start.under }, read.registry, path, search);
    // Where it was asked and whether it was spoken are in the body before it is fitted: the body measured under the
    // cap is the one that is posted.
    const req = fitAssistRequest({ text: q, pageContext: path, threadId, recipe: "assist", source: opts.source, spoken: opts.spoken, assist: { screen: read.screen, cursor, records: summarizeRecords(mountedQueries()), trail: trailEvents() } });
    return { req, registry: read.registry, route: `${path}${search}` };
  };

  /** The thread a cursor question goes to: a reply or a choice names it; on the Agent page, the page's selection. */
  const threadFor = (opts: { threadId?: string }): string => {
    const a = agentRef.current;
    if (opts.threadId) return opts.threadId;
    if (onAgentPage()) {
      const sel = selectionFromSearch(window.location.search);
      if (sel.kind === "thread") return sel.threadId;
      const id = a.newConversation();
      setUrlState({ thread: id, run: null });
      return id;
    }
    if ((continuingRef.current || replyingRef.current) && a.activeThreadId) return a.activeThreadId;
    return a.newConversation();
  };

  /** The conversation a cursor question continues, if any (threadFor without minting one). */
  const continuedThread = (opts: { threadId?: string }): string | null => {
    if (opts.threadId) return opts.threadId;
    if (onAgentPage()) { const sel = selectionFromSearch(window.location.search); return sel.kind === "thread" ? sel.threadId : null; }
    return (continuingRef.current || replyingRef.current) ? agentRef.current.activeThreadId : null;
  };

  /** Asks at the pointer: the page as it is now, sent as an assist run in the conversation. */
  const ask = async (question: string, opts: { threadId?: string; under?: EntityRef | null; spoken?: boolean; choice?: boolean } = {}) => {
    let q = question.trim().slice(0, 4000);
    // A spoken "new question" at the very start begins a fresh conversation; the two words are not sent.
    const nq = readsNewQuestion(q);
    if (nq.fresh && !opts.choice) { q = nq.text; setContinuing(false); setReplying(false); continuingRef.current = false; replyingRef.current = false; opts = { ...opts, threadId: undefined }; }
    if (!q) { if (opts.spoken) setVoiceNote(C.emptyTurn); return; }
    // A spoken "stop" or "never mind" with no turn working (the working card's own Stop path takes it while one works):
    // nothing is asked. The composer it was said into closes; a card keeps its answer.
    if (opts.spoken && !opts.choice && readsStopWord(q)) {
      if (phaseRef.current === "composer") closeAll();
      else { listening.current?.cancel(); listening.current = null; setListenKind(null); setText(""); setTail(""); setVoice("idle"); setFollowUntil((f) => (f === null ? f : "ended")); }
      return;
    }
    // "Show me that" with one chip from the previous turn of this same conversation plays it here: no run, no model
    // call. A chip from an older or another conversation (or another person's) is never played: the words are sent.
    const continued = continuedThread(opts);
    const chips = !opts.choice && readsDeictic(q) ? deicticChips(lastChips.current, { threadId: continued, at: Date.now(), principal: getPrincipal() }) : null;
    const plan = chips ? deicticPlan(chips) : { kind: "run" as const };
    if (plan.kind === "play") { closeAll(true); playChip(plan.chip); return; }
    // Still inside the person's gesture (the send, a choice): a spoken answer may then play when it arrives.
    if (voiceRef.current) primeVoice();
    ctrl.current.abort();
    ctrl.current = new AbortController();
    stopWatching();
    listening.current?.cancel();
    listening.current = null;
    setListenKind(null);
    sendAsked.current = false;
    keptVoice.current = null;
    closeEar();
    quiet();
    setPointer(null); setWalk(null); setNotes([]); setVoice("idle"); setText(""); setTail(""); setLevel(null); setFollowUntil(null); setEdited(false);
    const exId = ++seq.current;
    endPresenter();
    const spoken = !!opts.spoken;
    if (plan.kind === "pick") {
      // The choices are buttons, and buttons are the panel's: the dialogue names them and asks which one (a typed or
      // spoken answer in the follow-up field sends it), and the panel's turn holds the buttons.
      if (continued) {
        const route = routeNow();
        agentRef.current.beginTurn({ text: q, threadId: continued, source: "cursor", spoken, route, page: pageOfRoute(route) });
        agentRef.current.push({ kind: "pick", chips: plan.chips, threadId: continued });
      }
      setExchange({ id: exId, question: q, threadId: continued ?? "", spoken, assistId: null, assist: null, chatId: null, chat: null, error: null, stop: "idle", lane: "assist", tier: null, shape: null, pick: plan.chips, summary: M.which(plan.chips.map((c) => chipLabel(c))) });
      setPhase("card");
      return;
    }
    let threadId = threadFor(opts);
    setContinuing(false); setReplying(false);
    setExchange({ id: exId, question: q, threadId, spoken, assistId: null, assist: null, chatId: null, chat: null, error: null, stop: "idle", lane: "assist", tier: null, shape: null, pick: null });
    setPhase("card");
    try {
      const start = startRef.current;
      const send = (thread: string) => {
        const built = buildRequest(q, thread, { under: opts.under, source: "cursor", spoken, start });
        registry.current = built.registry;
        if (!built.req) throw new Error(C.runFailed);
        agentRef.current.beginTurn({ text: q, threadId: thread, source: "cursor", spoken, route: built.route, page: pageOfRoute(built.route) });
        return client.post("/v1/agent/runs", { body: built.req as never }) as unknown as Promise<AssistRunAccepted>;
      };
      pushTrail("ask", `Asked: ${q}`);
      let res: AssistRunAccepted;
      try { res = await send(threadId); } catch (e) {
        // The API refused the thread (it is not this person's conversation): a new one, said so, and the question once more.
        if (!refusedThread(e) || seq.current !== exId) throw e;
        threadId = agentRef.current.newConversation({ note: C.threadRefused });
        setExchange((x) => (x && x.id === exId ? { ...x, threadId } : x));
        res = await send(threadId);
      }
      // Dismissed before the run was accepted: closeAll had no id to cancel then, so it is cancelled now.
      if (seq.current !== exId) { void client.post("/v1/agent/runs/:id/cancel", { params: { id: res.runId } }).catch(() => undefined); return; }
      const tier = isShowTier(res.show) ? res.show : null;
      agentRef.current.addRun(res.runId, { task: res.lane === "task", source: "cursor", threadId: res.threadId || threadId, label: q });
      if (res.lane === "task") {
        // A task is the panel's from the start: its scenes play only when asked ("Show me what happened"), or with
        // assist.presentScenes on for a task that was itself a request to be shown.
        setExchange((e) => (e && e.id === exId ? { ...e, lane: "task", chatId: res.runId, threadId: res.threadId || threadId, tier } : e));
        toPanel(res.runId);
        if (presentScenes() && (tier === "show" || tier === "walk")) replay(res.runId, { live: true });
        return;
      }
      setExchange((e) => (e && e.id === exId ? { ...e, assistId: res.runId, threadId: res.threadId || threadId, tier } : e));
      watchAssist(exId, res.runId, tier);
      if (spoken) openEar(exId);
    } catch (e) {
      if (seq.current === exId) {
        setExchange((x) => (x && x.id === exId ? { ...x, error: errorText(e) || C.runFailed, errorLine: runErrorLine(e) } : x));
        agentRef.current.pushError(runErrorLine(e), q, errorText(e));
      }
    }
  };

  /** Stop on the working card: the run is cancelled, and the card says nothing else changes. */
  const stopTurn = () => {
    const e = exRef.current;
    const id = e?.assistId ?? e?.chatId;
    if (!e || !id) return;
    const exId = e.id;
    const set = (stop: StopState) => setExchange((x) => (x && x.id === exId ? { ...x, stop } : x));
    set("sending");
    quiet();
    closeEar();
    void client.post("/v1/agent/runs/:id/cancel", { params: { id } }).then((row) => set(stopAfterCancel((row as { status?: string } | null)?.status)), () => set("failed"));
  };

  // ---- the panel's turns (the one ask path; bridge.tsx) ---------------------------------------------------------
  /**
   * A question from the panel's composer: the same assist request about the page beside it, in the conversation the
   * panel shows. Its answer is the panel's (spoken when voice is on: a short one whole, a long one by its lead line);
   * its effects play only as its show tier allows, and close the overlay first so the page can be seen.
   */
  const askPanel = async (question: string, opts: AskOptions) => {
    // The person who asked: a "Viewing as" switch while the request is in flight empties the thread and mints a new
    // conversation, and nothing of this run may land in that one (it is cancelled instead).
    const who = getPrincipal();
    let q = question.trim().slice(0, 4000);
    const a = agentRef.current;
    let threadId = a.activeThreadId;
    const nq = readsNewQuestion(q);
    if (nq.fresh) { q = nq.text; threadId = a.newConversation(); }
    if (!q) return;
    // "Show me that" with chips from the previous turn of this conversation: one plays here, and a note it leaves is on
    // that turn in the panel (the card is not open); several are offered in the panel as "Pick one:".
    const last = lastChips.current;
    const chips = readsDeictic(q) ? deicticChips(last, { threadId, at: Date.now(), principal: getPrincipal() }) : null;
    const plan = chips ? deicticPlan(chips) : { kind: "run" as const };
    if (plan.kind === "play") { playChip(plan.chip, (t) => addPanelNote(last!.runId, t)); return; }
    if (plan.kind === "pick" && threadId) {
      a.beginTurn({ text: q, threadId, source: "panel", spoken: !!opts.spoken, route: routeNow(), page: pageOfRoute(routeNow()) });
      a.push({ kind: "pick", chips: plan.chips, threadId });
      return;
    }
    // A spoken "stop" or "never mind" is never a question, and never cancels anything from here: the panel's own
    // listener stops a turn that works (spokenStopPlan), and a task waiting on approval keeps its own Stop task.
    if (readsStopWord(q) && opts.spoken) return;
    if (voiceRef.current) primeVoice();
    panelCtrl.current.abort();
    panelCtrl.current = new AbortController();
    const signal = panelCtrl.current.signal;
    /** This turn is no longer the panel's: a newer one replaced it, the shell went, or another person is viewing. */
    const gone = () => signal.aborted || getPrincipal() !== who;
    /** A run accepted after the turn was gone: cancelled, as the cursor cancels one dismissed before it was accepted. */
    const drop = (runId: string) => { void client.post("/v1/agent/runs/:id/cancel", { params: { id: runId } }).catch(() => undefined); };
    if (!threadId) threadId = a.newConversation();
    let built = buildRequest(q, threadId, { source: "panel", spoken: !!opts.spoken });
    agentRef.current.beginTurn({ text: q, threadId, source: "panel", spoken: !!opts.spoken, route: built.route, page: pageOfRoute(built.route) });
    if (!built.req) { agentRef.current.pushError(C.runFailed, q); return; }
    let res: AssistRunAccepted;
    try { res = (await client.post("/v1/agent/runs", { body: built.req as never })) as unknown as AssistRunAccepted; } catch (e) {
      if (gone()) return;
      if (!refusedThread(e)) { agentRef.current.pushError(runErrorLine(e), q, errorText(e)); return; }
      // The API refused the conversation (another person's thread): a new one, said so, and the message once more.
      threadId = agentRef.current.newConversation({ note: C.threadRefused });
      built = buildRequest(q, threadId, { source: "panel", spoken: !!opts.spoken });
      agentRef.current.beginTurn({ text: q, threadId, source: "panel", spoken: !!opts.spoken, route: built.route, page: pageOfRoute(built.route) });
      if (!built.req) { agentRef.current.pushError(C.runFailed, q); return; }
      try { res = (await client.post("/v1/agent/runs", { body: built.req as never })) as unknown as AssistRunAccepted; } catch (e2) {
        if (!gone()) agentRef.current.pushError(runErrorLine(e2), q, errorText(e2));
        return;
      }
    }
    const runId = res.runId;
    if (gone()) { drop(runId); return; }
    const tier = isShowTier(res.show) ? res.show : null;
    const runThread = res.threadId || threadId;
    agentRef.current.addRun(runId, { task: res.lane === "task", source: "panel", threadId: runThread, label: q });
    if (res.lane === "task") { if (voiceRef.current) void say(C.working); announceFiled(runId, { pointer: false }); return; }
    // Effects that closed the overlay (below the docked width) took the panel away: the answer, and any note an effect
    // leaves, are then shown at the pointer as well, where the person is looking.
    let cleared = false;
    let shownAt: number | null = null;
    const cardNotes: string[] = [];
    const note = (t: string) => {
      addPanelNote(runId, t);
      if (!cleared || cardNotes.includes(t)) return;
      cardNotes.push(t);
      if (shownAt !== null && shownAt === seq.current) addNote(t);
    };
    const reg = built.registry;
    let done = false;
    const stop = watchRun(runId, (w) => {
      if (gone()) return;
      play(runId, w, tier, env(signal, reg, note), note, () => { cleared = true; });
      const t = traceOf(w);
      if (done || !t || !isTerminal(t.run.status)) return;
      done = true;
      invalidate();
      if (t.run.terminalReason === "HANDED_OFF") {
        // Asked by voice (or with voice on), the handoff says where its answer is, as the task lane and the cursor do.
        if (voiceRef.current) void say(C.working);
        void (async () => {
          let tr: AssistTrace | null = t;
          for (let i = 0; tr && !tr.handoff?.to && i < 6; i++) {
            await new Promise((r) => setTimeout(r, 300));
            if (gone()) return;
            tr = (await readTrace(runId)) ?? tr;
            if (gone()) return;
          }
          if (gone()) return;
          if (tr?.handoff?.to) { agentRef.current.replaceRun(runId, tr.handoff.to, { task: true, label: q }); announceFiled(tr.handoff.to, { pointer: false, lead: true }); }
        })();
        return;
      }
      rememberChips(t, runThread);
      if (t.run.status !== "done" && t.run.status !== "waiting") return;
      const shape = shapeOf(t);
      agentRef.current.setShape(runId, shape);
      if (voiceRef.current) void say(turnVoiceLine(t, shape));
      // Once the effects have played: if they closed the overlay, the answer is shown at the pointer (screen 9).
      void queue.current.then(() => { if (cleared && !gone()) shownAt = answerAtPointer({ question: q, threadId: runThread, spoken: !!opts.spoken, runId, watch: w, tier, shape, notes: cardNotes }); });
    });
    panelStops.current.push(stop);
  };

  /**
   * A panel turn whose effects closed the overlay (a show request below the docked width): its answer opens on the card
   * at a default spot, a short one whole and a long one as the pointer to the panel, with the notes its effects left.
   * Never over something the cursor already holds.
   */
  const answerAtPointer = (x: { question: string; threadId: string; spoken: boolean; runId: string; watch: RunWatch; tier: ShowTier | null; shape: "short" | "long"; notes: readonly string[] }): number | null => {
    if (phaseRef.current !== "idle" || live.current.walk) return null;
    const exId = ++seq.current;
    setAt({ x: Math.max(16, window.innerWidth - 400), y: Math.max(16, window.innerHeight - 360) });
    setNotes([...x.notes]);
    setExchange({ id: exId, question: x.question, threadId: x.threadId, spoken: x.spoken, assistId: x.runId, assist: x.watch, chatId: null, chat: null, error: null, stop: "idle", lane: "assist", tier: x.tier, shape: x.shape, pick: null });
    setPhase("card");
    return exId;
  };

  // ---- "Show me what happened": a narrated task's scenes again, on the card ---------------------------------------
  /** Captions read out by the browser's own voice, only during a replay the person asked for, with voice on. */
  const sayCaption = (line: string | null) => {
    if (!line) return;
    try {
      if (typeof speechSynthesis === "undefined") return;
      speechSynthesis.cancel();
      speechSynthesis.speak(new SpeechSynthesisUtterance(line));
    } catch { /* no voice here */ }
  };
  const spokenScene = useRef<string | null>(null);
  const startPresenter = () => {
    presenter.current?.dispose();
    const p = new TaskPresenter({
      here: routeNow,
      push: (href) => routerRef.current.push(href),
      sheetRoom: () => (sheetRef.current ? sheetReserve(window.innerHeight) : 0),
      // The person asked for this replay: it may move the page (their own input still hands them the screen).
      mayShow: () => true,
      expectRoute: () => undefined,
      left: () => undefined,
      hovered: () => cardHeld(hover.current, touched.current),
      watchingNow: () => watching({ cardOpen: phaseRef.current === "card", visible: document.visibilityState === "visible", mayShow: true, idleMs: Date.now() - lastInput.current }),
      onView: (v) => {
        if (presenter.current !== p) return;
        setTaskView(v);
        if (voiceRef.current && v.replaying && v.scene && v.scene.key !== spokenScene.current && !v.tookOver) { spokenScene.current = v.scene.key; sayCaption(spokenCaption(v.scene.caption, false)); }
      },
    }, { quiet: false, home: routeNow() });
    presenter.current = p;
    setTaskView(p.view);
    return p;
  };
  /** Opens the card on a task's run and plays its latest segment's scenes again (or, `live`, as the run makes them). */
  const replay = (runId: string, opts: { live?: boolean } = {}) => {
    clearOverlay();
    if (!opts.live) closeAll(false);
    const exId = ++seq.current;
    setAt({ x: Math.max(16, window.innerWidth - 400), y: Math.max(16, window.innerHeight - 360) });
    setExchange({ id: exId, question: TASK_COPY.replay, threadId: agentRef.current.activeThreadId ?? "", spoken: false, assistId: null, assist: null, chatId: runId, chat: null, error: null, stop: "idle", lane: "replay", tier: null, shape: null, pick: null });
    setReplayFolded(false);
    setPhase("card");
    const p = startPresenter();
    let started = false;
    stops.current.push(watchRun(runId, (w) => {
      if (seq.current !== exId) return;
      setExchange((e) => (e && e.id === exId ? { ...e, chat: w } : e));
      const t = traceOf(w);
      const scenes: Scene[] = w.scenes ?? t?.scenes ?? [];
      const status = w.run?.status;
      if (opts.live) { p.feed({ scenes, steps: w.steps, tainted: !!w.run?.tainted, working: !status || status === "queued" || status === "running", finale: null, proposals: t?.proposals }); return; }
      if (started || !scenes.length || !t) return;
      started = true;
      p.feed({ scenes, steps: w.steps, tainted: !!w.run?.tainted, working: false, finale: null, proposals: t.proposals });
      p.seen(scenes);
      p.replay(scenes, lastSegment(scenes));
    }));
  };

  // A chip pressed in the panel notes on its own turn there (the card is closed): a missing target is said where it was pressed.
  const panelNote = (key: string | undefined) => (key ? (t: string) => addPanelNote(key, t) : addNote);
  useRegisterAssistOwner({ ask: askPanel, playChip: (c, key) => playChip(c, panelNote(key)), playPlace: (pl, key) => playPlace(pl, panelNote(key)), replay: (id) => replay(id), stopSpeech: () => quiet() });

  // A "Viewing as" switch ends what the cursor holds for the previous person: the card, its run, the chips "show me
  // that" would play, and the panel turns' watches. The conversation itself is reset by AgentProvider.
  const principalSeen = useRef(getPrincipal());
  useEffect(() => {
    const who = getPrincipal();
    if (principalSeen.current === who) return;
    principalSeen.current = who;
    lastChips.current = null;
    closeAll(false);
    for (const s of panelStops.current.splice(0)) s();
    panelCtrl.current.abort();
    panelCtrl.current = new AbortController();
  }, [principal, closeAll]);
  // A new conversation (the panel's +, the sidebar, a fresh thread at the pointer): the old turn's chips are not this one's.
  useEffect(() => {
    if (lastChips.current && lastChips.current.threadId !== agent.activeThreadId) lastChips.current = null;
  }, [agent.activeThreadId]);

  // ---- listening at the pointer ---------------------------------------------------------------------------------
  /**
   * `draft`: what the field holds as listening starts (the composer or the reply field). Typed words are kept: the live
   * words go after them, and the end of the turn leaves the whole for Enter instead of sending only what was said.
   * `kind`: "turn" (the mic button: a pause ends the turn and sends it), "hold" (push-to-talk, sent on release) or
   * "hands-free" (sent by a second double right-click or Enter). For the last two a pause never sends: whatever ends
   * the listening without the person sending it (a minute of quiet, the cap, a lost microphone) keeps the words for Enter.
   */
  const startListening = (draft: string = textRef.current, kind: VoiceKind = "turn") => {
    const mode = browserVoiceInMode();
    const typed = draftTurn(draft);
    setVoiceNote(null);
    setEdited(false);
    // Before health has answered (the first gesture in the page), listen waits for it and works the mode out again.
    if (mode === "none" && dictationKnown()) { setVoiceNote(browserNoVoiceMessage()); return; }
    listening.current?.cancel();
    // Capture is closed while Weft speaks (no barge-in on the speaker until echo cancellation is measured).
    quiet();
    if (voiceRef.current) primeVoice();
    sendAsked.current = false;
    setListenKind(kind);
    // Each session's handlers act only while it is the current one: a late word from one that was cancelled never
    // clears or notes over the session that replaced it.
    let me: Listening | null = null;
    const mine = () => listening.current === me;
    /** Listening ended on its own for a kind the person sends: the words stay in the field for Enter, with a note why. */
    const keep = (t: string, why: string) => {
      const words = typed.text(t).trim();
      setText(words);
      if (words) { setEdited(true); editedRef.current = true; setVoiceNote(why); keptVoice.current = typed.holds ? null : words; }
    };
    me = listen({
      onPartial: (t, tl) => { if (mine() && !editedRef.current) { setText(typed.text(t)); setTail(tl ?? ""); } },
      onLevel: (l) => { if (mine()) setLevel(l); },
      onFinal: (t) => {
        if (!mine()) return;
        listening.current = null;
        setListenKind(null);
        setTail("");
        // Clicked into or typed over: the words stay for Enter.
        if (editedRef.current) { setText((cur) => cur || typed.text(t)); return; }
        // Every kind sends only when the person sends (a pause never does): listening that ended on its own (a minute of
        // quiet, the longest turn) keeps the words for Enter.
        if (!sendAsked.current) { keep(t, kind !== "hold" && mode !== "record" ? M.quietStopped : M.keptWords); return; }
        sendAsked.current = false;
        // "Stop" while a turn works stops it.
        const e = exRef.current;
        if (readsStopWord(t) && e && phaseRef.current === "card" && !e.shape && !e.error) { stopTurn(); return; }
        // Added to a typed draft, the words join it and the whole is sent.
        void ask(typed.text(t), { spoken: true, ...(phaseRef.current === "card" && exRef.current?.threadId ? { threadId: exRef.current.threadId } : {}) });
      },
      onError: (m) => { if (!mine()) return; listening.current = null; setListenKind(null); sendAsked.current = false; setVoice("idle"); setTail(""); setVoiceNote(m); },
      onState: (s) => { if (!mine()) return; setVoice(s); if (s !== "listening") setLevel(null); },
    }, mode, kind === "hands-free" ? HANDS_FREE_LISTEN : kind === "hold" ? HOLD_LISTEN : UNTIL_SENT_LISTEN);
    listening.current = me;
  };
  /** The person sends what push-to-talk or hands-free heard (release, a second double right-click, Enter). */
  /** The first Escape while listening (and hands-free's Cancel): the words are dropped and listening stops; the box stays. */
  const dropListening = () => { listening.current?.cancel(); listening.current = null; setListenKind(null); sendAsked.current = false; rightButton.current.reset(); setVoice("idle"); setText(""); setTail(""); setFollowUntil(null); setEdited(false); };
  const sendListening = () => {
    if (!listening.current) return;
    sendAsked.current = true;
    listening.current.stop();
  };
  /** Clicking into or typing in the live words cancels the send at the end of the turn; the text stays editable. */
  const editLive = () => { if (!listening.current || editedRef.current) return; setEdited(true); editedRef.current = true; setTail(""); listening.current.stop(); };

  /**
   * While a spoken question works, live captions keep listening for a whole utterance of "stop", "cancel" or "never
   * mind", which runs Stop; anything else said is dropped, never sent. Only with live captions (the words stay on
   * the device), and only while the card says so; it closes when the answer arrives, before anything is spoken.
   */
  const openEar = (exId: number) => {
    if (browserVoiceInMode() !== "local" || seq.current !== exId) return;
    let me: Listening | null = null;
    const mine = () => ear.current === me && seq.current === exId;
    me = listen({
      onPartial: () => undefined,
      onFinal: (t) => {
        if (!mine()) return;
        ear.current = null;
        const e = exRef.current;
        if (readsStopWord(t) && e && e.id === exId && !e.shape && !e.error && e.stop === "idle") { setEarOpen(false); stopTurn(); return; }
        openEar(exId);
      },
      onError: () => { if (!mine()) return; ear.current = null; setEarOpen(false); },
      // No fallback: when live captions fail, the ear closes quietly; it never starts the browser's speech service or a clip.
    }, "local", { noSpeechMs: null, fallback: false });
    ear.current = me;
    setEarOpen(true);
  };

  // ---- the hotkey, Escape, the right button and agent mode -----------------------------------------------------
  const live = useRef({ phase, walk, pointer, tourActive: tour.active, answered: false });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const l = live.current;
      // An input method's composition keeps its keys: its Escape cancels a candidate, not the composer.
      if (composing(e)) return;
      if (isAssistHotkey(e)) {
        if (l.tourActive) return;
        e.preventDefault();
        // A held key repeats about 30 times a second: only the press itself toggles.
        if (e.repeat) return;
        // Over a finished answer it opens the composer to continue the conversation; over anything else open it closes it.
        if ((l.phase !== "idle" && !l.answered) || l.walk) { closeAll(); return; }
        // From the keyboard: at the focused control and about its record when focus moved there after the pointer
        // last did, else at the pointer (context.ts keyboardStart).
        const k = keyboardStart(routeNow());
        openComposer(k.at ?? { x: Math.max(16, window.innerWidth / 2 - 180), y: 96 }, k.start);
        return;
      }
      // Escape is the assistant's while it has anything open, in layers: speech stops, then listening is cancelled
      // (its words dropped: hands-free's Esc cancels), then the card or pointer closes, focus goes back, and agent mode
      // ends (the normal cursor and clicks return). The window's capture phase runs before a drawer's own Escape
      // listener, so one Escape never also closes the drawer a chip opened. When agent mode is all that is open, its
      // Escape waits for the bubble phase (onAgentEscape below): a menu, a dialog, a field or the panel's mic on the
      // page takes it first.
      const assistOpen = l.phase !== "idle" || l.walk || l.pointer || talkingRef.current || !!listening.current;
      if (e.key === "Escape" && assistOpen) {
        e.preventDefault();
        e.stopPropagation();
        const layer = escapeLayer({ speaking: talkingRef.current, listening: !!listening.current, open: true });
        if (layer === "speech") { quiet(); return; }
        if (layer === "listening") { dropListening(); return; }
        leaveAgentMode();
      }
    };
    // Agent mode's own Escape, when it is the only layer the assistant holds: it leaves agent mode unless something on
    // the page took the key first (a Radix menu or dialog prevents it, a React field stops it) or would have (focus in
    // an open layer, the panel's mic listening).
    const onAgentEscape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || composing(e) || !agentModeRef.current) return;
      const inLayer = [e.target, document.activeElement].some((el) => el instanceof Element && !el.closest("[data-assist-ui]") && !!el.closest(OPEN_LAYER));
      if (!escapeLeavesAgentMode({ handled: e.defaultPrevented, inLayer, panelListening: !!document.querySelector(MIC_LISTENING) })) return;
      e.preventDefault();
      leaveAgentMode();
    };
    window.addEventListener("keydown", onKey, { capture: true });
    window.addEventListener("keydown", onAgentEscape);
    return () => {
      window.removeEventListener("keydown", onKey, { capture: true });
      window.removeEventListener("keydown", onAgentEscape);
    };
  }, [closeAll, leaveAgentMode, openComposer]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    // On macOS a right-click (or a Control-click) selects the word under the pointer before contextmenu fires, and
    // preventDefault does not undo it. The selection as it was at the press is the person's: it is read at the press
    // (the question is about it) and put back when the context menu event comes.
    let pressed: { at: number; text: string; range: Range | null } | null = null;
    /** The context menu that follows a right press the assistant took is the assistant's too (on the press or the release). */
    const menu = createMenuGuard();
    /** The pointerup, mouseup and click a Control left-click the assistant took still owes (a driver may fire them). */
    const control = createControlClickGuard();
    /** A Control left-click is a right-click only on macOS; on Windows and Linux it stays the browser's (a new tab). */
    const mac = isMacPlatform(navigator as Navigator & { userAgentData?: { platform?: string } });
    /** The button the press went down with (2, or 0 for a macOS Control-click), until it comes up. */
    let down: number | null = null;
    let hold: ReturnType<typeof setTimeout> | null = null;
    /** A touch screen's long press opens the browser's own menu (a phone has no right button). */
    let touch = false;
    const clearHold = () => { if (hold) clearTimeout(hold); hold = null; };
    const restore = () => {
      const p = pressed;
      pressed = null;
      if (!p || performance.now() - p.at > 5_000) return;
      const s = window.getSelection?.();
      if (s && s.toString() !== p.text) {
        s.removeAllRanges();
        if (p.range) s.addRange(p.range);
      }
    };
    const ours = (e: MouseEvent, button = e.button): boolean => {
      if (touch) return false;
      const t = e.target instanceof Element ? e.target : null;
      return rightPressIsOurs({
        button, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, mac, tour: live.current.tourActive, handsFree: listenKindRef.current === "hands-free",
        inField: !!t?.closest("input,textarea,select,[contenteditable]:not([contenteditable='false'])"), inOwnUi: !t || !!t.closest("[data-assist-ui]"),
      });
    };
    /** A press the assistant took: agent mode at once, push-to-talk if it is held, hands-free on a second press. */
    const act = (point: { x: number; y: number }, selection: CursorStart["selection"]) => {
      // Manual barge-in: while Weft speaks, a right press stops the speech.
      if (talkingRef.current) quiet();
      // A turn the mic started ends at once on a right-click (sent, as its pause would).
      if (listening.current && listenKindRef.current === "turn" && phaseRef.current === "composer") { rightButton.current.reset(); listening.current.stop(); return; }
      const what = rightButton.current.press({ t: performance.now(), ...point }, { handsFree: listenKindRef.current === "hands-free" });
      if (what === "wait") return;
      if (what === "send") { sendListening(); return; }
      if (what === "hands-free") {
        clearHold();
        if (phaseRef.current === "composer" && !listening.current) { startListening(textRef.current, "hands-free"); return; }
        openComposer(point, agentStart(point, routeNow(), selection), { listen: "hands-free", agent: true });
        return;
      }
      openComposer(point, agentStart(point, routeNow(), selection), { agent: true, returnTo: focusedNow() });
      clearHold();
      hold = setTimeout(() => {
        hold = null;
        if (down === null || !rightButton.current.held(performance.now()) || phaseRef.current !== "composer") return;
        startListening(textRef.current, "hold");
      }, HOLD_TO_TALK_MS);
    };
    const onPointer = (e: PointerEvent) => {
      touch = e.pointerType === "touch";
      // A Control left-click the assistant takes never reaches the page: not its pointerdown either (a control that acts
      // on press). Not cancelled, so the mousedown that follows still comes.
      if (isControlClick({ button: e.button, ctrlKey: e.ctrlKey, mac }) && ours(e)) e.stopPropagation();
    };
    /** The rest of a taken Control left-click (its pointerup, mouseup and click) is swallowed, so it never presses what it is on. */
    const swallowControl = (e: MouseEvent) => {
      if (!control.swallows(e.type, performance.now())) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const onDown = (e: MouseEvent) => {
      const press = { button: e.button, ctrlKey: e.ctrlKey, mac };
      if (!isRightPress(press) || !ours(e)) { control.other(); return; }
      if (isControlClick(press)) { control.taken(performance.now()); e.preventDefault(); e.stopPropagation(); }
      const s = window.getSelection?.();
      const selection = selectedText();
      pressed = { at: performance.now(), text: s?.toString() ?? "", range: s && s.rangeCount ? s.getRangeAt(0).cloneRange() : null };
      menu.taken(performance.now());
      down = e.button;
      act({ x: e.clientX, y: e.clientY }, selection);
    };
    const onUp = (e: MouseEvent) => {
      if (down === null || e.button !== down) return;
      down = null;
      // Windows fires the press's context menu after the release: a held push-to-talk still owes it.
      menu.released(performance.now());
      control.released(performance.now());
      clearHold();
      // Push-to-talk: the release sends what was said.
      if (rightButton.current.release(performance.now()) === "send") sendListening();
    };
    // The window lost the press (another app took focus): push-to-talk stops and keeps the words, unsent.
    const onBlur = () => {
      if (down === null) return;
      down = null;
      clearHold();
      if (rightButton.current.release(performance.now()) === "send") listening.current?.stop();
    };
    const onContext = (e: MouseEvent) => {
      // The menu that follows a press the assistant took (macOS fires it on the press, Windows on the release).
      if (menu.menu(performance.now())) { e.preventDefault(); restore(); return; }
      // A menu with no press before it (the keyboard's menu key, or one a script sends) is a quick right-click on its target.
      if (!ours(e, 2)) return;
      e.preventDefault();
      const t = e.target instanceof Element ? e.target : null;
      const r = t?.getBoundingClientRect();
      const point = e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : r ? { x: r.left + 8, y: r.top + 8 } : { x: 120, y: 120 };
      act(point, selectedText());
      rightButton.current.release(performance.now());
      clearHold();
    };
    window.addEventListener("pointerdown", onPointer, { capture: true, passive: true });
    window.addEventListener("mousedown", onDown, { capture: true });
    window.addEventListener("mouseup", onUp, { capture: true });
    for (const ev of ["pointerup", "mouseup", "click"] as const) window.addEventListener(ev, swallowControl, { capture: true });
    window.addEventListener("blur", onBlur);
    document.addEventListener("contextmenu", onContext);
    return () => {
      clearHold();
      window.removeEventListener("pointerdown", onPointer, { capture: true });
      window.removeEventListener("mousedown", onDown, { capture: true });
      window.removeEventListener("mouseup", onUp, { capture: true });
      for (const ev of ["pointerup", "mouseup", "click"] as const) window.removeEventListener(ev, swallowControl, { capture: true });
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("contextmenu", onContext);
    };
  }, [closeAll, openComposer]); // eslint-disable-line react-hooks/exhaustive-deps

  // While agent mode is on: the thing under the cursor is outlined, and a left click asks about it (the composer opens
  // about what was clicked) instead of reaching the page. The assistant's own surfaces and the agent panel keep their
  // clicks, and so does a click with a modifier or one the keyboard made (Enter or Space on a focused control).
  useEffect(() => {
    if (!agentMode) return;
    let raf = 0;
    let at = lastPointer();
    const look = () => {
      raf = 0;
      if (!at) return;
      const top = document.elementFromPoint(at.x, at.y);
      const el = !top || top.closest(OWN) || top.closest(PANEL_SURFACES) ? null : thingAt(at.x, at.y, routeNow());
      setOutlined((cur) => (cur === el ? cur : el));
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      at = { x: e.clientX, y: e.clientY };
      if (!raf) raf = requestAnimationFrame(look);
    };
    const mac = isMacPlatform(navigator as Navigator & { userAgentData?: { platform?: string } });
    const takes = (e: MouseEvent): boolean => {
      if (e.type === "click" && e.detail === 0) return false;
      const t = e.target instanceof Element ? e.target : null;
      return agentModeTakesClick({
        button: e.button, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, altKey: e.altKey, trusted: e.isTrusted, mac,
        inOwnUi: !!t?.closest("[data-assist-ui]"), inPanel: !!t?.closest(PANEL_SURFACES), onLink: !!t?.closest("a[href]"),
      });
    };
    // Where the press went down and the selection it found, so a drag (a text selection) is told from a click.
    let press: { x: number; y: number; selection: string } | null = null;
    const block = (e: MouseEvent) => {
      if (!takes(e)) return;
      e.stopPropagation();
      if (e.type === "pointerdown") press = { x: e.clientX, y: e.clientY, selection: window.getSelection?.()?.toString() ?? "" };
      // The press keeps its default on text, so a drag selects it (and Cmd+C copies); on a control or a link it is
      // cancelled, so nothing takes focus, starts a drag or acts.
      const t = e.target instanceof Element ? e.target : null;
      if ((e.type === "pointerdown" || e.type === "mousedown") && !t?.closest(PRESS_KEEPS_NO_DEFAULT)) return;
      e.preventDefault();
    };
    const onClick = (e: MouseEvent) => {
      if (!takes(e)) return;
      e.preventDefault();
      e.stopPropagation();
      const point = { x: e.clientX, y: e.clientY };
      const sel = window.getSelection?.();
      const made = !!sel && !sel.isCollapsed && sel.toString() !== (press?.selection ?? "");
      const from = press;
      press = null;
      if (agentClickWasDrag(from, point, made)) return;
      openComposer(point, agentStart(point, routeNow()), { agent: true, returnTo: focusedNow() });
    };
    const blocked = ["pointerdown", "mousedown", "pointerup", "mouseup", "dblclick", "auxclick"] as const;
    look();
    window.addEventListener("pointermove", onMove, { capture: true, passive: true });
    for (const ev of blocked) window.addEventListener(ev, block, { capture: true });
    window.addEventListener("click", onClick, { capture: true });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", onMove, { capture: true });
      for (const ev of blocked) window.removeEventListener(ev, block, { capture: true });
      window.removeEventListener("click", onClick, { capture: true });
      setOutlined(null);
    };
  }, [agentMode, openComposer]); // eslint-disable-line react-hooks/exhaustive-deps

  // During a replay, the person's own input outside the card hands them the screen (the scenes go on as captions until
  // Resume); every input counts toward the idle time a live replay waits for. Escape and the hotkey have their own
  // meaning; events the page did not get from a person (isTrusted false) never count.
  useEffect(() => {
    const on = (e: Event) => {
      if (!e.isTrusted) return;
      lastInput.current = Date.now();
      if (e.type === "pointermove") return;
      if (e.type === "pointerdown" || e.type === "keydown") touched.current = true;
      const k = e as KeyboardEvent;
      if (e.type === "keydown" && (k.key === "Escape" || isAssistHotkey(k))) return;
      const t = e.target instanceof Element ? e.target : null;
      if (presenter.current && isTakeOver({ type: e.type, inCard: !!t?.closest("[data-assist-ui]"), key: k.key })) presenter.current.takeOver();
    };
    const evs = ["pointerdown", "wheel", "keydown", "touchstart", "pointermove"] as const;
    for (const ev of evs) window.addEventListener(ev, on, { capture: true, passive: true });
    return () => { for (const ev of evs) window.removeEventListener(ev, on, { capture: true }); };
  }, []);

  /** The walkthrough's Done and Close end the walkthrough only: the run's card comes back. */
  const endWalk = () => {
    if (phase !== "card" || !exchange) { closeAll(); return; }
    setWalk(null);
  };

  // ---- what the card shows --------------------------------------------------------------------------------------
  const assistT = traceOf(exchange?.assist ?? null);
  const finalT = exchange && !exchange.chatId && assistT && isTerminal(assistT.run.status) && assistT.run.terminalReason !== "HANDED_OFF" ? assistT : null;
  const view: CardView = !exchange ? "working"
    : exchange.lane === "replay" ? "replay"
    : exchange.summary ? "notice"
    : exchange.error ? "error"
    : exchange.lane === "task" ? "task"
    : exchange.stop === "stopped" || finalT?.run.status === "cancelled" ? "stopped"
    : finalT && finalT.run.status !== "done" && finalT.run.status !== "waiting" ? "failed"
    : finalT && exchange.shape ? "answer"
    : "working";
  const answered = phase === "card" && (view === "answer" || view === "notice" || view === "stopped" || view === "failed");
  live.current = { phase, walk, pointer, tourActive: tour.active, answered };
  // The working card's Stop goes with the Working block when the turn stops or its answer arrives: focus that fell to
  // the page body with it moves to the reply field the new view shows, or to the card.
  const viewSeen = useRef(view);
  useEffect(() => {
    const was = viewSeen.current;
    viewSeen.current = view;
    if (was !== "working" || view === "working" || phase !== "card") return;
    const r = requestAnimationFrame(() => {
      const a = document.activeElement;
      if (a && a !== document.body) return;
      const card = document.querySelector<HTMLElement>(`[data-testid="${ASSIST_TID.popover}"]`);
      (card?.querySelector<HTMLElement>(`[data-testid="${ASSIST_TID.reply}"]`) ?? card)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(r);
  }, [view, phase]);
  // A press outside the card closes a finished answer or a note (never a turn still working). In agent mode a left
  // click asks about what it clicked instead, which opens a new composer there.
  const outsideCloses = phase === "card" && view !== "working" && view !== "replay" && !walk;
  useEffect(() => {
    if (!outsideCloses) return;
    const on = (e: PointerEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      if (!e.isTrusted || !t || t.closest("[data-assist-ui]") || e.button === 2) return;
      closeAll(false);
    };
    window.addEventListener("pointerdown", on, { capture: true });
    return () => window.removeEventListener("pointerdown", on, { capture: true });
  }, [outsideCloses, closeAll]);
  // The follow-up window's countdown (as text under reduced motion).
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (typeof followUntil !== "number") return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [followUntil]);

  // The ringed target, followed each frame: after a scroll or a resize the card is placed clear of where it is now.
  const avoid: Rect | null = useTrackedRect(pointer?.target ?? taskView.point?.el ?? taskView.rings[0] ?? null);
  const agentPage = pathname === AGENT_PAGE;
  /** The dialogue's summary: the run's own (its brief, else its answer's opening), or the notice's, or the task's line with its question. */
  const summary = view === "answer" && finalT ? dialogueLine(finalT) ?? M.noWords
    : view === "notice" ? exchange?.summary ?? ""
    : view === "task" ? M.working(exchange?.question ?? "")
    : "";
  const status = view === "working" ? `${C.srAsked(exchange?.question ?? "")} ${ASSIST_COPY.working}`
    : (view === "answer" && !voiceOn) || view === "notice" || view === "task" ? summary
    : view === "stopped" ? C.stopped : "";
  /** "View more details": the panel opens on the turn (only on this click) and focus moves to its heading; on the Agent page, the page's feed does. */
  const viewDetails = () => {
    const e = exRef.current;
    const runId = e?.detailsRun ?? (e?.lane === "task" || e?.lane === "replay" ? e.chatId : null) ?? finalT?.run.id ?? null;
    const a = agentRef.current;
    if (!onAgentPage() && !a.open) a.setOpen(true, { auto: true });
    if (runId) a.requestFocus(runId, true);
    returnFocus.current = null;
    closeAll(false);
  };
  const replyThread = exchange?.threadId || undefined;
  const working = phase === "card" && (view === "working" || (view === "task" && !exchange?.summary));
  const cue = agentCue({ agentMode, listening: listenKind, thinking: working });

  return (
    <InLayer host={host}>
      {/* Agent mode: the agent cursor's rules, the outline on the thing under it, the cue beside it, and what a screen reader hears. */}
      {docked ? null : <AgentCursor />}
      {agentMode ? <AgentOutline target={outlined} /> : null}
      <AgentCueNearCursor cue={cue} level={level} />
      {/* A polite live region (not a status role: the page's own status lines stay the only ones a page has). */}
      <p aria-live="polite" data-assist-ui="" className="sr-only">{modeSaid}</p>
      {/* The replay's ring set on the page (pointer events off; it covers nothing a person could click). */}
      {exchange?.lane === "replay" ? taskView.rings.map((el, i) => <TourRing key={`${i}:${taskView.scene?.key ?? taskView.beat?.kind ?? ""}`} target={el} found secondary={[]} />) : null}
      {exchange?.lane === "replay" && taskView.point ? <AssistPointer key={`task:${taskView.beat?.kind === "card" ? taskView.beat.id : ""}`} target={taskView.point.el} label={taskView.point.label} from={pointerFrom()} /> : null}
      {/* A phone has no right button: its way in is the icon docked in the corner (nothing follows a mouse pointer). Docked,
          it would sit over the right-hand button of what fills the screen there (the agent's Send, a drawer's Submit):
          it steps aside whenever one is open. */}
      {docked ? (
        <CursorIcon hidden={iconHidden({ on: iconOn, tour: tour.active, busy: phase !== "idle" || !!walk, docked, agentComposer: pathname === AGENT_PAGE || agent.open, layer: host !== null })} docked
          onOpen={(p, el) => {
            // A phone's keyboard opens only for a focus made inside the tap itself (iOS Safari): the composer is
            // rendered now, and its field focused before the tap's handler returns.
            flushSync(() => openComposer(p, captureStart(lastPointer(), routeNow()), { returnTo: el }));
            document.querySelector<HTMLTextAreaElement>(`[data-testid="${ASSIST_TID.input}"]`)?.focus({ preventScroll: true });
          }} />
      ) : null}
      {phase === "composer" ? (
        <Composer at={at} sheet={sheet} about={about} onClearAbout={() => { setAbout(null); const s = startRef.current; startRef.current = { ...s, under: null, thing: null, focus: s.thing && s.focus === s.thing.el ? null : s.focus }; }}
          text={text} setText={setText} voice={voice} voiceNote={voiceNote} edited={edited} onEdit={editLive} kind={listenKind}
          replying={replying} onClearReply={() => setReplying(false)}
          continues={continuing && !replying ? agent.conversationTitle || null : null} onNewConversation={() => setContinuing(false)}
          onSubmit={() => { if (listening.current) { sendListening(); return; } void ask(text, { spoken: spokenIfKept(text) }); }} onClose={() => closeAll()}
          tail={tail} level={level}
          onTypeInstead={() => { listening.current?.cancel(); listening.current = null; setListenKind(null); setVoice("idle"); setTail(""); setEdited(true); }}
          onCancelListening={dropListening}
          onMic={() => (listening.current ? sendListening() : startListening())} />
      ) : null}
      {phase === "card" && exchange && !(walk && finalT) ? (
        <FloatingCard at={at} avoid={avoid} sheet={sheet} testId={ASSIST_TID.popover} label={view === "replay" ? TASK_COPY.label : C.label} focusKey={exchange.id}
          handlers={view === "replay" ? {
            onPointerMove: (e) => { hover.current = holdOn(hover.current, { type: "pointermove", trusted: e.isTrusted, touch: e.pointerType === "touch" }); },
            onPointerLeave: () => { hover.current = holdOn(hover.current, { type: "pointerleave" }); },
          } : undefined}>
          {/* One polite status region: what was asked, Working, then the summary (when voice is off). */}
          <p role="status" data-testid={ASSIST_TID.pointed} className="sr-only">{said || status}</p>
          <div className="flex items-center gap-1.5 border-b border-[var(--app-border)] px-3 py-2">
            <Sparkles className="size-3.5 shrink-0 text-agent" aria-hidden />
            <span className="line-clamp-2 min-w-0 flex-1 text-1 text-gray-11" title={exchange.question}>{exchange.question ? <>&ldquo;{exchange.question}&rdquo;</> : C.label}</span>
            <button type="button" data-testid={ASSIST_TID.voiceOut} aria-pressed={voiceOn} aria-label={ASSIST_COPY.voiceOn} title={voiceOn ? ASSIST_COPY.voiceOn : ASSIST_COPY.voiceOff}
              onClick={() => { const on = !voiceOn; setAssistPref("voice", on); if (on) primeVoice(); else quiet(); }}
              className={cn("grid size-6 place-items-center rounded-md text-gray-10 hover:bg-gray-3 hover:text-foreground", voiceOn && "text-[var(--accent-11)]")}>
              {voiceOn ? <Volume2 className="size-3.5" /> : <VolumeX className="size-3.5" />}
            </button>
            {voiceOn ? (
              <button type="button" data-testid={ASSIST_TID.keepListening} aria-pressed={keepListening} aria-label={C.keepListening} title={keepListening ? C.keepListeningOn : C.keepListening}
                onClick={() => setAssistPref("keepListening", !keepListening)}
                className={cn("grid size-6 place-items-center rounded-md text-gray-10 hover:bg-gray-3 hover:text-foreground", keepListening && "text-[var(--accent-11)]")}>
                {keepListening ? <Ear className="size-3.5" /> : <EarOff className="size-3.5" />}
              </button>
            ) : null}
            <button type="button" data-testid={ASSIST_TID.close} aria-label={ASSIST_COPY.close} onClick={() => closeAll()} className="grid size-6 place-items-center rounded-md text-gray-10 hover:bg-gray-3 hover:text-foreground"><X className="size-3.5" /></button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-3 py-2.5">
            {view === "error" || view === "failed" ? (
              <div role="alert" className="flex items-center gap-2 text-1 text-red-11">
                {/* The spec's line (or one the person can act on); the error's own tag and message are in the tooltip. */}
                <span className="min-w-0 flex-1" title={view === "error" ? exchange.error ?? undefined : undefined}>{view === "error" ? exchange.errorLine ?? C.runFailed : C.runFailed}</span>
                <button type="button" data-testid={ASSIST_TID.retry} onClick={() => void ask(exchange.question, { threadId: exchange.threadId || undefined })} className="font-medium underline">{C.retry}</button>
              </div>
            ) : null}
            {view === "stopped" ? <p className="text-1 text-gray-11">{C.stopped}</p> : null}
            {view === "working" ? (
              <Working watch={exchange.assist} ear={earOpen} stop={exchange.stop} onStop={stopTurn} />
            ) : null}
            {view === "answer" || view === "notice" || view === "task" ? (
              <Dialogue summary={summary} runId={finalT?.run.id ?? exchange.detailsRun ?? exchange.chatId ?? null} status={finalT?.run.status ?? null} taint={view === "answer" && finalT ? finalT.run : null} onDetails={viewDetails} />
            ) : null}
            {view === "replay" ? (
              <TaskCard runId={exchange.chatId} trace={traceOf(exchange.chat)} status={exchange.chat?.run?.status} view={taskView} threadId={exchange.threadId} sheet={sheet} collapsed={replayFolded} onExpand={(open) => setReplayFolded(!open)}
                stop={exchange.stop} continueState="idle" onInbox={normalizePath(pathname) === "/app/inbox"} canProposeSetting={null} admin={admin} reducedMotion={reducedMotion()}
                onPause={() => presenter.current?.pause()} onResume={() => presenter.current?.resume()} onSkip={() => presenter.current?.skip()} onStop={() => closeAll()}
                onContinue={() => undefined} onReplay={() => { const sc = exchange.chat?.scenes ?? traceOf(exchange.chat)?.scenes ?? []; presenter.current?.replay(sc, lastSegment(sc)); }} onShowFinale={() => undefined} onChip={(c) => playChip(c)}
                onReply={() => openComposer(atRef.current, startRef.current)} atCursor onDetails={viewDetails} />
            ) : null}
            {notes.length ? <ul role="status" className="flex flex-col gap-1">{notes.map((n) => <li key={n} data-testid={ASSIST_TID.note} className="text-1 text-amber-11">{n}</li>)}</ul> : null}
            {speech ? <p data-testid={ASSIST_TID.voiceProgress} role="status" className="text-1 text-gray-10">{speech}</p> : null}
          </div>
          {view === "answer" || view === "notice" || view === "stopped" || view === "failed" ? (
            <ReplyRow sheet={sheet} touch={docked || sheet} text={text} setText={(t) => { setText(t); setTail(""); }} tail={tail} voice={voice} talking={talking} title={agent.conversationTitle} follow={followUntil} now={now}
              edited={edited} onEdit={editLive} voiceNote={voiceNote} level={level} onCancelListening={dropListening}
              onSend={() => { if (listening.current) { sendListening(); return; } void ask(text, { threadId: replyThread, spoken: spokenIfKept(text) }); }}
              onMic={() => (listening.current ? sendListening() : startListening())}
              onStopTalking={quiet} onStopListening={() => { listening.current?.cancel(); listening.current = null; setListenKind(null); setVoice("idle"); setFollowUntil("ended"); }}
              onNewConversation={() => { setExchange((x) => (x ? { ...x, threadId: "" } : x)); }} continuing={!!replyThread} />
          ) : null}
        </FloatingCard>
      ) : null}
      {pointer ? <AssistPointer key={pointer.key} target={pointer.target} label={pointer.label} from={pointer.from} onArrived={() => { setSaid(pointer.label); pointer.done(); }} /> : null}
      {walk ? <WalkPlayer key={walkKey} steps={walk} registry={registry.current} here={routeNow} push={(h) => router.push(h)} sheet={sheet} start={at} pathname={pathname} onExit={endWalk} /> : null}
    </InLayer>
  );
}

type CardView = "working" | "answer" | "notice" | "task" | "stopped" | "failed" | "error" | "replay";

/** A note under the composer (no voice here, the microphone refused, nothing heard), numbered per time it is set. */
export interface VoiceNote { text: string; n: number }

/** The thinking card: the question is above; Working, one live step line in plain words, and Stop. */
function Working({ watch, ear, stop, onStop }: { watch: RunWatch | null; ear: boolean; stop: StopState; onStop: () => void }) {
  const lines = progressSteps(watch?.steps ?? [], stepSummary);
  const line = lines.at(-1);
  return (
    <div data-testid={ASSIST_TID.status} className="flex flex-col gap-1.5 text-[13px]">
      <ShimmerText>{ASSIST_COPY.working}</ShimmerText>
      {line ? <p data-testid={ASSIST_TID.step} data-outcome={line.outcome ?? ""} className="truncate text-1 text-gray-10">{line.text}</p> : null}
      {stop === "failed" ? <p role="alert" data-testid={ASSIST_TID.stopFailed} className="text-1 text-red-11">{ASSIST_COPY.stopFailed}</p> : null}
      <div className="flex items-center gap-2">
        <button type="button" data-testid={ASSIST_TID.stop} aria-disabled={stop === "sending" ? true : undefined} onClick={() => { if (stop !== "sending") onStop(); }} className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-1 text-gray-11 shadow-[var(--shadow-border)] hover:bg-gray-2"><Square className="size-3" aria-hidden /> {ASSIST_COPY.stop}</button>
        {ear ? <span data-testid={ASSIST_TID.stopEar} className="inline-flex items-center gap-1 text-1 text-gray-10"><span className="size-1.5 rounded-full bg-red-9" aria-hidden />{C.stopHint}</span> : null}
      </div>
    </div>
  );
}

/**
 * The answer at the cursor (agent mode, feature 1): its summary, three to four lines at most, that always says what it
 * is about (the run's brief, never "go to the panel" alone), and "View more details", which opens the panel on the
 * full answer. No buttons that act: Show me, Take me there, choices and approval cards are the panel's. With
 * untrusted-content flagging on (archived, off by default), a tainted answer keeps its caution line.
 */
export function Dialogue({ summary, runId, status, taint, onDetails }: { summary: string; runId: string | null; status: string | null; taint: { tainted?: boolean | null; taintedBy?: string | null } | null; onDetails: () => void }) {
  const flag = useUntrustedFlagging();
  const ref = useRef<HTMLParagraphElement | null>(null);
  const [shown, setShown] = useState(summary);
  // Four lines at the dialogue's own width: whole sentences that fit (fitDialogue), measured on a hidden copy of the
  // line before paint, so the clamp never cuts a sentence mid-way. The clamp stays as the last guard.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el?.parentElement || !el.clientWidth) { setShown(summary); return; }
    const probe = el.cloneNode(false) as HTMLElement;
    probe.removeAttribute("data-testid");
    probe.setAttribute("aria-hidden", "true");
    probe.style.cssText = `position:absolute;visibility:hidden;pointer-events:none;width:${el.clientWidth}px`;
    el.parentElement.appendChild(probe);
    const fits = (s: string) => { probe.textContent = s; return probe.scrollHeight <= probe.clientHeight + 1; };
    setShown(fitDialogue(summary, fits));
    probe.remove();
  }, [summary]);
  return (
    <div className="flex flex-col gap-2" data-run-id={runId ?? undefined} data-status={status ?? undefined}>
      {taint && shownTaint(flag, taint.taintedBy ?? null, !!taint.tainted) ? <p className="flex items-start gap-1.5 rounded-lg bg-amber-3 px-2 py-1.5 text-1 text-amber-11"><span title={taint.taintedBy ?? undefined}>This answer read untrusted content: {taintText(taint.taintedBy ?? null)}.</span></p> : null}
      <p ref={ref} data-testid={AGENT_MODE_TID.summary} className="line-clamp-4 text-2 leading-[22px] break-words text-gray-12 motion-safe:animate-fade-in">{shown}</p>
      <button type="button" data-testid={AGENT_MODE_TID.details} onClick={onDetails} className="w-fit rounded-md text-1 font-medium text-gray-11 underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-[var(--blue-9)]">{M.viewDetails}</button>
    </div>
  );
}

/** The short card's reply row: a follow-up in the same conversation, typed (Enter sends, Shift Enter adds a line) or spoken. */
export function ReplyRow({ sheet, touch, text, setText, tail, voice, voiceNote, talking, title, follow, now, continuing, edited, onEdit, onSend, onMic, onStopTalking, onStopListening, onNewConversation, level = null, onCancelListening }: {
  sheet: boolean; touch: boolean; text: string; setText: (t: string) => void; tail: string; voice: "idle" | "listening" | "transcribing"; voiceNote: VoiceNote | null; talking: boolean; title: string; follow: number | "ended" | null; now: number; continuing: boolean;
  edited: boolean; onEdit: () => void;
  onSend: () => void; onMic: () => void; onStopTalking: () => void; onStopListening: () => void; onNewConversation: () => void;
  /** The microphone's level for the pill's bars, and its Cancel (the first Escape: the words go, listening stops). */
  level?: number | null; onCancelListening?: () => void;
}) {
  const micMode = useVoiceInMode();
  const micTitle = useMicTitle(ASSIST_COPY.mic, micMode);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const noteShown = useShownNote(voiceNote);
  // A button that removes itself (the Continues X, Stop listening) leaves focus in the reply field, not on the page.
  const toField = () => requestAnimationFrame(() => field.current?.focus({ preventScroll: true }));
  const words = listenCopy(micMode);
  const left = typeof follow === "number" ? Math.max(0, Math.ceil((follow - now) / 1000)) : 0;
  const reduced = reducedMotion();
  const live = voice === "listening";
  // While listening the row's buttons are the same pill as every listening at the cursor (Nitish 2026-10-27), and the
  // live words stay 14 px, up to four lines (older lines scrolling up). A click in the words ends it as before.
  const pill = live && !edited && !sheet;
  const type = sheet || (live && !pill) ? "text-[16px] leading-6" : "text-2";
  useLiveGrow(field, live, text, tail, pill ? 20 : 24, 8);
  return (
    <div className="flex flex-col gap-1.5 border-t border-[var(--app-border)] p-2">
      {continuing && title ? (
        <span data-testid={ASSIST_TID.continues} className="inline-flex w-fit max-w-full items-center gap-1 rounded-md bg-gray-3 px-1.5 py-0.5 text-1 text-gray-11">
          <span className="truncate">{C.continues(title)}</span>
          <button type="button" aria-label={C.startNew} title={C.startNew} onClick={() => { onNewConversation(); toField(); }} className="text-gray-10 hover:text-foreground"><X className="size-3" /></button>
        </span>
      ) : null}
      {typeof follow === "number" ? (
        <div data-testid={ASSIST_TID.followWindow} className="flex flex-col gap-1">
          <div className="flex items-center gap-1.5 text-1 text-gray-11">
            <span className="size-2 rounded-full bg-red-9 motion-safe:animate-pulse" aria-hidden />
            <span className="flex-1">{reduced ? C.followLeft(left) : C.followWindow}</span>
            <button type="button" onClick={() => { onStopListening(); toField(); }} className="text-1 text-gray-10 underline hover:text-foreground">{C.stopListening}</button>
          </div>
          {reduced ? null : <div className="h-0.5 overflow-hidden rounded bg-gray-4"><div className="h-full bg-red-9" style={{ width: `${Math.min(100, (left / (KEEP_LISTENING_MS / 1000)) * 100)}%`, transition: "width .25s linear" }} /></div>}
        </div>
      ) : follow === "ended" ? <p className="text-1 text-gray-10">{keepTalkingLine(touch)}</p> : null}
      <form className="flex items-end gap-1.5" onSubmit={(e) => { e.preventDefault(); onSend(); }}>
        <div className="relative min-w-0 flex-1">
          {/* Clicking into or typing in the live words stops the send at the end of the turn; they stay for Enter. */}
          <textarea ref={field} value={text} onChange={(e) => { if (live) onEdit(); setText(e.target.value); }} maxLength={4000} rows={1} data-testid={ASSIST_TID.reply} aria-live="off"
            onPointerDown={() => { if (live) onEdit(); }}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !composing(e.nativeEvent)) { e.preventDefault(); onSend(); } }}
            placeholder={voice === "listening" ? words.placeholder : C.followUp} aria-label={C.followUp} aria-describedby={pill ? "assist-reply-keys" : undefined}
            className={cn("block max-h-[6.5rem] w-full resize-none overflow-y-auto bg-transparent px-1 py-1 outline-none placeholder:text-gray-9", type, liveFieldClass(live && !edited && !!tail, text))} />
          <LiveWords live={live && !edited && !!tail} text={text} tail={tail} field={field} className={cn("px-1 py-1", type)} />
        </div>
        {talking ? <button type="button" onClick={() => { onStopTalking(); toField(); }} className="h-7 shrink-0 rounded-md px-1.5 text-1 text-gray-11 shadow-[var(--shadow-border)] hover:bg-gray-2">{C.stopTalking}</button> : null}
        {pill ? (
          <ListenPill inline level={level} mode={micMode} onCancel={() => { onCancelListening?.(); toField(); }} sendTitle={micMode === "record" ? M.sendTitleRecord : M.sendTitleTurn} />
        ) : null}
        {!pill && micMode !== "none" ? (
          <button type="button" data-testid={ASSIST_TID.mic} data-mode={micMode} aria-label={ASSIST_COPY.mic} aria-pressed={voice === "listening"} title={micTitle} onClick={onMic}
            className={cn("grid size-7 shrink-0 place-items-center rounded-full text-gray-11 hover:bg-gray-3", voice === "listening" && "bg-red-3 text-red-11")}>
            {voice === "listening" ? <Square className="size-3" /> : <Mic className="size-3.5" />}
          </button>
        ) : null}
        {pill ? null : <button type="submit" data-testid={ASSIST_TID.send} aria-label={ASSIST_COPY.send} disabled={!text.trim() && voice !== "listening"} className="grid size-7 shrink-0 place-items-center rounded-full bg-gray-12 text-white disabled:opacity-40"><ArrowUp className="size-3.5" /></button>}
      </form>
      {voice === "transcribing" ? <p data-testid={ASSIST_TID.transcript} aria-live="off" className="px-1 text-1 text-gray-10">{ASSIST_COPY.transcribing}</p> : null}
      {pill ? <p id="assist-reply-keys" className="sr-only">{words.hint}</p>
        : live ? <p data-testid={ASSIST_TID.transcript} aria-live="off" className="px-1 text-1 text-gray-10">{edited ? C.editHint : words.hint}</p>
        : edited && text ? <p className="px-1 text-1 text-gray-10">{C.editHint}</p> : null}
      {voice !== "idle" ? <CaptionsLine mode={micMode} className="px-1" /> : null}
      {/* Voice errors are shown here, never spoken (no microphone, nothing heard, the clip route over its budget). */}
      <p role="status" data-testid={ASSIST_TID.voiceNote} className={cn("px-1 text-1 text-amber-11", !noteShown && "sr-only")}>{noteShown}</p>
    </div>
  );
}

/** A voice note, written into its status region a moment after the region is there (so a screen reader reads it). */
function useShownNote(voiceNote: VoiceNote | null): string {
  const [shown, setShown] = useState("");
  useEffect(() => {
    setShown("");
    if (!voiceNote) return;
    const t = setTimeout(() => setShown(voiceNote.text), 120);
    return () => clearTimeout(t);
  }, [voiceNote]);
  return shown;
}

function Composer({ at, sheet, about, onClearAbout, replying, onClearReply, continues, onNewConversation, text, setText, tail, level, voice, voiceNote, edited, onEdit, kind, onSubmit, onClose, onMic, onTypeInstead, onCancelListening }: {
  at: { x: number; y: number }; sheet: boolean; about: AboutRef | null; onClearAbout: () => void; replying: boolean; onClearReply: () => void; continues: string | null; onNewConversation: () => void;
  text: string; setText: (t: string) => void; tail: string; level: number | null; voice: "idle" | "listening" | "transcribing"; voiceNote: VoiceNote | null; edited: boolean; onEdit: () => void;
  /** Which listening is on: push-to-talk and hands-free say how they send (a pause never does). */
  kind: VoiceKind | null;
  onSubmit: () => void; onClose: () => void; onMic: () => void; onTypeInstead: () => void;
  /** Hands-free's Cancel, as the first Escape: the words go and listening stops; the box stays for typing. */
  onCancelListening: () => void;
}) {
  const input = useRef<HTMLTextAreaElement | null>(null);
  // The note is written into a status region that is open before it, a moment after the composer mounts or the note is set.
  const noteShown = useShownNote(voiceNote);
  // A button that removes itself (Type instead, a chip's X) leaves focus in the field, where the words are edited.
  const toField = () => requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
  // After the card is placed (it renders hidden until measured, and a hidden field cannot take focus). A modal app
  // menu that was open as it opened holds focus inside itself until it is gone: focus comes back here then.
  useEffect(() => {
    const r = requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
    // A menu that closed as the composer opened gives focus back to its trigger a moment later: it comes back here too.
    const again = () => { const a = document.activeElement; if (input.current && (!a || a === document.body || a.closest("[role=menu]") || a.getAttribute("aria-haspopup") === "menu")) input.current.focus({ preventScroll: true }); };
    const t = [setTimeout(again, 200), setTimeout(again, 450)];
    return () => { cancelAnimationFrame(r); t.forEach(clearTimeout); };
  }, []);
  const micMode = useVoiceInMode();
  const micTitle = useMicTitle(ASSIST_COPY.mic, micMode);
  // Live words end on a pause; a recorded clip ends when the person sends it; push-to-talk and hands-free send when the
  // person does (release; a double right-click or Enter).
  const plain = listenCopy(micMode);
  const words = kind === "hands-free" ? { placeholder: M.speakNow, hint: M.handsFree } : kind === "hold" ? { placeholder: M.speakNow, hint: M.holdHint } : plain;
  const aboutLabel = about ? about.label || about.kind.replaceAll("_", " ") : null;
  const hearing = voice === "listening";
  // Every way of listening at the cursor (hands-free, push-to-talk, the composer's mic) is a caption of the live words
  // over a pill (option B, Nitish 2026-10-27). A click or a key in the words ends listening as before, and the words
  // come back in the ordinary composer to edit.
  const pill = hearing && !edited && !sheet;
  const keys = kind === "hold" ? { hint: M.holdHint, send: M.sendTitleHold } : kind === "hands-free" ? { hint: M.handsFree, send: M.sendTitle }
    : { hint: words.hint, send: micMode === "record" ? M.sendTitleRecord : M.sendTitleTurn };
  useLiveGrow(input, hearing, text, tail, pill ? 20 : 24, pill ? 0 : 8);
  // The field is a new element when the layout changes: focus goes to it, after the words.
  const firstLayout = useRef(true);
  useEffect(() => {
    if (firstLayout.current) { firstLayout.current = false; return; }
    const r = requestAnimationFrame(() => { const el = input.current; if (!el) return; el.focus({ preventScroll: true }); el.setSelectionRange(el.value.length, el.value.length); });
    return () => cancelAnimationFrame(r);
  }, [pill]);
  const field = (className: string, liveClass: string, describedBy?: string) => (
    <>
      <textarea ref={input} data-testid={ASSIST_TID.input} value={text} onChange={(e) => { if (hearing) onEdit(); setText(e.target.value); }} maxLength={4000} rows={1}
        onPointerDown={() => { if (hearing) onEdit(); }}
        onKeyDown={(e) => {
          if (composing(e.nativeEvent)) return;
          if (e.key === "Escape") { e.preventDefault(); onClose(); return; }
          if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); onSubmit(); }
        }}
        placeholder={hearing ? words.placeholder : ASSIST_COPY.placeholder} aria-label={ASSIST_COPY.placeholder} aria-live="off" aria-describedby={describedBy}
        className={cn("block w-full resize-none overflow-y-auto bg-transparent outline-none placeholder:text-gray-9", className, liveFieldClass(hearing && !edited, text))} />
      <LiveWords live={hearing && !edited} text={text} tail={tail} field={input} className={liveClass} />
    </>
  );
  const note = (className?: string) => <p role="status" data-testid={ASSIST_TID.voiceNote} className={cn(className, "text-1 text-amber-11", !noteShown && "sr-only")}>{noteShown}</p>;
  if (pill) {
    const line = "group flex w-fit max-w-full items-center gap-1 text-1";
    const clear = "shrink-0 text-gray-10 opacity-0 hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100";
    return (
      <FloatingCard at={at} avoid={null} sheet={false} bare testId={ASSIST_TID.composer} label={C.label}>
        <form className="flex w-full flex-col items-center gap-2" onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
          <p role="status" className="sr-only">{ASSIST_COPY.listening}</p>
          <p id="assist-hands-free-keys" className="sr-only">{keys.hint}</p>
          <div className="flex w-full flex-col gap-0.5 rounded-xl bg-card px-3 py-2 shadow-[var(--shadow-modal)]">
            {replying ? (
              <p data-testid={ASSIST_TID.taskReply} className={cn(line, "text-amber-11")}>
                <span className="truncate">{TASK_COPY.replying}</span>
                <button type="button" aria-label={TASK_COPY.newQuestion} title={TASK_COPY.newQuestion} onClick={() => { onClearReply(); toField(); }} className={clear}><X className="size-3" /></button>
              </p>
            ) : continues ? (
              <p data-testid={ASSIST_TID.continues} className={cn(line, "text-gray-11")}>
                <span className="truncate">{C.continues(continues)}</span>
                <button type="button" aria-label={C.startNew} title={C.startNew} onClick={() => { onNewConversation(); toField(); }} className={clear}><X className="size-3" /></button>
              </p>
            ) : null}
            {aboutLabel ? (
              <p data-testid={ASSIST_TID.about} className={cn(line, "text-gray-11")} data-entity={about!.entity}>
                <span className="truncate">{ASSIST_COPY.aboutThis(aboutLabel)}</span>
                <button type="button" aria-label={ASSIST_COPY.clearAbout(aboutLabel)} title={ASSIST_COPY.clearAbout(aboutLabel)} onClick={() => { onClearAbout(); toField(); }} className={clear}><X className="size-3" /></button>
              </p>
            ) : null}
            <div className="relative min-w-0">{field("max-h-20 p-0 text-2 text-gray-12", "text-2", "assist-hands-free-keys")}</div>
            <CaptionsLine mode={micMode} />
            {note()}
          </div>
          <ListenPill level={level} mode={micMode} onCancel={onCancelListening} sendTitle={keys.send} />
        </form>
      </FloatingCard>
    );
  }
  return (
    <FloatingCard at={at} avoid={null} sheet={sheet} testId={ASSIST_TID.composer} label={C.label}>
      <form className="flex flex-col gap-1.5 p-2" onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
        {/* The status region a screen reader follows: Listening, then the notes. Live words are not announced. */}
        <p role="status" className="sr-only">{hearing ? ASSIST_COPY.listening : ""}</p>
        {hearing ? (
          <div className="flex items-center gap-1.5 px-1 text-1 text-gray-11">
            <span className="size-2 rounded-full bg-red-9 motion-safe:animate-pulse" aria-hidden />
            <LevelMeter level={level} />
            <span className="flex-1">{ASSIST_COPY.listening}</span>
          </div>
        ) : null}
        {replying ? (
          <span data-testid={ASSIST_TID.taskReply} className="inline-flex w-fit max-w-full items-center gap-1 rounded-md bg-amber-3 px-1.5 py-0.5 text-1 text-amber-11">
            <span className="truncate">{TASK_COPY.replying}</span>
            <button type="button" aria-label={TASK_COPY.newQuestion} title={TASK_COPY.newQuestion} onClick={() => { onClearReply(); toField(); }} className="hover:text-foreground"><X className="size-3" /></button>
          </span>
        ) : continues ? (
          <span data-testid={ASSIST_TID.continues} className="inline-flex w-fit max-w-full items-center gap-1 rounded-md bg-gray-3 px-1.5 py-0.5 text-1 text-gray-11">
            <span className="truncate">{C.continues(continues)}</span>
            <button type="button" aria-label={C.startNew} title={C.startNew} onClick={() => { onNewConversation(); toField(); }} className="text-gray-10 hover:text-foreground"><X className="size-3" /></button>
          </span>
        ) : null}
        {aboutLabel ? (
          <span data-testid={ASSIST_TID.about} className="inline-flex w-fit max-w-full items-center gap-1 rounded-md bg-gray-3 px-1.5 py-0.5 text-1 text-gray-11" data-entity={about!.entity}>
            <span className="truncate">{ASSIST_COPY.aboutThis(aboutLabel)}</span>
            <button type="button" aria-label={ASSIST_COPY.clearAbout(aboutLabel)} title={ASSIST_COPY.clearAbout(aboutLabel)} onClick={() => { onClearAbout(); toField(); }} className="text-gray-10 hover:text-foreground"><X className="size-3" /></button>
          </span>
        ) : null}
        <div className="flex items-end gap-1.5">
          {/* While listening the live words fill this field (at 16 px, four lines at most, older lines scrolling up);
              clicking or typing in them stops the send. The layer draws the tentative tail in gray. */}
          <div className="relative min-w-0 flex-1">
            {field(cn("max-h-[6.5rem] px-1 py-1", hearing || sheet ? "text-[16px] leading-6" : "text-2"), cn("px-1 py-1", hearing || sheet ? "text-[16px] leading-6" : "text-2"))}
          </div>
          {micMode !== "none" ? (
            <button type="button" data-testid={ASSIST_TID.mic} data-mode={micMode} aria-label={ASSIST_COPY.mic} aria-pressed={hearing} title={hearing ? ASSIST_COPY.stop : micTitle} onClick={onMic}
              className={cn("grid size-7 shrink-0 place-items-center rounded-full text-gray-11 hover:bg-gray-3", hearing && "bg-red-3 text-red-11")}>
              {hearing ? <Square className="size-3" /> : <Mic className="size-3.5" />}
            </button>
          ) : null}
          <button type="submit" data-testid={ASSIST_TID.send} aria-label={hearing ? C.sendNow : ASSIST_COPY.send} disabled={!text.trim() && !hearing} className="grid size-7 shrink-0 place-items-center rounded-full bg-gray-12 text-white disabled:opacity-40"><ArrowUp className="size-3.5" /></button>
        </div>
        {voice === "transcribing" ? <p data-testid={ASSIST_TID.transcript} aria-live="off" className="px-1 text-1 text-gray-10">{ASSIST_COPY.transcribing}</p> : null}
        {hearing ? (
          <div className="flex flex-wrap items-center gap-1.5 px-1">
            <p data-testid={ASSIST_TID.transcript} aria-live="off" className="min-w-0 flex-1 text-1 text-gray-10">{edited ? C.editHint : words.hint}</p>
            <button type="button" onClick={() => { onTypeInstead(); toField(); }} className="h-6 rounded-md px-1.5 text-1 text-gray-11 hover:bg-gray-2">{C.typeInstead}</button>
            <button type="button" onClick={onClose} className="h-6 rounded-md px-1.5 text-1 text-gray-11 hover:bg-gray-2">{ASSIST_COPY.close}</button>
          </div>
        ) : edited && text ? <p className="px-1 text-1 text-gray-10">{C.editHint}</p> : null}
        {voice !== "idle" ? <CaptionsLine mode={micMode} className="px-1" /> : null}
        {note("px-1")}
      </form>
    </FloatingCard>
  );
}

/**
 * The listening pill (option B): Cancel, the level as a wave, the time listened, and Send. Under the live words at the
 * cursor; `inline` in a row of its own card (a short answer's follow-up field), where it sits flat on a gray fill.
 */
function ListenPill({ level, mode, onCancel, sendTitle, inline = false }: { level: number | null; mode: string; onCancel: () => void; sendTitle: string; inline?: boolean }) {
  const s = useElapsed();
  return (
    <div data-testid={ASSIST_TID.listenPill} data-mode={mode}
      className={cn("flex shrink-0 items-center gap-2 rounded-full px-1", inline ? "h-8 bg-gray-a3" : "h-9 bg-card shadow-[var(--shadow-modal)]")}>
      <button type="button" data-testid={ASSIST_TID.listenCancel} aria-label={M.cancelListening} title={M.cancelTitle} onClick={onCancel}
        className="grid size-7 place-items-center rounded-full text-gray-11 hover:bg-gray-3"><X className="size-3.5" /></button>
      <LevelWave level={level} />
      <span data-testid={ASSIST_TID.listenTimer} className="text-1 tabular-nums text-gray-11">{clockOf(s)}</span>
      <button type="submit" data-testid={ASSIST_TID.send} aria-label={C.sendNow} title={sendTitle}
        className="grid size-7 place-items-center rounded-full bg-gray-12 text-white"><ArrowUp className="size-3.5" /></button>
    </div>
  );
}
