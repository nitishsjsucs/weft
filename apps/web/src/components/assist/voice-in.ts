"use client";
// Voice in for the cursor assistant and the panel (research/cursor-assistant.md 7.4 and 7.8; the conversation spec 5):
// live captions in the browser (local-asr.ts: Moonshine and Silero VAD, audio kept on the device) once their model is
// in the cache. Until then, the browser's live speech recognition as a stopgap where it exists and works (continuous,
// with Weft's own 900 ms silence end of turn); otherwise a clip recorded as 16 kHz mono WAV and sent to the dictation
// route at the same path on both apps: Weft's own on the hosted app (Workers AI whisper), and on the local app the
// local API's (OpenAI's transcription with the API's key), when /v1/health says `dictation`. Live recognition that
// fails for want of its service (a Chromium build without Google's, such as Helium, answers "network") starts over as
// a clip, and later questions in the page go straight to a clip. Every stop says why and what to do (voice-core.ts
// VOICE_COPY). Nothing is sent anywhere else.
import { useEffect, useSyncExternalStore } from "react";
import { HOSTED } from "@/lib/hosted/flags";
import { apiFetch } from "@/lib/api/client";
import { DictationError, toDictationWav, transcribe } from "../hosted/dictate-button";
import { listenLocal, localAsrAvailability, localAsrSupported, prepareLocalAsr, subscribeAsr } from "./local-asr";
import {
  dictationErrorMessage, liveErrorMessage, liveSilenceMs, micErrorMessage, noVoiceMessage, SERVICE_ERRORS, TURN_NO_SPEECH_MS, VOICE_COPY, VOICE_IN_MAX_SECONDS,
  voiceInAfterCaptions, voiceInFallback, voiceInMode, type Listening, type ListenHandlers, type VoiceInEnv, type VoiceInMode,
} from "./voice-core";

export { VOICE_COPY, VOICE_IN_MAX_SECONDS };
export type { Listening, ListenHandlers };

interface Recognition {
  lang: string; interimResults: boolean; continuous: boolean; maxAlternatives: number;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void; stop(): void; abort(): void;
}
type RecognitionCtor = new () => Recognition;
const ctor = (): RecognitionCtor | null => {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
};
const browserCanRecord = () => typeof window !== "undefined" && typeof window.MediaRecorder !== "undefined" && typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

/** A recorded clip stops at its route's cap: 30 s on the hosted app, 15 s locally (the local route takes at most 16 s). */
export const CLIP_MAX_SECONDS = HOSTED ? 30 : 15;

// ---- whether the local API transcribes clips (/v1/health `dictation`) ---------------------------------------------

const dictationState: { value: boolean | null; at: number; loading: Promise<boolean> | null } = { value: null, at: 0, loading: null };
const dictationSubs = new Set<() => void>();
/** Health is asked again after this long, so an API restarted with the OpenAI provider is noticed without a reload. */
const DICTATION_RECHECK_MS = 60_000;

/**
 * Whether the local API will transcribe a clip, from /v1/health (read once, again after a minute). Always false on
 * the hosted app, whose route is its own. A failed read counts as false and is tried again next time.
 */
export function loadLocalDictation(f: typeof fetch = apiFetch, now: number = Date.now()): Promise<boolean> {
  if (HOSTED || typeof window === "undefined") return Promise.resolve(false);
  if (dictationState.value !== null && now - dictationState.at < DICTATION_RECHECK_MS) return Promise.resolve(dictationState.value);
  dictationState.loading ??= f("/api/v1/health", { headers: { accept: "application/json" } })
    .then((r) => (r.ok ? (r.json() as Promise<{ dictation?: unknown }>) : null))
    .then((j) => {
      const v = j?.dictation === true;
      const changed = v !== dictationState.value;
      Object.assign(dictationState, { value: v, at: Date.now(), loading: null });
      if (changed) dictationSubs.forEach((s) => s());
      return v;
    }, () => { dictationState.loading = null; return false; });
  return dictationState.loading;
}
/** Whether health has answered yet (until it does, a browser without live recognition may still have a clip route). */
export function dictationKnown(): boolean {
  return HOSTED || dictationState.value !== null;
}
/** For tests: forget what health said. */
export function resetVoiceInState(): void {
  Object.assign(dictationState, { value: null, at: 0, loading: null });
  liveFailed = false;
}

/** Set once live recognition fails for want of its service, so the next question records straight away. */
let liveFailed = false;

function browserEnv(): VoiceInEnv {
  return {
    speechRecognition: !!ctor(), hosted: HOSTED, dictation: dictationState.value === true, liveFailed,
    localAsr: localAsrSupported() ? localAsrAvailability() : "off",
    mediaRecorder: typeof window !== "undefined" && typeof window.MediaRecorder !== "undefined",
    getUserMedia: typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia,
  };
}

/** The voice in this browser has now (with what health last said; loadLocalDictation refreshes it). */
export function browserVoiceInMode(): VoiceInMode {
  if (dictationState.value === null) void loadLocalDictation();
  return voiceInMode(browserEnv());
}
/** Why voice in is not available here, and what to do. */
export function browserNoVoiceMessage(): string {
  return noVoiceMessage(browserEnv());
}

/** The voice in mode, kept current as health answers (the mic button appears once the local route is known). */
export function useVoiceInMode(): VoiceInMode {
  useEffect(() => { void loadLocalDictation(); }, []);
  return useSyncExternalStore((cb) => { dictationSubs.add(cb); const off = subscribeAsr(cb); return () => { dictationSubs.delete(cb); off(); }; }, browserVoiceInMode, () => "none");
}

/** The mode to try when live recognition fails with `error`: a clip on either app, when its route can take one. */
export function fallbackMode(error: string, hosted = HOSTED, recordable = browserCanRecord(), dictation = dictationState.value === true): VoiceInMode | null {
  return voiceInFallback(error, { hosted, dictation, mediaRecorder: recordable, getUserMedia: recordable });
}

/**
 * How one listening session behaves: `noSpeechMs` null never ends it for silence (a window with its own clock).
 * `fallback` false: no other mode takes over. When live captions (or the browser's own service) cannot go on, the
 * session ends with an error and nothing else starts (no browser speech service, no recorded clip): the "stop" ear and
 * the opt-in follow-up window, which open without a press of the mic.
 */
/**
 * `pauseEnds` false (agent mode's hands-free listening and push-to-talk): a pause never ends the turn; it ends when
 * the person sends (stop), at `maxTurnMs`, or after `quietStopMs` of silence (null: never). A recorded clip has no
 * pause detection, so these change nothing for it but the words it keeps.
 */
/** How many times one turn starts the browser's speech session again after the browser ended it on its own. */
export const LIVE_RESTARTS = 60;
export interface ListenOptions { noSpeechMs?: number | null; fallback?: boolean; pauseEnds?: boolean; quietStopMs?: number | null; maxTurnMs?: number }

/**
 * The person's id for the local route (the hosted front Worker knows the visitor from its own cookie). Loaded when a
 * clip is sent, so this module does not pull the data hooks (and their mocks) in with it.
 */
const principalHeaders = async (): Promise<Record<string, string>> => {
  if (HOSTED) return {};
  try { return { "x-weft-principal": (await import("@/lib/api/hooks")).getPrincipal() }; } catch { return {}; }
};

/**
 * Starts listening in the best mode this browser has; `stop` ends the clip (the transcript arrives in onFinal). Live
 * recognition whose service is missing or refused (network, service-not-allowed, language-not-supported) starts over
 * once in record mode when either app's route can take a clip, so the person can still speak.
 */
export function listen(h: ListenHandlers, mode: VoiceInMode = browserVoiceInMode(), o: ListenOptions = {}): Listening {
  // The first voice use starts the live captions download (never a page load); this turn uses what is here now.
  if (mode !== "local" && localAsrSupported()) prepareLocalAsr();
  if (mode === "local") {
    return listenLocal(h, { noSpeechMs: o.noSpeechMs === undefined ? TURN_NO_SPEECH_MS : o.noSpeechMs, maxTurnMs: o.maxTurnMs ?? VOICE_IN_MAX_SECONDS * 1000, ...(o.pauseEnds === false ? { pauseEnds: false, quietStopMs: o.quietStopMs ?? null } : {}) }, () => {
      // Live captions only: the session ends here, and nothing that would send the audio anywhere starts.
      if (o.fallback === false) return VOICE_COPY.failed;
      // The model would not load, or this device is too slow: the stopgap or a clip takes over at once (the composer
      // says why); with neither, why voice is not available.
      const next = voiceInAfterCaptions(browserEnv());
      return next === "none" ? browserNoVoiceMessage() : listen(h, next, o);
    });
  }
  if (mode === "live") {
    let inner: Listening | null = null;
    let cancelled = false;
    // Stop pressed while the fallback is being decided: the clip it starts is stopped at once (nothing is recorded).
    let stopAsked = false;
    const R = ctor()!;
    const r = new R();
    // Continuous, so the browser's own endpointer never ends the turn mid-sentence: Weft's silence timer does (900 ms
    // after the last words, 1.5 s after a trailing "and"), and the turn stops at 30 s, inside Chrome's own limit.
    r.lang = "en-US"; r.interimResults = true; r.continuous = true; r.maxAlternatives = 1;
    /** Words from sessions the browser ended on its own (see `keepGoing`); `final` is this session's. */
    let prior = "";
    let final = "";
    let latest = "";
    let done = false;
    let heard = false;
    /** Weft asked the session to end (Stop, the person's send, a long quiet, the cap): the browser's end is the turn's. */
    let ending = false;
    let restarts = 0;
    let silence: ReturnType<typeof setTimeout> | undefined;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const clear = () => { clearTimeout(silence); timers.forEach(clearTimeout); };
    const fail = (message: string) => { clear(); h.onState?.("idle"); h.onError(message); };
    const endTurn = () => { ending = true; try { r.stop(); } catch { /* ended */ } };
    const joined = (a: string, b: string) => `${a.trim()} ${b.trim()}`.trim();
    // When the person ends the turn (pauseEnds false), the browser ending its session on its own (Chrome's continuous
    // recognition still stops after a silence or a dropped connection, and says "no-speech") does not: the session
    // starts again and the words so far are kept (Nitish, 2026-10-27: the person chooses when to stop transcribing).
    const keepGoing = () => o.pauseEnds === false && !ending && !cancelled && restarts < LIVE_RESTARTS;
    r.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i]!;
        if (res.isFinal) final += res[0]!.transcript; else interim += res[0]!.transcript;
      }
      const words = joined(prior, `${final}${interim}`);
      latest = words;
      if (words && !heard) { heard = true; h.onSpeech?.(); }
      h.onPartial(words, interim.trim());
      clearTimeout(silence);
      // A pause ends the turn, unless the person sends it (agent mode): then only a long quiet stops it.
      const quiet = o.pauseEnds === false ? o.quietStopMs ?? null : liveSilenceMs(words);
      if (words && quiet !== null) silence = setTimeout(endTurn, quiet);
    };
    r.onerror = (e) => {
      if (done) return;
      // Silence the browser gave up on: its end starts the session again (onend below).
      if (e.error === "no-speech" && keepGoing()) return;
      done = true;
      clear();
      if (!SERVICE_ERRORS.has(e.error)) { fail(liveErrorMessage(e.error, browserEnv())); return; }
      // The service went away after some words were written down: they are the question, as when it ends.
      if (joined(prior, final)) { h.onState?.("idle"); h.onFinal(joined(prior, final)); return; }
      // Live words only (a window that opened without a press of the mic): no clip takes over.
      if (o.fallback === false) { fail(liveErrorMessage(e.error, browserEnv())); return; }
      // The service is the problem: a clip, once health has said whether the local route takes one.
      void loadLocalDictation().then(() => {
        if (cancelled) return;
        const next = fallbackMode(e.error);
        if (!next) { fail(liveErrorMessage(e.error, browserEnv())); return; }
        if (!liveFailed) { liveFailed = true; dictationSubs.forEach((s) => s()); }
        // Stop was pressed before the service said it was missing: what was said is gone, and a clip started now
        // would ask for the microphone unasked. The next press records one.
        if (stopAsked) { fail(VOICE_COPY.switchedToClip); return; }
        inner = listen(h, next, o);
      });
    };
    // Stopped by the silence timer, the cap or Stop: the browser writes its last words down first; any it did not
    // finalize are still the question.
    r.onend = () => {
      if (done) return;
      if (keepGoing()) {
        restarts += 1;
        prior = joined(prior, final);
        final = "";
        try { r.start(); return; } catch { /* the browser will not start it again: the turn ends with what was heard */ }
      }
      done = true; clear(); h.onState?.("idle");
      const t = joined(prior, final) || latest;
      if (t) h.onFinal(t); else h.onError(VOICE_COPY.noSpeech);
    };
    try { r.start(); h.onState?.("listening"); } catch { done = true; fail(VOICE_COPY.failed); }
    if (!done) {
      timers.push(setTimeout(endTurn, o.maxTurnMs ?? VOICE_IN_MAX_SECONDS * 1000));
      // Nothing heard: no speech, as live captions say it (never for a window that keeps its own clock).
      const quiet = o.noSpeechMs === undefined ? TURN_NO_SPEECH_MS : o.noSpeechMs;
      if (quiet !== null) timers.push(setTimeout(() => { if (!heard && !done) endTurn(); }, quiet));
    }
    return {
      stop: () => { if (inner) inner.stop(); else { stopAsked = true; endTurn(); } },
      cancel: () => { if (inner) { inner.cancel(); return; } cancelled = true; done = true; clear(); try { r.abort(); } catch { /* ended */ } h.onState?.("idle"); },
    };
  }
  if (mode === "record") {
    let rec: MediaRecorder | null = null;
    let cancelled = false;
    // Stop pressed while the browser still asks for the microphone: there is no clip yet, so none is recorded.
    let stopEarly = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void (async () => {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (e) {
        // Cancelled during the prompt (Escape, a new question): a denial that arrives later says nothing, so it can
        // never clear or note over a newer listening session.
        if (cancelled) return;
        h.onState?.("idle");
        h.onError(micErrorMessage(e instanceof Error ? e.name : null));
        return;
      }
      if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
      if (stopEarly) { stream.getTracks().forEach((t) => t.stop()); h.onState?.("idle"); h.onError(VOICE_COPY.noSpeech); return; }
      const chunks: Blob[] = [];
      try {
        rec = new MediaRecorder(stream);
      } catch (e) {
        stream.getTracks().forEach((t) => t.stop());
        h.onState?.("idle");
        h.onError(micErrorMessage(e instanceof Error && e.name !== "Error" ? e.name : "NotSupportedError"));
        return;
      }
      const recorder = rec;
      recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      recorder.onstop = () => {
        clearTimeout(timer);
        stream.getTracks().forEach((t) => t.stop());
        if (cancelled) return;
        if (!chunks.length) { h.onState?.("idle"); h.onError(VOICE_COPY.noSpeech); return; }
        h.onState?.("transcribing");
        const clip = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
        void (async () => {
          let wav: Blob;
          try { wav = await toDictationWav(clip, undefined, CLIP_MAX_SECONDS); } catch {
            if (!cancelled) { h.onState?.("idle"); h.onError(VOICE_COPY.unreadable); }
            return;
          }
          try {
            const t = await transcribe(wav, undefined, await principalHeaders());
            // Cancelled while the clip was being written down: the transcript is dropped, never asked.
            if (cancelled) return;
            h.onState?.("idle");
            if (t) h.onFinal(t); else h.onError(VOICE_COPY.noSpeech);
          } catch (e) {
            if (cancelled) return;
            h.onState?.("idle");
            h.onError(e instanceof DictationError ? dictationErrorMessage({ code: e.code, status: e.status, network: e.status === 0 }) : VOICE_COPY.failed);
          }
        })();
      };
      // A microphone unplugged or taken mid-clip ends its track: the clip stops there and is sent as it is.
      stream.getTracks().forEach((t) => t.addEventListener?.("ended", () => { if (recorder.state === "recording") recorder.stop(); }));
      try { recorder.start(); } catch (e) {
        stream.getTracks().forEach((t) => t.stop());
        h.onState?.("idle");
        h.onError(micErrorMessage(e instanceof Error ? e.name : null));
        return;
      }
      // The cap counts from when the clip starts, not from the permission prompt (which may take longer).
      timer = setTimeout(() => { if (recorder.state === "recording") recorder.stop(); }, CLIP_MAX_SECONDS * 1000);
      h.onState?.("listening");
    })();
    return {
      stop: () => { if (rec?.state === "recording") rec.stop(); else if (!rec) stopEarly = true; },
      cancel: () => { cancelled = true; clearTimeout(timer); if (rec?.state === "recording") rec.stop(); h.onState?.("idle"); },
    };
  }
  if (!dictationKnown()) {
    // The first gesture in the page, before health has said whether the local route takes clips: the mode is worked
    // out again once it has, so a browser without live recognition still records when the route is there.
    let inner: Listening | null = null;
    let cancelled = false;
    let stopAsked = false;
    void loadLocalDictation().then(() => {
      if (cancelled) return;
      const next = voiceInMode(browserEnv());
      if (next === "none") { h.onError(browserNoVoiceMessage()); return; }
      // Stopped before anything was recorded: no microphone prompt, nothing heard.
      if (stopAsked) { h.onState?.("idle"); h.onError(VOICE_COPY.noSpeech); return; }
      inner = listen(h, next, o);
    });
    return {
      stop: () => { if (inner) inner.stop(); else stopAsked = true; },
      cancel: () => { if (inner) inner.cancel(); else cancelled = true; },
    };
  }
  queueMicrotask(() => h.onError(browserNoVoiceMessage()));
  return { stop: () => undefined, cancel: () => undefined };
}
