// POST /_hosted/dictate on Node (the web's /api/_hosted/dictate through the Next rewrite): the cursor assistant's voice
// in for browsers without a working speech service (research/cursor-assistant.md 7.8, ext/assist-dictation.ts). The
// same path, request and DictationResult as the hosted route, so the client has one path: a 16 kHz mono 16-bit PCM
// WAV clip of at most 16 s goes to OpenAI's transcription endpoint with the OpenAI key the API already holds, its cost
// is reserved and settled in the spend ledger like a model call (day and live caps), and the text comes back. Only a
// signed-in person through the web app may send one. Neither the audio nor the transcript is ever logged, stored or
// put in an error. With the scripted provider, another provider or no key, it refuses with 503
// DICTATION_UNAVAILABLE, and /v1/health says `dictation: false`. On the durable platform the front Worker serves
// this path itself (Workers AI whisper), so the API refuses it there.
import { Hono } from "hono";
import { Forbidden, RateLimitExceeded, Unauthorized } from "@weft/contracts";
import { loadSecret, openaiTranscribe } from "@weft/agent";
import { HOSTED_PATHS } from "../../../../packages/contracts/src/ext/cf-hosted";
import {
  LOCAL_DICTATION_FORMAT, LOCAL_DICTATION_LANGUAGE, LOCAL_DICTATION_MAX_BYTES, LOCAL_DICTATION_MAX_SECONDS, LOCAL_DICTATION_MAX_TEXT,
  LOCAL_DICTATION_MODEL, LOCAL_DICTATION_PER_MINUTE, LOCAL_DICTATION_STATUS, localDictationReserveMicros, localDictationUsdMicros, type DictationCode,
} from "../../../../packages/contracts/src/ext/assist-dictation";
import { pcmWavInfo } from "../../../../packages/cf-extras/src/wav";
import { auth, Window } from "../http/auth";
import type { Weft, WeftEnv } from "../http/context";

/** The API's own path: the web's /api prefix is the Next rewrite's. */
export const DICTATION_API_PATH = HOSTED_PATHS.dictate.replace(/^\/api/, "");

/**
 * The fetch the transcription call uses under tests. Tests never reach OpenAI: in testMode a clip is refused unless a
 * test set this (or WEFT_LIVE_OPENAI=1), as the provider factory refuses a live provider (LIVE_PROVIDER_IN_TEST).
 */
export const dictationTestHooks: { fetch: typeof fetch | null } = { fetch: null };

type Availability = { ok: true; apiKey: string } | { ok: false; message: string };

function availability(weft: Weft): Availability {
  if (weft.platform?.kind === "durable") return { ok: false, message: "This app transcribes clips at its own front door, not here" };
  const p = weft.provider;
  if (p.id !== "openai" || !p.live) {
    return { ok: false, message: p.id === "scripted" ? "Voice transcription needs the OpenAI provider; this API runs the scripted one (start it with WEFT_LLM=openai)" : "Voice transcription needs the OpenAI provider (WEFT_LLM=openai)" };
  }
  const apiKey = (() => { try { return loadSecret("OPENAI_API_KEY", weft.platform?.env ?? process.env); } catch { return null; } })();
  return apiKey ? { ok: true, apiKey } : { ok: false, message: "Voice transcription needs an OpenAI key (OPENAI_API_KEY or WEFT_SECRETS_FILE)" };
}

/** /v1/health's `dictation`: whether a clip sent now would be transcribed. A boolean only; no key, no reason. */
export function dictationAvailable(weft: Weft): boolean {
  return availability(weft).ok;
}

const windows = new WeakMap<Weft, Window>();
const windowFor = (weft: Weft) => { let w = windows.get(weft); if (!w) { w = new Window(LOCAL_DICTATION_PER_MINUTE); windows.set(weft, w); } return w; };

/** The body's bytes, or null once more than `max` arrive (the reader is cancelled then; as integrations.ts reads webhooks). */
export async function readCapped(body: ReadableStream<Uint8Array> | null, max: number): Promise<Uint8Array | null> {
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { await reader.cancel().catch(() => undefined); return null; }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const ch of chunks) { out.set(ch, at); at += ch.byteLength; }
  return out;
}

const TOO_LONG = `Clips are at most ${LOCAL_DICTATION_MAX_SECONDS} seconds`;
const FORMAT = "Send the clip as 16 kHz mono 16-bit PCM WAV";
const round2 = (n: number) => Math.round(n * 100) / 100;

export function dictationRoutes(weft: Weft): Hono<WeftEnv> {
  const r = new Hono<WeftEnv>();
  const refuse = (code: DictationCode, message: string) =>
    new Response(JSON.stringify({ ok: false, _tag: "DictationRefusal", code, message }), { status: LOCAL_DICTATION_STATUS[code], headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
  // The same Host, Origin, proxy-secret and API key checks as every /v1 route.
  r.use(DICTATION_API_PATH, auth());
  r.post(DICTATION_API_PATH, async (c) => {
    const session = c.var.session;
    if (!session) throw new Unauthorized();
    // A person in the web app, never an API key or MCP: the clip is the person's own voice.
    if (session.via !== "ui") throw new Forbidden("UI_SESSION_REQUIRED", { code: "UI_SESSION_REQUIRED" });
    const avail = availability(weft);
    if (!avail.ok) return refuse("DICTATION_UNAVAILABLE", avail.message);
    const env = weft.platform?.env ?? process.env;
    const testFetch = dictationTestHooks.fetch;
    if (weft.testMode && !testFetch && env.WEFT_LIVE_OPENAI !== "1") return refuse("DICTATION_UNAVAILABLE", "Live transcription is off under tests");
    if (!windowFor(weft).take(session.principalId)) throw new RateLimitExceeded("Too many voice clips in a minute; try again shortly", { code: "DICTATION_RATE_LIMITED" });

    const len = Number(c.req.header("content-length") ?? "NaN");
    if (Number.isFinite(len) && len > LOCAL_DICTATION_MAX_BYTES) return refuse("DICTATION_TOO_LONG", TOO_LONG);
    const audio = await readCapped(c.req.raw.body, LOCAL_DICTATION_MAX_BYTES);
    if (!audio) return refuse("DICTATION_TOO_LONG", TOO_LONG);
    const info = audio.length ? pcmWavInfo(audio) : null;
    if (!info) return refuse("DICTATION_UNREADABLE", FORMAT);
    if (info.format !== "pcm" || info.sampleRate !== LOCAL_DICTATION_FORMAT.sampleRate || info.channels !== LOCAL_DICTATION_FORMAT.channels || info.bitsPerSample !== LOCAL_DICTATION_FORMAT.bitsPerSample) {
      return refuse("DICTATION_UNREADABLE", FORMAT);
    }
    if (info.seconds > LOCAL_DICTATION_MAX_SECONDS) return refuse("DICTATION_TOO_LONG", TOO_LONG);
    // A clip too short to hold a word (a double tap on the mic) is no speech heard, as an empty transcript is: nothing
    // is reserved or sent.
    if (info.seconds < 0.1) return c.json({ ok: true, text: "", seconds: round2(info.seconds), neurons: 0 }, 200, { "cache-control": "no-store" });

    // A model call: reserved first against the day and live caps (no run), settled at what it used.
    const rsv = await weft.ledger.reserve({ runId: null, usdMicros: localDictationReserveMicros(info.seconds), model: LOCAL_DICTATION_MODEL, live: true });
    if (!rsv.ok) return refuse("DICTATION_BUDGET", rsv.cap === "live" ? "The live spend cap is used up; voice clips are off until it is raised" : "Today's spend cap is used up; voice clips are back after 00:00 UTC");
    const res = await openaiTranscribe({
      apiKey: avail.apiKey, audio, model: LOCAL_DICTATION_MODEL, language: LOCAL_DICTATION_LANGUAGE, signal: c.req.raw.signal,
      ...(testFetch ? { fetch: testFetch } : {}),
    }).catch(() => ({ ok: false as const, kind: "unavailable" as const, status: null, requestId: null }));
    if (!res.ok) {
      // A refused key or request is never billed; a failure after the clip was sent may have been, so it settles at
      // the clip's length.
      if (res.kind === "config" || res.kind === "invalid") await weft.ledger.release(rsv.reservationId);
      else await weft.ledger.settle(rsv.reservationId, localDictationUsdMicros(info.seconds));
      if (res.kind === "config") return refuse("DICTATION_UNAVAILABLE", "OpenAI refused the key or the transcription model");
      if (res.kind === "invalid") return refuse("DICTATION_UNREADABLE", "OpenAI could not read the clip");
      return refuse("DICTATION_FAILED", res.kind === "timeout" ? "The transcription service took too long" : "The transcription service could not be reached");
    }
    await weft.ledger.settle(rsv.reservationId, localDictationUsdMicros(info.seconds, res.usage));
    const text = res.text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, LOCAL_DICTATION_MAX_TEXT);
    // An empty text is no speech heard: the client says so (the hosted route's DictationResult shape; no neurons here).
    return c.json({ ok: true, text, seconds: round2(info.seconds), neurons: 0 }, 200, { "cache-control": "no-store" });
  });
  return r;
}
