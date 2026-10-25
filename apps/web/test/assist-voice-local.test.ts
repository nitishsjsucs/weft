// Voice in on the local app, mocked (research/cursor-assistant.md 7.8): a browser whose live recognition fails with
// "network" (Helium, a Chromium build without Google's speech service) records a clip and sends it to the local API's
// dictation route when /v1/health says `dictation`, with the signed-in person; later questions go straight to a clip;
// without the route it says there is no speech service and what to do. A microphone that is missing or busy, and a
// clip the route refuses, are said by name.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dictation = vi.hoisted(() => ({ calls: [] as { headers: Record<string, string> }[], reply: null as null | (() => Promise<string>) }));
vi.mock("../src/components/hosted/dictate-button", () => {
  class DictationError extends Error { constructor(message: string, readonly code: string | null, readonly status: number) { super(message); } }
  return {
    DictationError,
    toDictationWav: async (b: Blob) => b,
    transcribe: (_wav: Blob, _f: unknown, headers: Record<string, string>) => { dictation.calls.push({ headers }); return dictation.reply!(); },
  };
});
vi.mock("@/lib/hosted/flags", () => ({ HOSTED: false }));
vi.mock("@/lib/api/hooks", () => ({ getPrincipal: () => "usr_dana" }));
const health = vi.hoisted(() => ({ dictation: true, calls: 0 }));
vi.mock("@/lib/api/client", () => ({ apiFetch: async () => { health.calls++; return new Response(JSON.stringify({ ok: true, dictation: health.dictation }), { status: 200 }); } }));

import { browserVoiceInMode, dictationKnown, listen, loadLocalDictation, resetVoiceInState, VOICE_COPY } from "../src/components/assist/voice-in";

const tick = async (n = 3) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };

class Recorder {
  state = "inactive"; mimeType = "audio/webm";
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(public stream: unknown) {}
  start() { this.state = "recording"; }
  stop() { this.state = "inactive"; this.ondataavailable?.({ data: new Blob(["x"]) }); this.onstop?.(); }
}
/** Live recognition that fails at once with `error`, as Helium's does with "network". */
const failingRecognition = (error: string) => {
  const R = class {
    static started = 0;
    lang = ""; interimResults = false; continuous = false; maxAlternatives = 1;
    onresult = null; onerror: ((e: { error: string }) => void) | null = null; onend: (() => void) | null = null;
    start() { R.started++; queueMicrotask(() => { this.onerror?.({ error }); this.onend?.(); }); }
    stop() {} abort() {}
  };
  return R;
};
/** Live recognition whose service error arrives only once Stop is pressed (the person spoke, then pressed Stop). */
const failingOnStop = (error: string) => class {
  lang = ""; interimResults = false; continuous = false; maxAlternatives = 1;
  onresult = null; onerror: ((e: { error: string }) => void) | null = null; onend: (() => void) | null = null;
  start() {}
  stop() { queueMicrotask(() => { this.onerror?.({ error }); this.onend?.(); }); }
  abort() {}
};
/** Live recognition that writes down `words` as a final result, then loses its service with `error`. */
const failingAfterWords = (words: string, error: string) => class {
  lang = ""; interimResults = false; continuous = false; maxAlternatives = 1;
  onresult: ((e: unknown) => void) | null = null; onerror: ((e: { error: string }) => void) | null = null; onend: (() => void) | null = null;
  start() {
    queueMicrotask(() => {
      this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: words }], { isFinal: true })] });
      this.onerror?.({ error }); this.onend?.();
    });
  }
  stop() {} abort() {}
};
const handlers = () => ({ onPartial: vi.fn(), onFinal: vi.fn(), onError: vi.fn(), onState: vi.fn() });
let mic: () => Promise<unknown>;

beforeEach(() => {
  resetVoiceInState();
  dictation.calls = []; dictation.reply = async () => "where is the audit log";
  health.dictation = true; health.calls = 0;
  mic = async () => ({ getTracks: () => [{ stop() {} }] });
  vi.stubGlobal("MediaRecorder", Recorder);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: () => mic() } });
});
afterEach(() => vi.unstubAllGlobals());

describe("live recognition without a speech service (local app)", () => {
  it("records a clip and sends it to the local route with the signed-in person, then goes straight to a clip", async () => {
    const R = failingRecognition("network");
    vi.stubGlobal("window", { SpeechRecognition: R, MediaRecorder: Recorder });
    expect(await loadLocalDictation()).toBe(true);
    expect(browserVoiceInMode()).toBe("live");
    const h = handlers();
    const l = listen(h, "live");
    await tick();
    expect(h.onError).not.toHaveBeenCalled();
    expect(h.onState).toHaveBeenLastCalledWith("listening");
    l.stop();
    await tick();
    expect(dictation.calls).toEqual([{ headers: { "x-weft-principal": "usr_dana" } }]);
    expect(h.onFinal).toHaveBeenCalledWith("where is the audit log");
    // The service failed once: the next question records without trying live recognition again.
    expect(browserVoiceInMode()).toBe("record");
    expect(R.started).toBe(1);
  });

  it("says there is no speech service and how to get clips when the local API does not transcribe", async () => {
    health.dictation = false;
    vi.stubGlobal("window", { SpeechRecognition: failingRecognition("network"), MediaRecorder: Recorder });
    const h = handlers();
    listen(h, "live");
    await tick();
    expect(h.onError).toHaveBeenCalledWith(VOICE_COPY.noServiceLocal);
    expect(dictation.calls).toHaveLength(0);
    expect(browserVoiceInMode()).toBe("live");
  });

  it("falls back for a blocked service and an unsupported language too; a refused microphone is never a fallback", async () => {
    for (const error of ["service-not-allowed", "language-not-supported"]) {
      resetVoiceInState();
      vi.stubGlobal("window", { SpeechRecognition: failingRecognition(error), MediaRecorder: Recorder });
      const h = handlers();
      const l = listen(h, "live");
      await tick();
      l.stop();
      await tick();
      expect(h.onFinal, error).toHaveBeenCalledWith("where is the audit log");
    }
    resetVoiceInState();
    vi.stubGlobal("window", { SpeechRecognition: failingRecognition("not-allowed"), MediaRecorder: Recorder });
    const h = handlers();
    listen(h, "live");
    await tick();
    expect(h.onError).toHaveBeenCalledWith(VOICE_COPY.denied);
  });

  it("cancelled while the fallback is decided, it never starts recording", async () => {
    let granted = 0;
    mic = async () => { granted++; return { getTracks: () => [{ stop() {} }] }; };
    vi.stubGlobal("window", { SpeechRecognition: failingRecognition("network"), MediaRecorder: Recorder });
    const h = handlers();
    const l = listen(h, "live");
    await new Promise<void>((r) => queueMicrotask(r));
    l.cancel();
    await tick();
    expect(granted).toBe(0);
    expect(h.onError).not.toHaveBeenCalled();
  });

  it("Stop pressed before the service error: no microphone prompt, and it says the next press records a clip", async () => {
    let granted = 0;
    mic = async () => { granted++; return { getTracks: () => [{ stop() {} }] }; };
    vi.stubGlobal("window", { SpeechRecognition: failingOnStop("network"), MediaRecorder: Recorder });
    const h = handlers();
    const l = listen(h, "live");
    await tick();
    expect(h.onError).not.toHaveBeenCalled();
    l.stop();
    await tick();
    expect(granted).toBe(0);
    expect(dictation.calls).toHaveLength(0);
    expect(h.onError).toHaveBeenCalledTimes(1);
    expect(h.onError).toHaveBeenCalledWith(VOICE_COPY.switchedToClip);
    expect(h.onError).not.toHaveBeenCalledWith(VOICE_COPY.noSpeech);
    expect(h.onState).toHaveBeenLastCalledWith("idle");
    expect(browserVoiceInMode()).toBe("record");
  });

  it("a service error after words were written down asks those words, and never blames a missing service", async () => {
    let granted = 0;
    mic = async () => { granted++; return { getTracks: () => [{ stop() {} }] }; };
    vi.stubGlobal("window", { SpeechRecognition: failingAfterWords("who approved the last payroll ", "network"), MediaRecorder: Recorder });
    const h = handlers();
    listen(h, "live");
    await tick();
    expect(h.onFinal).toHaveBeenCalledWith("who approved the last payroll");
    expect(h.onError).not.toHaveBeenCalled();
    expect(h.onState).toHaveBeenLastCalledWith("idle");
    expect(granted).toBe(0);
    // The service was there and wrote words down: later questions still try it.
    expect(browserVoiceInMode()).toBe("live");
  });

  it("the first gesture before health has answered, with no speech recognition: it records once health says the route transcribes", async () => {
    vi.stubGlobal("window", { MediaRecorder: Recorder });
    expect(dictationKnown()).toBe(false);
    // As the assistant's startListening does: the mode now, then listen with it.
    const mode = browserVoiceInMode();
    expect(mode).toBe("none");
    const h = handlers();
    const l = listen(h, mode);
    await tick();
    expect(h.onError).not.toHaveBeenCalled();
    expect(h.onState).toHaveBeenLastCalledWith("listening");
    l.stop();
    await tick();
    expect(h.onFinal).toHaveBeenCalledWith("where is the audit log");
    expect(health.calls).toBe(1);
  });

  it("the first gesture before health has answered, without the route: it says so only once health has", async () => {
    health.dictation = false;
    vi.stubGlobal("window", { MediaRecorder: Recorder });
    const h = handlers();
    listen(h, browserVoiceInMode());
    await tick();
    expect(dictationKnown()).toBe(true);
    expect(h.onError).toHaveBeenCalledWith(VOICE_COPY.noServiceLocal);
  });

  it("the first gesture, stopped before health has answered, never asks for the microphone", async () => {
    let granted = 0;
    mic = async () => { granted++; return { getTracks: () => [{ stop() {} }] }; };
    vi.stubGlobal("window", { MediaRecorder: Recorder });
    const h = handlers();
    const l = listen(h, browserVoiceInMode());
    l.stop();
    await tick();
    expect(granted).toBe(0);
    expect(h.onError).toHaveBeenCalledWith(VOICE_COPY.noSpeech);
  });

  it("with no speech recognition at all, the mode is a clip once health says the local route transcribes", async () => {
    vi.stubGlobal("window", { MediaRecorder: Recorder });
    expect(browserVoiceInMode()).toBe("none");
    await loadLocalDictation();
    expect(browserVoiceInMode()).toBe("record");
    expect(health.calls).toBe(1);
  });
});

describe("record mode, named failures (local app)", () => {
  beforeEach(() => vi.stubGlobal("window", { MediaRecorder: Recorder }));

  it("names a missing microphone and a busy one", async () => {
    for (const [name, message] of [["NotFoundError", VOICE_COPY.noMic], ["NotReadableError", VOICE_COPY.micBusy], ["NotAllowedError", VOICE_COPY.denied]] as const) {
      mic = async () => { throw Object.assign(new Error("mic"), { name }); };
      const h = handlers();
      listen(h, "record");
      await tick();
      expect(h.onError, name).toHaveBeenCalledWith(message);
      expect(h.onState).toHaveBeenLastCalledWith("idle");
    }
  });

  it("names a refused clip by the route's code", async () => {
    const { DictationError } = await import("../src/components/hosted/dictate-button");
    for (const [code, status, message] of [["DICTATION_UNAVAILABLE", 503, VOICE_COPY.unavailable], ["DICTATION_BUDGET", 429, VOICE_COPY.budget], [null, 0, VOICE_COPY.unreachable]] as const) {
      dictation.reply = async () => { throw new DictationError("refused", code, status); };
      const h = handlers();
      const l = listen(h, "record");
      await tick();
      l.stop();
      await tick();
      expect(h.onError, String(code)).toHaveBeenCalledWith(message);
    }
  });

  it("an empty transcript is no speech heard", async () => {
    dictation.reply = async () => "";
    const h = handlers();
    const l = listen(h, "record");
    await tick();
    l.stop();
    await tick();
    expect(h.onError).toHaveBeenCalledWith(VOICE_COPY.noSpeech);
  });
});
