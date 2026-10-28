// Spoken answers through the server voice on the hosted app, mocked (components/assist/voice-out.ts): the speak route
// is asked only once playback was unlocked inside the person's gesture (an instant answer waits for that to start), so
// nothing is spent on audio a browser such as Safari would refuse to play; and a passing refusal (a rate limit, a check, a pause, one failed call) only falls back
// for that answer, while one that lasts takes the server voice out for the session, or until 00:00 UTC for a spent day
// cap.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextUtcMidnight, serverRefusalSpan } from "../src/components/assist/voice-core";

vi.mock("@/lib/hosted/flags", () => ({ HOSTED: true }));
const api = vi.hoisted(() => ({ calls: 0, reply: null as null | (() => Response) }));
vi.mock("@/lib/api/client", () => ({ apiFetch: async () => { api.calls++; return api.reply!(); } }));
/** The in-browser voice: off unless a test ships its file; its model is never cached here, so using it is a download. */
const cb = vi.hoisted(() => ({ file: false, loads: 0 }));
vi.mock("../src/components/assist/chatterbox", () => ({
  voiceFileAvailable: async () => cb.file, voiceModelCached: async () => false,
  loadChatterbox: async () => { cb.loads++; throw new Error("the download is not wanted here"); },
}));

const tick = () => new Promise((r) => setTimeout(r, 0));
const refusal = (status: number, code: string) => () => new Response(JSON.stringify({ code, message: code }), { status, headers: { "content-type": "application/json" } });
const audio = () => new Response(new Blob(["mp3"]), { status: 200, headers: { "content-type": "audio/mpeg" } });
/** An audio element whose play() resolves (or is refused, as Safari refuses one outside a gesture) and that ends at once. */
function stubAudio(allowed: () => boolean) {
  vi.stubGlobal("Audio", class {
    src = ""; onended: (() => void) | null = null; onerror: (() => void) | null = null;
    play() {
      if (!allowed()) return Promise.reject(Object.assign(new Error("not allowed"), { name: "NotAllowedError" }));
      if (!this.src.startsWith("blob:") || this.src === "") return Promise.resolve();
      setTimeout(() => this.onended?.(), 0);
      return Promise.resolve();
    }
    pause() {}
  });
}
/** A fresh module (its session state: what failed, whether playback is unlocked). */
async function voiceOut() { vi.resetModules(); return import("../src/components/assist/voice-out"); }

beforeEach(() => { api.calls = 0; cb.file = false; cb.loads = 0; vi.stubGlobal("navigator", {}); });
afterEach(() => vi.unstubAllGlobals());

describe("the server voice asks the speak route only for audio that can play", () => {
  it("never before playback was unlocked by a gesture; once it was, the answer plays there", async () => {
    stubAudio(() => true);
    api.reply = audio;
    const v = await voiceOut();
    expect(await v.speak("Four paychecks need review.")).toBeNull();
    expect(api.calls, "not unlocked: the route is not asked").toBe(0);
    v.primeVoice();
    await tick();
    expect(await v.speak("Four paychecks need review.")).toBe("server");
    expect(api.calls).toBe(1);
  });

  it("an instant answer waits for the gesture's silent clip to start, then plays there", async () => {
    // Every play() starts a moment later, as a real element does; the resolver's answer arrives before that.
    vi.stubGlobal("Audio", class {
      src = ""; onended: (() => void) | null = null; onerror: (() => void) | null = null;
      play() { return new Promise<void>((r) => setTimeout(() => { setTimeout(() => this.onended?.(), 0); r(); }, 30)); }
      pause() {}
    });
    api.reply = audio;
    const v = await voiceOut();
    v.primeVoice();
    expect(await v.speak("Every change is a row in the audit log.")).toBe("server");
    expect(api.calls).toBe(1);
  });

  it("a browser that refuses the gesture's silent clip (no activation) never spends on speech", async () => {
    stubAudio(() => false);
    api.reply = audio;
    const v = await voiceOut();
    v.primeVoice();
    await tick();
    expect(await v.speak("Four paychecks need review.")).toBeNull();
    expect(api.calls).toBe(0);
  });
});

describe("the server voice's refusals", () => {
  it("a passing one falls back for that answer only; the next answer asks again", async () => {
    stubAudio(() => true);
    const v = await voiceOut();
    v.primeVoice();
    await tick();
    for (const [status, code] of [[429, "RATE_LIMITED"], [428, "TURNSTILE_REQUIRED"], [503, "AGENT_PAUSED"], [502, "SPEECH_FAILED"]] as const) {
      api.reply = refusal(status, code);
      expect(await v.speak("Four paychecks need review."), code).toBeNull();
    }
    expect(api.calls).toBe(4);
    api.reply = audio;
    expect(await v.speak("Four paychecks need review.")).toBe("server");
    expect(api.calls).toBe(5);
  });

  it("one that lasts takes the server voice out: for the session, or until the day's caps refill", async () => {
    stubAudio(() => true);
    let v = await voiceOut();
    v.primeVoice();
    await tick();
    api.reply = refusal(503, "SPEECH_DISABLED");
    await v.speak("One.");
    api.reply = audio;
    expect(await v.speak("Two.")).toBeNull();
    expect(api.calls).toBe(1);

    api.calls = 0;
    v = await voiceOut();
    v.primeVoice();
    await tick();
    api.reply = refusal(429, "SPEECH_BUDGET");
    await v.speak("One.");
    api.reply = audio;
    expect(await v.speak("Two.")).toBeNull();
    expect(api.calls).toBe(1);
  });

  it("after one that lasts, a browser that could run the in-browser voice still never downloads it: the device's voice speaks", async () => {
    stubAudio(() => true);
    cb.file = true;
    vi.stubGlobal("navigator", { gpu: { requestAdapter: async () => ({ features: { has: (f: string) => f === "shader-f16" } }) } });
    const said: string[] = [];
    vi.stubGlobal("SpeechSynthesisUtterance", class { voice: unknown = null; onend: (() => void) | null = null; onerror: unknown = null; volume = 1; constructor(readonly text: string) {} });
    vi.stubGlobal("speechSynthesis", {
      getVoices: () => [{ localService: true, lang: "en-US", default: true }], cancel() {}, addEventListener() {}, removeEventListener() {},
      speak(u: { text: string; onend: (() => void) | null }) { if (u.text) said.push(u.text); setTimeout(() => u.onend?.(), 0); },
    });
    const v = await voiceOut();
    expect(await v.voiceEngines(), "the server voice first; the in-browser voice only from its cache").toEqual(["server", "browser"]);
    v.primeVoice();
    await tick();
    api.reply = refusal(503, "SPEECH_DISABLED");
    expect(await v.speak("One.")).toBe("browser");
    expect(await v.speak("Two.")).toBe("browser");
    expect(await v.voiceEngines()).toEqual(["browser"]);
    expect(cb.loads, "no 396 MB download after the server voice refused").toBe(0);
    expect(said).toEqual(["One.", "Two."]);
  });

  it("names how long each refusal lasts, and the day ends at 00:00 UTC", () => {
    expect(serverRefusalSpan("SPEECH_BUDGET")).toBe("day");
    for (const c of ["SPEECH_DISABLED", "SPEECH_UNAVAILABLE", "LEASE_REQUIRED", "LEASE_ENDED"]) expect(serverRefusalSpan(c), c).toBe("session");
    for (const c of ["RATE_LIMITED", "SPEECH_RATE_LIMITED", "TURNSTILE_REQUIRED", "AGENT_PAUSED", "SPEECH_FAILED", "NOT_UNLOCKED", "PLAYBACK", null]) expect(serverRefusalSpan(c), String(c)).toBe("answer");
    expect(new Date(nextUtcMidnight(Date.UTC(2026, 9, 26, 23, 59))).toISOString()).toBe("2026-10-27T00:00:00.000Z");
    expect(new Date(nextUtcMidnight(Date.UTC(2026, 11, 31, 8))).toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });
});
