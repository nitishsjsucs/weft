// Builds the cursor assistant's fixed voice (apps/web/public/assist/voice/weft-voice.bin, the WEFTVOICE1 file
// chatterbox-core.ts decodes; research/cursor-assistant.md 7.5) from Resemble AI's built-in default voice: conds.pt in
// ResembleAI/chatterbox-nano (MIT), which upstream Chatterbox loads whenever it is given no reference clip. conds.pt
// holds precomputed conditioning, not audio, so no clip and no speech encoder run are involved:
//   audio_tokens       i64[1,250]      gen.prompt_token
//   speaker_embeddings f32[1,192]      gen.embedding
//   speaker_features   f32[1,500,80]   gen.prompt_feat, frame by frame (conds.pt stores it mel bin by mel bin: size
//                                      (1, 500, 80), stride (40000, 1, 500), so it is permuted to row-major here)
//   audio_features     f32[1,376,768]  the speech encoder's constant speaker row (owensong's conversion bakes it into
//                                      speech_encoder_q4f16.onnx_data), then speech_emb.weight's row for each of
//                                      t3.cond_prompt_speech_tokens' 375 ids (embed_tokens_fp16.onnx_data)
// Nothing downloaded is run or unpickled: conds.pt is a zip of raw little-endian storages read by byte length, its
// pickle's opcodes are walked on a symbolic stack for each tensor's storage, size and stride (a permuted stride is
// gathered into row-major order, any other refused), and the two ONNX rows come from HTTP byte ranges of the
// pinned files. Every file is pinned by revision and checked by size and sha256 (the ONNX repo's own SHA256SUMS);
// a ranged read checks the whole file's size and hash as the server states them, and the slice's own sha256.
// --full downloads both ONNX data files whole instead (about 264 MB) and checks their sha256 itself. Either way the
// build then reads the first 21 MB of the official t3_nano_v1.safetensors and checks the speaker row against
// spkr_enc(t3.speaker_emb) and the speech rows against its float32 table (both agree within 2e-3), and checks that
// speaker_features reads as a mel spectrogram frame by frame (melSteps).
//
//   pnpm voice:build [--full]
//
// Downloads go to a fresh directory under .scratch (never staged). Writes the voice file and its provenance sidecar.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { encodeVoice, halvesToFloats, type VoiceTensor } from "../../apps/web/src/components/assist/chatterbox-core";

const ROOT = resolve(import.meta.dirname, "../..");
export const VOICE_OUT = "apps/web/public/assist/voice/weft-voice.bin";
export const PROVENANCE_OUT = "apps/web/public/assist/voice/weft-voice.provenance.json";

const HF = "https://huggingface.co";
export const CONDS = {
  repo: "ResembleAI/chatterbox-nano",
  revision: "71ccd1d0081b430592cea481f4307e764e07bc64",
  path: "conds.pt",
  bytes: 169_454,
  sha256: "b1852099306fd6a7814eb9d0bd10186caba7249596cc23868f78a0eefbfa5033",
} as const;
/** The official float32 weights the result is checked against. */
export const T3 = {
  repo: CONDS.repo,
  revision: CONDS.revision,
  path: "t3_nano_v1.safetensors",
  bytes: 869_899_204,
  sha256: "72b110185087d945dbdf54dee4e333848e1811bdd5fd6cb16ceb8da50006f0c9",
} as const;
export const ONNX = {
  repo: "owensong/chatterbox-nano-ONNX",
  revision: "4a66d7dab72a9e98f24b515d49a1d7a81632df2e",
  /** SHA256SUMS at this revision, as the repo publishes it. */
  sums: { path: "SHA256SUMS", bytes: 1_708 },
  embedGraph: { path: "onnx/embed_tokens_fp16.onnx", bytes: 1_520, sha256: "019d257243774091d78c2ad91c2c0f61e4e442740cb7b3b00b5a89109417b18d" },
  embedData: { path: "onnx/embed_tokens_fp16.onnx_data", bytes: 87_304_704, sha256: "bcd7b35ae4f206932e2491cb60b42ebb80f6d8facfdb53ba7d7449ad00a3237b" },
  encoderGraph: { path: "onnx/speech_encoder_q4f16.onnx", bytes: 1_219_352, sha256: "29e249f59eaf95015527588b955e5286c7ee4524e7bb54a2f8d589b838e8aed2" },
  encoderData: { path: "onnx/speech_encoder_q4f16.onnx_data", bytes: 176_273_652, sha256: "55d89bd87fd36be48b2e831c99c2e309d432169119049066f9f22fcfe517798d" },
} as const;
export const HIDDEN = 768;
export const SPEECH_VOCAB = 6563;
/** The two slices the voice takes from the ONNX data files: where they are, and their own sha256 (pinned here). */
export const SLICES = {
  speakerRow: { file: ONNX.encoderData, offset: 3_840, bytes: HIDDEN * 2, sha256: "b85fe6f914ec8fc0b4f3c7c7a116d3b0ed29facc1e3330819a5cceb5cbcf1670" },
  speechEmb: { file: ONNX.embedData, offset: 77_223_936, bytes: SPEECH_VOCAB * HIDDEN * 2, sha256: "9d7c3b3ba82b6433db6ddd04600bcfac2b567750e8738622f640b1a0564cf457" },
} as const;
/** conds.pt's tensors as the voice takes them, row-major: dtype and size (the pickle's own size must match). */
export const CONDS_TENSORS = {
  speakerEmb: { name: "speaker_emb", dtype: "float32", dims: [1, 256] },
  condTokens: { name: "cond_prompt_speech_tokens", dtype: "int64", dims: [1, 375] },
  promptToken: { name: "prompt_token", dtype: "int64", dims: [1, 250] },
  promptFeat: { name: "prompt_feat", dtype: "float32", dims: [1, 500, 80] },
  embedding: { name: "embedding", dtype: "float32", dims: [1, 192] },
} as const;

export const resolveUrl = (f: { repo: string; revision: string; path: string }) => `${HF}/${f.repo}/resolve/${f.revision}/${f.path}`;
export const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const byteSize = (dtype: "float32" | "int64") => (dtype === "int64" ? 8 : 4);
export const tensorBytes = (t: { dtype: "float32" | "int64"; dims: readonly number[] }) => t.dims.reduce((a, b) => a * b, 1) * byteSize(t.dtype);

// ---- conds.pt: a torch zip -----------------------------------------------------------------------------------

/** The stored (uncompressed) entries of a zip, read from its central directory; a compressed entry is refused. */
export function zipEntries(zip: Uint8Array): Map<string, Uint8Array> {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65_535); i--) if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("not a zip: no end of central directory");
  const count = v.getUint16(eocd + 10, true);
  let at = v.getUint32(eocd + 16, true);
  const out = new Map<string, Uint8Array>();
  for (let k = 0; k < count; k++) {
    if (v.getUint32(at, true) !== 0x02014b50) throw new Error("zip central directory is malformed");
    const method = v.getUint16(at + 10, true);
    const size = v.getUint32(at + 20, true);
    const usize = v.getUint32(at + 24, true);
    const nameLen = v.getUint16(at + 28, true), extraLen = v.getUint16(at + 30, true), commentLen = v.getUint16(at + 32, true);
    const local = v.getUint32(at + 42, true);
    const name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLen));
    if (method !== 0 || size !== usize) throw new Error(`zip entry ${name} is compressed`);
    if (v.getUint32(local, true) !== 0x04034b50) throw new Error(`zip entry ${name} has no local header`);
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    if (start + size > zip.length) throw new Error(`zip entry ${name} runs past the file`);
    out.set(name, zip.subarray(start, start + size));
    at += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** How a torch pickle lays out one tensor: its storage's key and dtype, and the offset, size and stride into it. */
export interface PickleTensor { key: string; storage: string; numel: number; offset: number; size: number[]; stride: number[] }

/**
 * Every tensor a torch zip's data.pkl names, by its dict key, read by walking the pickle's opcodes on a symbolic stack:
 * nothing is unpickled and no callable is run. Only the two callables a saved state dict uses are recognised,
 * torch._utils._rebuild_tensor_v2(persistent_load(("storage", <dtype>Storage, key, location, numel)), storage_offset,
 * size, stride, requires_grad, OrderedDict()) and collections.OrderedDict(); any other callable or opcode is refused.
 * The stride matters: a tensor saved from a transposed view keeps its permuted storage (conds.pt's prompt_feat is
 * size (1, 500, 80), stride (40000, 1, 500), stored mel bin by mel bin).
 */
export function pickleTensors(pkl: Uint8Array): Map<string, PickleTensor> {
  type Val = string | number | boolean | null | { global: string } | { tuple: Val[] } | { dict: [Val, Val][] } | { persid: Val } | { tensor: PickleTensor };
  const MARK = Symbol("mark");
  const stack: (Val | typeof MARK)[] = [];
  const memo = new Map<number, Val>();
  const v = new DataView(pkl.buffer, pkl.byteOffset, pkl.byteLength);
  const text = (a: number, b: number) => new TextDecoder("utf-8", { fatal: true }).decode(pkl.subarray(a, b));
  const pop = (): Val => { const x = stack.pop(); if (x === undefined || x === MARK) throw new Error("the pickle's stack runs short"); return x; };
  const popMark = (): Val[] => { const at = stack.lastIndexOf(MARK); if (at < 0) throw new Error("the pickle has no mark here"); return stack.splice(at).slice(1) as Val[]; };
  const top = (): Val => { const x = stack[stack.length - 1]; if (x === undefined || x === MARK) throw new Error("the pickle's stack is empty"); return x; };
  const ints = (x: Val, what: string): number[] => {
    if (typeof x !== "object" || x === null || !("tuple" in x) || !x.tuple.every((n) => typeof n === "number")) throw new Error(`the pickle gives a tensor's ${what} as no tuple of ints`);
    return x.tuple as number[];
  };
  const reduce = (fn: Val, args: Val): Val => {
    const name = typeof fn === "object" && fn !== null && "global" in fn ? fn.global : "";
    const a = typeof args === "object" && args !== null && "tuple" in args ? args.tuple : null;
    if (!a) throw new Error(`the pickle calls ${name || "something"} with no argument tuple`);
    if (name === "collections OrderedDict" && a.length === 0) return { dict: [] };
    if (name !== "torch._utils _rebuild_tensor_v2" || a.length < 4) throw new Error(`the pickle calls ${name || "something unnamed"}, which is not read here`);
    const pid = a[0];
    const p = typeof pid === "object" && pid !== null && "persid" in pid && typeof pid.persid === "object" && pid.persid !== null && "tuple" in pid.persid ? pid.persid.tuple : null;
    const dtype = p?.[1];
    if (!p || p[0] !== "storage" || typeof dtype !== "object" || dtype === null || !("global" in dtype) || typeof p[2] !== "string" || typeof p[4] !== "number") throw new Error("the pickle gives a tensor no storage");
    if (typeof a[1] !== "number") throw new Error(`the pickle gives storage ${p[2]} no offset`);
    return { tensor: { key: p[2], storage: dtype.global.replace(/^torch /, ""), numel: p[4], offset: a[1], size: ints(a[2]!, "size"), stride: ints(a[3]!, "stride") } };
  };
  let i = 0;
  for (;;) {
    if (i >= pkl.length) throw new Error("the pickle has no STOP");
    const op = pkl[i++]!;
    switch (op) {
      case 0x80: i += 1; break;                                        // PROTO
      case 0x2e: {                                                     // STOP
        const out = new Map<string, PickleTensor>();
        const walk = (x: Val) => {
          if (typeof x !== "object" || x === null || !("dict" in x)) return;
          for (const [k, val] of x.dict) {
            if (typeof val === "object" && val !== null && "tensor" in val) {
              if (typeof k !== "string") throw new Error("the pickle keys a tensor by something other than a name");
              if (out.has(k)) throw new Error(`the pickle names ${k} twice`);
              out.set(k, val.tensor);
            } else walk(val);
          }
        };
        walk(pop());
        return out;
      }
      case 0x28: stack.push(MARK); break;                              // MARK
      case 0x7d: stack.push({ dict: [] }); break;                      // EMPTY_DICT
      case 0x29: stack.push({ tuple: [] }); break;                     // EMPTY_TUPLE
      case 0x4e: stack.push(null); break;                              // NONE
      case 0x88: stack.push(true); break;                              // NEWTRUE
      case 0x89: stack.push(false); break;                             // NEWFALSE
      case 0x4b: stack.push(pkl[i]!); i += 1; break;                   // BININT1
      case 0x4d: stack.push(v.getUint16(i, true)); i += 2; break;      // BININT2
      case 0x4a: stack.push(v.getInt32(i, true)); i += 4; break;       // BININT
      case 0x58: { const n = v.getUint32(i, true); stack.push(text(i + 4, i + 4 + n)); i += 4 + n; break; }   // BINUNICODE
      case 0x8c: { const n = pkl[i]!; stack.push(text(i + 1, i + 1 + n)); i += 1 + n; break; }              // SHORT_BINUNICODE
      case 0x63: {                                                     // GLOBAL: "module\nname\n"
        const a = pkl.indexOf(0x0a, i), b = pkl.indexOf(0x0a, a + 1);
        if (a < 0 || b < 0) throw new Error("the pickle's GLOBAL is cut short");
        stack.push({ global: `${text(i, a)} ${text(a + 1, b)}` });
        i = b + 1;
        break;
      }
      case 0x71: memo.set(pkl[i]!, top()); i += 1; break;              // BINPUT
      case 0x72: memo.set(v.getUint32(i, true), top()); i += 4; break; // LONG_BINPUT
      case 0x94: memo.set(memo.size, top()); break;                    // MEMOIZE
      case 0x68: case 0x6a: {                                          // BINGET, LONG_BINGET
        const k = op === 0x68 ? pkl[i]! : v.getUint32(i, true);
        i += op === 0x68 ? 1 : 4;
        if (!memo.has(k)) throw new Error(`the pickle gets memo ${k} before it is put`);
        stack.push(memo.get(k)!);
        break;
      }
      case 0x74: stack.push({ tuple: popMark() }); break;              // TUPLE
      case 0x85: stack.push({ tuple: [pop()] }); break;                // TUPLE1
      case 0x86: { const b = pop(), a = pop(); stack.push({ tuple: [a, b] }); break; }                     // TUPLE2
      case 0x87: { const c = pop(), b = pop(), a = pop(); stack.push({ tuple: [a, b, c] }); break; }       // TUPLE3
      case 0x51: stack.push({ persid: pop() }); break;                 // BINPERSID
      case 0x52: { const args = pop(), fn = pop(); stack.push(reduce(fn, args)); break; }                  // REDUCE
      case 0x73: case 0x75: {                                          // SETITEM, SETITEMS
        const items = op === 0x73 ? (() => { const val = pop(), k = pop(); return [k, val]; })() : popMark();
        const d = top();
        if (typeof d !== "object" || d === null || !("dict" in d) || items.length % 2) throw new Error("the pickle sets items on something other than a dict");
        for (let k = 0; k < items.length; k += 2) d.dict.push([items[k]!, items[k + 1]!]);
        break;
      }
      default: throw new Error(`pickle opcode 0x${op.toString(16)} at ${i - 1} is not read here`);
    }
  }
}

/** Row-major strides for a size. */
export const contiguousStrides = (size: readonly number[]) => size.map((_, k) => size.slice(k + 1).reduce((a, b) => a * b, 1));

/**
 * Whether a stride addresses every element of `size` exactly once: the contiguous strides of some ordering of its
 * axes (axes of size 1 are free). A broadcast, overlapping or gapped stride is not.
 */
export function isPermutedLayout(size: readonly number[], stride: readonly number[]): boolean {
  if (size.length !== stride.length) return false;
  const axes = size.map((n, k) => k).filter((k) => size[k]! > 1).sort((a, b) => stride[b]! - stride[a]!);
  let want = 1;
  for (let j = axes.length - 1; j >= 0; j--) { if (stride[axes[j]!] !== want) return false; want *= size[axes[j]!]!; }
  return true;
}

/** A strided storage's elements in row-major order of `size`: out[contiguous index] = storage[sum(index * stride)]. */
export function gatherContiguous<T extends Float32Array | BigInt64Array>(storage: T, size: readonly number[], stride: readonly number[]): T {
  const out = new (storage.constructor as new (n: number) => T)(storage.length);
  const idx = size.map(() => 0);
  for (let o = 0; o < out.length; o++) {
    let src = 0;
    for (let k = 0; k < size.length; k++) src += idx[k]! * stride[k]!;
    (out as Float32Array)[o] = (storage as Float32Array)[src]!;
    for (let k = size.length - 1; k >= 0; k--) { if (++idx[k]! < size[k]!) break; idx[k] = 0; }
  }
  return out;
}

export interface CondsTensors { speakerEmb: Float32Array; condTokens: BigInt64Array; promptToken: BigInt64Array; promptFeat: Float32Array; embedding: Float32Array }
/** How conds.pt laid out one tensor, and whether it had to be permuted to row-major. */
export interface CondsLayout { name: string; size: number[]; stride: number[]; read: "contiguous" | "permuted to contiguous" }

const STORAGE = { float32: "FloatStorage", int64: "LongStorage" } as const;

/**
 * The five tensors the voice needs from conds.pt, row-major, each checked by its storage's dtype and byte length,
 * its size and offset, and its stride: a contiguous one is copied, a permuted one (prompt_feat) is gathered into
 * row-major order, and any other stride is refused, so no strided tensor is ever read as if it were contiguous.
 */
export function readConds(zip: Uint8Array): CondsTensors & { layouts: CondsLayout[] } {
  const entries = zipEntries(zip);
  const entry = (suffix: string) => [...entries].find(([n]) => n.endsWith(`/${suffix}`))?.[1];
  const order = entry("byteorder");
  if (!order || new TextDecoder().decode(order) !== "little") throw new Error("conds.pt is not little-endian");
  const pkl = entry("data.pkl");
  if (!pkl) throw new Error("conds.pt has no data.pkl");
  const tensors = pickleTensors(pkl);
  const layouts: CondsLayout[] = [];
  const read = <K extends keyof CondsTensors>(k: K): CondsTensors[K] => {
    const t = CONDS_TENSORS[k];
    const p = tensors.get(t.name);
    if (!p) throw new Error(`the pickle names no ${t.name}`);
    if (p.storage !== STORAGE[t.dtype]) throw new Error(`${t.name} is a ${p.storage}, not a ${STORAGE[t.dtype]}`);
    const raw = entry(`data/${p.key}`);
    if (!raw) throw new Error(`conds.pt lacks the storage of ${t.name}`);
    if (raw.length !== tensorBytes(t)) throw new Error(`${t.name} holds ${raw.length} bytes, not ${tensorBytes(t)}`);
    if (p.size.join() !== t.dims.join()) throw new Error(`${t.name} is size (${p.size.join(", ")}), not (${t.dims.join(", ")})`);
    if (p.offset !== 0) throw new Error(`${t.name} starts at storage offset ${p.offset}, not 0`);
    const contiguous = p.stride.every((s, j) => p.size[j] === 1 || s === contiguousStrides(p.size)[j]);
    if (!contiguous && !isPermutedLayout(p.size, p.stride)) throw new Error(`${t.name} has stride (${p.stride.join(", ")}), which is not a permutation of size (${p.size.join(", ")})`);
    layouts.push({ name: t.name, size: p.size, stride: p.stride, read: contiguous ? "contiguous" : "permuted to contiguous" });
    const copy = raw.slice().buffer;
    const storage = t.dtype === "int64" ? new BigInt64Array(copy) : new Float32Array(copy);
    return (contiguous ? storage : gatherContiguous(storage, p.size, p.stride)) as CondsTensors[K];
  };
  return { speakerEmb: read("speakerEmb"), condTokens: read("condTokens"), promptToken: read("promptToken"), promptFeat: read("promptFeat"), embedding: read("embedding"), layouts };
}

// ---- ONNX graphs: where an initializer's bytes are -----------------------------------------------------------

export interface Initializer { name: string; dataType: number; dims: number[]; location?: string; offset?: number; length?: number }

function varint(b: Uint8Array, at: number): [number, number] {
  let v = 0, mul = 1, i = at;
  for (;;) {
    const x = b[i++]!;
    v += (x & 0x7f) * mul;
    if (!(x & 0x80)) return [v, i];
    mul *= 128;
  }
}
/** A protobuf message's fields as [field number, wire type, value or bytes]. */
function fields(b: Uint8Array): [number, number, number | Uint8Array][] {
  const out: [number, number, number | Uint8Array][] = [];
  let i = 0;
  while (i < b.length) {
    const [tag, a] = varint(b, i);
    i = a;
    const f = Math.floor(tag / 8), w = tag & 7;
    if (w === 0) { const [v, n] = varint(b, i); out.push([f, w, v]); i = n; }
    else if (w === 2) { const [len, n] = varint(b, i); out.push([f, w, b.subarray(n, n + len)]); i = n + len; }
    else if (w === 1) i += 8;
    else if (w === 5) i += 4;
    else throw new Error(`protobuf wire type ${w} is not read here`);
  }
  return out;
}
/** A graph file's initializers (ModelProto.graph = 7, GraphProto.initializer = 5) with their external data entries. */
export function onnxInitializers(model: Uint8Array): Initializer[] {
  const graph = fields(model).find(([f, w]) => f === 7 && w === 2)?.[2];
  if (!(graph instanceof Uint8Array)) throw new Error("the ONNX file has no graph");
  const out: Initializer[] = [];
  for (const [f, w, t] of fields(graph)) {
    if (f !== 5 || w !== 2 || !(t instanceof Uint8Array)) continue;
    const init: Initializer = { name: "", dataType: 0, dims: [] };
    for (const [tf, tw, tv] of fields(t)) {
      if (tf === 1 && tw === 0) init.dims.push(tv as number);
      else if (tf === 1 && tw === 2) { const p = tv as Uint8Array; for (let i = 0; i < p.length;) { const [d, n] = varint(p, i); init.dims.push(d); i = n; } }
      else if (tf === 2) init.dataType = tv as number;
      else if (tf === 8) init.name = new TextDecoder().decode(tv as Uint8Array);
      else if (tf === 13) {
        const kv = Object.fromEntries(fields(tv as Uint8Array).map(([, , x]) => x).reduce<string[][]>((a, x, i) => { if (i % 2 === 0) a.push([]); a[a.length - 1]!.push(new TextDecoder().decode(x as Uint8Array)); return a; }, []));
        if (kv.location) init.location = kv.location;
        if (kv.offset) init.offset = Number(kv.offset);
        if (kv.length) init.length = Number(kv.length);
      }
    }
    out.push(init);
  }
  return out;
}
export const FLOAT16 = 10;
/** The one external fp16 initializer at exactly this offset and length in the data file. */
export function initializerAt(inits: readonly Initializer[], location: string, offset: number, length: number): Initializer {
  const hit = inits.filter((i) => i.location === location && i.offset === offset && i.length === length);
  if (hit.length !== 1) throw new Error(`${hit.length} initializers at ${location} offset ${offset} length ${length}, not one`);
  if (hit[0]!.dataType !== FLOAT16) throw new Error(`${hit[0]!.name} is data type ${hit[0]!.dataType}, not float16`);
  return hit[0]!;
}

// ---- the voice -----------------------------------------------------------------------------------------------

/** [speaker row ; speech_emb row of each cond token], as float32 [1, 1 + tokens, HIDDEN]. */
export function audioFeatures(speakerRowF16: Uint16Array, speechEmbF16: Uint16Array, tokens: BigInt64Array): Float32Array {
  if (speakerRowF16.length !== HIDDEN) throw new Error(`the speaker row holds ${speakerRowF16.length} values, not ${HIDDEN}`);
  const vocab = speechEmbF16.length / HIDDEN;
  if (!Number.isInteger(vocab)) throw new Error("the speech embedding table is not whole rows");
  const out = new Float32Array((1 + tokens.length) * HIDDEN);
  out.set(halvesToFloats(speakerRowF16), 0);
  tokens.forEach((t, i) => {
    const id = Number(t);
    if (id < 0 || id >= vocab) throw new Error(`cond token ${id} is outside the ${vocab}-row table`);
    out.set(halvesToFloats(speechEmbF16.subarray(id * HIDDEN, (id + 1) * HIDDEN)), (1 + i) * HIDDEN);
  });
  return out;
}

/** The four tensors of the voice file, in chatterbox-core.ts VOICE_TENSORS order. */
export function voiceTensors(c: CondsTensors, speakerRowF16: Uint16Array, speechEmbF16: Uint16Array): VoiceTensor[] {
  return [
    { name: "audio_features", dtype: "float32", dims: [1, 1 + c.condTokens.length, HIDDEN], data: audioFeatures(speakerRowF16, speechEmbF16, c.condTokens) },
    { name: "audio_tokens", dtype: "int64", dims: [1, c.promptToken.length], data: c.promptToken },
    { name: "speaker_embeddings", dtype: "float32", dims: [1, c.embedding.length], data: c.embedding },
    { name: "speaker_features", dtype: "float32", dims: [1, c.promptFeat.length / MEL_BINS, MEL_BINS], data: c.promptFeat },
  ];
}

/** SHA256SUMS lines ("<hex>  <path>") as a map. */
export function parseSums(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split("\n")) { const m = /^([0-9a-f]{64})\s+\*?(\S.*)$/.exec(line.trim()); if (m) out.set(m[2]!, m[1]!); }
  return out;
}

const halves = (b: Uint8Array) => new Uint16Array(b.slice().buffer);

// ---- downloads -----------------------------------------------------------------------------------------------

/** A whole pinned file, checked by size and sha256. */
async function fetchWhole(url: string, bytes: number, hash: string | null): Promise<Uint8Array> {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`GET ${url}: ${res.status}`);
  const b = new Uint8Array(await res.arrayBuffer());
  if (b.length !== bytes) throw new Error(`${url} is ${b.length} bytes, not ${bytes}`);
  if (hash && sha256(b) !== hash) throw new Error(`${url} does not have sha256 ${hash}`);
  return b;
}

/**
 * Bytes [offset, offset + length) of a pinned file. The resolver's first answer states the whole file's size and
 * sha256 (X-Linked-Size, X-Linked-ETag), checked against the pins before the range is read from where it redirects.
 */
async function fetchRange(url: string, f: { bytes: number; sha256: string }, offset: number, length: number): Promise<Uint8Array> {
  const head = await fetch(url, { method: "HEAD", redirect: "manual" });
  const size = Number(head.headers.get("x-linked-size"));
  const etag = (head.headers.get("x-linked-etag") ?? "").replace(/"/g, "");
  if (size !== f.bytes) throw new Error(`${url} is stated as ${size} bytes, not ${f.bytes}`);
  if (etag !== f.sha256) throw new Error(`${url} is stated with sha256 ${etag}, not ${f.sha256}`);
  const res = await fetch(url, { headers: { range: `bytes=${offset}-${offset + length - 1}` }, redirect: "follow" });
  if (res.status !== 206) throw new Error(`range GET ${url}: ${res.status}, not 206`);
  const total = Number(/\/(\d+)$/.exec(res.headers.get("content-range") ?? "")?.[1]);
  if (total !== f.bytes) throw new Error(`${url}'s range answer says the file is ${total} bytes, not ${f.bytes}`);
  const b = new Uint8Array(await res.arrayBuffer());
  if (b.length !== length) throw new Error(`range GET ${url} returned ${b.length} bytes, not ${length}`);
  return b;
}

/**
 * How far the voice's audio_features are from the official float32 weights: its first row from spkr_enc(speaker_emb)
 * (Linear 256 to 768, weight [768, 256]), and the others from speech_emb.weight's rows for the cond tokens.
 */
export function crossCheck(af: Float32Array, c: Pick<CondsTensors, "speakerEmb" | "condTokens">, w: { bias: Float32Array; weight: Float32Array; table: Float32Array }): { speakerRowMaxDiff: number; speechRowsMaxDiff: number } {
  const inDim = c.speakerEmb.length;
  let d0 = 0, d1 = 0;
  for (let o = 0; o < HIDDEN; o++) {
    let s = w.bias[o]!;
    for (let i = 0; i < inDim; i++) s += w.weight[o * inDim + i]! * c.speakerEmb[i]!;
    d0 = Math.max(d0, Math.abs(s - af[o]!));
  }
  c.condTokens.forEach((t, r) => { for (let o = 0; o < HIDDEN; o++) d1 = Math.max(d1, Math.abs(w.table[Number(t) * HIDDEN + o]! - af[(1 + r) * HIDDEN + o]!)); });
  return { speakerRowMaxDiff: d0, speechRowsMaxDiff: d1 };
}
export const CROSS_CHECK_TOLERANCE = 2e-3;

/**
 * The mean absolute step between neighbouring frames (time) and between neighbouring mel bins (frequency) of a
 * row-major [frames, bins] spectrogram. A real mel prompt changes about as much from frame to frame as from bin to bin
 * (the default voice: 0.54 and 0.59); one read in the wrong layout jumps between frames (1.78 against 0.55, when every
 * "frame" was 80 time steps of a single bin).
 */
export function melSteps(feat: Float32Array, bins: number): { frameStep: number; binStep: number } {
  const frames = feat.length / bins;
  if (!Number.isInteger(frames) || frames < 2 || bins < 2) throw new Error(`speaker_features of ${feat.length} values is not whole frames of ${bins} bins`);
  let f = 0, b = 0;
  for (let t = 0; t < frames; t++) for (let c = 0; c < bins; c++) {
    const x = feat[t * bins + c]!;
    if (t + 1 < frames) f += Math.abs(feat[(t + 1) * bins + c]! - x);
    if (c + 1 < bins) b += Math.abs(feat[t * bins + c + 1]! - x);
  }
  return { frameStep: f / ((frames - 1) * bins), binStep: b / (frames * (bins - 1)) };
}
/** The most a voice's frame step may be, as a multiple of its bin step. */
export const MEL_STEP_MAX_RATIO = 1.5;
export const MEL_BINS = 80;

/** The official spkr_enc and speech_emb.weight, from a range read of the safetensors file's header and first tensors. */
async function officialWeights(): Promise<{ bias: Float32Array; weight: Float32Array; table: Float32Array }> {
  const url = resolveUrl(T3);
  const n = Number(new DataView((await fetchRange(url, T3, 0, 8)).buffer).getBigUint64(0, true));
  if (n > 1_000_000) throw new Error(`${T3.path} states a ${n}-byte header`);
  const meta = JSON.parse(new TextDecoder().decode(await fetchRange(url, T3, 8, n))) as Record<string, { dtype: string; shape: number[]; data_offsets: [number, number] }>;
  const want = { bias: ["cond_enc.spkr_enc.bias", [HIDDEN]], weight: ["cond_enc.spkr_enc.weight", [HIDDEN, 256]], table: ["speech_emb.weight", [SPEECH_VOCAB, HIDDEN]] } as const;
  for (const [k, shape] of Object.values(want)) {
    const t = meta[k];
    if (!t || t.dtype !== "F32" || t.shape.join() !== shape.join()) throw new Error(`${T3.path} has no F32 ${k} [${shape.join(", ")}]`);
  }
  const end = Math.max(...Object.values(want).map(([k]) => meta[k]!.data_offsets[1]));
  if (end > 32_000_000) throw new Error(`${T3.path}'s tensors are not where they were (${end} bytes in)`);
  const body = await fetchRange(url, T3, 8 + n, end);
  const f32 = (k: string) => { const [a, b] = meta[k]!.data_offsets; return new Float32Array(body.slice(a, b).buffer); };
  return { bias: f32(want.bias[0]), weight: f32(want.weight[0]), table: f32(want.table[0]) };
}

async function main(argv: string[]): Promise<void> {
  const full = argv.includes("--full");
  const work = join(ROOT, ".scratch", `voice-build-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  if (existsSync(work)) throw new Error(`${work} exists already`);
  mkdirSync(work, { recursive: true });
  const keep = (name: string, b: Uint8Array) => writeFileSync(join(work, name.replace(/\//g, "_")), b);
  const log = (s: string) => process.stdout.write(`${s}\n`);
  log(`downloads: ${relative(ROOT, work)}`);

  const conds = await fetchWhole(resolveUrl(CONDS), CONDS.bytes, CONDS.sha256);
  keep(CONDS.path, conds);
  const c = readConds(conds);
  log(`conds.pt: sha256 ok; ${c.condTokens.length} cond tokens, ${c.promptToken.length} prompt tokens; ${c.layouts.map((l) => `${l.name} ${l.read}`).join(", ")}`);
  const mel = melSteps(c.promptFeat, MEL_BINS);
  if (mel.frameStep > MEL_STEP_MAX_RATIO * mel.binStep) throw new Error(`speaker_features does not read as a mel spectrogram: frame step ${mel.frameStep}, bin step ${mel.binStep}`);
  log(`speaker_features: frame step ${mel.frameStep.toFixed(3)}, bin step ${mel.binStep.toFixed(3)}`);

  const sums = parseSums(new TextDecoder().decode(await fetchWhole(resolveUrl({ ...ONNX, path: ONNX.sums.path }), ONNX.sums.bytes, null)));
  for (const f of [ONNX.embedGraph, ONNX.embedData, ONNX.encoderGraph, ONNX.encoderData]) {
    if (sums.get(f.path) !== f.sha256) throw new Error(`SHA256SUMS gives ${f.path} ${sums.get(f.path) ?? "nothing"}, not the pinned ${f.sha256}`);
  }
  const embedGraph = await fetchWhole(resolveUrl({ ...ONNX, path: ONNX.embedGraph.path }), ONNX.embedGraph.bytes, ONNX.embedGraph.sha256);
  const encoderGraph = await fetchWhole(resolveUrl({ ...ONNX, path: ONNX.encoderGraph.path }), ONNX.encoderGraph.bytes, ONNX.encoderGraph.sha256);
  keep(ONNX.embedGraph.path, embedGraph);
  keep(ONNX.encoderGraph.path, encoderGraph);
  const base = (p: string) => p.split("/").pop()!;
  const S = SLICES;
  const rowInit = initializerAt(onnxInitializers(encoderGraph), base(S.speakerRow.file.path), S.speakerRow.offset, S.speakerRow.bytes);
  const embInit = initializerAt(onnxInitializers(embedGraph), base(S.speechEmb.file.path), S.speechEmb.offset, S.speechEmb.bytes);
  if (embInit.dims.join() !== `${SPEECH_VOCAB},${HIDDEN}`) throw new Error(`${embInit.name} is [${embInit.dims.join(", ")}], not [${SPEECH_VOCAB}, ${HIDDEN}]`);
  log(`graphs: sha256 ok; speaker row ${rowInit.name} [${rowInit.dims.join(", ")}], speech table ${embInit.name} [${embInit.dims.join(", ")}]`);

  const slice = async (s: (typeof SLICES)[keyof typeof SLICES]) => {
    let b: Uint8Array;
    if (full) {
      const whole = await fetchWhole(resolveUrl({ ...ONNX, path: s.file.path }), s.file.bytes, s.file.sha256);
      b = whole.slice(s.offset, s.offset + s.bytes);
    } else b = await fetchRange(resolveUrl({ ...ONNX, path: s.file.path }), s.file, s.offset, s.bytes);
    const h = sha256(b);
    if (h !== s.sha256) throw new Error(`the slice of ${s.file.path} at ${s.offset} has sha256 ${h}, not ${s.sha256}`);
    keep(`${s.file.path}.${s.offset}-${s.offset + s.bytes}`, b);
    return { bytes: b, sha256: h };
  };
  const row = await slice(S.speakerRow);
  const emb = await slice(S.speechEmb);
  log(`slices: ${full ? "whole files" : "ranges"}, sha256 ${row.sha256.slice(0, 12)} and ${emb.sha256.slice(0, 12)}`);
  const tensors = voiceTensors(c, halves(row.bytes), halves(emb.bytes));

  const check = crossCheck(tensors[0]!.data as Float32Array, c, await officialWeights());
  if (check.speakerRowMaxDiff > CROSS_CHECK_TOLERANCE || check.speechRowsMaxDiff > CROSS_CHECK_TOLERANCE) throw new Error(`cross-check failed: speaker row off by ${check.speakerRowMaxDiff}, speech rows by ${check.speechRowsMaxDiff}`);
  log(`cross-check: speaker row within ${check.speakerRowMaxDiff.toExponential(2)}, speech rows within ${check.speechRowsMaxDiff.toExponential(2)} of ${T3.path}`);

  const file = encodeVoice(tensors);
  mkdirSync(join(ROOT, "apps/web/public/assist/voice"), { recursive: true });
  writeFileSync(join(ROOT, VOICE_OUT), file);
  const provenance = {
    voice: "Resemble AI built-in default voice, MIT; speaker not documented",
    file: { path: VOICE_OUT, bytes: file.length, sha256: sha256(file) },
    tensors: tensors.map((t) => ({ name: t.name, dtype: t.dtype, dims: t.dims, sha256: sha256(new Uint8Array(t.data.buffer, t.data.byteOffset, t.data.byteLength)) })),
    condsLayouts: c.layouts.map((l) => `${l.name}: size (${l.size.join(",")}) stride (${l.stride.join(",")}) ${l.read}`),
    sources: [
      { repo: CONDS.repo, revision: CONDS.revision, path: CONDS.path, bytes: CONDS.bytes, sha256: CONDS.sha256, license: "MIT", used: "gen.prompt_token, gen.embedding, gen.prompt_feat, t3.cond_prompt_speech_tokens" },
      { repo: ONNX.repo, revision: ONNX.revision, path: S.speakerRow.file.path, bytes: S.speakerRow.file.bytes, sha256: S.speakerRow.file.sha256, license: "MIT", used: `${rowInit.name}: bytes ${S.speakerRow.offset} to ${S.speakerRow.offset + S.speakerRow.bytes}, sha256 ${row.sha256}` },
      { repo: ONNX.repo, revision: ONNX.revision, path: S.speechEmb.file.path, bytes: S.speechEmb.file.bytes, sha256: S.speechEmb.file.sha256, license: "MIT", used: `${embInit.name}: bytes ${S.speechEmb.offset} to ${S.speechEmb.offset + S.speechEmb.bytes}, sha256 ${emb.sha256}` },
    ],
    crossCheck: { repo: T3.repo, revision: T3.revision, path: T3.path, sha256: T3.sha256, ...check },
    speakerFeaturesSteps: mel,
    builtBy: "scripts/assist/build-voice.ts",
  };
  writeFileSync(join(ROOT, PROVENANCE_OUT), `${JSON.stringify(provenance, null, 2)}\n`);
  log(`wrote ${VOICE_OUT} (${file.length} bytes, sha256 ${provenance.file.sha256}) and ${PROVENANCE_OUT}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).catch((e: unknown) => { process.stderr.write(`build-voice: ${e instanceof Error ? e.message : String(e)}\n`); process.exit(1); });
}
