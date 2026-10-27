"use client";
// Live run steps (SPEC 9.6): SSE over fetch (so the "Viewing as" principal header rides along), with a 1 s trace
// polling fallback whenever the stream is unavailable, blocked or ends early. Steps are merged by step number.
// Hosted (docs/cloudflare/design.md 3.4): the fallback polls every 5 s through the poll scheduler, so it pauses while
// the tab is hidden and, with the change feed connected, re-reads the trace only when a commit touches it.
import type { AgentRunRow, RunStatus, RunStepRow, RunTrace } from "@weft/contracts";
import type { Scene, TaskFinale, TaskInfo } from "../../../../../packages/contracts/src/ext/present";
import { getPrincipal, onInvalidate, rawFetch } from "./hooks";
import { mocksEnabled } from "./mocks";
import { scheduler, type Registration } from "./poll";
import { HOSTED, HOSTED_POLL_MULTIPLIER, HOSTED_TRACE_POLL_MS } from "@/lib/hosted/flags";

/** The trace fallback's delay: 1 s (3 s while paused) on Node; 5 s (6 s while paused) hosted. Exported for tests. */
export function traceDelayMs(paused: boolean, hosted = HOSTED): number {
  if (!hosted) return paused ? 3_000 : 1_000;
  return paused ? 3_000 * HOSTED_POLL_MULTIPLIER : HOSTED_TRACE_POLL_MS;
}

export const TERMINAL: RunStatus[] = ["done", "failed", "refused", "escalated", "expired", "cancelled"];
export const isTerminal = (s: RunStatus | undefined) => !!s && TERMINAL.includes(s);
/** Paused runs (waiting for an approval, or held) wake later, so they are re-checked slowly. */
export const isPaused = (s: RunStatus | undefined) => s === "waiting" || s === "held";

/**
 * `scenes`, `finale` and `task` (a narrated task, contracts ext/present.ts): the scenes the run's settled steps play as
 * (each step frame's own, then the trace's coalesced list as it is read), the Inbox finale while the task waits, and
 * the task's state words. Absent for every other run.
 */
export interface RunWatch { run: AgentRunRow | null; steps: RunStepRow[]; trace: RunTrace | null; mode: "sse" | "polling" | "idle"; missing?: boolean; scenes?: Scene[]; finale?: TaskFinale | null; task?: TaskInfo | null }
/** The trace as a narrated task's run returns it (GET /v1/agent/runs/:id/trace, AssistTraceExtras). */
type TaskTrace = RunTrace & { scenes?: Scene[]; finale?: TaskFinale | null; task?: TaskInfo | null };

/** Parses an SSE byte stream into (event, data) pairs. Exported for tests. */
export function createSseParser(onEvent: (event: string, data: string) => void) {
  let buf = "";
  return (chunk: string) => {
    buf += chunk.replace(/\r\n/g, "\n");
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      let event = "message";
      const data: string[] = [];
      for (const line of block.split("\n")) {
        if (line.startsWith(":")) continue;
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      }
      if (data.length) onEvent(event, data.join("\n"));
    }
  };
}

export type SseFrame =
  | { kind: "step"; step: RunStepRow; scene?: Scene }
  | { kind: "run"; run: AgentRunRow }
  | { kind: "trace"; trace: RunTrace }
  | { kind: "status"; status: RunStatus }
  | { kind: "other" };

/** A scene as the API sends it: a key, a step number and a caption at least (anything else is not one). */
export function isScene(v: unknown): v is Scene {
  const s = v as Partial<Scene> | null;
  return !!s && typeof s === "object" && typeof s.key === "string" && typeof s.n === "number" && typeof s.caption === "string" && typeof s.kind === "string" && (s.route === null || typeof s.route === "string");
}

/**
 * Classifies one SSE frame from GET /v1/agent/runs/:id/events. The API sends `event: step` with a RunStepRow and a
 * final `event: status` with `{ status }`; full run rows and traces are accepted too. A narrated task's step frame is
 * the row with its scene as one optional `scene` field ({ step, scene } is read the same way); the row keeps no
 * `scene` of its own. Exported for tests.
 */
export function classifyFrame(event: string, v: unknown): SseFrame {
  if (!v || typeof v !== "object") return { kind: "other" };
  if ("step" in v && v.step && typeof v.step === "object" && "n" in v.step && "stage" in v.step) {
    const scene = (v as { scene?: unknown }).scene;
    return { kind: "step", step: v.step as RunStepRow, ...(isScene(scene) ? { scene } : {}) };
  }
  if ("n" in v && "stage" in v) {
    if (!("scene" in v)) return { kind: "step", step: v as RunStepRow };
    const { scene, ...step } = v as RunStepRow & { scene?: unknown };
    return { kind: "step", step: step as RunStepRow, ...(isScene(scene) ? { scene } : {}) };
  }
  if ("run" in v && "steps" in v) return { kind: "trace", trace: v as RunTrace };
  if ("status" in v && "id" in v) return { kind: "run", run: v as AgentRunRow };
  if ("status" in v && typeof (v as { status: unknown }).status === "string" && (event === "status" || Object.keys(v).length === 1)) return { kind: "status", status: (v as { status: RunStatus }).status };
  return { kind: "other" };
}

/**
 * The scenes a watch exposes: the trace's (coalesced, checked for this viewer) for the steps it covers, then the live
 * frames' scenes for the steps after it, in step order. Exported for tests.
 */
export function mergeScenes(traceScenes: readonly Scene[] | undefined, coveredN: number, live: ReadonlyMap<number, Scene>): Scene[] {
  const out = [...(traceScenes ?? [])];
  for (const [n, s] of [...live.entries()].sort((a, b) => a[0] - b[0])) if (n > coveredN || !traceScenes) out.push(s);
  return out.sort((a, b) => a.n - b.n);
}

export function mergeSteps(prev: RunStepRow[], incoming: RunStepRow[]): RunStepRow[] {
  const byN = new Map(prev.map((s) => [s.n, s]));
  for (const s of incoming) byN.set(s.n, s);
  return [...byN.values()].sort((a, b) => a.n - b.n);
}

/** Whether a watched run can still change on a decision: it is not finished, or one of its proposals is undecided. */
export function needsRefresh(w: Pick<RunWatch, "run" | "trace">): boolean {
  if (!w.run) return false;
  return !isTerminal(w.run.status) || (w.trace?.proposals ?? []).some((p) => p.status === "pending");
}

/**
 * The last status this tab knows for a run: the latest any watch of it read, or "queued" for a run this tab just
 * started (the API accepted it). A view that mounts before its own watch has read the run row uses it, so a turn just
 * sent reads as working at once (Send is Stop) while history this tab never saw working stays neutral until its row
 * arrives, never a live line. Lost on a reload, which is the point: only what this tab saw.
 */
const KNOWN_STATUS = new Map<string, RunStatus>();
export function noteRunStatus(runId: string, status: RunStatus): void {
  KNOWN_STATUS.delete(runId);
  KNOWN_STATUS.set(runId, status);
  if (KNOWN_STATUS.size > 500) KNOWN_STATUS.delete(KNOWN_STATUS.keys().next().value!);
}
export const knownRunStatus = (runId: string): RunStatus | undefined => KNOWN_STATUS.get(runId);

/**
 * Watches a run until it reaches a terminal or waiting state. Returns a stop function.
 * `forcePolling` (or `?sse=off` in the page URL, or mocks) skips SSE to exercise the fallback.
 */
export function watchRun(runId: string, onUpdate: (w: RunWatch) => void, opts: { forcePolling?: boolean } = {}): () => void {
  let stopped = false;
  let state: RunWatch = { run: null, steps: [], trace: null, mode: "idle" };
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let pollReg: Registration | null = null;
  const ctrl = new AbortController();
  const emit = (patch: Partial<RunWatch>) => { state = { ...state, ...patch }; if (state.run) noteRunStatus(runId, state.run.status); if (!stopped) onUpdate(state); };
  // A narrated task's scenes: each live frame's, and the trace's once read (it covers the steps it holds).
  const liveScenes = new Map<number, Scene>();
  let traceScenes: Scene[] | undefined;
  let coveredN = -1;
  const fromTrace = (trace: RunTrace): Partial<RunWatch> => {
    const t = trace as TaskTrace;
    if (!t.scenes && !t.task && !t.finale) return {};
    if (Array.isArray(t.scenes)) { traceScenes = t.scenes.filter(isScene); coveredN = trace.steps.reduce((m, x) => Math.max(m, x.n), -1); }
    return { scenes: mergeScenes(traceScenes, coveredN, liveScenes), finale: t.finale ?? null, task: t.task ?? null };
  };
  const headers = () => ({ accept: "application/json", "x-weft-principal": getPrincipal() });

  async function pollOnce(): Promise<boolean> {
    if (stopped) return true;
    try {
      const res = await rawFetch(`/api/v1/agent/runs/${encodeURIComponent(runId)}/trace`, { headers: headers(), signal: ctrl.signal });
      // A run id that does not exist (a stale link, or a world reset since): stop watching and say so.
      if (res.status === 404 && !state.run) { emit({ missing: true }); return true; }
      if (!res.ok) return false;
      const trace = (await res.json()) as RunTrace;
      emit({ trace, run: trace.run, steps: mergeSteps(state.steps, trace.steps), ...fromTrace(trace) });
      return isTerminal(trace.run.status);
    } catch { return false; }
  }
  /** `keepMode`: the SSE stream ended cleanly on a paused run; keep the "sse" label while the slow re-poll waits. */
  function startPolling(keepMode = false) {
    if (stopped || pollTimer || pollReg) return;
    if (!keepMode) emit({ mode: "polling" });
    if (HOSTED) {
      let busy = false;
      const tick = async () => {
        if (busy || stopped) return;
        busy = true;
        pollReg?.ran();
        const done = await pollOnce();
        busy = false;
        if (done || stopped) { pollReg?.unregister(); pollReg = null; }
        else pollReg?.update({ baseMs: traceDelayMs(isPaused(state.run?.status)) });
      };
      pollReg = scheduler().register({ url: `/api/v1/agent/runs/${encodeURIComponent(runId)}/trace`, baseMs: traceDelayMs(false), multiply: false, fire: () => void tick() });
      void tick();
      return;
    }
    const loop = async () => {
      pollTimer = null;
      const done = await pollOnce();
      if (!stopped && !done) pollTimer = setTimeout(loop, traceDelayMs(isPaused(state.run?.status)));
    };
    void loop();
  }

  // A decision anywhere in the app (an approval card, the Inbox) invalidates; a run with a proposal still pending, or a
  // run that is not finished, re-reads its trace at once instead of on the next slow re-poll (or never, once terminal),
  // so its step lines and cards show the decision within a second. Bursts of invalidations collapse into one read.
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  const stopRefresh = onInvalidate(() => {
    if (stopped || refreshTimer || !needsRefresh(state)) return;
    refreshTimer = setTimeout(() => { refreshTimer = null; void pollOnce(); }, 150);
  });

  const sseOff = opts.forcePolling || mocksEnabled || (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("sse") === "off");
  if (sseOff) startPolling();
  else {
    void (async () => {
      try {
        const res = await fetch(`/api/v1/agent/runs/${encodeURIComponent(runId)}/events`, { headers: { ...headers(), accept: "text/event-stream" }, signal: ctrl.signal });
        if (!res.ok || !res.body) throw new Error(`SSE ${res.status}`);
        emit({ mode: "sse" });
        let sawStatus: RunStatus | null = null;
        void pollOnce(); // history and the run row
        const parse = createSseParser((event, data) => {
          try {
            const v = JSON.parse(data) as unknown;
            const frame = classifyFrame(event, v);
            if (frame.kind === "step") {
              if (frame.scene) liveScenes.set(frame.step.n, frame.scene);
              emit({ steps: mergeSteps(state.steps, [frame.step]), ...(frame.scene ? { scenes: mergeScenes(traceScenes, coveredN, liveScenes) } : {}) });
            }
            else if (frame.kind === "run") emit({ run: frame.run });
            else if (frame.kind === "trace") emit({ trace: frame.trace, run: frame.trace.run, steps: mergeSteps(state.steps, frame.trace.steps), ...fromTrace(frame.trace) });
            else if (frame.kind === "status" && state.run) emit({ run: { ...state.run, status: frame.status } });
            // A status frame (the API sends `event: status` with { status } before it closes) or an end marker means
            // the run row changed: read the trace once for the final row, proposals and the stage summary.
            if (frame.kind === "status") sawStatus = frame.status;
            if (frame.kind === "status" || event === "end" || event === "done" || event === "run.finished") void pollOnce();
          } catch { /* ignore malformed frames */ }
        });
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          parse(value);
        }
        const last = sawStatus ?? state.run?.status;
        if (stopped) return;
        if (isTerminal(last)) void pollOnce();
        else startPolling(sawStatus !== null && isPaused(last));   // ended early: fall back; paused: slow re-poll
      } catch {
        if (!stopped) startPolling();
      }
    })();
  }
  return () => { stopped = true; ctrl.abort(); stopRefresh(); if (pollTimer) clearTimeout(pollTimer); if (refreshTimer) clearTimeout(refreshTimer); pollReg?.unregister(); pollReg = null; };
}
