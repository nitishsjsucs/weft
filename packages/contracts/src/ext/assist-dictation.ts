// The cursor assistant's voice in on the local app (research/cursor-assistant.md 7.8; additive). A browser without a
// working speech service (a Chromium build without Google's, such as Helium) records a clip of at most 15 s as 16 kHz
// mono 16-bit PCM WAV and sends it to the local API at the hosted dictation path (HOSTED_PATHS.dictate), so one client
// path serves both apps. The local API transcribes it with OpenAI's transcription endpoint and the OpenAI key it
// already holds, records the cost in the spend ledger and answers the hosted route's DictationResult. Nitish approved
// sending this audio to OpenAI for this purpose only (2026-10-25). Constants, types and pure helpers only.

/**
 * OpenAI's smaller transcription model: about $0.003 a minute (OpenAI pricing page, 2026-10-25). Its model page marks
 * it deprecated with no shutdown date; the pricing page also lists gpt-transcribe at about $0.0045 a minute.
 */
export const LOCAL_DICTATION_MODEL = "gpt-4o-mini-transcribe";
export const LOCAL_DICTATION_LANGUAGE = "en";
/** The client stops a clip at 15 s; a recorder stops a little late, so the route accepts up to 16 s. */
export const LOCAL_DICTATION_MAX_SECONDS = 16;
/** The one format the route accepts: what toDictationWav makes. */
export const LOCAL_DICTATION_FORMAT = { sampleRate: 16_000, channels: 1, bitsPerSample: 16 } as const;
/** 16 s of 16 kHz mono 16-bit PCM is 512,044 bytes; a little room for a chunk a writer adds, and no more. */
export const LOCAL_DICTATION_MAX_BYTES = 520_000;
/** Characters of transcript returned (a 16 s clip is far less). */
export const LOCAL_DICTATION_MAX_TEXT = 2_000;
/** Clips per minute per person: a coarse backstop, the spend caps are the real limit. */
export const LOCAL_DICTATION_PER_MINUTE = 20;

/** The pricing page's figures (2026-10-25): $1.25 input and $5.00 output per million tokens, about $0.003 a minute. */
export const LOCAL_DICTATION_PRICES = { inPerM: 1.25, outPerM: 5, usdPerMinute: 0.003 } as const;

/** What the transcription endpoint reports it used, when it reports tokens. */
export interface TranscriptionUsage { inputTokens: number; outputTokens: number }

/**
 * The ledger's figure for one clip, in USD micros: the larger of the per-minute estimate for its length and the
 * reported tokens at the listed rates, so the ledger never records less than the call used. The reservation is the
 * estimate at twice the per-minute rate, which also covers a response with no usage.
 */
export function localDictationUsdMicros(seconds: number, usage?: TranscriptionUsage | null): number {
  const byLength = (Math.max(0, seconds) / 60) * LOCAL_DICTATION_PRICES.usdPerMinute * 1e6;
  const byTokens = usage ? (Math.max(0, usage.inputTokens) * LOCAL_DICTATION_PRICES.inPerM + Math.max(0, usage.outputTokens) * LOCAL_DICTATION_PRICES.outPerM) : 0;
  return Math.max(1, Math.ceil(Math.max(byLength, byTokens)));
}
export function localDictationReserveMicros(seconds: number): number {
  return Math.max(1, Math.ceil((Math.max(0, seconds) / 60) * LOCAL_DICTATION_PRICES.usdPerMinute * 2 * 1e6));
}

/**
 * Refusal codes of the local route beyond the hosted ones (cf-extras.ts DictationResult): DICTATION_UNAVAILABLE when
 * the API runs the scripted provider, another provider, or has no OpenAI key; DICTATION_FAILED when the call to
 * OpenAI failed; DICTATION_RATE_LIMITED for the per-minute backstop.
 */
export const LOCAL_DICTATION_CODES = ["DICTATION_UNAVAILABLE", "DICTATION_FAILED", "DICTATION_RATE_LIMITED"] as const;
export type LocalDictationCode = (typeof LOCAL_DICTATION_CODES)[number];
/** Every refusal code the client may get from either app's dictation route. */
export type DictationCode = LocalDictationCode | "DICTATION_DISABLED" | "DICTATION_BUDGET" | "DICTATION_TOO_LONG" | "DICTATION_UNREADABLE";

/** The HTTP status of each refusal on the local route (the hosted route answers 200 with ok false). */
export const LOCAL_DICTATION_STATUS: Record<DictationCode, number> = {
  DICTATION_UNREADABLE: 400, DICTATION_TOO_LONG: 413, DICTATION_BUDGET: 429, DICTATION_RATE_LIMITED: 429,
  DICTATION_DISABLED: 503, DICTATION_UNAVAILABLE: 503, DICTATION_FAILED: 502,
};

/** Additive /v1/health field on Node: whether the API's own dictation route will transcribe. No secret, no reason. */
export interface HealthDictationFields { dictation: boolean }
