// Live captions (the conversation spec 5), mocked: the end of turn from synthetic VAD frames (onset, the 400 ms
// segment pause, 900 ms of silence, the 1.5 s hold after a trailing "and", no speech, the cut of a long segment, the
// 30 s cap, ending on request), LocalAgreement-2's committed and tentative words, the pinned model files and plans,
// the speed probe, Moonshine's greedy loop on a stand-in runtime, the mode order with the stopgaps, the stopgap's own
// silence end of turn, the page's listener over a stand-in worker and microphone (live words, the final words, the
// tracks stopped, Stop and Escape, the fallback when the model cannot run), and the capture worklet's 16 kHz frames.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTINUERS, endsOnContinuer, FRAME_MS, lastWordOf, LocalAgreement, liveText, liveWords, TURN, TurnTracker, type TurnEvent } from "../src/components/assist/turn-core";
import {
  ASR_FILES, ASR_PLANS, ASR_REPOS, asrAvailability, bytesOf, fileMatches, FIRST_PLAN, firstFiles, hfUrl, percentOf, planFiles, PROBE, probeVerdict, upgradePlan,
  type AsrState, type FromWorker,
} from "../src/components/assist/local-asr-core";
import { argmaxLast, EOS, looping, maxTokensFor, MOONSHINE_SHAPE, transcribePass, type Moonshine } from "../src/components/assist/moonshine-core";
import { captionsLoading, liveSilenceMs, VOICE_COPY, VOICE_IN_MAX_SECONDS, voiceInAfterCaptions, voiceInMode, type VoiceInEnv } from "../src/components/assist/voice-core";
import { captionsLine, splitLive } from "../src/components/assist/live-words";

// ---- frames ---------------------------------------------------------------------------------------------------------
const frames = (ms: number) => Math.ceil(ms / FRAME_MS);
/** Feeds `n` frames of probability `p`; returns every event with the frame it happened at. */
function feed(t: TurnTracker, p: number, n: number, out: (TurnEvent & { at: number })[] = []) {
  for (let i = 0; i < n; i++) for (const e of t.push(p)) out.push({ ...e, at: t.frame });
  return out;
}

describe("end of turn (turn-core.ts)", () => {
  it("starts speech at p > 0.5 for two frames, keeps it while p >= 0.35, and keeps 256 ms before the onset", () => {
    const t = new TurnTracker();
    const ev = feed(t, 0.1, 20);
    feed(t, 0.9, 1, ev);
    expect(ev).toEqual([]);
    feed(t, 0.9, 1, ev);
    expect(ev.map((e) => e.type)).toEqual(["onset", "segment-open"]);
    expect(ev[0]).toMatchObject({ type: "onset", frame: 20 });
    expect(ev[1]).toMatchObject({ from: 20 - TURN.prerollFrames });
    feed(t, 0.4, 30, ev);   // 0.35 <= p: still speech, nothing commits
    expect(ev.map((e) => e.type)).toEqual(["onset", "segment-open"]);
  });
  it("commits a segment after a 400 ms pause and ends the turn after 900 ms of silence", () => {
    const t = new TurnTracker();
    const ev = feed(t, 0.9, frames(600));
    const spoke = t.frame;
    feed(t, 0.05, frames(400) - 1, ev);
    expect(ev.some((e) => e.type === "segment-commit")).toBe(false);
    feed(t, 0.05, 1, ev);
    const commit = ev.find((e) => e.type === "segment-commit")!;
    expect(commit).toMatchObject({ segment: 0, from: 0, to: spoke + TURN.postrollFrames });
    feed(t, 0.05, frames(900) - frames(400) - 1, ev);
    expect(ev.some((e) => e.type === "turn-end")).toBe(false);
    feed(t, 0.05, 1, ev);
    expect(ev.at(-1)).toMatchObject({ type: "turn-end", reason: "silence", to: spoke + TURN.postrollFrames });
    expect(t.ended).toBe(true);
    expect(t.push(0.9)).toEqual([]);
  });
  it("waits 1.5 s instead of 0.9 s when the last word is a continuer ('and', 'so'), then ends", () => {
    let last = "and";
    const t = new TurnTracker({ lastWord: () => last });
    const ev = feed(t, 0.9, frames(700));
    feed(t, 0.05, frames(1000), ev);
    expect(ev.some((e) => e.type === "turn-end")).toBe(false);
    feed(t, 0.05, frames(TURN.continuerSilenceMs) - frames(1000), ev);
    expect(ev.at(-1)).toMatchObject({ type: "turn-end" });
    // The same pause after an ordinary word ends at 900 ms.
    last = "log";
    const u = new TurnTracker({ lastWord: () => last });
    const ev2 = feed(u, 0.9, frames(700));
    feed(u, 0.05, frames(TURN.endSilenceMs), ev2);
    expect(ev2.at(-1)).toMatchObject({ type: "turn-end" });
    for (const w of ["and", "but", "so", "or", "because", "the", "a", "to", "of", "um", "uh", "like"]) expect(CONTINUERS.has(w)).toBe(true);
  });
  it("a blip shorter than 250 ms never ends a turn; nothing in 6 s is no speech; a window with its own clock never is", () => {
    const t = new TurnTracker();
    const ev = feed(t, 0.9, 3);   // 96 ms
    feed(t, 0.05, frames(2000), ev);
    expect(ev.some((e) => e.type === "turn-end")).toBe(false);
    const quiet = new TurnTracker();
    const q = feed(quiet, 0.1, frames(TURN.noSpeechMs) - 1);
    expect(q).toEqual([]);
    feed(quiet, 0.1, 1, q);
    expect(q).toEqual([expect.objectContaining({ type: "no-speech" })]);
    const open = new TurnTracker({ noSpeechMs: Infinity });
    expect(feed(open, 0.1, frames(60_000))).toEqual([]);
    expect(open.heard).toBe(false);
  });
  it("cuts a long segment at its quietest frame in the last 3 s, so live passes never re-read the whole turn", () => {
    const t = new TurnTracker({ maxSegmentFrames: frames(TURN.maxSegmentMs) });
    const ev: (TurnEvent & { at: number })[] = [];
    for (let i = 0; i < frames(TURN.maxSegmentMs) + 4; i++) for (const e of t.push(i === 200 ? 0.36 : 0.9)) ev.push({ ...e, at: t.frame });
    const cut = ev.find((e) => e.type === "segment-commit");
    expect(cut).toMatchObject({ segment: 0, to: 200 });
    expect(ev.find((e) => e.type === "segment-open" && e.segment === 1)).toMatchObject({ from: 201 });
  });
  it("ends a turn at the 30 s cap, and on request with what it heard (or as no speech)", () => {
    expect(VOICE_IN_MAX_SECONDS).toBe(30);
    const t = new TurnTracker({ maxTurnFrames: frames(VOICE_IN_MAX_SECONDS * 1000) });
    const ev = feed(t, 0.9, frames(31_000));
    expect(ev.filter((e) => e.type === "turn-end")).toEqual([expect.objectContaining({ reason: "cap" })]);
    const asked = new TurnTracker();
    feed(asked, 0.9, frames(500));
    expect(asked.end().map((e) => e.type)).toEqual(["segment-commit", "turn-end"]);
    expect(asked.end()).toEqual([]);
    const none = new TurnTracker();
    feed(none, 0.1, 10);
    expect(none.end()).toEqual([{ type: "no-speech" }]);
  });
  it("reads the last word for the hold", () => {
    expect(lastWordOf("Where is the audit log, and")).toBe("and");
    expect(lastWordOf("So.")).toBe("so");
    expect(lastWordOf("")).toBe("");
    expect(endsOnContinuer("show me payroll and")).toBe(true);
    expect(endsOnContinuer("show me payroll")).toBe(false);
  });
});

describe("live words (LocalAgreement-2)", () => {
  it("commits words two passes agree on, never revises them, and leaves the rest tentative", () => {
    const a = new LocalAgreement();
    expect(a.update("where is")).toEqual({ committed: [], tentative: ["where", "is"] });
    expect(a.update("where is the")).toEqual({ committed: ["where", "is"], tentative: ["the"] });
    expect(a.update("Where is the audit")).toEqual({ committed: ["where", "is", "the"], tentative: ["audit"] });
    // A pass that disagrees changes only the tentative tail.
    expect(a.update("where is the order log")).toEqual({ committed: ["where", "is", "the"], tentative: ["order", "log"] });
    expect(a.update("where is the audit log.")).toEqual({ committed: ["where", "is", "the"], tentative: ["audit", "log."] });
  });
  it("joins earlier segments and the open one's committed words, then its tail", () => {
    expect(liveWords(["Show me payroll", undefined, ""], { committed: ["and", "the"], tentative: ["audit", "log"] })).toEqual({ committed: "Show me payroll and the", tentative: "audit log" });
    expect(liveWords(["Where is the audit log?"], null)).toEqual({ committed: "Where is the audit log?", tentative: "" });
    expect(liveText({ committed: "Where is", tentative: "the" })).toBe("Where is the");
    expect(liveText({ committed: "", tentative: "the" })).toBe("the");
    expect(splitLive("Where is the audit", "the audit")).toEqual({ head: "Where is ", tail: "the audit" });
    expect(splitLive("Where is it", "the audit")).toEqual({ head: "Where is it", tail: "" });
  });
});

describe("the pinned models (local-asr-core.ts)", () => {
  it("pins each repository to a full revision and fetches only from huggingface.co", () => {
    for (const r of Object.values(ASR_REPOS)) expect(r.rev).toMatch(/^[0-9a-f]{40}$/);
    for (const f of Object.values(ASR_FILES)) {
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(hfUrl(f)).toBe(`https://huggingface.co/${f.repo}/resolve/${f.rev}/${f.path}`);
    }
    expect(ASR_REPOS.vad).toEqual({ repo: "onnx-community/silero-vad", rev: "e71cae966052b992a7eca6b17738916ce0eca4ec" });
  });
  it("starts with tiny (encoder fp32, decoder int8, WASM: 57.2 MB with the tokenizer and VAD); base swaps in on WebGPU or WASM", () => {
    expect(FIRST_PLAN).toBe("tiny-e32d8-wasm");
    expect(ASR_PLANS[FIRST_PLAN]).toMatchObject({ model: "tiny", ep: "wasm", encoder: { path: "onnx/encoder_model.onnx" }, decoder: { path: "onnx/decoder_model_merged_int8.onnx" } });
    expect((bytesOf(firstFiles()) / 1e6).toFixed(1)).toBe("57.2");
    expect((bytesOf(planFiles(ASR_PLANS["base-fp32q4-webgpu"])) / 1e6).toFixed(1)).toBe("159.7");
    expect((bytesOf(planFiles(ASR_PLANS["base-e32d8-wasm"])) / 1e6).toFixed(1)).toBe("129.4");
    // Base reuses tiny's tokenizer and the VAD: only its two graphs download.
    expect(planFiles(ASR_PLANS["base-fp32q4-webgpu"], false).map((f) => f.path)).toEqual(["onnx/encoder_model.onnx", "onnx/decoder_model_merged_q4.onnx"]);
    expect(upgradePlan({ webgpu: true, jspi: true, constrained: false })).toBe("base-fp32q4-webgpu");
    expect(upgradePlan({ webgpu: true, jspi: false, constrained: false })).toBe("base-e32d8-wasm");
    expect(upgradePlan({ webgpu: false, jspi: true, constrained: false })).toBe("base-e32d8-wasm");
    expect(upgradePlan({ webgpu: true, jspi: true, constrained: true })).toBeNull();
    // Never tiny int8 (13.7% to 16.4% word errors) nor tiny on WebGPU (slower than WASM).
    for (const p of Object.values(ASR_PLANS)) expect(p.model === "tiny" ? p.ep : "wasm").toBe("wasm");
    expect(Object.values(ASR_PLANS).some((p) => p.encoder.path.includes("int8"))).toBe(false);
  });
  it("the speed probe: base over 250 ms keeps tiny; tiny over 400 ms is too slow for live captions", () => {
    expect(PROBE).toMatchObject({ seconds: 3, baseMaxMs: 250, tinyMaxMs: 400 });
    expect(probeVerdict("base", 171)).toBe("ok");
    expect(probeVerdict("base", 251)).toBe("keep-tiny");
    expect(probeVerdict("tiny", 88)).toBe("ok");
    expect(probeVerdict("tiny", 401)).toBe("too-slow");
    expect(probeVerdict("tiny", Number.NaN)).toBe("too-slow");
    expect(probeVerdict("base", Number.POSITIVE_INFINITY)).toBe("keep-tiny");
  });
  it("checks a download's size and hash, and shows whole percents that reach 100 only when done", () => {
    const f = ASR_FILES.vad;
    expect(fileMatches(f, f.bytes, f.sha256)).toBe(true);
    expect(fileMatches(f, f.bytes, f.sha256.toUpperCase())).toBe(true);
    expect(fileMatches(f, f.bytes - 1, f.sha256)).toBe(false);
    expect(fileMatches(f, f.bytes, "0".repeat(64))).toBe(false);
    expect(percentOf(0, 100)).toBe(0);
    expect(percentOf(99.9, 100)).toBe(99);
    expect(percentOf(100, 100)).toBe(100);
    expect(percentOf(5, 0)).toBe(0);
  });
  it("says a turn can start now only once the model is in the cache or loaded", () => {
    const s = (status: AsrState["status"], progress: number | null = null): AsrState => ({ status, progress, model: null });
    expect(asrAvailability(s("ready"))).toBe("ready");
    expect(asrAvailability(s("cached"))).toBe("ready");
    expect(asrAvailability(s("loading"))).toBe("ready");
    expect(asrAvailability(s("loading", 12))).toBe("pending");
    expect(asrAvailability(s("absent"))).toBe("pending");
    expect(asrAvailability(s("unknown"))).toBe("pending");
    for (const off of ["unsupported", "failed", "slow"] as const) expect(asrAvailability(s(off))).toBe("off");
  });
});

// ---- Moonshine on a stand-in runtime ----------------------------------------------------------------------------------
class T { constructor(readonly type: string, readonly data: unknown, readonly dims: number[]) {} disposed = false; dispose() { this.disposed = true; } }
/** A decoder that says `tokens` in order (then EOS), recording what it was fed. */
function fakeMoonshine(tokens: number[], vocab = 8) {
  const fed: Record<string, unknown>[] = [];
  let step = 0;
  const shape = MOONSHINE_SHAPE.tiny;
  const ort = { Tensor: T } as unknown as Moonshine["ort"];
  const encoder = { run: async () => ({ last_hidden_state: new T("float32", new Float32Array(4), [1, 1, 4]) }) };
  const decoder = {
    run: async (feeds: Record<string, unknown>) => {
      fed.push(feeds);
      const next = step < tokens.length ? tokens[step]! : EOS;
      step++;
      const logits = new Float32Array(vocab);
      logits[next] = 10;
      const out: Record<string, unknown> = { logits: new T("float32", logits, [1, 1, vocab]) };
      for (let l = 0; l < shape.layers; l++) for (const k of ["decoder.key", "decoder.value", "encoder.key", "encoder.value"]) out[`present.${l}.${k}`] = new T("float32", new Float32Array(0), [1, 8, step, 36]);
      return out;
    },
  };
  return { m: { ort, encoder, decoder, shape, onGpu: false } as unknown as Moonshine, fed };
}

describe("Moonshine's greedy loop (moonshine-core.ts)", () => {
  it("decodes until EOS, feeding the cache back and the encoder's cross-attention cache from the first step", async () => {
    const { m, fed } = fakeMoonshine([5, 6, 7]);
    const r = await transcribePass(m, new Float32Array(16_000));
    expect(r.ids).toEqual([5, 6, 7]);
    expect(r.stopped).toBe("eos");
    expect(fed).toHaveLength(4);
    expect((fed[0]!.use_cache_branch as T).data).toEqual(new Uint8Array([0]));
    expect((fed[1]!.use_cache_branch as T).data).toEqual(new Uint8Array([1]));
    expect(fed[2]!["past_key_values.0.encoder.key"]).toBe(fed[1]!["past_key_values.0.encoder.key"]);
    expect((fed[1]!.input_ids as T).data).toEqual(BigInt64Array.from([5n]));
  });
  it("stops a loop on silence, keeps to the token budget, and the probe decodes its fixed steps", async () => {
    expect((await transcribePass(fakeMoonshine(Array(30).fill(3)).m, new Float32Array(16_000))).stopped).toBe("loop");
    expect(looping([1, 2, 1, 2, 1, 2, 1, 2])).toBe(true);
    expect(looping([1, 2, 3, 4, 5, 6, 7, 1])).toBe(false);
    expect(maxTokensFor(16_000 * 3)).toBe(26);
    expect(maxTokensFor(16_000 * 60)).toBe(224);
    const budget = await transcribePass(fakeMoonshine([4, 5, 6, 7, 4, 5]).m, new Float32Array(16_000), 3);
    expect(budget).toMatchObject({ ids: [4, 5, 6], stopped: "budget", steps: 3 });
    // The probe: EOS at once, still 20 steps.
    const probe = await transcribePass(fakeMoonshine([]).m, new Float32Array(16_000 * 3), maxTokensFor(48_000), PROBE.steps);
    expect(probe.steps).toBeGreaterThanOrEqual(PROBE.steps);
    expect(argmaxLast(new Float32Array([0, 0, 9, 1, 3, 2]), 3)).toBe(1);
  });
});

// ---- the mode order ---------------------------------------------------------------------------------------------------
describe("voice in's order with live captions (voice-core.ts)", () => {
  const env = (over: Partial<VoiceInEnv>): VoiceInEnv => ({ speechRecognition: true, mediaRecorder: true, getUserMedia: true, hosted: false, dictation: false, liveFailed: false, ...over });
  it("uses live captions everywhere once their model is in the cache", () => {
    for (const e of [env({}), env({ speechRecognition: false }), env({ hosted: true }), env({ liveFailed: true, dictation: true })]) expect(voiceInMode({ ...e, localAsr: "ready" })).toBe("local");
  });
  it("until then: the browser's own service as a stopgap, else a clip, else live captions wait for their download", () => {
    expect(voiceInMode(env({ localAsr: "pending" }))).toBe("live");
    expect(voiceInMode(env({ localAsr: "pending", speechRecognition: false, hosted: true }))).toBe("record");
    expect(voiceInMode(env({ localAsr: "pending", liveFailed: true, dictation: true }))).toBe("record");
    expect(voiceInMode(env({ localAsr: "pending", speechRecognition: false }))).toBe("local");
    // Helium without a clip route: its service failed once, so the download is the way to live words.
    expect(voiceInMode(env({ localAsr: "pending", liveFailed: true }))).toBe("local");
    expect(voiceInMode(env({ localAsr: "off", speechRecognition: false }))).toBe("none");
  });
  it("when live captions cannot go on, the stopgap or a clip takes over", () => {
    expect(voiceInAfterCaptions(env({ localAsr: "ready" }))).toBe("live");
    expect(voiceInAfterCaptions(env({ localAsr: "ready", speechRecognition: false, hosted: true }))).toBe("record");
    expect(voiceInAfterCaptions(env({ localAsr: "ready", speechRecognition: false }))).toBe("none");
  });
  it("the stopgap ends its turn after 900 ms of silence, 1.5 s after a trailing continuer", () => {
    expect(liveSilenceMs("where is the audit log")).toBe(900);
    expect(liveSilenceMs("show me payroll and")).toBe(1500);
  });
  it("says how live captions are doing, in words with no dashes", () => {
    expect(captionsLoading(42)).toBe("Getting live captions ready (42%).");
    expect(captionsLine({ status: "loading", progress: 7 }, "live")).toBe("Getting live captions ready (7%).");
    expect(captionsLine({ status: "loading", progress: null }, "local")).toBeNull();
    expect(captionsLine({ status: "failed", progress: null }, "record")).toBe(VOICE_COPY.captionsFailed);
    expect(captionsLine({ status: "slow", progress: null }, "record")).toBe(VOICE_COPY.captionsSlow);
    expect(captionsLine({ status: "failed", progress: null }, "live")).toBeNull();
    expect(VOICE_COPY.captionsFailed).toBe("Live captions could not load. Your words will appear when you stop.");
    expect(VOICE_COPY.captionsSlow).toBe("Live captions are too slow on this device. Your words will appear when you stop.");
    expect(VOICE_COPY.stopgap).toBe("While live captions get ready, this browser's speech service hears you.");
    for (const s of [VOICE_COPY.captionsFailed, VOICE_COPY.captionsSlow, VOICE_COPY.stopgap, captionsLoading(5)]) expect(s).not.toMatch(new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]|--`));
  });
});

// ---- the stopgap's continuous mode -------------------------------------------------------------------------------------
type Rec = { onresult: ((e: unknown) => void) | null; onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null; continuous: boolean; stopped: number; aborted: number };
function stopgap() {
  const made: Rec[] = [];
  const R = class {
    lang = ""; interimResults = false; continuous = false; maxAlternatives = 1;
    onresult: ((e: unknown) => void) | null = null; onerror: ((e: { error: string }) => void) | null = null; onend: (() => void) | null = null;
    stopped = 0; aborted = 0;
    constructor() { made.push(this as unknown as Rec); }
    start() {}
    stop() { this.stopped++; queueMicrotask(() => this.onend?.()); }
    abort() { this.aborted++; }
  };
  return { R, made };
}
const said = (parts: [string, boolean][]) => ({ resultIndex: 0, results: parts.map(([t, f]) => Object.assign([{ transcript: t }], { isFinal: f })) });

describe("the stopgap (the browser's speech service), continuous with Weft's own end of turn", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  const load = async () => (await import("../src/components/assist/voice-in")).listen;
  it("never lets the browser end the turn: 900 ms after the last words it stops, and the words are the question", async () => {
    const { R, made } = stopgap();
    vi.stubGlobal("window", { SpeechRecognition: R });
    const listen = await load();
    const h = { onPartial: vi.fn(), onFinal: vi.fn(), onError: vi.fn(), onSpeech: vi.fn() };
    listen(h, "live");
    const r = made[0]!;
    expect(r.continuous).toBe(true);
    r.onresult?.(said([["where is the", false]]));
    expect(h.onSpeech).toHaveBeenCalledTimes(1);
    expect(h.onPartial).toHaveBeenLastCalledWith("where is the", "where is the");
    await vi.advanceTimersByTimeAsync(800);
    r.onresult?.(said([["where is the audit log", true]]));
    await vi.advanceTimersByTimeAsync(850);
    expect(r.stopped).toBe(0);
    await vi.advanceTimersByTimeAsync(100);
    expect(r.stopped).toBe(1);
    expect(h.onFinal).toHaveBeenCalledWith("where is the audit log");
  });
  it("holds 1.5 s after a trailing 'and', says no speech after 6 s of nothing, and stops at 30 s", async () => {
    const { R, made } = stopgap();
    vi.stubGlobal("window", { SpeechRecognition: R });
    const listen = await load();
    listen({ onPartial: vi.fn(), onFinal: vi.fn(), onError: vi.fn() }, "live");
    made[0]!.onresult?.(said([["show me payroll and", false]]));
    await vi.advanceTimersByTimeAsync(1_400);
    expect(made[0]!.stopped).toBe(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(made[0]!.stopped).toBe(1);

    const quiet = { onPartial: vi.fn(), onFinal: vi.fn(), onError: vi.fn() };
    listen(quiet, "live");
    await vi.advanceTimersByTimeAsync(6_000);
    expect(quiet.onError).toHaveBeenCalledWith(VOICE_COPY.noSpeech);

    const window8 = { onPartial: vi.fn(), onFinal: vi.fn(), onError: vi.fn() };
    listen(window8, "live", { noSpeechMs: null });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(made[2]!.stopped).toBe(0);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(made[2]!.stopped).toBe(1);
  });
});

// ---- the page's listener over a stand-in worker and microphone ---------------------------------------------------------
interface Harness { posted: { msg: { type: string; id?: string; opts?: unknown }; transfer: unknown[] }[]; reply(m: FromWorker): void; tracks: { stopped: boolean; stop(): void; addEventListener(t: string, f: () => void): void; ended?: () => void }[]; suspended: number; workletModules: string[] }
function stubBrowser(o: { deny?: string; cached?: boolean } = {}): Harness {
  const h: Harness = { posted: [], reply: () => undefined, tracks: [], suspended: 0, workletModules: [] };
  class FakeWorker {
    onmessage: ((e: { data: FromWorker }) => void) | null = null;
    onerror: (() => void) | null = null;
    constructor() { h.reply = (m) => this.onmessage?.({ data: m }); }
    postMessage(msg: { type: string }, transfer: unknown[] = []) { h.posted.push({ msg, transfer }); }
    terminate() {}
  }
  class FakeNode { port = { postMessage: vi.fn() }; connect(n: unknown) { return n; } disconnect() {} }
  class FakeContext {
    destination = {};
    audioWorklet = { addModule: async (u: string) => { h.workletModules.push(u); } };
    async resume() {}
    async suspend() { h.suspended++; }
    createMediaStreamSource() { return { connect: () => undefined, disconnect: () => undefined }; }
    createGain() { return { gain: { value: 1 }, connect: (n: unknown) => n, disconnect: () => undefined }; }
  }
  const cache = { match: async () => (o.cached ? new Response("x") : undefined) };
  vi.stubGlobal("window", { isSecureContext: true, matchMedia: () => ({ matches: false }) });
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal("AudioWorkletNode", FakeNode);
  vi.stubGlobal("AudioContext", FakeContext);
  vi.stubGlobal("caches", { open: async () => cache });
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: async () => {
        if (o.deny) throw Object.assign(new Error("no"), { name: o.deny });
        const track = { stopped: false, stop() { this.stopped = true; }, addEventListener(_t: string, f: () => void) { this.ended = f; }, ended: undefined as undefined | (() => void) };
        h.tracks.push(track);
        return { getTracks: () => [track] };
      },
    },
  });
  return h;
}
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };

describe("listening through live captions (local-asr.ts, mocked)", () => {
  afterEach(async () => { (await import("../src/components/assist/local-asr")).resetLocalAsr(); vi.unstubAllGlobals(); });
  const handlers = () => ({ onPartial: vi.fn(), onFinal: vi.fn(), onError: vi.fn(), onState: vi.fn(), onSpeech: vi.fn(), onLevel: vi.fn() });

  it("loads the model on the first use only, then streams live words and hands over the final ones with the microphone let go", async () => {
    const b = stubBrowser({ cached: true });
    const asr = await import("../src/components/assist/local-asr");
    asr.resetLocalAsr();
    await asr.checkLocalAsr();
    expect(asr.asrState().status).toBe("cached");
    expect(b.posted).toEqual([]);   // reading the cache downloads nothing and starts no worker
    const h = handlers();
    const fallback = vi.fn(() => "none");
    asr.listenLocal(h, { noSpeechMs: 6000, maxTurnMs: 30_000 }, fallback);
    await flush();
    expect(b.posted.map((p) => p.msg.type)).toEqual(["init", "begin"]);
    expect(b.workletModules).toEqual(["/assist/asr/capture-worklet.js"]);
    const begin = b.posted[1]!.msg as { id: string; opts: unknown };
    expect(begin.opts).toEqual({ noSpeechMs: 6000, maxTurnMs: 30_000 });
    expect(b.posted[1]!.transfer).toHaveLength(1);
    expect(h.onState).toHaveBeenLastCalledWith("listening");
    b.reply({ type: "ready", model: "tiny", ep: "wasm", probeMs: 90 });
    expect(asr.asrState()).toMatchObject({ status: "ready", model: "tiny" });
    b.reply({ type: "onset", id: begin.id });
    b.reply({ type: "level", id: begin.id, level: 0.4 });
    b.reply({ type: "words", id: begin.id, committed: "where is", tentative: "the" });
    b.reply({ type: "words", id: "someone-else", committed: "not mine", tentative: "" });
    expect(h.onSpeech).toHaveBeenCalledTimes(1);
    expect(h.onLevel).toHaveBeenCalledWith(0.4);
    expect(h.onPartial).toHaveBeenCalledTimes(1);
    expect(h.onPartial).toHaveBeenLastCalledWith("where is the", "the");
    expect(b.tracks[0]!.stopped).toBe(false);
    b.reply({ type: "final", id: begin.id, text: "Where is the audit log?" });
    expect(h.onFinal).toHaveBeenCalledWith("Where is the audit log?");
    expect(b.tracks[0]!.stopped).toBe(true);
    expect(h.onState).toHaveBeenLastCalledWith("idle");
    expect(fallback).not.toHaveBeenCalled();
    // A second turn reuses the worker: no second init.
    asr.listenLocal(handlers(), { noSpeechMs: 6000, maxTurnMs: 30_000 }, fallback);
    await flush();
    expect(b.posted.map((p) => p.msg.type)).toEqual(["init", "begin", "begin"]);
  });

  it("Stop ends the turn at once (tracks stopped, the worker makes its final pass); cancel drops it", async () => {
    const b = stubBrowser({ cached: true });
    const asr = await import("../src/components/assist/local-asr");
    asr.resetLocalAsr();
    const h = handlers();
    const l = asr.listenLocal(h, { noSpeechMs: 6000, maxTurnMs: 30_000 }, () => "none");
    await flush();
    const id = (b.posted.find((p) => p.msg.type === "begin")!.msg as { id: string }).id;
    l.stop();
    expect(b.tracks[0]!.stopped).toBe(true);
    expect(b.posted.at(-1)!.msg).toEqual({ type: "end", id });
    expect(h.onState).toHaveBeenLastCalledWith("transcribing");
    b.reply({ type: "no-speech", id });
    expect(h.onError).toHaveBeenCalledWith(VOICE_COPY.noSpeech);

    const h2 = handlers();
    const l2 = asr.listenLocal(h2, { noSpeechMs: null, maxTurnMs: 30_000 }, () => "none");
    await flush();
    const id2 = (b.posted.filter((p) => p.msg.type === "begin").at(-1)!.msg as { id: string }).id;
    l2.cancel();
    expect(b.posted.at(-1)!.msg).toEqual({ type: "cancel", id: id2 });
    expect(b.tracks[1]!.stopped).toBe(true);
    b.reply({ type: "final", id: id2, text: "late words" });
    expect(h2.onFinal).not.toHaveBeenCalled();
  });

  it("one session holds the microphone: a second one (the panel's mic while the cursor listens) takes it over", async () => {
    const b = stubBrowser({ cached: true });
    const asr = await import("../src/components/assist/local-asr");
    asr.resetLocalAsr();
    const first = handlers();
    asr.listenLocal(first, { noSpeechMs: null, maxTurnMs: 30_000 }, () => "none");
    await flush();
    const firstId = (b.posted.find((p) => p.msg.type === "begin")!.msg as { id: string }).id;
    const second = handlers();
    asr.listenLocal(second, { noSpeechMs: 6000, maxTurnMs: 30_000 }, () => "none");
    expect(first.onError).toHaveBeenCalledWith(VOICE_COPY.moved);
    expect(b.tracks[0]!.stopped).toBe(true);
    expect(b.posted.some((p) => p.msg.type === "cancel" && p.msg.id === firstId)).toBe(true);
    await flush();
    expect(second.onState).toHaveBeenLastCalledWith("listening");
    expect(b.tracks[1]!.stopped).toBe(false);
  });

  it("a microphone unplugged mid-turn ends it with what was heard; a refused microphone says so", async () => {
    const b = stubBrowser({ cached: true });
    const asr = await import("../src/components/assist/local-asr");
    asr.resetLocalAsr();
    asr.listenLocal(handlers(), { noSpeechMs: 6000, maxTurnMs: 30_000 }, () => "none");
    await flush();
    b.tracks[0]!.ended!();
    expect(b.posted.at(-1)!.msg.type).toBe("end");
    vi.unstubAllGlobals();
    stubBrowser({ deny: "NotAllowedError" });
    asr.resetLocalAsr();
    const h = handlers();
    asr.listenLocal(h, { noSpeechMs: 6000, maxTurnMs: 30_000 }, () => "none");
    await flush();
    expect(h.onError).toHaveBeenCalledWith(VOICE_COPY.denied);
  });

  it("when the model cannot run (failed, or too slow), the fallback takes over at once", async () => {
    const b = stubBrowser({ cached: true });
    const asr = await import("../src/components/assist/local-asr");
    asr.resetLocalAsr();
    const h = handlers();
    const inner = { stop: vi.fn(), cancel: vi.fn() };
    const fallback = vi.fn(() => inner);
    const l = asr.listenLocal(h, { noSpeechMs: 6000, maxTurnMs: 30_000 }, fallback);
    await flush();
    const id = (b.posted.find((p) => p.msg.type === "begin")!.msg as { id: string }).id;
    b.reply({ type: "unavailable", reason: "slow", detail: "a 3 s pass took 900 ms" });
    expect(asr.asrState().status).toBe("slow");
    b.reply({ type: "stream-error", id, detail: "slow" });
    expect(fallback).toHaveBeenCalledWith("slow");
    expect(b.tracks[0]!.stopped).toBe(true);
    l.stop();
    expect(inner.stop).toHaveBeenCalled();
    // With no other way to listen, it says why.
    asr.resetLocalAsr({ status: "ready" });
    const h2 = handlers();
    asr.listenLocal(h2, { noSpeechMs: 6000, maxTurnMs: 30_000 }, () => "Voice is not available in this browser. Type your question instead.");
    await flush();
    const id2 = (b.posted.filter((p) => p.msg.type === "begin").at(-1)!.msg as { id: string }).id;
    b.reply({ type: "stream-error", id: id2, detail: "x" });
    expect(h2.onError).toHaveBeenCalledWith("Voice is not available in this browser. Type your question instead.");
  });

  it("the \"stop\" ear listens through live captions only: when they fail, no speech service or clip starts", async () => {
    const b = stubBrowser({ cached: true });
    // This browser has both stopgaps: the speech service (which streams audio to its vendor) and a recorder (whose clip goes to the dictation route).
    const recognitions: unknown[] = [];
    const recorders: unknown[] = [];
    const getUserMedia = vi.fn((navigator as unknown as { mediaDevices: { getUserMedia: () => Promise<unknown> } }).mediaDevices.getUserMedia);
    vi.stubGlobal("window", { isSecureContext: true, matchMedia: () => ({ matches: false }), SpeechRecognition: class { constructor() { recognitions.push(this); } start() {} stop() {} abort() {} }, MediaRecorder: class { constructor() { recorders.push(this); } } });
    vi.stubGlobal("MediaRecorder", (window as unknown as { MediaRecorder: unknown }).MediaRecorder);
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    const asr = await import("../src/components/assist/local-asr");
    asr.resetLocalAsr();
    await asr.checkLocalAsr();
    const { listen } = await import("../src/components/assist/voice-in");
    const h = handlers();
    listen(h, "local", { noSpeechMs: null, fallback: false });
    await flush();
    const id = (b.posted.find((p) => p.msg.type === "begin")!.msg as { id: string }).id;
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    b.reply({ type: "stream-error", id, detail: "a pass failed after the base model swap" });
    await flush();
    expect(h.onError).toHaveBeenCalledTimes(1);
    expect(h.onState).toHaveBeenLastCalledWith("idle");
    expect(recognitions).toEqual([]);
    expect(recorders).toEqual([]);
    // No second microphone request either: nothing records after live captions stop.
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(b.tracks[0]!.stopped).toBe(true);

    // The person's own mic press keeps today's fallback: the same failure hands over to the browser's speech service.
    const h2 = handlers();
    listen(h2, "local", { noSpeechMs: null });
    await flush();
    const id2 = (b.posted.filter((p) => p.msg.type === "begin").at(-1)!.msg as { id: string }).id;
    b.reply({ type: "stream-error", id: id2, detail: "x" });
    await flush();
    expect(recognitions).toHaveLength(1);
  });

  it("the opt-in follow-up window listens through live words only: when captions fail mid-window, no clip or speech service starts", async () => {
    const b = stubBrowser({ cached: true });
    const recognitions: unknown[] = [];
    const recorders: unknown[] = [];
    const getUserMedia = vi.fn((navigator as unknown as { mediaDevices: { getUserMedia: () => Promise<unknown> } }).mediaDevices.getUserMedia);
    vi.stubGlobal("window", { isSecureContext: true, matchMedia: () => ({ matches: false }), SpeechRecognition: class { constructor() { recognitions.push(this); } start() {} stop() {} abort() {} }, MediaRecorder: class { constructor() { recorders.push(this); } } });
    vi.stubGlobal("MediaRecorder", (window as unknown as { MediaRecorder: unknown }).MediaRecorder);
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    const asr = await import("../src/components/assist/local-asr");
    asr.resetLocalAsr();
    await asr.checkLocalAsr();
    const { listen } = await import("../src/components/assist/voice-in");
    const { FOLLOW_WINDOW_LISTEN } = await import("../src/components/assist/conversation-core");
    expect(FOLLOW_WINDOW_LISTEN).toEqual({ noSpeechMs: null, fallback: false });
    const h = handlers();
    listen(h, "local", FOLLOW_WINDOW_LISTEN);
    await flush();
    const id = (b.posted.find((p) => p.msg.type === "begin")!.msg as { id: string }).id;
    // Someone started talking in the window, then the worker failed (a device lost after the base swap).
    b.reply({ type: "onset", id });
    b.reply({ type: "stream-error", id, detail: "the WebGPU device was lost" });
    await flush();
    expect(h.onSpeech).toHaveBeenCalledTimes(1);
    expect(h.onError).toHaveBeenCalledTimes(1);
    expect(h.onFinal).not.toHaveBeenCalled();
    expect(recognitions).toEqual([]);
    expect(recorders).toEqual([]);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(b.tracks[0]!.stopped).toBe(true);
    // The window passes exactly these options.
    const assistant = readFileSync(new URL("../src/components/assist/assistant.tsx", import.meta.url), "utf8");
    const win = assistant.slice(assistant.indexOf("const openFollowWindow"), assistant.indexOf("const finish = (exId"));
    // A pause never ends it either: once someone speaks, the words wait for the person to send them (Nitish 2026-10-27).
    expect(win).toContain("}, mode, { ...FOLLOW_WINDOW_LISTEN, pauseEnds: false, quietStopMs: UNTIL_SENT_LISTEN.quietStopMs });");
  });

  it("with no fallback, the browser's own service failing ends the window: no clip is recorded", async () => {
    const { R, made } = stopgap();
    const recorders: unknown[] = [];
    vi.stubGlobal("window", { isSecureContext: true, matchMedia: () => ({ matches: false }), SpeechRecognition: R, MediaRecorder: class { constructor() { recorders.push(this); } } });
    vi.stubGlobal("MediaRecorder", (window as unknown as { MediaRecorder: unknown }).MediaRecorder);
    const getUserMedia = vi.fn(async () => ({ getTracks: () => [] }));
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    const { listen, loadLocalDictation } = await import("../src/components/assist/voice-in");
    // The local app has its clip route (dictation on): without the option, "network" would start a recorded clip.
    const health = (dictation: boolean) => (async () => new Response(JSON.stringify({ dictation }), { status: 200 })) as unknown as typeof fetch;
    expect(await loadLocalDictation(health(true), Date.now() + 1e12)).toBe(true);
    try {
      const h = handlers();
      listen(h, "live", { noSpeechMs: null, fallback: false });
      made[0]!.onerror?.({ error: "network" });
      await flush();
      expect(h.onError).toHaveBeenCalledTimes(1);
      expect(recorders).toEqual([]);
      expect(getUserMedia).not.toHaveBeenCalled();
      // A press of the mic keeps today's fallback: the same failure records a clip.
      const h2 = handlers();
      listen(h2, "live");
      made[1]!.onerror?.({ error: "network" });
      await flush();
      expect(getUserMedia).toHaveBeenCalledTimes(1);
    } finally {
      await loadLocalDictation(health(false), Date.now() + 2e12);
    }
  });

  it("a download reports whole percents while it lasts, and a page without the browser parts never starts one", async () => {
    const b = stubBrowser({ cached: false });
    const asr = await import("../src/components/assist/local-asr");
    asr.resetLocalAsr();
    asr.prepareLocalAsr();
    await flush();
    expect(asr.asrState()).toMatchObject({ status: "loading", progress: 0 });
    b.reply({ type: "progress", loaded: 28_600_000, total: 57_212_354 });
    expect(asr.asrState().progress).toBe(49);
    vi.unstubAllGlobals();
    vi.stubGlobal("window", { isSecureContext: true });
    asr.resetLocalAsr();
    expect(asr.localAsrSupported()).toBe(false);
    await asr.checkLocalAsr();
    expect(asr.asrState().status).toBe("unsupported");
  });
});

// ---- the capture worklet -------------------------------------------------------------------------------------------------
describe("the capture worklet (public/assist/asr/capture-worklet.js)", () => {
  const src = readFileSync(new URL("../public/assist/asr/capture-worklet.js", import.meta.url), "utf8");
  function load(rate: number) {
    let Proc: (new () => { port: { onmessage: (e: { data: unknown }) => void }; process(i: Float32Array[][]): boolean }) | null = null;
    runInNewContext(src, {
      sampleRate: rate, Math, Float32Array,
      AudioWorkletProcessor: class { port = { onmessage: null as unknown }; },
      registerProcessor: (_n: string, c: typeof Proc) => { Proc = c; },
    });
    const p = new Proc!();
    const out: Float32Array[] = [];
    p.port.onmessage({ data: { type: "port", port: { postMessage: (m: { samples: Float32Array }) => out.push(m.samples) } } });
    return { p, out };
  }
  it("posts 512-sample frames at 16 kHz from a 48 kHz stereo input, keeping a 440 Hz tone's pitch and level", () => {
    const { p, out } = load(48_000);
    const n = 48_000;   // one second in 128-sample quanta
    for (let at = 0; at < n; at += 128) {
      const ch = new Float32Array(128).map((_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * (at + i)) / 48_000));
      expect(p.process([[ch, ch]])).toBe(true);
    }
    expect(out.length).toBe(Math.floor((16_000 - 32) / 512));
    expect(out.every((f) => f.length === 512)).toBe(true);
    const all = new Float32Array(out.length * 512);
    out.forEach((f, i) => all.set(f, i * 512));
    let crossings = 0;
    for (let i = 1000; i < all.length; i++) if (all[i - 1]! < 0 && all[i]! >= 0) crossings++;
    expect(crossings / ((all.length - 1000) / 16_000)).toBeCloseTo(440, -1);
    const peak = all.slice(1000).reduce((a, x) => Math.max(a, Math.abs(x)), 0);
    expect(peak).toBeGreaterThan(0.45);
    expect(peak).toBeLessThan(0.55);
  });
  it("stops when told to", () => {
    const { p } = load(44_100);
    p.port.onmessage({ data: { type: "stop" } });
    expect(p.process([[new Float32Array(128)]])).toBe(false);
  });
});
