// POST /_hosted/speak on Node (routes/speech.ts, ext/assist-speech.ts): the cursor assistant's spoken answers on the
// local app. The scripted provider and a missing key refuse with 503 SPEECH_UNAVAILABLE and /v1/health says
// `speech: false`; only a signed-in person may ask; the text is { text } within the byte cap and SPEECH_MAX_CHARS once
// cleaned; the call goes to OpenAI's speech endpoint (stubbed here) with gpt-4o-mini-tts in marin, and its cost is
// reserved and settled in the spend ledger; neither the text nor the audio is ever logged.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelProvider } from "@weft/contracts";
import type { WeftSpendLedger } from "@weft/agent";
import { mp3Seconds, silentMp3 } from "../../../packages/cf-extras/src/mp3";
import {
  SPEECH_BODY_BYTES, SPEECH_INSTRUCTIONS, SPEECH_MAX_CHARS, SPEECH_MODEL, SPEECH_VOICE, speechReserveMicros, speechUsdMicros,
} from "../../../packages/contracts/src/ext/assist-speech";
import { SPEECH_API_PATH, speechTestHooks } from "../src/routes/speech";
import { createTestWeft, type TestWeft } from "../src/testing";

const KEY = "sk-test-speech-0000";
const SAID = "Four paychecks for Ruth need review before Friday.";

const fakeOpenAI: ModelProvider = {
  id: "openai", model: "gpt-5.6-luna", label: "OpenAI gpt-5.6-luna", live: true,
  step: async () => { throw new Error("no model steps in the speech tests"); },
} as ModelProvider;

interface Sent { url: string; auth: string | null; body: Record<string, unknown> }
function stubOpenAI(reply: () => Response): { sent: Sent[] } {
  const sent: Sent[] = [];
  speechTestHooks.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    sent.push({ url: req.url, auth: req.headers.get("authorization"), body: (await req.json()) as Record<string, unknown> });
    return reply();
  }) as typeof fetch;
  return { sent };
}
const mp3 = (seconds: number) => () => new Response(silentMp3(seconds) as Uint8Array<ArrayBuffer>, { status: 200, headers: { "content-type": "audio/mpeg", "x-request-id": "req_test" } });

async function post(weft: TestWeft, body: string | ReadableStream<Uint8Array>, headers: Record<string, string> = weft.uiHeaders("usr_dana")) {
  const res = await weft.app.request(SPEECH_API_PATH, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: body as BodyInit, ...(body instanceof ReadableStream ? { duplex: "half" } : {}) } as RequestInit);
  const type = res.headers.get("content-type") ?? "";
  return { status: res.status, type, audio: type.startsWith("audio/") ? new Uint8Array(await res.arrayBuffer()) : null, json: type.startsWith("application/json") ? ((await res.json()) as Record<string, unknown>) : null };
}
const say = (text: unknown) => JSON.stringify({ text });
const health = async (weft: TestWeft) => (await (await weft.app.request("/v1/health")).json()) as { speech?: boolean; dictation?: boolean };
const ledgerEntries = (weft: TestWeft) => (weft.ledger as WeftSpendLedger).entries();

afterEach(() => { speechTestHooks.fetch = null; });

describe("with the scripted provider", () => {
  let weft: TestWeft;
  beforeAll(async () => { weft = await createTestWeft(); });
  afterAll(async () => { await weft.close(); });

  it("health says speech is off, and an answer is refused with 503 SPEECH_UNAVAILABLE naming what to change", async () => {
    expect((await health(weft)).speech).toBe(false);
    const { sent } = stubOpenAI(mp3(2));
    const r = await post(weft, say(SAID));
    expect(r.status).toBe(503);
    expect(r.json).toMatchObject({ ok: false, code: "SPEECH_UNAVAILABLE" });
    expect(String(r.json?.message)).toContain("WEFT_LLM=openai");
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

  it("without a key, health says off and an answer is refused before anything is sent", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    expect((await health(weft)).speech).toBe(false);
    const { sent } = stubOpenAI(mp3(2));
    const r = await post(weft, say(SAID));
    expect([r.status, r.json?.code]).toEqual([503, "SPEECH_UNAVAILABLE"]);
    expect(String(r.json?.message)).toContain("OpenAI key");
    expect(sent).toHaveLength(0);
  });

  it("with a key, health says on (a boolean, no secret), and under tests no live call is made without a stubbed transport", async () => {
    const h = await health(weft);
    expect(h.speech).toBe(true);
    expect(JSON.stringify(h)).not.toContain(KEY);
    const r = await post(weft, say(SAID));
    expect([r.status, r.json?.code]).toEqual([503, "SPEECH_UNAVAILABLE"]);
  });

  it("requires a signed-in person through the web app", async () => {
    const { sent } = stubOpenAI(mp3(2));
    expect((await post(weft, say(SAID), {})).status).toBe(401);
    expect((await post(weft, say(SAID), { "x-weft-principal": "usr_dana", "x-weft-proxy": "not-the-secret" })).status).toBe(401);
    expect((await post(weft, say(SAID), { "x-api-key": "weft_sk_unknown" })).status).toBe(401);
    expect((await post(weft, say(SAID), { ...weft.uiHeaders("usr_dana"), host: "evil.example" })).status).toBe(403);
    expect((await post(weft, say(SAID), { ...weft.uiHeaders("usr_dana"), origin: "http://evil.example" })).status).toBe(403);
    expect(sent).toHaveLength(0);
  });

  it("speaks an answer with gpt-4o-mini-tts in marin as audio/mpeg, and records its cost in the spend ledger", async () => {
    const { sent } = stubOpenAI(mp3(3));
    const before = ledgerEntries(weft).length;
    const r = await post(weft, say(`  ${SAID}\n`));
    expect(r.status).toBe(200);
    expect(r.type).toBe("audio/mpeg");
    expect(r.audio && [...r.audio]).toEqual([...silentMp3(3)]);
    expect(sent).toEqual([{ url: "https://api.openai.com/v1/audio/speech", auth: `Bearer ${KEY}`, body: { model: SPEECH_MODEL, voice: SPEECH_VOICE, input: SAID, instructions: SPEECH_INSTRUCTIONS, response_format: "mp3" } }]);
    const entries = ledgerEntries(weft).slice(before);
    expect(entries.map((e) => [e.kind, e.model, e.live, e.runId])).toEqual([["reserve", SPEECH_MODEL, true, null], ["settle", SPEECH_MODEL, true, null]]);
    expect(entries.map((e) => e.usdMicros)).toEqual([speechReserveMicros(SAID), speechUsdMicros(SAID, 3)]);
    // The ledger counts it against the day and live caps, like a model call.
    expect(await weft.ledger.spent({ live: true })).toBeGreaterThanOrEqual(entries[1]!.usdMicros);
  });

  it("takes a 2 to 4 sentence summary, and refuses an empty or too long text and an oversized body before any call", async () => {
    const { sent } = stubOpenAI(mp3(20));
    const summary = "Payroll for October is ready to review. Four paychecks changed since September, two for overtime and two for new hires. Approve it by Thursday at 5 pm so pay lands on Friday. Ruth Okafor's bonus is still waiting on your decision.";
    expect(summary.length).toBeGreaterThan(180);
    expect((await post(weft, say(summary))).status).toBe(200);
    expect(sent).toHaveLength(1);
    const before = ledgerEntries(weft).length;
    for (const [name, body, status, code] of [
      ["blank", say(" \n "), 400, "SPEECH_EMPTY"],
      ["not a string", say(42), 400, "SPEECH_EMPTY"],
      ["not json", "speak this", 400, "SPEECH_EMPTY"],
      ["over the limit", say("y".repeat(SPEECH_MAX_CHARS + 1)), 413, "SPEECH_TOO_LONG"],
      ["over the byte cap", say("y".repeat(SPEECH_BODY_BYTES)), 413, "SPEECH_TOO_LONG"],
    ] as const) {
      const r = await post(weft, body);
      expect([name, r.status, r.json?.code]).toEqual([name, status, code]);
    }
    // A chunked body (no Content-Length) is read only up to the cap.
    const big = new TextEncoder().encode(say("z".repeat(SPEECH_BODY_BYTES * 4)));
    const stream = new ReadableStream<Uint8Array>({ start(c) { for (let i = 0; i < big.length; i += 4_096) c.enqueue(big.slice(i, i + 4_096)); c.close(); } });
    expect(await post(weft, stream)).toMatchObject({ status: 413, json: { code: "SPEECH_TOO_LONG" } });
    expect(sent).toHaveLength(1);
    expect(ledgerEntries(weft)).toHaveLength(before);
  });

  it("refuses with 429 SPEECH_BUDGET once the day cap would be crossed, and sends nothing", async () => {
    const { sent } = stubOpenAI(mp3(2));
    const ledger = weft.ledger as WeftSpendLedger;
    const committed = await ledger.committed({ day: new Date().toISOString().slice(0, 10) });
    const fill = await ledger.reserve({ runId: null, usdMicros: ledger.caps.dayUsd * 1e6 - committed.settledMicros - committed.openMicros - 10, model: "gpt-5.6-luna", live: false });
    expect(fill.ok).toBe(true);
    try {
      const r = await post(weft, say(SAID));
      expect([r.status, r.json?.code]).toEqual([429, "SPEECH_BUDGET"]);
      expect(sent).toHaveLength(0);
    } finally {
      if (fill.ok) await ledger.release(fill.reservationId);
    }
  });

  it("a failed call answers 502 SPEECH_FAILED settled at the reservation; a refused key answers 503 and costs nothing", async () => {
    stubOpenAI(() => new Response(JSON.stringify({ error: { message: `upstream exploded near ${SAID}`, type: "server_error" } }), { status: 500, headers: { "content-type": "application/json" } }));
    let before = ledgerEntries(weft).length;
    const failed = await post(weft, say(SAID));
    expect([failed.status, failed.json?.code]).toEqual([502, "SPEECH_FAILED"]);
    expect(JSON.stringify(failed.json)).not.toContain(SAID);
    expect(ledgerEntries(weft).slice(before).map((e) => [e.kind, e.usdMicros])).toEqual([["reserve", speechReserveMicros(SAID)], ["settle", speechReserveMicros(SAID)]]);

    stubOpenAI(() => new Response(JSON.stringify({ error: { message: "Incorrect API key provided", type: "invalid_request_error" } }), { status: 401, headers: { "content-type": "application/json" } }));
    before = ledgerEntries(weft).length;
    const refused = await post(weft, say(SAID));
    expect([refused.status, refused.json?.code]).toEqual([503, "SPEECH_UNAVAILABLE"]);
    expect(ledgerEntries(weft).slice(before).map((e) => [e.kind, e.usdMicros])).toEqual([["reserve", speechReserveMicros(SAID)], ["settle", 0]]);
  });

  it("a Stop settles at what was made: only the text before the reply started, the audio that had arrived after", async () => {
    // Stop is the request going away: the route's signal aborts and the OpenAI call is cancelled with it.
    const stopped = async (reply: (signal: AbortSignal) => Promise<Response>) => {
      const stop = new AbortController();
      let asked = false;
      speechTestHooks.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => { asked = true; return reply(init!.signal!); }) as typeof fetch;
      const before = ledgerEntries(weft).length;
      const res = weft.app.request(SPEECH_API_PATH, { method: "POST", headers: { "content-type": "application/json", ...weft.uiHeaders("usr_dana") }, body: say(SAID), signal: stop.signal });
      await vi.waitFor(() => expect(asked).toBe(true));
      stop.abort();
      const r = await Promise.resolve(res).catch(() => null);
      if (r) expect(r.status).not.toBe(200);
      return ledgerEntries(weft).slice(before).map((e) => [e.kind, e.usdMicros]);
    };
    const aborted = (signal: AbortSignal) => new Promise<never>((_r, reject) => signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true }));
    // Before any reply: the text was sent, no audio was made.
    expect(await stopped(aborted)).toEqual([["reserve", speechReserveMicros(SAID)], ["settle", speechUsdMicros(SAID, 0)]]);
    // Part way through the audio: what had arrived (two seconds of a longer answer).
    const twoSeconds = silentMp3(2);
    const partial = await stopped(async (signal) => new Response(new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(twoSeconds); signal.addEventListener("abort", () => c.error(new DOMException("Aborted", "AbortError")), { once: true }); },
    }), { headers: { "content-type": "audio/mpeg" } }));
    expect(partial).toEqual([["reserve", speechReserveMicros(SAID)], ["settle", speechUsdMicros(SAID, mp3Seconds(twoSeconds)!)]]);
    expect(speechUsdMicros(SAID, 0)).toBeLessThan(speechReserveMicros(SAID));
  });

  it("never logs, stores or echoes the text or the audio", async () => {
    const seen: string[] = [];
    const grab = (...a: unknown[]) => { seen.push(a.map((x) => (typeof x === "string" ? x : x instanceof Uint8Array ? Buffer.from(x).toString("latin1") : JSON.stringify(x) ?? String(x))).join(" ")); };
    const spies = [
      ...(["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(grab)),
      vi.spyOn(process.stdout, "write").mockImplementation((s: string | Uint8Array) => { grab(s); return true; }),
      vi.spyOn(process.stderr, "write").mockImplementation((s: string | Uint8Array) => { grab(s); return true; }),
    ];
    const MARK = "Zephyrine Quillfeather";
    const text = `${MARK} is out on Friday.`;
    try {
      const sam = weft.uiHeaders("usr_sam");
      stubOpenAI(mp3(1));
      expect((await post(weft, say(text), sam)).status).toBe(200);
      stubOpenAI(() => new Response("not audio", { status: 502 }));
      expect((await post(weft, say(text), sam)).status).toBe(502);
      stubOpenAI(() => { throw new Error(`socket closed while sending ${text}`); });
      expect((await post(weft, say(text), sam)).status).toBe(502);
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
    const all = seen.join("\n");
    expect(all).not.toContain(MARK);
    expect(all).not.toContain("ÿóDÀ");
    // Nothing on disk under the world holds them either: the ledger has the model and the cost only.
    const files: string[] = [];
    const walk = (d: string) => { for (const f of readdirSync(d, { withFileTypes: true })) { const p = join(d, f.name); if (f.isDirectory()) walk(p); else files.push(p); } };
    walk(weft.dataDir);
    for (const f of files) expect(readFileSync(f, "latin1").includes(MARK), f).toBe(false);
    expect(existsSync(join(weft.dataDir, "run", "errors.log"))).toBe(false);
  });

  it("counts answers per person per minute as a backstop", async () => {
    stubOpenAI(mp3(0.5));
    const statuses: number[] = [];
    for (let i = 0; i < 22; i++) statuses.push((await post(weft, say("Hi."), weft.uiHeaders("usr_theo"))).status);
    expect(statuses.filter((s) => s === 200).length).toBe(20);
    expect(statuses.slice(-1)).toEqual([429]);
  });
});
