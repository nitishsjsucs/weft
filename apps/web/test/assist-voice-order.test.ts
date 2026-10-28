// The order spoken answers take on the local app, mocked (components/assist/voice-out.ts): the server voice first when
// /v1/health says the API speaks; the in-browser voice after it only once its model is cached, so no 396 MB download
// starts just to speak; without the server voice the in-browser voice comes first and downloads as before; a refusal
// that lasts (the API cannot speak) takes the server voice out for the session.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SPEECH_MAX_CHARS } from "../../../packages/contracts/src/ext/assist-speech";

vi.mock("@/lib/hosted/flags", () => ({ HOSTED: false }));
const api = vi.hoisted(() => ({ speech: true, health: 0, asked: [] as string[], principals: [] as (string | null)[], reply: null as null | (() => Response) }));
vi.mock("@/lib/api/client", () => ({
  apiFetch: async (path: string, init?: RequestInit) => {
    if (path === "/api/v1/health") { api.health++; return new Response(JSON.stringify({ ok: true, speech: api.speech }), { headers: { "content-type": "application/json" } }); }
    api.asked.push(String(init?.body));
    api.principals.push(new Headers(init?.headers).get("x-weft-principal"));
    return api.reply!();
  },
}));
vi.mock("@/lib/api/hooks", () => ({ getPrincipal: () => "usr_dana" }));
const cb = vi.hoisted(() => ({ cached: false, loads: 0, said: [] as string[] }));
vi.mock("../src/components/assist/chatterbox", () => ({
  voiceFileAvailable: async () => true,
  voiceModelCached: async () => cb.cached,
  loadChatterbox: async () => { cb.loads++; return {}; },
  synthesize: async (_m: unknown, text: string) => { cb.said.push(text); return new Float32Array(4); },
  playWave: async () => undefined,
}));

const tick = () => new Promise((r) => setTimeout(r, 0));
const audio = () => new Response(new Blob(["mp3"]), { status: 200, headers: { "content-type": "audio/mpeg" } });
const refusal = (status: number, code: string) => () => new Response(JSON.stringify({ code, message: code }), { status, headers: { "content-type": "application/json" } });

/** A fresh module (what failed, whether playback is unlocked, what health said), primed by a gesture. */
async function voiceOut() {
  vi.resetModules();
  const v = await import("../src/components/assist/voice-out");
  v.primeVoice();
  await tick();
  return v;
}

beforeEach(() => {
  Object.assign(api, { speech: true, health: 0, asked: [], principals: [], reply: audio });
  Object.assign(cb, { cached: false, loads: 0, said: [] });
  // A browser that can run the in-browser voice: WebGPU with shader-f16 and JSPI.
  vi.stubGlobal("navigator", { gpu: { requestAdapter: async () => ({ features: new Set(["shader-f16"]) }) } });
  (WebAssembly as { Suspending?: unknown }).Suspending = function Suspending() {};
  vi.stubGlobal("Audio", class {
    src = ""; onended: (() => void) | null = null; onerror: (() => void) | null = null;
    play() { if (this.src.startsWith("blob:")) setTimeout(() => this.onended?.(), 0); return Promise.resolve(); }
    pause() {}
  });
});
afterEach(() => { vi.unstubAllGlobals(); delete (WebAssembly as { Suspending?: unknown }).Suspending; });

describe("spoken answers on the local app", () => {
  it("the server voice speaks first when health says the API speaks, and the in-browser voice is not downloaded", async () => {
    const v = await voiceOut();
    expect(await v.voiceEngines()).toEqual(["server"]);
    expect(await v.speak("Four paychecks need review [res_0001].")).toBe("server");
    expect(api.asked.map((b) => JSON.parse(b))).toEqual([{ text: "Four paychecks need review ." }]);
    // The local route speaks only for a signed-in person, so the answer carries who is asking.
    expect(api.principals).toEqual(["usr_dana"]);
    expect(cb.loads).toBe(0);
    // Health was read once, in the gesture, and is reused for a minute.
    await v.speak("And the audit log is on Settings.");
    expect(api.health).toBe(1);
  });

  it("sends at most a 2 to 4 sentence summary, cut at a sentence", async () => {
    const v = await voiceOut();
    const long = Array.from({ length: 12 }, (_v, i) => `Sentence number ${i + 1} says a little about payroll this week.`).join(" ");
    await v.speak(long);
    const sent = (JSON.parse(api.asked[0]!) as { text: string }).text;
    expect(sent.length).toBeLessThanOrEqual(SPEECH_MAX_CHARS);
    expect(sent.endsWith(".")).toBe(true);
  });

  it("with the model cached, the in-browser voice follows the server voice and speaks when the server cannot", async () => {
    cb.cached = true;
    const v = await voiceOut();
    expect(await v.voiceEngines()).toEqual(["server", "chatterbox"]);
    api.reply = refusal(502, "SPEECH_FAILED");
    expect(await v.speak("Four paychecks need review.")).toBe("chatterbox");
    expect(cb.said).toEqual(["Four paychecks need review."]);
    // A passing refusal: the next answer asks the server voice again.
    api.reply = audio;
    expect(await v.speak("The audit log is on Settings.")).toBe("server");
  });

  it("without the server voice the in-browser voice comes first and downloads, as before", async () => {
    api.speech = false;
    const v = await voiceOut();
    expect(await v.voiceEngines()).toEqual(["chatterbox"]);
    expect(await v.speak("Four paychecks need review.")).toBe("chatterbox");
    expect(cb.loads).toBe(1);
    expect(api.asked).toEqual([]);
  });

  it("a refusal that lasts (the API cannot speak) takes the server voice out for the session, and never starts the download", async () => {
    const v = await voiceOut();
    api.reply = refusal(503, "SPEECH_UNAVAILABLE");
    expect(await v.speak("Four paychecks need review.")).toBeNull();
    expect(api.asked).toHaveLength(1);
    // Health says this app has a server voice: the in-browser voice still speaks only from its cache, so a refused
    // server voice falls to the device's own voice (none in this browser), never to a 396 MB download.
    expect(await v.voiceEngines()).toEqual([]);
    expect(await v.speak("The audit log is on Settings.")).toBeNull();
    expect(cb.loads).toBe(0);
    expect(api.asked).toHaveLength(1);
  });
});
