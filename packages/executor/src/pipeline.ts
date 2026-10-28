// The executor pipeline (SPEC 9.3, harness 4.6, 5.4, 5.5, 6). One call, one transaction under withWriteLock:
// command, tier, null mapping and Zod, references, grants, amount and ceilings, batch rules and policy(), lease,
// then a proposal or the run (state change, simulator write, hash-chained action row, stamped events), then
// untrusted wrapping, taint, redaction. The envelope is ToolOutcome; every variant carries tainted.
import { and, eq, gt, inArray, ne, sql } from "drizzle-orm";
import type { Preview, ToolOutcome } from "@weft/contracts";
import { emitEvent, idMinter, newId, type CommandDeps, type WeftCommand } from "@weft/core";
import { agentRuns, execCalls, leases, proposals, type DbTx } from "@weft/db";
import { appendAction } from "./chain";
import { digestOf } from "./digest";
import type { Engine } from "./engine";
import { codeOfError, hintsOfError, refusal } from "./outcome";
import { loadAutonomyFacts, policy, RISK_RANK, riskOf } from "./policy";
import { agentNoteOf, equivalentOutcome, findEquivalentProposal, genericPreview, insertProposal, proposeCall, type ProposalRow } from "./proposals";
import { findUnknownReference } from "./references";
import { tierFor, wireName } from "./registry";
import { actionOverrideOf, narrowDecision, type CallScope } from "./scope";
import { GRANT_RANK, loadLimits } from "./store";
import { nullToUndefined } from "./strict-schema";
import { runAllowlist } from "./runs";
import { markTainted, untrustedFlagging } from "./taint";
import { applyUntrusted } from "./untrusted";
import { offloadIfLarge } from "./workspace";
import { appendOutbox, jobsFor } from "./hosted/outbox";
import { ephemeralReadId } from "./hosted/read-ids";
import { NODE_HOSTED } from "./engine";
import { recordReadOf } from "../../contracts/src/ext/assist";
import { recordRoute } from "../../contracts/src/ext/present";

export const LEASE_MS = 10 * 60_000;
export const MAX_ISSUES = 5;

/**
 * A Zod issue's message as the caller should read it. nullToUndefined turns a null into a missing key, so for a
 * required field the caller set to null Zod says "received undefined"; an MCP client that sent null deliberately
 * then reads a message about a value it never sent. Name the null instead.
 */
export function issueMessage(issue: { code: string; path: readonly PropertyKey[]; message: string }, rawArgs: unknown): string {
  if (issue.code !== "invalid_type" || !issue.path.length) return issue.message;
  let v: unknown = rawArgs;
  for (const k of issue.path) {
    if (v === null || typeof v !== "object") return issue.message;
    v = (v as Record<PropertyKey, unknown>)[k];
  }
  return v === null ? issue.message.replace(/received undefined$/, "received null") : issue.message;
}

/** Command deps bound to the executor's transaction. Simulators are built on first use (reads never need them). */
export function makeDeps(e: Engine, tx: DbTx): CommandDeps {
  let sims: CommandDeps["sims"] | null = null;
  return {
    tx,
    get sims() { return (sims ??= e.simulators({ db: tx, clock: e.clock })); },
    resolveCredential: (ref) => e.vault.resolve(tx, ref),
    clock: e.clock,
    newId: idMinter(tx),
  };
}

export interface CallOptions {
  /** decide(): the proposal row, already CAS-approved in this transaction. Only the approval step is skipped. */
  approved?: ProposalRow | null;
  reversesSeq?: number | null;
  /**
   * records.get rewrote this call to the record's own read: the run's allowlist names the alias, and every other check
   * (tier, Zod, references, grants, policy, read scope inside the read, untrusted fields and taint, redaction) is the
   * read's own.
   */
  aliasOf?: "records.get";
}

/** The outcome of a records.get call the pipeline rewrote: the read it resolved to rides along for the step row. */
export type AliasOutcome = ToolOutcome & { resolvedTool?: string };

const NOUN: Record<string, string> = { ntc_: "notice", wrk_: "worker", offr_: "offer", art_: "artifact", run_: "run", prp_: "proposal" };
/** The taint source a read with untrusted fields records (exported for the test that every one reads in words). */
export function sourceOf(def: Pick<WeftCommand, "name" | "namespace">, data: unknown, input: unknown): string {
  const pick = (o: unknown) => (o && typeof o === "object" && typeof (o as { id?: unknown }).id === "string" ? (o as { id: string }).id : null);
  // The result's own id, or the id of a single wrapped record ({ notice: { id } }), or the first id-shaped arg.
  const nested = data && typeof data === "object" && !Array.isArray(data) ? Object.values(data).map(pick).filter((x): x is string => x !== null) : [];
  const id = pick(data) ?? (nested.length === 1 ? nested[0]! : null)
    ?? Object.values((input ?? {}) as Record<string, unknown>).find((v): v is string => typeof v === "string" && /^[a-z]{2,5}_/.test(v)) ?? null;
  if (!id) return def.name;
  const p = Object.keys(NOUN).find((k) => id.startsWith(k));
  return p ? `${NOUN[p]}:${id}` : `${def.namespace}:${id}`;
}

async function daySpent(tx: DbTx, e: Engine, companyId: string, key: string, now: string, excludeId: string | null): Promise<number> {
  const names = e.registry.all().filter((d) => d.ceilingKey === key).map((d) => d.name);
  if (names.length === 0) return 0;
  const day = now.slice(0, 10);
  const rows = await tx.select({ id: proposals.id, cents: proposals.moneyCents }).from(proposals)
    .where(and(eq(proposals.companyId, companyId), inArray(proposals.command, names), inArray(proposals.status, ["pending", "approved", "executed"]),
      sql`substr(${proposals.createdAt}, 1, 10) = ${day}`));
  return rows.filter((r) => r.id !== excludeId).reduce((s, r) => s + (r.cents ?? 0), 0);
}

/**
 * Human-only commands whose routes are ui_only (routine toggles, rollbacks, the background check review and the
 * adverse action steps): never from an API key.
 */
export const UI_ONLY_COMMANDS: ReadonlySet<string> = new Set([
  "routines.enable", "routines.disable", "tax.revert_rate", "people.revert_pay_rate",
  "screening.review", "screening.engage", "screening.start_pre_adverse", "screening.send_final_adverse", "screening.cancel_adverse", "screening.proceed_to_criminal",
]);

/** A call from the MCP surface as the telemetry observer sees it (wave 4, docs/telemetry.md). */
export interface ObservedCall { command: string; wireName: string | null; args: unknown; surface: string; caller: string; companyId: string; principalId: string }
/** Opens a span for a call and returns the function that settles it with the outcome this pipeline returns. */
export type CallObserver = (call: ObservedCall) => (outcome: ToolOutcome, threw: boolean) => void;

/**
 * The telemetry observer, if the composition root set one (compose.ts assigns engine.observeCall from @weft/agent's
 * traceMcpCall). The executor imports no OpenTelemetry; MCP calls never enter the agent loop, so this is their span.
 */
function observerOf(e: Engine, scope: CallScope): CallObserver | null {
  if (scope.ctx.surface !== "mcp" || scope.run) return null;
  const f = (e as Engine & { observeCall?: unknown }).observeCall;
  return typeof f === "function" ? (f as CallObserver) : null;
}

/** Runs one call inside the caller's transaction. Never opens a transaction or takes the write lock itself. */
export async function runInTx(e: Engine, tx: DbTx, scope: CallScope, command: string, rawArgs: unknown, opts: CallOptions = {}): Promise<{ outcome: ToolOutcome; def: WeftCommand | null }> {
  const observe = observerOf(e, scope);
  if (!observe) return runCall(e, tx, scope, command, rawArgs, opts);
  // Telemetry never changes or breaks a call: observer failures are swallowed, the outcome is returned unchanged.
  const quiet = (fn: () => void) => { try { fn(); } catch { /* telemetry only */ } };
  let settle: (o: ToolOutcome, threw: boolean) => void = () => undefined;
  const def = e.registry.def(command);
  quiet(() => {
    settle = observe({ command, wireName: def ? wireName(def.name) : null, args: rawArgs, surface: scope.ctx.surface, caller: scope.caller, companyId: scope.ctx.companyId, principalId: scope.ctx.principal.id });
  });
  try {
    const r = await runCall(e, tx, scope, command, rawArgs, opts);
    quiet(() => settle(r.outcome, false));
    return r;
  } catch (err) {
    quiet(() => settle(refusal("INTERNAL", "The executor failed", scope.ctx.tainted), true));
    throw err;
  }
}

async function runCall(e: Engine, tx: DbTx, scope: CallScope, command: string, rawArgs: unknown, opts: CallOptions): Promise<{ outcome: ToolOutcome; def: WeftCommand | null }> {
  const ctx = scope.ctx;
  const t = () => ctx.tainted;
  const def = e.registry.def(command) ?? null;
  if (!def) return { def, outcome: refusal("UNKNOWN_COMMAND", `No command named ${command}`, t()) };
  const done = (outcome: ToolOutcome) => ({ outcome, def });
  const refuse = (code: Parameters<typeof refusal>[0], message: string, err?: unknown) => {
    const d = hintsOfError(err);
    return done(refusal(code, message, t(), def, d ? { hint: d.hint ? e.redactor.redact(d.hint) : null, example: d.example == null ? null : e.redactor.value(d.example) } : null));
  };

  // Tier and access.
  if (scope.caller === "agent") {
    // Harness 5.3: the run's allowlist is frozen at open time; a name the model was never shown is refused.
    const allow = scope.run ? runAllowlist(scope.run) : null;
    // A records.get alias reaches the read it resolves to only when no per-action override denies that read
    // (a deny is enforced by narrowing the allowlist, scope.ts narrowedRun, so the alias must not get around it).
    const aliased = opts.aliasOf != null && allow != null && allow.includes(opts.aliasOf) && actionOverrideOf(scope, def.name) !== "deny";
    if (allow && !allow.includes(def.name) && !aliased) return refuse("UNAVAILABLE", `${def.name} is not on this run's allowlist`);
    const tier = tierFor(def, ctx.agentKind ?? "main");
    if (tier === "unavailable") return refuse("UNAVAILABLE", `${def.name} is not available to this agent`);
    if (tier === "delegated") return refuse("DELEGATED_ONLY", `${def.name} is only available to task agents`);
  } else if (scope.caller === "system") {
    if (def.access === "human_only") return refuse("NOT_PERMITTED", `${def.name} is human only`);
  } else if (def.access === "system_only") {
    return refuse("UNAVAILABLE", `${def.name} is recorded by the system only`);
  } else if (scope.caller === "mcp" && def.access === "human_only") {
    return refuse("UNAVAILABLE", `${def.name} is not exposed over MCP`);
  } else if (UI_ONLY_COMMANDS.has(def.name) && ctx.surface !== "human_ui") {
    // The dedicated routes for these are ui_only; POST /v1/tools/:name must not be a way around that.
    return refuse("NOT_PERMITTED", `${def.name} needs the UI session (an API key cannot run it)`);
  }

  // Null mapping and Zod.
  const parsed = def.input.safeParse(nullToUndefined(rawArgs ?? {}));
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, MAX_ISSUES).map((i) => `${i.path.join(".") || "(input)"}: ${issueMessage(i, rawArgs)}`);
    return refuse("INVALID_INPUT", `Invalid input for ${def.name}: ${issues.join("; ")}`);
  }
  let input = parsed.data;
  // records.get (contracts ext/assist.ts RECORD_READS): rewritten to the record's own read before anything else runs.
  if (def.name === "records.get" && !opts.aliasOf) {
    const id = String((input as { id?: unknown }).id ?? "");
    const r = recordReadOf(id);
    if (r && e.registry.def(r.command)) {
      const inner = await runCall(e, tx, scope, r.command, { [r.argName]: r.list ? [id] : id }, { ...opts, aliasOf: "records.get" });
      const o = inner.outcome;
      if (o.ok && o.status === "done") {
        const data = o.data && typeof o.data === "object" && !Array.isArray(o.data) ? o.data as Record<string, unknown> : { value: o.data };
        const out: AliasOutcome = { ...o, data: { ...data, kind: r.prefix, id, route: recordRoute(id, data, { hosted: e.hosted !== NODE_HOSTED }), read: r.command }, resolvedTool: r.command };
        return { outcome: out, def: inner.def };
      }
      return { outcome: { ...o, resolvedTool: r.command } as AliasOutcome, def: inner.def };
    }
  }
  // Model-originated args never legitimately carry a secret: redact them before hashing, storing or running.
  if (scope.caller === "agent" || scope.caller === "mcp") {
    const red = e.redactor.value(input);
    if (JSON.stringify(red) !== JSON.stringify(input)) {
      const again = def.input.safeParse(red);
      if (!again.success) return refuse("INVALID_INPUT", `Input for ${def.name} contained a secret or a full identifier and was redacted`);
      input = again.data;
    }
  }

  // Ids must exist in this company, in grant-visible domains (a read may also name a worker id a sent offer reserved).
  const unknown = await findUnknownReference(tx, ctx.companyId, input, scope.grants, { reservedWorkers: def.effect === "read" });
  if (unknown) {
    const out = refusal("UNKNOWN_REFERENCE", `${unknown.id} does not exist in this company`, t(), def);
    if (out.ok === false && unknown.closest.length) out.refusal.hint = `Closest ids: ${unknown.closest.join(", ")}`;
    return done(out);
  }

  // Grants (the approver's grant was intersected into scope.grants by decide()).
  if (scope.caller !== "system" && GRANT_RANK[scope.grants[def.domain]] < GRANT_RANK[def.needs]) {
    return refuse("NOT_PERMITTED", `${def.name} needs ${def.needs} on ${def.domain}; the effective grant is ${scope.grants[def.domain]}`);
  }

  const readDeps = makeDeps(e, tx);
  let amount: number | null = null;
  try { amount = def.amountCents ? await def.amountCents(input, ctx, readDeps) : null; } catch (err) {
    return refuse(codeOfError(err) ?? "INTERNAL", e.redactor.redact(err instanceof Error ? err.message : String(err)), err);
  }
  const gated = scope.caller === "agent" || scope.caller === "mcp" || scope.caller === "approved";
  let ceiling = null as null | { key: string; perCall: number | null; day: number | null; daySpent: number };
  if (gated && def.ceilingKey) {
    const lim = await loadLimits(tx, ctx.companyId);
    ceiling = { key: def.ceilingKey, perCall: lim.get(def.ceilingKey) ?? null, day: lim.get(`${def.ceilingKey}_day`) ?? lim.get(def.ceilingKey.replace(/_cents$/, "_day_cents")) ?? null,
      daySpent: await daySpent(tx, e, ctx.companyId, def.ceilingKey, ctx.now, opts.approved?.id ?? null) };
  }

  // The preview gives the subject (supersede, R4 count, STALE_SUBJECT).
  let preview: Preview | null = null;
  const wantsPreview = def.effect !== "read" && (scope.caller === "agent" || scope.caller === "mcp" || scope.caller === "approved");
  if (wantsPreview) {
    try { preview = def.preview ? await def.preview(input, ctx, readDeps) : genericPreview(def, input, amount); } catch (err) {
      return refuse(codeOfError(err) ?? "INTERNAL", e.redactor.redact(err instanceof Error ? err.message : String(err)), err);
    }
    if (preview.moneyCents === null && amount !== null) preview = { ...preview, moneyCents: amount };
  }
  let openR4 = 0;
  if (scope.run && RISK_RANK[riskOf(def, input)] === 4) {
    const rows = await tx.select({ id: proposals.id, command: proposals.command, subjectRef: proposals.subjectRef }).from(proposals)
      .where(and(eq(proposals.proposerRunId, scope.run.id), eq(proposals.status, "pending"), eq(proposals.risk, "R4")));
    openR4 = rows.filter((r) => !(r.command === def.name && r.subjectRef === preview?.subjectRef)).length;
  }

  // Wave 3: the autonomy of the routine an agent call runs in (recommend, approve, auto); policy() applies it.
  const autonomy = scope.caller === "agent" && ctx.routineRunId ? await loadAutonomyFacts(tx, ctx.companyId, ctx.routineRunId, def.autoEligible ?? null) : null;
  const decision = narrowDecision(policy(def, input, {
    caller: scope.caller, agentKind: ctx.agentKind, tainted: scope.caller === "approved" ? false : ctx.tainted, taintedBy: scope.taintedBy,
    blockedInBatch: scope.batch?.blocked ?? false, pendingInBatch: scope.batch?.pending ?? false, amountCents: amount, ceiling, openR4,
    systemAllowed: scope.systemAllowed, autonomy, untrustedFlagging: await untrustedFlagging(tx), routineRun: !!ctx.routineRunId,
  }), actionOverrideOf(scope, def.name), def.effect === "read");   // wave 4: a propose_only override (scope.ts) never widens
  if (decision.decision === "refuse") return refuse(decision.code ?? "NOT_PERMITTED", decision.reason);

  if (opts.approved && preview && opts.approved.subjectHash && preview.subjectHash !== opts.approved.subjectHash) {
    return refuse("STALE_SUBJECT", `The subject of ${opts.approved.id} changed after it was proposed`);
  }

  // Lease: one holder per resource; the proposer run of an approved proposal counts as the holder.
  const holder = scope.run?.id ?? opts.approved?.proposerRunId ?? `principal:${scope.actor.id}`;
  let leaseKey: string | null = null;
  if (def.lease && decision.decision === "execute") {
    leaseKey = def.lease(input);
    const [l] = await tx.select().from(leases).where(and(eq(leases.resource, leaseKey), ne(leases.holderRunId, holder), gt(leases.expiresAt, ctx.now))).limit(1);
    if (l) return refuse("LEASE_HELD", `${leaseKey} is held by another run until ${l.expiresAt}`);
  }

  if (decision.decision === "propose") {
    // Fix group duplicate-proposal: a repeat of an open or recently decided proposal files nothing new.
    const kind = decision.suggest ? "suggestion" : def.name === "vault.request" ? "secret_request" : "action";
    const same = await findEquivalentProposal(tx, { companyId: ctx.companyId, kind, command: def.name, input, preview: preview ?? genericPreview(def, input, amount), tainted: ctx.tainted, now: ctx.now });
    if (same) return done(equivalentOutcome(same, ctx.tainted));
    // A narrated task (agent_runs.mode task) never files a proposal on a subject whose pending card of the same
    // command it did not file (a decision, an off-cycle run for the same people and period, any change): that card is
    // the person's, a routine's or another run's to decide, and a new one would supersede it with no human decision.
    const subjectRef = (preview ?? genericPreview(def, input, amount)).subjectRef;
    if (scope.caller === "agent" && scope.run && subjectRef) {
      const open = await tx.select({ id: proposals.id, proposerRunId: proposals.proposerRunId }).from(proposals)
        .where(and(eq(proposals.companyId, ctx.companyId), eq(proposals.command, def.name), eq(proposals.subjectRef, subjectRef), eq(proposals.status, "pending")));
      const others = open.filter((r) => r.proposerRunId !== scope.run!.id);
      if (others.length) {
        const [mine] = await tx.select({ mode: agentRuns.mode }).from(agentRuns).where(eq(agentRuns.id, scope.run.id)).limit(1);
        if (mine?.mode === "task") {
          const out = refusal("DOMAIN_ALREADY_PENDING", `${others[0]!.id} already asks a person to decide ${subjectRef}; nothing new was filed`, t(), def);
          if (out.ok === false) { out.refusal.hint = `Point the person at ${others[0]!.id} in the Inbox instead of proposing the decision again.`; out.refusal.example = { proposal_id: others[0]!.id }; }
          return done(out);
        }
      }
    }
  }
  if (decision.decision === "propose" && decision.suggest) {
    // Recommend autonomy: an Inbox suggestion a person starts or dismisses; it never executes.
    const row = await insertProposal(e, tx, {
      kind: "suggestion", def, command: def.name, input, preview: preview ?? genericPreview(def, input, amount), risk: decision.risk, reason: decision.reason,
      domain: def.domain, reversible: def.reversible !== false, agentNote: agentNoteOf(input), taintedBy: ctx.tainted ? (scope.taintedBy ?? "external") : null,
      proposerRunId: scope.run?.id ?? null, routineRunId: ctx.routineRunId, onBehalfOf: ctx.onBehalfOf, companyId: ctx.companyId, stamp: scope.stamp,
    });
    return done({ ok: true, status: "pending_approval", proposalId: row.id, title: row.headline, expiresAt: row.expiresAt, tainted: ctx.tainted });
  }
  if (decision.decision === "propose") {
    return done(await proposeCall(e, tx, scope, def, input, preview ?? genericPreview(def, input, amount), decision));
  }

  if (opts.approved && digestOf(input) !== opts.approved.argsHash) {
    return refuse("STALE_SUBJECT", `The stored args of ${opts.approved.id} no longer parse to the approved args`);
  }

  // Prechecks and checklist predicates: a plain read with no transaction, no writes, no lock.
  if (scope.caller === "readonly") {
    try {
      const out = await def.run(input, ctx, readDeps);
      return done({ ok: true, status: "done", resultId: "res_readonly", data: e.redactor.value(out.data), summary: e.redactor.redact(out.summary),
        actionSeq: null, artifactRef: null, tainted: false, label: "synthetic" });
    } catch (err) {
      return refuse(codeOfError(err) ?? "INTERNAL", e.redactor.redact(err instanceof Error ? err.message : String(err)), err);
    }
  }

  // Execute inside a savepoint so a failing command leaves nothing behind but its refusal.
  try {
    const result = await tx.transaction(async (sp) => {
      const deps = makeDeps(e, sp);
      const out = await def.run(input, ctx, deps);
      if (opts.approved && (out.moneyCents ?? null) !== (opts.approved.moneyCents ?? null)) {
        throw Object.assign(new Error(`money check failed for ${opts.approved.id}: moved ${out.moneyCents ?? "none"}, approved ${opts.approved.moneyCents ?? "none"}`), { code: "INTERNAL" });
      }
      // Design 4.4: a read outside a run (a page GET, an MCP read) gets an ephemeral id and writes no id_counters row.
      // Run reads keep counter ids, because exec_calls.outcome_json persists them. Off on Node (id sequences and the
      // pinned eval digests stay put); the disjoint res_e_ prefix never collides with a counter id.
      const resultId = def.effect === "read" && !scope.run && e.hosted?.ephemeralReadIds ? ephemeralReadId() : await newId(sp, "res_");
      let actionSeq: number | null = null;
      if (def.effect !== "read") {
        const reversible = def.reversible !== false && out.reverseArgs !== undefined;
        const a = await appendAction(sp, {
          ts: ctx.now, actorKind: scope.actor.kind, actorId: scope.actor.id, onBehalfOf: ctx.onBehalfOf, agentRunId: scope.run?.id ?? opts.approved?.proposerRunId ?? null,
          routineRunId: ctx.routineRunId ?? opts.approved?.routineRunId ?? null, proposalId: opts.approved?.id ?? null, command: def.name,
          argsJson: JSON.stringify(e.redactor.value(input ?? {})), argsHash: digestOf(input), resultId, resultDigest: digestOf(out.data),
          summary: e.redactor.redact(out.summary), reversible: reversible ? "yes" : "no", reverseJson: reversible ? JSON.stringify(out.reverseArgs) : null,
          reversesSeq: opts.reversesSeq ?? null,
        });
        actionSeq = a.seq;
        if (opts.approved) {
          const res = await sp.run(sql`UPDATE proposals SET status = 'executed', executed_action_seq = ${a.seq} WHERE id = ${opts.approved.id} AND status = 'approved' AND executed_action_seq IS NULL`);
          if (res.rowsAffected !== 1) throw Object.assign(new Error(`proposal ${opts.approved.id} was executed already`), { code: "NOT_PERMITTED" });
        }
      }
      for (const ev of out.events ?? []) {
        const evt = await emitEvent(sp, e.clock, { body: { type: ev.type, payload: e.redactor.value(ev.payload) } as never, subjectRef: ev.subjectRef, attended: scope.stamp.attended, requestedBy: scope.stamp.requestedBy });
        await notify(e, sp, scope, evt.type, evt.payload);
      }
      if (leaseKey) {
        await sp.insert(leases).values({ resource: leaseKey, holderRunId: holder, acquiredAt: ctx.now, expiresAt: new Date(Date.parse(ctx.now) + LEASE_MS).toISOString() })
          .onConflictDoUpdate({ target: leases.resource, set: { holderRunId: holder, acquiredAt: ctx.now, expiresAt: new Date(Date.parse(ctx.now) + LEASE_MS).toISOString() } });
      }
      // The after-commit outbox (design 3.4): jobs this result asks for (receipt or notice OCR, a note's embedding)
      // join the command's savepoint, so they commit and roll back with it. Only a platform with an outbox appends.
      const world = e.hosted?.outbox;
      if (world) {
        // Semantic recall: WEFT_SEMANTIC_RECALL, which CompanyDO folds from KV recall.semantic into the live env.
        const semanticRecall = (e.env.WEFT_SEMANTIC_RECALL ?? "").trim() === "1";
        for (const job of await jobsFor(sp, world, def, input, out.data, { tainted: ctx.tainted, semanticRecall })) {
          await appendOutbox(sp, world, job, ctx.now);
          e.hosted.outboxPending = true;
        }
      }
      // Untrusted fields: wrap with the run nonce and taint the run.
      let data: unknown = out.data;
      const hinted = (out as { taintedBy?: string | null }).taintedBy ?? null;
      const paths = [...def.untrustedFields, ...((out as { untrusted?: string[] }).untrusted ?? [])];
      if (paths.length > 0 || hinted) {
        const src = hinted ?? sourceOf(def, out.data, input);
        const w = scope.nonce ? applyUntrusted(out.data, paths, scope.nonce, src) : { data: out.data, found: false };
        data = w.data;
        // With untrusted-content flagging archived (taint.ts) the text is still wrapped but the run stays clean.
        if ((w.found || hinted) && scope.run && scope.caller === "agent" && (await markTainted(sp, scope.run.id, src, ctx.run?.stepN ?? 0))) {
          if (!ctx.tainted) { ctx.tainted = true; scope.taintedBy = src; }
        }
      }
      data = e.redactor.value(data);
      const summary = e.redactor.redact(out.summary);
      const off = scope.run ? await offloadIfLarge(e, sp, scope, def, data, summary) : null;
      const outcome: ToolOutcome = {
        ok: true, status: "done", resultId, data: off ? off.data : data, summary, actionSeq, artifactRef: off?.ref ?? null, tainted: ctx.tainted, label: "synthetic",
      };
      return outcome;
    });
    return done(result);
  } catch (err) {
    const code = codeOfError(err) ?? "INTERNAL";
    const msg = e.redactor.redact(err instanceof Error ? err.message : String(err));
    if (code === "INTERNAL") e.log(e.redactor.redact(err instanceof Error ? (err.stack ?? err.message) : String(err)));
    return refuse(code, code === "INTERNAL" ? `Internal error in ${def.name}: ${msg}` : msg, err);
  }
}

/**
 * The proposal notifier (SPEC 9.2): routine.drafted becomes a routine_enable proposal in the same transaction.
 * The card headline and provenance come from the routines row only.
 */
export async function notify(e: Engine, tx: DbTx, scope: CallScope, type: string, payload: Record<string, string>): Promise<void> {
  if (type !== "routine.drafted") return;
  const routineId = payload.routine_id!;
  const [r] = await tx.all<{ id: string; name: string; company_id: string; tainted_by: string | null; owner_principal_id: string }>(
    sql`SELECT id, name, company_id, tainted_by, owner_principal_id FROM routines WHERE id = ${routineId}`);
  if (!r) return;
  const input = { routine_id: r.id };
  await insertProposal(e, tx, {
    kind: "routine_enable", def: null, command: "routines.enable", input, risk: "R1", reason: "a drafted routine needs a human to enable it",
    preview: { title: `Enable routine ${r.name} (${r.id})`, diff: [{ label: "enabled", before: "false", after: "true" }], content: [], moneyCents: null,
      subjectRef: r.id, subjectHash: digestOf(input), evidence: [{ label: "routine", ref: r.id }] },
    domain: "company", reversible: true, agentNote: null, taintedBy: r.tainted_by ?? (scope.ctx.tainted ? scope.taintedBy : null),
    proposerRunId: scope.run?.id ?? null, routineRunId: scope.ctx.routineRunId, onBehalfOf: r.owner_principal_id, companyId: r.company_id, stamp: scope.stamp,
  });
}

/** Stores the outcome for dedupe on (run_id, call_id). */
export async function recordCall(tx: DbTx, runId: string, callId: string, command: string, outcome: ToolOutcome, now: string): Promise<void> {
  await tx.insert(execCalls).values({ runId, callId, command, outcomeJson: JSON.stringify(outcome), createdAt: now }).onConflictDoNothing();
}

export async function priorCall(tx: DbTx, runId: string, callId: string): Promise<ToolOutcome | null> {
  const [row] = await tx.select().from(execCalls).where(and(eq(execCalls.runId, runId), eq(execCalls.callId, callId))).limit(1);
  return row ? (JSON.parse(row.outcomeJson) as ToolOutcome) : null;
}
