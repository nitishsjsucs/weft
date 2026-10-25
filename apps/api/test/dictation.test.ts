// POST /_hosted/dictate on Node (routes/dictation.ts, ext/assist-dictation.ts): the cursor assistant's voice in for
// browsers without a speech service. The scripted provider and a missing key refuse with 503 DICTATION_UNAVAILABLE
// and /v1/health says `dictation: false`; only a signed-in person may send a clip; the clip must be 16 kHz mono 16-bit
// PCM WAV within 16 s and the byte cap; the call goes to OpenAI's transcription endpoint (stubbed here) and its cost
// is reserved and settled in the spend ledger; neither the audio nor the transcript is ever logged.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelProvider } from "@weft/contracts";
import type { WeftSpendLedger } from "@weft/agent";
import { encodePcm16Wav } from "../../../packages/cf-extras/src/wav";
import { LOCAL_DICTATION_MAX_BYTES, LOCAL_DICTATION_MODEL, localDictationUsdMicros } from "../../../packages/contracts/src/ext/assist-dictation";
import { DICTATION_API_PATH, dictationTestHooks } from "../src/routes/dictation";
import { createTestWeft, type TestWeft } from "../src/testing";

const KEY = "sk-test-dictation-0000";
const HEARD = "Where is the audit log for Ruth";

/** A 16-bit PCM WAV of `seconds` of a quiet tone, at any rate and channel count (encodePcm16Wav makes mono only). */
function wav(seconds: number, opts: { rate?: number; channels?: number; bits?: number } = {}): Uint8Array {
  const rate = opts.rate ?? 16_000, channels = opts.channels ?? 1, bits = opts.bits ?? 16;
  if (channels === 1 && bits === 16) return encodePcm16Wav(Float32Array.from({ length: Math.round(seconds * rate) }, (_v, i) => 0.1 * Math.sin(i / 8)), rate);
  const frame = (channels * bits) / 8, n = Math.round(seconds * rate) * frame;
  const out = new Uint8Array(44 + n), dv = new DataView(out.buffer);
  const put = (o: number, s: string) => { for (let i = 0; i < s.length; i++) out[o + i] = s.charCodeAt(i); };
  put(0, "RIFF"); dv.setUint32(4, 36 + n, true); put(8, "WAVE"); put(12, "fmt "); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
  dv.setUint16(22, channels, true); dv.setUint32(24, rate, true); dv.setUint32(28, rate * frame, true); dv.setUint16(32, frame, true); dv.setUint16(34, bits, true);
  put(36, "data"); dv.setUint32(40, n, true);
  return out;
}

const fakeOpenAI: ModelProvider = {
  id: "openai", model: "gpt-5.6-luna", label: "OpenAI gpt-5.6-luna", live: true,
  step: async () => { throw new Error("no model steps in the dictation tests"); },
} as ModelProvider;

interface Sent { url: string; auth: string | null; model: string | null; language: string | null; format: string | null; fileBytes: number }
function stubOpenAI(reply: () => Response): { sent: Sent[] } {
  const sent: Sent[] = [];
  dictationTestHooks.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const form = await req.formData();
    const file = form.get("file") as File | null;
    sent.push({ url: req.url, auth: req.headers.get("authorization"), model: form.get("model") as string | null, language: form.get("language") as string | null, format: form.get("response_format") as string | null, fileBytes: file ? (await file.arrayBuffer()).byteLength : 0 });
    return reply();
  }) as typeof fetch;
  return { sent };
}
const ok = (body: unknown) => () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", "x-request-id": "req_test" } });

async function post(weft: TestWeft, body: Uint8Array | ReadableStream<Uint8Array>, headers: Record<string, string> = weft.uiHeaders("usr_dana")) {
  const res = await weft.app.request(DICTATION_API_PATH, { method: "POST", headers: { "content-type": "audio/wav", ...headers }, body: body as BodyInit, ...(body instanceof ReadableStream ? { duplex: "half" } : {}) } as RequestInit);
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}
const health = async (weft: TestWeft) => (await (await weft.app.request("/v1/health")).json()) as { dictation?: boolean };
const ledgerEntries = (weft: TestWeft) => (weft.ledger as WeftSpendLedger).entries();

afterEach(() => { dictationTestHooks.fetch = null; });

describe("with the scripted provider", () => {
  let weft: TestWeft;
  beforeAll(async () => { weft = await createTestWeft(); });
  afterAll(async () => { await weft.close(); });

  it("health says dictation is off, and a clip is refused with 503 DICTATION_UNAVAILABLE naming what to change", async () => {
    expect((await health(weft)).dictation).toBe(false);
    const { sent } = stubOpenAI(ok({ text: HEARD }));
    const r = await post(weft, wav(1));
    expect(r.status).toBe(503);
    expect(r.json).toMatchObject({ ok: false, code: "DICTATION_UNAVAILABLE" });
    expect(String(r.json.message)).toContain("WEFT_LLM=openai");
    expect(sent).toHaveLength(0);
    expect(ledgerEntries(weft)).toHaveLength(0);
  });
});

describe("with the OpenAI provider", () => {
  let weft: TestWeft;
  beforeAll(async () => {
    vi.stubEnv("WEFT_SECRETS_FILE", "");
    vi.stubEnv("WEFT_DAY_USD_CAP", "2.00");
    vi.stubEnv("WEFT_LIVE_USD_CAP", "0.50");
    weft = await createTestWeft({ provider: fakeOpenAI });
  });
  beforeEach(() => { vi.stubEnv("WEFT_SECRETS_FILE", ""); vi.stubEnv("OPENAI_API_KEY", KEY); });
  afterEach(() => { vi.unstubAllEnvs(); });
  afterAll(async () => { await weft.close(); });

  it("without a key, health says off and a clip is refused before anything is sent", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    expect((await health(weft)).dictation).toBe(false);
    const { sent } = stubOpenAI(ok({ text: HEARD }));
    const r = await post(weft, wav(1));
    expect([r.status, r.json.code]).toEqual([503, "DICTATION_UNAVAILABLE"]);
    expect(String(r.json.message)).toContain("OpenAI key");
    expect(String(r.json.message)).not.toContain(KEY);
    expect(sent).toHaveLength(0);
  });

  it("with a key, health says on (a boolean, no secret), and under tests no live call is made without a stubbed transport", async () => {
    const h = await health(weft);
    expect(h.dictation).toBe(true);
    expect(JSON.stringify(h)).not.toContain(KEY);
    const r = await post(weft, wav(1));
    expect([r.status, r.json.code]).toEqual([503, "DICTATION_UNAVAILABLE"]);
  });

  it("requires a signed-in person through the web app", async () => {
    const { sent } = stubOpenAI(ok({ text: HEARD }));
    expect((await post(weft, wav(1), {})).status).toBe(401);
    expect((await post(weft, wav(1), { "x-weft-principal": "usr_dana", "x-weft-proxy": "not-the-secret" })).status).toBe(401);
    expect((await post(weft, wav(1), { "x-api-key": "weft_sk_unknown" })).status).toBe(401);
    expect((await post(weft, wav(1), { ...weft.uiHeaders("usr_dana"), host: "evil.example" })).status).toBe(403);
    expect((await post(weft, wav(1), { ...weft.uiHeaders("usr_dana"), origin: "http://evil.example" })).status).toBe(403);
    expect(sent).toHaveLength(0);
  });

  it("accepts only 16 kHz mono 16-bit PCM WAV, refused before any call", async () => {
    const { sent } = stubOpenAI(ok({ text: HEARD }));
    const cases: [string, Uint8Array][] = [
      ["not audio", new TextEncoder().encode("hello, this is not a RIFF file at all, just some text bytes padding it out")],
      ["webm", Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, ...new Array(60).fill(0)])],
      ["stereo", wav(1, { channels: 2 })],
      ["44.1 kHz", wav(1, { rate: 44_100 })],
      ["8-bit", wav(1, { bits: 8 })],
      ["no body", new Uint8Array(0)],
    ];
    for (const [name, body] of cases) {
      const r = await post(weft, body);
      expect([name, r.status, r.json.code]).toEqual([name, 400, "DICTATION_UNREADABLE"]);
    }
    expect(sent).toHaveLength(0);
    expect(ledgerEntries(weft)).toHaveLength(0);
  });

  it("refuses a clip over 16 s, and a body over the byte cap with or without a length, before any call", async () => {
    const { sent } = stubOpenAI(ok({ text: HEARD }));
    const long = wav(16.2);
    expect(long.length).toBeLessThan(LOCAL_DICTATION_MAX_BYTES);
    expect(await post(weft, long)).toMatchObject({ status: 413, json: { code: "DICTATION_TOO_LONG" } });
    const huge = wav(17);
    expect(huge.length).toBeGreaterThan(LOCAL_DICTATION_MAX_BYTES);
    expect(await post(weft, huge)).toMatchObject({ status: 413, json: { code: "DICTATION_TOO_LONG" } });
    // A chunked body (no Content-Length) is read only up to the cap.
    const stream = new ReadableStream<Uint8Array>({ start(c) { for (let i = 0; i < huge.length; i += 65_536) c.enqueue(huge.slice(i, i + 65_536)); c.close(); } });
    expect(await post(weft, stream)).toMatchObject({ status: 413, json: { code: "DICTATION_TOO_LONG" } });
    expect(sent).toHaveLength(0);
  });

  it("transcribes a clip with gpt-4o-mini-transcribe in English and records the cost in the spend ledger", async () => {
    const { sent } = stubOpenAI(ok({ text: `  ${HEARD}?\n`, usage: { type: "tokens", input_tokens: 90, output_tokens: 9, total_tokens: 99, input_token_details: { audio_tokens: 90, text_tokens: 0 } } }));
    const clip = wav(3);
    const before = ledgerEntries(weft).length;
    const r = await post(weft, clip);
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ok: true, text: `${HEARD}?`, seconds: 3, neurons: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ url: "https://api.openai.com/v1/audio/transcriptions", auth: `Bearer ${KEY}`, model: LOCAL_DICTATION_MODEL, language: "en", format: "json", fileBytes: clip.length });
    const entries = ledgerEntries(weft).slice(before);
    expect(entries.map((e) => [e.kind, e.model, e.live, e.runId])).toEqual([["reserve", LOCAL_DICTATION_MODEL, true, null], ["settle", LOCAL_DICTATION_MODEL, true, null]]);
    expect(entries[1]!.usdMicros).toBe(localDictationUsdMicros(3, { inputTokens: 90, outputTokens: 9 }));
    // 3 s at $0.003 a minute is 150 micros; 90 input and 9 output tokens at the listed rates are 157.5, so the tokens win.
    expect(entries[1]!.usdMicros).toBe(Math.max(150, Math.ceil(90 * 1.25 + 9 * 5)));
    // The ledger counts it against the day and live caps, like a model call.
    expect(await weft.ledger.spent({ live: true })).toBeGreaterThanOrEqual(entries[1]!.usdMicros);
  });

  it("a clip under 0.1 s is no speech heard: 200 with empty text, nothing reserved or sent", async () => {
    const { sent } = stubOpenAI(ok({ text: HEARD }));
    const before = ledgerEntries(weft).length;
    for (const seconds of [0, 0.05]) {
      expect(await post(weft, wav(seconds))).toMatchObject({ status: 200, json: { ok: true, text: "", seconds: Math.round(seconds * 100) / 100, neurons: 0 } });
    }
    expect(sent).toHaveLength(0);
    expect(ledgerEntries(weft)).toHaveLength(before);
  });

  it("an empty transcript is no speech heard: 200 with empty text", async () => {
    stubOpenAI(ok({ text: "   " }));
    expect(await post(weft, wav(1))).toMatchObject({ status: 200, json: { ok: true, text: "" } });
  });

  it("refuses with 429 DICTATION_BUDGET once the day cap would be crossed, and sends nothing", async () => {
    const { sent } = stubOpenAI(ok({ text: HEARD }));
    const ledger = weft.ledger as WeftSpendLedger;
    const committed = await ledger.committed({ day: new Date().toISOString().slice(0, 10) });
    const fill = await ledger.reserve({ runId: null, usdMicros: ledger.caps.dayUsd * 1e6 - committed.settledMicros - committed.openMicros - 10, model: "gpt-5.6-luna", live: false });
    expect(fill.ok).toBe(true);
    try {
      const r = await post(weft, wav(2));
      expect([r.status, r.json.code]).toEqual([429, "DICTATION_BUDGET"]);
      expect(sent).toHaveLength(0);
    } finally {
      if (fill.ok) await ledger.release(fill.reservationId);
    }
  });

  it("a failed call answers 502 DICTATION_FAILED without OpenAI's text; a refused key answers 503 and is released", async () => {
    stubOpenAI(() => new Response(JSON.stringify({ error: { message: `upstream exploded near ${HEARD}`, type: "server_error" } }), { status: 500, headers: { "content-type": "application/json" } }));
    let before = ledgerEntries(weft).length;
    const failed = await post(weft, wav(2));
    expect([failed.status, failed.json.code]).toEqual([502, "DICTATION_FAILED"]);
    expect(JSON.stringify(failed.json)).not.toContain(HEARD);
    expect(ledgerEntries(weft).slice(before).map((e) => [e.kind, e.usdMicros])).toEqual([["reserve", expect.any(Number)], ["settle", localDictationUsdMicros(2)]]);

    stubOpenAI(() => new Response(JSON.stringify({ error: { message: "Incorrect API key provided", type: "invalid_request_error" } }), { status: 401, headers: { "content-type": "application/json" } }));
    before = ledgerEntries(weft).length;
    const refused = await post(weft, wav(2));
    expect([refused.status, refused.json.code]).toEqual([503, "DICTATION_UNAVAILABLE"]);
    expect(ledgerEntries(weft).slice(before).map((e) => e.kind)).toEqual(["reserve", "release"]);
  });

  it("never logs, stores or echoes the audio or the transcript", async () => {
    const seen: string[] = [];
    const grab = (...a: unknown[]) => { seen.push(a.map((x) => (typeof x === "string" ? x : x instanceof Uint8Array ? Buffer.from(x).toString("latin1") : JSON.stringify(x) ?? String(x))).join(" ")); };
    const spies = [
      ...(["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(grab)),
      vi.spyOn(process.stdout, "write").mockImplementation((s: string | Uint8Array) => { grab(s); return true; }),
      vi.spyOn(process.stderr, "write").mockImplementation((s: string | Uint8Array) => { grab(s); return true; }),
    ];
    try {
      const sam = weft.uiHeaders("usr_sam");
      stubOpenAI(ok({ text: HEARD }));
      expect((await post(weft, wav(1), sam)).json.text).toBe(HEARD);
      stubOpenAI(() => new Response("not json", { status: 502 }));
      expect((await post(weft, wav(1), sam)).status).toBe(502);
      stubOpenAI(() => { throw new Error(`socket closed while sending ${HEARD}`); });
      expect((await post(weft, wav(1), sam)).status).toBe(502);
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
    const all = seen.join("\n");
    expect(all).not.toContain(HEARD);
    expect(all).not.toContain("RIFF");
    // Nothing on disk under the world holds them either: the ledger has the model and the cost only.
    const files: string[] = [];
    const walk = (d: string) => { for (const f of readdirSync(d, { withFileTypes: true })) { const p = join(d, f.name); if (f.isDirectory()) walk(p); else files.push(p); } };
    walk(weft.dataDir);
    for (const f of files) {
      const text = readFileSync(f, "latin1");
      expect(text.includes(HEARD), f).toBe(false);
      if (!/\.db(-wal|-shm)?$/.test(f)) expect(text.includes("RIFF"), f).toBe(false);
    }
    expect(existsSync(join(weft.dataDir, "run", "errors.log"))).toBe(false);
  });

  it("counts clips per person per minute as a backstop", async () => {
    stubOpenAI(ok({ text: HEARD }));
    const statuses: number[] = [];
    for (let i = 0; i < 22; i++) statuses.push((await post(weft, wav(0.2), weft.uiHeaders("usr_theo"))).status);
    expect(statuses.filter((s) => s === 200).length).toBe(20);
    expect(statuses.slice(-1)).toEqual([429]);
  });
});
