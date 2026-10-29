"use client";
// The agent panel's state and the one conversation the cursor and the docked panel share (the conversation spec 1.1):
// the active thread (activeThreadId, its title and when its last turn was), the thread the panel shows (turns from the
// pointer and from the panel alike, rebuilt from GET /v1/agent/runs?thread_id= on a reload), the runs that started on
// their own (kept apart, under "Background (N)"), and the task dot on the header's panel toggle. An automatic open
// (a long answer) never writes the weft.agentOpen preference; only the person's own toggle does. The conversation is
// one person's: a "Viewing as" switch ends it (the panel, the background row, the dot and the stored entry are that
// person's own from then on), and the stored conversation is kept per person.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { client, getPrincipal, startPoller, usePrincipal } from "@/lib/api/hooks";
import { noteRunStatus, watchRun } from "@/lib/api/sse";
import { HOSTED } from "@/lib/hosted/flags";
import { ownActiveTasks, recentAgentRuns, routineIdOf } from "./agent/follow";
import { newThreadId } from "./agent-page/threads";
import { conversationTitleOf, readConversation, resolveRunAlias, taskDotOf, touchConversation, turnsFromRows, writeConversation, type TaskDot } from "../assist/conversation-core";
import { CONVERSATION_COPY } from "../assist/copy";
import type { ConversationRunRow } from "../../../../../packages/contracts/src/ext/agent-page";
import type { ClosingChip } from "../../../../../packages/contracts/src/ext/assist";

/**
 * A turn of the conversation. `background` marks a run the panel picked up on its own (no click started it): a
 * routine run, or (`task`) one of the person's own narrated tasks still going on. `source` says where a question was
 * asked (the pointer or the panel), `spoken` whether it was said, `route` and `page` where; `shape` is where its
 * answer went once known.
 */
export interface ThreadItem {
  id: string; kind: "user" | "run" | "error" | "pick"; text?: string; runId?: string; label?: string; background?: boolean; task?: boolean;
  threadId?: string | null; source?: "cursor" | "panel" | "background"; spoken?: boolean; route?: string | null; page?: string | null; shape?: "pending" | "short" | "long";
  /** An error turn: the question to send again with Retry, in the same thread. */
  retry?: string;
  /** An error turn: the error's own tag and message, for the row's tooltip (its words are the spec's line). */
  detail?: string;
  /** A task that a decision woke ("Your decision is in. The task continued."), shown as its own quiet line. */
  woken?: boolean;
  /** "Show me that" asked in the panel with several chips from the previous turn: "Pick one:". */
  chips?: ClosingChip[];
  /** Rebuilt from the runs list (a reload, an adopted thread): an earlier turn, not news to announce. */
  rebuilt?: boolean;
}

export interface TurnStart { text: string; threadId: string; source: "cursor" | "panel"; spoken?: boolean; route?: string | null; page?: string | null }
/** A request that the panel bring a turn into view (and, with `focus`, move focus to its heading). */
export interface FocusRequest { runId: string; focus: boolean; n: number }

interface AgentCtx {
  open: boolean;
  /** `auto`: opened to hold a long answer; the person's preference (weft.agentOpen) is not written for it. */
  setOpen: (v: boolean | ((x: boolean) => boolean), opts?: { auto?: boolean }) => void;
  /** Whether the panel is open because an answer opened it (not the person). */
  autoOpen: boolean;
  thread: ThreadItem[];
  push: (item: Omit<ThreadItem, "id">) => void;
  /** Show a run started elsewhere (Run review now, Deliver notice) in the panel and open it. */
  watch: (runId: string, label: string) => void;
  /** Starts a new conversation (the sidebar's New agent thread, the panel's +). */
  clear: () => void;
  activeThreadId: string | null;
  conversationTitle: string;
  lastTurnAt: number | null;
  /** Mints a new thread and clears the visible conversation; returns the new id. `note`: shown once above it (a refused thread). */
  newConversation: (opts?: { note?: string }) => string;
  /** Makes a thread the active conversation (the Agent page's selection, a recent answer) and rebuilds it. */
  adoptThread: (id: string, title?: string) => void;
  /** A question joins the conversation (from the pointer or the panel): its user turn, the title, the time. */
  beginTurn: (t: TurnStart) => void;
  /** The run that answers the last question joins the thread (`label`: a task's row title, the question). */
  addRun: (runId: string, opts?: { task?: boolean; source?: "cursor" | "panel"; threadId?: string | null; label?: string }) => void;
  /** A handoff: the assist run's place in the thread is taken by the chat run it handed to. */
  replaceRun: (from: string, to: string, opts?: { task?: boolean; label?: string }) => void;
  /** The run that holds a turn now: after a handoff, the chat run the assist run handed to (the tour follows it). */
  resolveRun: (runId: string) => string;
  setShape: (runId: string, shape: "short" | "long") => void;
  pushError: (text: string, retry?: string, detail?: string) => void;
  /** Runs that started on their own, kept out of the conversation. */
  background: ThreadItem[];
  focusTurn: FocusRequest | null;
  requestFocus: (runId: string, focus: boolean) => void;
  /** Focus requests already acted on: each is used once (the panel remounts, the Agent page is visited again). */
  usedFocus: ReadonlySet<number>;
  /** The panel or the Agent page acted on a focus request; no later mount acts on it again. */
  markFocusUsed: (n: number) => void;
  /** The dot on the panel toggle: the conversation's tasks, waiting on the person first. */
  taskDot: TaskDot | null;
  /** A note the panel shows once (a refused or unloadable conversation). */
  note: string | null;
  /** The conversation's last turn is a task that ended on a question: the next message answers it. */
  replyTask: boolean;
}
const Ctx = createContext<AgentCtx | null>(null);

// While a guided tour runs (its state is in sessionStorage weft.tour.v1), the tour's scripted turns (routine runs that
// have no thread to rebuild from) ride along in the conversation's own entry, so the hop to /portal and back (which
// remounts the app shell) does not drop the notice run and the chart.
const TOUR_KEY = "weft.tour.v1";
const TOUR_ITEMS_KEY = "weft.agent.thread.v1.tour";
/** How often the panel looks for routine runs that started on their own. */
const FOLLOW_MS = 4_000;
const store = (): Storage | null => { try { return window.sessionStorage; } catch { return null; } };
const touring = () => { try { return !!store()?.getItem(TOUR_KEY); } catch { return false; } };
function loadTourItems(): ThreadItem[] {
  try {
    if (!touring()) { store()?.removeItem(TOUR_ITEMS_KEY); return []; }
    const raw = store()?.getItem(TOUR_ITEMS_KEY);
    const v = raw ? (JSON.parse(raw) as unknown) : null;
    return Array.isArray(v) ? (v as ThreadItem[]).filter((x) => x && typeof x.id === "string" && (x.kind === "user" || x.kind === "run" || x.kind === "error")) : [];
  } catch { return []; }
}
let itemN = 0;
/** Focus requests are numbered for the page's life, so a request after a "Viewing as" switch is never taken for an old one. */
let focusN = 0;
const itemId = () => `${Date.now()}-${++itemN}`;
/** A task row's title: the person's own question, short ("Weft task: <label>"). */
const questionLabel = (q: string | null | undefined): string | undefined => {
  const t = (q ?? "").replace(/\s+/g, " ").trim();
  return t ? (t.length > 80 ? `${t.slice(0, 79)}…` : t) : undefined;
};
const OVER = new Set(["done", "failed", "refused", "escalated", "expired", "cancelled"]);

export function AgentProvider({ children }: { children: ReactNode }) {
  const [open, setOpenNow] = useState(false);
  const [autoOpen, setAutoOpen] = useState(false);
  const [thread, setThread] = useState<ThreadItem[]>([]);
  const [background, setBackground] = useState<ThreadItem[]>([]);
  const [active, setActive] = useState<{ threadId: string | null; title: string; lastTurnAt: number | null }>({ threadId: null, title: "", lastTurnAt: null });
  const [focusTurn, setFocusTurn] = useState<FocusRequest | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const threadRef = useRef(thread);
  threadRef.current = thread;
  const restored = useRef(false);
  const rebuildSeq = useRef(0);
  /** Handoffs seen in this conversation: the assist run id and the chat run that took its place. */
  const aliases = useRef(new Map<string, string>());
  // The conversation's tasks (and the person's own tasks in the background), watched for the dot on the panel toggle.
  const [tasks, setTasks] = useState<Record<string, { status: string | undefined; state: string | null }>>({});
  const [seenDone, setSeenDone] = useState<ReadonlySet<string>>(new Set());
  // The hook re-renders on a switch; the person is read from the module (getPrincipal), which is right from the first
  // render on, so hydration (the server's default person first) never reads as a switch.
  const principal = usePrincipal();
  const principalSeen = useRef<string | null>(null);

  const openRef = useRef(open);
  openRef.current = open;
  const setOpen = useCallback((v: boolean | ((x: boolean) => boolean), opts: { auto?: boolean } = {}) => {
    const next = typeof v === "function" ? v(openRef.current) : v;
    openRef.current = next;
    setOpenNow(next);
    // Only an answer's own open is automatic; any other change (the person's toggle, the shell) is not.
    setAutoOpen(next && opts.auto === true);
  }, []);

  const persist = useCallback((a: { threadId: string | null; title: string; lastTurnAt: number | null }) => {
    writeConversation(store, a.threadId ? { threadId: a.threadId, title: a.title, lastTurnAt: a.lastTurnAt } : null, getPrincipal());
  }, []);
  const setActiveNow = useCallback((a: { threadId: string | null; title: string; lastTurnAt: number | null }) => { activeRef.current = a; setActive(a); persist(a); }, [persist]);

  /**
   * The thread's turns from the runs list (the viewer's own; another person's thread answers 404). `restoring`: the
   * stored conversation on a load. One the person archived since (on the Agent page) is not brought back as the live
   * one: archive removes it from the conversations, so a new conversation starts instead.
   */
  const rebuild = useCallback(async (threadId: string, opts: { restoring?: boolean } = {}) => {
    const n = ++rebuildSeq.current;
    try {
      const page = (await client.get("/v1/agent/runs", { query: { thread_id: threadId, limit: 100 } })) as { data?: ConversationRunRow[] };
      if (n !== rebuildSeq.current || activeRef.current.threadId !== threadId) return;
      if (opts.restoring && (page.data ?? []).some((r) => !!(r as { thread?: { archivedAt?: string | null } | null }).thread?.archivedAt)) {
        setThread([]);
        setActiveNow({ threadId: newThreadId(), title: "", lastTurnAt: null });
        return;
      }
      const items: ThreadItem[] = [];
      for (const t of turnsFromRows(page.data ?? [])) {
        if (t.question) items.push({ id: itemId(), kind: "user", text: t.question, threadId, source: t.source ?? undefined, spoken: t.spoken, route: t.route, page: t.page, rebuilt: true });
        items.push({ id: itemId(), kind: "run", runId: t.runId, threadId, task: t.task || undefined, source: t.source ?? undefined, rebuilt: true });
      }
      // Turns asked while the list was on its way stay after the rebuilt ones.
      setThread((cur) => [...items, ...cur.filter((x) => !x.runId || !items.some((i) => i.runId === x.runId)).filter((x) => x.kind !== "user" || !items.some((i) => i.kind === "user" && i.text === x.text && x.threadId === threadId))]);
      // The thread's stored title (the agent's after its first answer, or the person's rename) wins over the question.
      const stored = (page.data ?? []).map((r) => (r as { thread?: { title?: string | null } | null }).thread?.title).find((t): t is string => !!t);
      if (stored && activeRef.current.title !== conversationTitleOf(stored)) setActiveNow({ ...activeRef.current, title: conversationTitleOf(stored) });
      else if (!activeRef.current.title) {
        const first = items.find((i) => i.kind === "user")?.text;
        if (first) setActiveNow({ ...activeRef.current, title: conversationTitleOf(first) });
      }
    } catch (e) {
      if (n !== rebuildSeq.current) return;
      const status = (e as { status?: number } | null)?.status;
      if (status === 404 || status === 403) {
        setNote(CONVERSATION_COPY.threadRefused);
        setThread([]);
        setActiveNow({ threadId: newThreadId(), title: "", lastTurnAt: null });
      } else setNote(CONVERSATION_COPY.rebuildFailed);
    }
  }, [setActiveNow]);

  // On mount, and again on every "Viewing as" switch: the person's own stored conversation (rebuilt from the runs
  // list), else, after a switch, a new one. Nothing of the previous person's stays: their turns, the background row,
  // the task dot, the handoffs seen, a note.
  useEffect(() => {
    const who = getPrincipal();
    if (principalSeen.current === who) return;
    const first = principalSeen.current === null;
    principalSeen.current = who;
    restored.current = true;
    rebuildSeq.current++;
    aliases.current.clear();
    if (!first) { setThread([]); setBackground([]); setNote(null); setTasks({}); setSeenDone(new Set()); setFocusTurn(null); }
    const tour = first ? loadTourItems() : [];
    const c = readConversation(store, who);
    if (c) { const a = { threadId: c.threadId, title: c.title, lastTurnAt: c.lastTurnAt }; activeRef.current = a; setActive(a); }
    else if (!first) setActiveNow({ threadId: newThreadId(), title: "", lastTurnAt: null });
    if (tour.length) setThread(tour);
    else if (c) void rebuild(c.threadId, { restoring: true });
  }, [principal, rebuild, setActiveNow]);
  useEffect(() => {
    if (!restored.current) return;
    try { if (touring() && thread.length) store()?.setItem(TOUR_ITEMS_KEY, JSON.stringify(thread.slice(-20))); else store()?.removeItem(TOUR_ITEMS_KEY); } catch { /* storage blocked */ }
  }, [thread]);

  const push = useCallback((item: Omit<ThreadItem, "id">) => setThread((t) => [...t, { ...item, id: itemId() }]), []);
  const watch = useCallback((runId: string, label: string) => {
    // A run the follower already added keeps its place and takes the label of the click that started it.
    setBackground((b) => b.filter((x) => x.runId !== runId));
    setThread((t) => (t.some((x) => x.runId === runId) ? t.map((x) => (x.runId === runId ? { ...x, label, background: false } : x)) : [...t, { id: itemId(), kind: "run", runId, label }]));
    setOpen(true);
  }, [setOpen]);

  const newConversation = useCallback((opts: { note?: string } = {}) => {
    const id = newThreadId();
    rebuildSeq.current++;
    aliases.current.clear();
    setThread([]);
    setNote(opts.note ?? null);
    setActiveNow({ threadId: id, title: "", lastTurnAt: null });
    return id;
  }, [setActiveNow]);
  const clear = useCallback(() => { newConversation(); }, [newConversation]);
  const adoptThread = useCallback((id: string, title?: string) => {
    if (activeRef.current.threadId === id) {
      // The Agent page passes the title it shows (a rename included), so the panel's header follows it.
      if (title && activeRef.current.title !== conversationTitleOf(title)) setActiveNow({ ...activeRef.current, title: conversationTitleOf(title) });
      return;
    }
    setThread([]);
    setNote(null);
    // Viewing a conversation is not a turn in it: the 10 minute window at the pointer opens only with a question or a
    // run of it that settles, never because the Agent page or a recent answer showed an old one.
    setActiveNow({ threadId: id, title: title ? conversationTitleOf(title) : "", lastTurnAt: null });
    void rebuild(id);
  }, [rebuild, setActiveNow]);

  const beginTurn = useCallback((t: TurnStart) => {
    const a = activeRef.current;
    if (a.threadId !== t.threadId) {
      // A question in another thread (a fresh one minted at the pointer, the Agent page's selection) makes it the
      // conversation: the panel then shows that thread.
      rebuildSeq.current++;
      setThread([]);
      setNote(null);
      setActiveNow({ threadId: t.threadId, title: conversationTitleOf(t.text), lastTurnAt: Date.now() });
    } else setActiveNow({ ...a, title: a.title || conversationTitleOf(t.text), lastTurnAt: Date.now() });
    setThread((cur) => [...cur, { id: itemId(), kind: "user", text: t.text, threadId: t.threadId, source: t.source, spoken: !!t.spoken, route: t.route ?? null, page: t.page ?? null }]);
  }, [setActiveNow]);
  const addRun = useCallback((runId: string, opts: { task?: boolean; source?: "cursor" | "panel"; threadId?: string | null; label?: string } = {}) => {
    // The API just accepted it: queued, so its turn reads as working (Send is Stop) before its watch reads the row.
    noteRunStatus(runId, "queued");
    setBackground((b) => b.filter((x) => x.runId !== runId));
    const label = opts.task ? questionLabel(opts.label) : undefined;
    setThread((t) => (t.some((x) => x.runId === runId) ? t : [...t, { id: itemId(), kind: "run", runId, task: opts.task || undefined, source: opts.source, threadId: opts.threadId ?? activeRef.current.threadId, shape: "pending", ...(label ? { label } : {}) }]));
  }, []);
  const replaceRun = useCallback((from: string, to: string, opts: { task?: boolean; label?: string } = {}) => {
    aliases.current.set(from, to);
    setBackground((b) => b.filter((x) => x.runId !== to));
    setThread((t) => {
      // The follower can add the task before the handoff names it (it polls for the conversation's own tasks, and
      // the task exists on the server a moment before the assist run reads as handed off). The handoff's own turn
      // wins then: the cursor card follows it, so its answer is spoken and the pill settles; the follower's copy,
      // which reads as a task a decision woke, goes.
      if (t.some((x) => x.runId === to)) {
        if (!t.some((x) => x.runId === from)) return t;
        t = t.filter((x) => x.runId !== to);
      }
      // A handoff's task row is titled with the question the assist run answered (the user turn before it).
      const at = t.findIndex((x) => x.runId === from);
      const question = t.slice(0, Math.max(0, at)).reverse().find((x) => x.kind === "user")?.text;
      const label = opts.task ? questionLabel(opts.label ?? question) : undefined;
      return t.map((x) => (x.runId === from ? { ...x, runId: to, task: opts.task || x.task, shape: "long", ...(label && !x.label ? { label } : {}) } : x));
    });
  }, []);
  const resolveRun = useCallback((runId: string) => resolveRunAlias(aliases.current, runId), []);
  /** A run of the active conversation settled: the conversation was active just now (the 10 minute window counts from here). */
  const touch = useCallback((runId: string) => {
    const item = threadRef.current.find((x) => x.runId === runId && !x.background);
    if (!item) return;
    const next = touchConversation(activeRef.current, item.threadId ?? activeRef.current.threadId, Date.now());
    if (next !== activeRef.current) setActiveNow(next);
  }, [setActiveNow]);
  const setShape = useCallback((runId: string, shape: "short" | "long") => {
    touch(runId);
    setThread((t) => t.map((x) => (x.runId === runId && x.shape !== shape ? { ...x, shape } : x)));
  }, [touch]);
  const pushError = useCallback((text: string, retry?: string, detail?: string) => setThread((t) => [...t, { id: itemId(), kind: "error", text, retry, ...(detail ? { detail } : {}) }]), []);
  const requestFocus = useCallback((runId: string, focus: boolean) => setFocusTurn({ runId, focus, n: ++focusN }), []);
  const usedFocus = useRef(new Set<number>()).current;
  const markFocusUsed = useCallback((n: number) => { usedFocus.add(n); }, [usedFocus]);

  // Runs that started on their own (the clock firing a cron routine, an event such as a delivered notice or a new
  // request) collect under "Background (N)", never in the conversation, and never open a closed panel. The person's
  // own narrated tasks that go on join in place when they are this conversation's (a woken task, a task started
  // here), else they are background too. The guided tour, which scripts its own thread, is left alone.
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let seen: Set<string> | null = null;
    let ticks = 0;
    const names = new Map<string, string>();
    const nameOf = async (routineId: string): Promise<string> => {
      if (!names.size) {
        try { for (const r of (await client.get("/v1/routines")) as unknown as { id: string; name: string }[]) names.set(r.id, r.name); } catch { /* keep the id */ }
      }
      return names.get(routineId) ?? "Routine run";
    };
    const inThread = (id: string) => threadRef.current.some((x) => x.runId === id);
    const tick = async () => {
      try {
        const rows = await recentAgentRuns();
        if (seen === null) seen = new Set(rows.map((r) => r.id));
        else {
          for (const r of [...rows].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
            if (seen.has(r.id)) continue;
            seen.add(r.id);
            const routineId = routineIdOf(r);
            if (!r.routineRunId || !routineId || touring() || inThread(r.id)) continue;
            const label = await nameOf(routineId);
            if (!live) return;
            setBackground((b) => (b.some((x) => x.runId === r.id) ? b : [...b, { id: itemId(), kind: "run", runId: r.id, label, background: true, source: "background" }]));
          }
        }
      } catch { /* the list may be unavailable for this viewer */ }
      // The person's own narrated tasks (queued, running or waiting for them), on the first look and every third after it.
      try {
        if (!touring() && ticks++ % 3 === 0) {
          for (const r of await ownActiveTasks()) {
            if (!live) return;
            if (inThread(r.id)) continue;
            const mine = !!r.threadId && r.threadId === activeRef.current.threadId;
            if (mine) setThread((t) => (t.some((x) => x.runId === r.id) ? t : [...t, { id: itemId(), kind: "run", runId: r.id, task: true, threadId: r.threadId, label: questionLabel(r.question), woken: true }]));
            else setBackground((b) => (b.some((x) => x.runId === r.id) ? b : [...b, { id: itemId(), kind: "run", runId: r.id, label: taskLabel(r.question), background: true, task: true, source: "background" }]));
          }
        }
      } catch { /* the conversation list may be unavailable for this viewer */ }
      if (live && !HOSTED) timer = setTimeout(() => void tick(), FOLLOW_MS);
    };
    // Hosted: the poll scheduler runs the follower (paused while hidden, and on commits once the change feed is up).
    let busy = false;
    const poller = HOSTED ? startPoller(() => { if (busy) return; busy = true; poller?.ran(); void tick().finally(() => { busy = false; }); }, FOLLOW_MS, "/api/v1/agent/runs?limit=10") : null;
    void tick();
    return () => { live = false; if (timer) clearTimeout(timer); poller?.stop(); };
  }, [principal]);

  // The task dot: the conversation's tasks (and the person's own tasks in the background) are watched here, so the
  // toggle says how they are while the panel is closed. A finished task's dot goes once the panel has been opened. A
  // task of the conversation that changes status (it waits, wakes or ends) stamps the conversation's last turn.
  const taskIds = useMemo(() => [...new Set([...thread, ...background].filter((x) => x.task && x.runId).map((x) => x.runId!))].sort().join(","), [thread, background]);
  useEffect(() => {
    if (!taskIds) return;
    const last = new Map<string, string>();
    const stops = taskIds.split(",").map((id) => watchRun(id, (w) => {
      const status = w.run?.status;
      const state = w.task?.state ?? null;
      const key = `${status ?? ""}:${state ?? ""}`;
      // A change after the first look (it waits, wakes, ends): the conversation was active just now.
      if (status && last.has(id) && last.get(id) !== key) touch(id);
      last.set(id, key);
      setTasks((m) => (m[id]?.status === status && m[id]?.state === state ? m : { ...m, [id]: { status, state } }));
    }));
    return () => { for (const s of stops) s(); };
  }, [taskIds, touch]);
  useEffect(() => {
    if (!open) return;
    setSeenDone((s) => {
      const done = Object.entries(tasks).filter(([, v]) => v.status && OVER.has(v.status)).map(([k]) => k);
      return done.every((d) => s.has(d)) ? s : new Set([...s, ...done]);
    });
  }, [open, tasks]);
  const taskDot = useMemo(() => {
    const ids = taskIds ? taskIds.split(",") : [];
    return taskDotOf(ids.filter((id) => !seenDone.has(id)).map((id) => tasks[id] ?? { status: undefined, state: null }));
  }, [taskIds, tasks, seenDone]);

  const replyTask = useMemo(() => {
    const last = [...thread].reverse().find((x) => x.kind === "run" && !x.background);
    return !!last?.task && !!last.runId && tasks[last.runId]?.state === "needs_reply";
  }, [thread, tasks]);

  const value = useMemo<AgentCtx>(() => ({
    open, setOpen, autoOpen, thread, push, watch, clear, activeThreadId: active.threadId, conversationTitle: active.title, lastTurnAt: active.lastTurnAt,
    newConversation, adoptThread, beginTurn, addRun, replaceRun, resolveRun, setShape, pushError, background, focusTurn, requestFocus, usedFocus, markFocusUsed, taskDot, note, replyTask,
  }), [open, setOpen, autoOpen, thread, push, watch, clear, active, newConversation, adoptThread, beginTurn, addRun, replaceRun, resolveRun, setShape, pushError, background, focusTurn, requestFocus, usedFocus, markFocusUsed, taskDot, note, replyTask]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** A followed task's label: the person's own question, short. */
const taskLabel = (q: string | null): string => {
  const t = (q ?? "").replace(/\s+/g, " ").trim();
  return t ? `Task: ${t.length > 80 ? `${t.slice(0, 79)}…` : t}` : "Task";
};

export function useAgent(): AgentCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAgent outside AgentProvider");
  return v;
}
