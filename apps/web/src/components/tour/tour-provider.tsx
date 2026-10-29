"use client";
// The guided tour (owner: tour). Lives in the root layout so it survives every route change, and renders nothing
// unless a tour is active. engine.ts holds the state machine; this file runs each step: navigate, locate the target,
// ring it, then wait for Next or, on an ask step, for the agent's answer (soft and hard timeouts with fallback copy,
// counted from the question). On an ask step the person asks the agent themselves (a right-click on the ringed target,
// or the agent panel): the card offers a question to copy, and the step watches for a new run the person starts there,
// whatever they asked, then waits for what the step names: the answer, the turn in the panel, a proposal card. Under
// autoplay nobody is there to ask, so the tour types and sends the suggested question itself (at the cursor through
// the assistant's tour seam, or in the panel's composer). The tour never approves, denies or undoes anything, and never
// moves the clock. The one thing it changes is the agent setting chatCanPropose, switched on for the proposal step and
// put back at the end.
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { currentPathname, useAppPathname } from "@/lib/pathname";
import { getPrincipal, invalidate, rawFetch, setPrincipal } from "@/lib/api/hooks";
import { ApiError } from "@/lib/api/client";
import { getBridge } from "./bridge";
import { activate, agentHoldsEscape, copyText, findFirst, isTypingTarget, reducedMotion, scrollToView, sleep, typeInto, waitForAny } from "./dom";
import { clearNavigation, clearTour, hasSeen, IDLE, loadTour, markNavigation, markSeen, preflightReasons, readPreflight, reduce, resetErrorText, restorePlan, saveTour, takeOwnNavigation } from "./engine";
import {
  askedAlready, askedHere, budgetHardMs, budgetSoftMs, fill, lingerMs, resultSelectors, stepIndex, targetCandidates, TOUR_COPY, TOUR_PANEL_TOGGLE, TOUR_PERSON_HARD_MS, TOUR_PRINCIPAL, TOUR_RESET_COPY, TOUR_STEPS,
  type TourAsk, type TourMemo, type TourStep,
} from "./steps";
import { TourCard, type CardView, type StatusTone } from "./tour-card";
import { TourRing } from "./tour-ring";
import { TourResetDialog } from "./tour-reset-dialog";
import { tourAgent } from "../assist/tour-seam";
import { answerPlain } from "../app/agent/answer";
import { HOSTED } from "@/lib/hosted/flags";
import { afterHostedReset, hostedStore } from "@/lib/hosted/session";
import { hostedResetError, resetNote } from "../hosted/copy";

export interface TourApi {
  start: (opts?: { stepId?: string; autoplay?: boolean }) => void;
  openReset: () => void;
  active: boolean;
  seen: boolean;
}
const Ctx = createContext<TourApi>({ start: () => undefined, openReset: () => undefined, active: false, seen: true });
/** Safe outside the provider (unit renders): the no-op API. */
export const useTour = (): TourApi => useContext(Ctx);

const session = (): Storage | null => { try { return window.sessionStorage; } catch { return null; } };
const local = (): Storage | null => { try { return window.localStorage; } catch { return null; } };

async function apiGet<T>(path: string): Promise<T> {
  const res = await rawFetch(`/api${path}`, { headers: { accept: "application/json", "x-weft-principal": getPrincipal() } });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(res.status, json ?? { _tag: "Internal", message: res.statusText });
  return json as T;
}
async function apiPost<T>(path: string, body: unknown): Promise<T> {
  const res = await rawFetch(`/api${path}`, { method: "POST", headers: { accept: "application/json", "content-type": "application/json", "x-weft-principal": getPrincipal() }, body: JSON.stringify(body) });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(res.status, json ?? { _tag: "Internal", message: res.statusText });
  return json as T;
}

async function apiPut<T>(path: string, body: unknown): Promise<T> {
  const res = await rawFetch(`/api${path}`, { method: "PUT", headers: { accept: "application/json", "content-type": "application/json", "x-weft-principal": getPrincipal() }, body: JSON.stringify(body) });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(res.status, json ?? { _tag: "Internal", message: res.statusText });
  return json as T;
}

/** "skip": an ask step nobody has asked on yet (the primary reads Skip and moves on). */
type Mode = "next" | "skip" | "finish";
interface Ui {
  stepId: string;
  ready: boolean;
  target: HTMLElement | null;
  found: boolean;
  /** Which selector the target matched: the step's own, or one of its fallbacks (data-target-match, for the specs). */
  match: "primary" | "fallback" | null;
  secondary: Element[];
  /** The step's avoid selectors, filled from the memo: what the card keeps clear of, besides the secondary marks. */
  avoid: string[];
  status: { text: string; tone: StatusTone } | null;
  note: string | null;
  body: string | null;
  nextEnabled: boolean;
  mode: Mode;
  extra: { label: string; onClick: () => void; testid?: string }[];
  offPage: boolean;
  /** An ask step's question to copy, until the person asks; `copied` once it went to the clipboard. */
  suggest: { text: string; copied: boolean } | null;
}
const freshUi = (stepId: string): Ui => ({ stepId, ready: false, target: null, found: false, match: null, secondary: [], avoid: [], status: null, note: null, body: null, nextEnabled: false, mode: "next", extra: [], offPage: false, suggest: null });

const RUN_TERMINAL_BAD = new Set(["failed", "refused", "escalated", "expired", "cancelled"]);
const SETTLED = new Set(["done", "waiting"]);
/** A sent question shows its run in the thread within a second or two; past this, autoplay's send failed. */
const NO_RUN_MS = 8_000;
/** The panel's composer, where a panel ask step's question is typed. */
const PANEL_FIELD = '[data-tour~="agent-composer"] textarea';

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

const pathOnly = (href: string) => href.split("#")[0]!.split("?")[0]!;
const here = () => `${currentPathname()}${window.location.search}`;

export function TourProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = useAppPathname();
  const [s, dispatch] = useReducer(reduce, IDLE);
  const sRef = useRef(s);
  sRef.current = s;
  const [ui, setUiState] = useState<Ui>(() => freshUi(TOUR_STEPS[0]!.id));
  const uiRef = useRef(ui);
  uiRef.current = ui;
  const setUi = useCallback((patch: Partial<Ui>) => setUiState((u) => ({ ...u, ...patch })), []);
  const [nonce, setNonce] = useState(0);
  const [seen, setSeen] = useState(true);
  const [announce, setAnnounce] = useState("");
  const [closedNote, setClosedNote] = useState(false);
  const [reset, setReset] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const phone = useMedia("(max-width: 767px)");
  const desktopKeys = useMedia("(min-width: 768px)");
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const titleId = useId();
  const bodyId = useId();
  const hover = useRef({ pointer: false, focus: false });
  const expected = useRef<string | null>(null);
  const primaryRef = useRef<(() => void) | null>(null);
  const autoplayRef = useRef(s.autoplay);
  autoplayRef.current = s.autoplay;

  const memo = () => sRef.current.memo;
  const patchMemo = useCallback((patch: Partial<TourMemo>) => {
    sRef.current = { ...sRef.current, memo: { ...sRef.current.memo, ...patch } };
    dispatch({ type: "memo", patch });
  }, []);
  const elapsed = () => Date.now() - (sRef.current.startedAt || Date.now());
  // Focus inside the card pauses autoplay only once a person has pressed a key or a pointer: autoplay's own focus moves
  // (the title on each step, a control it clicks) read as :focus-visible in a browser nobody has touched.
  const touched = useRef(false);
  useEffect(() => {
    const on = () => { touched.current = true; };
    window.addEventListener("keydown", on, { capture: true });
    window.addEventListener("pointerdown", on, { capture: true });
    return () => { window.removeEventListener("keydown", on, { capture: true }); window.removeEventListener("pointerdown", on, { capture: true }); };
  }, []);
  const paused = () => hover.current.pointer || (hover.current.focus && touched.current) || (typeof document !== "undefined" && document.hidden);

  // ---- persistence, resume and deep links ---------------------------------------------------------------------
  const booted = useRef(false);
  const handledQuery = useRef<string | null>(null);
  useEffect(() => { if (booted.current) saveTour(session(), s); }, [s]);
  useEffect(() => { setSeen(hasSeen(local())); }, [s.status]);

  const runPreflight = useCallback(async () => {
    const facts = await readPreflight((p) => apiGet(p));
    dispatch({ type: "preflight-done", reasons: preflightReasons(facts) });
  }, []);

  const start = useCallback((opts: { stepId?: string; autoplay?: boolean } = {}) => {
    const b = getBridge();
    const deep = opts.stepId && stepIndex(opts.stepId) > 0;
    dispatch({ type: "start", at: Date.now(), prevPrincipal: getPrincipal(), prevAgentOpen: b ? b.agentOpen() : null, autoplay: opts.autoplay, stepId: opts.stepId });
    if (getPrincipal() !== TOUR_PRINCIPAL) setPrincipal(TOUR_PRINCIPAL);
    setClosedNote(false);
    if (deep) dispatch({ type: "preflight-done", reasons: [] });   // deep links (docs, screenshots, tests) skip the reset offer
    else void runPreflight();
  }, [runPreflight]);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const t = q.get("tour");
    if (t && handledQuery.current !== window.location.search) {
      handledQuery.current = window.location.search;
      const autoplay = q.get("autoplay") === "1";
      q.delete("tour"); q.delete("autoplay");
      const rest = q.toString();
      router.replace(`${window.location.pathname}${rest ? `?${rest}` : ""}${window.location.hash}`);
      start({ stepId: t === "1" ? undefined : t, autoplay });
    } else if (!booted.current) {
      const p = loadTour(session());
      if (p) dispatch({ type: "resume", persisted: p, auto: takeOwnNavigation(session(), currentPathname(), Date.now()) });
    }
    booted.current = true;
  }, [pathname, router, start]);

  // ---- exit, finish and reset ---------------------------------------------------------------------------------
  const restore = useCallback(() => {
    const st = sRef.current;
    clearTour(session());
    markSeen(local());
    setSeen(true);
    const plan = restorePlan(st, getPrincipal());
    if (plan.principal) setPrincipal(plan.principal);
    const b = getBridge();
    if (b && plan.agentOpen !== null) b.setAgentOpen(plan.agentOpen);
    tourAgent()?.leave();
    tourAgent()?.stopSpeaking();
    // The agent setting the proposal step switched on goes back to what it was.
    if (plan.canPropose !== null) void apiPut("/v1/settings/agent", { chatCanPropose: plan.canPropose }).catch(() => undefined);
  }, []);
  const exit = useCallback(() => {
    restore();
    dispatch({ type: "exit" });
    setClosedNote(true);
    setAnnounce(TOUR_COPY.closed);
  }, [restore]);
  const finish = useCallback(() => { restore(); dispatch({ type: "exit" }); setAnnounce("Tour finished"); }, [restore]);
  useEffect(() => { if (!closedNote) return; const t = setTimeout(() => setClosedNote(false), 4000); return () => clearTimeout(t); }, [closedNote]);

  const openReset = useCallback(() => { setReset({ busy: false, error: null }); dispatch({ type: "open-reset", from: "menu" }); }, []);
  const doReset = useCallback(async () => {
    setReset({ busy: true, error: null });
    try {
      await apiPost("/v1/sim/reset", { profile: "rich" });
      // Hosted: the front Worker reset this visitor's world through the Lobby and reissued the cookie with the new
      // generation; read the session again and reopen the change feed on the new world.
      if (HOSTED) await afterHostedReset();
      invalidate();
      getBridge()?.clearThread();
      setPrincipal(TOUR_PRINCIPAL);
      if (!sRef.current.prevPrincipal) sRef.current = { ...sRef.current, prevPrincipal: TOUR_PRINCIPAL };
      router.push("/app");
      setReset({ busy: false, error: null });
      dispatch({ type: "reset-done", at: Date.now() });
    } catch (e) {
      const hosted = HOSTED && e instanceof ApiError ? hostedResetError(e.status, (e.body as { code?: string }).code ?? null) : null;
      const text = hosted ?? (e instanceof ApiError ? resetErrorText(e.status, e.tag, e.message, TOUR_RESET_COPY.disabled) : resetErrorText(null, null, e instanceof Error ? e.message : String(e), TOUR_RESET_COPY.disabled));
      setReset({ busy: false, error: text });
    }
  }, [router]);

  // ---- the step runner ----------------------------------------------------------------------------------------
  const goNext = useCallback(() => {
    const st = sRef.current;
    if (st.status !== "running") return;
    if (st.stepId === TOUR_STEPS[TOUR_STEPS.length - 1]!.id) finish();
    else dispatch({ type: "next" });
  }, [finish]);

  /** Where a step goes: its path (with placeholders filled), the draft payroll, or "stay" (no navigation). */
  const resolveHref = useCallback(async (index: number): Promise<string | "stay"> => {
    let i = index;
    while (i > 0 && TOUR_STEPS[i]!.route.kind === "same") i--;
    const r = TOUR_STEPS[i]!.route;
    if (r.kind === "path") return fill(r.path, memo()) ?? "stay";
    if (r.kind === "draft") {
      if (!memo().draftId) {
        try {
          const runs = await apiGet<{ data: { id: string; status: string; periodStart: string }[] }>("/v1/payrolls?limit=100");
          const draft = runs.data.filter((x) => x.status === "draft").sort((a, b) => (a.periodStart < b.periodStart ? -1 : 1))[0];
          patchMemo({ draftId: draft?.id ?? null });
        } catch { patchMemo({ draftId: null }); }
      }
      return memo().draftId ? `/app/payroll/${memo().draftId}` : "/app/payroll";
    }
    return "stay";
  }, [patchMemo]);

  /**
   * The agent setting an ask step needs, switched on for the tour: what it was before is kept in the memo once, so
   * the end of the tour puts it back (restorePlan). A failure leaves it as it was; the step then falls back.
   */
  const ensureSetting = useCallback(async (need: TourAsk["needs"]) => {
    if (need !== "chatCanPropose") return;
    try {
      const cur = await apiGet<{ chatCanPropose?: boolean }>("/v1/settings/agent");
      if (cur.chatCanPropose === true) { if (memo().canProposeBefore === undefined) patchMemo({ canProposeBefore: true }); return; }
      if (memo().canProposeBefore === undefined) patchMemo({ canProposeBefore: false });
      await apiPut("/v1/settings/agent", { chatCanPropose: true });
    } catch { /* the step falls back if no proposal comes */ }
  }, [patchMemo]);

  /** What the voice step reads aloud: an answer from this tour (the refusal, else the first answer), in plain words. */
  const answerToRead = useCallback(async (): Promise<string> => {
    for (const id of [memo().refuseRunId, memo().cursorRunId]) {
      if (!id) continue;
      try {
        const run = await apiGet<{ summary?: string | null }>(`/v1/agent/runs/${encodeURIComponent(getBridge()?.resolve?.(id) ?? id)}`);
        const plain = run.summary ? answerPlain(run.summary).trim() : "";
        if (plain) return plain.slice(0, 400);
      } catch { /* the next one, or the sample line */ }
    }
    return TOUR_COPY.voiceSample;
  }, []);

  useEffect(() => {
    if (s.status !== "running") return;
    const index = stepIndex(s.stepId);
    const step = TOUR_STEPS[index];
    if (!step) return;
    const ctrl = new AbortController();
    const { signal } = ctrl;
    const enteredAt = Date.now();
    const motion: ScrollBehavior = reducedMotion() ? "auto" : "smooth";
    let described: { el: HTMLElement; prev: string | null } | null = null;
    setUiState(freshUi(step.id));
    primaryRef.current = null;
    hover.current = { pointer: false, focus: false };

    const ring = (el: HTMLElement | null) => {
      if (!el) return;
      if (described) described.el.setAttribute("aria-describedby", described.prev ?? "");
      described = { el, prev: el.getAttribute("aria-describedby") };
      el.setAttribute("aria-describedby", bodyId);
    };
    const statusLine = (text: string, tone: StatusTone, say?: string) => { setUi({ status: { text, tone } }); if (say) setAnnounce(say); };
    /** Autoplay for next-like steps: advance once the step's seconds have passed (minus time already spent). */
    const autoplayAfter = async (ms: number, then: () => void) => {
      let due = Date.now() + ms;
      while (!signal.aborted) {
        await sleep(200, signal);
        if (signal.aborted) return;
        if (!autoplayRef.current || paused()) { due += 200; continue; }
        if (Date.now() >= due) { then(); return; }
      }
    };
    /** Moves on only while this step is still the current one (a sleep cut short by Back must not advance). */
    const advance = () => { if (!signal.aborted) goNext(); };
    const dwell = () => Math.max(0, step.seconds * 1000 - (Date.now() - enteredAt));
    /** The agent did not get there: the step's own words, and Next. */
    const fallBack = (ask: TourAsk, status: { text: string; tone: StatusTone } | null = null) => {
      setUi({ note: ask.fallback, status, mode: "next", nextEnabled: true, suggest: null });
      setAnnounce(ask.fallback);
      primaryRef.current = advance;
      void autoplayAfter(Math.min(2_000, dwell()), advance);
    };
    /** Rings what the agent produced and keeps it on screen: a reader moves on with Next, autoplay after a while. */
    const showResult = async (el: HTMLElement, done: boolean, keep?: { key: TourAsk["memo"]; runId: string }) => {
      // After a hand-off the turn is the chat run's: later steps ring and open that one.
      if (keep && memo()[keep.key] !== keep.runId) patchMemo({ [keep.key]: keep.runId } as Partial<TourMemo>);
      await scrollToView(el, "nearest", motion);
      if (signal.aborted) return;
      ring(el);
      setUi({ target: el, found: true, match: "primary", nextEnabled: true, mode: "next", note: null, suggest: null });
      if (done) statusLine(step.ask?.doneLine ?? TOUR_COPY.agentDone, "done", "The agent answered");
      primaryRef.current = advance;
      void autoplayAfter(lingerMs(index, elapsed(), dwell(), 4_000), advance);
    };

    void (async () => {
      // 1. Route.
      const href = await resolveHref(index);
      if (signal.aborted) return;
      if (href !== "stay" && (pathOnly(href) !== currentPathname() || (href.includes("?") && here() !== href.split("#")[0]))) {
        markNavigation(session(), pathOnly(href), Date.now());
        router.push(href);
      } else if (href !== "stay" && href.includes("#") && window.location.hash !== `#${href.split("#")[1]}`) {
        window.location.hash = href.split("#")[1]!;
      }
      expected.current = href === "stay" ? currentPathname() : pathOnly(href);
      const until = Date.now() + 15_000;
      while (!signal.aborted && currentPathname() !== expected.current && Date.now() < until) await sleep(50, signal);
      if (signal.aborted) return;
      clearNavigation(session());

      // 2. The agent panel, as the step wants it (a phone keeps it closed unless the step is about it). A panel ask step
      // leaves opening it to the person; autoplay opens it for them.
      const b = getBridge();
      const personAsks = step.ask?.via === "panel" && !autoplayRef.current;
      if (step.panel === "open" && !personAsks) b?.setAgentOpen(true);
      else if (b && (step.panel === "closed" || !b.desktop())) b.setAgentOpen(false);

      // 3. The controls the step clicks first (a file in a tree).
      for (const list of step.prepare ?? []) {
        const hit = await waitForAny(list.map((x) => fill(x, memo())).filter((x): x is string => !!x), 5_000, signal);
        if (signal.aborted) return;
        if (hit) { await scrollToView(hit.el, "center", "auto"); activate(hit.el); await sleep(300, signal); }
      }

      // 4. Locate the target (5 s), then ring it. A panel ask step rings the panel's toggle while the panel is closed.
      const panelClosed = step.ask?.via === "panel" && !askedAlready(step, memo()) && !(getBridge()?.agentOpen() ?? true);
      const cands = panelClosed ? [TOUR_PANEL_TOGGLE] : targetCandidates(step, memo());
      // At most 5 s, and never longer than the step's own seconds less what routing took: then the fallback card.
      const hit = step.target ? await waitForAny(cands, Math.max(1_000, Math.min(5_000, step.seconds * 1000 - (Date.now() - enteredAt))), signal) : null;
      if (signal.aborted) return;
      if (hit) {
        await scrollToView(hit.el, step.block ?? "center", motion, "nearest", 16);
        if (signal.aborted) return;
        ring(hit.el);
      }
      const secondary: Element[] = [];
      for (const sel of step.secondary ?? []) {
        const f = fill(sel, memo());
        if (!f) continue;
        try { const el = document.querySelector(f); if (el && el !== hit?.el) secondary.push(el); } catch { /* bad selector */ }
      }
      const avoid = [...(step.avoid ?? []).map((sel) => fill(sel, memo())).filter((x): x is string => !!x), ...(step.ask?.via === "cursor" ? ['[data-tour~="assist-card"]'] : [])];
      const missing = !!step.target && !hit;
      setUi({ ready: true, target: hit?.el ?? null, found: !!hit || step.target === null, match: hit ? (hit.selector === cands[0] ? "primary" : "fallback") : null, secondary, avoid, note: missing ? TOUR_COPY.missing : panelClosed ? TOUR_COPY.openPanel : null, nextEnabled: true, mode: step.action === "finish" ? "finish" : "next" });
      setAnnounce(`Step ${index + 1} of ${TOUR_STEPS.length}: ${step.title}`);

      // 5. The step's action.
      if (step.action === "finish") {
        setUi({
          extra: [
            { label: "Replay", onClick: () => { dispatch({ type: "replay", at: Date.now() }); void runPreflight(); } },
            { label: "Reset workspace data", onClick: openReset },
          ],
        });
        primaryRef.current = finish;
        void autoplayAfter(dwell(), finish);
        return;
      }
      primaryRef.current = advance;

      if (step.readAloud) {
        // Read aloud on an answer from this tour, through voice out; never the microphone. Pressed again, it stops.
        let reading = false;
        const button = (): { label: string; onClick: () => void; testid: string } => ({
          label: reading ? TOUR_COPY.stopReading : TOUR_COPY.readAloud, testid: "tour-read-aloud",
          onClick: () => {
            const seam = tourAgent();
            if (!seam) { setUi({ note: TOUR_COPY.noVoice }); return; }
            if (reading) { seam.stopSpeaking(); reading = false; setUi({ extra: [button()] }); return; }
            reading = true;
            setUi({ extra: [button()], note: null });
            void answerToRead().then((text) => (signal.aborted ? false : seam.readAloud(text))).then((ok) => {
              if (signal.aborted) return;
              reading = false;
              setUi({ extra: [button()], ...(ok ? {} : { note: TOUR_COPY.noVoice }) });
            });
          },
        });
        setUi({ extra: [button()] });
      }

      if (step.action === "next" || missing || !step.ask) {
        void autoplayAfter(dwell(), advance);
        return;
      }

      // An ask step. Back over one shows what came of it and never asks again.
      const ask = step.ask;
      if (askedAlready(step, memo())) {
        const runId = memo()[ask.memo] ?? null;
        const tracked = runId ? getBridge()?.resolve?.(runId) ?? runId : null;
        const shown = await waitForAny(resultSelectors(ask, tracked), 3_000, signal);
        if (signal.aborted) return;
        if (shown) await showResult(shown.el, false);
        else { setUi({ note: TOUR_COPY.asked }); void autoplayAfter(dwell(), advance); }
        return;
      }
      if (ask.needs) await ensureSetting(ask.needs);
      if (signal.aborted) return;

      // The person asks, where the card says; any question on the step's surface counts. Runs already in the thread,
      // and runs asked on the other surface, never do. Skip (then Next) moves on at any time.
      const askedRuns = () => getBridge()?.asked?.() ?? [];
      const seen = new Set<string>([...(getBridge()?.runIds() ?? []), ...askedRuns().map((r) => r.runId)]);
      setUi({ mode: "skip", nextEnabled: true, suggest: { text: ask.prompt, copied: false } });
      primaryRef.current = advance;
      const sendSel = ask.via === "cursor" ? '[data-tour~="assist-send"]' : '[data-tour~="agent-send"]';
      const readyAt = Date.now();
      /** When autoplay pressed Send (0: it has not; -1: it found nowhere to ask). */
      let autoSentAt = 0;
      let autoAsking = false;
      /** Autoplay asks the suggested question itself: agent mode on the target, or the panel's composer. */
      const autoAsk = async () => {
        autoAsking = true;
        let field: HTMLTextAreaElement | null = null;
        if (ask.via === "cursor") {
          const seam = tourAgent();
          const el = uiRef.current.target ?? hit?.el ?? null;
          if (seam && el) {
            const r = el.getBoundingClientRect();
            seam.openAt({ x: Math.round(r.left + Math.min(180, r.width / 2)), y: Math.round(r.top + Math.min(20, r.height / 2)) });
            field = (await waitForAny(['[data-tour~="assist-input"]'], 3_000, signal))?.el as HTMLTextAreaElement | null;
          }
        } else {
          getBridge()?.setAgentOpen(true);
          field = (await waitForAny([PANEL_FIELD], 3_000, signal))?.el as HTMLTextAreaElement | null;
        }
        if (signal.aborted) return;
        if (!field) { autoSentAt = -1; return; }
        await typeInto(field, ask.prompt, signal);
        if (signal.aborted) return;
        const btn = findFirst([sendSel])?.el;
        if (btn) activate(btn);
        autoSentAt = Date.now();
      };
      /** A panel ask step rings the panel's toggle while the panel is closed, and its composer once it is open. */
      let panelOpen: boolean | null = ask.via === "panel" ? !panelClosed : null;
      const followPanel = () => {
        if (ask.via !== "panel") return;
        const open = getBridge()?.agentOpen() ?? true;
        if (open === panelOpen) return;
        const el = findFirst(open ? targetCandidates(step, memo()) : [TOUR_PANEL_TOGGLE])?.el ?? null;
        if (!el) return;
        panelOpen = open;
        ring(el);
        setUi({ target: el, found: true, match: "primary", note: open ? null : TOUR_COPY.openPanel });
      };

      let soft = 0;
      let hard = 0;
      let runId: string | null = null;
      let sentAt = 0;
      let softShown = false;
      /** When the turn was first seen settled without the result the step waits for (a chart or a card may land a moment later). */
      let settledAt = 0;
      /** When a hand-off step's answer was first seen on the card at the cursor instead of in the panel. */
      let cardAt = 0;
      /** The run the turn is tracked under: a hand-off moves it to the chat run, and a settled look starts over. */
      let lastTracked: string | null = null;
      /**
       * A turn counts as settled once it has looked settled for a moment under the same run: an assist run that hands
       * off reads "done" for a beat before the panel knows the chat run it handed to.
       */
      const settledFor = (ms: number) => { if (!settledAt) settledAt = Date.now(); return Date.now() - settledAt > ms; };
      /**
       * The turn settled without what the step shows (the answer stayed at the cursor, no proposal came): say so gently,
       * ring what did come, and keep watching for another question. Under autoplay, the step's fallback and Next.
       */
      const missed = (el: HTMLElement | null): boolean => {
        if (autoplayRef.current) { fallBack(ask); return true; }
        if (el) { ring(el); setUi({ target: el, found: true, match: "primary" }); }
        setUi({ note: ask.miss ?? null, status: null, suggest: { text: ask.prompt, copied: false } });
        if (ask.miss) setAnnounce(ask.miss);
        runId = null; settledAt = 0; cardAt = 0; softShown = false;
        return false;
      };
      while (!signal.aborted) {
        await sleep(150, signal);
        if (signal.aborted) return;
        if (!runId) {
          followPanel();
          if (!autoAsking && autoplayRef.current && !paused() && Date.now() - readyAt >= 1_500) void autoAsk();
          const runs = askedRuns().filter((r) => !seen.has(r.runId));
          for (const r of runs) seen.add(r.runId);
          const fresh = runs.find((r) => askedHere(ask, r.source));
          if (fresh) {
            runId = fresh.runId;
            sentAt = Date.now();
            // A person's question gets the step's soft timeout and a patient hard one; autoplay's are capped by the budget.
            soft = autoplayRef.current ? budgetSoftMs(index, elapsed()) : step.softMs ?? step.seconds * 1000;
            hard = autoplayRef.current ? budgetHardMs(index, elapsed()) : Math.max(step.hardMs ?? 0, TOUR_PERSON_HARD_MS);
            const asked = memo().asked ?? [];
            patchMemo({ [ask.memo]: fresh.runId, asked: asked.includes(step.id) ? asked : [...asked, step.id] } as Partial<TourMemo>);
            setUi({ mode: "next", nextEnabled: true, note: null, suggest: null });
            primaryRef.current = advance;
            statusLine(TOUR_COPY.agentWorking, "working");
          } else if (autoSentAt === -1 || (autoSentAt > 0 && Date.now() - autoSentAt > NO_RUN_MS)) {
            // Autoplay could not ask (no composer), or its question started no run (the request failed).
            fallBack(ask);
            return;
          }
          continue;
        }
        const waited = Date.now() - sentAt;
        // After a hand-off the assist run's place in the thread is the chat run's: the answer is in that run's turn.
        const tracked = getBridge()?.resolve?.(runId) ?? runId;
        const card = document.querySelector<HTMLElement>('[data-tour~="assist-card"]');
        const view = card?.dataset.view ?? null;
        const turnSel = `[data-tour~="agent-run"][data-run-id="${tracked}"]`;
        const turn = document.querySelector<HTMLElement>(turnSel);
        const turnStatus = turn?.dataset.terminalReason === "HANDED_OFF" ? "running" : turn?.dataset.status ?? null;
        const settled = !!turnStatus && SETTLED.has(turnStatus);
        if (tracked !== lastTracked || !settled) { lastTracked = tracked; settledAt = 0; }
        const keepRun = { key: ask.memo, runId: tracked };
        if (ask.done === "card") {
          // The answer card at the cursor, or the panel's turn when the answer was too long for the card.
          const onCard = findFirst([resultSelectors(ask, tracked)[0]!]);
          if (onCard) { await showResult(onCard.el, true, keepRun); return; }
          const inPanel = settled ? findFirst([turnSel]) : null;
          if (inPanel && settledFor(1_200)) { await showResult(inPanel.el, true, keepRun); return; }
          if (view === "failed" || view === "error" || view === "stopped") { fallBack(ask, { text: TOUR_COPY.stillWorking, tone: "muted" }); return; }
        } else if (ask.done === "panel") {
          const open = getBridge()?.agentOpen() ?? false;
          const [chartSel] = resultSelectors(ask, tracked);
          // A short answer that stayed at the cursor: under autoplay the panel opens on its turn (every turn is kept
          // there); a person is told the answer fit by the cursor and may ask again.
          if (!open && view === "answer") {
            if (!cardAt) cardAt = Date.now();
            else if (Date.now() - cardAt > 1_500) {
              if (autoplayRef.current) getBridge()?.setAgentOpen(true);
              else { missed(card); continue; }
            }
          }
          const chart = open ? findFirst([chartSel!]) : null;
          if (chart) { await showResult(chart.el, true, keepRun); return; }
          const done = open && settled ? findFirst([turnSel]) : null;
          // A turn settled with no chart (a chart can land a moment after the turn says it is done).
          if (done && settledFor(2_500)) { await showResult(done.el, true, keepRun); return; }
          if (turnStatus && RUN_TERMINAL_BAD.has(turnStatus)) { fallBack(ask, { text: TOUR_COPY.stillWorking, tone: "muted" }); return; }
        } else if (ask.done === "proposal") {
          const result = findFirst(resultSelectors(ask, tracked));
          if (result) { await showResult(result.el, true, keepRun); return; }
          if (settled && settledFor(2_500)) { if (missed(turn)) return; continue; }
          if (turnStatus && RUN_TERMINAL_BAD.has(turnStatus)) { fallBack(ask); return; }
        } else {
          const result = findFirst(resultSelectors(ask, tracked));
          if (result && settled && settledFor(1_200)) { await showResult(result.el, true, keepRun); return; }
          if (turnStatus && RUN_TERMINAL_BAD.has(turnStatus)) { fallBack(ask); return; }
        }
        if (!softShown && waited >= soft) { softShown = true; statusLine(TOUR_COPY.stillWorking, "working"); }
        if (waited >= hard) { fallBack(ask, { text: TOUR_COPY.stillWorking, tone: "muted" }); return; }
      }
    })();

    return () => {
      ctrl.abort();
      if (described) { if (described.prev) described.el.setAttribute("aria-describedby", described.prev); else described.el.removeAttribute("aria-describedby"); }
      // The cursor's agent mode is the step's own: it ends with the step, and a voice step's reading stops.
      if (step.ask?.via === "cursor") tourAgent()?.leave();
      if (step.readAloud) tourAgent()?.stopSpeaking();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.status, s.stepId, nonce]);

  // Leaving the step's page by hand shows "You left the tour's page" with Back to step and Exit.
  useEffect(() => {
    if (s.status !== "running" || !uiRef.current.ready || !expected.current) return;
    if (pathname !== expected.current) setUi({ offPage: true });
  }, [pathname, s.status, setUi]);

  // ---- keyboard -----------------------------------------------------------------------------------------------
  useEffect(() => {
    if (s.status !== "running") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const ae = document.activeElement as HTMLElement | null;
      if (isTypingTarget(ae)) return;
      const onBody = !ae || ae === document.body;
      const inCard = !!ae?.closest("[data-tour-card]");
      const onControl = !!ae && !onBody && /^(BUTTON|A|SUMMARY)$/.test(ae.tagName);
      const u = uiRef.current;
      // Escape that leaves agent mode or closes the cursor's card is the agent's, never the tour's.
      if (e.key === "Escape") { if (agentHoldsEscape()) return; e.preventDefault(); exit(); return; }
      if (!u.ready) return;
      if (e.key === "ArrowRight" && u.nextEnabled) { e.preventDefault(); if (u.offPage) setNonce((n) => n + 1); else if (u.mode === "finish") finish(); else goNext(); return; }
      if (e.key === "ArrowLeft") { e.preventDefault(); dispatch({ type: "back" }); return; }
      if (onControl) return;   // Enter and Space on a button belong to that button
      if (e.key === "Enter" && (inCard || onBody)) { e.preventDefault(); if (u.offPage) setNonce((n) => n + 1); else if (u.mode === "finish") finish(); else if (u.nextEnabled) primaryRef.current?.(); return; }
      if (e.key === " " && (inCard || onBody)) { e.preventDefault(); dispatch({ type: "autoplay", on: !sRef.current.autoplay }); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [s.status, exit, finish, goNext]);

  // ---- render -------------------------------------------------------------------------------------------------
  const api = useMemo<TourApi>(() => ({ start, openReset, active: s.status !== "idle", seen }), [start, openReset, s.status, seen]);
  const index = Math.max(0, stepIndex(s.stepId));
  const step = TOUR_STEPS[index]!;
  const lowerHalf = (() => { try { const r = ui.target?.getBoundingClientRect(); return !!r && r.top + r.height / 2 > window.innerHeight / 2; } catch { return false; } })();
  const sheet: CardView["sheet"] = phone && step.target !== null ? (step.panel === "open" || lowerHalf ? "top" : "bottom") : null;
  const primaryLabel = ui.offPage ? "Back to step" : ui.mode === "finish" ? "Finish" : ui.mode === "skip" ? TOUR_COPY.skip : "Next";
  const view: CardView = {
    step, index, ready: ui.ready && ui.stepId === step.id, found: ui.found && !ui.offPage, match: ui.offPage ? null : ui.match, target: ui.offPage ? null : ui.target,
    body: ui.offPage ? "Go back to where the tour was, or exit." : ui.body ?? step.body,
    // A step that just started never shows the last one's status or note, even for the frame before its own reset.
    status: ui.offPage || ui.stepId !== step.id ? null : ui.status, note: ui.offPage || ui.stepId !== step.id ? null : ui.note,
    nextEnabled: ui.offPage || ui.nextEnabled || ui.mode !== "next",
    suggest: ui.offPage || ui.stepId !== step.id || !ui.suggest ? null : {
      text: ui.suggest.text, copied: ui.suggest.copied,
      // The question to the clipboard; when the browser refuses, nothing changes and nothing breaks.
      onCopy: () => { const text = ui.suggest?.text ?? ""; void copyText(text).then((ok) => { if (ok && uiRef.current.suggest?.text === text) setUi({ suggest: { text, copied: true } }); }); },
    },
    primary: {
      label: primaryLabel, kbd: primaryLabel === "Next" || primaryLabel === TOUR_COPY.skip,
      onClick: () => { if (ui.offPage) setNonce((n) => n + 1); else if (ui.mode === "finish") finish(); else primaryRef.current?.(); },
    },
    secondary: ui.offPage ? [] : ui.extra, link: null, offPage: ui.offPage, sheet, avoid: ui.avoid, marks: ui.secondary,
  };

  return (
    <Ctx.Provider value={api}>
      {children}
      {s.status === "running" ? (
        <>
          {ui.ready && !ui.offPage && step.target !== null ? <TourRing target={ui.target} found={ui.found} secondary={ui.secondary} /> : null}
          <TourCard
            v={view}
            h={{ onBack: () => dispatch({ type: "back" }), onExit: exit, onToggleAutoplay: () => dispatch({ type: "autoplay", on: !s.autoplay }), onHover: (kind, v) => { hover.current = { ...hover.current, [kind]: v }; }, titleRef, bodyId, titleId, autoplay: s.autoplay, desktop: desktopKeys, focusTitle: true }}
          />
        </>
      ) : null}
      {s.status === "resume" ? (
        <div data-tour-resume="" role="dialog" aria-modal="false" aria-label="Resume tour" className="weft-tour-card fixed bottom-6 left-1/2 z-[70] flex w-[min(360px,calc(100vw-24px))] -translate-x-1/2 items-center gap-2 rounded-xl bg-card p-3 text-[13px] shadow-[var(--shadow-modal)]">
          <span className="flex-1 text-gray-11">Resume tour (step {index + 1} of {TOUR_STEPS.length})</span>
          <button type="button" className="h-7 rounded-lg px-2.5 text-gray-11 hover:bg-gray-a3" onClick={exit}>Exit</button>
          <button type="button" data-tour-resume-go="" className="h-7 rounded-lg bg-gray-12 px-2.5 font-medium text-white" onClick={() => dispatch({ type: "resume-accept" })}>Resume</button>
        </div>
      ) : null}
      <TourResetDialog
        open={s.status === "reset"} from={s.resetFrom} reasons={s.resetReasons} busy={reset.busy} error={reset.error}
        note={HOSTED ? resetNote(hostedStore.get().status?.lease?.resetsLeft) : null}
        onReset={() => void doReset()}
        onSkip={() => { setReset({ busy: false, error: null }); dispatch({ type: "reset-skip", at: Date.now() }); }}
        onCancel={() => { setReset({ busy: false, error: null }); dispatch({ type: "reset-cancel" }); }}
      />
      {closedNote ? <div data-tour-closed="" role="status" className="fixed bottom-6 left-1/2 z-[70] w-[min(360px,calc(100vw-24px))] -translate-x-1/2 rounded-xl bg-card px-4 py-3 text-[13px] text-gray-11 shadow-[var(--shadow-modal)]">{TOUR_COPY.closed}</div> : null}
      <div className="sr-only" aria-live="polite" data-tour-live="">{s.status === "running" || closedNote ? announce : ""}</div>
    </Ctx.Provider>
  );
}
