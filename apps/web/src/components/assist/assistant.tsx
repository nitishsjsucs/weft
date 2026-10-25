"use client";
// The cursor assistant (research/cursor-assistant.md, phases 1 and 2; the manifest is packages/contracts/src/ext/
// assist.ts). Mounted once in the app shell, so the marketing pages and the portal keep the browser's own menu. It owns
// the surfaces and the state between them: the floating icon, the small Weft menu a right-click opens, the composer
// (typed, or spoken after a double right-click), and one card next to the pointer that shows the run working, its
// answer with any approval card, "Show me" chips and choices, or the progress of the full agent a request was handed
// to. Each question is an `assist` run (POST /v1/agent/runs) with the screen map, the cursor context, the records the
// page holds and the trail; the client plays the presentation effects the run's steps carry (effects.ts) once their
// step is settled. A request code reads as a task (or one the assist run hands on) is a narrated task instead (contracts
// ext/present.ts): a chat run in mode task whose settled steps play as scenes on the page (presenter.ts), with the
// task card's captions and controls (task-card.tsx), the Inbox finale while it waits for decisions, and the next round
// once they are made. Nothing here approves, submits, saves, deletes, sends or runs anything: a change is a proposal
// and its approval card is the person's to press.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { ArrowUp, Check, CircleAlert, Clock, ExternalLink, Mic, ShieldAlert, Sparkles, Square, Volume2, VolumeX, X } from "lucide-react";
import { ShimmerText } from "@weft/ui/components";
import { cn } from "@weft/ui";
import type { ApprovalCardW3, ProposalStatus, RunStatus, RunStepRow } from "@weft/contracts";
import {
  ASSIST_ANCHORS, ASSIST_TID, checkIntent, checkRoute, choiceText, fillSelectors, type AssistRunAccepted, type ClosingChip, type EntityRef, type WalkStepEffect,
} from "../../../../../packages/contracts/src/ext/assist";
import type { Scene } from "../../../../../packages/contracts/src/ext/present";
import { client, errorText, getPrincipal, invalidate, mountedQueries, PRINCIPALS, rawFetch, usePrincipal } from "@/lib/api/hooks";
import { isTerminal, watchRun, type RunWatch } from "@/lib/api/sse";
import { HOSTED } from "@/lib/hosted/flags";
import { normalizePath } from "@/lib/pathname";
import { followInPlace } from "@/lib/url-state";
import { useTour } from "../tour/tour-provider";
import { TourRing } from "../tour/tour-ring";
import { reducedMotion } from "../tour/dom";
import { useAgent } from "../app/agent-context";
import type { Rect } from "../tour/geometry";
import { AnswerView } from "../app/agent/answer-view";
import { ApprovalCard } from "../app/agent/approval-card";
import { stepSummary } from "../app/agent/run-steps";
import { taintText } from "../app/agent/untrusted";
import { newThreadId, selectionHref } from "../app/agent-page/threads";
import { ASSIST_COPY, TASK_COPY } from "./copy";
import { buildCursor, captureStart, keyboardStart, lastPointer, startCursorTracking, type CursorStart } from "./context";
import { PREFIX_KIND } from "./context-core";
import { actionable, OWN, openLayer, readScreen, selectedText, type Registered } from "./dom";
import { applyEffect, type EffectEnv } from "./effects";
import { offeredIntents } from "./intents";
import { setAssistPref, useAssistIcon, useAssistVoice } from "./prefs";
import { summarizeRecords } from "./records-core";
import { createRightClickDetector } from "./right-click";
import { cardTaint, chipLabel, clipAnswer, effectTrailLabel, fitAssistRequest, playableEffects, progressSteps, refusedChange, type AssistTrace } from "./run-core";
import { closingPlays, composing, iconHidden, isAssistHotkey, mayShowNow, sheetReserve, stopAfterCancel, viewPatch, type StopState } from "./surface-core";
import { pushTrail, startTrail, syncTrail, trailEvents } from "./trail";
import { AssistPointer, CursorIcon, FloatingCard, InLayer, useLayerHost, useTrackedRect, WeftMenu } from "./visuals";
import { browserNoVoiceMessage, browserVoiceInMode, dictationKnown, listen, useVoiceInMode, type Listening } from "./voice-in";
import { primeVoice, speak, stopSpeaking } from "./voice-out";
import { WalkPlayer } from "./walk";
import { IDLE_VIEW, TaskPresenter, type PresenterView } from "./presenter";
import {
  cardHeld, continueEndsRound, followsInBackground, holdOn, isTakeOver, lastSegment, NO_HOLD, PILL_WORDS, pillState, readQuiet, replyThread, spokenAnswer, spokenCaption, taskOver, watching,
  writeQuiet, type CardHold,
} from "./presenter-core";
import { beatWords, TaskCard, type SendState } from "./task-card";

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

/**
 * A run is over for the card: finished, or (a handoff's chat run) waiting on a person's approval. A narrated task is
 * not over while it waits: it goes on once the person decides (presenter-core.ts taskOver).
 */
const ended = (s: RunStatus | undefined) => isTerminal(s) || s === "waiting" || s === "held";
/** A watched run is a narrated task: the lane said so, or its run row or trace does. */
const isTaskWatch = (w: RunWatch | null | undefined): boolean => !!w && (w.run?.mode === "task" || !!w.task || !!(w.trace as AssistTrace | null)?.task);
/** The room the phone's collapsed task strip takes (about 96 px, 16 px from the bottom, and a gap). */
const STRIP_ROOM = 124;
const local = (): Storage | null => { try { return window.localStorage; } catch { return null; } };
/** Whether the browser shows a focus ring on the element (keyboard focus, not the focus a pointer's press leaves). */
const focusVisible = (el: HTMLElement): boolean => { try { return el.matches(":focus-visible"); } catch { return true; } };
const traceOf = (w: RunWatch | null): AssistTrace | null => (w?.trace as AssistTrace | null) ?? null;
const agentHref = (threadId: string) => selectionHref("/app/agent", { kind: "thread", threadId });

interface Exchange {
  id: number;
  question: string;
  threadId: string;
  assistId: string | null;
  assist: RunWatch | null;
  chatId: string | null;
  chat: RunWatch | null;
  error: string | null;
  /** Stop on the progress card: sent, then stopped once the cancel stopped the run, or failed (Stop stays to try again). */
  stop: StopState;
  /** "task": a narrated task (the chat run is one); "assist" otherwise, until a handoff's run reads as a task. */
  lane: "assist" | "task";
  /** Continue now on a waiting task. */
  cont: SendState;
}
/** A task whose card was closed while it still goes on: the icon's pill follows it. */
interface Background { runId: string; threadId: string; question: string; watch: RunWatch | null }
interface Pointing { key: number; target: HTMLElement; label: string; from: { x: number; y: number }; done: () => void }
/** `returnTo`: what had focus before the right-click, where focus goes back when the menu or what it opened closes. */
interface MenuState { at: { x: number; y: number }; copy: string; start: CursorStart; returnTo: HTMLElement | null }

/**
 * A modal app menu (a Radix dropdown such as the persona menu) traps focus and turns the page's pointer events off, so
 * the assistant's own menu or composer could not be clicked or typed into beside it: it is closed first, as a
 * right-click outside it would close it (a right-click, so Radix leaves focus where the assistant puts it).
 */
function closeAppMenu(): void {
  if (![...document.querySelectorAll("[role=menu][data-state=open]")].some((m) => !m.closest("[data-assist-ui]"))) return;
  try { document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 2, pointerType: "mouse" })); } catch { /* old engine */ }
}

/** Focus is in a field of the page (the person is typing there), not in the assistant's own. */
const typingOnPage = (): boolean => {
  const a = document.activeElement;
  return a instanceof HTMLElement && !a.closest("[data-assist-ui]") && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.tagName === "SELECT" || a.isContentEditable);
};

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

export function CursorAssistant({ pathname }: { pathname: string }) {
  const router = useRouter();
  const tour = useTour();
  const agentPanel = useAgent();
  const iconOn = useAssistIcon();
  const voiceOn = useAssistVoice();
  const docked = useMedia("(hover: none) and (pointer: coarse)");
  const sheet = useMedia("(max-width: 767px)");
  const host = useLayerHost();

  const [phase, setPhase] = useState<"idle" | "composer" | "card">("idle");
  const [at, setAt] = useState<{ x: number; y: number }>({ x: 120, y: 120 });
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [about, setAbout] = useState<EntityRef | null>(null);
  /** The thread of a task that ended on a question while its card was open: the next question answers it there. */
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const replyRef = useRef(replyTo);
  replyRef.current = replyTo;
  const [text, setText] = useState("");
  const [voice, setVoice] = useState<"idle" | "listening" | "transcribing">("idle");
  // Numbered, so the same note again (a second try with no microphone) is written again and read out again.
  const [voiceNote, setVoiceNoteNow] = useState<VoiceNote | null>(null);
  const noteN = useRef(0);
  const setVoiceNote = (t: string | null) => setVoiceNoteNow(t ? { text: t, n: ++noteN.current } : null);
  const [exchange, setExchange] = useState<Exchange | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [pointer, setPointer] = useState<Pointing | null>(null);
  // What the pointer showed, for screen readers: written into the card (a live region already open) once it arrives.
  const [said, setSaid] = useState("");
  const [walk, setWalk] = useState<WalkStepEffect[] | null>(null);
  // Each walkthrough is its own player (its key): a second one in the same run starts at its step 1 with a fresh
  // target lookup, never at the first one's step under the old ring.
  const [walkKey, setWalkKey] = useState(0);
  const [speech, setSpeech] = useState<string | null>(null);
  // A narrated task: what the presenter shows (presenter.ts), its quiet setting (remembered per viewer), the phone's
  // strip, the task the pill follows once its card is closed, and the setting the act-mode-off line reads.
  const [taskView, setTaskView] = useState<PresenterView>(IDLE_VIEW);
  const [quiet, setQuietNow] = useState(false);
  useEffect(() => { setQuietNow(readQuiet(local)); }, []);
  const [collapsed, setCollapsed] = useState(true);
  const [bg, setBg] = useState<Background | null>(null);
  const [proposeSetting, setProposeSetting] = useState<boolean | null>(null);
  const principal = usePrincipal();
  const admin = (PRINCIPALS as readonly { id: string; role: string }[]).find((x) => x.id === principal)?.role === "admin";

  const startRef = useRef<CursorStart>({ under: null, selection: null, focus: null });
  const registry = useRef<Map<number, Registered>>(new Map());
  const ctrl = useRef(new AbortController());
  const seq = useRef(0);
  const stops = useRef<(() => void)[]>([]);
  const handled = useRef(new Set<string>());
  const played = useRef(new Set<string>());
  const queue = useRef<Promise<void>>(Promise.resolve());
  const listening = useRef<Listening | null>(null);
  const speakCtrl = useRef<AbortController | null>(null);
  const returnFocus = useRef<Element | null>(null);
  const detector = useRef(createRightClickDetector());
  const pointKey = useRef(0);
  /**
   * How the assistant last left the page (its route, and whether a layer was open): as it was when the question was
   * asked, or where its own last effect took it. The closing show compares the page now with this (mayShowNow).
   */
  const leftAt = useRef({ route: "", layer: false });
  const routerRef = useRef(router);
  routerRef.current = router;
  const exRef = useRef(exchange);
  exRef.current = exchange;
  const atRef = useRef(at);
  atRef.current = at;
  const menuRef = useRef(menu);
  menuRef.current = menu;
  const sheetRef = useRef(sheet);
  sheetRef.current = sheet;
  const presenter = useRef<TaskPresenter | null>(null);
  /** The path the presenter is opening: a route change to it is the task's, any other is the person's. */
  const expected = useRef<string | null>(null);
  const lastInput = useRef(0);
  const touched = useRef(false);
  const hover = useRef<CardHold>(NO_HOLD);
  const quietRef = useRef(quiet);
  quietRef.current = quiet;
  const collapsedRef = useRef(collapsed);
  collapsedRef.current = collapsed;
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const bgStop = useRef<(() => void) | null>(null);
  const bgRef = useRef(bg);
  bgRef.current = bg;
  const spokenScene = useRef<string | null>(null);
  /** The card's task is over: its answer is said, and no scene caption or beat is said after it. */
  const answerSaid = useRef(false);
  /** The finale beat last said aloud, keyed by run, round and beat, so each beat is said once. */
  const spokenBeat = useRef<string | null>(null);

  // ---- feeders: the pointer and hover trail, the interaction trail ------------------------------------------------
  useEffect(() => startCursorTracking(() => `${normalizePath(window.location.pathname)}${window.location.search}`), []);
  useEffect(() => startTrail(), []);
  useEffect(() => { syncTrail(); setPointer(null); }, [pathname]);

  /** The menu closes (Escape, a click outside, Copy) and focus goes back to where it was before the right-click. */
  const closeMenu = useCallback(() => {
    const back = menuRef.current?.returnTo ?? null;
    setMenu(null);
    if (back?.isConnected && focusIsOurs()) back.focus({ preventScroll: true });
  }, []);
  const addNote = useCallback((t: string) => setNotes((n) => (n.includes(t) ? n : [...n, t])), []);

  const stopWatching = () => { for (const s of stops.current.splice(0)) s(); };

  /** The presenter ends: its scenes stop, its rings and pointer go. */
  const endPresenter = () => {
    presenter.current?.dispose();
    presenter.current = null;
    expected.current = null;
    hover.current = NO_HOLD;
    setTaskView(IDLE_VIEW);
  };
  /**
   * A task whose card closes while it goes on (it works, or waits for the person), or that ended on a question, is
   * followed by the icon's pill: its state in code words, and a press opens its card again (with Reply for a question;
   * the hotkey opens the composer as that reply). Nothing moves on the page for it meanwhile.
   */
  const followInBackground = (e: Exchange | null) => {
    if (!e?.chatId) return;
    const state = e.chat?.task?.state ?? traceOf(e.chat)?.task?.state ?? null;
    if (!followsInBackground({ task: e.lane === "task" || isTaskWatch(e.chat), status: e.chat?.run?.status, state, stopped: e.stop === "stopped" })) return;
    bgStop.current?.();
    const runId = e.chatId;
    setBg({ runId, threadId: e.threadId, question: e.question, watch: e.chat });
    bgStop.current = watchRun(runId, (w) => setBg((b) => (b && b.runId === runId ? { ...b, watch: w } : b)));
  };
  const dropBackground = () => { bgStop.current?.(); bgStop.current = null; setBg(null); };

  /** Ends everything the assistant has open: effects in flight, listening, speech, the pointer, the card, the menu. */
  const closeAll = useCallback((restore = true) => {
    ctrl.current.abort();
    ctrl.current = new AbortController();
    stopWatching();
    listening.current?.cancel();
    listening.current = null;
    speakCtrl.current?.abort();
    stopSpeaking();
    seq.current++;
    // An assist run still working is interrupted. One that handed off before its progress card showed (its end not
    // seen yet, or seen as HANDED_OFF) is cancelled too: the server stops the chat run it opened, since the person
    // never saw that handoff. Once the progress card is up (chatId), its chat run keeps going (the Agent page shows it).
    const e = exRef.current;
    const seen = e?.assist?.run;
    if (e?.assistId && !e.chatId && (!ended(seen?.status) || seen?.terminalReason === "HANDED_OFF")) void client.post("/v1/agent/runs/:id/cancel", { params: { id: e.assistId } }).catch(() => undefined);
    // A narrated task keeps going (its cards wait in the Inbox for the person); the pill follows it from here.
    endPresenter();
    followInBackground(e);
    setExchange(null);
    const menuBack = menuRef.current?.returnTo ?? null;
    setPhase("idle"); setMenu(null); setPointer(null); setSaid(""); setWalk(null); setNotes([]); setVoice("idle"); setVoiceNote(null); setSpeech(null); setText(""); setReplyTo(null);
    const back = returnFocus.current ?? menuBack;
    returnFocus.current = null;
    // Only from the assistant's own surfaces (or nowhere): a field the person moved to while the card was open keeps it.
    if (restore && back instanceof HTMLElement && back.isConnected && focusIsOurs()) back.focus({ preventScroll: true });
  }, []);

  useEffect(() => { if (tour.active) closeAll(false); }, [tour.active, closeAll]);
  // Leaving the app shell (Back to the marketing page) ends everything: watches, the microphone, speech, effects, and
  // an assist run still working. Nothing the assistant started outlives it.
  useEffect(() => () => { closeAll(false); bgStop.current?.(); bgStop.current = null; }, [closeAll]);

  const routeNow = () => `${normalizePath(window.location.pathname)}${window.location.search}`;

  /** `returnTo`: where focus goes when the composer or its card closes (from the menu: what had focus before the right-click). */
  const openComposer = useCallback((point: { x: number; y: number }, start: CursorStart, opts: { listen?: boolean; returnTo?: HTMLElement | null } = {}) => {
    const focus = opts.returnTo !== undefined ? opts.returnTo : focusedNow();
    // Over a task that ended on a question, what the person types next is their answer: it goes to that thread, where
    // the server continues the task (a new linked run whose first step is the brief) instead of starting a new one.
    // A card closed on such a task leaves it to the pill ("Needs your reply"), and the hotkey still answers it.
    const e = exRef.current;
    const b = bgRef.current;
    const reply = replyThread(
      e && (e.lane === "task" || isTaskWatch(e.chat)) ? { threadId: e.threadId, state: traceOf(e.chat)?.task?.state } : null,
      b ? { threadId: b.threadId, state: b.watch?.task?.state ?? traceOf(b.watch)?.task?.state } : null,
    );
    closeAppMenu();
    closeAll(false);
    setReplyTo(reply);
    returnFocus.current = focus;
    startRef.current = start;
    setAt(point);
    setAbout(start.under);
    setPhase("composer");
    if (opts.listen) startListening();
  }, [closeAll]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- effects ---------------------------------------------------------------------------------------------------
  const pointerFrom = () => { const p = lastPointer(); return p ? { x: p.x + 18, y: p.y + 22 } : { ...atRef.current }; };
  /**
   * The room the bottom sheet takes on a phone, at its largest, so a target is brought into view above it: an effect
   * plays while the card still says Working, and the answer that follows grows the sheet over what was ringed.
   */
  const sheetRoom = () => (sheetRef.current ? sheetReserve(window.innerHeight) : 0);
  /**
   * An effect's world, fixed when the effect is queued: the run's signal and its screen map registry. Once that run is
   * dismissed (Escape, the close button) or a new question starts, its signal is aborted, so a queued or running effect
   * moves, points, opens and notes nothing more, and never resolves its @n against another page's map.
   */
  const env = (signal: AbortSignal, reg: Map<number, Registered>): EffectEnv => ({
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
    note: (t) => { if (!signal.aborted) addNote(t); },
    // A walkthrough rings its own steps: a point played before it in the same run leaves with its ring and label.
    walk: (steps) => { if (!signal.aborted) { setPointer(null); setWalkKey((k) => k + 1); setWalk(steps); } },
    signal,
    sheetRoom,
  });
  /** Queues an effect with the run's signal and registry as they are now; it is skipped if that run ended by then. */
  const enqueue = (key: string, run: (e: EffectEnv) => Promise<void>) => {
    if (played.current.has(key)) return;
    played.current.add(key);
    const e = env(ctrl.current.signal, registry.current);
    queue.current = queue.current.then(() => (e.signal.aborted ? undefined : run(e))).catch(() => undefined);
  };
  const play = (runId: string, w: RunWatch) => {
    for (const p of playableEffects(w.steps, isTerminal(w.run?.status))) {
      enqueue(`${runId}:${p.n}`, async (e) => {
        await applyEffect(p.effect, e);
        if (e.signal.aborted) return;
        leftAt.current = { route: routeNow(), layer: !!openLayer() };
        const line = effectTrailLabel(p.effect, !!w.run?.tainted);
        if (line) pushTrail("effect", line);
      });
    }
    if (refusedChange(w.steps)) addNote(ASSIST_COPY.refused);
  };

  /** A chip's show, checked again here against the manifest (a global intent, a route in the nav registry). */
  const playChip = (chip: ClosingChip) => {
    const c = checkIntent(chip.intent, chip.params, []);
    if (!c.ok || c.def.scope !== "global") return;
    const r = c.route ? checkRoute(c.route, { hosted: HOSTED }) : null;
    if (r && !r.ok) return;
    const anchor = chip.anchor && Object.hasOwn(ASSIST_ANCHORS, chip.anchor) ? chip.anchor : null;
    const selectors = anchor ? fillSelectors(ASSIST_ANCHORS[anchor]!.selectors, c.params) : [];
    enqueue(`chip:${chip.id}:${++pointKey.current}`, (e) => applyEffect({ effect: "show", via: "intent", intent: c.def.id, params: c.params, route: r ? r.route : null, anchor, selectors, label: chip.label.slice(0, 40) }, e));
  };

  const speakAnswer = useCallback(async (answer: string | null | undefined) => {
    if (!answer) return;
    speakCtrl.current?.abort();
    const c = new AbortController();
    speakCtrl.current = c;
    setSpeech(null);
    const used = await speak(answer, { signal: c.signal, onProgress: (p) => setSpeech(ASSIST_COPY.voiceDownloading(Math.min(100, Math.round((p.loaded / Math.max(1, p.total)) * 100)))) });
    if (!c.signal.aborted) setSpeech(used ? null : ASSIST_COPY.voiceUnavailable);
  }, []);
  const voiceRef = useRef(voiceOn);
  voiceRef.current = voiceOn;

  /**
   * A run is over: the closing show code built (a proposal's card ringed in the Inbox), and the answer spoken when on.
   * The show moves the page only while the person is still where they asked and doing nothing else (mayShowNow);
   * otherwise it stays a "Show me" chip on the card, theirs to press. After Stop neither plays (closingPlays).
   */
  const finish = (t: AssistTrace) => {
    if (!closingPlays(t.run.status, exRef.current?.stop ?? "idle")) return;
    const prop = t.closing?.proposals[0];
    const chip = prop ? t.closing?.chips.find((c) => c.id === prop && c.intent === "approval.card") : undefined;
    if (chip && mayShowNow({ askedFrom: leftAt.current.route, here: routeNow(), typing: typingOnPage(), layerNow: !!openLayer(), layerThen: leftAt.current.layer })) playChip(chip);
    // A run that read untrusted text: the voice says its answer is on the card, marked untrusted, never the answer.
    const said = spokenAnswer(t.run);
    if (voiceRef.current && said && !t.closing?.choose) void speakAnswer(said);
  };

  /** The trace once more (its last step may land a moment after the run row says it ended). */
  const readTrace = async (runId: string): Promise<AssistTrace | null> => {
    try {
      const res = await rawFetch(`/api/v1/agent/runs/${encodeURIComponent(runId)}/trace`, { headers: { accept: "application/json", "x-weft-principal": getPrincipal() } });
      return res.ok ? ((await res.json()) as AssistTrace) : null;
    } catch { return null; }
  };

  // ---- a narrated task ------------------------------------------------------------------------------------------
  /** Captions read out by the browser's own voice when spoken answers are on (no hosted voice per scene). */
  const sayCaption = (text: string | null) => {
    if (!text || answerSaid.current) return;
    try {
      if (typeof speechSynthesis === "undefined") return;
      speechSynthesis.cancel();
      speechSynthesis.speak(new SpeechSynthesisUtterance(text));
    } catch { /* no voice here */ }
  };
  /** The presenter for this card: its world is the page as the assistant reads it, and it only moves and rings. */
  const startPresenter = (opts: { seen?: readonly Scene[] } = {}) => {
    presenter.current?.dispose();
    answerSaid.current = false;
    const p = new TaskPresenter({
      here: routeNow,
      push: (href) => routerRef.current.push(href),
      sheetRoom: () => (sheetRef.current ? (collapsedRef.current ? STRIP_ROOM : sheetReserve(window.innerHeight)) : 0),
      mayShow: (home) => mayShowNow({ askedFrom: home, here: routeNow(), typing: typingOnPage(), layerNow: !!openLayer(), layerThen: leftAt.current.layer }),
      expectRoute: (r) => { expected.current = r ? normalizePath(r.split("?")[0]!) : null; },
      left: () => { leftAt.current = { route: routeNow(), layer: !!openLayer() }; },
      hovered: () => cardHeld(hover.current, touched.current),
      watchingNow: () => watching({ cardOpen: phaseRef.current === "card", visible: document.visibilityState === "visible", mayShow: !typingOnPage() && !openLayer(), idleMs: Date.now() - lastInput.current }),
      onView: (v) => {
        if (presenter.current !== p) return;
        setTaskView(v);
        if (voiceRef.current && v.scene && v.scene.key !== spokenScene.current && !v.tookOver) { spokenScene.current = v.scene.key; sayCaption(spokenCaption(v.scene.caption, answerSaid.current)); }
        // The Inbox finale's beats are said too (what each card does and what finishes the task), once each, never
        // while the person has the screen or watches quietly.
        if (voiceRef.current && v.beat && !v.tookOver && !v.quiet) {
          const run = exRef.current?.chat?.run;
          const b = v.beat;
          const key = `${run?.id ?? ""}:${run?.requeues ?? 0}:${b.kind === "card" ? b.id : b.kind === "open" ? b.route : "finish"}`;
          if (key !== spokenBeat.current) { spokenBeat.current = key; sayCaption(beatWords(b).join(" ")); }
        }
      },
    }, { quiet: quietRef.current, home: routeNow() });
    if (opts.seen) p.seen(opts.seen);
    presenter.current = p;
    setTaskView(p.view);
    return p;
  };
  const feedTask = (w: RunWatch) => {
    const t = traceOf(w);
    const status = w.run?.status;
    presenter.current?.feed({
      scenes: w.scenes ?? t?.scenes ?? [], steps: w.steps, tainted: !!w.run?.tainted, working: !status || status === "queued" || status === "running",
      finale: w.finale ?? t?.finale ?? null, proposals: t?.proposals,
    });
  };
  /** A narrated task's run, watched: its scenes fed to the presenter, the Inbox told when it waits, its end shown. */
  const onTask = (exId: number, runId: string, w: RunWatch) => {
    // A task the assist run handed off to starts here: on a phone it opens as the two-line strip, as a direct task does.
    if (!presenter.current) { setCollapsed(true); startPresenter(); }
    feedTask(w);
    const t = traceOf(w);
    const status = w.run?.status;
    // Each round that ends waiting refreshes the Inbox once, so its cards are there when the finale opens it.
    if (status === "waiting" && !handled.current.has(`${runId}:wait:${w.run?.requeues ?? 0}`)) { handled.current.add(`${runId}:wait:${w.run?.requeues ?? 0}`); invalidate(); }
    if (t && taskOver(t.run.status) && !handled.current.has(runId)) {
      handled.current.add(runId);
      invalidate();
      // The presenter may still be playing its last scenes: from here none of them is said, so the answer is heard whole.
      answerSaid.current = true;
      if (seq.current === exId) finish(t);
    }
  };

  const watchChat = (exId: number, chatId: string) => {
    setExchange((e) => (e && e.id === exId ? { ...e, chatId } : e));
    stops.current.push(watchRun(chatId, (w) => {
      if (seq.current !== exId) return;
      setExchange((e) => (e && e.id === exId ? { ...e, chat: w, lane: e.lane === "task" || isTaskWatch(w) ? "task" : e.lane } : e));
      if (exRef.current?.lane === "task" || isTaskWatch(w)) { onTask(exId, chatId, w); return; }
      const t = traceOf(w);
      if (t && ended(t.run.status) && !handled.current.has(chatId)) {
        handled.current.add(chatId);
        invalidate();
        finish(t);
      }
    }));
  };

  const watchAssist = (exId: number, runId: string) => {
    stops.current.push(watchRun(runId, (w) => {
      if (seq.current !== exId) return;
      setExchange((e) => (e && e.id === exId ? { ...e, assist: w } : e));
      play(runId, w);
      const t = traceOf(w);
      if (!t || !isTerminal(t.run.status) || handled.current.has(runId)) return;
      handled.current.add(runId);
      void (async () => {
        let tr: AssistTrace | null = t;
        // HANDED_OFF names the chat run on its terminal step, which may not be in this read yet.
        for (let i = 0; tr && tr.run.terminalReason === "HANDED_OFF" && !tr.handoff?.to && i < 6; i++) {
          await new Promise((r) => setTimeout(r, 300));
          tr = (await readTrace(runId)) ?? tr;
        }
        if (seq.current !== exId || !tr) return;
        if (tr !== t) { setExchange((e) => (e && e.id === exId && e.assist ? { ...e, assist: { ...e.assist, trace: tr } } : e)); play(runId, { ...w, steps: tr.steps, run: tr.run }); }
        if (tr.handoff?.to) watchChat(exId, tr.handoff.to);
        else finish(tr);
      })();
    }));
  };

  /** Asks: the page as it is now, sent as an assist run in the thread (a new one per question, the same for a choice). */
  const ask = async (question: string, opts: { threadId?: string; under?: EntityRef | null } = {}) => {
    const q = question.trim().slice(0, 4000);
    if (!q) return;
    // Still inside the person's gesture (the send, a choice): a spoken answer may then play when it arrives.
    if (voiceRef.current) primeVoice();
    ctrl.current.abort();
    ctrl.current = new AbortController();
    stopWatching();
    listening.current?.cancel();
    listening.current = null;
    speakCtrl.current?.abort();
    stopSpeaking();
    setPointer(null); setWalk(null); setNotes([]); setVoice("idle"); setText(""); setSpeech(null);
    const exId = ++seq.current;
    const threadId = opts.threadId ?? newThreadId();
    endPresenter();
    setProposeSetting(null);
    setExchange({ id: exId, question: q, threadId, assistId: null, assist: null, chatId: null, chat: null, error: null, stop: "idle", lane: "assist", cont: "idle" });
    leftAt.current = { route: routeNow(), layer: !!openLayer() };
    setPhase("card");
    try {
      const path = normalizePath(window.location.pathname);
      const search = window.location.search;
      const read = readScreen(`${path}${search}`, { intents: offeredIntents(path) });
      registry.current = read.registry;
      const start = startRef.current;
      const cursor = buildCursor({ ...start, under: opts.under !== undefined ? opts.under : start.under }, read.registry, path, search);
      const req = fitAssistRequest({ text: q, pageContext: path, threadId, recipe: "assist", assist: { screen: read.screen, cursor, records: summarizeRecords(mountedQueries()), trail: trailEvents() } });
      if (!req) throw new Error(ASSIST_COPY.error);
      pushTrail("ask", `Asked: ${q}`);
      const res = (await client.post("/v1/agent/runs", { body: req })) as unknown as AssistRunAccepted;
      // Dismissed (Escape, the close button, a new question) before the run was accepted: closeAll had no id to
      // cancel then, so it is cancelled now; a request the person dropped never goes on, or hands off, unseen.
      if (seq.current !== exId) { void client.post("/v1/agent/runs/:id/cancel", { params: { id: res.runId } }).catch(() => undefined); return; }
      // A task (code read one in the person's words): its run is the task itself, watched and played as scenes.
      if (res.lane === "task") {
        setExchange((e) => (e && e.id === exId ? { ...e, lane: "task", threadId: res.threadId || threadId } : e));
        setCollapsed(true);
        startPresenter();
        watchChat(exId, res.runId);
        return;
      }
      setExchange((e) => (e && e.id === exId ? { ...e, assistId: res.runId, threadId: res.threadId || threadId } : e));
      watchAssist(exId, res.runId);
    } catch (e) {
      if (seq.current === exId) setExchange((x) => (x && x.id === exId ? { ...x, error: errorText(e) } : x));
    }
  };

  const startListening = () => {
    const mode = browserVoiceInMode();
    setVoiceNote(null);
    // Before health has answered (the first gesture in the page), listen waits for it and works the mode out again.
    if (mode === "none" && dictationKnown()) { setVoiceNote(browserNoVoiceMessage()); return; }
    listening.current?.cancel();
    if (voiceRef.current) primeVoice();
    // Each session's handlers act only while it is the current one: a late word from one that was cancelled (a
    // denial after Escape) never clears or notes over the session that replaced it.
    let me: Listening | null = null;
    const mine = () => listening.current === me;
    me = listen({
      onPartial: (t) => { if (mine()) setText(t); },
      onFinal: (t) => { if (!mine()) return; listening.current = null; const r = replyRef.current; setReplyTo(null); void ask(t, r ? { threadId: r } : {}); },
      onError: (m) => { if (!mine()) return; listening.current = null; setVoice("idle"); setVoiceNote(m); },
      onState: (s) => { if (mine()) setVoice(s); },
    }, mode);
    listening.current = me;
  };

  // ---- the hotkey, Escape and the right-click menu ---------------------------------------------------------------
  const live = useRef({ phase, menu, walk, pointer, tourActive: tour.active, taskPlaying: false, needsReply: false });
  live.current = { phase, menu, walk, pointer, tourActive: tour.active, needsReply: phase === "card" && traceOf(exchange?.chat ?? null)?.task?.state === "needs_reply", taskPlaying: !!presenter.current && !taskView.paused && !taskView.tookOver && !taskView.finaleDone
    && (taskView.replaying || (!!taskView.beat && taskView.beat.kind !== "finish") || (!!taskView.scene && !taskOver(exchange?.chat?.run?.status) && exchange?.chat?.run?.status !== "waiting")) };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const l = live.current;
      // An input method's composition keeps its keys: its Escape cancels a candidate, not the composer.
      if (composing(e)) return;
      if (isAssistHotkey(e)) {
        if (l.tourActive) return;
        e.preventDefault();
        // A held key repeats about 30 times a second: only the press itself toggles, or the assistant would flicker
        // open and closed and land either way.
        if (e.repeat) return;
        // Over a task that ended on a question, it opens the composer to answer it; otherwise pressing it again
        // interrupts whatever is open (research/cursor-assistant.md 4.1).
        if (l.needsReply && !l.walk && !l.menu) { openComposer(atRef.current, startRef.current); return; }
        if (l.phase !== "idle" || l.walk || l.menu) { closeAll(); return; }
        // From the keyboard: at the focused control and about its record when focus moved there after the pointer
        // last did, else at the pointer (context.ts keyboardStart).
        const k = keyboardStart(routeNow());
        openComposer(k.at ?? { x: Math.max(16, window.innerWidth / 2 - 180), y: 96 }, k.start);
        return;
      }
      // Escape is the assistant's while it has anything open: the window's capture phase runs before a drawer's own
      // Escape listener (Radix listens on the document), so one Escape dismisses the card and leaves the drawer it
      // showed open; the next one closes the drawer.
      if (e.key === "Escape" && (l.phase !== "idle" || l.walk || l.menu || l.pointer)) {
        e.preventDefault();
        e.stopPropagation();
        // A task playing on the page pauses first; the next Escape closes its card (the task goes on, in the pill).
        if (!l.menu && l.taskPlaying) { presenter.current?.pause(); return; }
        // The menu alone goes first: an answer, a walkthrough or a run behind it stays until the next Escape.
        if (l.menu) closeMenu();
        else closeAll();
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [closeAll, closeMenu, openComposer]);

  useEffect(() => {
    // On macOS a right-click (or a Control-click) selects the word under the pointer before contextmenu fires, and
    // preventDefault does not undo it. The selection as it was at the press is the person's: the menu copies and asks
    // about that one, and the page's selection is put back as it was.
    let pressed: { at: number; text: string; selection: CursorStart["selection"]; range: Range | null } | null = null;
    const onPress = (e: MouseEvent) => {
      if (e.button !== 2 && !(e.button === 0 && e.ctrlKey)) return;
      const s = window.getSelection?.();
      pressed = { at: performance.now(), text: s?.toString() ?? "", selection: selectedText(), range: s && s.rangeCount ? s.getRangeAt(0).cloneRange() : null };
    };
    const atPress = (): { text: string; selection: CursorStart["selection"] } | null => {
      const p = pressed;
      pressed = null;
      // A menu from the keyboard (the context menu key, Shift F10) had no press: the selection now is the person's.
      if (!p || performance.now() - p.at > 5_000) return null;
      const s = window.getSelection?.();
      if (s && s.toString() !== p.text) {
        s.removeAllRanges();
        if (p.range) s.addRange(p.range);
      }
      return { text: p.text, selection: p.selection };
    };
    const onContext = (e: MouseEvent) => {
      if (live.current.tourActive) { pressed = null; return; }
      const t = e.target instanceof Element ? e.target : null;
      // Fields keep the browser's menu (paste, spelling); so do the assistant's own surfaces, except its menu, where
      // the second press of a double right-click lands.
      if (!t || t.closest("input,textarea,select,[contenteditable]:not([contenteditable='false'])")) { pressed = null; return; }
      if (t.closest("[data-assist-ui]") && !t.closest(`[data-testid="${ASSIST_TID.menu}"]`)) { pressed = null; return; }
      e.preventDefault();
      const before = atPress();
      // A menu opened from the keyboard may carry no pointer position: it opens at the element instead.
      const r = t.getBoundingClientRect();
      const point = Number.isFinite(e.clientX) && Number.isFinite(e.clientY) ? { x: e.clientX, y: e.clientY } : { x: r.left + 8, y: r.top + 8 };
      if (detector.current.press({ t: performance.now(), ...point }) === "double") {
        // The second press lands on the menu, which holds focus by then: focus goes back to what had it before the first.
        const m = live.current.menu;
        openComposer(point, m?.start ?? captureStart(point, routeNow(), undefined, before?.selection), { listen: true, returnTo: m ? m.returnTo : focusedNow() });
        return;
      }
      const copy = before ? before.text : window.getSelection?.()?.toString() ?? "";
      const start = captureStart(point, routeNow(), undefined, before?.selection);
      // Focus to return to: what had it before (the answer card too, which stays open), unless that is the menu this
      // one replaces (then what that menu was to return to).
      const a = document.activeElement;
      const returnTo = a instanceof HTMLElement && a !== document.body && !a.closest(`[data-testid="${ASSIST_TID.menu}"]`) ? a : live.current.menu?.returnTo ?? null;
      // Opening the menu is not a choice: an answer, its approval card and chips, a walkthrough or a run still
      // working all stay. Only Ask about this (or a double right-click) starts over; Copy leaves them be.
      closeAppMenu();
      setMenu({ at: point, copy, start, returnTo });
    };
    window.addEventListener("mousedown", onPress, { capture: true });
    document.addEventListener("contextmenu", onContext);
    return () => {
      window.removeEventListener("mousedown", onPress, { capture: true });
      document.removeEventListener("contextmenu", onContext);
    };
  }, [closeAll, openComposer]);

  /**
   * The walkthrough's Done and Close end the walkthrough only: the run's card (its answer, notes, chips and approval
   * card) comes back and takes focus. Escape and the hotkey still close everything; with no card to come back to,
   * so do these.
   */
  const endWalk = () => {
    if (phase !== "card" || !exchange) { closeAll(); return; }
    setWalk(null);
  };

  // ---- the task card's controls ------------------------------------------------------------------------------------
  const setExchangeOf = (exId: number, patch: Partial<Exchange>) => setExchange((e) => (e && e.id === exId ? { ...e, ...patch } : e));
  /** Stop task: cancels the run as Stop does today; the cards it filed stay in the Inbox for the person. */
  const stopTask = () => {
    const e = exRef.current;
    if (!e?.chatId) return;
    const id = e.chatId, exId = e.id;
    setExchangeOf(exId, { stop: "sending" });
    presenter.current?.pause();
    void client.post("/v1/agent/runs/:id/cancel", { params: { id } }).then((row) => setExchangeOf(exId, { stop: stopAfterCancel((row as { status?: string } | null)?.status) }), () => setExchangeOf(exId, { stop: "failed" }));
  };
  /** Continue now: wakes the waiting task for this person (it decides nothing; the cards stay theirs). */
  const continueTask = () => {
    const e = exRef.current;
    if (!e?.chatId) return;
    const id = e.chatId, exId = e.id;
    setExchangeOf(exId, { cont: "sending" });
    // Only once the server requeued it does the task go on: its finale is not played again (a chip it left goes with
    // its round). A pause, an ignored press or a failure leaves the round's finale, chip and finish on the card.
    void client.post("/v1/agent/runs/:id/continue", { params: { id } }).then((res) => {
      setExchangeOf(exId, { cont: "idle" });
      if (continueEndsRound((res as { outcome?: unknown } | null)?.outcome)) presenter.current?.continued();
      invalidate();
    }, () => setExchangeOf(exId, { cont: "failed" }));
  };
  const setQuiet = (on: boolean) => { setQuietNow(on); writeQuiet(local, on); presenter.current?.setQuiet(on); };
  /** Show me what happened: the latest segment's scenes again, one per route. */
  const replayTask = () => {
    const sc = exRef.current?.chat?.scenes ?? traceOf(exRef.current?.chat ?? null)?.scenes ?? [];
    presenter.current?.replay(sc, lastSegment(sc));
  };
  /** The pill's press: the task's card again, showing only what is new (the rest is Show me what happened's). */
  const reopenTask = () => {
    const b = bg;
    if (!b) return;
    dropBackground();
    closeAll(false);
    const exId = ++seq.current;
    setAt({ x: Math.max(16, window.innerWidth - 400), y: Math.max(16, window.innerHeight - 360) });
    setExchange({ id: exId, question: b.question, threadId: b.threadId, assistId: null, assist: null, chatId: b.runId, chat: b.watch, error: null, stop: "idle", lane: "task", cont: "idle" });
    leftAt.current = { route: routeNow(), layer: !!openLayer() };
    setCollapsed(true);
    setPhase("card");
    const p = startPresenter({ seen: b.watch?.scenes ?? [] });
    // A finale the person did not watch waits as a chip: nothing moves until they ask for it. A task still working
    // plays its next scenes, now that the person is watching.
    const st = b.watch?.run?.status;
    if (st !== "running" && st !== "queued") p.takeOver();
    watchChat(exId, b.runId);
  };

  // A person's own input outside the card hands them the screen; every input counts toward the idle time a
  // continuation waits for. Escape and the hotkey have their own meaning; events the page did not get from a person
  // (isTrusted false) never count.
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
  // A route change the presenter did not make is the person's.
  const lastPath = useRef(pathname);
  useEffect(() => {
    if (lastPath.current === pathname) return;
    lastPath.current = pathname;
    if (presenter.current && expected.current !== normalizePath(pathname)) presenter.current.takeOver();
    else if (expected.current === normalizePath(pathname)) expected.current = null;
  }, [pathname]);

  // ---- render ----------------------------------------------------------------------------------------------------
  // The ringed target, followed each frame: after a scroll or a resize the card is placed clear of where it is now.
  const avoid: Rect | null = useTrackedRect(pointer?.target ?? taskView.point?.el ?? taskView.rings[0] ?? null);
  const assistT = traceOf(exchange?.assist ?? null);
  const chatT = traceOf(exchange?.chat ?? null);
  const handedOff = !!exchange?.chatId;
  const taskMode = !!exchange && (exchange.lane === "task" || isTaskWatch(exchange.chat));
  const finalT = taskMode ? null : handedOff ? (chatT && ended(chatT.run.status) ? chatT : null) : assistT && isTerminal(assistT.run.status) && assistT.run.terminalReason !== "HANDED_OFF" ? assistT : null;
  const hideCard = !!walk && !!finalT;
  // An answer's approval cards already on the page (outside the card) are not shown again as copies: the card on the
  // page is ringed instead.
  const onPage = useOnPageCards(finalT?.cards ?? []);
  const taskStatus = exchange?.chat?.run?.status;
  // The phone's strip is the collapse state's alone (Show less always gives the strip): it stays a strip through the
  // Inbox finale, so the ringed cards and their Approve and Deny stay in reach, and opens to the whole card once the
  // task has ended, for its answer.
  const taskEnded = taskMode && taskOver(taskStatus);
  useEffect(() => { if (taskEnded) setCollapsed(false); }, [taskEnded]);
  // The act-mode-off line reads the setting once a task that could not propose has ended.
  const needsSetting = taskMode && taskOver(taskStatus) && chatT?.task?.canPropose === false;
  useEffect(() => {
    if (!needsSetting || proposeSetting !== null) return;
    void client.get("/v1/settings/agent").then((v) => setProposeSetting((v as { chatCanPropose?: boolean } | null)?.chatCanPropose === true), () => undefined);
  }, [needsSetting, proposeSetting]);
  const bgState = bg ? pillState(bg.watch?.task ?? traceOf(bg.watch)?.task, bg.watch?.run?.status) : null;
  const cardHandlers = taskMode ? {
    onKeyDown: (e: React.KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key !== " " || composing(e.nativeEvent) || t.closest("button,a,input,select,textarea,label")) return;
      e.preventDefault();
      if (taskView.paused || taskView.tookOver) presenter.current?.resume(); else presenter.current?.pause();
    },
    // Only a pointer the person moves over the card holds the scene: a card that opens under a still pointer does not.
    onPointerMove: (e: React.PointerEvent) => { hover.current = holdOn(hover.current, { type: "pointermove", trusted: e.isTrusted, touch: e.pointerType === "touch" }); },
    onPointerLeave: () => { hover.current = holdOn(hover.current, { type: "pointerleave" }); },
    // Only a control the person reached from the keyboard holds the scene: one a pointer pressed keeps focus after the
    // press, and holding then would undo the very press that asked to go on.
    onFocus: (e: React.FocusEvent) => { const el = e.target as HTMLElement; hover.current = holdOn(hover.current, { type: "focus", control: el.closest("button,a,input") !== null, visible: focusVisible(el) }); },
    onBlur: () => { hover.current = holdOn(hover.current, { type: "blur" }); },
    // Pressing a control on the card (a click, or Enter or Space on it) lets go of the hold (presenter-core.ts holdOn).
    onClickCapture: (e: React.MouseEvent) => { if ((e.target as HTMLElement).closest("button,a,input,label")) hover.current = holdOn(hover.current, { type: "activate" }); },
  } : undefined;

  return (
    <InLayer host={host}>
      {/* A narrated task's ring set on the page (pointer events off; it covers nothing a person could click). */}
      {taskMode ? taskView.rings.map((el, i) => <TourRing key={`${i}:${taskView.scene?.key ?? taskView.beat?.kind ?? ""}`} target={el} found secondary={[]} />) : null}
      {onPage.map((el, i) => <TourRing key={`page:${i}`} target={el} found secondary={[]} />)}
      {taskMode && taskView.point ? <AssistPointer key={`task:${taskView.beat?.kind === "card" ? taskView.beat.id : ""}`} target={taskView.point.el} label={taskView.point.label} from={pointerFrom()} /> : null}
      {bg && bgState && phase === "idle" && !tour.active && pathname !== "/app/agent" ? (
        <button type="button" data-assist-ui="" data-testid={ASSIST_TID.taskPill} data-state={bgState} onClick={reopenTask}
          className={cn("fixed right-4 z-[71] inline-flex min-h-11 items-center gap-1.5 rounded-full bg-gray-12 px-3 text-1 font-medium text-white shadow-[var(--shadow-modal)] tablet:min-h-8", docked ? "bottom-16" : "bottom-4")}>
          <Sparkles className="size-3.5" aria-hidden /> {TASK_COPY.pill(PILL_WORDS[bgState])}
        </button>
      ) : null}
      {/* Docked on a phone, the icon would sit over the right-hand button of what fills the screen there (the agent's
          Send, a drawer's Submit): it steps aside whenever one is open. */}
      <CursorIcon hidden={iconHidden({ on: iconOn, tour: tour.active, busy: phase !== "idle" || !!walk || !!menu, docked, agentComposer: pathname === "/app/agent" || agentPanel.open, layer: host !== null })} docked={docked}
        onOpen={(p, el) => {
          if (!docked) { openComposer(p, captureStart(lastPointer(), routeNow())); return; }
          // A phone's keyboard opens only for a focus made inside the tap itself (iOS Safari): the composer is
          // rendered now, and its field focused before the tap's handler returns.
          flushSync(() => openComposer(p, captureStart(lastPointer(), routeNow()), { returnTo: el }));
          document.querySelector<HTMLInputElement>(`[data-testid="${ASSIST_TID.input}"]`)?.focus({ preventScroll: true });
        }} />
      {menu ? (
        <WeftMenu at={menu.at} canCopy={!!menu.copy.trim()}
          onCopy={() => { const c = menu.copy; closeMenu(); void navigator.clipboard?.writeText(c).catch(() => undefined); }}
          onAsk={() => openComposer(menu.at, menu.start, { returnTo: menu.returnTo })}
          onClose={closeMenu} />
      ) : null}
      {phase === "composer" ? (
        <Composer at={at} sheet={sheet} about={about} onClearAbout={() => { setAbout(null); startRef.current = { ...startRef.current, under: null }; }}
          text={text} setText={setText} voice={voice} voiceNote={voiceNote}
          replying={!!replyTo} onClearReply={() => setReplyTo(null)}
          onSubmit={() => { const t = replyTo; setReplyTo(null); if (t && bgRef.current?.threadId === t) dropBackground(); void ask(text, t ? { threadId: t } : {}); }} onClose={() => closeAll()}
          onMic={() => (listening.current ? listening.current.stop() : startListening())} />
      ) : null}
      {phase === "card" && exchange && !hideCard ? (
        <FloatingCard at={at} avoid={avoid} sheet={sheet} testId={ASSIST_TID.popover} label={taskMode ? TASK_COPY.label : ASSIST_COPY.menuLabel} live={!taskMode} focusKey={exchange.id} handlers={cardHandlers}>
          <div className="flex items-center gap-1.5 border-b border-[var(--app-border)] px-3 py-2">
            <Sparkles className="size-3.5 shrink-0 text-[var(--accent-9)]" aria-hidden />
            <span className="min-w-0 flex-1 truncate text-1 text-gray-11" title={exchange.question}>{exchange.question}</span>
            <button type="button" data-testid={ASSIST_TID.voiceOut} aria-pressed={voiceOn} aria-label={ASSIST_COPY.voiceOn} title={voiceOn ? ASSIST_COPY.voiceOn : ASSIST_COPY.voiceOff}
              onClick={() => { const on = !voiceOn; setAssistPref("voice", on); if (on) primeVoice(); const said = spokenAnswer(finalT?.run); if (on && said) void speakAnswer(said); else { speakCtrl.current?.abort(); stopSpeaking(); setSpeech(null); } }}
              className={cn("grid size-6 place-items-center rounded-md text-gray-10 hover:bg-gray-3 hover:text-foreground", voiceOn && "text-[var(--accent-11)]")}>
              {voiceOn ? <Volume2 className="size-3.5" /> : <VolumeX className="size-3.5" />}
            </button>
            <button type="button" data-testid={ASSIST_TID.close} aria-label={ASSIST_COPY.close} onClick={() => closeAll()} className="grid size-6 place-items-center rounded-md text-gray-10 hover:bg-gray-3 hover:text-foreground"><X className="size-3.5" /></button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-3 py-2.5">
            {exchange.error ? <p role="alert" className="text-1 text-red-11">{exchange.error || ASSIST_COPY.error}</p> : null}
            {taskMode ? (
              <TaskCard runId={exchange.chatId} trace={chatT} status={taskStatus} view={taskView} threadId={exchange.threadId} sheet={sheet} collapsed={collapsed} onExpand={(o) => setCollapsed(!o)}
                stop={exchange.stop} continueState={exchange.cont} onInbox={normalizePath(pathname) === "/app/inbox"} canProposeSetting={proposeSetting} admin={admin} reducedMotion={reducedMotion()}
                onPause={() => presenter.current?.pause()} onResume={() => presenter.current?.resume()} onSkip={() => presenter.current?.skip()} onStop={stopTask}
                onQuiet={setQuiet} onContinue={continueTask} onReplay={replayTask} onShowFinale={() => presenter.current?.showFinale()} onChip={playChip}
                onReply={() => openComposer(atRef.current, startRef.current)} />
            ) : handedOff ? (
              <Progress watch={exchange.chat} stop={exchange.stop} threadId={exchange.threadId}
                onStop={() => {
                  // Stopped only once the cancel stopped the run: a refused or failed one leaves Stop to press again, and
                  // one that arrived after the run ended leaves its answer as it is (stopAfterCancel).
                  const id = exchange.chatId!, exId = exchange.id;
                  const set = (stop: StopState) => setExchange((e) => (e && e.id === exId ? { ...e, stop } : e));
                  set("sending");
                  void client.post("/v1/agent/runs/:id/cancel", { params: { id } }).then((row) => set(stopAfterCancel((row as { status?: string } | null)?.status)), () => set("failed"));
                }} />
            ) : null}
            {finalT ? <Answer trace={finalT} threadId={exchange.threadId} handedOff={handedOff} onChip={playChip} hidden={new Set(onPage.map((el) => el.dataset.proposalId ?? ""))}
              onChoose={(o) => void ask(choiceText(o), { threadId: exchange.threadId, under: { entity: o.id, kind: PREFIX_KIND[o.id.slice(0, 4)] ?? "record", label: o.label.slice(0, 120) } })} />
              : !handedOff && !taskMode && !exchange.error ? <div data-testid={ASSIST_TID.status} className="text-[13px]"><ShimmerText>{ASSIST_COPY.working}</ShimmerText></div> : null}
            {/* What the pointer rang, read out through the card's own live region (the bubble is visual only). Not a
                region of its own beside the page: a modal app menu's aria-hidden would then reach into the layer. */}
            <p data-testid={ASSIST_TID.pointed} className="sr-only">{said}</p>
            {notes.length ? <ul role="status" className="flex flex-col gap-1">{notes.map((n) => <li key={n} data-testid="assist-note" className="text-1 text-amber-11">{n}</li>)}</ul> : null}
            {speech ? <p data-testid={ASSIST_TID.voiceProgress} role="status" className="text-1 text-gray-10">{speech}</p> : null}
          </div>
        </FloatingCard>
      ) : null}
      {pointer ? <AssistPointer key={pointer.key} target={pointer.target} label={pointer.label} from={pointer.from} onArrived={() => { setSaid(pointer.label); pointer.done(); }} /> : null}
      {walk ? <WalkPlayer key={walkKey} steps={walk} registry={registry.current} here={routeNow} push={(h) => router.push(h)} sheet={sheet} start={at} pathname={pathname} onExit={endWalk} /> : null}
    </InLayer>
  );
}

/** A note under the composer (no voice here, the microphone refused, nothing heard), numbered per time it is set. */
interface VoiceNote { text: string; n: number }

function Composer({ at, sheet, about, onClearAbout, replying, onClearReply, text, setText, voice, voiceNote, onSubmit, onClose, onMic }: {
  at: { x: number; y: number }; sheet: boolean; about: EntityRef | null; onClearAbout: () => void; replying: boolean; onClearReply: () => void; text: string; setText: (t: string) => void;
  voice: "idle" | "listening" | "transcribing"; voiceNote: VoiceNote | null; onSubmit: () => void; onClose: () => void; onMic: () => void;
}) {
  const input = useRef<HTMLInputElement | null>(null);
  // The note is written into a status region that is open before it (one that mounts with its text in it is often
  // not read out), a moment after the composer mounts or the note is set, and each time it is set.
  const [noteShown, setNoteShown] = useState("");
  useEffect(() => {
    setNoteShown("");
    if (!voiceNote) return;
    const t = setTimeout(() => setNoteShown(voiceNote.text), 120);
    return () => clearTimeout(t);
  }, [voiceNote]);
  // After the card is placed (it renders hidden until measured, and a hidden field cannot take focus). A modal app
  // menu that was open as it opened (closeAppMenu) holds focus inside itself until it is gone: focus comes back here
  // then, unless the person already moved it somewhere of their own.
  useEffect(() => {
    const r = requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
    const again = () => { const a = document.activeElement; if (input.current && (!a || a === document.body || a.closest("[role=menu]"))) input.current.focus({ preventScroll: true }); };
    const t = [setTimeout(again, 200), setTimeout(again, 450)];
    return () => { cancelAnimationFrame(r); t.forEach(clearTimeout); };
  }, []);
  const micMode = useVoiceInMode();
  const aboutLabel = about ? about.label || about.kind.replaceAll("_", " ") : null;
  return (
    <FloatingCard at={at} avoid={null} sheet={sheet} testId={ASSIST_TID.composer} label={ASSIST_COPY.placeholder}>
      <form className="flex flex-col gap-1.5 p-2" onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
        {replying ? (
          <span data-testid={ASSIST_TID.taskReply} className="inline-flex w-fit max-w-full items-center gap-1 rounded-md bg-amber-3 px-1.5 py-0.5 text-1 text-amber-11">
            <span className="truncate">{TASK_COPY.replying}</span>
            <button type="button" aria-label={TASK_COPY.newQuestion} title={TASK_COPY.newQuestion} onClick={onClearReply} className="hover:text-foreground"><X className="size-3" /></button>
          </span>
        ) : null}
        {aboutLabel ? (
          <span className="inline-flex w-fit max-w-full items-center gap-1 rounded-md bg-gray-3 px-1.5 py-0.5 text-1 text-gray-11" data-entity={about!.entity}>
            <span className="truncate">{ASSIST_COPY.aboutThis(aboutLabel)}</span>
            <button type="button" aria-label={ASSIST_COPY.clearAbout(aboutLabel)} title={ASSIST_COPY.clearAbout(aboutLabel)} onClick={onClearAbout} className="text-gray-10 hover:text-foreground"><X className="size-3" /></button>
          </span>
        ) : null}
        <div className="flex items-center gap-1.5">
          <input ref={input} data-testid={ASSIST_TID.input} value={text} onChange={(e) => setText(e.target.value)} maxLength={4000}
            onKeyDown={(e) => { if (e.key === "Escape" && !composing(e.nativeEvent)) { e.preventDefault(); onClose(); } }}
            placeholder={voice === "listening" ? ASSIST_COPY.listening : ASSIST_COPY.placeholder} aria-label={ASSIST_COPY.placeholder}
            className="min-w-0 flex-1 bg-transparent px-1 py-1 text-2 outline-none placeholder:text-gray-9" />
          {micMode !== "none" ? (
            <button type="button" data-testid={ASSIST_TID.mic} data-mode={micMode} aria-label={ASSIST_COPY.mic} aria-pressed={voice === "listening"} title={voice === "listening" ? ASSIST_COPY.stop : ASSIST_COPY.mic} onClick={onMic}
              className={cn("grid size-7 shrink-0 place-items-center rounded-full text-gray-11 hover:bg-gray-3", voice === "listening" && "bg-red-3 text-red-11")}>
              {voice === "listening" ? <Square className="size-3" /> : <Mic className="size-3.5" />}
            </button>
          ) : null}
          <button type="submit" data-testid={ASSIST_TID.send} aria-label={ASSIST_COPY.send} disabled={!text.trim()} className="grid size-7 shrink-0 place-items-center rounded-full bg-gray-12 text-white disabled:opacity-40"><ArrowUp className="size-3.5" /></button>
        </div>
        {voice !== "idle" ? <p data-testid={ASSIST_TID.transcript} aria-live="polite" className="px-1 text-1 text-gray-10">{voice === "transcribing" ? ASSIST_COPY.transcribing : text || ASSIST_COPY.listening}</p> : null}
        <p role="status" data-testid={ASSIST_TID.voiceNote} className={cn("px-1 text-1 text-amber-11", !noteShown && "sr-only")}>{noteShown}</p>
      </form>
    </FloatingCard>
  );
}

const TONE_ICON: Record<string, ReactNode> = {
  ok: <Check className="mt-0.5 size-3.5 shrink-0 text-gray-9" />,
  pending: <Clock className="mt-0.5 size-3.5 shrink-0 text-amber-11" />,
  bad: <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-red-11" />,
};
const toneOf = (o: RunStepRow["outcome"]) => (!o || o === "ok" ? "ok" : o.startsWith("pending:") ? "pending" : "bad");

/** The handoff's progress card: the chat run's steps in plain words while it works, Stop, and Open in Agent. */
function Progress({ watch, stop, threadId, onStop }: { watch: RunWatch | null; stop: StopState; threadId: string; onStop: () => void }) {
  const status = watch?.run?.status;
  const working = !ended(status);
  const stopped = stop === "stopped";
  const lines = progressSteps(watch?.steps ?? [], stepSummary);
  // Stop goes away once the stop is accepted (or once the run ends): focus that was on it moves to Open in Agent, not
  // the page's top. While the cancel is on its way it stays (and ignores presses), so focus stays on it.
  const stopFocused = useRef(false);
  const open = useRef<HTMLAnchorElement | null>(null);
  const showStop = working && !stopped;
  useEffect(() => {
    if (showStop || !stopFocused.current) return;
    stopFocused.current = false;
    const a = document.activeElement;
    if (!a || a === document.body) open.current?.focus({ preventScroll: true });
  }, [showStop]);
  return (
    <section data-testid={ASSIST_TID.progress} data-status={status ?? "starting"} className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2 text-[13px] font-medium text-gray-12">
        {stopped ? <span>{ASSIST_COPY.stoppedHeading}</span> : working ? <ShimmerText>{ASSIST_COPY.handedOff}</ShimmerText> : <span>{ASSIST_COPY.handedOffDone}</span>}
      </div>
      {lines.length ? (
        <ul className="flex flex-col gap-1">
          {lines.map((l) => <li key={l.n} data-testid={ASSIST_TID.step} data-outcome={l.outcome ?? ""} className="flex min-w-0 items-start gap-1.5 text-1 leading-5 text-gray-11">{TONE_ICON[toneOf(l.outcome)]}<span className="min-w-0 break-words">{l.text}</span></li>)}
        </ul>
      ) : null}
      {stopped ? <p role="status" className="text-1 text-gray-11">{ASSIST_COPY.stopped}</p> : null}
      {stop === "failed" && working ? <p role="alert" data-testid={ASSIST_TID.stopFailed} className="text-1 text-red-11">{ASSIST_COPY.stopFailed}</p> : null}
      <div className="flex items-center gap-1.5">
        {showStop ? (
          <button type="button" data-testid={ASSIST_TID.stop} aria-disabled={stop === "sending" ? true : undefined} onClick={() => { if (stop !== "sending") onStop(); }} onFocus={() => { stopFocused.current = true; }} onBlur={() => { stopFocused.current = false; }} className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-1 text-gray-11 shadow-[var(--shadow-border)] hover:bg-gray-2"><Square className="size-3" aria-hidden /> {ASSIST_COPY.stop}</button>
        ) : null}
        <Link ref={open} href={agentHref(threadId)} onClick={(e) => followInPlace(e, agentHref(threadId), viewPatch(agentHref(threadId)))} data-testid={ASSIST_TID.openInAgent} className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-1 text-gray-11 hover:bg-gray-2 hover:text-foreground">{ASSIST_COPY.openInAgent} <ExternalLink className="size-3" aria-hidden /></Link>
      </div>
    </section>
  );
}

/**
 * The approval cards of an answer that are on the page already, outside the assistant's own surfaces and visible: each
 * is ringed where it is, and the answer shows no copy of it. Looked for again as the page changes.
 */
function useOnPageCards(cards: readonly ApprovalCardW3[]): HTMLElement[] {
  const key = cards.map((c) => c.proposalId).join(",");
  const [els, setEls] = useState<HTMLElement[]>([]);
  useEffect(() => {
    if (!key) { setEls([]); return; }
    const ids = key.split(",");
    const look = () => {
      const found = ids.flatMap((id) => [...document.querySelectorAll<HTMLElement>(`[data-proposal-id="${CSS.escape(id)}"]`)].filter((n) => !n.closest(OWN) && actionable(n)).slice(0, 1));
      setEls((prev) => (prev.length === found.length && prev.every((x, i) => x === found[i]) ? prev : found));
    };
    look();
    const t = setInterval(look, 800);
    return () => clearInterval(t);
  }, [key]);
  return els;
}

/** A finished run's answer: the grounded text (clipped), its approval cards, the closing chips or the choice. */
function Answer({ trace, threadId, handedOff, onChip, onChoose, hidden }: { trace: AssistTrace; threadId: string; handedOff: boolean; onChip: (c: ClosingChip) => void; onChoose: (o: ClosingChip) => void; hidden?: ReadonlySet<string> }) {
  const [decided, setDecided] = useState<Record<string, ProposalStatus>>({});
  const run = trace.run;
  const closing = trace.closing ?? null;
  const summary = run.status === "cancelled" ? ASSIST_COPY.stopped : run.summary ?? (run.status === "done" ? "" : ASSIST_COPY.error);
  const { text, clipped } = clipAnswer(summary);
  const proposalOf = (id: string) => trace.proposals?.find((p) => p.id === id);
  const chips = closing?.chips ?? [];
  return (
    <div className="flex flex-col gap-2.5" data-run-id={run.id} data-status={run.status}>
      {run.tainted ? <p className="flex items-start gap-1.5 rounded-lg bg-amber-3 px-2 py-1.5 text-1 text-amber-11"><ShieldAlert className="mt-px size-3.5 shrink-0" aria-hidden /><span title={run.taintedBy ?? undefined}>This answer read untrusted content: {taintText(run.taintedBy)}.</span></p> : null}
      {text ? <AnswerView text={text} runId={run.id} testId={ASSIST_TID.answer} untrusted={!!run.tainted} /> : null}
      {closing?.choose ? (
        <div className="flex flex-col gap-1.5" role="group" aria-label={ASSIST_COPY.choose}>
          <span className="text-1 text-gray-10">{ASSIST_COPY.choose}</span>
          <div className="flex flex-wrap gap-1.5">
            {closing.choose.options.map((o) => <button key={o.id} type="button" data-testid={ASSIST_TID.choice} data-entity={o.id} onClick={() => onChoose(o)} className="rounded-full px-2.5 py-1 text-1 text-gray-12 shadow-[var(--shadow-border)] hover:bg-gray-2">{o.label}</button>)}
          </div>
        </div>
      ) : null}
      {(trace.cards ?? []).filter((c) => !hidden?.has(c.proposalId)).map((c) => (
        <div key={c.proposalId} data-testid={ASSIST_TID.card}>
          <ApprovalCard compact card={c} status={decided[c.proposalId] ?? proposalOf(c.proposalId)?.status} taintedBy={cardTaint(trace, c.proposalId)} known={!!trace.proposals}
            onDecided={(r) => { if (r.ok) setDecided((d) => ({ ...d, [c.proposalId]: r.proposal.status })); invalidate(); }} />
        </div>
      ))}
      {chips.length ? (
        <div className="flex flex-wrap gap-1.5">
          {chips.map((c) => <button key={c.id} type="button" data-testid={ASSIST_TID.chip} data-entity={c.id} onClick={() => onChip(c)} className="rounded-full bg-gray-3 px-2.5 py-1 text-1 text-gray-12 hover:bg-gray-4">{ASSIST_COPY.showMe(chipLabel(c))}</button>)}
        </div>
      ) : null}
      {/* A handoff's progress card holds its own Open in Agent; a clipped answer's full text is there too. */}
      {handedOff ? null : (
        <Link href={agentHref(threadId)} onClick={(e) => followInPlace(e, agentHref(threadId), viewPatch(agentHref(threadId)))} data-testid={clipped ? ASSIST_TID.openInAgent : ASSIST_TID.continue} className="inline-flex w-fit items-center gap-1 text-1 text-gray-10 hover:text-foreground">
          {clipped ? ASSIST_COPY.openInAgent : ASSIST_COPY.continueInAgent} <ExternalLink className="size-3" aria-hidden />
        </Link>
      )}
    </div>
  );
}
