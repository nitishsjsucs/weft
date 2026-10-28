// The cursor assistant's spoken answers (ext/assist.ts re-exports these): OpenAI gpt-4o-mini-tts in the voice marin,
// behind POST HOSTED_PATHS.speak (cf-hosted.ts) on both apps. The hosted app's extras call it through AI Gateway with
// weft-core's OpenAI key (packages/cf-extras speech.ts); the local API calls it with its own key when it runs the
// OpenAI provider (apps/api routes/speech.ts). Nitish chose the model, the voice and the instructions on 2026-10-27
// after hearing samples; they replaced Deepgram Aura-2 on Workers AI, whose neuron share left about one spoken answer a
// day. Constants, types and pure helpers only, with no zod, so the extras Worker that serves the route imports nothing
// heavy.

/**
 * OpenAI's smaller text to speech model ($0.60 per million text input tokens and $12 per million audio output tokens,
 * about $0.015 a minute; OpenAI pricing page, 2026-10-27). OpenAI retires it on 2027-01-06 (SPEECH_MODEL_RETIRES):
 * spoken answers must move to its successor before then.
 */
export const SPEECH_MODEL = "gpt-4o-mini-tts";
export const SPEECH_MODEL_RETIRES = "2027-01-06";
/** A fixed voice. */
export const SPEECH_VOICE = "marin";
/** How the voice speaks, sent with every answer. */
export const SPEECH_INSTRUCTIONS = "Speak as a warm, friendly colleague helping with payroll. Natural conversational intonation with gentle rises and falls, light emphasis on names, numbers and deadlines, a relaxed clear pace, and short pauses between sentences.";
/** The reply is one MP3 the browser plays once it has all of it. */
export const SPEECH_FORMAT = "mp3";
/** At most this much of an answer is spoken: a 2 to 4 sentence summary (the client cuts at a sentence near it). */
export const SPEECH_MAX_CHARS = 600;
/** The speak route's body cap: { text } of SPEECH_MAX_CHARS, escaped, needs far less. */
export const SPEECH_BODY_BYTES = 8_192;
/** More audio than a 600-character answer ever makes (a minute of MP3 at 160 kbps is 1.2 MB): a bigger reply is refused. */
export const SPEECH_MAX_AUDIO_BYTES = 4 * 1024 * 1024;

/** The request body both apps send to POST /v1/audio/speech. */
export function speechRequestBody(text: string): { model: string; voice: string; input: string; instructions: string; response_format: string } {
  return { model: SPEECH_MODEL, voice: SPEECH_VOICE, input: text, instructions: SPEECH_INSTRUCTIONS, response_format: SPEECH_FORMAT };
}

/**
 * The pricing page's figures (2026-10-27). Its estimate of about $0.015 a minute is 1,250 audio tokens a minute at $12
 * per million, which is how the ledger counts the audio: the binary reply reports no usage, so the audio is measured
 * from the MP3 itself.
 */
export const SPEECH_PRICES = { textInPerM: 0.6, audioOutPerM: 12, audioTokensPerMinute: 1_250 } as const;
/** The slowest pace the reservation allows for (a relaxed pace with pauses is about 13 characters a second). */
export const SPEECH_SLOWEST_CHARS_PER_SECOND = 8;

const utf8 = (s: string) => new TextEncoder().encode(s).length;
/** A byte-level tokenizer never makes more tokens than a text has bytes: the text and the instructions. */
export const speechInputTokens = (text: string): number => utf8(text) + utf8(SPEECH_INSTRUCTIONS);
const audioMicros = (seconds: number) => Math.ceil((Math.max(0, seconds) / 60) * SPEECH_PRICES.audioTokensPerMinute) * SPEECH_PRICES.audioOutPerM;

/** The reservation before the call, in USD micros: the input bound and the audio at the slowest pace, plus 2 s. */
export function speechReserveMicros(text: string): number {
  const seconds = text.length / SPEECH_SLOWEST_CHARS_PER_SECOND + 2;
  return Math.max(1, Math.ceil(speechInputTokens(text) * SPEECH_PRICES.textInPerM + audioMicros(seconds)));
}
/** The ledger's figure after the call, in USD micros: the input bound and the audio the reply holds. */
export function speechUsdMicros(text: string, seconds: number): number {
  return Math.max(1, Math.ceil(speechInputTokens(text) * SPEECH_PRICES.textInPerM + audioMicros(seconds)));
}

/**
 * Refusal codes. Both apps: SPEECH_DISABLED (switched off, or no OpenAI key on the hosted app), SPEECH_BUDGET (a
 * spend cap), SPEECH_TOO_LONG, SPEECH_EMPTY, SPEECH_FAILED (the call to OpenAI failed). The local route adds
 * SPEECH_UNAVAILABLE (the scripted provider, another provider, or no OpenAI key) and SPEECH_RATE_LIMITED (its
 * per-minute backstop).
 */
export type SpeechCode = "SPEECH_DISABLED" | "SPEECH_BUDGET" | "SPEECH_TOO_LONG" | "SPEECH_EMPTY" | "SPEECH_FAILED";
export type LocalSpeechCode = SpeechCode | "SPEECH_UNAVAILABLE" | "SPEECH_RATE_LIMITED";
export type SpeechRefusal = { ok: false; code: SpeechCode; message: string };
/** The speak route answers audio/mpeg on success, else this JSON. */
export interface SpeechInput { text: string }
/** The HTTP status of each refusal (the hosted route's extras-http.ts uses the same). */
export const SPEECH_STATUS: Record<LocalSpeechCode, number> = {
  SPEECH_EMPTY: 400, SPEECH_TOO_LONG: 413, SPEECH_BUDGET: 429, SPEECH_RATE_LIMITED: 429, SPEECH_DISABLED: 503, SPEECH_UNAVAILABLE: 503, SPEECH_FAILED: 502,
};

/** Spoken answers per person per minute on the local route: a coarse backstop, the spend caps are the real limit. */
export const LOCAL_SPEECH_PER_MINUTE = 20;
/** Additive /v1/health field on Node: whether the API's own speak route will speak. No secret, no reason. */
export interface HealthSpeechFields { speech: boolean }
