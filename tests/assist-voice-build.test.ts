// The pure parts behind `pnpm voice:build` (scripts/assist/build-voice.ts), on synthetic bytes only: a stored zip's
// entries, each tensor's storage, size and stride in a torch pickle (its opcodes walked, never unpickled), conds.pt's
// tensors checked by byte length and read row-major from a permuted stride (the default voice's prompt_feat is stored
// mel bin by mel bin), the mel spectrogram check, an ONNX graph's external initializers, the voice's audio_features from the speaker row and the speech
// table, the four tensors in the voice file's order, SHA256SUMS, and the cross-check against float32 weights.
import { describe, expect, it } from "vitest";
import {
  audioFeatures, CONDS_TENSORS, contiguousStrides, crossCheck, FLOAT16, gatherContiguous, HIDDEN, initializerAt, isPermutedLayout, MEL_STEP_MAX_RATIO,
  melSteps, onnxInitializers, parseSums, pickleTensors, readConds, resolveUrl, tensorBytes, voiceTensors, zipEntries, type CondsTensors,
} from "../scripts/assist/build-voice";
import { decodeVoice, encodeVoice, VOICE_TENSORS } from "../apps/web/src/components/assist/chatterbox-core";

const enc = (s: string) => new TextEncoder().encode(s);
const cat = (...parts: Uint8Array[]) => { const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const u16 = (n: number) => new Uint8Array([n & 0xff, (n >> 8) & 0xff]);
const u32 = (n: number) => new Uint8Array([n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff]);

/** A zip of stored entries (CRCs left zero: the reader does not check them). */
function zip(entries: [string, Uint8Array][], method = 0): Uint8Array {
  const locals: Uint8Array[] = [], centrals: Uint8Array[] = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const n = enc(name);
    const local = cat(u32(0x04034b50), u16(20), u16(0), u16(method), u16(0), u16(0), u32(0), u32(data.length), u32(data.length), u16(n.length), u16(0), n, data);
    centrals.push(cat(u32(0x02014b50), u16(20), u16(20), u16(0), u16(method), u16(0), u16(0), u32(0), u32(data.length), u32(data.length), u16(n.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), n));
    locals.push(local);
    offset += local.length;
  }
  const cd = cat(...centrals);
  return cat(...locals, cd, u32(0x06054b50), u16(0), u16(0), u16(entries.length), u16(entries.length), u32(cd.length), u32(offset), u16(0));
}
/** A tensor in a torch pickle: its storage key and type, the storage's element count, offset, size and stride. */
interface T { key: string; storage?: string; numel: number; offset?: number; size: number[]; stride?: number[] }
type Tree = { [k: string]: T | Tree | null };
const isT = (x: T | Tree | null): x is T => x !== null && "numel" in x;
const int = (n: number) => (n < 256 ? new Uint8Array([0x4b, n]) : n < 65_536 ? cat(new Uint8Array([0x4d]), u16(n)) : cat(new Uint8Array([0x4a]), u32(n)));
const str = (x: string) => cat(new Uint8Array([0x58]), u32(enc(x).length), enc(x));
const global = (m: string, n: string) => cat(new Uint8Array([0x63]), enc(`${m}\n${n}\n`));
const tuple = (xs: number[]) => (xs.length === 2 ? cat(...xs.map(int), new Uint8Array([0x86])) : xs.length === 3 ? cat(...xs.map(int), new Uint8Array([0x87])) : cat(new Uint8Array([0x28]), ...xs.map(int), new Uint8Array([0x74])));
/**
 * A protocol 2 pickle laid out as torch.save writes a dict of tensors: nested dicts set by SETITEMS, each tensor a
 * REDUCE of _rebuild_tensor_v2 (memoised once and fetched again with BINGET) over a persistent storage id.
 */
function torchPickle(tree: Tree): Uint8Array {
  let memoised = false;
  const value = (x: T | Tree | null): Uint8Array => {
    if (x === null) return new Uint8Array([0x4e]);
    if (!isT(x)) return cat(new Uint8Array([0x7d, 0x28]), ...Object.entries(x).flatMap(([k, v]) => [str(k), value(v)]), new Uint8Array([0x75]));
    const rebuild = memoised ? new Uint8Array([0x68, 1]) : cat(global("torch._utils", "_rebuild_tensor_v2"), new Uint8Array([0x71, 1]));
    memoised = true;
    return cat(rebuild, new Uint8Array([0x28, 0x28]), str("storage"), global("torch", x.storage ?? "FloatStorage"), str(x.key), str("cpu"), int(x.numel), new Uint8Array([0x74, 0x51]),
      int(x.offset ?? 0), tuple(x.size), tuple(x.stride ?? contiguousStrides(x.size)), new Uint8Array([0x89]), global("collections", "OrderedDict"), new Uint8Array([0x29, 0x52, 0x74, 0x52]));
  };
  return cat(new Uint8Array([0x80, 0x02]), value(tree), new Uint8Array([0x2e]));
}

/** conds.pt's layout at a smaller size is not possible (its byte lengths are checked), so this is the real shape. */
function conds(over: Partial<Record<string, Uint8Array>> = {}, feat: Partial<T> = {}): Uint8Array {
  const pkl = torchPickle({
    t3: { speaker_emb: { key: "0", numel: 256, size: [1, 256] }, clap_emb: null, cond_prompt_speech_tokens: { key: "1", storage: "LongStorage", numel: 375, size: [1, 375] }, emotion_adv: { key: "2", numel: 1, size: [1, 1, 1] } },
    gen: { prompt_token: { key: "3", storage: "LongStorage", numel: 250, size: [1, 250] }, prompt_token_len: { key: "4", storage: "LongStorage", numel: 1, size: [1] }, prompt_feat: { key: "5", numel: 40_000, size: [1, 500, 80], ...feat }, embedding: { key: "6", numel: 192, size: [1, 192] } },
  });
  const tokens = new BigInt64Array(375).map((_, i) => BigInt(i % 7));
  const files: Record<string, Uint8Array> = {
    "conds/data.pkl": pkl, "conds/byteorder": enc("little"),
    "conds/data/0": new Uint8Array(new Float32Array(256).fill(0.5).buffer), "conds/data/1": new Uint8Array(tokens.buffer),
    "conds/data/2": new Uint8Array(4), "conds/data/3": new Uint8Array(new BigInt64Array(250).fill(9n).buffer), "conds/data/4": new Uint8Array(8),
    "conds/data/5": new Uint8Array(new Float32Array(40_000).fill(-1).buffer), "conds/data/6": new Uint8Array(new Float32Array(192).fill(2).buffer),
    ...over,
  } as Record<string, Uint8Array>;
  return zip(Object.entries(files));
}
/** prompt_feat as torch stored the default voice's: mel bin by mel bin, value 1000 * frame + bin. */
const channelMajor = () => { const s = new Float32Array(40_000); for (let b = 0; b < 80; b++) for (let f = 0; f < 500; f++) s[b * 500 + f] = 1000 * f + b; return new Uint8Array(s.buffer); };

describe("conds.pt", () => {
  it("reads a zip's stored entries and refuses a compressed one", () => {
    const z = zipEntries(zip([["a/one", enc("hello")], ["a/two", enc("")]]));
    expect([...z.keys()]).toEqual(["a/one", "a/two"]);
    expect(new TextDecoder().decode(z.get("a/one"))).toBe("hello");
    expect(() => zipEntries(zip([["a", enc("x")]], 8))).toThrow(/compressed/);
    expect(() => zipEntries(enc("not a zip at all, just text that is long enough"))).toThrow(/not a zip/);
  });
  it("walks the pickle's opcodes for each tensor's storage, offset, size and stride, without unpickling", () => {
    const t = pickleTensors(torchPickle({ a: { key: "0", numel: 6, size: [2, 3] }, b: { inner: { key: "7", storage: "LongStorage", numel: 40_000, offset: 0, size: [1, 500, 80], stride: [40_000, 1, 500] } }, c: null }));
    expect(Object.fromEntries(t)).toEqual({
      a: { key: "0", storage: "FloatStorage", numel: 6, offset: 0, size: [2, 3], stride: [3, 1] },
      inner: { key: "7", storage: "LongStorage", numel: 40_000, offset: 0, size: [1, 500, 80], stride: [40_000, 1, 500] },
    });
    expect(() => pickleTensors(torchPickle({ a: { key: "0", numel: 1, size: [1] }, b: { a: { key: "1", numel: 1, size: [1] } } }))).toThrow(/names a twice/);
  });
  it("refuses any callable but the tensor rebuild and OrderedDict, and any opcode it does not read", () => {
    const call = cat(new Uint8Array([0x80, 0x02]), global("os", "system"), str("echo"), new Uint8Array([0x85, 0x52, 0x2e]));
    expect(() => pickleTensors(call)).toThrow(/calls os system, which is not read here/);
    expect(() => pickleTensors(new Uint8Array([0x80, 0x02, 0x7d, 0x5d, 0x2e]))).toThrow(/opcode 0x5d at 3 is not read here/);
    expect(() => pickleTensors(new Uint8Array([0x80, 0x02, 0x7d]))).toThrow(/no STOP/);
  });
  it("tells a permuted stride from a broadcast, overlapping or gapped one", () => {
    expect(contiguousStrides([1, 500, 80])).toEqual([40_000, 80, 1]);
    expect(isPermutedLayout([1, 500, 80], [40_000, 80, 1])).toBe(true);
    expect(isPermutedLayout([1, 500, 80], [40_000, 1, 500])).toBe(true);
    expect(isPermutedLayout([1, 500, 80], [7, 1, 500])).toBe(true);   // a size-1 axis may have any stride
    expect(isPermutedLayout([1, 500, 80], [40_000, 2, 500])).toBe(false);
    expect(isPermutedLayout([1, 500, 80], [40_000, 0, 1])).toBe(false);
    expect(isPermutedLayout([2, 3], [1, 1])).toBe(false);
    expect(isPermutedLayout([2, 3], [3, 1, 1])).toBe(false);
    // A [2, 3] tensor stored column by column: storage [a00 a10 a01 a11 a02 a12].
    expect([...gatherContiguous(new Float32Array([0, 10, 1, 11, 2, 12]), [2, 3], [1, 2])]).toEqual([0, 1, 2, 10, 11, 12]);
    expect([...gatherContiguous(new BigInt64Array([0n, 10n, 1n, 11n]), [2, 2], [1, 2])]).toEqual([0n, 1n, 10n, 11n]);
  });
  it("reads the five tensors by byte length from a little-endian file", () => {
    const c = readConds(conds());
    expect(c.condTokens.length).toBe(375);
    expect(c.promptToken[0]).toBe(9n);
    expect(c.promptFeat.length).toBe(40_000);
    expect(c.embedding[191]).toBe(2);
    expect(tensorBytes(CONDS_TENSORS.promptFeat)).toBe(160_000);
    expect(c.layouts.every((l) => l.read === "contiguous")).toBe(true);
    expect(() => readConds(conds({ "conds/data/6": new Uint8Array(764) }))).toThrow(/embedding holds 764 bytes, not 768/);
    expect(() => readConds(conds({ "conds/byteorder": enc("big") }))).toThrow(/little-endian/);
  });
  it("reads a prompt_feat stored mel bin by mel bin (stride 40000, 1, 500) frame by frame, as conds.pt's default voice needs", () => {
    const c = readConds(conds({ "conds/data/5": channelMajor() }, { stride: [40_000, 1, 500] }));
    // Row-major [1, 500, 80]: element (frame f, bin b) at f * 80 + b holds 1000 * f + b.
    expect([c.promptFeat[0], c.promptFeat[1], c.promptFeat[79], c.promptFeat[80], c.promptFeat[123 * 80 + 45], c.promptFeat[39_999]]).toEqual([0, 1, 79, 1000, 123_045, 499_079]);
    expect(c.layouts.find((l) => l.name === "prompt_feat")).toEqual({ name: "prompt_feat", size: [1, 500, 80], stride: [40_000, 1, 500], read: "permuted to contiguous" });
    // Read as if contiguous (the old reader), frame 1 would have been bin 0's frames 80 to 159.
    expect(new Float32Array(channelMajor().buffer)[80]).toBe(80_000);
  });
  it("refuses a prompt_feat whose stride, offset, size or storage type it cannot read as row-major", () => {
    expect(() => readConds(conds({}, { stride: [40_000, 2, 500] }))).toThrow(/prompt_feat has stride \(40000, 2, 500\), which is not a permutation/);
    expect(() => readConds(conds({}, { stride: [40_000, 0, 1] }))).toThrow(/not a permutation/);
    expect(() => readConds(conds({}, { offset: 80 }))).toThrow(/storage offset 80, not 0/);
    expect(() => readConds(conds({}, { size: [1, 80, 500] }))).toThrow(/size \(1, 80, 500\), not \(1, 500, 80\)/);
    expect(() => readConds(conds({}, { storage: "HalfStorage" }))).toThrow(/prompt_feat is a HalfStorage, not a FloatStorage/);
  });
  it("tells a mel spectrogram read frame by frame from one read in the wrong layout", () => {
    // Smooth in time, a fixed spectral shape across bins: what a real prompt looks like.
    const mel = new Float32Array(500 * 80).map((_, i) => -2 - 0.05 * (i % 80) + Math.sin(Math.floor(i / 80) / 20));
    const good = melSteps(mel, 80);
    expect(good.frameStep).toBeLessThan(good.binStep);
    // The same values stored bin by bin and read as frames: each "frame" is 80 time steps of one bin.
    const bad = new Float32Array(mel.length);
    for (let f = 0; f < 500; f++) for (let b = 0; b < 80; b++) bad[b * 500 + f] = mel[f * 80 + b]!;
    const wrong = melSteps(bad, 80);
    expect(wrong.frameStep).toBeGreaterThan(MEL_STEP_MAX_RATIO * wrong.binStep);
    expect(() => melSteps(new Float32Array(81), 80)).toThrow(/not whole frames/);
  });
});

/** Protobuf: a varint, then fields. */
const varint = (n: number) => { const out: number[] = []; while (n >= 128) { out.push((n % 128) | 128); n = Math.floor(n / 128); } out.push(n); return new Uint8Array(out); };
const field = (f: number, v: number | Uint8Array) => (typeof v === "number" ? cat(varint(f * 8), varint(v)) : cat(varint(f * 8 + 2), varint(v.length), v));
const tensor = (name: string, dataType: number, dims: number[], ext: Record<string, string>) =>
  cat(...dims.map((d) => field(1, d)), field(2, dataType), field(8, enc(name)), ...Object.entries(ext).map(([k, v]) => field(13, cat(field(1, enc(k)), field(2, enc(v))))), field(14, 1));

describe("ONNX graphs", () => {
  const model = field(7, cat(field(1, enc("a node")), field(5, tensor("speech_emb.weight", FLOAT16, [6563, 768], { location: "embed.onnx_data", offset: "77223936", length: "10080768" })),
    field(5, tensor("/Constant_93_output_0", FLOAT16, [1, 1, 768], { location: "enc.onnx_data", offset: "3840", length: "1536" })), field(5, tensor("f32", 1, [2], { location: "enc.onnx_data", offset: "0", length: "8" }))));
  it("lists the initializers with where their bytes are", () => {
    const inits = onnxInitializers(cat(field(1, 8), model));
    expect(inits.map((i) => i.name)).toEqual(["speech_emb.weight", "/Constant_93_output_0", "f32"]);
    expect(inits[0]).toMatchObject({ dataType: FLOAT16, dims: [6563, 768], location: "embed.onnx_data", offset: 77_223_936, length: 10_080_768 });
  });
  it("takes exactly one float16 initializer at an offset and length", () => {
    const inits = onnxInitializers(model);
    expect(initializerAt(inits, "enc.onnx_data", 3840, 1536).name).toBe("/Constant_93_output_0");
    expect(() => initializerAt(inits, "enc.onnx_data", 3840, 1534)).toThrow(/0 initializers/);
    expect(() => initializerAt(inits, "enc.onnx_data", 0, 8)).toThrow(/not float16/);
  });
});

describe("the voice", () => {
  const half = (x: number) => (x === 1 ? 0x3c00 : x === 2 ? 0x4000 : x === -1 ? 0xbc00 : 0);
  it("puts the speaker row first, then each cond token's row of the speech table, as float32", () => {
    const row = new Uint16Array(HIDDEN).fill(half(1));
    const table = new Uint16Array(3 * HIDDEN);
    table.fill(half(-1), HIDDEN, 2 * HIDDEN);
    table.fill(half(2), 2 * HIDDEN);
    const af = audioFeatures(row, table, new BigInt64Array([2n, 1n]));
    expect(af.length).toBe(3 * HIDDEN);
    expect([af[0], af[HIDDEN], af[2 * HIDDEN], af[3 * HIDDEN - 1]]).toEqual([1, 2, -1, -1]);
    expect(() => audioFeatures(row, table, new BigInt64Array([3n]))).toThrow(/outside the 3-row table/);
    expect(() => audioFeatures(row.subarray(1), table, new BigInt64Array([0n]))).toThrow(/767 values/);
  });
  it("writes the four tensors in the voice file's order, with the dims chatterbox.ts feeds", () => {
    const c = readConds(conds());
    const t = voiceTensors(c, new Uint16Array(HIDDEN), new Uint16Array(7 * HIDDEN));
    expect(t.map((x) => x.name)).toEqual([...VOICE_TENSORS]);
    expect(t.map((x) => [x.dtype, x.dims])).toEqual([["float32", [1, 376, 768]], ["int64", [1, 250]], ["float32", [1, 192]], ["float32", [1, 500, 80]]]);
    const back = decodeVoice(encodeVoice(t).slice().buffer);
    expect(back.get("audio_features")!.data.length).toBe(376 * 768);
  });
  it("reads SHA256SUMS and builds pinned resolve URLs", () => {
    const sums = parseSums(`${"a".repeat(64)}  onnx/x.onnx\n${"b".repeat(64)} *config.json\nnot a line\n`);
    expect(Object.fromEntries(sums)).toEqual({ "onnx/x.onnx": "a".repeat(64), "config.json": "b".repeat(64) });
    expect(resolveUrl({ repo: "o/r", revision: "abc", path: "onnx/x" })).toBe("https://huggingface.co/o/r/resolve/abc/onnx/x");
  });
  it("measures the speaker row against spkr_enc(speaker_emb) and the speech rows against the float32 table", () => {
    const c: Pick<CondsTensors, "speakerEmb" | "condTokens"> = { speakerEmb: new Float32Array([1, 2]), condTokens: new BigInt64Array([1n]) };
    const weight = new Float32Array(HIDDEN * 2).fill(0.5), bias = new Float32Array(HIDDEN).fill(1);
    const table = new Float32Array(2 * HIDDEN).fill(3, HIDDEN);
    const af = new Float32Array(2 * HIDDEN);
    af.fill(2.5, 0, HIDDEN);   // 1 + 0.5 * 1 + 0.5 * 2
    af.fill(3, HIDDEN);
    expect(crossCheck(af, c, { bias, weight, table })).toEqual({ speakerRowMaxDiff: 0, speechRowsMaxDiff: 0 });
    af[HIDDEN + 5] = 3.25;
    expect(crossCheck(af, c, { bias, weight, table }).speechRowsMaxDiff).toBeCloseTo(0.25);
  });
});
