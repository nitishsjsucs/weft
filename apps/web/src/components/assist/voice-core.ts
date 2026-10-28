// Which voice paths a browser has (research/cursor-assistant.md 4.4 and 7.4 to 7.8; the conversation spec 5), as pure
// decisions so vitest covers every fallback. Voice in: live captions in the browser (Moonshine and Silero VAD in a
// worker, local-asr.ts) once their model is in the cache; before that, the browser's live speech recognition as a
// stopgap where it exists and works; otherwise a 16 kHz WAV clip to the dictation route (Workers AI whisper on the
// hosted app; on the local app OpenAI's transcription through the local API, when /v1/health says `dictation`); with
// neither, live captions wait for their download; otherwise none, and a message that names the reason and what to do.
// Voice out (off by default): the server voice first (OpenAI gpt-4o-mini-tts in marin through Weft's own speak route:
// always on the hosted app, and on the local app when /v1/health says `speech`); then Chatterbox Nano in the browser on
// WebGPU, only once its model is in the cache where the deployment has a server voice, even after it refused (its first
// download is 396 MB), and downloaded once where it has none; then the browser's built-in speech synthesis with a voice
// the device itself provides (localService), never one that sends the text to another service.
import { endsOnContinuer, TURN } from "./turn-core";

export type VoiceInMode = "local" | "live" | "record" | "none";
export type VoiceOutEngine = "server" | "chatterbox" | "browser";

export interface VoiceInEnv {
  speechRecognition: boolean; mediaRecorder: boolean; getUserMedia: boolean; hosted: boolean;
  /** The local API transcribes clips (/v1/health `dictation`); the hosted app always has its own route. */
  dictation?: boolean;
  /** Live recognition already failed in this page for want of its service: go straight to a clip. */
  liveFailed?: boolean;
  /**
   * Live captions (local-asr-core.ts asrAvailability): "ready" when their model is in the cache or loaded, "pending"
   * before it is downloaded, "off" when this browser cannot run them, they failed, or the device is too slow.
   */
  localAsr?: "ready" | "pending" | "off";
}
/** A dictation route this app has: the hosted one, or the local API's when health says so. */
export const canDictate = (e: Pick<VoiceInEnv, "hosted" | "dictation" | "mediaRecorder" | "getUserMedia">): boolean =>
  (e.hosted || e.dictation === true) && e.mediaRecorder && e.getUserMedia;
export function voiceInMode(e: VoiceInEnv): VoiceInMode {
  if (e.localAsr === "ready") return "local";
  // The browser's service already failed here and no clip route is set up: the download is the way to live words.
  if (e.localAsr === "pending" && e.liveFailed && !canDictate(e)) return "local";
  if (e.speechRecognition && !(e.liveFailed && canDictate(e))) return "live";
  if (canDictate(e)) return "record";
  if (e.localAsr === "pending") return "local";
  return "none";
}
/** The mode that takes over when live captions cannot go on (their model failed to load, or the device is too slow). */
export const voiceInAfterCaptions = (e: VoiceInEnv): VoiceInMode => voiceInMode({ ...e, localAsr: "off" });

/** The stopgap's own end of turn: silence this long after the last words (held after a trailing "and" or "so"). */
export const liveSilenceMs = (words: string): number => (endsOnContinuer(words) ? TURN.continuerSilenceMs : TURN.endSilenceMs);
/** Nothing heard this long ends a listening turn as no speech. */
export const TURN_NO_SPEECH_MS = TURN.noSpeechMs;
/** The longest listening turn, in seconds (live words and the stopgap; a clip keeps its route's own cap). */
export const VOICE_IN_MAX_SECONDS = 30;

/** Voice in's handlers: live words (the whole text, then its tentative tail), the final words, an error, the state. */
export interface ListenHandlers {
  onPartial(text: string, tentative?: string): void;
  onFinal(text: string): void;
  onError(message: string): void;
  onState?(s: "listening" | "transcribing" | "idle"): void;
  /** Speech started (live captions' VAD onset, or the stopgap's first words). */
  onSpeech?(): void;
  /** The microphone's level, 0 to 1, a few times a second (live captions only). */
  onLevel?(level: number): void;
}
export interface Listening { stop(): void; cancel(): void }

/** Live recognition errors that mean the browser's speech service is missing or refused, not the person or the mic. */
export const SERVICE_ERRORS: ReadonlySet<string> = new Set(["network", "service-not-allowed", "language-not-supported"]);
/** The mode to try after live recognition fails with `error`: a clip, when the service is the problem and a route exists. */
export function voiceInFallback(error: string, e: Pick<VoiceInEnv, "hosted" | "dictation" | "mediaRecorder" | "getUserMedia">): VoiceInMode | null {
  return SERVICE_ERRORS.has(error) && canDictate(e) ? "record" : null;
}

/** What the person reads when voice in cannot go on: the reason, then what to do. */
export const VOICE_COPY = {
  none: "Voice is not available in this browser. Type your question instead.",
  noRecorder: "This browser cannot record audio. Type your question instead.",
  noServiceLocal: "This browser has no speech service, and this Weft is not set up to transcribe clips (that needs WEFT_LLM=openai and an OpenAI key). Type your question instead.",
  noService: "This browser has no speech service, and it cannot record a clip here. Type your question instead.",
  switchedToClip: "This browser's speech service is not available here, so voice now records a clip. Press the microphone again to speak, or type.",
  serviceBlocked: "This browser does not allow its speech service here. Type your question instead.",
  language: "This browser's speech service does not take US English. Type your question instead.",
  denied: "The browser did not allow the microphone. Type your question, or allow the microphone and try again.",
  noMic: "No microphone was found. Connect one, or pick one in the browser's settings, then try again, or type.",
  micBusy: "The microphone is busy in another app. Close it there and try again, or type.",
  micFailed: "The microphone stopped working. Check it and try again, or type.",
  noSpeech: "No speech was heard. Try again, or type.",
  unreadable: "The recording could not be read. Try again, or type.",
  tooLong: "The clip was too long. Keep it under 15 seconds, or type.",
  unavailable: "The transcription service is unavailable. Type your question instead.",
  unreachable: "The transcription service could not be reached. Try again, or type.",
  budget: "Voice clips are paused: the spend cap for transcription is used up. Type your question instead.",
  busy: "Too many voice clips in a minute. Wait a moment and try again, or type.",
  failed: "Voice input stopped. Type your question instead.",
  captionsFailed: "Live captions could not load. Your words will appear when you stop.",
  captionsSlow: "Live captions are too slow on this device. Your words will appear when you stop.",
  stopgap: "While live captions get ready, this browser's speech service hears you.",
  moved: "Listening moved to the other microphone button.",
} as const;
/** The first use's download, on the composer while it lasts. */
export const captionsLoading = (pct: number): string => `Getting live captions ready (${pct}%).`;

/** The message for a live recognition error with no clip to fall back to. */
export function liveErrorMessage(error: string, e: Pick<VoiceInEnv, "hosted" | "dictation" | "mediaRecorder" | "getUserMedia">): string {
  switch (error) {
    case "not-allowed": return VOICE_COPY.denied;
    case "no-speech": return VOICE_COPY.noSpeech;
    case "audio-capture": return VOICE_COPY.noMic;
    case "service-not-allowed": return VOICE_COPY.serviceBlocked;
    case "language-not-supported": return VOICE_COPY.language;
    case "network": return !e.hosted && e.mediaRecorder && e.getUserMedia ? VOICE_COPY.noServiceLocal : VOICE_COPY.noService;
    default: return failedWith(error);
  }
}

/** The message when no voice path exists at all (no live recognition, no clip route). */
export function noVoiceMessage(e: VoiceInEnv): string {
  if (e.speechRecognition) return VOICE_COPY.none;
  if (!e.mediaRecorder || !e.getUserMedia) return VOICE_COPY.noRecorder;
  return e.hosted ? VOICE_COPY.none : VOICE_COPY.noServiceLocal;
}

/** The message for a getUserMedia or MediaRecorder failure, by the DOMException's name. */
export function micErrorMessage(name: string | null | undefined): string {
  switch (name) {
    case "NotAllowedError": case "SecurityError": return VOICE_COPY.denied;
    case "NotFoundError": case "OverconstrainedError": return VOICE_COPY.noMic;
    case "NotReadableError": case "AbortError": return VOICE_COPY.micBusy;
    case "NotSupportedError": return VOICE_COPY.noRecorder;
    default: return failedWith(name);
  }
}

/** The message for a refused or failed clip: the route's code (either app's), its HTTP status and its own message. */
export function dictationErrorMessage(f: { code?: string | null; status?: number | null; network?: boolean }): string {
  if (f.network) return VOICE_COPY.unreachable;
  switch (f.code) {
    case "DICTATION_UNREADABLE": return VOICE_COPY.unreadable;
    case "DICTATION_TOO_LONG": return VOICE_COPY.tooLong;
    case "DICTATION_BUDGET": return VOICE_COPY.budget;
    case "DICTATION_RATE_LIMITED": case "RATE_LIMITED": return VOICE_COPY.busy;
    case "DICTATION_UNAVAILABLE": case "DICTATION_DISABLED": return VOICE_COPY.unavailable;
    case "DICTATION_FAILED": return VOICE_COPY.unreachable;
  }
  if (f.status === 429) return VOICE_COPY.busy;
  if (f.status === 413) return VOICE_COPY.tooLong;
  if (f.status === 502 || f.status === 503 || f.status === 504) return VOICE_COPY.unavailable;
  return f.status ? failedWith(`HTTP ${f.status}`) : VOICE_COPY.failed;
}

/** The generic message, with what stopped it when that is a short code (never free text from a page or server). */
function failedWith(what: string | null | undefined): string {
  return what && /^[A-Za-z0-9 -]{1,40}$/.test(what) ? `Voice input stopped (${what}). Type your question instead.` : VOICE_COPY.failed;
}

export interface VoiceOutEnv {
  /** navigator.gpu with an adapter. */
  webgpu: boolean;
  /** The adapter offers 'shader-f16' (the language model's key and value cache is float16). */
  shaderF16: boolean;
  /** WebAssembly JS Promise Integration (the JSPI build of ONNX Runtime Web the in-browser voice runs on). */
  jspi: boolean;
  /** The fixed voice this server ships (public/assist/voice/weft-voice.bin). */
  voiceFile: boolean;
  /** The in-browser voice's model is in Cache Storage already (chatterbox.ts voiceModelCached): no download. */
  modelCached: boolean;
  hosted: boolean;
  /** The local API speaks answers (/v1/health `speech`); the hosted app always has its own route. */
  serverSpeech?: boolean;
  /** A speech synthesis voice the device provides itself. */
  localVoice: boolean;
  /** Engines that failed in this session (a failed download, a session that would not start). */
  failed: ReadonlySet<VoiceOutEngine>;
}
/** The engines to try, in order; empty means no spoken answers here. */
export function voiceOutChain(e: VoiceOutEnv): VoiceOutEngine[] {
  const out: VoiceOutEngine[] = [];
  // This deployment has a server voice: the hosted app always, the local one when health says `speech`.
  const serverVoice = e.hosted || e.serverSpeech === true;
  if (serverVoice && !e.failed.has("server")) out.push("server");
  // Where there is a server voice, the in-browser voice speaks only from the cache, even once the server voice refused
  // (that falls to the browser's own voice): never a 396 MB download just to speak.
  if (e.webgpu && e.shaderF16 && e.jspi && e.voiceFile && (e.modelCached || !serverVoice) && !e.failed.has("chatterbox")) out.push("chatterbox");
  if (e.localVoice && !e.failed.has("browser")) out.push("browser");
  return out;
}

/** A voice the device itself provides (localService), preferring English; null when every voice is a network one. */
export function pickLocalVoice<T extends { localService: boolean; lang: string; default?: boolean }>(voices: readonly T[]): T | null {
  const local = voices.filter((v) => v.localService);
  return local.find((v) => /^en(-|$)/i.test(v.lang) && v.default) ?? local.find((v) => /^en(-|$)/i.test(v.lang)) ?? local[0] ?? null;
}

/** What a spoken answer says: the answer's words without citation chips, ids or markup, cut at a sentence near `max`. */
export function spokenText(answer: string, max: number): string {
  const plain = answer.replace(/\[(?:res|art)_[A-Za-z0-9_]+\]/g, "").replace(/\b[a-z]{2,5}_[A-Za-z0-9_]*\d[A-Za-z0-9_]*\b/g, "").replace(/[*`#_]+/g, "").replace(/\s+/g, " ").trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
  return (end > max * 0.4 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, "")).trim();
}

/**
 * How long a refusal from the speak route keeps the server voice out of the chain: the session for one that lasts
 * (spoken answers turned off or not set up, no lease, a session the Worker no longer knows), until 00:00 UTC for a
 * spent day cap, and only the answer at hand for anything passing (a rate limit, a check to pass, a short pause, one
 * failed call, playback the browser held back). The next answer tries the server voice again.
 */
export function serverRefusalSpan(code: string | null | undefined): "session" | "day" | "answer" {
  if (code === "SPEECH_BUDGET") return "day";
  if (code && ["SPEECH_DISABLED", "SPEECH_UNAVAILABLE", "LEASE_REQUIRED", "LEASE_ENDED", "SESSION_INVALID", "ORIGIN_REFUSED", "NOT_CONFIGURED", "UI_SESSION_REQUIRED"].includes(code)) return "session";
  return "answer";
}

/** The next 00:00 UTC after `now` (ms), when the day's spend caps refill. */
export function nextUtcMidnight(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}
