"use client";
// The docked Weft agent panel (every app page): the conversation the cursor shares (the conversation spec 2.3 and
// screens 1, 5 to 8 and 11). Each turn is an article in the revamp's turn anatomy (turn.tsx, run-feed.tsx): its
// question as the heading ("You asked: ...") in a soft grey bubble, with the red-orange arrow when it was asked at the
// cursor, then its run; turns asked at the pointer join it too. The composer is one rounded box with the mic on the
// left and a Send that becomes Stop (composer.tsx). Runs that started on their own wait under one collapsed
// "Background (N)" row. Every message is an assist turn about the page beside it, sent through the cursor assistant's
// one ask path (useAssistAsk), so a "Show me" pressed here plays exactly as it would at the pointer. A screen reader
// hears finished answers only ("Weft agent: <first sentence>").
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { CircleAlert, Maximize2, Mic, Plus, Square, X } from "lucide-react";
import { Button, InputGroupButton, InputGroupTextarea, Marker, MarkerContent } from "@weft/ui/components";
import { cn } from "@weft/ui";
import { TID } from "@weft/contracts";
import { ASSIST_TID, CONVERSATION_TID } from "../../../../../../packages/contracts/src/ext/assist";
import { client, getPrincipal, usePrincipal } from "@/lib/api/hooks";
import { useAppPathname } from "@/lib/pathname";
import { useAgent, type ThreadItem } from "../agent-context";
import { PanelStart } from "./panel-start";
import { RunFeed, type TurnReport } from "./run-feed";
import { QuestionBubble, TurnActions, TurnNote } from "./turn";
import { ComposerShell, SendStopButton } from "./composer";
import { AGENT_MODE_COPY, ASSIST_COPY, CONVERSATION_COPY as C } from "../../assist/copy";
import { UNTIL_SENT_LISTEN } from "../../assist/agent-mode-core";
import { askedMeta, chipText, draftTurn, focusToPlay, FOLLOW_WINDOW_LISTEN, followWindowListens, KEEP_LISTENING_MS, listenCopy, logLine, spokenStopPlan } from "../../assist/conversation-core";
import { chipLabel } from "../../assist/run-core";
import { useAssistVoice } from "../../assist/prefs";
import { useAssistAsk, useAssistNotes, useFollowWindow } from "../../assist/bridge";
import { browserVoiceInMode, listen, useVoiceInMode, type Listening } from "../../assist/voice-in";
import { CaptionsLine, LevelMeter, LiveWords, liveFieldClass, useMicTitle } from "../../assist/live-words";
import { selectionHref } from "../agent-page/threads";
import { AGENT_PAGE_FROM } from "../../../../../../packages/contracts/src/ext/agent-threads";

/** The key a "Pick one:" row's notes are kept under (a chip whose record is not on the page leaves one there). */
const pickNotes = (id: string) => `pick:${id}`;
function TurnNotes({ noteKey }: { noteKey: string }) {
  const notes = useAssistNotes(noteKey);
  return notes.length ? <ul role="status" className="flex flex-col gap-1">{notes.map((n) => <li key={n} data-testid={ASSIST_TID.note} className="text-1 text-gray-11">{n}</li>)}</ul> : null;
}

/** Runs whose finished answer the panel's log read out, kept across the panel's remounts for this page's life. */
const ANNOUNCED = new Set<string>();

/** A turn: the question and what answered it (a run, or an error with Retry). Items with no question stand alone. */
interface Turn { key: string; user: ThreadItem | null; items: ThreadItem[] }
export function turnsOf(thread: readonly ThreadItem[]): Turn[] {
  const out: Turn[] = [];
  for (const m of thread) {
    if (m.kind === "user") { out.push({ key: m.id, user: m, items: [] }); continue; }
    const last = out.at(-1);
    if (last?.user && !m.background) last.items.push(m);
    else out.push({ key: m.id, user: null, items: [m] });
  }
  return out;
}

/** `overlay` is true when the panel covers the page (below 1280 px); only then does its header carry a close X. `phone`: the full-screen overlay. */
export function AgentPanel({ id, className, overlay = false, phone = false }: { id?: string; className?: string; overlay?: boolean; phone?: boolean }) {
  const agent = useAgent();
  const assist = useAssistAsk();
  const pathname = useAppPathname();
  const [text, setText] = useState("");
  const [showBackground, setShowBackground] = useState(false);
  const [reports, setReports] = useState<Record<string, TurnReport>>({});
  const [said, setSaid] = useState<string[]>([]);
  const scroller = useRef<HTMLDivElement>(null);
  /** The turns, whose size a followed turn is brought into view again on (settle). */
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const turns = turnsOf(agent.thread);
  const runs = agent.thread.filter((m) => m.kind === "run" && !m.background);
  const lastRun = runs.at(-1)?.runId;
  const lastWorking = !!lastRun && (reports[lastRun]?.working ?? false);
  // Read at the end of a spoken turn, which may come after the turn that was working when the mic opened has finished.
  const lastWorkingRef = useRef(lastWorking);
  lastWorkingRef.current = lastWorking;
  const lastItem = runs.at(-1);
  // Read at the end of a spoken turn too: a spoken "stop" stops only a turn that works, never a task.
  const stopRef = useRef({ lastRun, lastWorking, task: !!lastItem?.task });
  stopRef.current = { lastRun, lastWorking, task: !!lastItem?.task };
  const hasTurns = agent.thread.some((m) => m.kind === "user" || m.kind === "run");
  const voiceOn = useAssistVoice();

  // New turns scroll into view at their top; an answer the cursor sent here asks for its turn (and, when focus was in
  // the cursor card or Read it was pressed, moves focus to its heading).
  // Earlier turns fill in as their runs load (a panel that just opened), which pushes the new turn down: the scroll is
  // made again a moment later, unless the person scrolled or pressed something in the turns meanwhile. A scroll counts
  // however it was made (a wheel, a touch, the scrollbar, find in page, a screen reader): each scroll made again first
  // checks that the box is still where the last one left it.
  // `follow` (a turn the cursor sent here): the turn may not be there yet (its conversation rebuilt from the runs list)
  // and grows after it is (a hand-off's answer lands seconds after its work line, below it), so it is brought into view
  // again whenever the turns change size, until the person scrolls or presses something there, or a newer turn comes
  // below it. `after` runs once, when the turn is first found (`late`: not in the first frame).
  const settle = useCallback((find: () => HTMLElement | null, after?: (el: HTMLElement, late: boolean) => void, follow = false) => {
    const box = scroller.current;
    if (!box) return () => undefined;
    let mine = true;
    let found = false;
    /** Where this settle's own last scroll left the box (its scrollTop) and the turn (its top in the box). */
    let left: { scroll: number; top: number } | null = null;
    const topIn = (el: HTMLElement) => el.getBoundingClientRect().top - box.getBoundingClientRect().top;
    /**
     * Something else scrolled the box since, and the turn moved with it. A scroll that kept the turn in place (the
     * browser's scroll anchoring as earlier turns fill in) or that the box's end forced (the turns got shorter) is not.
     */
    const scrolledAway = (el: HTMLElement) => {
      if (!left || Math.abs(box.scrollTop - left.scroll) <= 2) return false;
      const moved = topIn(el) - left.top;
      const atEnd = box.scrollTop >= box.scrollHeight - box.clientHeight - 1;
      return Math.abs(moved) > 2 && !(atEnd && moved > 0);
    };
    const go = (late: boolean) => {
      const el = find();
      if (!el) return;
      if (mine && scrolledAway(el)) stop();
      if (mine) { el.scrollIntoView({ block: "start" }); left = { scroll: box.scrollTop, top: topIn(el) }; }
      if (!found) { found = true; after?.(el, late); }
    };
    const stop = () => { mine = false; ro?.disconnect(); };
    const ro = follow && list.current && typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => {
      if (found && find()?.nextElementSibling) { ro?.disconnect(); return; }
      go(true);
    }) : null;
    const taken = ["wheel", "touchmove", "pointerdown", "keydown"] as const;
    const r = requestAnimationFrame(() => {
      go(false);
      for (const ev of taken) box.addEventListener(ev, stop, { once: true, passive: true });
      if (ro && list.current) ro.observe(list.current);
    });
    const t = [setTimeout(() => go(true), 250), setTimeout(() => go(true), 700)];
    return () => { cancelAnimationFrame(r); t.forEach(clearTimeout); ro?.disconnect(); for (const ev of taken) box.removeEventListener(ev, stop); };
  }, []);
  const lastKey = turns.at(-1)?.key;
  useEffect(() => {
    if (!lastKey) return;
    return settle(() => scroller.current?.querySelector<HTMLElement>(`[data-turn="${CSS.escape(lastKey)}"]`) ?? null);
  }, [lastKey, settle]);
  // Each request is acted on once: a later mount (the toggle, crossing 1280 px) or a visit to the Agent page never
  // scrolls back to an old turn or moves focus to it. A request that arrives with an automatic open is acted on by the
  // panel that mounts in the same render. The turn is followed as it grows (settle's `follow`); focus moves to it when
  // it is found later (its conversation brought back) only if focus is not somewhere else by then.
  useEffect(() => {
    const f = focusToPlay(agent.focusTurn, agent.usedFocus);
    if (!f) return;
    const used = requestAnimationFrame(() => agent.markFocusUsed(f.n));
    const stop = settle(() => scroller.current?.querySelector<HTMLElement>(`[data-turn-run~="${CSS.escape(f.runId)}"]`) ?? null,
      (el, late) => {
        const a = document.activeElement;
        if (f.focus && (!late || !a || a === document.body)) el.querySelector<HTMLElement>("[data-turn-heading]")?.focus({ preventScroll: true });
      }, true);
    return () => { cancelAnimationFrame(used); stop(); };
  }, [agent.focusTurn, settle]); // eslint-disable-line react-hooks/exhaustive-deps

  // The log announces each finished answer once (ANNOUNCED outlives a remount: opening the panel, crossing 1280 px),
  // and only when it is news: one this mount saw working, or a turn of this session; a turn rebuilt from the runs list
  // after a reload is not read out. A short answer asked at the pointer is the card's to announce, so a pointer turn
  // waits for its shape; with voice out on, answers are spoken instead.
  const sawWorking = useRef(new Map<string, boolean>());
  const announced = useRef(ANNOUNCED);
  const onReport = useCallback((r: TurnReport) => {
    // The first status the run had here (before its first frame a feed reports no status, which says nothing).
    if (r.status && !sawWorking.current.has(r.runId)) sawWorking.current.set(r.runId, r.working);
    setReports((m) => (m[r.runId]?.status === r.status && m[r.runId]?.lead === r.lead ? m : { ...m, [r.runId]: r }));
  }, []);
  useEffect(() => {
    const lines: string[] = [];
    for (const [runId, r] of Object.entries(reports)) {
      if (announced.current.has(runId) || r.working) continue;
      const item = agent.thread.find((m) => m.runId === runId);
      if (item?.source === "cursor" && !item.task && (item.shape === "pending" || !item.shape)) continue;
      const line = logLine({ sawWorking: sawWorking.current.get(runId) === true, rebuilt: item ? !!item.rebuilt : true, working: r.working, lead: r.lead, source: item?.source, shape: item?.shape, voiceOn });
      announced.current.add(runId);
      if (line) lines.push(line);
    }
    if (lines.length) setSaid((s) => [...s, ...lines.filter((l) => !s.includes(l))].slice(-5));
  }, [reports, agent.thread, voiceOn]);

  // ---- the composer and its microphone ---------------------------------------------------------------------------
  const listening = useRef<Listening | null>(null);
  const typed = useRef(false);
  /** The person ended the turn (Send, Enter, the mic again): only then are the words sent. A pause never sends. */
  const asked = useRef(false);
  /** Words kept when listening stopped on its own: sent as they are, they are still a spoken question. */
  const keptSpoken = useRef<string | null>(null);
  const [voice, setVoice] = useState<"idle" | "listening" | "transcribing">("idle");
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  /** The live words' tentative tail, and whether the person clicked or typed in them (then they stay for Enter). */
  const [tail, setTail] = useState("");
  const [edited, setEdited] = useState(false);
  const [level, setLevel] = useState<number | null>(null);
  /** The follow-up window is open and has heard nothing yet (Keep listening after a spoken answer). */
  const [following, setFollowing] = useState(false);
  const micMode = useVoiceInMode();
  const micTitle = useMicTitle(C.panelMic, micMode);
  useEffect(() => () => { listening.current?.cancel(); listening.current = null; }, []);
  // A "Viewing as" switch: what this panel kept of the previous person's conversation (its log lines, its reports, a
  // draft, the microphone) goes with it.
  const principal = usePrincipal();
  const principalSeen = useRef(getPrincipal());
  useEffect(() => {
    const who = getPrincipal();
    if (principalSeen.current === who) return;
    principalSeen.current = who;
    listening.current?.cancel(); listening.current = null;
    setSaid([]); setReports({}); setText(""); setTail(""); setVoice("idle");
    sawWorking.current.clear();
  }, [principal]);
  /** Escape while the mic listens: listening is cancelled and its words dropped (the hint line says so). */
  const cancelListening = () => { listening.current?.cancel(); listening.current = null; typed.current = false; setEdited(false); setText(""); setTail(""); setLevel(null); setVoice("idle"); setFollowing(false); };
  // Escape cancels listening wherever focus is: on the mic or Send (the composer's own keys), or on the page body (a
  // browser that leaves focus there after the mic is pressed). The overlay's own Escape then leaves it open.
  const onListeningKey = (e: React.KeyboardEvent) => {
    if (e.key !== "Escape" || e.nativeEvent.isComposing || !listening.current) return;
    e.preventDefault(); e.stopPropagation(); cancelListening();
  };
  useEffect(() => {
    if (voice === "idle") return;
    const on = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || !listening.current) return;
      const a = document.activeElement;
      if (a && a !== document.body && !a.closest("[data-agent-panel]")) return;
      e.preventDefault(); cancelListening();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [voice]); // eslint-disable-line react-hooks/exhaustive-deps

  /** The panel's Stop: the last turn's run is cancelled; when the cancel does not go through, the panel says so. */
  const [stopFailed, setStopFailed] = useState(false);
  const stopLast = (runId: string) => {
    setStopFailed(false);
    void client.post("/v1/agent/runs/:id/cancel", { params: { id: runId } }).catch(() => setStopFailed(true));
  };

  function send(prompt?: string, spoken = false) {
    const t = (prompt ?? text).trim();
    if (!t) return;
    // Kept spoken words, sent unchanged, are still spoken (a spoken decision is refused in code either way).
    if (prompt === undefined && keptSpoken.current !== null && t === keptSpoken.current) spoken = true;
    keptSpoken.current = null;
    if (lastWorking && prompt === undefined) return;
    setText("");
    // What the last voice turn left under the composer (its edit hint, a note) is not about this message.
    setEdited(false);
    setVoiceNote(null);
    setStopFailed(false);
    void assist.ask(t, { source: "panel", spoken });
  }
  /**
   * `window`: the follow-up window after a spoken answer the panel holds (Keep listening after a spoken answer, asked
   * for by the cursor: useFollowWindow). Only live words can tell that anyone spoke, so it opens only for them; silence
   * for its 8 s closes it without a word, and once the person speaks it is the mic's turn as any other.
   */
  const startListening = (opts: { window?: boolean } = {}) => {
    // A typed draft is kept: the live words go after it, and the end of the turn leaves the whole for Enter.
    const draft = draftTurn(text);
    // Capture is closed while Weft speaks (its own voice would be heard and sent as the next question).
    assist.stopSpeech();
    setVoiceNote(null);
    typed.current = false;
    setEdited(false);
    setTail("");
    listening.current?.cancel();
    let me: Listening | null = null;
    const mine = () => listening.current === me;
    let heard = !opts.window;
    const spoke = () => { if (heard) return; heard = true; setFollowing(false); };
    const timer = opts.window ? setTimeout(() => {
      if (!mine() || heard) return;
      me?.cancel(); listening.current = null; setVoice("idle"); setFollowing(false);
    }, KEEP_LISTENING_MS) : null;
    setFollowing(!!opts.window);
    me = listen({
      onPartial: (t, tl) => { if (!mine()) return; if (t) spoke(); if (!typed.current) { setText(draft.text(t)); setTail(tl ?? ""); } },
      onSpeech: () => { if (mine()) spoke(); },
      onLevel: (l) => { if (mine()) setLevel(l); },
      // The person's end of the turn sends, unless they clicked into or typed in the words: then they stay for Enter.
      onFinal: (t) => {
        if (timer) clearTimeout(timer);
        if (!mine()) return;
        listening.current = null; setTail(""); setFollowing(false);
        if (typed.current) { setText((cur) => cur || draft.text(t)); return; }
        // Listening that ended on its own (a minute of quiet, the longest turn) keeps the words for Enter.
        if (!asked.current) { setText(draft.text(t)); setEdited(true); typed.current = true; keptSpoken.current = draft.holds ? null : draft.text(t).trim(); setVoiceNote(AGENT_MODE_COPY.quietStopped); return; }
        asked.current = false;
        // "Stop", "cancel", "never mind": the Stop path while the last turn works (not a task, which has its own Stop
        // task); otherwise the words are dropped. Never sent, and never a cancel of a turn that is over or waits.
        const s = stopRef.current;
        const plan = spokenStopPlan({ text: t, working: s.lastWorking, task: s.task });
        if (plan) { setText(draft.text("")); if (plan === "stop" && s.lastRun) stopLast(s.lastRun); return; }
        // Added to a typed draft: the words join it, and the whole is sent with Enter.
        if (draft.holds) { setText(draft.text(t)); setEdited(true); return; }
        if (lastWorkingRef.current) { setText(t); return; }
        setText(""); void assist.ask(t, { source: "panel", spoken: true });
      },
      // A window that heard nothing closes without a word.
      onError: (m) => { if (timer) clearTimeout(timer); if (!mine()) return; listening.current = null; setVoice("idle"); setTail(""); setFollowing(false); if (!opts.window) setVoiceNote(m); },
      onState: (s) => { if (!mine()) return; setVoice(s); if (s !== "listening") setLevel(null); },
    }, opts.window ? browserVoiceInMode() : undefined, opts.window ? { ...FOLLOW_WINDOW_LISTEN, pauseEnds: false, quietStopMs: UNTIL_SENT_LISTEN.quietStopMs } : UNTIL_SENT_LISTEN);
    asked.current = false;
    listening.current = me;
  };
  useFollowWindow(() => { if (!listening.current && followWindowListens(browserVoiceInMode())) startListening({ window: true }); });
  /** The person ends the turn and sends what was heard. */
  const sendHeard = () => { if (!listening.current) return; typed.current = false; asked.current = true; listening.current.stop(); };
  /** A click or a key in the live words: the end of the turn no longer sends them, and they can be edited. */
  const editLive = () => { if (!listening.current || typed.current) return; typed.current = true; setEdited(true); setTail(""); listening.current.stop(); };

  const newConversation = () => { listening.current?.cancel(); listening.current = null; setText(""); setTail(""); setReports({}); agent.newConversation(); requestAnimationFrame(() => field.current?.focus()); };
  const stoppable = lastWorking && !!lastRun && !lastItem?.task && voice !== "listening";
  // Expand opens the same conversation on the Agent page, which offers Back to this page (?from=; browser Back works too).
  // The expand opens the page on the conversation when it has turns of its own; a panel that shows only a watched run
  // (no thread: a background run, a run started from a page) opens that run, since its fresh thread has no runs yet
  // and would read "Conversation not found".
  const threaded = agent.thread.some((m) => (m.kind === "user" || m.kind === "run") && !!m.threadId);
  const watchedRun = [...agent.thread].reverse().find((m) => m.kind === "run" && !m.threadId && !!m.runId)?.runId ?? null;
  const pageHref = threaded && agent.activeThreadId ? selectionHref("/app/agent", { kind: "thread", threadId: agent.activeThreadId }, { [AGENT_PAGE_FROM]: pathname })
    : watchedRun ? selectionHref("/app/agent", { kind: "run", runId: watchedRun }, { [AGENT_PAGE_FROM]: pathname })
    : null;

  return (
    <aside id={id} aria-label="Agent" data-agent-panel="" data-listening={voice !== "idle" ? "" : undefined} data-tour="agent-panel" onKeyDown={onListeningKey} className={cn("flex h-full min-h-0 flex-col border-l border-[var(--app-border)] bg-[var(--app-sidebar-bg)]", className)}>
      {/* The top bar is --tb-h tall with its 1 px rule below it (header.tsx), so this header is --tb-h plus that rule:
          the two bottom rules then sit on the same line. */}
      <div data-agent-panel-header="" className="flex h-[calc(var(--tb-h)+1px)] shrink-0 items-center gap-2 border-b border-[var(--app-border)] px-4">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-2 leading-tight font-semibold">{C.panelTitle}</span>
          {agent.conversationTitle ? <span data-testid={CONVERSATION_TID.title} className="truncate text-1 leading-tight text-gray-10" title={agent.conversationTitle}>{agent.conversationTitle}</span> : null}
        </div>
        {pageHref && hasTurns ? (
          <Button asChild variant="ghost" size="icon">
            <Link href={pageHref} data-testid={CONVERSATION_TID.openPage} aria-label={C.openPage} title={C.openPage}><Maximize2 strokeWidth={1.5} /></Link>
          </Button>
        ) : null}
        <Button variant="ghost" size="icon" onClick={newConversation} aria-label={C.newConversation} title={C.newConversation} data-testid={CONVERSATION_TID.newConversation}><Plus strokeWidth={1.5} /></Button>
        {/* Docked, the top bar's agent toggle closes the panel; the X shows only when the panel overlays the page. */}
        {overlay ? <Button variant="ghost" size="icon" onClick={() => agent.setOpen(false)} aria-label={phone ? C.backToPage : C.closePanel}><X strokeWidth={1.5} /></Button> : null}
      </div>
      {agent.background.length ? (
        <div data-testid={CONVERSATION_TID.background} className="shrink-0 border-b border-[var(--app-border)] px-4 py-2">
          <div className="flex items-center gap-2">
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="text-1 font-medium text-gray-11">{C.background(agent.background.length)}</span>
              <span className="text-0 text-gray-10">{C.backgroundSub}</span>
            </div>
            <button type="button" data-testid={CONVERSATION_TID.backgroundToggle} aria-expanded={showBackground} onClick={() => setShowBackground((v) => !v)} className="inline-flex h-7 items-center rounded-md px-2 text-1 text-gray-11 shadow-[var(--shadow-border)] hover:bg-gray-2">{showBackground ? C.backgroundHide : C.backgroundShow}</button>
          </div>
          {showBackground ? (
            <div className="mt-2 flex max-h-72 flex-col gap-3 overflow-y-auto">
              {agent.background.map((m) => <RunFeed key={m.id} runId={m.runId!} label={m.label} background ownTask={m.task} latest={false} />)}
            </div>
          ) : null}
        </div>
      ) : null}
      <div ref={scroller} className="relative min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {agent.note ? <Marker role="status" className="mb-3"><MarkerContent>{agent.note}</MarkerContent></Marker> : null}
        {!hasTurns ? (
          <div className="flex flex-col gap-2 text-2 text-gray-11">
            <p>{C.emptyBody}</p>
            <PanelStart pathname={pathname} onAsk={(p) => send(p)} onOpen={(runId, label, threadId) => (threadId ? agent.adoptThread(threadId) : agent.watch(runId, label))} />
          </div>
        ) : null}
        <div ref={list} className="flex flex-col gap-6">
          {turns.map((t) => (
            <article key={t.key} data-turn={t.key} data-turn-run={t.items.map((i) => i.runId).filter(Boolean).join(" ")} className="flex scroll-mt-4 flex-col gap-2.5">
              {t.user ? <QuestionBubble text={t.user.text ?? ""} spoken={t.user.spoken} pointer={t.user.source === "cursor" ? askedMeta(t.user.source, t.user.page) : null} /> : null}
              {t.items.map((m) =>
                m.kind === "error" ? (
                  <TurnNote key={m.id} kind="error" text={m.text ?? ""} title={m.detail} icon={<CircleAlert />} retryTestId={CONVERSATION_TID.retry} onRetry={m.retry ? () => void assist.ask(m.retry!, { source: "panel" }) : null} />
                ) : m.kind === "run" && m.runId ? (
                  <RunFeed key={m.id} runId={m.runId} label={m.label} background={m.background} ownTask={m.task} woken={m.woken} latest={m.runId === lastRun} onReport={onReport} question={t.user?.text}
                    onRetry={lastWorking && m.runId !== lastRun ? null : undefined} quietFooter={m.runId !== lastRun} />
                ) : m.kind === "pick" && m.chips?.length ? (
                  <div key={m.id} data-testid={CONVERSATION_TID.pick} className="flex flex-col gap-1.5">
                    <span className="text-1 text-gray-10">{ASSIST_COPY.choose}</span>
                    {/* A note the chip leaves (its record is not on the page) is written under this row. */}
                    <TurnActions label={ASSIST_COPY.choose} actions={m.chips.map((c) => ({ key: c.id, label: chipText(c, pathname, chipLabel), testId: ASSIST_TID.chip, attrs: { "data-entity": c.id }, onClick: () => assist.playChip(c, pickNotes(m.id)) }))} />
                    <TurnNotes noteKey={pickNotes(m.id)} />
                  </div>
                ) : null,
              )}
            </article>
          ))}
        </div>
      </div>
      {/* Finished answers only, once each: the panel's log a screen reader follows. */}
      <div role="log" aria-live="polite" className="sr-only" data-testid={CONVERSATION_TID.log}>{said.map((l, i) => <p key={`${i}:${l}`}>{l}</p>)}</div>
      <div className="shrink-0 p-3">
        <ComposerShell
          tour="agent-composer"
          top={voice === "listening" ? (
            <span className="flex items-center gap-1.5 text-1 text-gray-11">
              <span className="size-2 rounded-full bg-red-9 motion-safe:animate-pulse" aria-hidden />
              <LevelMeter level={level} />
              <span>{following ? C.followWindow : edited ? C.editHint : listenCopy(micMode).hint}</span>
            </span>
          ) : null}
          field={(
            <>
              <InputGroupTextarea
                ref={field}
                data-testid={TID.agentComposer}
                value={text}
                aria-live="off"
                onPointerDown={editLive}
                onChange={(e) => { if (listening.current) editLive(); setVoiceNote(null); setText(e.target.value); }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  // Escape while listening is the aside's (onListeningKey): it cancels listening from the mic and Send too.
                  if (e.key !== "Enter" || e.shiftKey) return;
                  e.preventDefault();
                  // Enter while listening sends now (the words so far end the turn).
                  if (listening.current) { sendHeard(); return; }
                  send();
                }}
                rows={2}
                placeholder={voice === "listening" ? listenCopy(micMode).placeholder : hasTurns ? C.followUp : C.placeholder}
                aria-label={C.message}
                className={cn("block max-h-48 min-h-14 w-full overflow-y-auto px-3 pt-2.5 pb-1 text-2 leading-5 placeholder:text-gray-9", liveFieldClass(voice === "listening" && !edited, text))}
              />
              <LiveWords live={voice === "listening" && !edited} text={text} tail={tail} field={field} className="px-3 pt-2.5 pb-1 text-2 leading-5" />
            </>
          )}
          start={micMode !== "none" ? (
            <InputGroupButton data-testid={CONVERSATION_TID.mic} data-tour="agent-mic" data-mode={micMode} aria-label={C.panelMic} aria-pressed={voice === "listening"} title={micTitle} size="icon-sm"
              onClick={() => (listening.current ? sendHeard() : startListening())}
              className={cn("rounded-full text-gray-11", voice === "listening" && "bg-red-3 text-red-11 hover:bg-red-3")}>
              {voice === "listening" ? <Square className="size-3" /> : <Mic className="size-3.5" />}
            </InputGroupButton>
          ) : null}
          /* Send becomes Stop while the last turn works (a task has its own Stop task in its row). While the mic
             listens, Send ends the turn now (a recorded clip has no pause to end it). */
          end={<SendStopButton stop={stoppable} onStop={() => stopLast(lastRun!)} sendTestId={TID.agentSend} stopTestId={CONVERSATION_TID.stopTurn} sendLabel={C.send}
            onSend={() => { if (listening.current) { sendHeard(); return; } send(); }}
            disabled={!text.trim() && voice !== "listening"} waiting={lastWorking && voice !== "listening"} waitTitle={C.sendWait} />}
          notes={(
            <>
              {edited && voice !== "listening" && text ? <p className="px-1 text-1 text-gray-10">{C.editHint}</p> : null}
              {voice !== "idle" ? <CaptionsLine mode={micMode} /> : null}
              {voiceNote ? <p role="status" data-testid={CONVERSATION_TID.voiceNote} className="px-1 text-1 text-gray-11">{voiceNote}</p> : null}
              {stopFailed ? <p role="alert" data-testid={ASSIST_TID.stopFailed} className="text-1 text-red-11">{ASSIST_COPY.stopFailed}</p> : null}
            </>
          )}
        />
      </div>
    </aside>
  );
}
