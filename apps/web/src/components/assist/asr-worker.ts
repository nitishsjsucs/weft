// The live captions worker (the conversation spec 5; the S0 spike's asr-worker.ts made the app's): it downloads the
// pinned model files once (size and sha256 checked, then kept in Cache Storage), runs Silero VAD v5 on every 32 ms
// frame the capture worklet posts, re-runs Moonshine over the open segment while speech goes on (every 300 ms, or
// when the previous pass ends, whichever is later), commits words two passes agree on, and at the end of the turn
// (turn-core.ts: 900 ms of silence, 1.5 s after a trailing "and" or "so") makes one final pass over the whole turn.
// Every model run goes through one queue, so ONNX Runtime never runs two graphs at once, and the loop yields to the
// task queue each turn so frames keep arriving on WASM. Tiny loads first; base downloads in the background and
// swaps in between turns once its speed probe passes. Audio never leaves this worker.
import { createMoonshine, MOONSHINE_SHAPE, maxTokensFor, releaseMoonshine, SAMPLE_RATE, transcribePass, type Moonshine } from "./moonshine-core";
import {
  ASR_CACHE, ASR_PLANS, FIRST_PLAN, PROBE, fileMatches, hex, hfUrl, planFiles, probeVerdict, upgradePlan,
  type AsrFile, type AsrPlan, type FromWorker, type StreamOptions, type ToWorker,
} from "./local-asr-core";
import { FRAME, FRAME_MS, LocalAgreement, lastWordOf, liveWords, TURN, TurnTracker, type TurnEvent } from "./turn-core";

type Ort = typeof import("onnxruntime-web");
type Session = import("onnxruntime-web").InferenceSession;
interface Tok { decode(ids: number[], o?: { skip_special_tokens?: boolean }): string }

const scope = self as unknown as { postMessage(m: FromWorker): void; onmessage: ((e: MessageEvent<ToWorker>) => void) | null };
const post = (m: FromWorker) => scope.postMessage(m);

let ort: Ort | null = null;
let tok: Tok | null = null;
let vad: Session | null = null;
let active: { plan: AsrPlan; m: Moonshine } | null = null;
/** Settles when the first model is ready (or rejects when it cannot be). */
let ready: Promise<void> | null = null;

// ---- one queue for every model run --------------------------------------------------------------------------------
let chain: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

// ---- files -----------------------------------------------------------------------------------------------------------
async function openCache(): Promise<Cache | null> {
  try { return await caches.open(ASR_CACHE); } catch { return null; }
}
async function cachedFile(cache: Cache | null, f: AsrFile): Promise<Uint8Array | null> {
  const hit = await cache?.match(hfUrl(f)).catch(() => undefined);
  if (!hit) return null;
  const b = new Uint8Array(await hit.arrayBuffer());
  return b.length === f.bytes ? b : null;
}
/** Downloads one pinned file into a buffer of its exact size, checks its sha256, then caches it. */
async function download(cache: Cache | null, f: AsrFile, onBytes: (n: number) => void): Promise<Uint8Array> {
  const res = await fetch(hfUrl(f), { mode: "cors", credentials: "omit", referrerPolicy: "no-referrer" });
  if (!res.ok || !res.body) throw new Error(`${f.path}: HTTP ${res.status}`);
  const out = new Uint8Array(f.bytes);
  const reader = res.body.getReader();
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (n + value.length > f.bytes) { void reader.cancel(); throw new Error(`${f.path}: larger than the pinned file`); }
    out.set(value, n);
    n += value.length;
    onBytes(value.length);
  }
  const digest = hex(await crypto.subtle.digest("SHA-256", out));
  if (!fileMatches(f, n, digest)) throw new Error(`${f.path}: not the pinned file`);
  await cache?.put(hfUrl(f), new Response(out, { headers: { "content-type": "application/octet-stream" } })).catch(() => undefined);
  return out;
}
/** The files, from the cache where they are; the rest downloaded, with progress when `progress` is set. */
async function files(list: AsrFile[], progress: boolean): Promise<Uint8Array[]> {
  const cache = await openCache();
  const have = await Promise.all(list.map((f) => cachedFile(cache, f)));
  const total = list.reduce((a, f, i) => a + (have[i] ? 0 : f.bytes), 0);
  let loaded = 0;
  let shown = -1;
  const tell = () => { const pct = Math.floor((loaded / Math.max(1, total)) * 100); if (pct !== shown) { shown = pct; post({ type: "progress", loaded, total }); } };
  if (progress && total > 0) tell();
  const out: Uint8Array[] = [];
  for (let i = 0; i < list.length; i++) out.push(have[i] ?? await download(cache, list[i]!, (n) => { loaded += n; if (progress) tell(); }));
  return out;
}

// ---- loading, the probe, the swap -----------------------------------------------------------------------------------
const jspi = () => typeof WebAssembly !== "undefined" && "Suspending" in WebAssembly;
async function loadOrt(): Promise<Ort> {
  // The JSPI build is the one the in-browser voice already loads (its WebGPU fits a static asset); a browser without
  // JSPI gets the plain WASM build.
  const o = (jspi() ? await import("onnxruntime-web/jspi") : await import("onnxruntime-web/wasm")) as unknown as Ort;
  o.env.wasm.numThreads = 1;
  o.env.logLevel = "error";
  return o;
}
async function webgpu(): Promise<boolean> {
  try {
    const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    return !!(gpu && (await gpu.requestAdapter()));
  } catch { return false; }
}
/** Low noise, the same every time. */
function noise(samples: number): Float32Array {
  const out = new Float32Array(samples);
  let x = 12345;
  for (let i = 0; i < samples; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; out[i] = ((x / 0x7fffffff) * 2 - 1) * 0.01; }
  return out;
}
/**
 * The speed probe: the same pass twice over 3 s, decoding 12 tokens each time; the second is timed. The first warms
 * up (WebGPU compiles a shader per shape the cache grows through, so a shorter warm-up leaves some for the timed run).
 */
async function probe(m: Moonshine): Promise<number> {
  const seg = noise(SAMPLE_RATE * PROBE.seconds);
  await transcribePass(m, seg, maxTokensFor(seg.length), PROBE.steps);
  const t = performance.now();
  await transcribePass(m, seg, maxTokensFor(seg.length), PROBE.steps);
  return performance.now() - t;
}

async function init(constrained: boolean): Promise<void> {
  const plan = ASR_PLANS[FIRST_PLAN];
  const [tj, tc, vadBytes, enc, dec] = await files(planFiles(plan), true);
  ort = await loadOrt();
  const { Tokenizer } = await import("@huggingface/tokenizers");
  const text = new TextDecoder();
  tok = new Tokenizer(JSON.parse(text.decode(tj)) as object, JSON.parse(text.decode(tc)) as object) as unknown as Tok;
  const o = ort;
  await exclusive(async () => {
    vad = await o.InferenceSession.create(vadBytes!, { executionProviders: ["wasm"] });
    const m = await createMoonshine(o, MOONSHINE_SHAPE[plan.model], enc!, dec!, plan.ep);
    const ms = await probe(m);
    if (probeVerdict(plan.model, ms) === "too-slow") {
      await releaseMoonshine(m);
      throw Object.assign(new Error(`a 3 s pass took ${Math.round(ms)} ms`), { slow: true });
    }
    active = { plan, m };
    post({ type: "ready", model: plan.model, ep: plan.ep, probeMs: Math.round(ms) });
  });
  const up = upgradePlan({ webgpu: await webgpu(), jspi: jspi(), constrained });
  if (up) void upgrade(ASR_PLANS[up]).catch((e: Error) => post({ type: "kept", plan: up, detail: String(e?.message ?? e).slice(0, 200) }));
}

/** The bigger model, downloaded in the background and swapped in between turns once its probe passes. */
async function upgrade(plan: AsrPlan): Promise<void> {
  const [enc, dec] = await files(planFiles(plan, false), false);
  while (stream) await new Promise((r) => setTimeout(r, 500));
  const o = ort!;
  await exclusive(async () => {
    let m: Moonshine | null = null;
    try {
      m = await createMoonshine(o, MOONSHINE_SHAPE[plan.model], enc!, dec!, plan.ep);
      const ms = await probe(m);
      if (probeVerdict(plan.model, ms) !== "ok") { post({ type: "kept", plan: plan.id, detail: `a 3 s pass took ${Math.round(ms)} ms` }); return; }
      const old = active;
      active = { plan, m };
      m = null;
      await releaseMoonshine(old?.m);
      post({ type: "swapped", model: plan.model, ep: plan.ep, probeMs: Math.round(ms) });
    } finally { if (m) await releaseMoonshine(m); }
  });
}

// ---- one listening turn ----------------------------------------------------------------------------------------------
interface Job { kind: "commit" | "final"; from: number; to: number; segment?: number }
interface Stream {
  id: string; port: MessagePort; frames: Float32Array[]; queue: Float32Array[]; jobs: Job[];
  tracker: TurnTracker; agree: LocalAgreement; open: { committed: string[]; tentative: string[] } | null; openText: string; segTexts: string[];
  lastPartialStart: number; lastPartialFrames: number; vadState: Float32Array; vadContext: Float32Array; endAsked: boolean;
  level: number; levelFrames: number;
}
let stream: Stream | null = null;
let pumping = false;
/** A turn longer than this (hands-free in agent mode) ends on its segments' own passes, not one more pass over all of it. */
const FINAL_PASS_MAX_MS = 25_000;

function begin(id: string, port: MessagePort, opts: StreamOptions) {
  if (stream) finishStream(stream);
  const s: Stream = {
    id, port, frames: [], queue: [], jobs: [], agree: new LocalAgreement(), open: null, openText: "", segTexts: [],
    lastPartialStart: -Infinity, lastPartialFrames: 0, vadState: new Float32Array(2 * 128), vadContext: new Float32Array(64), endAsked: false,
    level: 0, levelFrames: 0,
    tracker: null as unknown as TurnTracker,
  };
  s.tracker = new TurnTracker({
    // The continuer hold reads the latest words heard, tentative ones too: a trailing "and" is often not agreed yet.
    lastWord: () => lastWordOf(s.openText || s.segTexts.filter(Boolean).at(-1)),
    maxSegmentFrames: Math.round(TURN.maxSegmentMs / FRAME_MS),
    noSpeechMs: opts.noSpeechMs ?? Infinity,
    maxTurnFrames: Math.ceil(opts.maxTurnMs / FRAME_MS),
    pauseEnds: opts.pauseEnds ?? true,
    quietStopMs: opts.quietStopMs ?? Infinity,
  });
  stream = s;
  port.onmessage = (e: MessageEvent<{ type: string; samples?: Float32Array }>) => {
    if (e.data?.type !== "frame" || !e.data.samples || stream !== s || s.tracker.ended) return;
    s.frames.push(e.data.samples);
    s.queue.push(e.data.samples);
    void pump();
  };
}
function finishStream(s: Stream) {
  if (stream === s) stream = null;
  try { s.port.onmessage = null; s.port.close(); } catch { /* closed */ }
}

const text = (ids: number[]) => (ids.length ? tok!.decode(ids, { skip_special_tokens: true }).replace(/\s+/g, " ").trim() : "");
const span = (s: Stream, from: number, to: number) => {
  const a = Math.max(0, from), b = Math.min(s.frames.length - 1, to);
  const out = new Float32Array(Math.max(0, b - a + 1) * FRAME);
  for (let i = a; i <= b; i++) out.set(s.frames[i]!, (i - a) * FRAME);
  return out;
};
async function vadProb(s: Stream, frame: Float32Array): Promise<number> {
  const o = ort!;
  const input = new Float32Array(64 + FRAME);
  input.set(s.vadContext, 0); input.set(frame, 64);
  s.vadContext = frame.slice(FRAME - 64);
  const out = await vad!.run({
    input: new o.Tensor("float32", input, [1, input.length]),
    state: new o.Tensor("float32", s.vadState, [2, 1, 128]),
    sr: new o.Tensor("int64", BigInt64Array.from([16000n]), []),
  });
  s.vadState = (out.stateN!.data as Float32Array).slice();
  return (out.output!.data as Float32Array)[0]!;
}
function level(s: Stream, frame: Float32Array) {
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i]! * frame[i]!;
  s.level = Math.max(s.level, Math.sqrt(sum / frame.length));
  if (++s.levelFrames % 3 === 0) { post({ type: "level", id: s.id, level: Math.min(1, s.level * 8) }); s.level = 0; }
}
const words = (s: Stream) => { const w = liveWords(s.segTexts, s.tracker.open ? s.open : null); post({ type: "words", id: s.id, ...w }); };

function handle(s: Stream, ev: TurnEvent) {
  if (ev.type === "onset") post({ type: "onset", id: s.id });
  else if (ev.type === "segment-open") { s.agree = new LocalAgreement(); s.open = null; s.openText = ""; s.lastPartialFrames = 0; }
  else if (ev.type === "segment-commit") s.jobs.push({ kind: "commit", from: ev.from, to: ev.to, segment: ev.segment });
  else if (ev.type === "turn-end") s.jobs.push({ kind: "final", from: ev.from, to: ev.to });
  else if (ev.type === "no-speech") { finishStream(s); post({ type: "no-speech", id: s.id }); }
}

// A WASM run settles through microtasks only, so a loop of passes never lets the port's frames in: they starve and
// the open segment stops growing. Every turn of the loop yields to the task queue first.
const yieldChannel = new MessageChannel();
const yieldToTasks = () => new Promise<void>((r) => { yieldChannel.port1.onmessage = () => r(); yieldChannel.port2.postMessage(0); });

async function pump(): Promise<void> {
  if (pumping) return;
  pumping = true;
  try {
    for (;;) {
      await yieldToTasks();
      const s = stream;
      if (!s) break;
      if (!active) {
        if (!ready) break;
        try { await ready; } catch (e) { finishStream(s); post({ type: "stream-error", id: s.id, detail: String((e as Error)?.message ?? e) }); break; }
        continue;
      }
      try {
        const f = s.queue.shift();
        if (f) {
          level(s, f);
          const p = await exclusive(() => vadProb(s, f));
          if (stream === s) for (const ev of s.tracker.push(p)) handle(s, ev);
          continue;
        }
        if (s.endAsked) { s.endAsked = false; for (const ev of s.tracker.end()) handle(s, ev); continue; }
        const job = s.jobs.shift();
        if (job) {
          // A long hands-free turn is not passed again whole (the model reads short windows best): its segments'
          // own passes, joined, are the final words.
          if (job.kind === "final" && (job.to - job.from + 1) * FRAME_MS > FINAL_PASS_MAX_MS) {
            const joined = s.segTexts.filter(Boolean).join(" ").trim();
            finishStream(s);
            post(joined ? { type: "final", id: s.id, text: joined } : { type: "no-speech", id: s.id });
            continue;
          }
          const audio = span(s, job.from, job.to);
          const r = await exclusive(() => transcribePass(active!.m, audio));
          if (stream !== s) continue;
          const t = text(r.ids);
          if (job.kind === "commit") { s.segTexts[job.segment!] = t; words(s); continue; }
          // The final pass over the whole turn; the segments' own passes, joined, when it comes back empty.
          const final = t || s.segTexts.filter(Boolean).join(" ").trim();
          finishStream(s);
          post(final ? { type: "final", id: s.id, text: final } : { type: "no-speech", id: s.id });
          continue;
        }
        const open = s.tracker.open;
        const now = performance.now();
        if (open && !s.tracker.ended && now - s.lastPartialStart >= 300 && s.frames.length > s.lastPartialFrames) {
          s.lastPartialStart = now;
          s.lastPartialFrames = s.frames.length;
          const audio = span(s, open.from, s.frames.length - 1);
          const r = await exclusive(() => transcribePass(active!.m, audio));
          // The segment closed meanwhile: its commit pass has the last word.
          if (stream !== s || s.tracker.open?.segment !== open.segment) continue;
          s.openText = text(r.ids);
          s.open = s.agree.update(s.openText);
          words(s);
          continue;
        }
        break;
      } catch (e) {
        finishStream(s);
        post({ type: "stream-error", id: s.id, detail: String((e as Error)?.message ?? e) });
      }
    }
  } finally { pumping = false; }
}

scope.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  if (m.type === "init") {
    ready ??= init(m.constrained).catch((err: Error & { slow?: boolean }) => {
      post({ type: "unavailable", reason: err?.slow ? "slow" : "failed", detail: String(err?.message ?? err).slice(0, 200) });
      throw err;
    });
    ready.catch(() => undefined);
  } else if (m.type === "begin") begin(m.id, m.port, m.opts);
  else if (m.type === "end") { if (stream?.id === m.id) { stream.endAsked = true; void pump(); } }
  else if (m.type === "cancel") { if (stream?.id === m.id) finishStream(stream); }
};
