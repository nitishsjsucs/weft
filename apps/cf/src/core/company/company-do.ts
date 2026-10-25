// CompanyDO (design 3.1 to 3.4, 4.6, 5.3, 6.1 to 6.4): one world per SQLite Durable Object. "showcase" is the
// read-only world unleased visitors see, "slot-1..N" are leased worlds, "slot-smoke" is the deployed smoke's world
// (scripted provider only) and "conformance" is the deployed conformance scratch object.
//
// The object gates every request on the HMAC'd x-weft-ctx the front Worker sets (never on anything the client
// names), answers 409 LEASE_ENDED to a cookie generation older than the world's, refuses mutations on the showcase,
// keeps the visitor's last activity in memory for the Lobby, feeds commits to hibernatable WebSockets, runs agent
// jobs and scheduler ticks inside alarm invocations, flushes the after-commit outbox to Queues, and runs the reset and
// restore steps the Lobby and ReseedWorkflow drive. The Weft stack itself sits behind the EngineModule seam
// (engine.ts) and is imported lazily inside blockConcurrencyWhile, so an unprovisioned object never evaluates it.
import { DurableObject } from "cloudflare:workers";
import {
  HOSTED_SETTINGS, LIVE_PING, LIVE_PONG, MAX_FETCHES_PER_ALARM, MCP_AGENT_ASK_PER_KEY_DAY, QUEUES, queueFor, TRUST_HEADERS,
  DO_NAMES, WORLD_MODEL_SETTING, type DurableStorageLike, type HostedProviderId, type LiveMessage, type ModelSwitchBody, type WeftCtx, type WorkersAiBindingLike, type WorldMode,
} from "../../shared/contracts";
import { agentEnabled, CF4_CONFIG_KEYS, configNumber, envConfig } from "../../shared/config";
import { mcpKeyId, readCtx } from "../../shared/tokens";
import { sameSecret } from "../../shared/crypto";
import { stringEnv, type CoreEnv } from "../../shared/env";
import { hostedError, isMutation, json, nextUtcMidnight, plainError, readJson, utcDay } from "../../shared/http";
import { logError, logEvent } from "../../shared/log";
import { DO_PATHS, HEALTH_PATH, isModelAdmission, LEASE_HEADER, SIM_RESET_PATH } from "../../shared/routes";
import { configEnv, liveEnv } from "./company-do-env";
import { spendClient } from "../spend/client";
import { AlarmPlan, alarmRetryDelayMs, type AlarmPurpose } from "./alarms";
import { overLimit, RowsTally, SHOWCASE_TALLY_CADENCE, WORLD_BUDGET, type BudgetLimits, type BudgetTally } from "./budget";
import { loadEngine, type EngineModule, type OutboxRow, type RestoreTrigger, type WorldEngine } from "./engine";
import { recordFailedJob } from "../failed-jobs";
import { countFetchesIn, installCountedFetch, rawFetch } from "./fetch-scope";
import { durableRunHost, durableSchedulerHost, fetchCounter, type DurableRunHost, type DurableSchedulerHost } from "./hosts";
import { zeroUsage, type ResetOutcome, type RestoreBeginInput, type RestoreFinish, type RestoreVerify, type SlotHeartbeat, type UsageDelta, type WorldStamp } from "./rpc";
import { addLeaseKey, hasKvState, leaseKeys, modeOf, readStamp, writeStamp } from "./world-state";
import { leaseEnded, leaseExpiresAt } from "../lobby/policy";
import { COUNTERS, createRunCatalog, gatewayOption, neuronBudgetFromLedger, type D1Like, type HostedJob as ExtrasJob, type QueueLike, type R2BucketLike, type VectorizeLike } from "@weft/cf-extras";
import { flagsFor } from "../../extras/env";
import { STALE_GENERATION } from "../../extras/queues";
import type { ExportOutcome, HiddenWriteBack, SlotExtrasPort, SlotWorldInfo, WriteBackOutcome } from "../../extras/ports";

// Every global fetch an alarm invocation makes counts against its MAX_FETCHES_PER_ALARM (fetch-scope.ts).
installCountedFetch();

/** Job ids are unique across every world and generation for good (the D1 job ledger is keyed by id alone). */
const newGlobalJobId = (): string => `obx_${[...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;

/** Usage is pushed to the Lobby once any of these is reached (and the rest at each heartbeat). */
const PUSH_AT = { rowsWritten: 1_000, rowsRead: 100_000, requests: 500 } as const;
/** How long a clean check, a reset or a restore waits for mutations already in flight (an MCP agent_ask long-polls). */
export const QUIESCE_MS = 10_000;
/**
 * An outbox row whose send failed in this many flushes in a row, over at least OUTBOX_DEAD_AFTER_MS since the first of
 * them, is dead-lettered: recorded in D1 failed_jobs (and logged), then deleted, so it stops costing an alarm (a DO
 * request and a setAlarm row) every 5 minutes for good. With the retry's backoff alone (2 s doubling, at most 5
 * minutes) the 12th failed flush comes about 23 minutes after the first, but every commit that writes an outbox row
 * and every boot flush too, so 12 failures can come within seconds of a short Queue outage: the time since the first
 * failure is what makes it a row that cannot be sent. Both are kept in the object's storage, so an eviction between
 * two retries starts neither again.
 */
export const OUTBOX_DEAD_AFTER = 12;
/** How long an outbox row must have kept failing (from its first failed flush) before it is dead-lettered. */
export const OUTBOX_DEAD_AFTER_MS = 20 * 60_000;
/** One outbox row's failed flushes in a row, and when the first of them was (wall ms). */
interface OutboxAttempts { n: number; first: number }
const RESTORE_KEY = "weft.restore";
/** The world's rows budget tally (budget.ts): one row, written cheaply. */
const BUDGET_KEY = "weft.budget";
/** Failed flushes in a row per outbox row id (OUTBOX_DEAD_AFTER), kept while any row has one. */
const OUTBOX_ATTEMPTS_KEY = "weft.outbox_attempts";
const SNAPSHOT_KEY = "weft.snapshot";

interface RestoreProgress { slot: string; gen: number; mode: WorldMode; next: number; rowsWritten: number; triggers: RestoreTrigger[] }
interface RestoreDone { slot: string; gen: number; rowsWritten: number }
const RESTORE_DONE_KEY = "weft.restore_done";

/** POST /v1/agent/runs/:id/cancel (apps/api/src/routes/agent.ts). */
const CANCEL_RUN_PATH = /^\/v1\/agent\/runs\/([^/]+)\/cancel$/;

/** Two stamps name the same world when slot, generation and mode match (the visitor can change within one, at a
 * lease start or end, without a new engine). */
const sameWorld = (a: WorldStamp | null, b: WorldStamp | null): boolean =>
  !!a && !!b && a.slot === b.slot && a.gen === b.gen && a.mode === b.mode;

/** An outbox row whose body is a job (a row that is not is dropped as poison). */
type SendableRow = OutboxRow & { job: NonNullable<OutboxRow["job"]> };

const leaseEndedError = () => hostedError("LEASE_ENDED", "This workspace has ended", { headers: { [LEASE_HEADER]: "ended" } });

/** The MCP key a request carries (Bearer, or x-api-key), or "" (the front reads it the same way). */
const mcpKeyOf = (request: Request): string =>
  /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1] ?? request.headers.get("x-api-key") ?? "";

export class CompanyDO extends DurableObject<CoreEnv> {
  private stamp: WorldStamp | null = null;
  private engine: WorldEngine | null = null;
  /** The world `engine` was booted for (slot, generation, mode); an engine serves only while it is the stamp's. */
  private engineFor: WorldStamp | null = null;
  private module: EngineModule | null = null;
  private bootError: string | null = null;
  private unsubscribe: (() => void) | null = null;
  /** The boot in progress or done (startEngine); null before one and after a failed one or stopEngine. */
  private starting: Promise<void> | null = null;
  /** The world `starting` boots: a boot is shared only by callers that want that same world (sameWorld). */
  private startingFor: WorldStamp | null = null;
  private config = new Map<string, string | null>();
  private lastActivity: number | null = null;
  private usage: UsageDelta = zeroUsage();
  private flushing = false;
  private flushAgain = false;
  private readonly alarms: AlarmPlan;
  /** Alarm invocations in a row whose work threw (the retry backs off with it; one that succeeds resets it). */
  private alarmFailures = 0;
  /** Outbox flushes in a row that left a row unsent (the outbox retry backs off with it; a clean flush resets it). */
  private outboxFailures = 0;
  /** Per outbox row, the flushes in a row whose send of it failed and when the first was: read from storage once per
   * instance, then kept. */
  private outboxAttempts: Map<string, OutboxAttempts> | null = null;
  private readonly counter = fetchCounter(MAX_FETCHES_PER_ALARM);
  private runHost: DurableRunHost;
  private scheduler: DurableSchedulerHost;
  /** Mutations past the gate and not yet answered, and the resets waiting for them (see quiesce). */
  private inflight = 0;
  private quiescing = 0;
  private idleWaiters: (() => void)[] = [];
  /** Steps that stop the world and start the next one (a new generation's stamp, a reset, a restore) running now:
   * meanwhile only they boot the world (mayBoot). */
  private rebuilding = 0;
  /** The rows this world's generation (a leased slot) or UTC day (the showcase) read and wrote (budget.ts). */
  private readonly tally: RowsTally;
  /** The tally key and limit last logged as reached (one log line per world and limit, not one per refusal). */
  private limitLogged: string | null = null;

  constructor(ctx: DurableObjectState, env: CoreEnv) {
    super(ctx, env);
    this.alarms = new AlarmPlan({ setAlarm: (t) => ctx.storage.setAlarm(t), getAlarm: () => ctx.storage.getAlarm() });
    this.runHost = this.newRunHost();
    this.scheduler = this.newScheduler();
    this.tally = new RowsTally({
      get: () => ctx.storage.kv.get<BudgetTally>(BUDGET_KEY) ?? null,
      put: (t) => ctx.storage.kv.put(BUDGET_KEY, t),
    });
    // The tab's keepalive: answered by the runtime without waking a hibernated object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(LIVE_PING, LIVE_PONG));
    void ctx.blockConcurrencyWhile(() => this.boot());
  }

  /** The object's own name (idFromName), where the runtime reports it: an RPC naming another world is refused. */
  private assertName(slot: string): void {
    const name = (this.ctx.id as { name?: string }).name;
    if (name && name !== slot) throw new Error(`this object is ${name}, not ${slot}`);
  }

  private get storage(): DurableStorageLike {
    return this.ctx.storage as unknown as DurableStorageLike;
  }

  private newRunHost(): DurableRunHost {
    return durableRunHost({
      arm: () => this.alarms.arm("runs"), counter: this.counter,
      onArmError: (e) => logError("alarm.arm", e, { slot: this.stamp?.slot, gen: this.stamp?.gen }),
    });
  }
  private newScheduler(): DurableSchedulerHost {
    return durableSchedulerHost({ arm: (at) => this.alarms.arm("tick", at), cancel: () => this.alarms.cancel("tick") });
  }

  /** Cold start: read the stamp with plain SQL, then boot the world if there is one (a cold start is a process restart). */
  private async boot(): Promise<void> {
    if (this.ctx.storage.kv.get<RestoreProgress>(RESTORE_KEY)) return;   // mid-restore: ReseedWorkflow drives it
    this.stamp = readStamp(this.ctx.storage.sql);
    if (!this.stamp) return;
    await this.startEngine();
  }

  /**
   * Boots the world once: the cold boot, the alarm, the extras RPCs and the reset and restore steps can all ask at
   * the same time (this.engine is set only after several awaits), so concurrent callers share one boot, as long as it
   * boots the world they want: a boot started for an earlier stamp (another generation) is never shared, so a reset
   * that stamped the next generation boots that one. A boot that failed, or stopEngine, lets the next call boot again.
   */
  private startEngine(): Promise<void> {
    if (!this.starting || !sameWorld(this.startingFor, this.stamp)) {
      const p: Promise<void> = this.bootEngine().then(() => {
        if (!this.engine && this.starting === p) { this.starting = null; this.startingFor = null; }
      });
      this.starting = p;
      this.startingFor = this.stamp;
    }
    return this.starting;
  }

  /**
   * Whether a caller that is not the reset or restore itself (the alarm, an extras RPC, the seed index) may boot the
   * world now: never while a reset, a restore or a new generation's stamp is stopping the world and starting the next
   * one, since a boot then would bring up the world being replaced (the previous visitor's, at the old generation).
   */
  private mayBoot(): boolean {
    return !!this.stamp && this.quiescing === 0 && this.rebuilding === 0 && !this.ctx.storage.kv.get(RESTORE_KEY);
  }

  /** Runs a step that stops the world and starts the next one; while it runs, mayBoot is false. */
  private async rebuild<T>(fn: () => Promise<T>): Promise<T> {
    this.rebuilding += 1;
    try {
      return await fn();
    } finally {
      this.rebuilding -= 1;
    }
  }

  private async bootEngine(): Promise<void> {
    if (!this.stamp) return;
    const stamp = this.stamp;
    // The hosts belong to this boot's engine; they become the object's only if the engine is kept.
    const runHost = this.newRunHost();
    const scheduler = this.newScheduler();
    let engine: WorldEngine | null = null;
    let installed = false;
    try {
      this.module = await loadEngine();
      this.config = await envConfig(this.env);
      const base = stringEnv(this.env);
      engine = await this.module.boot({
        storage: this.storage,
        env: liveEnv(base, () => configEnv(this.config, stamp.mode)),
        world: { slot: stamp.slot, gen: stamp.gen, mode: stamp.mode },
        spend: spendClient({
          stub: () => this.env.SPEND.get(this.env.SPEND.idFromName(DO_NAMES.spend)),
          world: () => `${this.stamp?.slot ?? stamp.slot}:gen-${this.stamp?.gen ?? stamp.gen}`,
          charge: () => ({ visitor: this.stamp?.visitor ?? null, ipHash: this.stamp?.ipHash ?? null }),
          guard: () => this.engine?.guard ?? null,
        }),
        runHost,
        schedulerHost: scheduler,
        onOutbox: () => queueMicrotask(() => void this.flushOutbox()),
        readOnly: stamp.mode === "showcase",
        fetch: this.counter.wrap(rawFetch),
        ai: (this.env.AI as unknown as WorkersAiBindingLike | undefined) ?? null,
        extras: {
          ai: (this.env.AI as unknown as WorkersAiBindingLike | undefined) ?? null,
          vectors: (this.env.MEMVEC as unknown as VectorizeLike | undefined) ?? null,
          files: (this.env.FILES as unknown as R2BucketLike | undefined) ?? null,
          render: (this.env.RENDER as unknown as QueueLike<ExtrasJob> | undefined) ?? null,
          flags: flagsFor(this.env as never),
          neurons: neuronBudgetFromLedger(this.env.SPEND.get(this.env.SPEND.idFromName(DO_NAMES.spend)) as never),
          gateway: (meta) => gatewayOption(this.env as unknown as Record<string, unknown>, meta),
          snapshot: () => this.ctx.storage.kv.get<string>(SNAPSHOT_KEY) ?? "none",
        },
        admitRun: () => this.admitWorldRun(),
        mcpAskAllowed: async (apiKey) => {
          const keyId = await mcpKeyId(apiKey);
          // A cross-object call inside a transaction would hold the slot's input gate (IO_IN_TX, design 4.2).
          this.engine?.guard.assertNotInTx("LobbyDO.take");
          const r = await this.lobby().take({ key: `mcp_ask:${keyId}`, limit: MCP_AGENT_ASK_PER_KEY_DAY });
          return r.ok;
        },
      });
      // The world this boot brought up must still be the object's: a reset or restore may have stamped another
      // generation while it booted. Then it is the previous world, and it is closed, never served.
      if (!sameWorld(this.stamp, stamp) || this.engine) {
        logEvent("world.boot", { slot: stamp.slot, gen: stamp.gen, outcome: "stale" });
        const stale = engine;
        engine = null;
        await stale.close().catch((e: unknown) => logError("world.close", e, { slot: stamp.slot, gen: stamp.gen }));
        return;
      }
      this.engine = engine;
      installed = true;
      this.engineFor = stamp;
      this.runHost = runHost;
      this.scheduler = scheduler;
      this.bootError = null;
      // What the boot itself read and wrote counts too (design 4.4: a cold start on a restored snapshot writes 0 rows).
      this.account(engine.meter.totals(), stamp);
      for (const k of leaseKeys(this.ctx.storage.sql)) engine.addSecret(k);
      this.unsubscribe = engine.meter.onCommit((c) => this.broadcast({ type: "commit", seq: c.seq, tables: c.tables }));
      logEvent("world.boot", { slot: stamp.slot, gen: stamp.gen, outcome: "ok" });
      await this.flushOutbox();
    } catch (e) {
      logError("world.boot", e, { slot: stamp.slot, gen: stamp.gen });
      // An engine this boot brought up is closed, so its fence shuts and its scheduler stops: nothing serves it now.
      // One that stopEngine took over meanwhile (this.engine is no longer it) is closed there instead.
      const own = engine !== null && (!installed || this.engine === engine);
      if (engine && this.engine === engine) {
        this.engine = null;
        this.engineFor = null;
        this.unsubscribe?.();
        this.unsubscribe = null;
        this.alarms.cancel("runs");
        this.alarms.cancel("tick");
      }
      if (own) await engine!.close().catch((err: unknown) => logError("world.close", err, { slot: stamp.slot, gen: stamp.gen }));
      // A failed boot of a world that is no longer the object's leaves the current one alone.
      if (!sameWorld(this.stamp, stamp)) return;
      this.bootError = e instanceof Error ? e.message : String(e);
    }
  }

  private async stopEngine(): Promise<void> {
    // A boot in progress finishes first, so the world it brings up is the one closed here. A boot that started while
    // this one waited is for a newer stamp (startEngine shares a boot only for the same world): it is left alone.
    const waited = this.starting;
    if (waited) await waited;
    if (this.starting === waited) { this.starting = null; this.startingFor = null; }
    const engine = this.engine;
    this.engine = null;
    this.engineFor = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.alarms.cancel("runs");
    this.alarms.cancel("tick");
    if (!engine) return;
    try {
      await engine.close();
    } catch (e) {
      logError("world.close", e, { slot: this.stamp?.slot });
    }
  }

  // Requests ---------------------------------------------------------------------------------------------------

  override async fetch(request: Request): Promise<Response> {
    this.usage.requests += 1;
    const url = new URL(request.url);
    const checked = await readCtx(this.env.WEFT_CTX_SECRET ?? "", request.headers.get(TRUST_HEADERS.ctx));
    if (!checked.ok) return hostedError("SESSION_INVALID", "This request did not come through Weft's front door");
    const c = checked.claims;
    let stamp = this.stamp;
    if (!stamp || !this.engine || !sameWorld(this.engineFor, stamp)) return this.notReady();
    let refused = this.gate(c, stamp, request.method, url.pathname);
    if (refused) return refused;
    // An MCP key works only while its lease lasts by the lease's own times, not only until the Lobby releases it (a
    // sweep can be 15 minutes later). The check can ask the Lobby, and a lease end or a reset can run meanwhile, so
    // the stamp as it is now is gated again, and nothing awaits from there until the request is counted. A key this
    // generation never minted is refused first, from the slot's own stored keys: a forged wk_mcp_<slot>_<gen>_... key
    // on an idle leased slot never reaches the Lobby (each such call would be a Lobby request and its rows).
    if (url.pathname === DO_PATHS.mcp && stamp.mode === "slot") {
      if (!this.mcpKeyMinted(request)) return plainError(401, "Unauthorized", "MCP_KEY_INVALID", "This MCP key is not one this workspace minted");
      if (!(await this.mcpLeaseOpen(stamp))) return leaseEndedError();
      stamp = this.stamp;
      if (!stamp || !this.engine || !sameWorld(this.engineFor, stamp)) return this.notReady();
      refused = this.gate(c, stamp, request.method, url.pathname);
      if (refused) return refused;
    }
    // A mutation is counted from here (no await since the gate) until it is answered, so a clean check or a reset
    // sees every row it writes; while one of those runs, new mutations wait outside.
    const counted = isMutation(request.method);
    if (counted && this.quiescing) return plainError(503, "NotImplemented", "WORLD_REBUILDING", "This workspace is being reset; try again in a moment");
    if (counted) this.inflight += 1;
    if (c.visitor && c.visitor === stamp.visitor) this.lastActivity = Date.now();

    try {
      this.config = await envConfig(this.env);
      const limited = this.budgetRefusal(stamp, request.method);
      if (limited) return limited;
      if (url.pathname === DO_PATHS.live) return this.acceptLive(request, stamp);
      if (url.pathname === DO_PATHS.mcp) return await this.serveMcp(request);
      if (url.pathname === DO_PATHS.model) return await this.switchModel(request, stamp);
      if (url.pathname === DO_PATHS.mcpKey) return await this.mintKey(request, stamp);
      if (url.pathname.startsWith(`${DO_PATHS.pdf}/`)) return await this.servePdf(request, c);
      if (url.pathname === SIM_RESET_PATH) return hostedError("HOSTED_RESET_PROFILE", "Hosted resets go through the lobby (POST /api/v1/sim/reset)");
      if (isModelAdmission(request.method, url.pathname) && c.visitor) {
        const rl = await this.env.RL_RUN.limit({ key: `run:${c.visitor}` });
        if (!rl.success) return hostedError("RATE_LIMITED", "Too many agent runs in a minute; try again shortly", { retryAfterS: 60 });
      }
      return await this.serveApp(request, url, stamp);
    } finally {
      if (counted) this.leave();
      this.budgetEvent();
      this.runHost.poke();
      this.scheduler.poke();
      this.maybePushUsage();
    }
  }

  /**
   * The gates for a run the world starts on its own for a visitor's request (the cursor assistant's handoff to a
   * chat run, and a narrated task's next segment after a person decided its cards, RunAdmission kind task_continue):
   * the rows budget, the kill switch (agent.enabled=false refuses AGENT_PAUSED, as the door does for a model-calling
   * route; a decision or the boot rescan never passes the door, and a task's run row pins the provider it started on),
   * and RL_RUN under the lease visitor's key, the one POST /v1/agent/runs takes at the door (a showcase, which has no
   * lease visitor, shares one key per slot). Fails closed: the assist run then ends with its own answer, and a task
   * stays waiting with the reason in code words.
   */
  private async admitWorldRun(): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
    const stamp = this.stamp;
    if (!stamp) return { ok: false, code: "WORLD_NOT_READY", message: "This workspace is not ready" };
    if (this.budgetRefusal(stamp, "POST")) return { ok: false, code: stamp.mode === "showcase" ? "SHOWCASE_LIMIT" : "DEMO_LIMIT", message: "This workspace has used today's activity limit" };
    // A cross-object call inside a transaction would hold the slot's input gate (IO_IN_TX, design 4.2).
    this.engine?.guard.assertNotInTx("RL_RUN.limit");
    this.config = await envConfig(this.env);
    if (!agentEnabled(this.config)) return { ok: false, code: "AGENT_PAUSED", message: "The agent is paused right now" };
    try {
      const rl = await this.env.RL_RUN.limit({ key: stamp.visitor ? `run:${stamp.visitor}` : `run:slot:${stamp.slot}` });
      return rl.success ? { ok: true } : { ok: false, code: "RATE_LIMITED", message: "Too many agent runs in a minute" };
    } catch {
      return { ok: false, code: "RATE_LIMITED", message: "The run limit could not be checked" };
    }
  }

  private notReady(): Response {
    const restoring = !!this.ctx.storage.kv.get(RESTORE_KEY);
    return plainError(503, "NotImplemented", restoring ? "WORLD_REBUILDING" : "WORLD_NOT_READY",
      restoring ? "This workspace is being rebuilt; try again in a minute" : this.bootError ? "This workspace failed to start" : "This workspace is not provisioned yet");
  }

  private lobby() {
    return this.env.LOBBY.get(this.env.LOBBY.idFromName(DO_NAMES.lobby));
  }

  /** Whether the request carries an MCP key this generation minted (the lease's keys in kv_state, design 4.1). The
   * engine's own MCP handler checks the key's hash again; this only keeps unknown keys away from the Lobby. */
  private mcpKeyMinted(request: Request): boolean {
    const key = mcpKeyOf(request);
    if (!key) return false;
    let found = false;
    for (const k of leaseKeys(this.ctx.storage.sql)) found = sameSecret(k, key) || found;
    return found;
  }

  /**
   * Whether the stamped lease still lasts for MCP (design 6.3: the key stops when its lease ends). The total expiry
   * comes from the stamp's start; the idle expiry from this object's own last activity of the lease's visitor. An
   * instance that has seen none since it started (a restart) asks the Lobby, which holds the lease's last-seen time,
   * once: its answer becomes this instance's last activity. Fails closed when the Lobby cannot answer.
   */
  private async mcpLeaseOpen(stamp: WorldStamp, now = Date.now()): Promise<boolean> {
    if (!stamp.visitor) return false;
    const startedAt = stamp.leaseStartedAt;
    if (startedAt !== null) {
      if (this.lastActivity !== null) return leaseEnded({ startedAt, lastSeen: this.lastActivity }, now) === null;
      if (leaseEnded({ startedAt, lastSeen: now }, now) === "total") return false;
    }
    try {
      this.engine?.guard.assertNotInTx("LobbyDO.status");
      const st = await this.lobby().status({ visitor: stamp.visitor, slot: stamp.slot, gen: stamp.gen, now });
      if (!st.lease || st.lease.gen !== stamp.gen) return false;
      const lastSeen = Date.parse(st.lease.idleExpiresAt) - HOSTED_SETTINGS.leaseIdleMinutes * 60_000;
      if (startedAt !== null && this.lastActivity === null && this.stamp === stamp) this.lastActivity = Math.min(now, lastSeen);
      return true;
    } catch (e) {
      logError("mcp.lease", e, { slot: stamp.slot, gen: stamp.gen });
      return false;
    }
  }

  private leave(): void {
    this.inflight -= 1;
    if (this.inflight <= 0) {
      this.inflight = 0;
      for (const w of this.idleWaiters.splice(0)) w();
    }
  }

  /**
   * Runs a clean check, a reset or a restore once the mutations already past the gate are answered (at most
   * QUIESCE_MS), refusing new ones meanwhile (503 WORLD_REBUILDING), so a write that was in flight when a lease
   * ended is either seen by the clean check and reset, or refused; it never lands in the next generation.
   */
  private async quiesce<T>(fn: () => Promise<T>): Promise<T> {
    this.quiescing += 1;
    try {
      if (this.inflight > 0) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, QUIESCE_MS);
          this.idleWaiters.push(() => { clearTimeout(timer); resolve(); });
        });
      }
      return await fn();
    } finally {
      this.quiescing -= 1;
    }
  }

  /** The DO's own gate (the front checks the same things first; design 6.1 and 6.4). */
  private gate(c: WeftCtx, stamp: WorldStamp, method: string, path: string): Response | null {
    const ended = leaseEndedError;
    if (c.slot !== stamp.slot) return ended();
    switch (stamp.mode) {
      case "showcase":
        if (isMutation(method) && path !== DO_PATHS.mcp) return hostedError("WORLD_READ_ONLY", "The shared workspace is read-only; open your own workspace to make changes");
        if (path === DO_PATHS.mcp || path === DO_PATHS.live) return hostedError("LEASE_REQUIRED", "Open your own workspace first");
        return null;
      case "slot":
        if (c.gen !== stamp.gen) return ended();
        // MCP keys carry no visitor: the generation, the key hash and a live lease gate them. endLease clears the
        // stamp's visitor, so a key stops working the moment its lease ends, even while the world is not yet reset;
        // fetch also checks the lease's own expiry first (mcpLeaseOpen), since the Lobby ends it only at a sweep.
        if (path === DO_PATHS.mcp) return stamp.visitor ? null : ended();
        if (!c.visitor || c.visitor !== stamp.visitor) return ended();
        return null;
      case "smoke":
        return c.smoke ? null : hostedError("LEASE_REQUIRED", "slot-smoke serves the deployed smoke only");
      case "conformance":
        return plainError(403, "Forbidden", "CONFORMANCE_ONLY", "The conformance object answers the admin route only");
    }
  }

  private async serveApp(request: Request, url: URL, stamp: WorldStamp): Promise<Response> {
    const engine = this.engine!;
    const headers = new Headers(request.headers);
    headers.delete(TRUST_HEADERS.ctx);
    headers.delete(TRUST_HEADERS.smoke);
    const inner = new Request(request.url, { method: request.method, headers, body: request.body, redirect: "manual", ...(request.body ? { duplex: "half" } : {}) } as RequestInit);
    const { value: res, usage } = await engine.meter.measure(() => engine.fetch(inner));
    this.account(usage);
    // A run cancelled directly ends here, not in an alarm drain: it goes to the run catalog too (the row is read only
    // once the run is terminal, so a running run that stops later is recorded by the drain that ends it).
    const cancelled = request.method === "POST" && res.ok ? CANCEL_RUN_PATH.exec(url.pathname)?.[1] : undefined;
    if (cancelled) this.recordRuns([decodeURIComponent(cancelled)]);
    if (url.pathname === HEALTH_PATH && res.ok && (res.headers.get("content-type") ?? "").includes("json")) {
      const body = (await res.json()) as Record<string, unknown>;
      const key = this.tallyKey(stamp);
      const t = key ? this.tally.read(key) : null;
      const budget = t ? { rowsWritten: t.rowsWritten, rowsRead: t.rowsRead, events: t.events, limits: this.budgetLimits(stamp) } : undefined;
      return json({ ...body, runtime: "cloudflare", world: { slot: stamp.slot, gen: stamp.gen, mode: stamp.mode }, ...(budget ? { budget } : {}) }, { status: res.status });
    }
    return res;
  }

  private acceptLive(request: Request, stamp: WorldStamp): Response {
    if ((request.headers.get("upgrade") ?? "").toLowerCase() !== "websocket") return plainError(426, "ValidationError", "UPGRADE_REQUIRED", "Expected a WebSocket upgrade");
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], [`g${stamp.gen}`]);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  private broadcast(msg: LiveMessage, tag?: string): void {
    const text = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets(tag)) {
      try { ws.send(text); } catch { /* closing */ }
    }
  }

  private closeSockets(msg: LiveMessage, keepGen: number | null): void {
    for (const ws of this.ctx.getWebSockets()) {
      if (keepGen !== null && this.ctx.getTags(ws).includes(`g${keepGen}`)) continue;
      try { ws.send(JSON.stringify(msg)); ws.close(4001, msg.type === "lease" ? `lease ${msg.state}` : "closing"); } catch { /* gone */ }
    }
  }

  override async webSocketMessage(): Promise<void> {
    // The client sends nothing (pings use the auto-response); anything else is ignored.
  }

  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try { ws.close(code === 1005 ? 1000 : code, "closed"); } catch { /* already closed */ }
  }

  private async serveMcp(request: Request): Promise<Response> {
    if (!mcpKeyOf(request)) return plainError(401, "Unauthorized", "MCP_KEY_REQUIRED", "An MCP key is required");
    const engine = this.engine!;
    const { value: res, usage } = await engine.meter.measure(() => engine.mcp(request));
    this.account(usage);
    return res;
  }

  private async switchModel(request: Request, stamp: WorldStamp): Promise<Response> {
    if (request.method !== "PUT") return plainError(405, "ValidationError", "METHOD", "PUT a ModelSwitchBody");
    if (stamp.mode === "showcase") return hostedError("WORLD_READ_ONLY", "The shared workspace is read-only");
    const body = await readJson<ModelSwitchBody>(request);
    const allowed: (HostedProviderId | null)[] = ["openai", "workers_ai", "scripted", null];
    if (!body || !allowed.includes(body.provider ?? null)) return plainError(400, "ValidationError", "PROVIDER", "provider is openai, workers_ai, scripted or null");
    await this.engine!.setWorldProvider({ provider: body.provider ?? null, principalId: request.headers.get("x-weft-principal") });
    return json({ ok: true, provider: body.provider ?? null });
  }

  private async mintKey(request: Request, stamp: WorldStamp): Promise<Response> {
    if (request.method !== "POST") return plainError(405, "ValidationError", "METHOD", "POST to mint the lease's MCP key");
    if (stamp.mode !== "slot") return hostedError("LEASE_REQUIRED", "MCP keys belong to your own workspace");
    const origin = (this.env.WEFT_PUBLIC_ORIGIN ?? "").replace(/\/$/, "");
    // The key lives as long as its lease: the lease's own total expiry, not the minute it was minted plus a lease.
    const startedAt = stamp.leaseStartedAt ?? Date.now();
    const minted = await this.engine!.mintMcpKey({
      slot: stamp.slot, gen: stamp.gen, principalId: request.headers.get("x-weft-principal"), publicUrl: `${origin}/mcp`,
      expiresAt: new Date(leaseExpiresAt({ startedAt, lastSeen: startedAt })).toISOString(),
    });
    this.ctx.storage.transactionSync(() => addLeaseKey(this.ctx.storage.sql, minted.key));
    this.engine!.addSecret(minted.key);
    return json(minted, { status: 201 });
  }

  /** GET /_hosted/pdf/<kind>/<id> (design 6.3, cf6-extras): a cached PDF at once, else one render job and 202. */
  private async servePdf(request: Request, c: WeftCtx): Promise<Response> {
    if (request.method !== "GET") return plainError(405, "ValidationError", "METHOD", "GET a PDF");
    const engine = this.engine!;
    if (!engine.pdf) return plainError(503, "NotImplemented", "PDF_DISABLED", "PDF rendering is off on this deployment");
    const lobby = this.lobby();
    const { value: res, usage } = await engine.meter.measure(() => engine.pdf!(request, {
      ctx: { human: c.human, smoke: c.smoke },
      browserMsUsed: () => {
        engine.guard.assertNotInTx("LobbyDO.extrasCounterPeek");
        return lobby.extrasCounterPeek(COUNTERS.browserMs);
      },
      newJobId: newGlobalJobId,
    }));
    this.account(usage);
    return res;
  }

  // Extras (cf6-extras, apps/cf/src/extras/ports.ts SlotExtrasPort): the queue consumers' way back into this world.
  // Each runs outside any transaction; the write-back goes through the executor's own system path. ---------------

  /**
   * The running world's extras port. While a reset, a restore or a new generation's stamp is replacing the world it
   * is refused with WORLD_NOT_READY (the queue consumer retries with backoff) and boots nothing: a boot then would
   * bring up the world being replaced and answer for it.
   */
  private async slotExtras(): Promise<{ port: SlotExtrasPort; engine: WorldEngine }> {
    const rebuilding = () => new Error("WORLD_NOT_READY: this workspace is being reset");
    if (this.quiescing || this.rebuilding) throw rebuilding();
    if (!this.engine && this.mayBoot()) {
      await this.startEngine();
      // A reset may have begun while the world booted.
      if (this.quiescing || this.rebuilding) throw rebuilding();
    }
    const engine = sameWorld(this.engineFor, this.stamp) ? this.engine : null;
    const port = engine?.extras;
    if (!engine || !port) throw new Error(this.bootError ? "WORLD_NOT_READY: this workspace failed to start" : "WORLD_NOT_READY: this workspace is not running");
    return { port, engine };
  }
  /** A job's generation must be the world's: a late job of the previous visitor's generation writes nothing here. */
  private staleGen(gen: number): string | null {
    return this.stamp && this.stamp.gen === gen ? null : `a job of generation ${gen} for ${this.stamp ? `generation ${this.stamp.gen}` : "a world being rebuilt"}`;
  }
  async extrasWorld(): Promise<SlotWorldInfo> { return (await this.slotExtras()).port.extrasWorld(); }
  async extrasBlob(storagePath: string): Promise<Uint8Array | null> { return (await this.slotExtras()).port.extrasBlob(storagePath); }
  async extrasWriteBack(w: HiddenWriteBack, gen: number): Promise<WriteBackOutcome> {
    const { port, engine } = await this.slotExtras();
    const stale = this.staleGen(gen);
    if (stale) return { ok: false, code: STALE_GENERATION, message: stale, retryable: false };
    // Counted like a mutation: a reset or a clean check waits for it, and none starts while one is refused above.
    this.inflight += 1;
    try {
      const { value, usage } = await engine.meter.measure(() => port.extrasWriteBack(w, gen));
      this.account(usage);
      return value;
    } finally {
      this.leave();
    }
  }
  async extrasMemoryText(path: string, commit: string): Promise<string | null> { return (await this.slotExtras()).port.extrasMemoryText(path, commit); }
  async extrasExport(what: "memory" | "world", gen: number): Promise<ExportOutcome> {
    const { port } = await this.slotExtras();
    // The write-back's own outcome: an error thrown across the RPC would reach the queue as a plain Error and retry.
    const stale = this.staleGen(gen);
    if (stale) return { ok: false, code: STALE_GENERATION, message: stale, retryable: false };
    return port.extrasExport(what, gen);
  }

  /** Run outcomes for the model comparison page (design 5.2): numbers only, recorded outside any transaction. */
  private recordRuns(runIds: readonly string[]): void {
    const engine = this.engine;
    const ops = this.env.OPS as unknown as D1Like | undefined;
    if (!engine?.catalogRow || !ops || !runIds.length) return;
    const catalog = createRunCatalog(ops);
    this.ctx.waitUntil((async () => {
      for (const id of new Set(runIds)) {
        try {
          const row = await engine.catalogRow!(id);
          if (row) await catalog.record(row);
        } catch (e) {
          logError("catalog.record", e, { slot: this.stamp?.slot });
        }
      }
    })());
  }

  // Outbox -----------------------------------------------------------------------------------------------------

  /**
   * After the outer commit: send each outbox row to its queue, then delete it (design 3.4). At least once. Each read
   * and each delete runs under the world's write lock, which every executor transaction holds, so no row of a
   * transaction that is still open (in this request or another) is read, and none that later rolls back is sent.
   * The Queue send itself is I/O, outside the lock and outside any transaction. A row whose send fails is tried once
   * per flush and skipped, so it never holds back the rows behind it; it stays for the retry, which backs off with
   * the flushes in a row that left a row unsent (alarmRetryDelayMs: 2 s doubling, at most 5 minutes). A row whose
   * send failed in OUTBOX_DEAD_AFTER flushes in a row over at least OUTBOX_DEAD_AFTER_MS (both counted in storage, so
   * across evictions) is dead-lettered.
   */
  async flushOutbox(): Promise<number> {
    const engine = this.engine;
    if (!engine || !hasKvState(this.ctx.storage.sql)) return 0;
    if (this.flushing) {
      // Rows committed while a flush runs: it reads again before it ends.
      this.flushAgain = true;
      return 0;
    }
    this.flushing = true;
    let sent = 0;
    const unsent = new Map<string, { row: SendableRow; error: unknown }>();
    let readError: unknown = null;
    let readAll = false;
    const attempts = this.attemptsOf();
    const before = JSON.stringify([...attempts]);
    try {
      for (let round = 0; round < 50; round++) {
        this.flushAgain = false;
        const rows = (await engine.outboxPending()).filter((r) => !unsent.has(r.id));
        if (!rows.length) {
          if (this.flushAgain) continue;
          readAll = true;
          break;
        }
        for (const row of rows) {
          if (row.job === null) {
            logEvent("outbox.poison", { slot: this.stamp?.slot, outcome: row.kind });
            await engine.outboxAck(row.id);
            continue;
          }
          try {
            engine.guard.assertNotInTx("Queue.send");
            await (queueFor(row.job.kind) === QUEUES.render ? this.env.RENDER : this.env.JOBS).send(row.job, { contentType: "json" });
          } catch (e) {
            unsent.set(row.id, { row: row as SendableRow, error: e });
            continue;
          }
          await engine.outboxAck(row.id);
          sent += 1;
          attempts.delete(row.id);
        }
      }
      // Each row left unsent failed one more flush in a row; one that reached OUTBOX_DEAD_AFTER failures over
      // OUTBOX_DEAD_AFTER_MS is dead-lettered, so it no longer keeps the retry alarm going. Once the flush has read
      // every pending row, a row it no longer finds (sent, dead-lettered, or gone with a reset) is forgotten.
      const now = Date.now();
      for (const [id, u] of unsent) {
        const prev = attempts.get(id);
        const a: OutboxAttempts = { n: (prev?.n ?? 0) + 1, first: prev?.first ?? now };
        attempts.set(id, a);
        if (a.n < OUTBOX_DEAD_AFTER || now - a.first < OUTBOX_DEAD_AFTER_MS) continue;
        await this.deadLetterOutbox(engine, u.row, a.n, u.error);
        attempts.delete(id);
        unsent.delete(id);
      }
      if (readAll) for (const id of [...attempts.keys()]) if (!unsent.has(id)) attempts.delete(id);
    } catch (e) {
      // Reading or deleting failed: the rows left are sent by the retry.
      readError = e;
    } finally {
      this.flushing = false;
      if (JSON.stringify([...attempts]) !== before) this.saveAttempts(attempts);
    }
    if (readError === null && unsent.size === 0) {
      this.outboxFailures = 0;
      this.alarms.cancel("outbox");
      return sent;
    }
    const retryMs = alarmRetryDelayMs(this.outboxFailures);
    this.outboxFailures += 1;
    const error = readError ?? [...unsent.values()][0]?.error;
    logError("outbox.flush", error, { slot: this.stamp?.slot, unsent: unsent.size, sent, retryMs, failures: this.outboxFailures });
    try {
      await this.alarms.arm("outbox", Date.now() + retryMs);
    } catch (e) {
      logError("alarm.arm", e, { slot: this.stamp?.slot });
    }
    return sent;
  }

  /** The failed flushes per outbox row, from the object's storage on first use. A count saved by an earlier build
   * (a bare number, with no first failure) starts its time now, so it is never dead-lettered sooner than before. */
  private attemptsOf(): Map<string, OutboxAttempts> {
    if (!this.outboxAttempts) {
      const saved = this.ctx.storage.kv.get<Record<string, unknown>>(OUTBOX_ATTEMPTS_KEY) ?? {};
      const now = Date.now();
      const m = new Map<string, OutboxAttempts>();
      for (const [id, v] of Object.entries(saved)) {
        if (typeof v === "number") m.set(id, { n: v, first: now });
        else if (v && typeof (v as OutboxAttempts).n === "number" && typeof (v as OutboxAttempts).first === "number") m.set(id, { n: (v as OutboxAttempts).n, first: (v as OutboxAttempts).first });
      }
      this.outboxAttempts = m;
    }
    return this.outboxAttempts;
  }
  private saveAttempts(m: Map<string, OutboxAttempts>): void {
    // The flush runs from a microtask nobody awaits: a storage error here is logged, never left unhandled.
    try {
      if (m.size) this.ctx.storage.kv.put(OUTBOX_ATTEMPTS_KEY, Object.fromEntries(m));
      else this.ctx.storage.kv.delete(OUTBOX_ATTEMPTS_KEY);
    } catch (e) {
      logError("outbox.attempts", e, { slot: this.stamp?.slot });
    }
  }

  /**
   * An outbox row that could never be sent (its send failed in OUTBOX_DEAD_AFTER flushes in a row, over at least
   * OUTBOX_DEAD_AFTER_MS): recorded in D1 failed_jobs as OUTBOX_UNSENT and logged, then deleted. Outside any
   * transaction, as the send was.
   */
  private async deadLetterOutbox(engine: WorldEngine, row: SendableRow, attempts: number, error: unknown): Promise<void> {
    const job = row.job;
    const why = (error instanceof Error ? error.message : String(error)).slice(0, 200);
    logEvent("outbox.dead_letter", { slot: job.slot, gen: job.gen, outcome: job.kind, job: job.jobId, attempts, error: why });
    engine.guard.assertNotInTx("D1.failed_jobs");
    await recordFailedJob(this.env, {
      jobId: job.jobId, kind: job.kind, slot: job.slot, gen: job.gen, queue: queueFor(job.kind), attempts, code: "OUTBOX_UNSENT",
      message: `Queue.send failed in ${attempts} flushes in a row: ${why}`,
    });
    await engine.outboxAck(row.id);
  }

  // Alarm ------------------------------------------------------------------------------------------------------

  override async alarm(): Promise<void> {
    this.usage.requests += 1;
    const due = this.alarms.begin();
    const engine = this.engine;
    if (!engine) {
      if (this.mayBoot()) {
        await this.startEngine();
        return;
      }
      // A reset or restore is replacing the world (it boots the next one itself), or a restore waits for its
      // Workflow: nothing boots here. The purposes that were due are asked for again after a backoff, so a step that
      // ends without a running world still gets its boot from a later alarm.
      if (this.stamp || this.quiescing || this.rebuilding) await this.deferAlarm(due, "rebuilding");
      return;
    }
    this.counter.reset();
    const t0 = Date.now();
    try {
      this.config = await envConfig(this.env);
      // A reset, a restore or a new generation's stamp may have replaced the world while the config was read: the
      // engine taken above is then closing or closed, so nothing runs on it, and the purposes are asked for again.
      if (this.engine !== engine || !sameWorld(this.engineFor, this.stamp)) {
        await this.deferAlarm(due, "replaced");
        return;
      }
      const { usage } = await countFetchesIn(this.counter, () => engine.meter.measure(() => engine.inScope(async () => {
        if (due.has("tick")) await this.scheduler.tick();
        if (due.has("runs") || this.runHost.pending().length) {
          const r = await this.runHost.drain();
          logEvent("alarm.runs", { slot: this.stamp?.slot, gen: this.stamp?.gen, outcome: "ok", started: r.started, remaining: r.remaining, live: r.liveStarted, fetches: this.counter.count });
          this.recordRuns(r.runIds);
        }
      })));
      this.account(usage);
      if (due.has("outbox")) await this.flushOutbox();
      this.alarmFailures = 0;
    } catch (e) {
      const retryMs = alarmRetryDelayMs(this.alarmFailures);
      this.alarmFailures += 1;
      logError("alarm", e, { slot: this.stamp?.slot, gen: this.stamp?.gen, ms: Date.now() - t0, retryMs, failures: this.alarmFailures });
      for (const p of due) await this.alarms.arm(p, Date.now() + retryMs);
    } finally {
      this.budgetEvent();
      this.maybePushUsage();
    }
    await this.alarms.sync();
  }

  /** Asks again, after the backoff, for the purposes that were due (runs at least), when this alarm could not run them. */
  private async deferAlarm(due: ReadonlySet<AlarmPurpose>, outcome: "rebuilding" | "replaced"): Promise<void> {
    const retryMs = alarmRetryDelayMs(this.alarmFailures);
    this.alarmFailures += 1;
    logEvent("alarm.deferred", { slot: this.stamp?.slot, gen: this.stamp?.gen, outcome, retryMs });
    for (const p of due.size ? due : new Set<AlarmPurpose>(["runs"])) await this.alarms.arm(p, Date.now() + retryMs);
  }

  /** Runs the alarm's work now, as a retried (at-least-once) alarm invocation would: queued runs, a due tick, the
   * outbox. Alarms are at-least-once, so this must never execute a call twice (exec_calls dedupe, design 4.3). */
  async runAlarmNow(): Promise<void> {
    await this.alarms.arm("runs");
    await this.alarm();
  }

  /**
   * Restarts the object (ctx.abort), as an eviction or a deploy does: the next request runs the constructor, and the
   * boot rule fails runs that were running with PROCESS_RESTART (design 3.3). An operations lever for a stuck world.
   */
  async restartWorld(reason = "restart"): Promise<{ ok: true }> {
    setTimeout(() => { try { this.ctx.abort(reason); } catch { /* aborting throws in this context */ } }, 0);
    return { ok: true };
  }

  /** One scheduler tick, measured (design 4.4 and 8.2: a warm idle tick reads about 274 rows and writes 0). */
  async measureTick(): Promise<{ ran: boolean; rowsRead: number; rowsWritten: number; statements: number }> {
    const engine = this.engine;
    if (!engine) return { ran: false, rowsRead: 0, rowsWritten: 0, statements: 0 };
    const { value, usage } = await engine.meter.measure(() => engine.inScope(() => this.scheduler.forceTick()));
    return { ran: value, rowsRead: usage.rowsRead, rowsWritten: usage.rowsWritten, statements: usage.statements };
  }

  /** Fetches made by the last alarm invocation (tests assert at most MAX_FETCHES_PER_ALARM). */
  async alarmFetches(): Promise<{ count: number; peak: number; max: number }> {
    return { count: this.counter.count, peak: this.counter.peak, max: this.counter.max };
  }

  // Rows budget (budget.ts) ------------------------------------------------------------------------------------

  /** What the world's rows are tallied under: a leased slot's generation and UTC day (a lease can last 30 days, so the
   * budget refills at 00:00 UTC rather than only at a reset), and the showcase's UTC day. */
  private tallyKey(stamp: WorldStamp | null): string | null {
    if (stamp?.mode === "slot") return `g${stamp.gen}:d${utcDay()}`;
    if (stamp?.mode === "showcase") return `d${utcDay()}`;
    return null;
  }

  private budgetLimits(stamp: WorldStamp): BudgetLimits {
    const n = (key: string, fallback: number) => Math.max(1, configNumber(this.config, key, fallback));
    if (stamp.mode === "showcase") return { rowsWritten: null, rowsRead: n(CF4_CONFIG_KEYS.showcaseRowsRead, WORLD_BUDGET.showcaseRowsReadPerDay) };
    return { rowsWritten: n(CF4_CONFIG_KEYS.leaseRowsWritten, WORLD_BUDGET.leaseRowsWritten), rowsRead: n(CF4_CONFIG_KEYS.leaseRowsRead, WORLD_BUDGET.leaseRowsRead) };
  }

  /** Rows read and written for the world: the Lobby's usage, and the budget tally of `stamp` (the current one). */
  private account(u: { rowsRead: number; rowsWritten: number }, stamp: WorldStamp | null = this.stamp): void {
    this.usage.rowsRead += u.rowsRead;
    this.usage.rowsWritten += u.rowsWritten;
    const key = this.tallyKey(stamp);
    if (key) this.tally.add(key, u);
  }

  /** Counts a request or an alarm against the tally, which writes itself when due. */
  private budgetEvent(): void {
    const stamp = this.stamp;
    const key = this.tallyKey(stamp);
    if (!stamp || !key) return;
    try {
      this.tally.event(key, this.budgetLimits(stamp), stamp.mode === "showcase" ? SHOWCASE_TALLY_CADENCE : WORLD_BUDGET);
    } catch (e) {
      logError("budget.event", e, { slot: stamp.slot });
    }
  }

  /**
   * The answer for a request past the world's rows budget, or null to serve it: a leased slot's mutations past its
   * rows written, and all its requests past its rows read, get 429 DEMO_LIMIT; the showcase past its day's rows read
   * gets 503 SHOWCASE_LIMIT.
   */
  private budgetRefusal(stamp: WorldStamp, method: string): Response | null {
    const key = this.tallyKey(stamp);
    if (!key) return null;
    const limits = this.budgetLimits(stamp);
    const t = this.tally.read(key);
    const over = overLimit(t, limits, isMutation(method));
    if (!over) return null;
    if (this.limitLogged !== `${key}:${over}`) {
      this.limitLogged = `${key}:${over}`;
      logEvent("budget.limit", { slot: stamp.slot, gen: stamp.gen, outcome: over, rowsRead: t.rowsRead, rowsWritten: t.rowsWritten });
    }
    if (stamp.mode === "showcase") {
      return hostedError("SHOWCASE_LIMIT", "The shared workspace has hit its daily limit; open your own workspace, or come back after 00:00 UTC",
        { retryAfterS: Math.max(60, Math.ceil((Date.parse(nextUtcMidnight(Date.now())) - Date.now()) / 1000)) });
    }
    return hostedError("DEMO_LIMIT", "This workspace has used today's activity limit; it refills at 00:00 UTC, or reset it to start fresh");
  }

  // Usage ------------------------------------------------------------------------------------------------------

  private maybePushUsage(): void {
    const u = this.usage;
    if (!this.stamp || (u.rowsWritten < PUSH_AT.rowsWritten && u.rowsRead < PUSH_AT.rowsRead && u.requests < PUSH_AT.requests)) return;
    // Never from inside a transaction (IO_IN_TX): the counts are kept for the next push.
    try {
      this.engine?.guard.assertNotInTx("LobbyDO.reportUsage");
    } catch (e) {
      logError("usage.push", e, { slot: this.stamp.slot });
      return;
    }
    const delta = u;
    this.usage = zeroUsage();
    const slot = this.stamp.slot;
    this.ctx.waitUntil(this.lobby().reportUsage({ slot, usage: delta }).catch((e: unknown) => {
      logError("usage.push", e, { slot });
      this.usage.rowsRead += delta.rowsRead;
      this.usage.rowsWritten += delta.rowsWritten;
      this.usage.requests += delta.requests;
    }));
  }

  // Lobby RPC --------------------------------------------------------------------------------------------------

  /**
   * The Lobby stamps a generation and the lease's visitor (lease start, or a clean slot's next generation). With
   * `ifClean` the stamp is the clean slot's reset: once in-flight mutations are answered, it stamps only if no domain
   * row was written since the last reset, with no await between that check and the stamp; otherwise it answers
   * `ok: false` and stamps nothing (the Lobby then runs the delta reset).
   */
  async applyStamp(s: WorldStamp, opts: { ifClean?: boolean } = {}): Promise<{ ok: boolean; gen: number }> {
    this.assertName(s.slot);
    if (!hasKvState(this.ctx.storage.sql)) throw new Error(`${s.slot} is not provisioned`);
    if (modeOf(s.slot) !== s.mode) throw new Error(`stamp mode ${s.mode} does not match ${s.slot}`);
    if (!opts.ifClean) return this.stampNow(s);
    return this.quiesce(async () => {
      const mod = this.module ?? (await loadEngine());
      if (!mod.store.isClean(this.storage)) return { ok: false, gen: this.stamp?.gen ?? s.gen - 1 };
      return this.stampNow(s);
    });
  }

  private async stampNow(s: WorldStamp): Promise<{ ok: true; gen: number }> {
    const prev = this.stamp;
    this.ctx.storage.transactionSync(() => writeStamp(this.ctx.storage.sql, s));
    this.stamp = s;
    this.lastActivity = s.visitor ? Date.now() : null;
    if (!prev || prev.gen !== s.gen || !this.engine) {
      if (prev && prev.gen !== s.gen) this.closeSockets({ type: "lease", state: "reset", gen: s.gen }, s.gen);
      await this.rebuild(async () => {
        await this.stopEngine();
        await this.startEngine();
      });
    }
    return { ok: true, gen: s.gen };
  }

  async endLease(input: { gen: number; reason: string }): Promise<void> {
    if (!this.stamp) return;
    this.closeSockets({ type: "lease", state: "ended", gen: input.gen }, null);
    const s: WorldStamp = { ...this.stamp, visitor: null, ipHash: null, leaseStartedAt: null };
    if (hasKvState(this.ctx.storage.sql)) this.ctx.storage.transactionSync(() => writeStamp(this.ctx.storage.sql, s));
    this.stamp = s;
    this.lastActivity = null;
  }

  /**
   * The Lobby's look at the slot. The usage since the last push or heartbeat is handed over and emptied, except with
   * `keepUsage` (a lease holder's GET /api/_session, on every poll): then it stays here for the slot's own push at its
   * thresholds or the sweep's heartbeat, so a session poll costs the Lobby no counter writes.
   */
  async heartbeat(opts: { provider?: boolean; clean?: boolean; keepUsage?: boolean } = {}): Promise<SlotHeartbeat> {
    // The Lobby's heartbeats (its sweep, session reads) reach a slot that no request reaches: a slot whose last ask
    // for an alarm failed while jobs wait, or whose clock started, gets its alarm here too.
    this.runHost.poke();
    this.scheduler.poke();
    const usage = opts.keepUsage ? zeroUsage() : this.usage;
    if (!opts.keepUsage) this.usage = zeroUsage();
    const worldProvider = opts.provider ? this.worldProvider() : null;
    // Only the reset path asks whether the world is clean; a lease holder's GET /api/_session heartbeats this slot on
    // every poll and never uses the answer.
    let clean: boolean | null = opts.clean ? true : null;
    if (opts.clean && this.stamp && hasKvState(this.ctx.storage.sql)) {
      try {
        clean = (this.module ?? (await loadEngine())).store.isClean(this.storage);
      } catch (e) {
        logError("heartbeat.clean", e, { slot: this.stamp.slot });
        clean = false;
      }
    }
    return { stamped: this.stamp, lastActivityMs: this.lastActivity, clean, usage, snapshot: this.ctx.storage.kv.get<string>(SNAPSHOT_KEY) ?? null, ...(opts.provider ? { worldProvider } : {}) };
  }

  /**
   * The world's own model choice (the Simulators model switch, WORLD_MODEL_SETTING), read with plain SQL so the
   * session status shows it without booting anything (design 5.2). Null when unset, unreadable or not a string.
   */
  private worldProvider(): string | null {
    if (!this.stamp || this.stamp.mode !== "slot" || !hasKvState(this.ctx.storage.sql)) return null;
    try {
      const row = this.ctx.storage.sql.exec(`SELECT value_json AS v FROM settings WHERE key = ?`, WORLD_MODEL_SETTING).toArray()[0];
      const v = row ? (JSON.parse(String(row.v)) as unknown) : null;
      return typeof v === "string" ? v : null;
    } catch {
      return null;
    }
  }

  /** The default reset after a lease (design 4.6): delete dirty rows, reinsert their seed rows, check the digests. */
  async deltaReset(s: WorldStamp): Promise<ResetOutcome> {
    return this.quiesce(() => this.rebuild(() => this.deltaResetNow(s)));
  }

  private async deltaResetNow(s: WorldStamp): Promise<ResetOutcome> {
    const t0 = Date.now();
    await this.stopEngine();
    const mod = this.module ?? (await loadEngine());
    const a = await mod.artifacts();
    const r = mod.store.deltaReset(this.storage, a);
    if (!r.ok) {
      logEvent("reset.delta", { slot: s.slot, gen: s.gen, outcome: "mismatch", rowsWritten: r.rowsWritten });
      await this.startEngine();
      return { ok: false, method: "delta", gen: this.stamp?.gen ?? s.gen - 1, rowsWritten: r.rowsWritten, mismatches: r.mismatches, ms: Date.now() - t0 };
    }
    this.ctx.storage.transactionSync(() => writeStamp(this.ctx.storage.sql, s));
    this.closeSockets({ type: "lease", state: s.visitor ? "reset" : "ended", gen: s.gen }, null);
    this.stamp = s;
    this.lastActivity = s.visitor ? Date.now() : null;
    this.alarms.clear();
    await this.startEngine();
    logEvent("reset.delta", { slot: s.slot, gen: s.gen, outcome: "ok", rowsWritten: r.rowsWritten, ms: Date.now() - t0 });
    return { ok: true, method: "delta", gen: s.gen, rowsWritten: r.rowsWritten, mismatches: [], ms: Date.now() - t0 };
  }

  /**
   * Point-in-time recovery (design 4.6), used only after the first-deploy check and with KV reset.pitr=on: the storage
   * returns to the bookmark taken after the slot's full restore at the next session, so the object aborts itself
   * once this call has answered. The Lobby stamps the new generation afterwards.
   */
  async resetToBookmark(input: { bookmark: string; stamp: WorldStamp }): Promise<ResetOutcome> {
    const t0 = Date.now();
    if (!this.storage.onNextSessionRestoreBookmark) return { ok: false, method: "pitr", gen: this.stamp?.gen ?? 0, rowsWritten: 0, mismatches: ["pitr unavailable"], ms: 0 };
    return this.quiesce(() => this.rebuild(async () => {
      await this.stopEngine();
      await this.storage.onNextSessionRestoreBookmark!(input.bookmark);
      setTimeout(() => this.ctx.abort("reset to bookmark"), 0);
      return { ok: true as const, method: "pitr" as const, gen: input.stamp.gen, rowsWritten: 0, mismatches: [], ms: Date.now() - t0 };
    }));
  }

  // ReseedWorkflow RPC: a full restore in short steps (design 4.6 and 9.2) ----------------------------------------

  async restoreBegin(input: RestoreBeginInput): Promise<{ ok: true }> {
    this.assertName(input.slot);
    if (modeOf(input.slot) !== input.mode) throw new Error(`restore mode ${input.mode} does not match ${input.slot}`);
    return this.quiesce(() => this.rebuild(async () => {
      await this.stopEngine();
      this.closeSockets({ type: "lease", state: "ended", gen: input.gen }, null);
      this.alarms.clear();
      this.stamp = null;
      await this.ctx.storage.deleteAll();
      this.outboxAttempts = null;
      this.ctx.storage.kv.put<RestoreProgress>(RESTORE_KEY, { slot: input.slot, gen: input.gen, mode: input.mode, next: 0, rowsWritten: 0, triggers: [] });
      return { ok: true as const };
    }));
  }

  private progress(): RestoreProgress {
    const p = this.ctx.storage.kv.get<RestoreProgress>(RESTORE_KEY);
    if (!p) throw new Error("no restore in progress (restoreBegin first)");
    return p;
  }

  /** Migrations, and the schema's triggers set aside until restoreArm (they persist with the progress). */
  async restoreMigrate(): Promise<{ applied: number }> {
    const p = this.progress();
    const mod = this.module ?? (this.module = await loadEngine());
    const a = await mod.artifacts();
    // One transaction: the triggers it drops and the record of them commit together. A retried step finds them
    // already dropped and keeps the ones the first run set aside.
    return this.ctx.storage.transactionSync(() => {
      const r = mod.store.beginRestore(this.storage, a);
      this.ctx.storage.kv.put<RestoreProgress>(RESTORE_KEY, { ...p, triggers: r.triggers.length ? r.triggers : p.triggers });
      return { applied: r.applied };
    });
  }

  async restoreChunkCount(): Promise<number> {
    this.progress();
    const mod = this.module ?? (this.module = await loadEngine());
    return mod.store.chunkCount(await mod.artifacts());
  }

  /** Chunks [from, to); a retried step skips the chunks already applied (progress commits with each chunk). */
  async restoreChunks(input: { from: number; to: number }): Promise<{ next: number; rowsWritten: number }> {
    const mod = this.module ?? (this.module = await loadEngine());
    const a = await mod.artifacts();
    for (let i = input.from; i < input.to; i++) {
      const p = this.progress();
      if (i < p.next) continue;
      this.ctx.storage.transactionSync(() => {
        const r = mod.store.restoreChunk(this.storage, a, i);
        this.ctx.storage.kv.put<RestoreProgress>(RESTORE_KEY, { ...p, next: i + 1, rowsWritten: p.rowsWritten + r.rowsWritten });
      });
    }
    const p = this.progress();
    return { next: p.next, rowsWritten: p.rowsWritten };
  }

  /** Triggers back, sequences, dirty tracking armed, and cf1's digest check of every table. */
  async restoreArm(): Promise<{ ok: boolean; mismatches: string[] }> {
    const p = this.progress();
    const mod = this.module ?? (this.module = await loadEngine());
    const r = mod.store.finishRestore(this.storage, await mod.artifacts(), p.triggers);
    if (r.ok) this.ctx.storage.kv.put<RestoreProgress>(RESTORE_KEY, { ...p, rowsWritten: p.rowsWritten + r.rowsWritten });
    return { ok: r.ok, mismatches: r.mismatches.slice(0, 20) };
  }

  async restoreVerify(): Promise<RestoreVerify> {
    this.progress();
    const mod = this.module ?? (this.module = await loadEngine());
    const v = mod.store.verify(this.storage, await mod.artifacts(), { full: true });
    return { ok: v.ok, mismatches: v.mismatches.slice(0, 20), chainValid: v.chainValid, rows: v.rows };
  }

  async restoreBookmark(): Promise<string | null> {
    this.progress();
    try { return (await this.storage.getCurrentBookmark?.()) ?? null; } catch { return null; }
  }

  /**
   * Stamps the world and boots it. Idempotent across Workflow retries: the stamp and the end of the restore commit
   * together and are remembered, so a retry after a failed boot only boots again.
   */
  async restoreFinish(input: { bookmark: string | null }): Promise<RestoreFinish> {
    return this.rebuild(() => this.restoreFinishNow(input));
  }

  private async restoreFinishNow(input: { bookmark: string | null }): Promise<RestoreFinish> {
    const mod = this.module ?? (this.module = await loadEngine());
    const a = await mod.artifacts();
    const p = this.ctx.storage.kv.get<RestoreProgress>(RESTORE_KEY);
    if (p) {
      const s: WorldStamp = { slot: p.slot, gen: p.gen, mode: p.mode, visitor: null, ipHash: null, leaseStartedAt: null };
      this.ctx.storage.transactionSync(() => {
        writeStamp(this.ctx.storage.sql, s);
        this.ctx.storage.kv.put(SNAPSHOT_KEY, a.version);
        this.ctx.storage.kv.put<RestoreDone>(RESTORE_DONE_KEY, { slot: p.slot, gen: p.gen, rowsWritten: p.rowsWritten });
        this.ctx.storage.kv.delete(RESTORE_KEY);
      });
      this.stamp = s;
    }
    const done = this.ctx.storage.kv.get<RestoreDone>(RESTORE_DONE_KEY);
    if (!done) throw new Error("no restore in progress (restoreBegin first)");
    // Only an engine of the restored world counts; a retried step boots it again.
    if (this.engine && !sameWorld(this.engineFor, this.stamp)) await this.stopEngine();
    if (!this.engine) await this.startEngine();
    if (!this.engine || !sameWorld(this.engineFor, this.stamp)) throw new Error(`restored ${done.slot} but the world did not boot: ${this.bootError ?? "unknown"}`);
    return { slot: done.slot, gen: done.gen, snapshot: a.version, bookmark: input.bookmark, rowsWritten: done.rowsWritten };
  }

  /** The weekly full verify of a clean, unleased world against the manifest (design 4.6); a dirty world is skipped. */
  async verifyWorld(): Promise<{ ok: boolean; skipped: boolean; mismatches: string[]; rows: number }> {
    if (!this.stamp || this.ctx.storage.kv.get(RESTORE_KEY)) return { ok: true, skipped: true, mismatches: [], rows: 0 };
    const mod = this.module ?? (this.module = await loadEngine());
    if (!mod.store.isClean(this.storage) || this.stamp.visitor) return { ok: true, skipped: true, mismatches: [], rows: 0 };
    const v = mod.store.verify(this.storage, await mod.artifacts(), { full: true });
    return { ok: v.ok && v.chainValid, skipped: false, mismatches: v.mismatches.slice(0, 20), rows: v.rows };
  }

  /**
   * One step of the seed memory index (design 5.4; the Lobby's seedIndex drives it and keeps the next chunk). It runs
   * on the showcase only: its memory is the snapshot's, so the vectors hold for every world restored from it.
   */
  async indexSeedMemory(input: { fromChunk: number }): Promise<{ snapshot: string; namespace: string; notes: number; chunks: number; nextChunk: number | null }> {
    this.assertName(DO_NAMES.showcase);
    if (!this.stamp || this.stamp.mode !== "showcase") throw new Error("the seed index runs on the provisioned showcase only");
    if (!this.engine && this.mayBoot()) await this.startEngine();
    const engine = this.engine;
    if (!engine) throw new Error(`WORLD_NOT_READY: the showcase is not running${this.bootError ? ` (${this.bootError})` : ""}`);
    if (!engine.indexSeedMemory) throw new Error("SEED_INDEX_DISABLED: this deployment has no Workers AI or Vectorize binding");
    const fromChunk = Math.max(0, Math.floor(input.fromChunk));
    const r = await engine.indexSeedMemory({ fromChunk });
    logEvent("seed.index", { slot: this.stamp.slot, outcome: r.nextChunk === null ? "done" : "partial", from: fromChunk, next: r.nextChunk, chunks: r.chunks });
    return { snapshot: this.ctx.storage.kv.get<string>(SNAPSHOT_KEY) ?? "none", ...r };
  }

  /** A fresh point-in-time bookmark of a clean world (bookmarks cover 30 days); null when unavailable or dirty. */
  async takeBookmark(): Promise<string | null> {
    if (!this.stamp || this.stamp.visitor || !this.storage.getCurrentBookmark) return null;
    const mod = this.module ?? (this.module = await loadEngine());
    if (!mod.store.isClean(this.storage)) return null;
    try { return await this.storage.getCurrentBookmark(); } catch { return null; }
  }

  /** The deployed transaction conformance run on the scratch `conformance` object; it wipes itself afterwards. */
  async runConformance(): Promise<{ passed: number; failed: number; cases: { name: string; ok: boolean; detail?: string }[] }> {
    this.assertName(DO_NAMES.conformance);
    if (this.stamp && this.stamp.mode !== "conformance") throw new Error("conformance runs only on the conformance object");
    const mod = this.module ?? (this.module = await loadEngine());
    if (!mod.store.conformance) throw new Error("this build has no conformance cases");
    // The interleave case's second event: an RPC to this same object, which workerd queues behind the input gate.
    const self = this.env.COMPANY.get(this.ctx.id) as unknown as { conformanceSub(name: string): Promise<unknown> };
    try {
      return await mod.store.conformance(this.storage, { deliver: (name) => self.conformanceSub(name) });
    } finally {
      await this.ctx.storage.deleteAll();
    }
  }

  /** A conformance case's second event (runConformance's deliver), on the conformance object only. */
  async conformanceSub(name: string): Promise<unknown> {
    this.assertName(DO_NAMES.conformance);
    const mod = this.module ?? (this.module = await loadEngine());
    if (!mod.store.conformanceSub) throw new Error("this build has no conformance cases");
    return mod.store.conformanceSub(this.storage, name);
  }
}
