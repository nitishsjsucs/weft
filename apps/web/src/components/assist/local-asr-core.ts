// Live captions in the browser, the pure parts (the conversation spec 5; the S0 spike's choice): which pinned model
// files each plan fetches from Hugging Face (repository, revision, path, size and sha256), the plan to start with and
// the one to swap in, the speed probe's verdict, the download progress, and the messages the page and the ASR worker
// pass. Moonshine tiny (encoder fp32, merged decoder int8, on WASM: 57.2 MB with the VAD and tokenizer) loads first;
// moonshine-base (encoder fp32, merged decoder q4 on WebGPU, or int8 on WASM) downloads in the background and swaps
// in once its probe passes. Silero VAD v5 runs on every 32 ms frame. Every file is MIT licensed upstream.

export interface AsrFile { repo: string; rev: string; path: string; bytes: number; sha256: string }

export const ASR_REPOS = {
  tiny: { repo: "onnx-community/moonshine-tiny-ONNX", rev: "a6da1241cd305dcd64eab1edbd615f2bb9aabb95" },
  base: { repo: "onnx-community/moonshine-base-ONNX", rev: "b1e9b6aae3c3c7298f10c3798393fdf38e8fbbad" },
  vad: { repo: "onnx-community/silero-vad", rev: "e71cae966052b992a7eca6b17738916ce0eca4ec" },
} as const;

const file = (r: { repo: string; rev: string }, path: string, bytes: number, sha256: string): AsrFile => ({ ...r, path, bytes, sha256 });
/** Sizes and hashes from the spike's downloads (.scratch/stt-spike/models/MANIFEST.tsv), checked again on every download. */
export const ASR_FILES = {
  // The tokenizer is byte-identical in both repositories at these revisions: tiny's copy serves base too.
  tokenizer: file(ASR_REPOS.tiny, "tokenizer.json", 3_761_754, "7b913404bdd039af4756783218af4440bc07fb7d6d8258d677e34f95b3ec416f"),
  tokenizerConfig: file(ASR_REPOS.tiny, "tokenizer_config.json", 135_735, "edaee394565d428ea98a663ae7209cdcfeefc5585c42d7a570ff7c986df2cd15"),
  vad: file(ASR_REPOS.vad, "onnx/model.onnx", 2_243_022, "a4a068cd6cf1ea8355b84327595838ca748ec29a25bc91fc82e6c299ccdc5808"),
  tinyEncoder: file(ASR_REPOS.tiny, "onnx/encoder_model.onnx", 30_882_331, "cbbf580f703b2af2137e0f6d14cd87f31cc67bd858bfd8715403a9489982d1a5"),
  tinyDecoder: file(ASR_REPOS.tiny, "onnx/decoder_model_merged_int8.onnx", 20_189_512, "bd126e9e95c62b2236116f676f80877ddde488599631014149f92196cd8ae3a7"),
  baseEncoder: file(ASR_REPOS.base, "onnx/encoder_model.onnx", 80_818_781, "153e128e7abd64a74ee47f2c3f585c3171c4d46cbb368b032827934c4e01e779"),
  baseDecoderQ4: file(ASR_REPOS.base, "onnx/decoder_model_merged_q4.onnx", 72_781_828, "9f26db50c9f3b2eb1962ab93e9753f908c56367817d791032af58cbf7dba3803"),
  baseDecoderInt8: file(ASR_REPOS.base, "onnx/decoder_model_merged_int8.onnx", 42_427_261, "45febab0347ffbe1326459e092ae20a2cfda10ca33ab018b3c299247284de61b"),
} as const satisfies Record<string, AsrFile>;

/** The Cache Storage entry the files are kept in (written only after a file's size and hash check). */
export const ASR_CACHE = "weft-asr-v1";
export const hfUrl = (f: AsrFile): string => `https://huggingface.co/${f.repo}/resolve/${f.rev}/${f.path}`;

export type AsrModel = "tiny" | "base";
export type AsrEp = "wasm" | "webgpu";
export type AsrPlanId = "tiny-e32d8-wasm" | "base-fp32q4-webgpu" | "base-e32d8-wasm";
export interface AsrPlan { id: AsrPlanId; model: AsrModel; ep: AsrEp; encoder: AsrFile; decoder: AsrFile }
export const ASR_PLANS: Record<AsrPlanId, AsrPlan> = {
  "tiny-e32d8-wasm": { id: "tiny-e32d8-wasm", model: "tiny", ep: "wasm", encoder: ASR_FILES.tinyEncoder, decoder: ASR_FILES.tinyDecoder },
  "base-fp32q4-webgpu": { id: "base-fp32q4-webgpu", model: "base", ep: "webgpu", encoder: ASR_FILES.baseEncoder, decoder: ASR_FILES.baseDecoderQ4 },
  "base-e32d8-wasm": { id: "base-e32d8-wasm", model: "base", ep: "wasm", encoder: ASR_FILES.baseEncoder, decoder: ASR_FILES.baseDecoderInt8 },
};
export const FIRST_PLAN: AsrPlanId = "tiny-e32d8-wasm";

/** Everything a plan needs: the shared files (tokenizer, VAD) and its two graphs. */
export const planFiles = (p: AsrPlan, shared = true): AsrFile[] => [...(shared ? [ASR_FILES.tokenizer, ASR_FILES.tokenizerConfig, ASR_FILES.vad] : []), p.encoder, p.decoder];
export const bytesOf = (files: readonly AsrFile[]): number => files.reduce((a, f) => a + f.bytes, 0);

export interface UpgradeEnv {
  /** A WebGPU adapter in the worker. */
  webgpu: boolean;
  /** WebAssembly JS Promise Integration: ONNX Runtime's WebGPU build that fits a static asset needs it. */
  jspi: boolean;
  /** A phone, data saver, or little memory: the bigger model is not downloaded in the background. */
  constrained: boolean;
}
/** The model swapped in after tiny: base on WebGPU (3.8% word errors on the spike's stream set), else base on WASM (4.3%). */
export function upgradePlan(e: UpgradeEnv): AsrPlanId | null {
  if (e.constrained) return null;
  return e.webgpu && e.jspi ? "base-fp32q4-webgpu" : "base-e32d8-wasm";
}

/**
 * The speed probe: one timed pass over a 3 s segment that decodes 12 tokens (what the spike's 3 s cuts of speech
 * decoded: 11 on base, 13 on tiny), after a warm-up. Base over 250 ms keeps tiny; tiny over 400 ms means this device
 * is too slow for live captions.
 */
export const PROBE = { seconds: 3, steps: 12, baseMaxMs: 250, tinyMaxMs: 400 } as const;
export type ProbeVerdict = "ok" | "keep-tiny" | "too-slow";
export function probeVerdict(model: AsrModel, ms: number): ProbeVerdict {
  if (!Number.isFinite(ms)) return model === "tiny" ? "too-slow" : "keep-tiny";
  if (model === "base") return ms > PROBE.baseMaxMs ? "keep-tiny" : "ok";
  return ms > PROBE.tinyMaxMs ? "too-slow" : "ok";
}

/** A download's progress as a whole percent, never 100 before it is done. */
export function percentOf(loaded: number, total: number): number {
  if (!(total > 0)) return 0;
  const p = Math.floor((Math.max(0, loaded) / total) * 100);
  return Math.min(loaded >= total ? 100 : 99, Math.max(0, p));
}

/** Whether a file is the one pinned: its exact size and sha256 (hex). */
export function fileMatches(f: AsrFile, bytes: number, sha256Hex: string): boolean {
  return bytes === f.bytes && sha256Hex.toLowerCase() === f.sha256;
}
export const hex = (buf: ArrayBuffer): string => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

// ---- the messages between the page and the ASR worker -------------------------------------------------------------

export interface StreamOptions {
  /** Nothing heard this long ends the turn as no speech; null: never (a window with its own clock). */
  noSpeechMs: number | null;
  /** The turn's cap from its onset. */
  maxTurnMs: number;
  /** False: a pause never ends the turn (agent mode's hands-free and push-to-talk); the person sends. Default true. */
  pauseEnds?: boolean;
  /** With pauseEnds false, this much silence after speech ends the turn; null or absent: never. */
  quietStopMs?: number | null;
}
export type ToWorker =
  | { type: "init"; constrained: boolean }
  | { type: "begin"; id: string; port: MessagePort; opts: StreamOptions }
  | { type: "end"; id: string }
  | { type: "cancel"; id: string };
export type FromWorker =
  | { type: "progress"; loaded: number; total: number }
  | { type: "ready"; model: AsrModel; ep: AsrEp; probeMs: number }
  | { type: "unavailable"; reason: "failed" | "slow"; detail: string }
  | { type: "swapped"; model: AsrModel; ep: AsrEp; probeMs: number }
  | { type: "kept"; plan: AsrPlanId; detail: string }
  | { type: "onset"; id: string }
  | { type: "words"; id: string; committed: string; tentative: string }
  | { type: "level"; id: string; level: number }
  | { type: "final"; id: string; text: string }
  | { type: "no-speech"; id: string }
  | { type: "stream-error"; id: string; detail: string };

/**
 * Live captions in this page: "unsupported" (no worker, AudioWorklet, WebAssembly or Cache Storage, or the build turned
 * them off), "unknown" (the cache not read yet), "absent" (not downloaded), "cached" (downloaded, not loaded),
 * "loading" (downloading when `progress` is a number, else from the cache), "ready", "failed" (a download or a
 * session that would not start) and "slow" (the probe said this device is too slow).
 */
export type AsrStatus = "unsupported" | "unknown" | "absent" | "cached" | "loading" | "ready" | "failed" | "slow";
export interface AsrState { status: AsrStatus; progress: number | null; model: AsrModel | null }

/** What voice in's mode order reads: ready (in the cache or loaded, so a turn can start now), pending (not yet), or off. */
export function asrAvailability(s: AsrState): "ready" | "pending" | "off" {
  if (s.status === "ready" || s.status === "cached" || (s.status === "loading" && s.progress === null)) return "ready";
  if (s.status === "unknown" || s.status === "absent" || s.status === "loading") return "pending";
  return "off";
}

/** The model to start with: a constant, so the page's cache check and the worker's load read the same files. */
export const firstFiles = (): AsrFile[] => planFiles(ASR_PLANS[FIRST_PLAN]);
