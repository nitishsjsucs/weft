// weft-core's bindings as the extras see them (design 9.4: AI, IMAGES, BROWSER, MEMVEC, FILES, OPS, CONFIG, and the
// COMPANY, LOBBY and SPEND namespaces; HELP once the AI Search instance exists; METRICS once Analytics Engine is
// enabled), and the factories that turn them into the queue consumers' and HostedExtras' dependencies. A binding
// that is absent switches its extra off instead of failing the Worker. Track cf6-extras.
import {
  buildPlatformReadout, collectLogFrom, COMPARE_MEMO_MS, createFlagReader, createHelpSearch, createRunCatalog, d1JobLedger, gatewayOption, lobbyCounters, messageOf, neuronBudgetFromLedger,
  OPENAI_API_BASE, openAiTransport, PLATFORM_MEMO_MS, puppeteerLauncher, selectMetricsSink,
  type AiSearchLike, type AnalyticsEngineLike, type D1Like, type ExtrasFlags, type ImagesLike, type KvLike, type OpenAiTransport, type PlatformReadout, type R2BucketLike,
  type RunCatalog, type VectorizeLike, type WorkersAiBindingLike,
} from "@weft/cf-extras";
import type { AigMetadata } from "../../../../packages/contracts/src/ext/cf-agent";
import { DO_NAMES, HOSTED_CONFIG_KEYS, HOSTED_SETTINGS } from "../../../../packages/contracts/src/ext/cf-hosted";
import type { HostedExtrasDeps } from "./hosted";
import type { DurableNamespaceLike, LobbyExtrasRpc, SlotExtrasPort, SpendExtrasRpc } from "./ports";
import type { ExtrasJobDeps } from "./queues";

export interface ExtrasEnv {
  AI?: WorkersAiBindingLike;
  IMAGES?: ImagesLike;
  BROWSER?: unknown;
  MEMVEC?: VectorizeLike;
  HELP?: AiSearchLike;
  METRICS?: AnalyticsEngineLike;
  FILES: R2BucketLike;
  OPS: D1Like;
  CONFIG?: KvLike;
  COMPANY: DurableNamespaceLike<SlotExtrasPort>;
  LOBBY: DurableNamespaceLike<LobbyExtrasRpc>;
  SPEND: DurableNamespaceLike<SpendExtrasRpc>;
  WEFT_AIG_GATEWAY?: string;
  WEFT_AIG_ACCOUNT_ID?: string;
  CF_AIG_TOKEN?: string;
  /** Spoken answers call OpenAI with weft-core's key (design 9.3), through the gateway when it is named. */
  OPENAI_API_KEY?: string;
  /**
   * Local runs only (the Miniflare suite and pnpm cf:dev, scripts/cf/lib/configs.ts): the fakes worker stands in for
   * OpenAI's speech endpoint, so no key is needed and nothing leaves the machine. Never bound when deployed.
   */
  OPENAI_STANDIN?: { fetch(request: Request): Promise<Response> };
  WEFT_SEMANTIC_RECALL?: string;
  /** Verifies the front's x-weft-ctx on forwarded /api/_hosted/* requests. */
  WEFT_CTX_SECRET?: string;
  /** Dictation's per-visitor rate limit, the same binding and key as the slot's agent runs (design 6.3). */
  RL_RUN?: { limit(input: { key: string }): Promise<{ success: boolean }> };
}
export interface ExecutionContextLike { waitUntil(p: Promise<unknown>): void }
export type ExtrasLog = (evt: Record<string, unknown>) => void;
/** One JSON line per event in Workers Logs; events carry codes and clipped messages, never bodies or visitor data. */
export const consoleLog: ExtrasLog = (evt) => console.log(JSON.stringify(evt));

const readers = new WeakMap<object, () => Promise<ExtrasFlags>>();
/** One memoized flag reader per KV binding (per isolate), so a busy isolate reads KV once a minute. */
export function flagsFor(env: Pick<ExtrasEnv, "CONFIG" | "WEFT_SEMANTIC_RECALL">): () => Promise<ExtrasFlags> {
  const key = (env.CONFIG ?? env) as object;
  let r = readers.get(key);
  if (!r) { r = createFlagReader(env.CONFIG ?? null, { WEFT_SEMANTIC_RECALL: env.WEFT_SEMANTIC_RECALL }); readers.set(key, r); }
  return r;
}

const catalogs = new WeakMap<object, RunCatalog>();
/** One run catalog per D1 binding (per isolate), so the model comparison's 60 s memo (COMPARE_MEMO_MS) serves every
 * GET /api/_hosted/models the isolate answers: the route is anonymous, and each read is D1 rows read. */
export function catalogFor(db: D1Like): RunCatalog {
  let c = catalogs.get(db);
  if (!c) { c = createRunCatalog(db, { memoMs: COMPARE_MEMO_MS }); catalogs.set(db, c); }
  return c;
}

/** The Platform readout per D1 binding (per isolate), reused PLATFORM_MEMO_MS: GET /api/_hosted/platform is anonymous,
 * and each fresh readout is a Lobby RPC (and a SpendDO one when the Lobby's level memo is cold) plus a D1 count. */
const platformMemos = new WeakMap<object, { at: number; value: Promise<PlatformReadout> }>();
export function memoizedPlatform(key: object, read: () => Promise<PlatformReadout>, now = Date.now()): Promise<PlatformReadout> {
  const m = platformMemos.get(key);
  if (m && now >= m.at && now - m.at < PLATFORM_MEMO_MS) return m.value;
  const value = read();
  platformMemos.set(key, { at: now, value });
  value.catch(() => { if (platformMemos.get(key)?.value === value) platformMemos.delete(key); });
  return value;
}

const lobby = (env: ExtrasEnv) => env.LOBBY.get(env.LOBBY.idFromName(DO_NAMES.lobby));
const spend = (env: ExtrasEnv) => env.SPEND.get(env.SPEND.idFromName(DO_NAMES.spend));

export function jobDepsFromEnv(env: ExtrasEnv, ctx: ExecutionContextLike, log: ExtrasLog = consoleLog): ExtrasJobDeps {
  return {
    ai: env.AI ?? null,
    images: env.IMAGES ?? null,
    vectors: env.MEMVEC ?? null,
    launch: env.BROWSER ? puppeteerLauncher(env.BROWSER) : null,
    files: env.FILES,
    ledger: d1JobLedger(env.OPS),
    counters: lobbyCounters(lobby(env)),
    neurons: neuronBudgetFromLedger(spend(env)),
    flags: flagsFor(env),
    slots: (slot) => env.COMPANY.get(env.COMPANY.idFromName(slot)),
    recordVectorIds: (slot, gen, ids) => lobby(env).extrasRecordVectors(slot, gen, ids),
    metrics: selectMetricsSink(env, { waitUntil: (p) => ctx.waitUntil(p), onError: (e) => log({ evt: "extras.metrics", outcome: "flush_failed", message: messageOf(e) }) }),
    gatewayFor: (meta) => gatewayOption(env as unknown as Record<string, unknown>, meta),
    log,
  };
}

const collectLogs = new WeakMap<object, () => Promise<false | null>>();
/**
 * KV `aig.collect_log` (design 5.1, an operations lever), one memoized read per KV binding (per isolate), as the
 * agent's own transport reads it: false turns the gateway's log off for the extras' OpenAI calls too, so a spoken
 * answer's text is never in the gateway's logs then. A KV error keeps the last value, or no override.
 */
export function collectLogFor(env: Pick<ExtrasEnv, "CONFIG">, opts: { now?: () => number } = {}): () => Promise<false | null> {
  const kv = env.CONFIG;
  if (!kv) return async () => null;
  let r = collectLogs.get(kv);
  if (!r) {
    const now = opts.now ?? Date.now;
    let cached: { at: number; v: false | null } | null = null;
    r = async () => {
      if (cached && now() - cached.at < HOSTED_SETTINGS.configMemoMs) return cached.v;
      try { cached = { at: now(), v: collectLogFrom(await kv.get(HOSTED_CONFIG_KEYS.aigCollectLog)) }; } catch { cached = { at: now(), v: cached?.v ?? null }; }
      return cached.v;
    };
    collectLogs.set(kv, r);
  }
  return r;
}

/** OpenAI for one of the extras' calls: through the gateway with weft-core's key, or the local stand-in when bound. */
async function openAiFor(env: ExtrasEnv, meta: AigMetadata): Promise<OpenAiTransport | null> {
  const standin = env.OPENAI_STANDIN;
  if (standin) return { baseURL: OPENAI_API_BASE, apiKey: null, fetch: (input, init) => standin.fetch(new Request(input, init)) };
  return openAiTransport(env as unknown as Record<string, unknown>, meta, { collectLog: await collectLogFor(env)() });
}

export function hostedDepsFromEnv(env: ExtrasEnv, ctx: ExecutionContextLike, log: ExtrasLog = consoleLog): HostedExtrasDeps {
  const flags = flagsFor(env);
  const counters = lobbyCounters(lobby(env));
  return {
    help: createHelpSearch({ search: env.HELP ?? null, counters, enabled: async () => (await flags()).help, onError: (e) => log({ evt: "extras.help", outcome: "search_failed", message: messageOf(e) }) }),
    ai: env.AI ?? null,
    neurons: neuronBudgetFromLedger(spend(env)),
    spend: spend(env),
    openaiFor: (meta) => openAiFor(env, meta),
    dictationEnabled: async () => (await flags()).dictation,
    speechEnabled: async () => (await flags()).speech,
    catalog: catalogFor(env.OPS),
    platform: () => memoizedPlatform(env.OPS as object, () => buildPlatformReadout({ lobby: () => lobby(env).extrasReadout(), spend: spend(env), ops: env.OPS, counters })),
    files: env.FILES,
    metrics: selectMetricsSink(env, { waitUntil: (p) => ctx.waitUntil(p), onError: (e) => log({ evt: "extras.metrics", outcome: "flush_failed", message: messageOf(e) }) }),
    gatewayFor: (meta) => gatewayOption(env as unknown as Record<string, unknown>, meta),
  };
}
