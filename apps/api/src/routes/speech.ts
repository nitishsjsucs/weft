// POST /_hosted/speak on Node (the web's /api/_hosted/speak through the Next rewrite): the cursor assistant's spoken
// answers on the local app (ext/assist-speech.ts). The same path, request and reply as the hosted route, so the client
// has one path: { text } of at most SPEECH_MAX_CHARS once cleaned goes to OpenAI's speech endpoint (gpt-4o-mini-tts in
// the voice marin, packages/cf-extras speech.ts) with the OpenAI key the API already holds, its cost is reserved and
// settled in the spend ledger like a model call (day and live caps), and the MP3 comes back as audio/mpeg. Only a
// signed-in person through the web app may ask. Neither the text nor the audio is ever logged, stored or put in an
// error. With the scripted provider, another provider or no key, it refuses with 503 SPEECH_UNAVAILABLE, and
// /v1/health says `speech: false`. On the durable platform the extras serve this path, so the API refuses it there.
import { Hono } from "hono";
import { Forbidden, RateLimitExceeded, Unauthorized } from "@weft/contracts";
import { loadSecret } from "@weft/agent";
import { HOSTED_PATHS } from "../../../../packages/contracts/src/ext/cf-hosted";
import { LOCAL_SPEECH_PER_MINUTE, SPEECH_BODY_BYTES, SPEECH_STATUS, type LocalSpeechCode } from "../../../../packages/contracts/src/ext/assist-speech";
import { createSpeech } from "../../../../packages/cf-extras/src/speech";
import { OPENAI_API_BASE } from "../../../../packages/cf-extras/src/gateway";
import { auth, Window } from "../http/auth";
import type { Weft, WeftEnv } from "../http/context";
import { readCapped } from "./dictation";

/** The API's own path: the web's /api prefix is the Next rewrite's. */
export const SPEECH_API_PATH = HOSTED_PATHS.speak.replace(/^\/api/, "");

/**
 * The fetch the speech call uses under tests. Tests never reach OpenAI: in testMode an answer is refused unless a test
 * set this (or WEFT_LIVE_OPENAI=1), as the provider factory refuses a live provider (LIVE_PROVIDER_IN_TEST).
 */
export const speechTestHooks: { fetch: typeof fetch | null } = { fetch: null };

type Availability = { ok: true; apiKey: string } | { ok: false; message: string };

function availability(weft: Weft): Availability {
  if (weft.platform?.kind === "durable") return { ok: false, message: "This app speaks answers at its own front door, not here" };
  const p = weft.provider;
  if (p.id !== "openai" || !p.live) {
    return { ok: false, message: p.id === "scripted" ? "Spoken answers need the OpenAI provider; this API runs the scripted one (start it with WEFT_LLM=openai)" : "Spoken answers need the OpenAI provider (WEFT_LLM=openai)" };
  }
  const apiKey = (() => { try { return loadSecret("OPENAI_API_KEY", weft.platform?.env ?? process.env); } catch { return null; } })();
  return apiKey ? { ok: true, apiKey } : { ok: false, message: "Spoken answers need an OpenAI key (OPENAI_API_KEY or WEFT_SECRETS_FILE)" };
}

/** /v1/health's `speech`: whether an answer sent now would be spoken. A boolean only; no key, no reason. */
export function speechAvailable(weft: Weft): boolean {
  return availability(weft).ok;
}

const windows = new WeakMap<Weft, Window>();
const windowFor = (weft: Weft) => { let w = windows.get(weft); if (!w) { w = new Window(LOCAL_SPEECH_PER_MINUTE); windows.set(weft, w); } return w; };

const TOO_LONG = "A spoken answer is a short text";
const SHAPE = "The body is JSON: { text }";

export function speechRoutes(weft: Weft): Hono<WeftEnv> {
  const r = new Hono<WeftEnv>();
  const refuse = (code: LocalSpeechCode, message: string) =>
    new Response(JSON.stringify({ ok: false, _tag: "SpeechRefusal", code, message }), { status: SPEECH_STATUS[code], headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
  // The same Host, Origin, proxy-secret and API key checks as every /v1 route.
  r.use(SPEECH_API_PATH, auth());
  r.post(SPEECH_API_PATH, async (c) => {
    const session = c.var.session;
    if (!session) throw new Unauthorized();
    // A person in the web app, never an API key or MCP: the answer is spoken to the person who asked.
    if (session.via !== "ui") throw new Forbidden("UI_SESSION_REQUIRED", { code: "UI_SESSION_REQUIRED" });
    const avail = availability(weft);
    if (!avail.ok) return refuse("SPEECH_UNAVAILABLE", avail.message);
    const env = weft.platform?.env ?? process.env;
    const testFetch = speechTestHooks.fetch;
    if (weft.testMode && !testFetch && env.WEFT_LIVE_OPENAI !== "1") return refuse("SPEECH_UNAVAILABLE", "Live speech is off under tests");
    if (!windowFor(weft).take(session.principalId)) throw new RateLimitExceeded("Too many spoken answers in a minute; try again shortly", { code: "SPEECH_RATE_LIMITED" });

    const len = Number(c.req.header("content-length") ?? "NaN");
    if (Number.isFinite(len) && len > SPEECH_BODY_BYTES) return refuse("SPEECH_TOO_LONG", TOO_LONG);
    const raw = await readCapped(c.req.raw.body, SPEECH_BODY_BYTES);
    if (!raw) return refuse("SPEECH_TOO_LONG", TOO_LONG);
    let text: unknown;
    try { text = (JSON.parse(new TextDecoder().decode(raw)) as { text?: unknown } | null)?.text; } catch { return refuse("SPEECH_EMPTY", SHAPE); }
    if (typeof text !== "string") return refuse("SPEECH_EMPTY", SHAPE);

    // A model call: reserved first against the day and live caps (no run), settled at the audio it made.
    const res = await createSpeech({
      openai: { baseURL: OPENAI_API_BASE, apiKey: avail.apiKey, ...(testFetch ? { fetch: testFetch } : {}) },
      spend: weft.ledger, enabled: () => true, signal: c.req.raw.signal,
    }).speak({ text });
    // Spoken answers are never switched off here: a SPEECH_DISABLED is OpenAI refusing the key or the model.
    if (!res.ok) return refuse(res.code === "SPEECH_DISABLED" ? "SPEECH_UNAVAILABLE" : res.code, res.message);
    return new Response(res.audio as Uint8Array<ArrayBuffer>, { headers: { "content-type": res.contentType, "content-length": String(res.audio.byteLength), "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  });
  return r;
}
