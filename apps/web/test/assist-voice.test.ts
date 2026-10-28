// The cursor assistant's voice paths, mocked: which voice in a browser gets (live recognition, then a WAV clip to the
// hosted route or the local API's, then none), the messages that say why voice stopped and what to do, the dictation
// client's codes, the spoken answer's engines in order with failures moving down the chain, the local voice pick
// that never sends text away, the spoken text, live recognition's transcript and errors, and the pure parts of the
// in-browser voice (the voice file, half floats, sampling, the decoder's tokens).
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  dictationErrorMessage, liveErrorMessage, micErrorMessage, noVoiceMessage, pickLocalVoice, spokenText, voiceInFallback, voiceInMode, voiceOutChain,
  type VoiceInEnv, type VoiceOutEnv,
} from "../src/components/assist/voice-core";
import { fallbackMode, listen, VOICE_COPY } from "../src/components/assist/voice-in";
import { DictationError, toDictationWav, transcribe, type OfflineAudio } from "../src/components/hosted/dictate-button";
import { applyRepetitionPenalty, concatSeq, decodeVoice, encodeVoice, halfToFloat, sampleToken, SILENCE, speechTokens, START_SPEECH, STOP_SPEECH, utterances, UTTERANCE_MAX_CHARS, type VoiceTensor } from "../src/components/assist/chatterbox-core";

describe("voice in", () => {
  it("prefers live recognition, then the hosted dictation route, then none", () => {
    expect(voiceInMode({ speechRecognition: true, mediaRecorder: false, getUserMedia: false, hosted: false })).toBe("live");
    expect(voiceInMode({ speechRecognition: false, mediaRecorder: true, getUserMedia: true, hosted: true })).toBe("record");
    expect(voiceInMode({ speechRecognition: false, mediaRecorder: true, getUserMedia: true, hosted: false })).toBe("none");
    expect(voiceInMode({ speechRecognition: false, mediaRecorder: false, getUserMedia: true, hosted: true })).toBe("none");
  });
  const env = (over: Partial<VoiceInEnv>): VoiceInEnv => ({ speechRecognition: true, mediaRecorder: true, getUserMedia: true, hosted: false, dictation: false, liveFailed: false, ...over });
  it("records a clip on the local app when health says the local API transcribes, with or without live recognition", () => {
    expect(voiceInMode(env({ speechRecognition: false, dictation: true }))).toBe("record");
    expect(voiceInMode(env({ speechRecognition: false, dictation: false }))).toBe("none");
    expect(voiceInMode(env({ speechRecognition: false, dictation: true, mediaRecorder: false }))).toBe("none");
    expect(voiceInMode(env({ speechRecognition: false, dictation: true, getUserMedia: false }))).toBe("none");
    // Live first while it works; once its service failed in this page, straight to a clip where a route exists.
    expect(voiceInMode(env({ dictation: true }))).toBe("live");
    expect(voiceInMode(env({ dictation: true, liveFailed: true }))).toBe("record");
    expect(voiceInMode(env({ hosted: true, liveFailed: true }))).toBe("record");
    expect(voiceInMode(env({ dictation: false, liveFailed: true }))).toBe("live");
  });
  it("falls back to a clip only when the speech service is the problem and either app's route can take one", () => {
    expect(fallbackMode("network", true, true)).toBe("record");
    expect(fallbackMode("service-not-allowed", true, true)).toBe("record");
    expect(fallbackMode("language-not-supported", true, true)).toBe("record");
    expect(fallbackMode("network", false, true)).toBeNull();
    expect(fallbackMode("network", false, true, true)).toBe("record");
    expect(fallbackMode("service-not-allowed", false, true, true)).toBe("record");
    expect(fallbackMode("not-allowed", true, true)).toBeNull();
    expect(fallbackMode("network", true, false)).toBeNull();
    expect(fallbackMode("network", false, false, true)).toBeNull();
    for (const error of ["no-speech", "aborted", "audio-capture", "not-allowed", "bad-grammar"]) expect(voiceInFallback(error, env({ hosted: true, dictation: true }))).toBeNull();
  });
});

describe("voice in messages", () => {
  const env = (over: Partial<VoiceInEnv>): VoiceInEnv => ({ speechRecognition: true, mediaRecorder: true, getUserMedia: true, hosted: false, dictation: false, ...over });
  it("names why live recognition stopped and what to do", () => {
    expect(liveErrorMessage("network", env({}))).toBe(VOICE_COPY.noServiceLocal);
    expect(VOICE_COPY.noServiceLocal).toContain("no speech service");
    expect(VOICE_COPY.noServiceLocal).toContain("WEFT_LLM=openai");
    expect(liveErrorMessage("network", env({ mediaRecorder: false }))).toBe(VOICE_COPY.noService);
    expect(liveErrorMessage("network", env({ hosted: true, getUserMedia: false }))).toBe(VOICE_COPY.noService);
    expect(liveErrorMessage("service-not-allowed", env({}))).toBe(VOICE_COPY.serviceBlocked);
    expect(liveErrorMessage("language-not-supported", env({}))).toBe(VOICE_COPY.language);
    expect(liveErrorMessage("not-allowed", env({}))).toBe(VOICE_COPY.denied);
    expect(liveErrorMessage("no-speech", env({}))).toBe(VOICE_COPY.noSpeech);
    expect(liveErrorMessage("audio-capture", env({}))).toBe(VOICE_COPY.noMic);
    expect(liveErrorMessage("aborted", env({}))).toBe("Voice input stopped (aborted). Type your question instead.");
    expect(liveErrorMessage("<b>made up</b>", env({}))).toBe(VOICE_COPY.failed);
  });
  it("names a microphone that is refused, missing or busy", () => {
    expect(micErrorMessage("NotAllowedError")).toBe(VOICE_COPY.denied);
    expect(micErrorMessage("SecurityError")).toBe(VOICE_COPY.denied);
    expect(micErrorMessage("NotFoundError")).toBe(VOICE_COPY.noMic);
    expect(micErrorMessage("OverconstrainedError")).toBe(VOICE_COPY.noMic);
    expect(micErrorMessage("NotReadableError")).toBe(VOICE_COPY.micBusy);
    expect(micErrorMessage("AbortError")).toBe(VOICE_COPY.micBusy);
    expect(micErrorMessage("NotSupportedError")).toBe(VOICE_COPY.noRecorder);
    expect(micErrorMessage("TypeError")).toBe("Voice input stopped (TypeError). Type your question instead.");
    expect(micErrorMessage(null)).toBe(VOICE_COPY.failed);
  });
  it("names a clip the transcription route refused or could not take", () => {
    expect(dictationErrorMessage({ network: true, status: 0 })).toBe(VOICE_COPY.unreachable);
    expect(dictationErrorMessage({ code: "DICTATION_UNAVAILABLE", status: 503 })).toBe(VOICE_COPY.unavailable);
    expect(VOICE_COPY.unavailable).toContain("transcription service is unavailable");
    expect(dictationErrorMessage({ code: "DICTATION_DISABLED", status: 200 })).toBe(VOICE_COPY.unavailable);
    expect(dictationErrorMessage({ code: "DICTATION_FAILED", status: 502 })).toBe(VOICE_COPY.unreachable);
    expect(dictationErrorMessage({ code: "DICTATION_BUDGET", status: 429 })).toBe(VOICE_COPY.budget);
    expect(dictationErrorMessage({ code: "DICTATION_RATE_LIMITED", status: 429 })).toBe(VOICE_COPY.busy);
    expect(dictationErrorMessage({ code: "RATE_LIMITED", status: 429 })).toBe(VOICE_COPY.busy);
    expect(dictationErrorMessage({ code: "DICTATION_TOO_LONG", status: 413 })).toBe(VOICE_COPY.tooLong);
    expect(dictationErrorMessage({ code: "DICTATION_UNREADABLE", status: 400 })).toBe(VOICE_COPY.unreadable);
    expect(dictationErrorMessage({ code: null, status: 504 })).toBe(VOICE_COPY.unavailable);
    expect(dictationErrorMessage({ code: null, status: 401 })).toBe("Voice input stopped (HTTP 401). Type your question instead.");
  });
  it("says why there is no voice at all", () => {
    expect(noVoiceMessage(env({ speechRecognition: false }))).toBe(VOICE_COPY.noServiceLocal);
    expect(noVoiceMessage(env({ speechRecognition: false, mediaRecorder: false }))).toBe(VOICE_COPY.noRecorder);
    expect(noVoiceMessage(env({ speechRecognition: false, hosted: true }))).toBe(VOICE_COPY.none);
  });
  it("no message carries a dash a prose check refuses", () => {
    for (const m of Object.values(VOICE_COPY)) expect(m).not.toMatch(/[\u2013\u2014]/);
  });
});

describe("the dictation client (both apps' route)", () => {
  const fetchOf = (status: number, body: unknown) => {
    const calls: { url: string; init: RequestInit }[] = [];
    const f = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }); }) as unknown as typeof fetch;
    return { f, calls };
  };
  it("sends the person on the local app and carries the route's code and status in a DictationError", async () => {
    const ok = fetchOf(200, { ok: true, text: " where is the audit log ", seconds: 2, neurons: 0 });
    expect(await transcribe(new Blob([new Uint8Array(4)], { type: "audio/wav" }), ok.f, { "x-weft-principal": "usr_dana" })).toBe("where is the audit log");
    expect(ok.calls[0]).toMatchObject({ url: "/api/_hosted/dictate", init: { method: "POST", headers: { "content-type": "audio/wav", "x-weft-principal": "usr_dana" } } });
    const refused = await transcribe(new Blob([]), fetchOf(503, { ok: false, _tag: "DictationRefusal", code: "DICTATION_UNAVAILABLE", message: "Voice transcription needs the OpenAI provider" }).f).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(DictationError);
    expect(refused).toMatchObject({ code: "DICTATION_UNAVAILABLE", status: 503, message: "Voice transcription needs the OpenAI provider" });
    const hosted = await transcribe(new Blob([]), fetchOf(200, { ok: false, code: "DICTATION_BUDGET", message: "Today's dictation is used up." }).f).catch((e: unknown) => e);
    expect(hosted).toMatchObject({ code: "DICTATION_BUDGET", status: 200 });
    const limited = await transcribe(new Blob([]), fetchOf(429, { _tag: "RateLimitExceeded", code: "DICTATION_RATE_LIMITED", message: "Too many" }).f).catch((e: unknown) => e);
    expect(limited).toMatchObject({ code: "DICTATION_RATE_LIMITED", status: 429 });
    const down = await transcribe(new Blob([]), (async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch).catch((e: unknown) => e);
    expect(down).toMatchObject({ code: null, status: 0 });
  });
  it("cuts the clip at the cap it is given (15 s for the local route)", async () => {
    const made: number[] = [];
    const audio: OfflineAudio = (_c, frames) => {
      made.push(frames);
      return {
        decodeAudioData: async () => ({ duration: 15.4 }), destination: "d",
        createBufferSource: () => ({ buffer: null, connect: () => undefined, start: () => undefined }),
        startRendering: async () => ({ getChannelData: () => new Float32Array(1) }),
      } as unknown as OfflineAudioContext;
    };
    await toDictationWav(new Blob([new Uint8Array(1)]), audio, 15);
    expect(made[1]).toBe(15 * 16_000);
  });
});

type Handler = { onresult: ((e: unknown) => void) | null; onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null };
function fakeRecognition(script: (r: Handler) => void) {
  return class {
    lang = ""; interimResults = false; continuous = false; maxAlternatives = 1;
    onresult: Handler["onresult"] = null; onerror: Handler["onerror"] = null; onend: Handler["onend"] = null;
    start() { queueMicrotask(() => script(this)); }
    stop() { this.onend?.(); }
    abort() { /* nothing */ }
  };
}
const result = (parts: [string, boolean][]) => ({ resultIndex: 0, results: parts.map(([t, f]) => Object.assign([{ transcript: t }], { isFinal: f })) });

describe("listen (live recognition, mocked)", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("shows the partial transcript and hands over the final one", async () => {
    vi.stubGlobal("window", { SpeechRecognition: fakeRecognition((r) => { r.onresult?.(result([["How do I ", false]])); r.onresult?.(result([["How do I approve time off", true]])); r.onend?.(); }) });
    const partial: string[] = [];
    const final = await new Promise<string>((resolve, reject) => listen({ onPartial: (t) => partial.push(t), onFinal: resolve, onError: reject }, "live"));
    expect(partial).toEqual(["How do I", "How do I approve time off"]);
    expect(final).toBe("How do I approve time off");
  });
  it("says plainly when the microphone is not allowed, or nothing was heard", async () => {
    vi.stubGlobal("window", { SpeechRecognition: fakeRecognition((r) => r.onerror?.({ error: "not-allowed" })) });
    expect(await new Promise((resolve) => listen({ onPartial: () => undefined, onFinal: () => undefined, onError: resolve }, "live"))).toBe(VOICE_COPY.denied);
    vi.stubGlobal("window", { SpeechRecognition: fakeRecognition((r) => r.onend?.()) });
    expect(await new Promise((resolve) => listen({ onPartial: () => undefined, onFinal: () => undefined, onError: resolve }, "live"))).toBe(VOICE_COPY.noSpeech);
  });
  it("when the person ends the turn, a session the browser ends on its own (or its no-speech) starts again and keeps the words", async () => {
    // Chrome ends a continuous session on its own after a silence; a pause never ends the turn (Nitish, 2026-10-27).
    let starts = 0;
    vi.stubGlobal("window", { SpeechRecognition: fakeRecognition((r) => {
      starts += 1;
      if (starts === 1) { r.onresult?.(result([["Who is out", true]])); r.onend?.(); return; }
      if (starts === 2) { r.onerror?.({ error: "no-speech" }); r.onend?.(); return; }
      if (starts === 3) r.onresult?.(result([["next month", true]]));
    }) });
    const partial: string[] = [];
    let final: string | null = null;
    const me = listen({ onPartial: (t) => partial.push(t), onFinal: (t) => { final = t; }, onError: (m) => { throw new Error(m); } }, "live", { pauseEnds: false, quietStopMs: 60_000, noSpeechMs: 60_000 });
    await vi.waitFor(() => expect(partial.at(-1)).toBe("Who is out next month"));
    expect(starts).toBe(3);
    expect(final).toBeNull();
    // The person sends: the turn ends with every word.
    me.stop();
    expect(final).toBe("Who is out next month");
    // Without pauseEnds false the browser's end is the turn's end, as before.
    vi.stubGlobal("window", { SpeechRecognition: fakeRecognition((r) => { r.onresult?.(result([["Where is the audit log?", true]])); r.onend?.(); }) });
    expect(await new Promise((resolve, reject) => listen({ onPartial: () => undefined, onFinal: resolve, onError: reject }, "live"))).toBe("Where is the audit log?");
  });
  it("says why voice is unavailable when the browser has none (here: it cannot record either)", async () => {
    expect(await new Promise((resolve) => listen({ onPartial: () => undefined, onFinal: () => undefined, onError: resolve }, "none"))).toBe(VOICE_COPY.noRecorder);
  });
});

describe("voice out", () => {
  const env = (over: Partial<VoiceOutEnv>): VoiceOutEnv => ({ webgpu: true, shaderF16: true, jspi: true, voiceFile: true, modelCached: true, hosted: true, localVoice: true, failed: new Set(), ...over });
  it("tries the server voice first, then the in-browser voice from its cache, then the device's own voice", () => {
    expect(voiceOutChain(env({}))).toEqual(["server", "chatterbox", "browser"]);
    // While the server voice works, the in-browser voice never starts its 396 MB download just to speak.
    expect(voiceOutChain(env({ modelCached: false }))).toEqual(["server", "browser"]);
    // On the local app the server voice is there when health says the API speaks.
    expect(voiceOutChain(env({ hosted: false, serverSpeech: true }))).toEqual(["server", "chatterbox", "browser"]);
    expect(voiceOutChain(env({ hosted: false, serverSpeech: true, modelCached: false }))).toEqual(["server", "browser"]);
    // Without a server voice the in-browser voice comes first and may download, as before.
    expect(voiceOutChain(env({ hosted: false, modelCached: false }))).toEqual(["chatterbox", "browser"]);
    expect(voiceOutChain(env({ hosted: false, serverSpeech: false, modelCached: false }))).toEqual(["chatterbox", "browser"]);
    // A deployment with a server voice that refused (for the session, or until the day's caps refill) falls to the
    // device's own voice: the in-browser one still speaks only from its cache, and never downloads.
    expect(voiceOutChain(env({ failed: new Set(["server"]), modelCached: false }))).toEqual(["browser"]);
    expect(voiceOutChain(env({ hosted: false, serverSpeech: true, failed: new Set(["server"]), modelCached: false }))).toEqual(["browser"]);
    expect(voiceOutChain(env({ failed: new Set(["server"]) }))).toEqual(["chatterbox", "browser"]);
    expect(voiceOutChain(env({ webgpu: false }))).toEqual(["server", "browser"]);
    // The language model's key and value cache is float16: an adapter without shader-f16 cannot run it.
    expect(voiceOutChain(env({ shaderF16: false }))).toEqual(["server", "browser"]);
    expect(voiceOutChain(env({ voiceFile: false }))).toEqual(["server", "browser"]);
    expect(voiceOutChain(env({ hosted: false, webgpu: false }))).toEqual(["browser"]);
    expect(voiceOutChain(env({ failed: new Set(["chatterbox"]) }))).toEqual(["server", "browser"]);
    expect(voiceOutChain(env({ failed: new Set(["chatterbox", "server"]) }))).toEqual(["browser"]);
    expect(voiceOutChain(env({ webgpu: false, hosted: false, localVoice: false }))).toEqual([]);
  });
  it("picks a voice the device provides, never a network one", () => {
    const v = (lang: string, localService: boolean, d = false) => ({ lang, localService, default: d, name: `${lang}${localService}` });
    expect(pickLocalVoice([v("en-US", false, true), v("fr-FR", true), v("en-GB", true)])?.lang).toBe("en-GB");
    expect(pickLocalVoice([v("en-US", true), v("en-GB", true, true)])?.lang).toBe("en-GB");
    expect(pickLocalVoice([v("en-US", false), v("en-GB", false)])).toBeNull();
  });
  it("speaks the answer's words without citations or ids, cut at a sentence", () => {
    expect(spokenText("Four paychecks need review [res_0001]. Open wrk_0026 first.", 200)).toBe("Four paychecks need review . Open first.");
    expect(spokenText("This is the first sentence. And then a second one follows here.", 40)).toBe("This is the first sentence.");
  });
});

describe("the in-browser voice, pure parts", () => {
  it("round-trips the fixed voice file", () => {
    const tensors: VoiceTensor[] = [
      { name: "audio_features", dtype: "float16", dims: [1, 2, 2], data: new Uint16Array([0x3c00, 0, 0x4000, 0xbc00]) },
      { name: "audio_tokens", dtype: "int64", dims: [1, 3], data: new BigInt64Array([1n, 2n, 3n]) },
      { name: "speaker_embeddings", dtype: "float32", dims: [1, 2], data: new Float32Array([0.5, -0.5]) },
      { name: "speaker_features", dtype: "float32", dims: [1, 1, 2], data: new Float32Array([1, 2]) },
    ];
    const back = decodeVoice(encodeVoice(tensors).slice().buffer);
    expect([...(back.get("audio_tokens")!.data as BigInt64Array)]).toEqual([1n, 2n, 3n]);
    expect([...(back.get("speaker_embeddings")!.data as Float32Array)]).toEqual([0.5, -0.5]);
    expect(() => decodeVoice(new Uint8Array([1, 2, 3, 4]).buffer)).toThrow(/not a Weft voice file/);
  });
  it("reads half floats and joins sequences", () => {
    expect(halfToFloat(0x3c00)).toBe(1);
    expect(halfToFloat(0xc000)).toBe(-2);
    expect(halfToFloat(0x7c00)).toBe(Infinity);
    expect(concatSeq(new Float32Array([1, 2]), [1, 1, 2], new Float32Array([3, 4]), [1, 1, 2])).toEqual({ data: new Float32Array([1, 2, 3, 4]), dims: [1, 2, 2] });
  });
  it("says a long answer in utterances of whole sentences, each within the cap, losing no words", () => {
    const answer = "Requests are on the Time Off page. A new hire asks from the portal; each request runs its checks before it reaches the manager.";
    expect(utterances(answer)).toEqual(["Requests are on the Time Off page.", "A new hire asks from the portal; each request runs its checks before it reaches the manager."]);
    expect(utterances("Pay is up 12.5% this period. That is all.")).toEqual(["Pay is up 12.5% this period. That is all."]);
    const long = "The largest change is on one paycheck, which is up because of a retro raise, an overtime correction, a bonus approved late, and a move to another state with its own withholding.";
    const parts = utterances(long);
    expect(parts.length).toBe(2);
    expect(parts.every((p) => p.length <= UTTERANCE_MAX_CHARS)).toBe(true);
    expect(parts[0]).toMatch(/,$/);
    expect(parts.join(" ")).toBe(long);
    const words = "word ".repeat(100).trim();
    expect(utterances(words).every((p) => p.length <= UTTERANCE_MAX_CHARS && !p.startsWith(" "))).toBe(true);
    expect(utterances(words).join(" ")).toBe(words);
    expect(utterances("  ")).toEqual([]);
  });
  it("penalizes repeats, samples within top-p, and builds the decoder's tokens", () => {
    const logits = new Float32Array([2, -2, 1]);
    applyRepetitionPenalty(logits, [0, 1], 2);
    expect([...logits]).toEqual([1, -4, 1]);
    expect(sampleToken(new Float32Array([10, 0, 0]), { temperature: 1, topK: 3, topP: 0.5 }, () => 0.99)).toBe(0);
    expect([...speechTokens([7, 8], [START_SPEECH, 5, 6, STOP_SPEECH])]).toEqual([7n, 8n, 5n, 6n, BigInt(SILENCE), BigInt(SILENCE), BigInt(SILENCE)]);
  });
});
