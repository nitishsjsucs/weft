"use client";
// Live captions in the browser (the conversation spec 5): the page's half of the "local" voice in mode. The microphone
// (echo cancellation, noise suppression and gain control on) feeds an AudioWorklet that posts 16 kHz frames straight
// to the live captions worker (asr-worker.ts), which answers with live words (committed, then a tentative tail), the
// speech onset, a level for the meter, and the final words when the turn ends. Tracks are stopped, not muted, the
// moment listening ends, so the browser's microphone light goes off. The models download once, on the first voice use
// and never on page load, with progress the composer shows; until they are in the cache, voice in uses its stopgaps
// (voice-core.ts voiceInMode). The worker is shared by every listener in the page. Nothing is sent anywhere.
import { useEffect, useSyncExternalStore } from "react";
import { ASR_CACHE, asrAvailability, firstFiles, hfUrl, percentOf, type AsrState, type FromWorker, type ToWorker } from "./local-asr-core";
import { liveText } from "./turn-core";
import { micErrorMessage, VOICE_COPY, type Listening, type ListenHandlers } from "./voice-core";

/** Live captions are on unless the build turns them off (NEXT_PUBLIC_WEFT_LIVE_CAPTIONS=0). */
export const LIVE_CAPTIONS = process.env.NEXT_PUBLIC_WEFT_LIVE_CAPTIONS !== "0";
/** The capture worklet, served by Weft itself (public/assist/asr). */
export const CAPTURE_WORKLET_URL = "/assist/asr/capture-worklet.js";

const INITIAL: AsrState = { status: "unknown", progress: null, model: null };
const SERVER: AsrState = { status: "unsupported", progress: null, model: null };
let state: AsrState = INITIAL;
const subs = new Set<() => void>();
function set(next: Partial<AsrState>) {
  state = { ...state, ...next };
  subs.forEach((f) => f());
}
export const asrState = (): AsrState => state;
export function subscribeAsr(cb: () => void): () => void { subs.add(cb); return () => { subs.delete(cb); }; }
/** What voice in's mode order reads now (see asrAvailability). */
export const localAsrAvailability = () => asrAvailability(state);

/** Live captions' state, kept current (the cache is read once when a voice control first shows). */
export function useLocalAsr(): AsrState {
  useEffect(() => { void checkLocalAsr(); }, []);
  return useSyncExternalStore(subscribeAsr, asrState, () => SERVER);
}

/** A worker, an AudioWorklet, WebAssembly, Cache Storage and a microphone API, in a secure page. */
export function localAsrSupported(): boolean {
  if (!LIVE_CAPTIONS || typeof window === "undefined") return false;
  return typeof Worker !== "undefined" && typeof AudioWorkletNode !== "undefined" && typeof WebAssembly !== "undefined"
    && typeof caches !== "undefined" && typeof MessageChannel !== "undefined" && !!navigator.mediaDevices?.getUserMedia && window.isSecureContext !== false;
}

let checking: Promise<void> | null = null;
/** Reads once whether the first model's files are in Cache Storage (no download). */
export function checkLocalAsr(): Promise<void> {
  if (state.status !== "unknown") return Promise.resolve();
  if (!localAsrSupported()) { set({ status: "unsupported" }); return Promise.resolve(); }
  checking ??= (async () => {
    let all = false;
    try {
      const cache = await caches.open(ASR_CACHE);
      all = (await Promise.all(firstFiles().map((f) => cache.match(hfUrl(f))))).every(Boolean);
    } catch { all = false; }
    if (state.status === "unknown") set({ status: all ? "cached" : "absent" });
  })();
  return checking;
}

// ---- the worker --------------------------------------------------------------------------------------------------
let worker: Worker | null = null;
const listeners = new Map<string, (m: FromWorker) => void>();
const send = (m: ToWorker, transfer: Transferable[] = []) => worker?.postMessage(m, transfer);

function onWorker(m: FromWorker) {
  switch (m.type) {
    case "progress": if (state.status === "loading") set({ progress: percentOf(m.loaded, m.total) }); return;
    case "ready": set({ status: "ready", progress: null, model: m.model }); mark("weft-asr-ready", { model: m.model, ep: m.ep, probeMs: m.probeMs }); return;
    case "swapped": set({ model: m.model }); mark("weft-asr-swapped", { model: m.model, ep: m.ep, probeMs: m.probeMs }); return;
    case "kept": mark("weft-asr-kept", { plan: m.plan, detail: m.detail }); return;
    case "unavailable": set({ status: m.reason === "slow" ? "slow" : "failed", progress: null }); mark("weft-asr-unavailable", { reason: m.reason }); return;
    default: listeners.get(m.id)?.(m);
  }
}
/** A performance mark with what the engine did (DevTools and the browser check read it; it holds no words). */
const mark = (name: string, detail: Record<string, unknown>) => { try { performance.mark(name, { detail }); } catch { /* no marks here */ } };

function startWorker(): Worker | null {
  if (worker) return worker;
  try {
    worker = new Worker(new URL("./asr-worker.ts", import.meta.url), { type: "module", name: "weft-asr" });
  } catch {
    set({ status: "failed", progress: null });
    return null;
  }
  worker.onmessage = (e: MessageEvent<FromWorker>) => onWorker(e.data);
  worker.onerror = () => {
    set({ status: "failed", progress: null });
    for (const [id, l] of [...listeners]) l({ type: "stream-error", id, detail: "worker" });
  };
  return worker;
}

/** A phone, data saver on, or little memory: base is not downloaded in the background. */
function constrained(): boolean {
  try {
    const n = navigator as unknown as { connection?: { saveData?: boolean }; deviceMemory?: number };
    return window.matchMedia?.("(pointer: coarse)").matches === true || n.connection?.saveData === true || (n.deviceMemory ?? 8) < 4;
  } catch { return false; }
}

/** Starts the first model's load (a download with progress, or the cache) once; on the first voice use only. */
export function prepareLocalAsr(): void {
  if (!localAsrSupported()) return;
  void checkLocalAsr().then(() => {
    if (state.status !== "absent" && state.status !== "cached") return;
    if (!startWorker()) return;
    set({ status: "loading", progress: state.status === "cached" ? null : 0 });
    send({ type: "init", constrained: constrained() });
  });
}

// ---- capture -----------------------------------------------------------------------------------------------------
let ctx: AudioContext | null = null;
let worklet: Promise<void> | null = null;
/** One audio context for the page, made inside the gesture that first listens (so it may start), then reused. */
function audioContext(): AudioContext {
  ctx ??= new AudioContext({ latencyHint: "interactive" });
  return ctx;
}

export interface LocalListenOptions {
  /** Nothing heard this long is no speech (null: never; the caller's own clock closes it). */
  noSpeechMs: number | null;
  maxTurnMs: number;
  /** False: a pause never ends the turn (agent mode); with `quietStopMs`, a long quiet does. */
  pauseEnds?: boolean;
  quietStopMs?: number | null;
}
/** What to do when live captions cannot go on: another mode's listener, or the message to show. */
export type LocalFallback = (reason: "failed" | "slow") => Listening | string;

let seq = 0;
/** The one session that holds the microphone: a new one (the panel's mic while the cursor listens) takes it over. */
let holder: { id: string; preempt(): void } | null = null;
/**
 * Listens through live captions. Live words arrive in onPartial (the whole text, then the tentative tail), the onset
 * in onSpeech, the level in onLevel; the turn ends by itself (turn-core.ts) or on `stop`, and `cancel` drops it.
 * When the model cannot load or is too slow, `fallback` takes over at once (a clip, or the browser's own service).
 */
export function listenLocal(h: ListenHandlers, o: LocalListenOptions, fallback: LocalFallback): Listening {
  const id = `asr${++seq}`;
  let cancelled = false;
  let ended = false;
  let stopAsked = false;
  let inner: Listening | null = null;
  let media: MediaStream | null = null;
  let src: MediaStreamAudioSourceNode | null = null;
  let node: AudioWorkletNode | null = null;
  let mute: GainNode | null = null;
  let audio: AudioContext | null = null;

  /** The microphone is let go: tracks stopped (the light goes off), the graph taken apart, the context paused. */
  const release = () => {
    try { node?.port.postMessage({ type: "stop" }); } catch { /* gone */ }
    try { src?.disconnect(); node?.disconnect(); mute?.disconnect(); } catch { /* gone */ }
    media?.getTracks().forEach((t) => t.stop());
    media = null; src = null; node = null; mute = null;
    void audio?.suspend().catch(() => undefined);
  };
  const close = () => { listeners.delete(id); release(); if (holder?.id === id) holder = null; };
  const takeOver = (reason: "failed" | "slow") => {
    close();
    const next = fallback(reason);
    if (typeof next === "string") { ended = true; h.onState?.("idle"); h.onError(next); return; }
    inner = next;
    if (stopAsked) next.stop();
  };

  holder?.preempt();
  holder = {
    id,
    // Another listener took the microphone: this one lets it go and says so (a window or the "stop" ear closes quietly).
    preempt: () => {
      if (cancelled || ended || inner) return;
      ended = true;
      send({ type: "cancel", id });
      close();
      h.onState?.("idle");
      h.onError(VOICE_COPY.moved);
    },
  };
  listeners.set(id, (m) => {
    if (cancelled || ended || inner) return;
    if (m.type === "words") h.onPartial(liveText(m), m.tentative);
    else if (m.type === "onset") h.onSpeech?.();
    else if (m.type === "level") h.onLevel?.(m.level);
    else if (m.type === "final") { ended = true; close(); h.onState?.("idle"); h.onFinal(m.text); }
    else if (m.type === "no-speech") { ended = true; close(); h.onState?.("idle"); h.onError(VOICE_COPY.noSpeech); }
    else if (m.type === "stream-error") takeOver(state.status === "slow" ? "slow" : "failed");
  });
  /** Ends the turn now: capture stops at once, and the worker makes its final pass over what it heard. */
  const endNow = () => {
    if (ended || cancelled || inner) return;
    release();
    h.onState?.("transcribing");
    send({ type: "end", id });
  };

  try { audio = audioContext(); } catch { queueMicrotask(() => takeOver("failed")); return { stop: () => inner?.stop(), cancel: () => { cancelled = true; inner?.cancel(); } }; }
  prepareLocalAsr();
  void (async () => {
    let m: MediaStream;
    try {
      m = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    } catch (e) {
      // Cancelled during the prompt: a denial that arrives later says nothing over a newer session.
      if (cancelled) return;
      listeners.delete(id);
      ended = true;
      h.onState?.("idle");
      h.onError(micErrorMessage(e instanceof Error ? e.name : null));
      return;
    }
    if (cancelled || ended || inner) { m.getTracks().forEach((t) => t.stop()); return; }
    media = m;
    try {
      const a = audio!;
      worklet ??= a.audioWorklet.addModule(CAPTURE_WORKLET_URL);
      await worklet;
      await a.resume().catch(() => undefined);
      if (cancelled || ended || inner) { release(); return; }
      const w = startWorker();
      if (!w) throw new Error("no worker");
      const ch = new MessageChannel();
      node = new AudioWorkletNode(a, "weft-capture", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: "explicit" });
      node.port.postMessage({ type: "port", port: ch.port1 }, [ch.port1]);
      send({ type: "begin", id, port: ch.port2, opts: { noSpeechMs: o.noSpeechMs, maxTurnMs: o.maxTurnMs, ...(o.pauseEnds === false ? { pauseEnds: false, quietStopMs: o.quietStopMs ?? null } : {}) } }, [ch.port2]);
      src = a.createMediaStreamSource(m);
      mute = a.createGain();
      mute.gain.value = 0;
      src.connect(node);
      node.connect(mute).connect(a.destination);
      // A microphone unplugged or taken mid-turn ends its track: the turn ends there with what was heard.
      m.getTracks().forEach((t) => t.addEventListener?.("ended", endNow));
    } catch {
      if (cancelled) { release(); return; }
      worklet = null;
      takeOver("failed");
      return;
    }
    h.onState?.("listening");
    if (stopAsked) endNow();
  })();
  return {
    stop: () => { if (inner) { inner.stop(); return; } if (!node) { stopAsked = true; return; } endNow(); },
    cancel: () => {
      if (inner) { inner.cancel(); return; }
      cancelled = true;
      send({ type: "cancel", id });
      close();
      h.onState?.("idle");
    },
  };
}

/** For tests: forget the state, the worker and the audio context. */
export function resetLocalAsr(next: Partial<AsrState> = {}): void {
  worker?.terminate();
  worker = null; ctx = null; worklet = null; checking = null;
  listeners.clear();
  state = { ...INITIAL, ...next };
  subs.forEach((f) => f());
}
