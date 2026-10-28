// Spoken answers (src/speech.ts, src/mp3.ts, src/gateway.ts openAiTransport): OpenAI gpt-4o-mini-tts in the voice
// marin with Weft's instructions, faked here (no test calls OpenAI). The text is checked before any call, the
// reservation is in USD and covers the audio at the slowest pace, the call settles at the audio the MP3 holds ($0 for
// a gateway cache hit or a refused request, the reservation for any other failure), and the call goes through AI
// Gateway with the agent's headers when the gateway is named.
import { describe, expect, it, vi } from "vitest";
import {
  SPEECH_INSTRUCTIONS, SPEECH_MAX_AUDIO_BYTES, SPEECH_MAX_CHARS, SPEECH_MODEL, SPEECH_VOICE, speechReserveMicros, speechUsdMicros,
} from "../../contracts/src/ext/assist-speech";
import { mp3Seconds, silentMp3 } from "../src/mp3";
import { collectLogFrom, OPENAI_API_BASE, openAiTransport } from "../src/gateway";
import { createSpeech, openaiSpeech, speechText, type SpeechSpend } from "../src/speech";

const KEY = "sk-test-speech-0000";
const SAID = "Four paychecks need review before Friday.";

interface Sent { url: string; auth: string | null; metadata: string | null; gatewayAuth: string | null; body: Record<string, unknown> }
function fakeOpenAi(reply: () => Response | Promise<Response>): { fetch: typeof fetch; sent: Sent[] } {
  const sent: Sent[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    sent.push({ url: req.url, auth: req.headers.get("authorization"), metadata: req.headers.get("cf-aig-metadata"), gatewayAuth: req.headers.get("cf-aig-authorization"), body: (await req.json()) as Record<string, unknown> });
    return reply();
  }) as typeof fetch;
  return { fetch: f, sent };
}
const mp3 = (seconds: number, headers: Record<string, string> = {}) => () => new Response(silentMp3(seconds) as Uint8Array<ArrayBuffer>, { headers: { "content-type": "audio/mpeg", ...headers } });
const status = (code: number) => () => new Response(JSON.stringify({ error: { message: `upstream said no to ${SAID}` } }), { status: code, headers: { "content-type": "application/json" } });

function memorySpend(capMicros = Number.POSITIVE_INFINITY): SpeechSpend & { entries: { kind: string; usdMicros: number; input?: Record<string, unknown> }[]; open(): number } {
  const entries: { kind: string; usdMicros: number; input?: Record<string, unknown> }[] = [];
  const open = new Map<string, number>();
  let spent = 0, n = 0;
  return {
    entries, open: () => open.size,
    async reserve(input) {
      if (spent + [...open.values()].reduce((a, b) => a + b, 0) + input.usdMicros > capMicros) return { ok: false, cap: "day" };
      const id = `rsv_${++n}`;
      open.set(id, input.usdMicros);
      entries.push({ kind: "reserve", usdMicros: input.usdMicros, input });
      return { ok: true, reservationId: id };
    },
    async settle(id, usd) { open.delete(id); spent += usd; entries.push({ kind: "settle", usdMicros: usd }); },
  };
}
const speech = (o: { reply?: () => Response | Promise<Response>; spend?: ReturnType<typeof memorySpend>; enabled?: boolean; key?: string | null } = {}) => {
  const api = fakeOpenAi(o.reply ?? mp3(3));
  const spend = o.spend ?? memorySpend();
  const s = createSpeech({ openai: o.key === null ? null : { baseURL: OPENAI_API_BASE, apiKey: o.key ?? KEY, fetch: api.fetch }, spend, enabled: () => o.enabled ?? true, charge: { world: "slot-1:gen-3", visitor: "v_1", ipHash: "ip_1" } });
  return { s, spend, sent: api.sent };
};

describe("spoken answers", () => {
  it("speaks a short answer with gpt-4o-mini-tts in marin, reserved in USD and settled at the audio's length", async () => {
    const { s, spend, sent } = speech({ reply: mp3(3) });
    const r = await s.speak({ text: `  ${SAID}\n ` });
    expect(r).toMatchObject({ ok: true, contentType: "audio/mpeg", chars: SAID.length, usdMicros: speechUsdMicros(SAID, mp3Seconds(silentMp3(3))!) });
    expect(r.ok && [...r.audio]).toEqual([...silentMp3(3)]);
    expect(sent).toEqual([{
      url: "https://api.openai.com/v1/audio/speech", auth: `Bearer ${KEY}`, metadata: null, gatewayAuth: null,
      body: { model: SPEECH_MODEL, voice: SPEECH_VOICE, input: SAID, instructions: SPEECH_INSTRUCTIONS, response_format: "mp3" },
    }]);
    expect(SPEECH_MODEL).toBe("gpt-4o-mini-tts");
    expect(SPEECH_VOICE).toBe("marin");
    expect(spend.entries.map((e) => [e.kind, e.usdMicros])).toEqual([["reserve", speechReserveMicros(SAID)], ["settle", speechUsdMicros(SAID, 3)]]);
    expect(spend.entries[0]!.input).toMatchObject({ runId: null, model: SPEECH_MODEL, live: true, world: "slot-1:gen-3", visitor: "v_1", ipHash: "ip_1" });
    expect(spend.open()).toBe(0);
  });

  it("prices an answer from the pricing page's figures, and reserves enough for the slowest pace", () => {
    // 3 s is 62.5 audio tokens (63 at $12 per million), plus the text and instructions at $0.60 per million.
    const input = new TextEncoder().encode(SAID).length + new TextEncoder().encode(SPEECH_INSTRUCTIONS).length;
    expect(speechUsdMicros(SAID, 3)).toBe(Math.ceil(input * 0.6 + 63 * 12));
    const longest = "y".repeat(SPEECH_MAX_CHARS);
    // 600 characters reserve 77 s of audio, about $0.02; spoken at 13 a second they settle well under it.
    expect(speechReserveMicros(longest)).toBeGreaterThan(speechUsdMicros(longest, SPEECH_MAX_CHARS / 13));
    expect(speechReserveMicros(longest)).toBeLessThan(25_000);
  });

  it("refuses empty, too long, switched-off and keyless text before any call or reservation", async () => {
    const spend = memorySpend();
    const { s, sent } = speech({ spend });
    expect(await s.speak({ text: " \n " })).toMatchObject({ ok: false, code: "SPEECH_EMPTY" });
    expect(await s.speak({ text: "x".repeat(SPEECH_MAX_CHARS + 1) })).toMatchObject({ ok: false, code: "SPEECH_TOO_LONG" });
    expect(await s.speak({ text: 42 as never })).toMatchObject({ ok: false, code: "SPEECH_EMPTY" });
    expect(await speech({ spend, enabled: false }).s.speak({ text: "Hello." })).toMatchObject({ ok: false, code: "SPEECH_DISABLED" });
    expect(await speech({ spend, key: null }).s.speak({ text: "Hello." })).toMatchObject({ ok: false, code: "SPEECH_DISABLED" });
    expect(sent).toHaveLength(0);
    expect(spend.entries).toHaveLength(0);
    expect(speechText("a\u0000b\tc")).toBe("ab c");
  });

  it("stops at the spend cap, with nothing sent", async () => {
    const spend = memorySpend(speechReserveMicros("y".repeat(SPEECH_MAX_CHARS)) + 10);
    const { s, sent } = speech({ spend });
    expect((await s.speak({ text: "y".repeat(SPEECH_MAX_CHARS) })).ok).toBe(true);
    // The first settled at its audio, so a short one still fits and a long one does not.
    expect(await s.speak({ text: "y".repeat(SPEECH_MAX_CHARS) })).toMatchObject({ ok: false, code: "SPEECH_BUDGET", message: expect.stringContaining("00:00 UTC") });
    expect(sent).toHaveLength(1);
  });

  it("settles a failure at the reservation, a refused request at $0, and never echoes OpenAI's text", async () => {
    const cases: [string, () => Response | Promise<Response>, string, "reserved" | "zero"][] = [
      ["server error", status(500), "SPEECH_FAILED", "reserved"],
      ["rate limited", status(429), "SPEECH_FAILED", "reserved"],
      ["refused key", status(401), "SPEECH_DISABLED", "zero"],
      ["refused request", status(400), "SPEECH_FAILED", "zero"],
      ["socket closed", () => { throw new Error(`socket closed while sending ${SAID}`); }, "SPEECH_FAILED", "reserved"],
      ["not audio", () => new Response("{}", { headers: { "content-type": "application/json" } }), "SPEECH_FAILED", "reserved"],
      ["empty", () => new Response(new Uint8Array(0), { headers: { "content-type": "audio/mpeg" } }), "SPEECH_FAILED", "reserved"],
      ["too big", () => new Response(new Uint8Array(SPEECH_MAX_AUDIO_BYTES + 1), { headers: { "content-type": "audio/mpeg" } }), "SPEECH_FAILED", "reserved"],
    ];
    for (const [name, reply, code, settled] of cases) {
      const { s, spend } = speech({ reply });
      const r = await s.speak({ text: SAID });
      expect([name, r.ok ? null : r.code]).toEqual([name, code]);
      expect(JSON.stringify(r)).not.toContain(SAID);
      expect([name, spend.entries.at(-1)]).toEqual([name, { kind: "settle", usdMicros: settled === "zero" ? 0 : speechReserveMicros(SAID) }]);
      expect(spend.open()).toBe(0);
    }
  });

  it("settles a gateway cache hit at $0, and audio it cannot measure at the reservation", async () => {
    const hit = speech({ reply: mp3(2, { "cf-aig-cache-status": "HIT" }) });
    expect(await hit.s.speak({ text: SAID })).toMatchObject({ ok: true, usdMicros: 0 });
    expect(hit.spend.entries.at(-1)).toEqual({ kind: "settle", usdMicros: 0 });
    const odd = speech({ reply: () => new Response(new Uint8Array([1, 2, 3, 4, 5, 6]), { headers: { "content-type": "audio/mpeg" } }) });
    expect(await odd.s.speak({ text: SAID })).toMatchObject({ ok: true, usdMicros: speechReserveMicros(SAID) });
  });

  it("gives up after its timeout, and stops when the caller goes away", async () => {
    const never = ((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_r, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))))) as typeof fetch;
    expect(await openaiSpeech({ baseURL: OPENAI_API_BASE, apiKey: KEY, fetch: never }, SAID, { timeoutMs: 20 })).toEqual({ ok: false, kind: "timeout", status: null });
    const c = new AbortController();
    const p = openaiSpeech({ baseURL: OPENAI_API_BASE, apiKey: KEY, fetch: never }, SAID, { signal: c.signal });
    c.abort();
    // Stopped before any reply: nothing was made.
    expect(await p).toEqual({ ok: false, kind: "aborted", status: null, seconds: null });
  });

  it("a Stop settles at what was made: the text's input before the reply started, the audio that had arrived after", async () => {
    const twoSeconds = silentMp3(2);
    for (const [name, started] of [["before the reply", false], ["part way through the audio", true]] as const) {
      const c = new AbortController();
      const spend = memorySpend();
      let asked = false;
      const f = ((_input: RequestInfo | URL, init?: RequestInit) => {
        asked = true;
        const abort = () => new DOMException("Aborted", "AbortError");
        if (!started) return new Promise<Response>((_r, reject) => init?.signal?.addEventListener("abort", () => reject(abort())));
        return Promise.resolve(new Response(new ReadableStream<Uint8Array>({ start(ctl) { ctl.enqueue(twoSeconds); init?.signal?.addEventListener("abort", () => ctl.error(abort())); } }), { headers: { "content-type": "audio/mpeg" } }));
      }) as typeof fetch;
      const p = createSpeech({ openai: { baseURL: OPENAI_API_BASE, apiKey: KEY, fetch: f }, spend, enabled: () => true, signal: c.signal }).speak({ text: SAID });
      await vi.waitFor(() => expect(asked).toBe(true));
      await new Promise((r) => setTimeout(r, 5));
      c.abort();
      expect((await p).ok, name).toBe(false);
      expect([name, spend.entries.map((e) => [e.kind, e.usdMicros])]).toEqual([name, [["reserve", speechReserveMicros(SAID)], ["settle", speechUsdMicros(SAID, started ? mp3Seconds(twoSeconds)! : 0)]]]);
      expect(spend.open()).toBe(0);
    }
  });
});

describe("the MP3's length", () => {
  it("sums its Layer III frames, past an ID3 tag, and is null for bytes that are not MP3", () => {
    expect(mp3Seconds(silentMp3(3))).toBeCloseTo(3, 1);
    const tag = new Uint8Array(10 + 20);
    tag.set([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 20]);
    const tagged = new Uint8Array([...tag, ...silentMp3(1.2)]);
    expect(mp3Seconds(tagged)).toBeCloseTo(1.2, 1);
    // MPEG-1 Layer III, 44.1 kHz, 128 kbps: 417-byte frames of 1,152 samples.
    const v1 = new Uint8Array(417 * 100);
    for (let f = 0; f < 100; f++) v1.set([0xff, 0xfb, 0x90, 0xc4], f * 417);
    expect(mp3Seconds(v1)).toBeCloseTo((100 * 1152) / 44_100, 3);
    expect(mp3Seconds(new TextEncoder().encode("not an mp3 at all"))).toBeNull();
    expect(mp3Seconds(new Uint8Array(0))).toBeNull();
  });
});

describe("where the call goes", () => {
  const meta = { slot: "slot-1", gen: 3, run: null, kind: "speech" as const, visitor: "vis_1" };
  it("goes to OpenAI directly without a gateway, and nowhere without a key", () => {
    expect(openAiTransport({ OPENAI_API_KEY: KEY }, meta)).toEqual({ baseURL: OPENAI_API_BASE, apiKey: KEY });
    expect(openAiTransport({}, meta)).toBeNull();
    expect(openAiTransport({ OPENAI_API_KEY: "  " }, meta)).toBeNull();
  });

  it("goes through AI Gateway's OpenAI path with the agent's metadata, its token once authenticated, and no key with BYOK", async () => {
    const env = { OPENAI_API_KEY: KEY, WEFT_AIG_ACCOUNT_ID: "acct", WEFT_AIG_GATEWAY: "weft-gw" };
    const t = openAiTransport(env, meta)!;
    expect(t).toMatchObject({ baseURL: "https://gateway.ai.cloudflare.com/v1/acct/weft-gw/openai", apiKey: KEY });
    const api = fakeOpenAi(mp3(1));
    await openaiSpeech({ ...t, fetch: api.fetch }, SAID);
    expect(api.sent[0]).toMatchObject({ url: "https://gateway.ai.cloudflare.com/v1/acct/weft-gw/openai/audio/speech", auth: `Bearer ${KEY}`, metadata: JSON.stringify({ slot: "slot-1", gen: 3, kind: "speech", visitor: "vis_1" }), gatewayAuth: null });
    expect(openAiTransport({ ...env, CF_AIG_TOKEN: "gw-token" }, meta)!.headers).toMatchObject({ "cf-aig-authorization": "Bearer gw-token" });
    const byok = openAiTransport({ WEFT_AIG_ACCOUNT_ID: "acct", WEFT_AIG_GATEWAY: "weft-gw", CF_AIG_TOKEN: "gw-token", WEFT_AIG_BYOK: "1" }, meta);
    expect(byok).toMatchObject({ apiKey: null, headers: { "cf-aig-authorization": "Bearer gw-token" } });
    expect(openAiTransport({ WEFT_AIG_ACCOUNT_ID: "acct", WEFT_AIG_GATEWAY: "weft-gw", WEFT_AIG_BYOK: "1" }, meta)).toBeNull();
  });

  it("asks the gateway to keep no log while KV aig.collect_log is false, as the agent's own calls do, and sends no override otherwise", async () => {
    const env = { OPENAI_API_KEY: KEY, WEFT_AIG_ACCOUNT_ID: "acct", WEFT_AIG_GATEWAY: "weft-gw" };
    const api = fakeOpenAi(mp3(1));
    const seen: (string | null)[] = [];
    const f = (async (input: RequestInfo | URL, init?: RequestInit) => { seen.push(new Request(input, init).headers.get("cf-aig-collect-log")); return api.fetch(input, init); }) as typeof fetch;
    for (const v of ["false", " FALSE ", "true", null, "off"]) {
      const t = openAiTransport(env, meta, { collectLog: collectLogFrom(v) })!;
      await openaiSpeech({ ...t, fetch: f }, SAID);
    }
    expect(seen).toEqual(["false", "false", null, null, null]);
    // Straight to OpenAI there is no gateway log to turn off.
    expect(openAiTransport({ OPENAI_API_KEY: KEY }, meta, { collectLog: false })).toEqual({ baseURL: OPENAI_API_BASE, apiKey: KEY });
  });
});
