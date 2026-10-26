// Moonshine speech recognition on plain onnxruntime-web (no transformers.js, so no second copy of ONNX Runtime): the
// onnx-community exports' encoder (raw 16 kHz samples in, no mel step) and merged decoder (one graph; use_cache_branch
// picks the first step or a cached one), greedy decoding with a key and value cache. On WebGPU the cache and the
// encoder's output stay on the GPU between steps; only the last row of logits comes back. Pure apart from the ONNX
// Runtime module it is handed (the S0 spike's moonshine-core.ts, with the speed probe's fixed step count).
import type * as OrtNs from "onnxruntime-web";

type Ort = typeof OrtNs;
type Session = OrtNs.InferenceSession;
type Tensor = OrtNs.Tensor;

export interface MoonshineShape { layers: number; heads: number; headDim: number }
/** From each repository's config.json at the pinned revision. */
export const MOONSHINE_SHAPE: Record<"tiny" | "base", MoonshineShape> = {
  tiny: { layers: 6, heads: 8, headDim: 36 },
  base: { layers: 8, heads: 8, headDim: 52 },
};
export const DECODER_START = 1;
export const EOS = 2;
export const SAMPLE_RATE = 16_000;

/** Token budget for a segment: about 6.5 tokens a second of audio (Moonshine's own rule of thumb), plus slack. */
export const maxTokensFor = (samples: number) => Math.min(224, Math.ceil((samples / SAMPLE_RATE) * 6.5) + 6);

/** The index of the largest value in the last `vocab` entries of `logits`. */
export function argmaxLast(logits: Float32Array, vocab: number): number {
  const off = logits.length - vocab;
  let best = 0, bestV = -Infinity;
  for (let i = 0; i < vocab; i++) { const v = logits[off + i]!; if (v > bestV) { bestV = v; best = i; } }
  return best;
}

/** True when the last `n` tokens are one token repeated, or a two-token loop: a decoder stuck on silence or noise. */
export function looping(ids: number[], n = 8): boolean {
  if (ids.length < n) return false;
  const t = ids.slice(-n);
  return t.every((x) => x === t[0]) || t.every((x, i) => x === t[i % 2]);
}

export interface Moonshine { ort: Ort; encoder: Session; decoder: Session; shape: MoonshineShape; onGpu: boolean }
export interface PassResult { ids: number[]; encMs: number; decMs: number; steps: number; stopped: "eos" | "budget" | "loop" }

const KV = ["decoder.key", "decoder.value", "encoder.key", "encoder.value"] as const;

/** Builds the two sessions on `ep` from graph bytes already fetched. */
export async function createMoonshine(ort: Ort, shape: MoonshineShape, enc: Uint8Array, dec: Uint8Array, ep: "webgpu" | "wasm"): Promise<Moonshine> {
  const onGpu = ep === "webgpu";
  const presentNames = Array.from({ length: shape.layers }, (_, l) => KV.map((k) => `present.${l}.${k}`)).flat();
  // Warnings about nodes ONNX Runtime places on the CPU itself (shape ops) are expected: errors only.
  const encoder = await ort.InferenceSession.create(enc, {
    executionProviders: [ep], graphOptimizationLevel: "all", logSeverityLevel: 3,
    ...(onGpu ? { preferredOutputLocation: { last_hidden_state: "gpu-buffer" } } : {}),
  });
  let decoder: Session;
  try {
    decoder = await ort.InferenceSession.create(dec, {
      executionProviders: [ep], graphOptimizationLevel: "all", logSeverityLevel: 3,
      ...(onGpu ? { preferredOutputLocation: Object.fromEntries([["logits", "cpu"], ...presentNames.map((n) => [n, "gpu-buffer"])]) as Record<string, "cpu" | "gpu-buffer"> } : {}),
    });
  } catch (e) { await encoder.release().catch(() => undefined); throw e; }
  return { ort, encoder, decoder, shape, onGpu };
}

export async function releaseMoonshine(m: Moonshine | null | undefined): Promise<void> {
  if (!m) return;
  await m.encoder.release().catch(() => undefined);
  await m.decoder.release().catch(() => undefined);
}

const dispose = (t: Tensor | undefined) => { try { (t as unknown as { dispose?: () => void })?.dispose?.(); } catch { /* already gone */ } };

/**
 * One greedy pass over a 16 kHz mono segment. `minSteps` (the speed probe) decodes that many steps whatever the
 * tokens are, so silence cannot make a slow device look fast.
 */
export async function transcribePass(m: Moonshine, samples: Float32Array, maxTokens = maxTokensFor(samples.length), minSteps = 0): Promise<PassResult> {
  const { ort, shape } = m;
  const t0 = performance.now();
  const encOut = await m.encoder.run({ input_values: new ort.Tensor("float32", samples, [1, samples.length]) });
  const hidden = encOut.last_hidden_state!;
  const t1 = performance.now();
  const empty = () => new ort.Tensor("float32", new Float32Array(0), [1, shape.heads, 0, shape.headDim]);
  let past: Record<string, Tensor> = {};
  for (let l = 0; l < shape.layers; l++) for (const k of KV) past[`past_key_values.${l}.${k}`] = empty();
  const ids: number[] = [];
  let last = DECODER_START;
  let stopped: PassResult["stopped"] = "budget";
  let steps = 0;
  const budget = Math.max(maxTokens, minSteps);
  const encoderKv: Record<string, Tensor> = {};
  try {
    for (; steps < budget; steps++) {
      const out = await m.decoder.run({
        input_ids: new ort.Tensor("int64", BigInt64Array.from([BigInt(last)]), [1, 1]),
        encoder_hidden_states: hidden,
        use_cache_branch: new ort.Tensor("bool", new Uint8Array([steps > 0 ? 1 : 0]), [1]),
        ...past,
      });
      const logits = out.logits!;
      const next = argmaxLast(logits.data as Float32Array, logits.dims[2]!);
      const nextPast: Record<string, Tensor> = {};
      for (let l = 0; l < shape.layers; l++) {
        for (const k of ["decoder.key", "decoder.value"]) {
          dispose(steps > 0 ? past[`past_key_values.${l}.${k}`] : undefined);
          nextPast[`past_key_values.${l}.${k}`] = out[`present.${l}.${k}`]!;
        }
        for (const k of ["encoder.key", "encoder.value"]) {
          const name = `past_key_values.${l}.${k}`;
          // The cross-attention cache comes from the first step only; later steps hand back a copy, dropped.
          if (steps === 0) encoderKv[name] = out[`present.${l}.${k}`]!;
          else if (out[`present.${l}.${k}`] !== encoderKv[name]) dispose(out[`present.${l}.${k}`]);
          nextPast[name] = encoderKv[name]!;
        }
      }
      past = nextPast;
      const forced = steps + 1 < minSteps;
      if (next === EOS && !forced) { stopped = "eos"; steps++; break; }
      if (next !== EOS) ids.push(next);
      last = next === EOS ? DECODER_START : next;
      if (!forced && looping(ids)) { stopped = "loop"; steps++; break; }
    }
  } finally {
    for (const [n, t] of Object.entries(past)) if (n.includes(".decoder.")) dispose(t);
    for (const t of Object.values(encoderKv)) dispose(t);
    dispose(hidden);
  }
  return { ids, encMs: t1 - t0, decMs: performance.now() - t1, steps, stopped };
}
