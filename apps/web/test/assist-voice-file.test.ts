// The fixed voice this server ships (public/assist/voice/weft-voice.bin; scripts/assist/build-voice.ts): it decodes,
// it holds the four tensors chatterbox.ts feeds the graphs with the dims and types they take, and its provenance file
// names the same bytes, Resemble AI's built-in default voice and the pinned sources it was made from. Its
// speaker_features is the default voice's mel prompt frame by frame: conds.pt stores it mel bin by mel bin, and a
// file that read those bytes as frames gave the decoder a scrambled prompt and garbled speech.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeVoice, VOICE_TENSORS } from "../src/components/assist/chatterbox-core";

const file = readFileSync(new URL("../public/assist/voice/weft-voice.bin", import.meta.url));
const provenance = JSON.parse(readFileSync(new URL("../public/assist/voice/weft-voice.provenance.json", import.meta.url), "utf8")) as {
  voice: string; file: { bytes: number; sha256: string }; sources: { repo: string; revision: string; path: string; sha256: string }[];
  tensors: { name: string; sha256: string }[]; condsLayouts: string[];
};
const voice = decodeVoice(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
const sha = (d: ArrayBufferView) => createHash("sha256").update(new Uint8Array(d.buffer, d.byteOffset, d.byteLength)).digest("hex");

describe("the shipped voice file", () => {
  it("decodes to the four tensors with the dims and types the graphs take", () => {
    const v = voice;
    expect([...v.keys()]).toEqual([...VOICE_TENSORS]);
    expect(VOICE_TENSORS.map((n) => [n, v.get(n)!.dtype, v.get(n)!.dims])).toEqual([
      ["audio_features", "float32", [1, 376, 768]],
      ["audio_tokens", "int64", [1, 250]],
      ["speaker_embeddings", "float32", [1, 192]],
      ["speaker_features", "float32", [1, 500, 80]],
    ]);
    expect(v.get("audio_features")!.data).toBeInstanceOf(Float32Array);
    expect(v.get("audio_tokens")!.data).toBeInstanceOf(BigInt64Array);
    // Speech tokens below the start token (6561), and finite features.
    expect([...(v.get("audio_tokens")!.data as BigInt64Array)].every((t) => t >= 0n && t < 6561n)).toBe(true);
    expect((v.get("audio_features")!.data as Float32Array).every(Number.isFinite)).toBe(true);
  });
  it("is the file its provenance names, from Resemble AI's built-in default voice at pinned revisions", () => {
    expect(file.length).toBe(provenance.file.bytes);
    expect(createHash("sha256").update(file).digest("hex")).toBe(provenance.file.sha256);
    expect(provenance.voice).toBe("Resemble AI built-in default voice, MIT; speaker not documented");
    expect(provenance.sources.map((s) => `${s.repo}@${s.revision}/${s.path}`)).toEqual([
      "ResembleAI/chatterbox-nano@71ccd1d0081b430592cea481f4307e764e07bc64/conds.pt",
      "owensong/chatterbox-nano-ONNX@4a66d7dab72a9e98f24b515d49a1d7a81632df2e/onnx/speech_encoder_q4f16.onnx_data",
      "owensong/chatterbox-nano-ONNX@4a66d7dab72a9e98f24b515d49a1d7a81632df2e/onnx/embed_tokens_fp16.onnx_data",
    ]);
  });
  it("holds the default voice's mel prompt frame by frame, as the decoder reads it", () => {
    const d = voice.get("speaker_features")!.data as Float32Array;
    const [, frames, bins] = voice.get("speaker_features")!.dims as [number, number, number];
    expect(sha(d)).toBe("aea50bd27dff39e6ae2d26d6729e1fec2d2defd0d107cec89773b19f01377241");
    let frameStep = 0, binStep = 0;
    for (let t = 0; t < frames; t++) for (let b = 0; b < bins; b++) {
      if (t + 1 < frames) frameStep += Math.abs(d[(t + 1) * bins + b]! - d[t * bins + b]!);
      if (b + 1 < bins) binStep += Math.abs(d[t * bins + b + 1]! - d[t * bins + b]!);
    }
    frameStep /= (frames - 1) * bins;
    binStep /= frames * (bins - 1);
    // Frame to frame it changes no more than bin to bin (0.54 and 0.59); read in the stored order it was 1.78 and 0.55.
    expect(frameStep).toBeLessThan(binStep);
    // The low mel bins carry more energy than the high ones across the prompt (about -5.2 and -6.3, a gap of 1.1;
    // 0.2 when scrambled).
    const binMean = (b: number) => { let s = 0; for (let t = 0; t < frames; t++) s += d[t * bins + b]!; return s / frames; };
    expect(binMean(0) - binMean(bins - 1)).toBeGreaterThan(0.5);
  });
  it("records each tensor's hash and how conds.pt laid out what it was read from", () => {
    expect(provenance.tensors.map((t) => [t.name, t.sha256])).toEqual(VOICE_TENSORS.map((n) => [n, sha(voice.get(n)!.data)]));
    expect(provenance.condsLayouts).toContain("prompt_feat: size (1,500,80) stride (40000,1,500) permuted to contiguous");
  });
});
