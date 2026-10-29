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
// The answer is a card next to the cursor, the panel's own turn anatomy made small (option B, Nitish 2026-10-27): a
// header with the conversation's title, "Open in panel" (the panel opens on the full answer) and Close; the question
// on one line; the summary (three lines that always say what it is about); one action row (Copy and Read aloud); and a
// follow-up field. Approval cards and Open run are the panel's alone. The action buttons under an answer (Show me,
// Take me there, the choices, "show me that") are archived behind answerActionsOn (lib/answer-actions.ts, off by
// default). Voice out reads the summary; its switches are in the Viewing as menu. At the desk (the panel docks, or the
// Agent page) a question that works shows a one-line status pill at the cursor instead, and the panel stays as the
// person has it (Nitish 2026-10-27): once the answer is ready and is the panel's (a hand-off, a task, an answer that
// cannot live in the card: answerHome), the panel opens and the pill flies from the cursor onto that turn (flight.tsx),
// whose follow-ups are then the panel's. A press on the working pill opens the panel early, and the pill flies in at
// once. A short lookup grows from the pill into the card. Below the docked width the card works as before.
// Nothing moves the page unless the request asked to be shown (the run's show tier, enforced by the server's allowlist
// and again here by tierPlays). This component is also the one
// owner of the ask path, the effect queue and voice out, which the panel reaches through bridge.tsx. Nothing here
// approves, submits, saves, deletes, sends or runs anything: a change is a proposal and its approval card, in the
// panel, is the person's to press, and voice never approves.
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ArrowDown, ArrowUp, Check, ChevronRight, Copy, MapPin, Mic, PanelRightOpen, Sparkles, Square, Volume2, X } from "lucide-react";
import { Button, ShimmerText, Spinner } from "@weft/ui/components";
import { cn } from "@weft/ui";
import { TID, W3_TOPBAR_SHELL_DOM } from "@weft/contracts";
import {
  ASSIST_ANCHORS, ASSIST_TID, checkIntent, checkRoute, fillSelectors, isShowTier, SHORT_ANSWER,
  type AssistPlace, type AssistRunAccepted, type ClosingChip, type EntityRef, type ShowTier, type WalkStepEffect,
} from "../../../../../packages/contracts/src/ext/assist";
import { AGENT_MODE_TID, DIALOGUE_SUMMARY, fitDialogue } from "../../../../../packages/contracts/src/ext/agent-mode";
import type { Scene } from "../../../../../packages/contracts/src/ext/present";
import type { AnswerSource } from "../../../../../packages/contracts/src/ext/chat-turn";
import type { SpokenReply } from "../../../../../packages/contracts/src/ext/spoken";
import { client, errorText, getPrincipal, invalidate, mountedQueries, PRINCIPALS, rawFetch, usePrincipal } from "@/lib/api/hooks";
import { isTerminal, watchRun, type RunWatch } from "@/lib/api/sse";
import { HOSTED } from "@/lib/hosted/flags";
import { normalizePath } from "@/lib/pathname";
import { setUrlState } from "@/lib/url-state";
import { useTour } from "../tour/tour-provider";
import { TourRing } from "../tour/tour-ring";
import { reducedMotion } from "../tour/dom";
import { useAgent } from "../app/agent-context";
import { rectOf, type Rect } from "../tour/geometry";
import { answerPlain, parseAnswer, recordNames } from "../app/agent/answer";
import { chartsFor, stepSummary } from "../app/agent/run-steps";
import { copyText, QuestionBubble, TURN_COPY } from "../app/agent/turn";
import { answerCopyText, runLiveTitle } from "../app/agent/work-line";
import { taintText } from "../app/agent/untrusted";
import { shownTaint, useUntrustedFlagging } from "@/lib/untrusted-flag";
import { answerActionsOn, useAnswerActions } from "@/lib/answer-actions";
import { selectionFromSearch } from "../app/agent-page/threads";
import { AGENT_MODE_COPY as M, ASSIST_COPY, CONVERSATION_COPY as C, TASK_COPY } from "./copy";
import { agentStart, buildCursor, captureStart, keyboardStart, lastPointer, startCursorTracking, type CursorStart } from "./context";
import { openLayer, OWN, readScreen, selectedText, thingAt, type Registered } from "./dom";
import { applyEffect, playSource, type EffectEnv } from "./effects";
import { sourcePlan } from "./source-core";
import { offeredIntents } from "./intents";
import { presentScenes, useAssistIcon, useAssistVoice, useKeepListening } from "./prefs";
import { summarizeRecords } from "./records-core";
import {
  agentClickWasDrag, agentCue, agentModeTakesClick, createControlClickGuard, createMenuGuard, createRightButton, escapeLeavesAgentMode, HANDS_FREE_LISTEN, HOLD_LISTEN, UNTIL_SENT_LISTEN,
  HOLD_TO_TALK_MS, isControlClick, isMacPlatform, isRightPress, PANEL_SURFACES, rightPressIsOurs, type VoiceKind,
} from "./agent-mode-core";
import { AgentCueNearCursor, AgentCursor, AgentOutline } from "./agent-mode";
import { chipLabel, effectsToPlay, effectTrailLabel, fitAssistRequest, progressSteps, refusedChange, type AssistTrace } from "./run-core";
import { closingPlays, closingWaits, composing, iconHidden, isAssistHotkey, sheetReserve, stopAfterCancel, type StopState } from "./surface-core";
import { pushTrail, startTrail, syncTrail, trailEvents } from "./trail";
import { AgentRing, CursorIcon, FloatingCard, InLayer, useLayerHost, useTrackedRect } from "./visuals";
import { browserNoVoiceMessage, browserVoiceInMode, dictationKnown, listen, useVoiceInMode, type Listening } from "./voice-in";
import { CaptionsLine, clockOf, LevelMeter, LevelWave, LiveWords, liveFieldClass, useElapsed, useMicTitle } from "./live-words";
import { primeVoice, speak, stopSpeaking } from "./voice-out";
import { WalkPlayer } from "./walk";
import { IDLE_VIEW, TaskPresenter, type PresenterView } from "./presenter";
import { cardHeld, holdOn, isTakeOver, lastSegment, NO_HOLD, spokenCaption, watching, type CardHold } from "./presenter-core";
import { TaskCard } from "./task-card";
import { landingOf, PillFlight, type FlightPlan } from "./flight";
import { useAddAssistNote, useRegisterAssistOwner, useRequestFollowWindow, type AskOptions } from "./bridge";
import { registerTourAgent } from "./tour-seam";
import { cardTitleFor,
  answerHome, chipsFor, chipText, continuesConversation, cursorShape, deicticChips, deicticPlan, dialogueLine, DOCK_MIN_PX, draftTurn, escapeLayer, filedNotice, filedPending, FOLLOW_WINDOW_LISTEN, followWindowListens, heldEnd,
  KEEP_LISTENING_MS, keepTalkingLine, listenCopy, liveFieldHeight, pageOfRoute, panelOverlays, pickOptions, readsDeictic, readsNewQuestion, readsStopWord, runErrorLine, needsSpoken, turnVoiceLine, type HeldEnd, type TurnChips,
} from "./conversation-core";

/** Open layers that close on Escape themselves (a drawer, the command menu, a menu, a popover, a listbox). */
const OPEN_LAYER = "[role=dialog],[role=alertdialog],[role=menu],[role=listbox],[data-radix-popper-content-wrapper]";
/** The guided tour's card: agent mode leaves its clicks and right-clicks to it (Next, Back, Exit, the question to copy). */
const TOUR_CARD = "[data-tour-card]";
/** Fields, whose own Escape (a rename that is cancelled, a search that is cleared) is theirs. */
const FIELD = "input,textarea,select,[contenteditable]:not([contenteditable='false'])";
/** The key's target or focus is in an open layer or a field on the page, not in the assistant's own surfaces. */
const onPageLayer = (e: KeyboardEvent): boolean =>
  [e.target, document.activeElement].some((el) => el instanceof Element && !el.closest(`[data-assist-ui],${TOUR_CARD}`) && !!el.closest(`${OPEN_LAYER},${FIELD}`));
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
   * changes it filed: its trace's brief), and the run "Open in panel" opens the panel on.
   */
  summary?: string | null;
  detailsRun?: string | null;
  /** Such a run's full answer (what Copy copies) and the line voice out says for it (what Read aloud says). */
  answer?: string | null;
  voice?: string | null;
  /** The trace that line was said from, so Read aloud can ask for its spoken words when voice was off then. */
  voiceTrace?: AssistTrace | null;
  /**
   * At the desk, the hand-off's or the task's run whose answer is the panel's (from the moment it is known), and how it
   * ended (null while it works): the cursor shows the status pill for it until it flies into the panel.
   */
  held?: { runId: string; end: HeldEnd | null } | null;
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
interface Pointing { key: number; target: HTMLElement; label: string; done: () => void }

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
  const requestFollow = useRequestFollowWindow();
  const iconOn = useAssistIcon();
  const voiceOn = useAssistVoice();
  const keepListening = useKeepListening();
  const docked = useMedia("(hover: none) and (pointer: coarse)");
  const sheet = useMedia("(max-width: 767px)");
  /** The panel docks at this width: the desk, where hand-off variant 1 holds (the status pill, the panel on its own). */
  const docks = useMedia(`(min-width: ${DOCK_MIN_PX}px)`);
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
  // The ring on what an effect or a citation chip showed (it says its own label to screen readers).
  const [pointer, setPointer] = useState<Pointing | null>(null);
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
  /** The pill's flight into the panel, while it flies (Nitish 2026-10-27). */
  const [flight, setFlight] = useState<FlightPlan | null>(null);
  const flightN = useRef(0);
  /** The archived answer actions (Show me, Take me there, the choices): off unless answerActionsOn. */
  const actionsOn = useAnswerActions();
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
  /** An assist run whose hand-off is not named yet (watchAssist), and whether its pill was pressed meanwhile (openEarly). */
  const handingOff = useRef<{ runId: string; pressed: boolean } | null>(null);
  const played = useRef(new Set<string>());
  const queue = useRef<Promise<void>>(Promise.resolve());
  /**
   * What waits for a Stop's answer (stopTurn): a run's closing, and a hand-off, that the page saw while the cancel was
   * on its way. The answer plays the closing (the run had already ended) or hands over (the cancel did not go through).
   */
  const closingHeld = useRef<{ exId: number; t: AssistTrace } | null>(null);
  const handoffHeld = useRef<{ exId: number; to: string } | null>(null);
  /** A hand-off's or a task's run that settled while a Stop was on its way: it flies in once the cancel answers, unless it stopped. */
  const landHeld = useRef<{ exId: number; runId: string } | null>(null);
  /** The turn the pill last flew into, with the turn number (seq) after it: what follows it in that turn may use it. */
  const landed = useRef<{ runId: string; seq: number } | null>(null);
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
  /**
   * The turn (its `seq`) during which the person pressed or typed outside the assistant's own surfaces: a menu, a
   * dialog or a field they went to then takes its own Escape before the cursor's (onKey).
   */
  const wentOut = useRef(-1);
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
  // Speak answers turned off (its switch is in the Viewing as menu): what Weft is saying stops there and then.
  const voiceWas = useRef(voiceOn);
  useEffect(() => { if (voiceWas.current && !voiceOn) quiet(); voiceWas.current = voiceOn; }, [voiceOn]); // eslint-disable-line react-hooks/exhaustive-deps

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
    setPhase("idle"); setPointer(null); setWalk(null); setNotes([]); setVoice("idle"); setVoiceNote(null); setText(""); setTail(""); setLevel(null); setReplying(false); setContinuing(false);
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
  /** The desk (hand-off variant 1): the panel docks beside the page, or the Agent page's feed holds the turn. Never a phone's sheet. */
  const deskNow = () => !sheetRef.current && (onAgentPage() || window.innerWidth >= DOCK_MIN_PX);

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
      setPointer({ key: ++pointKey.current, target: el, label, done });
      // A ring that never reports it is up (a hidden tab) does not hold the queue.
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
  /** A citation chip's source (answer sources): checked again, then its page opened and what its line is about ringed. */
  const openSource = (source: AnswerSource, note: (t: string) => void = addNote) => {
    const p = sourcePlan(source, { hosted: HOSTED });
    if (!p) return;
    clearOverlay();
    enqueue(`source:${p.href}:${++pointKey.current}`, env(ctrl.current.signal, registry.current, note), (e) => playSource(p, e));
  };

  /**
   * Says a line (voice out's chain); resolves true when it was said to the end. `unavailable`: this browser cannot speak
   * (the line under the card says so; an answer the panel holds says it on its turn there).
   */
  const say = useCallback(async (line: string | null | undefined, opts: { unavailable?: () => void } = {}): Promise<boolean> => {
    if (!line) return false;
    speakCtrl.current?.abort();
    const c = new AbortController();
    speakCtrl.current = c;
    setSpeech(null);
    setTalking(true);
    const used = await speak(line, { signal: c.signal, onProgress: (p) => setSpeech(ASSIST_COPY.voiceDownloading(Math.min(100, Math.round((p.loaded / Math.max(1, p.total)) * 100)))) });
    if (speakCtrl.current === c) { speakCtrl.current = null; setTalking(false); }
    if (!c.signal.aborted) setSpeech(used ? null : ASSIST_COPY.voiceUnavailable);
    if (!c.signal.aborted && !used) opts.unavailable?.();
    return !!used && !c.signal.aborted;
  }, []);

  /** The trace once more (its last step may land a moment after the run row says it ended). */
  const readTrace = async (runId: string): Promise<AssistTrace | null> => {
    try {
      const res = await rawFetch(`/api/v1/agent/runs/${encodeURIComponent(runId)}/trace`, { headers: { accept: "application/json", "x-weft-principal": getPrincipal() } });
      return res.ok ? ((await res.json()) as AssistTrace) : null;
    } catch { return null; }
  };

  /** Spoken words asked for, by run (withSpoken): each run's are asked for once, unless the ask failed. */
  const spokenAsks = useRef(new Map<string, Promise<string | null>>());
  /**
   * The trace with its spoken words (contracts ext/spoken.ts), asked for only when voice is about to say a finished
   * answer whose trace has none yet (`need`: voice is on, or Read aloud was pressed; needsSpoken): POST
   * /v1/agent/runs/:id/spoken settles them once on the server (one small call on a live provider, else code's summary)
   * and keeps them. A failed ask leaves the trace as it was, so voice says the dialogue's summary.
   */
  const withSpoken = async (t: AssistTrace | null, need: boolean = voiceRef.current): Promise<AssistTrace | null> => {
    if (!t || !need || !needsSpoken(t)) return t;
    const id = t.run.id;
    let ask = spokenAsks.current.get(id);
    if (!ask) {
      ask = (client.post("/v1/agent/runs/:id/spoken", { params: { id } }) as Promise<SpokenReply>).then((r) => r.spoken ?? null, () => null);
      spokenAsks.current.set(id, ask);
      void ask.then((v) => { if (v === null) spokenAsks.current.delete(id); });
    }
    const spoken = await ask;
    return spoken ? { ...t, spoken } : t;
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
   * A cursor turn is over: the card shows its summary (agent mode, feature 1) with "Open in panel" in its header; voice
   * out says that summary, never the full answer. At the desk an answer that cannot live in the card (answerHome: a
   * long one, a chart, more than one record) is the panel's: the pill flies into the panel, which opens on it
   * (landInPanel); it is never shown in the card first. Nothing moves the page on its own.
   * `stop`: the turn's Stop as it is now (stopTurn passes the cancel's answer, which the exchange has not shown yet).
   */
  const finish = (exId: number, t: AssistTrace, stop: StopState = exRef.current?.stop ?? "idle") => {
    if (seq.current !== exId) return;
    rememberChips(t, exRef.current?.threadId || null);
    // A Stop on its way when the run ended: the cancel's answer decides (stopTurn), since the run may have ended first.
    if (closingWaits(t.run.status, stop)) { closingHeld.current = { exId, t }; return; }
    if (!closingPlays(t.run.status, stop)) return;
    if (t.run.status !== "done" && t.run.status !== "waiting") { agentRef.current.setShape(t.run.id, "long"); return; }
    const shape = shapeOf(t);
    agentRef.current.setShape(t.run.id, shape);
    const home = answerHome({ shape, chips: t.closing?.chips.length ?? 0, charts: chartsFor(t.steps, exRef.current?.question).length });
    const panelHome = deskNow() && home === "panel";
    if (!panelHome) setExchange((x) => (x && x.id === exId ? { ...x, shape } : x));
    // The panel's answer: the pill keeps working while the run's moves play (a ring, a page opened, a note they leave),
    // so none is cut short; then it flies into the panel, which opens on the answer.
    else void queue.current.then(() => { if (seq.current === exId) landInPanel(t.run.id, { done: true }); });
    if (voiceRef.current) {
      // The dialogue's summary, which says what waits for a decision from the run's own filed cards. Keep listening
      // opens the follow-up window after it: on the card's follow-up field, or, for an answer the panel holds (the
      // pill has no field, and that conversation's follow-ups are the panel's), on the mic of the composer that holds
      // the conversation, once the pill has flown in and nothing else was asked since.
      const spoken = !!exRef.current?.spoken;
      const unavailable = panelHome ? () => addPanelNote(t.run.id, ASSIST_COPY.voiceUnavailable) : undefined;
      const sayTurn = (heard: AssistTrace) => {
        const line = turnVoiceLine(heard, shape, onAgentPage());
        void say(line, { unavailable }).then((done) => {
          if (!done || !spoken) return;
          if (!panelHome) { if (exRef.current?.id === exId) openFollowWindow(exId, exRef.current.threadId); return; }
          if (keepRef.current) void queue.current.then(() => { if (landed.current?.runId === t.run.id && landed.current.seq === seq.current) requestFollow(); });
        });
      };
      // With no spoken words in its trace yet, they are asked for first; the answer is still the one to say once they
      // come if nothing else was asked meanwhile (its card is still up, or its pill landed in the panel and stayed).
      const still = () => seq.current === exId || (landed.current?.runId === t.run.id && landed.current.seq === seq.current);
      if (!needsSpoken(t)) sayTurn(t);
      else void withSpoken(t).then((heard) => { if (heard && still()) sayTurn(heard); });
    }
  };

  /**
   * A task or handoff that settles waiting on the changes it filed says so: voice out speaks the filed line (when it is
   * on and the tab is visible), and, from the pointer, the dialogue shows the run's summary (its trace's brief, which
   * names what waits) in place of its "Working on" line, or on its own when nothing else is open. Counts are the run's
   * own filed cards, still pending. A task from the pointer that ends done shows its summary in the dialogue too, if
   * the dialogue still shows it. `lead`: a panel turn that handed off or a task asked in the panel, whose answer
   * nobody hears otherwise (nothing is said while it works): when the chat run ends done, voice out says its spoken
   * line (on and visible only, as for the filed line). At the desk the pointer's pill for the run shows the step it is
   * on from this watch, and once the run settles the pill flies into the panel (a stopped one says so in the pill:
   * heldEnd), and nothing opens at the pointer once it closed.
   */
  const announceFiled = (runId: string, opts: { pointer: boolean; lead?: boolean }) => {
    let settled = false;
    let stop: (() => void) | null = null;
    /** The dialogue shows this task's "Working on" line now. */
    const showsTask = () => { const x = exRef.current; return phaseRef.current === "card" && x?.lane === "task" && x.chatId === runId; };
    /**
     * The pill holds this run, which settled: every end but a stop flies the pill into the panel, where its answer, its
     * approval cards or the failure with Retry are (once a Stop on its way has its answer); a stopped turn says so in
     * the pill.
     */
    const settle = (end: HeldEnd | null) => {
      const x = exRef.current;
      if (!end || x?.held?.runId !== runId || x.held.end) return;
      setExchange((e) => (e?.held?.runId === runId && !e.held.end ? { ...e, held: { runId, end } } : e));
      if (end === "stopped" || x.stop === "stopped") return;
      if (x.stop === "sending") { landHeld.current = { exId: x.id, runId }; return; }
      landInPanel(runId, { done: true });
    };
    stop = watchRun(runId, (w) => {
      // The pill that holds this run shows the step it is on (one watch: the pill opens no stream of its own).
      if (opts.pointer && !settled) setExchange((e) => (e?.held?.runId === runId && !e.held.end ? { ...e, chat: w } : e));
      const status = w.run?.status;
      if (settled || !status || !ended(status)) return;
      settled = true;
      queueMicrotask(() => stop?.());
      // Whether the pointer showed this task before it settled (its pill flies in as it settles).
      const shown = showsTask();
      if (opts.pointer && status !== "waiting") settle(heldEnd({ status, pending: 0 }));
      if (status === "done" && opts.lead) {
        if (!voiceRef.current || document.visibilityState !== "visible") return;
        void (async () => {
          const seen = traceOf(w);
          const t = await withSpoken(seen?.run?.summary ? seen : (await readTrace(runId)) ?? seen);
          if (t && voiceRef.current) void say(turnVoiceLine(t, "long", onAgentPage()));
        })();
        return;
      }
      if (status === "done" && opts.pointer) {
        void (async () => {
          const seen = traceOf(w);
          const t = await withSpoken(seen?.brief || seen?.run?.summary ? seen : (await readTrace(runId)) ?? seen);
          // A done task with no prose of its own still stops saying it works.
          const line = (t ? dialogueLine(t) : null) ?? (onAgentPage() ? M.noWordsBelow : M.noWords);
          if (!shown) return;
          // Below the docked width the card says it; at the desk the pill has flown into the panel, where it is.
          const x = exRef.current;
          if (x && showsTask()) setExchange((e) => (e && e.id === x.id ? { ...e, summary: line, answer: t?.run.summary ?? null, voice: t ? turnVoiceLine(t, "long", onAgentPage()) : null, voiceTrace: t } : e));
          if (t && voiceRef.current && document.visibilityState === "visible") void say(turnVoiceLine(t, "long", onAgentPage()));
        })();
        return;
      }
      if (status !== "waiting") {
        // A task from the pointer that failed or was stopped: the dialogue no longer says it is working.
        if (status !== "done" && opts.pointer && shown && showsTask()) { const x = exRef.current!; setExchange((e) => (e && e.id === x.id ? { ...e, summary: M.taskEnded(x.question, onAgentPage()) } : e)); }
        return;
      }
      void (async () => {
        const seen = traceOf(w);
        const t = seen?.cardsFiled ? seen : (await readTrace(runId)) ?? seen;
        const n = filedPending(t);
        if (opts.pointer) settle(heldEnd({ status, pending: n }));
        const notice = filedNotice(n, onAgentPage());
        if (!notice || document.visibilityState !== "visible") return;
        if (voiceRef.current) void say(notice.voice);
        if (!opts.pointer) return;
        const line = (t ? dialogueLine(t) : null) ?? notice.pointer;
        const said = { summary: line, answer: t?.run.summary ?? null, voice: notice.voice };
        if (showsTask()) { const x = exRef.current!; setExchange((e) => (e && e.id === x.id ? { ...e, ...said } : e)); return; }
        if (phaseRef.current !== "idle" || live.current.walk || deskNow()) return;
        const exId = ++seq.current;
        setExchange({ id: exId, question: "", threadId: agentRef.current.activeThreadId ?? "", spoken: false, assistId: null, assist: null, chatId: runId, chat: null, error: null, stop: "idle", lane: "task", tier: null, shape: "long", pick: null, ...said, detailsRun: runId });
        setPhase("card");
      })();
    });
    panelStops.current.push(() => stop?.());
  };

  /**
   * The cursor's turn is in its own conversation, which the panel (or the Agent page) may no longer show: the person
   * pressed New conversation or picked another one while the pill worked. It is shown again (rebuilt from the runs
   * list), so the turn is there to bring into view. `ifEmpty`: only when what is shown now has nothing of its own yet,
   * so the panel opening on its own never sweeps away a conversation the person started meanwhile (pressing the pill
   * still brings the turn's back). True when it brought it back.
   */
  const showConversation = (threadId: string | null | undefined, opts: { ifEmpty?: boolean } = {}): boolean => {
    if (!threadId) return false;
    if (onAgentPage()) {
      const sel = selectionFromSearch(window.location.search);
      if ((sel.kind === "thread" && sel.threadId === threadId) || (opts.ifEmpty && sel.kind !== "new")) return false;
      setUrlState({ thread: threadId, run: null });
      return true;
    }
    const a = agentRef.current;
    if (a.activeThreadId === threadId || (opts.ifEmpty && a.thread.length)) return false;
    a.adoptThread(threadId);
    return true;
  };

  /**
   * The pill leaves the cursor for the panel: the cursor's surface closes and its watches stop, while what the run
   * showed on the page (a ring, a walkthrough), what Weft is saying and the run itself go on.
   */
  const releaseCard = () => {
    stopWatching();
    listening.current?.cancel();
    listening.current = null;
    setListenKind(null);
    sendAsked.current = false;
    closeEar();
    seq.current++;
    endPresenter();
    returnFocus.current = null;
    setExchange(null);
    setPhase("idle"); setNotes([]); setVoice("idle"); setVoiceNote(null); setText(""); setTail(""); setLevel(null); setFollowUntil(null); setEdited(false);
  };

  /** Moves focus to a turn's heading once it is there (a frame or two), unless focus went somewhere else meanwhile. */
  const focusTurnLater = (runId: string) => {
    let n = 0;
    const go = () => {
      const h = landingOf(runId)?.querySelector<HTMLElement>("[data-turn-heading]");
      if (h) { if (focusIsOurs()) h.focus({ preventScroll: true }); return; }
      if (++n < 30) requestAnimationFrame(go);
    };
    requestAnimationFrame(go);
  };

  /**
   * The turn's answer is the panel's (Nitish 2026-10-27): the panel opens on it, with the panel's own open (on the Agent
   * page, which has no panel, the page's feed takes it), and the pill flies from the cursor onto that turn. A panel that
   * opens now (or whose conversation is brought back) brings the turn into view; one that was open has followed it
   * since, unless the person scrolled it. Focus that was on the pill (or nowhere) goes to the turn's heading. Under
   * reduced motion nothing flies: the pill goes and the panel opens. `done`: the answer is in (the pill that flies
   * shows a check, not the spinner). `press`: the person pressed the pill, which always brings the turn's conversation
   * back and the turn into view with focus on it, as Open in panel does; landing on its own never sweeps away a
   * conversation the person started meanwhile.
   */
  const landInPanel = (runId: string, opts: { done: boolean; press?: boolean }) => {
    const card = document.querySelector<HTMLElement>(`[data-testid="${ASSIST_TID.popover}"]`);
    const from = card ? rectOf(card.getBoundingClientRect()) : null;
    const line = card?.querySelector(`[data-testid="${AGENT_MODE_TID.pillLine}"]`)?.textContent ?? "";
    const focus = focusIsOurs() || !!opts.press;
    const a = agentRef.current;
    const brought = showConversation(exRef.current?.threadId, { ifEmpty: !opts.press });
    const opens = !onAgentPage() && !a.open;
    if (opens) a.setOpen(true, { auto: true });
    if (opens || brought || opts.press) a.requestFocus(runId, focus);
    else if (focus) focusTurnLater(runId);
    releaseCard();
    landed.current = { runId, seq: seq.current };
    if (from && !reducedMotion()) setFlight({ key: ++flightN.current, from, runId, line, done: opts.done });
  };

  /**
   * A task or a handoff is the conversation's. At the desk the cursor keeps the status pill while it works, and the
   * panel stays as the person has it (Nitish 2026-10-27): closed, or open and following the turn (the Agent page's feed
   * too). Once it settles the pill flies into the panel (announceFiled). Below the docked width the card says what it
   * works on, and its "Open in panel" opens the panel on it; the panel is scrolled to the task's turn, and focus moves
   * into it only when it is already open as a modal overlay. Voice out says nothing while it works (Nitish 2026-10-27),
   * only what it settled on.
   */
  const toPanel = (runId: string) => {
    const a = agentRef.current;
    if (deskNow()) { if (onAgentPage() || a.open) a.requestFocus(runId, false); }
    else a.requestFocus(runId, a.open && !onAgentPage() && window.innerWidth < DOCK_MIN_PX);
    announceFiled(runId, { pointer: true });
  };

  /** An assist run handed off to `to`: the turn is the panel's task from now on (toPanel). */
  const handOver = (exId: number, to: string) => {
    if (seq.current !== exId) return;
    const held = deskNow() ? { runId: to, end: null } : null;
    setExchange((e) => (e && e.id === exId ? { ...e, chatId: to, lane: "task", held } : e));
    toPanel(to);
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
        // HANDED_OFF names the chat run on its terminal step, which may not be in this read yet. The pill still works
        // meanwhile: pressed now (openEarly), the turn is the panel's, and the hand-off goes on there once it is named.
        const q = exRef.current?.question;
        const who = getPrincipal();
        const waits = tr.run.terminalReason === "HANDED_OFF" && !tr.handoff?.to;
        if (waits) handingOff.current = { runId, pressed: false };
        for (let i = 0; tr && tr.run.terminalReason === "HANDED_OFF" && !tr.handoff?.to && i < 6; i++) {
          await new Promise((r) => setTimeout(r, 300));
          tr = (await readTrace(runId)) ?? tr;
        }
        const pressed = waits && handingOff.current?.runId === runId && handingOff.current.pressed;
        if (waits && handingOff.current?.runId === runId) handingOff.current = null;
        if (pressed && tr?.handoff?.to && getPrincipal() === who) {
          invalidate();
          agentRef.current.replaceRun(runId, tr.handoff.to, { task: true, label: q });
          announceFiled(tr.handoff.to, { pointer: false, lead: true });
          return;
        }
        if (seq.current !== exId || !tr) return;
        if (tr !== t) { setExchange((e) => (e && e.id === exId && e.assist ? { ...e, assist: { ...e.assist, trace: tr } } : e)); play(runId, { ...w, steps: tr.steps, run: tr.run }, tier, env(ctrl.current.signal, registry.current, note), note); }
        invalidate();
        if (tr.handoff?.to) {
          // The handoff's chat run takes the assist run's place in the thread, and the panel holds it.
          const to = tr.handoff.to;
          agentRef.current.replaceRun(runId, to, { task: true, label: exRef.current?.question });
          // Stop was pressed before the page saw the handoff: the cancel stops the chat run too (the server's cancel of
          // a handed off assist run), so the panel does not open and nothing says it works; the turn ends stopped. A
          // cancel that does not go through hands it over then (stopTurn).
          const stop = exRef.current?.id === exId ? exRef.current.stop : "idle";
          if (stop === "sending" || stop === "stopped") { if (stop === "sending") handoffHeld.current = { exId, to }; return; }
          handOver(exId, to);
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
    // call (archived: only with answerActionsOn). A chip from an older or another conversation (or another person's)
    // is never played: the words are sent.
    const continued = continuedThread(opts);
    const chips = !opts.choice && answerActionsOn() && readsDeictic(q) ? deicticChips(lastChips.current, { threadId: continued, at: Date.now(), principal: getPrincipal() }) : null;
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
    // The new turn's: the last ring ("Audit chain") goes with what it said.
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
        // A task is the panel's from the start: the pill works until it settles and then flies in. Its scenes play only
        // with assist.presentScenes on for a task that was itself a request to be shown (or, archived, when asked:
        // "Show me what happened").
        const held = deskNow() ? { runId: res.runId, end: null } : null;
        setExchange((e) => (e && e.id === exId ? { ...e, lane: "task", chatId: res.runId, threadId: res.threadId || threadId, tier, held } : e));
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

  /**
   * Stop on the working card or the pill: the run is cancelled (a hand-off's or a task's own run once it is the
   * panel's), and the card or the pill says nothing else changes. What the page saw while the cancel was on its way
   * waits for its answer: a run that had already ended shows its answer after all (or flies into the panel), and a
   * hand-off that did not stop goes to the panel.
   */
  const stopTurn = () => {
    const e = exRef.current;
    const id = e?.chatId ?? e?.assistId;
    if (!e || !id) return;
    const exId = e.id;
    const set = (stop: StopState) => setExchange((x) => (x && x.id === exId ? { ...x, stop } : x));
    set("sending");
    closingHeld.current = null;
    handoffHeld.current = null;
    landHeld.current = null;
    quiet();
    closeEar();
    const answered = (stop: StopState) => {
      set(stop);
      const closing = closingHeld.current;
      const handoff = handoffHeld.current;
      const land = landHeld.current;
      closingHeld.current = null;
      handoffHeld.current = null;
      landHeld.current = null;
      if (stop === "stopped") return;
      if (handoff?.exId === exId) { handOver(exId, handoff.to); return; }
      if (land?.exId === exId && seq.current === exId) { landInPanel(land.runId, { done: true }); return; }
      if (closing?.exId === exId) finish(exId, closing.t, stop);
    };
    void client.post("/v1/agent/runs/:id/cancel", { params: { id } }).then((row) => {
      const r = row as { status?: string; terminalReason?: string | null } | null;
      answered(stopAfterCancel(r?.status, r?.terminalReason));
    }, () => answered("failed"));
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
    // "Show me that" with chips from the previous turn of this conversation (archived: only with answerActionsOn): one
    // plays here, and a note it leaves is on that turn in the panel (the card is not open); several are offered in the
    // panel as "Pick one:". With the switch off the words are a question like any other.
    const last = lastChips.current;
    const chips = answerActionsOn() && readsDeictic(q) ? deicticChips(last, { threadId, at: Date.now(), principal: getPrincipal() }) : null;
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
    if (res.lane === "task") { announceFiled(runId, { pointer: false, lead: true }); return; }
    followTurn(runId, { question: q, threadId: runThread, spoken: !!opts.spoken, tier, registry: built.registry, signal, gone });
  };

  /**
   * A turn the panel holds, followed to its end: the panel's own questions, and a cursor question whose working pill
   * was pressed to open the panel early (openEarly). Its effects play only as its show tier allows (closing the overlay
   * first so the page can be seen), a hand-off hands the turn to its chat run, and its shape and spoken line follow
   * (voice on: a short answer whole, a long one by its lead line). Effects that closed the overlay (below the docked
   * width) took the panel away: the answer, and any note an effect leaves, are then shown at the pointer as well, where
   * the person is looking. `signal` and `gone`: the turn is no longer the panel's (askPanel's own).
   */
  const followTurn = (runId: string, x: { question: string; threadId: string; spoken: boolean; tier: ShowTier | null; registry: Map<number, Registered>; signal?: AbortSignal; gone?: () => boolean }) => {
    const { question: q, threadId: runThread, tier } = x;
    const signal = x.signal ?? panelCtrl.current.signal;
    const who = getPrincipal();
    const gone = x.gone ?? (() => signal.aborted || getPrincipal() !== who);
    let cleared = false;
    let shownAt: number | null = null;
    const cardNotes: string[] = [];
    const note = (t: string) => {
      addPanelNote(runId, t);
      if (!cleared || cardNotes.includes(t)) return;
      cardNotes.push(t);
      if (shownAt !== null && shownAt === seq.current) addNote(t);
    };
    const reg = x.registry;
    let done = false;
    const stop = watchRun(runId, (w) => {
      if (gone()) return;
      play(runId, w, tier, env(signal, reg, note), note, () => { cleared = true; });
      const t = traceOf(w);
      if (done || !t || !isTerminal(t.run.status)) return;
      done = true;
      invalidate();
      if (t.run.terminalReason === "HANDED_OFF") {
        // Nothing is said while the chat run works (Nitish, 2026-10-27): its answer is said once it is done (lead).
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
      if (voiceRef.current) void withSpoken(t).then((t) => { if (t && !gone()) void say(turnVoiceLine(t, shape)); });
      // Once the effects have played: if they closed the overlay, the answer is shown at the pointer (screen 9).
      void queue.current.then(() => { if (cleared && !gone()) shownAt = answerAtPointer({ question: q, threadId: runThread, spoken: x.spoken, runId, watch: w, tier, shape, notes: cardNotes }); });
    });
    panelStops.current.push(stop);
  };

  /**
   * The working pill pressed (Nitish 2026-10-27): the panel opens early on the turn's live work and the pill flies in at
   * once. A hand-off's or a task's run goes on as it was (its watch was already the panel's); the question's own run
   * goes on as a panel turn (followTurn), so its answer stays in the panel even when it is short, unless it had already
   * ended (finish has it). A question not yet accepted has no turn to land on yet: the press does nothing.
   */
  const openEarly = () => {
    const e = exRef.current;
    if (!e) return;
    if (e.held) { landInPanel(e.held.runId, { done: false, press: true }); return; }
    const runId = e.assistId;
    if (!runId || e.chatId) return;
    const over = handled.current.has(runId);
    const follow = { question: e.question, threadId: e.threadId, spoken: e.spoken, tier: e.tier, registry: registry.current };
    // A hand-off still naming its chat run (watchAssist) goes on in the panel once it does, rather than with the pill.
    if (over && handingOff.current?.runId === runId) handingOff.current.pressed = true;
    landInPanel(runId, { done: false, press: true });
    if (!over) followTurn(runId, follow);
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
  useRegisterAssistOwner({ ask: askPanel, playChip: (c, key) => playChip(c, panelNote(key)), playPlace: (pl, key) => playPlace(pl, panelNote(key)), openSource: (src, key) => openSource(src, panelNote(key)), replay: (id) => replay(id), stopSpeech: () => quiet() });
  // The guided tour's seam (tour-seam.ts): under autoplay the tour opens agent mode itself, at the point a step picks.
  const seam = useRef({ openComposer, leaveAgentMode, say, quiet });
  seam.current = { openComposer, leaveAgentMode, say, quiet };
  useEffect(() => registerTourAgent({
    openAt: (p) => seam.current.openComposer(p, agentStart(p, routeNow()), { agent: true, returnTo: null }),
    leave: () => seam.current.leaveAgentMode(false),
    readAloud: (t) => { primeVoice(); return seam.current.say(t); },
    stopSpeaking: () => seam.current.quiet(),
  }), []); // eslint-disable-line react-hooks/exhaustive-deps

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
  const live = useRef({ phase, walk, pointer, answered: false });
  useEffect(() => {
    /** An Escape the capture phase left to the page first (onKey): the bubble phase closes the cursor's if it is still unhandled. */
    let pageFirst: KeyboardEvent | null = null;
    const onKey = (e: KeyboardEvent) => {
      const l = live.current;
      // An input method's composition keeps its keys: its Escape cancels a candidate, not the composer.
      if (composing(e)) return;
      if (isAssistHotkey(e)) {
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
        // What the person went to while the cursor's turn is open (the pill stays through clicks for a whole hand-off)
        // takes its own Escape first, while nothing of the cursor's speaks or listens: a mic listening in the panel or
        // the Agent page composer, or a menu, a dialog or a field of theirs on the page (Radix layers listen on the
        // document and React fields at the root, after this capture phase). The card or the pill then closes only if
        // nothing there took the key (onAgentEscape, in the bubble phase), and the next Escape is the cursor's again.
        const page = !!document.querySelector(MIC_LISTENING) || (wentOut.current === seq.current && onPageLayer(e));
        const layer = escapeLayer({ speaking: talkingRef.current, listening: !!listening.current, open: true, page });
        if (layer === "page") { pageFirst = e; return; }
        e.preventDefault();
        e.stopPropagation();
        if (layer === "speech") { quiet(); return; }
        if (layer === "listening") { dropListening(); return; }
        leaveAgentMode();
      }
    };
    // Agent mode's own Escape, when it is the only layer the assistant holds (or the page had the first say): it leaves
    // agent mode and closes what the cursor holds unless something on the page took the key first (a Radix menu or
    // dialog prevents it, a React field stops it) or would have (focus in an open layer, the panel's mic listening).
    const onAgentEscape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || composing(e)) return;
      const deferred = pageFirst === e;
      pageFirst = null;
      if (!deferred && !agentModeRef.current) return;
      // The guided tour's card is a dialog too, but not one Escape closes: agent mode's Escape is still agent mode's there.
      const inLayer = [e.target, document.activeElement].some((el) => el instanceof Element && !el.closest(`[data-assist-ui],${TOUR_CARD}`) && !!el.closest(OPEN_LAYER));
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
        button, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, mac, handsFree: listenKindRef.current === "hands-free",
        inField: !!t?.closest("input,textarea,select,[contenteditable]:not([contenteditable='false'])"), inOwnUi: !t || !!t.closest(`[data-assist-ui],${TOUR_CARD}`),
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
      const el = !top || top.closest(OWN) || top.closest(PANEL_SURFACES) || top.closest(TOUR_CARD) ? null : thingAt(at.x, at.y, routeNow());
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
        inOwnUi: !!t?.closest(`[data-assist-ui],${TOUR_CARD}`), inPanel: !!t?.closest(PANEL_SURFACES), onLink: !!t?.closest("a[href]"),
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
  // The person's own press or key outside the assistant's surfaces (Escape and the hotkey aside): from then on in this
  // turn a menu, a dialog or a field they went to takes its own Escape first.
  useEffect(() => {
    const on = (e: Event) => {
      const k = e as KeyboardEvent;
      if (!e.isTrusted || (e.type === "keydown" && (k.key === "Escape" || isAssistHotkey(k)))) return;
      const t = e.target instanceof Element ? e.target : null;
      if (!t?.closest("[data-assist-ui]")) wentOut.current = seq.current;
    };
    const evs = ["pointerdown", "keydown"] as const;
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
    : exchange.held ? "held"
    : exchange.summary ? "notice"
    : exchange.error ? "error"
    : exchange.lane === "task" ? "task"
    : exchange.stop === "stopped" || finalT?.run.status === "cancelled" ? "stopped"
    : finalT && finalT.run.status !== "done" && finalT.run.status !== "waiting" ? "failed"
    : finalT && exchange.shape ? "answer"
    : "working";
  /**
   * How the hand-off's or the task's run ended (a Stop pressed here counts at once), or null while it works. Only a stop
   * stays at the cursor: every other end flies the pill into the panel as it settles.
   */
  const heldNow: HeldEnd | null = view === "held" ? (exchange?.stop === "stopped" ? "stopped" : exchange?.held?.end ?? null) : null;
  const agentPage = pathname === AGENT_PAGE;
  /** At the desk the cursor shows the status pill while a question works, until it grows into the card or flies into the panel. */
  const atDesk = !sheet && (docks || agentPage);
  const pill = phase === "card" && (view === "held" || (view === "working" && atDesk));
  const answered = phase === "card" && (view === "answer" || view === "notice" || view === "stopped" || view === "failed" || (view === "held" && !!heldNow));
  live.current = { phase, walk, pointer, answered };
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
  // A press outside the card closes a finished answer, a note or the pill that says its turn stopped (never a turn
  // still working). In agent mode a left click asks about what it clicked instead, which opens a new composer there.
  const outsideCloses = phase === "card" && view !== "working" && view !== "replay" && !(view === "held" && !heldNow) && !walk;
  useEffect(() => {
    if (!outsideCloses) return;
    const on = (e: PointerEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      if (!e.isTrusted || !t || t.closest(`[data-assist-ui],${TOUR_CARD}`) || e.button === 2) return;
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
  /**
   * The answer asks which one: with the choice buttons archived (answerActionsOn) a line under the answer names the
   * candidates, and the person types or says the name. Only for a question that asks to pick (pickOptions): the
   * answer itself always shows.
   */
  const choices = !actionsOn && view === "answer" ? pickOptions(finalT?.closing?.choose) : [];
  const chooseWords = choices.length ? M.which(choices.map((c) => chipLabel(c))) : "";
  /** The dialogue's summary: the run's own (its brief, else its answer's opening), or the notice's, or the task's line with its question. */
  const summary = view === "answer" && finalT ? dialogueLine(finalT) ?? (agentPage ? M.noWordsBelow : M.noWords)
    : view === "notice" ? exchange?.summary ?? ""
    : view === "task" ? M.working(exchange?.question ?? "", agentPage)
    : "";
  const status = view === "working" || (view === "held" && !heldNow) ? `${C.srAsked(exchange?.question ?? "")} ${ASSIST_COPY.working}`
    : heldNow === "stopped" ? C.stopped
    : (view === "answer" && !voiceOn) || view === "notice" || view === "task" ? [summary, chooseWords].filter(Boolean).join(" ")
    : view === "stopped" ? C.stopped : "";
  /**
   * "Open in panel" (and the replay's "View more details", and the pill that says its turn stopped): the panel opens on
   * the turn and focus moves to its heading; on the Agent page, the page's feed does. The turn's conversation
   * is shown again first when the person moved to another one meanwhile, and the focus waits for its turn.
   */
  const viewDetails = () => {
    const e = exRef.current;
    const runId = e?.held?.runId ?? e?.detailsRun ?? (e?.lane === "task" || e?.lane === "replay" ? e.chatId : null) ?? finalT?.run.id ?? null;
    const a = agentRef.current;
    if (runId) showConversation(e?.threadId);
    if (!onAgentPage() && !a.open) a.setOpen(true, { auto: true });
    if (runId) a.requestFocus(runId, true);
    returnFocus.current = null;
    closeAll(false);
  };
  /** The card's header: the conversation's title while the card shows a turn of it, else the question. */
  const cardTitle = cardTitleFor(exchange?.threadId && exchange.threadId === agent.activeThreadId ? agent.conversationTitle : "", exchange?.question);
  /**
   * Its action row's one button, archived (answerActionsOn, off by default): the answer's first Show me chip (chipsFor
   * gives the cursor one), else Take me there. With it off the row holds Copy and Read aloud only.
   */
  const cardChip = actionsOn && view === "answer" && finalT ? chipsFor(finalT.closing?.chips, "cursor")[0] ?? null : null;
  const cardPlace = actionsOn && view === "answer" && finalT && !cardChip ? finalT.closing?.place ?? null : null;
  /** What Copy copies (the whole answer, as the panel's Copy does) and what Read aloud says (voice out's line). */
  const answerText = view === "answer" ? finalT?.run.summary : exchange?.answer;
  // Its ids named from the run's results, as the panel's Copy names them.
  const answerSteps = view === "answer" ? finalT?.steps : traceOf(exchange?.chat ?? null)?.steps;
  const answerNames = useMemo(() => recordNames(answerSteps ?? []), [answerSteps]);
  const copied = answerText ? answerCopyText(parseAnswer(answerText, answerNames).blocks) || summary : summary;
  // Voice out's own line for the turn (turnVoiceLine over its trace, or the notice's line), else the card's own words
  // when it has none (a choice, a task that ended without an answer); a run with no prose says only that it is done,
  // never where its steps are.
  const cardVoice = (view === "answer" && finalT ? turnVoiceLine(finalT, exchange?.shape ?? "short", agentPage) : exchange?.voice) || (summary === M.noWords || summary === M.noWordsBelow ? M.noWordsVoice : summary);
  /** What Read aloud says: cardVoice, or, for an answer whose trace has no spoken words yet, the line with them. */
  const cardLine = async (): Promise<string> => {
    const t = view === "answer" ? finalT : exchange?.voiceTrace ?? null;
    if (!t || !needsSpoken(t)) return cardVoice;
    const heard = await withSpoken(t, true);
    return (heard && turnVoiceLine(heard, view === "answer" ? exchange?.shape ?? "short" : "long", agentPage)) || cardVoice;
  };
  /** Read aloud: this answer's voice line, through voice out whether or not Speak answers is on; pressed again, it stops. */
  const readAloud = () => {
    if (talkingRef.current) { quiet(); return; }
    if (!cardVoice) return;
    // Capture is closed while Weft speaks: a mic open in the card (the follow-up field's, the follow-up window) stops
    // first, so it never hears the answer as the next question; words it already heard stay for Enter.
    if (listening.current) {
      listening.current.cancel(); listening.current = null; setListenKind(null); sendAsked.current = false;
      setVoice("idle"); setTail(""); setLevel(null); setFollowUntil((f) => (f === null ? f : "ended"));
    }
    primeVoice();
    void cardLine().then((line) => say(line));
  };
  const replyThread = exchange?.threadId || undefined;
  const working = phase === "card" && (view === "working" || (view === "task" && !exchange?.summary) || (view === "held" && !heldNow));
  /**
   * The pill's live line: the step the run the panel holds is on (its scenes' captions for a narrated task), in the
   * panel's work line words; for the question's own run "Working..." until its first step.
   */
  const heldWatch = view === "held" ? exchange?.chat ?? null : null;
  const liveWatch = heldWatch ?? exchange?.assist ?? null;
  const pillLine = view === "held" || liveWatch?.steps.length ? `${runLiveTitle({ steps: liveWatch?.steps ?? [], captions: (heldWatch?.scenes ?? []).map((sc) => sc.caption) })}…` : ASSIST_COPY.working;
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
      {exchange?.lane === "replay" && taskView.point ? <AgentRing key={`task:${taskView.beat?.kind === "card" ? taskView.beat.id : ""}`} target={taskView.point.el} label={taskView.point.label} untilInput={false} /> : null}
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
        <Composer at={at} sheet={sheet} morph={atDesk} about={about} onClearAbout={() => { setAbout(null); const s = startRef.current; startRef.current = { ...s, under: null, thing: null, focus: s.thing && s.focus === s.thing.el ? null : s.focus }; }}
          text={text} setText={setText} voice={voice} voiceNote={voiceNote} edited={edited} onEdit={editLive} kind={listenKind}
          replying={replying} onClearReply={() => setReplying(false)}
          continues={continuing && !replying ? agent.conversationTitle || null : null} onNewConversation={() => setContinuing(false)}
          onSubmit={() => { if (listening.current) { sendListening(); return; } void ask(text, { spoken: spokenIfKept(text) }); }} onClose={() => closeAll()}
          tail={tail} level={level}
          onTypeInstead={() => { listening.current?.cancel(); listening.current = null; setListenKind(null); setVoice("idle"); setTail(""); setEdited(true); }}
          onCancelListening={dropListening}
          onMic={() => (listening.current ? sendListening() : startListening())} />
      ) : null}
      {/* The answer card (option B): its header, the question, the summary, one action row and the follow-up field, each a
          part of its own. At the desk the status pill takes the card's place while the question works and once the
          panel holds the answer (hand-off variant 1); the card and the pill are one surface that grows and shrinks. */}
      {phase === "card" && exchange && !(walk && finalT) ? (
        <FloatingCard tour="assist-card" view={view} at={at} avoid={avoid} sheet={sheet} testId={ASSIST_TID.popover} label={view === "replay" ? TASK_COPY.label : C.label} focusKey={exchange.id} pill={pill} morph={atDesk ? "answer" : undefined} besidePanel={atDesk && !agentPage && agent.open} tall={pill && !!speech}
          handlers={view === "replay" ? {
            onPointerMove: (e) => { hover.current = holdOn(hover.current, { type: "pointermove", trusted: e.isTrusted, touch: e.pointerType === "touch" }); },
            onPointerLeave: () => { hover.current = holdOn(hover.current, { type: "pointerleave" }); },
          } : undefined}>
          {/* One polite status region: what was asked, Working, then the summary (when voice is off) or where the answer is. */}
          <p role="status" data-testid={ASSIST_TID.pointed} className="sr-only">{status}</p>
          {pill ? (
            <StatusPill line={pillLine} stopped={heldNow === "stopped"} below={agentPage} stop={exchange.stop} ear={earOpen} onStop={stopTurn} onOpen={heldNow === "stopped" ? viewDetails : openEarly} />
          ) : (<>
            <CardHeader title={cardTitle} below={agentPage} onOpen={view === "answer" || view === "notice" || view === "task" ? viewDetails : null} onClose={() => closeAll()} />
            <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-3 py-2.5">
              {exchange.question && view !== "replay" ? <QuestionBubble line text={exchange.question} spoken={exchange.spoken} testId={AGENT_MODE_TID.question} /> : null}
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
                <Dialogue summary={summary} runId={finalT?.run.id ?? exchange.detailsRun ?? exchange.chatId ?? null} status={finalT?.run.status ?? null} taint={view === "answer" && finalT ? finalT.run : null} />
              ) : null}
              {chooseWords ? <p data-testid={AGENT_MODE_TID.chooseLine} className="text-1 text-gray-11">{chooseWords}</p> : null}
              {view === "replay" ? (
                <TaskCard runId={exchange.chatId} trace={traceOf(exchange.chat)} status={exchange.chat?.run?.status} view={taskView} threadId={exchange.threadId} sheet={sheet} collapsed={replayFolded} onExpand={(open) => setReplayFolded(!open)}
                  stop={exchange.stop} continueState="idle" onInbox={normalizePath(pathname) === "/app/inbox"} canProposeSetting={null} admin={admin} reducedMotion={reducedMotion()}
                  onPause={() => presenter.current?.pause()} onResume={() => presenter.current?.resume()} onSkip={() => presenter.current?.skip()} onStop={() => closeAll()}
                  onContinue={() => undefined} onReplay={() => { const sc = exchange.chat?.scenes ?? traceOf(exchange.chat)?.scenes ?? []; presenter.current?.replay(sc, lastSegment(sc)); }} onShowFinale={() => undefined} onChip={(c) => playChip(c)}
                  onReply={() => openComposer(atRef.current, startRef.current)} atCursor onDetails={viewDetails} />
              ) : null}
              {notes.length ? <ul role="status" className="flex flex-col gap-1">{notes.map((n) => <li key={n} data-testid={ASSIST_TID.note} className="text-1 text-amber-11">{n}</li>)}</ul> : null}
              {view === "answer" || view === "notice" ? (
                <CardActions chip={cardChip} chipWords={cardChip ? chipText(cardChip, normalizePath(pathname), chipLabel) : ""} place={cardPlace} copy={copied} reading={talking}
                  onChip={(chip) => playChip(chip)} onPlace={(place) => playPlace(place)} onReadAloud={readAloud} />
              ) : null}
              {speech ? <p data-testid={ASSIST_TID.voiceProgress} role="status" className="text-1 text-gray-10">{speech}</p> : null}
            </div>
            {view === "answer" || view === "notice" || view === "stopped" || view === "failed" ? (
              <ReplyRow sheet={sheet} touch={docked || sheet} text={text} setText={(t) => { setText(t); setTail(""); }} tail={tail} voice={voice} follow={followUntil} now={now}
                edited={edited} onEdit={editLive} voiceNote={voiceNote} level={level} onCancelListening={dropListening}
                onSend={() => { if (listening.current) { sendListening(); return; } void ask(text, { threadId: replyThread, spoken: spokenIfKept(text) }); }}
                onMic={() => (listening.current ? sendListening() : startListening())}
                onStopListening={() => { listening.current?.cancel(); listening.current = null; setListenKind(null); setVoice("idle"); setFollowUntil("ended"); }} />
            ) : null}
          </>)}
          {/* Voice out's line (the voice downloading once, or that this browser cannot speak) goes with the pill too when
              the panel holds the answer it says, under its one line. */}
          {pill && speech ? <p data-testid={ASSIST_TID.voiceProgress} role="status" className="px-3 pb-2.5 text-1 text-gray-10">{speech}</p> : null}
        </FloatingCard>
      ) : null}
      {/* The pill's flight into the panel, onto its turn (not under reduced motion). Siblings keyed by their own counters
          take a prefix each: the first flight and the first ring were both key 1, and with a ring up as the pill landed
          React lost the flight, which stayed on screen after it landed. */}
      {flight ? <PillFlight key={`flight:${flight.key}`} plan={flight} onDone={() => setFlight((f) => (f?.key === flight.key ? null : f))} /> : null}
      {pointer ? <AgentRing key={`ring:${pointer.key}`} target={pointer.target} label={pointer.label} onShown={pointer.done} onGone={() => setPointer(null)} /> : null}
      {walk ? <WalkPlayer key={`walk:${walkKey}`} steps={walk} registry={registry.current} here={routeNow} push={(h) => router.push(h)} sheet={sheet} start={at} pathname={pathname} onExit={endWalk} /> : null}
    </InLayer>
  );
}

type CardView = "working" | "answer" | "notice" | "task" | "stopped" | "failed" | "error" | "replay" | "held";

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
 * The status pill at the cursor (Nitish 2026-10-27). While a question works: a small spinner in the agent colour, one
 * live line (the step it is on, in the panel's work line words) and Stop, which stops the turn as the working card's
 * Stop does. The spinner and the line are one button (`onOpen`): pressed, the panel opens early on the turn's live work
 * and the pill flies in (on the Agent page, which has no panel, the page's feed takes the turn: `below`). When the
 * answer is the panel's the pill flies into it on its own, so the only end it shows is a stop the person made here:
 * one button that says so and takes focus to the turn. A pill that turns into that button takes focus there when
 * focus was in it: on the pill's surface, or on its Stop, which goes with the working line (a focused element that is
 * removed leaves focus on the page body, so the pill remembers that focus was in it until focus moves somewhere else).
 */
export function StatusPill({ line, stopped, below = false, stop, ear, onStop, onOpen }: {
  line: string; stopped: boolean; below?: boolean; stop: StopState; ear: boolean; onStop: () => void; onOpen: () => void;
}) {
  const open = useRef<HTMLButtonElement | null>(null);
  const focusIn = useRef(false);
  const onFocus = () => { focusIn.current = true; };
  // Focus that left for somewhere else no longer counts; a blur because the focused Stop was removed (it is no longer
  // in the document a moment later) still does.
  const onBlur = (e: React.FocusEvent<HTMLElement>) => {
    const to = e.relatedTarget as Node | null;
    if (to && e.currentTarget.contains(to)) return;
    const from = e.target;
    queueMicrotask(() => { if (from.isConnected) focusIn.current = false; });
  };
  useEffect(() => {
    const b = open.current;
    if (!b || !stopped) return;
    const a = document.activeElement;
    if (b.closest("[data-assist-ui]")?.contains(a) || (focusIn.current && (!a || a === document.body))) b.focus({ preventScroll: true });
  }, [stopped]);
  if (stopped) {
    return (
      <button ref={open} type="button" data-testid={AGENT_MODE_TID.pill} data-state="stopped" onClick={onOpen} onFocus={onFocus} onBlur={onBlur}
        className="flex h-9 w-full min-w-0 items-center gap-2 rounded-full pr-2.5 pl-3 text-left text-gray-12 outline-none hover:bg-gray-2 focus-visible:ring-2 focus-visible:ring-[var(--blue-9)] focus-visible:ring-inset [&>svg]:size-3.5 [&>svg]:shrink-0">
        <Square className="text-gray-10" />
        <span className="min-w-0 flex-1 truncate">{C.stopped}</span>
        <ChevronRight className="text-gray-10" aria-hidden />
      </button>
    );
  }
  const where = below ? M.showBelow : M.openInPanel;
  return (
    <div data-testid={AGENT_MODE_TID.pill} data-state="working" onFocus={onFocus} onBlur={onBlur} className="flex h-9 min-w-0 items-center gap-1 pr-1">
      <button type="button" data-testid={AGENT_MODE_TID.pillOpen} aria-label={where} title={where} onClick={onOpen}
        className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-l-full pl-3 text-left outline-none hover:bg-gray-2 focus-visible:ring-2 focus-visible:ring-[var(--blue-9)] focus-visible:ring-inset">
        <Spinner role="presentation" aria-hidden aria-label={undefined} className="size-3.5 shrink-0 text-agent" />
        {stop === "failed" ? <span role="alert" data-testid={ASSIST_TID.stopFailed} title={ASSIST_COPY.stopFailed} className="min-w-0 flex-1 truncate text-red-11">{ASSIST_COPY.stopFailed}</span>
          : <span data-testid={AGENT_MODE_TID.pillLine} title={line} className="min-w-0 flex-1 truncate text-gray-11"><ShimmerText>{line}</ShimmerText></span>}
      </button>
      {ear ? <span data-testid={ASSIST_TID.stopEar} title={C.stopHint} className="size-1.5 shrink-0 rounded-full bg-red-9"><span className="sr-only">{C.stopHint}</span></span> : null}
      <button type="button" data-testid={ASSIST_TID.stop} aria-label={ASSIST_COPY.stop} title={ASSIST_COPY.stop} aria-disabled={stop === "sending" ? true : undefined} onClick={() => { if (stop !== "sending") onStop(); }}
        className="grid size-7 shrink-0 place-items-center rounded-full text-gray-11 hover:bg-gray-3 hover:text-foreground"><Square className="size-3" aria-hidden /></button>
    </div>
  );
}

/**
 * The card's header (option B): the agent's sparkle, the conversation's title on one gray line, "Open in panel" where
 * there is a turn to open (`onOpen`; the old "View more details" link's test id), and Close. `below`: on the Agent
 * page, which has no panel, the button says where the turn is (Show below, in the page's feed), as the pill does.
 */
export function CardHeader({ title, below = false, onOpen, onClose }: { title: string; below?: boolean; onOpen: (() => void) | null; onClose: () => void }) {
  const icon = "grid size-6 shrink-0 place-items-center rounded-md text-gray-10 outline-none hover:bg-gray-3 hover:text-foreground focus-visible:ring-2 focus-visible:ring-[var(--blue-9)]";
  const open = below ? M.showBelow : M.openInPanel;
  return (
    <div className="flex items-center gap-1.5 border-b border-[var(--app-border)] px-3 py-2">
      <Sparkles className="size-3.5 shrink-0 text-agent" aria-hidden />
      <span data-testid={AGENT_MODE_TID.cardTitle} className="min-w-0 flex-1 truncate text-1 text-gray-11" title={title}>{title}</span>
      {onOpen ? <button type="button" data-testid={AGENT_MODE_TID.details} aria-label={open} title={open} onClick={onOpen} className={icon}>{below ? <ArrowDown className="size-3.5" aria-hidden /> : <PanelRightOpen className="size-3.5" aria-hidden />}</button> : null}
      <button type="button" data-testid={ASSIST_TID.close} aria-label={ASSIST_COPY.close} title={ASSIST_COPY.close} onClick={onClose} className={icon}><X className="size-3.5" aria-hidden /></button>
    </div>
  );
}

/**
 * The answer at the cursor (agent mode, feature 1): its summary, whole sentences fitted to three lines (four as the
 * hard clamp), that always says what it is about (the run's brief, never "go to the panel" alone). With untrusted-
 * content flagging on (archived, off by default), a tainted answer keeps its caution line.
 */
export function Dialogue({ summary, runId, status, taint }: { summary: string; runId: string | null; status: string | null; taint: { tainted?: boolean | null; taintedBy?: string | null } | null }) {
  const flag = useUntrustedFlagging();
  const ref = useRef<HTMLParagraphElement | null>(null);
  const [shown, setShown] = useState(summary);
  // Three lines at the dialogue's own width: whole sentences that fit (fitDialogue), measured on a hidden copy of the
  // line clamped to three before paint, so no sentence is cut mid-way. The four-line clamp stays as the last guard.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el?.parentElement || !el.clientWidth) { setShown(summary); return; }
    const probe = el.cloneNode(false) as HTMLElement;
    probe.removeAttribute("data-testid");
    probe.setAttribute("aria-hidden", "true");
    probe.style.cssText = `position:absolute;visibility:hidden;pointer-events:none;width:${el.clientWidth}px;-webkit-line-clamp:${DIALOGUE_SUMMARY.shown}`;
    el.parentElement.appendChild(probe);
    const fits = (s: string) => { probe.textContent = s; return probe.scrollHeight <= probe.clientHeight + 1; };
    setShown(fitDialogue(summary, fits));
    probe.remove();
  }, [summary]);
  return (
    <div className="flex flex-col gap-2" data-run-id={runId ?? undefined} data-status={status ?? undefined}>
      {taint && shownTaint(flag, taint.taintedBy ?? null, !!taint.tainted) ? <p className="flex items-start gap-1.5 rounded-lg bg-amber-3 px-2 py-1.5 text-1 text-amber-11"><span title={taint.taintedBy ?? undefined}>This answer read untrusted content: {taintText(taint.taintedBy ?? null)}.</span></p> : null}
      <p ref={ref} data-testid={AGENT_MODE_TID.summary} className="line-clamp-4 text-2 leading-[22px] break-words text-gray-12 motion-safe:animate-fade-in">{shown}</p>
    </div>
  );
}

/**
 * The card's one action row: at most one button that shows (the answer's first Show me chip, else its Take me there),
 * and, at the end, Copy (the whole answer; a check for two seconds) and Read aloud (voice out's line for this answer;
 * while Weft speaks it is a Stop square, pressed, and a press stops it). Every button is the person's to press.
 */
export function CardActions({ chip, chipWords, place, copy, reading, onChip, onPlace, onReadAloud }: {
  chip: ClosingChip | null; chipWords: string; place: AssistPlace | null; copy: string; reading: boolean;
  onChip: (chip: ClosingChip) => void; onPlace: (place: AssistPlace) => void; onReadAloud: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const onCopy = async () => {
    if (!copy || !(await copyText(copy))) return;
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 2_000);
  };
  const icon = "size-7 text-gray-10 [&_svg]:size-3.5";
  return (
    <div data-testid={AGENT_MODE_TID.actions} className="flex min-w-0 items-center gap-1.5">
      {chip ? (
        <Button type="button" variant="secondary" size="sm" data-testid={ASSIST_TID.chip} data-entity={chip.id} onClick={() => onChip(chip)} className="max-w-full min-w-0">
          <span className="truncate">{chipWords}</span>
        </Button>
      ) : place ? (
        <Button type="button" variant="secondary" size="sm" data-testid={ASSIST_TID.place} data-route={place.route} onClick={() => onPlace(place)} className="max-w-full min-w-0">
          <MapPin aria-hidden /><span className="truncate">{C.takeMeThere}</span>
        </Button>
      ) : null}
      <span className="ml-auto flex shrink-0 items-center gap-0.5">
        <Button type="button" variant="ghost" size="icon-sm" data-testid={AGENT_MODE_TID.copy} aria-label={copied ? TURN_COPY.copied : TURN_COPY.copy} title={copied ? TURN_COPY.copied : TURN_COPY.copy} onClick={() => void onCopy()} className={icon}>
          {copied ? <Check /> : <Copy />}
        </Button>
        <Button type="button" variant="ghost" size="icon-sm" data-testid={AGENT_MODE_TID.readAloud} aria-label={M.readAloud} aria-pressed={reading} title={reading ? M.stopReading : M.readAloud} onClick={onReadAloud}
          className={cn(icon, reading && "text-foreground")}>
          {reading ? <Square /> : <Volume2 />}
        </Button>
      </span>
      <span role="status" aria-live="polite" className="sr-only">{copied ? TURN_COPY.copied : ""}</span>
    </div>
  );
}

/**
 * The card's follow-up field: a follow-up in the same conversation (the header's title names it), typed (Enter sends,
 * Shift Enter adds a line) or spoken. While Weft speaks, the action row's Read aloud is the Stop.
 */
export function ReplyRow({ sheet, touch, text, setText, tail, voice, voiceNote, follow, now, edited, onEdit, onSend, onMic, onStopListening, level = null, onCancelListening }: {
  sheet: boolean; touch: boolean; text: string; setText: (t: string) => void; tail: string; voice: "idle" | "listening" | "transcribing"; voiceNote: VoiceNote | null; follow: number | "ended" | null; now: number;
  edited: boolean; onEdit: () => void;
  onSend: () => void; onMic: () => void; onStopListening: () => void;
  /** The microphone's level for the pill's bars, and its Cancel (the first Escape: the words go, listening stops). */
  level?: number | null; onCancelListening?: () => void;
}) {
  const micMode = useVoiceInMode();
  const micTitle = useMicTitle(ASSIST_COPY.mic, micMode);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const noteShown = useShownNote(voiceNote);
  // A button that removes itself (Stop listening, the pill's Cancel) leaves focus in the reply field, not on the page.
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

function Composer({ at, sheet, morph = false, about, onClearAbout, replying, onClearReply, continues, onNewConversation, text, setText, tail, level, voice, voiceNote, edited, onEdit, kind, onSubmit, onClose, onMic, onTypeInstead, onCancelListening }: {
  at: { x: number; y: number }; sheet: boolean;
  /** At the desk the status pill that follows a sent question grows or shrinks from the composer's box. */
  morph?: boolean;
  about: AboutRef | null; onClearAbout: () => void; replying: boolean; onClearReply: () => void; continues: string | null; onNewConversation: () => void;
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
      <textarea ref={input} data-testid={ASSIST_TID.input} data-tour="assist-input" value={text} onChange={(e) => { if (hearing) onEdit(); setText(e.target.value); }} maxLength={4000} rows={1}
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
      <FloatingCard at={at} avoid={null} sheet={false} bare testId={ASSIST_TID.composer} label={C.label} morph={morph ? "composer" : undefined}>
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
    <FloatingCard at={at} avoid={null} sheet={sheet} testId={ASSIST_TID.composer} label={C.label} morph={morph ? "composer" : undefined}>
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
          <button type="submit" data-testid={ASSIST_TID.send} data-tour="assist-send" aria-label={hearing ? C.sendNow : ASSIST_COPY.send} disabled={!text.trim() && !hearing} className="grid size-7 shrink-0 place-items-center rounded-full bg-gray-12 text-white disabled:opacity-40"><ArrowUp className="size-3.5" /></button>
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
