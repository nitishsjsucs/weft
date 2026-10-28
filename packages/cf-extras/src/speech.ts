// Spoken answers (the cursor assistant, packages/contracts/src/ext/assist-speech.ts): OpenAI gpt-4o-mini-tts in the
// voice marin speaks a short answer as one MP3, on both apps. The hosted extras call it through AI Gateway with
// weft-core's OpenAI key (gateway.ts openAiTransport, design 5.1 and 5.4); the local API calls it directly with its
// own key (apps/api routes/speech.ts). The text is checked before any model call (at most SPEECH_MAX_CHARS once
// trimmed, so a long answer is never spoken and then refused); the reservation is in USD against the day caps
// (speechReserveMicros: the input bound and the audio at the slowest pace), and the call settles at the audio the
// reply holds (mp3.ts), $0 for a gateway cache hit, $0 for a refused key or request, the audio that had arrived when
// the person stopped it (only the text's input when no reply had started), and the reservation for any other failure,
// since the text may have been billed. Plain fetch, no SDK: the extras import no Weft runtime module
// (design 3.2). Speech has its own `extras.speech` kill flag on the hosted app. Neither the text nor the audio is
// logged or stored; the audio goes back to the person who asked.
import {
  SPEECH_MAX_AUDIO_BYTES, SPEECH_MAX_CHARS, SPEECH_MODEL, speechRequestBody, speechReserveMicros, speechUsdMicros, type SpeechRefusal,
} from "../../contracts/src/ext/assist-speech";
import { AIG_HEADERS } from "../../contracts/src/ext/cf-agent";
import { cleanText } from "./bytes";
import { mp3Seconds } from "./mp3";

export { SPEECH_MAX_AUDIO_BYTES };

export type SpeechResult = { ok: true; audio: Uint8Array; contentType: "audio/mpeg"; chars: number; usdMicros: number } | SpeechRefusal;
export interface Speech { speak(input: { text: string }): Promise<SpeechResult> }

/** Where the request goes and how it is signed: OpenAI itself, or AI Gateway's OpenAI path (gateway.ts openAiTransport). */
export interface OpenAiTransport {
  baseURL: string;
  /** Sent as `Authorization: Bearer`; null when the gateway holds the key (BYOK) or a local stand-in answers. */
  apiKey: string | null;
  headers?: Record<string, string>;
  /** The fetch underneath (tests and the local stand-in; default the global fetch). */
  fetch?: typeof fetch;
}

/** What one call to POST /v1/audio/speech came to. Never the text, the audio's words or OpenAI's error text. */
export type OpenAiSpeechReply =
  | { ok: true; audio: Uint8Array; seconds: number | null; cacheHit: boolean }
  /** config: a refused key or model; invalid: a refused request; unavailable: the service failed or was unreachable. */
  | { ok: false; kind: "config" | "invalid" | "unavailable" | "timeout"; status: number | null }
  /**
   * The caller went away (the person pressed Stop): `seconds` is the audio that had arrived, null when the reply had
   * not started (nothing was made yet, only the text was sent).
   */
  | { ok: false; kind: "aborted"; status: number | null; seconds: number | null };

/** A 600-character answer is about 45 s of audio, made well within this. */
export const SPEECH_TIMEOUT_MS = 30_000;

const joined = (chunks: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(chunks.reduce((t, c) => t + c.byteLength, 0));
  let at = 0;
  for (const ch of chunks) { out.set(ch, at); at += ch.byteLength; }
  return out;
};

/**
 * The body's bytes, or null once more than `max` arrive (the reader is cancelled then). `chunks` holds what arrived,
 * so a read the caller stopped part way still says how much audio was made.
 */
async function readCapped(body: ReadableStream<Uint8Array> | null, max: number, chunks: Uint8Array[] = []): Promise<Uint8Array | null> {
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { await reader.cancel().catch(() => undefined); return null; }
    chunks.push(value);
  }
  return joined(chunks);
}

/** One answer through POST {baseURL}/audio/speech: the model, voice and instructions of speechRequestBody, MP3 back. */
export async function openaiSpeech(t: OpenAiTransport, text: string, opts: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<OpenAiSpeechReply> {
  const ctl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, opts.timeoutMs ?? SPEECH_TIMEOUT_MS);
  const stop = () => ctl.abort();
  if (opts.signal?.aborted) ctl.abort();
  else opts.signal?.addEventListener("abort", stop, { once: true });
  /** The reply's bytes so far; null until its headers came back. */
  let arrived: Uint8Array[] | null = null;
  try {
    const f = t.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
    const res = await f(`${t.baseURL.replace(/\/+$/, "")}/audio/speech`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "audio/mpeg", ...(t.apiKey ? { authorization: `Bearer ${t.apiKey}` } : {}), ...t.headers },
      body: JSON.stringify(speechRequestBody(text)),
      signal: ctl.signal,
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      const s = res.status;
      return { ok: false, kind: s === 401 || s === 403 || s === 404 ? "config" : s === 400 || s === 422 ? "invalid" : "unavailable", status: s };
    }
    if (!(res.headers.get("content-type") ?? "").startsWith("audio/")) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, kind: "unavailable", status: res.status };
    }
    arrived = [];
    const audio = await readCapped(res.body, SPEECH_MAX_AUDIO_BYTES, arrived);
    if (!audio || audio.byteLength === 0) return { ok: false, kind: "unavailable", status: res.status };
    return { ok: true, audio, seconds: mp3Seconds(audio), cacheHit: (res.headers.get(AIG_HEADERS.cacheStatus) ?? "").trim().toUpperCase() === "HIT" };
  } catch {
    if (opts.signal?.aborted && !timedOut) return { ok: false, kind: "aborted", status: null, seconds: arrived ? mp3Seconds(joined(arrived)) ?? 0 : null };
    return { ok: false, kind: timedOut ? "timeout" : "unavailable", status: null };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", stop);
  }
}

/** The ledger a spoken answer is reserved and settled in: SpendDO's on the hosted app, the API's own on Node. */
export interface SpeechSpend {
  reserve(input: { runId: null; usdMicros: number; model: string; live: boolean; world?: string | null; visitor?: string | null; ipHash?: string | null }): Promise<{ ok: true; reservationId: string } | { ok: false; cap: string }>;
  settle(reservationId: string, actualUsdMicros: number): Promise<void>;
}

export interface SpeechDeps {
  /** OpenAI's speech endpoint (through AI Gateway when deployed); null when there is no OpenAI key to call it with. */
  openai: OpenAiTransport | null;
  spend: SpeechSpend;
  enabled: () => boolean | Promise<boolean>;
  /** Who the hosted app charges: the visitor's world, the visitor and the IP hash. */
  charge?: { world?: string | null; visitor?: string | null; ipHash?: string | null };
  /** The caller went away (the person pressed Stop): the call is cancelled. */
  signal?: AbortSignal;
}

/** The text as it is spoken: control characters out, whitespace collapsed, trimmed. */
export function speechText(text: unknown): string {
  return typeof text === "string" ? cleanText(text, SPEECH_MAX_CHARS * 4).replace(/\s+/g, " ").trim() : "";
}

const refusal = (code: SpeechRefusal["code"], message: string): SpeechRefusal => ({ ok: false, code, message });

export function createSpeech(deps: SpeechDeps): Speech {
  return {
    async speak(input): Promise<SpeechResult> {
      if (!(await deps.enabled())) return refusal("SPEECH_DISABLED", "Spoken answers are switched off");
      const text = speechText(input.text);
      if (!text) return refusal("SPEECH_EMPTY", "There is nothing to say");
      if (text.length > SPEECH_MAX_CHARS) return refusal("SPEECH_TOO_LONG", `Spoken answers are at most ${SPEECH_MAX_CHARS} characters`);
      if (!deps.openai) return refusal("SPEECH_DISABLED", "Spoken answers are not available here");
      const reserved = speechReserveMicros(text);
      const c = deps.charge;
      const rsv = await deps.spend.reserve({ runId: null, usdMicros: reserved, model: SPEECH_MODEL, live: true, ...(c ? { world: c.world ?? null, visitor: c.visitor ?? null, ipHash: c.ipHash ?? null } : {}) });
      if (!rsv.ok) return refusal("SPEECH_BUDGET", rsv.cap === "live" ? "The live spend cap is used up; spoken answers are off until it is raised" : "Today's spend cap is used up; spoken answers are back after 00:00 UTC");
      const r = await openaiSpeech(deps.openai, text, deps.signal ? { signal: deps.signal } : {});
      // Stopped by the person: the audio made so far, or only the text sent when the reply had not started.
      const cost = r.ok ? (r.cacheHit ? 0 : r.seconds === null ? reserved : speechUsdMicros(text, r.seconds))
        : r.kind === "aborted" ? speechUsdMicros(text, r.seconds ?? 0)
          : r.kind === "config" || r.kind === "invalid" ? 0 : reserved;
      await deps.spend.settle(rsv.reservationId, cost);
      if (!r.ok) return r.kind === "config" ? refusal("SPEECH_DISABLED", "OpenAI refused the key or the speech model") : refusal("SPEECH_FAILED", "The answer could not be spoken right now");
      return { ok: true, audio: r.audio, contentType: "audio/mpeg", chars: text.length, usdMicros: cost };
    },
  };
}
