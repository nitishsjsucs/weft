// Narrated, approval-gated tasks (the cursor assistant's task lane; additive). A task is an ordinary chat run in mode
// "task": it reads with chat's reads and changes things only through chat's proposal tools, and it never has a
// presentation tool. What the person watches is derived by code, here, from the run's own settled tool steps: each
// step becomes a scene (open a record's page and ring it, open a list and ring the rows it returned, ring the subject
// of a proposal, or stay where the page is with a caption). Captions are code words filled only from trusted result
// fields (CAPTION_FIELDS); the model's one-line "why" beside a batch is shown under a caption only when it passed the
// grounding check (a narration verify row) in an untainted run. When the task files proposals the run waits and the
// show ends on the Inbox finale: the cards it filed, ringed, with code facts and a grounded line per card.
//
// Pure: the server (the SSE route and the trace, which then check every scene against the viewer's grants, read scope
// and the proposals they may see) and the client's presenter share it. Types, constants and pure helpers only.
import { checkRoute, ENTITY_RE, queryProblem, ASSIST_QUERY_KEYS, recordReadOf, splitRoute } from "./assist";
import type { ApprovalCardW3 } from "../wave3";

export type SceneKind = "record" | "list" | "proposed" | "refused" | "stay";
/** What a scene rings once its route is open: a known anchor (with its params), or the rows of up to three records. */
export type SceneRing = { anchor: string; params: Record<string, string> } | { entityIds: string[] };
export const SCENE_RING_MAX = 3;
/** Page moves per segment; later scenes become caption lines. */
export const SCENE_MOVES_MAX = 8;

export interface Scene {
  /** `${runId}:${n}`: n is the tool step's number (the first step's, for a merged scene). */
  key: string;
  n: number;
  /** The task segment the step belongs to (0 for the first; each decision wake starts the next). */
  segment: number;
  kind: SceneKind;
  /** The registry name of the read (or write) the step ran. */
  tool: string;
  /** The page to open (path and the ASSIST_QUERY_KEYS keys only, as checkRoute accepts it), or null to stay. */
  route: string | null;
  ring: SceneRing | null;
  /** Code words, from trusted result fields only. */
  caption: string;
  /** The step number of the grounded narration verify row for this step's batch, or null. */
  narrationRef: number | null;
  dwellMs: number;
}

/** A settled run step as the scene derivation reads it (RunStepRow, or the same fields from the SSE frame). */
export interface SceneStep { n: number; parentN?: number | null; kind: string; stage?: string; toolName: string | null; toolArgs: unknown; outcome: string | null; result: unknown }

export interface SceneContext {
  runId: string;
  hosted?: boolean;
  segment?: number;
  /** What the server knows of the proposals the run filed: subject and headline (stored preview, never model text). */
  proposals?: Readonly<Record<string, { subjectRef: string | null; headline: string }>>;
  /** Grounded narration rows by the model step they narrate (verify parentN to its own n). */
  narrations?: ReadonlyMap<number, number>;
}

// ---- pacing ---------------------------------------------------------------------------------------------------

export const DWELL = { baseMs: 1_600, perCharMs: 40, minMs: 1_600, maxMs: 4_500 } as const;
/** dwell = clamp(1600 + 40 ms x (caption + narration) characters, 1600, 4500). */
export function dwellFor(caption: string, narration: string | null = null): number {
  const chars = caption.length + (narration?.length ?? 0);
  return Math.min(DWELL.maxMs, Math.max(DWELL.minMs, DWELL.baseMs + DWELL.perCharMs * chars));
}

// ---- record links ----------------------------------------------------------------------------------------------

/**
 * The kinds whose page reads its link key and rings the record's row (apps/web data-entity-id): every kind with a
 * record page or link key. A kind added to the manifest before its page reads the key yields a stay scene until its
 * page lands, so a scene never opens a page that would not show the record.
 */
export const SCENE_LINKS_LANDED: readonly string[] = ["wrk_", "pay_", "exp_", "ntc_", "ofb_", "prp_", "rt_", "tor_", "offr_", "doc_", "act_", "rtr_", "fil_", "txa_"];

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
/** A dotted path into a value; a digit segment indexes a list ("proposals.0.headline"). */
const at = (o: unknown, path: string): unknown => {
  let v: unknown = o;
  for (const k of path.split(".")) {
    if (Array.isArray(v) && /^[0-9]+$/.test(k)) { v = v[Number(k)]; continue; }
    if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
    v = Object.hasOwn(v, k) ? (v as Record<string, unknown>)[k] : undefined;
  }
  return v;
};
const firstId = (o: unknown, paths: readonly string[], prefix: string): string | null => {
  for (const p of paths) { const v = str(at(o, p)); if (v && v.startsWith(prefix) && ENTITY_RE.test(v)) return v; }
  return null;
};

/**
 * The page that shows a record, by its id and the read's data (a document's page is its worker's, a routine run's is
 * its routine's), checked by checkRoute; null when the kind has no page or the data does not name what it needs.
 */
export function recordRoute(id: string, data: unknown, opts: { hosted?: boolean } = {}): string | null {
  const p = recordReadOf(id)?.prefix ?? /^([a-z]{2,5}_)/.exec(id)?.[1] ?? null;
  if (!p || !ENTITY_RE.test(id)) return null;
  const q = (path: string, params: Record<string, string>) => `${path}?${new URLSearchParams(params).toString()}`;
  let route: string | null = null;
  switch (p) {
    case "wrk_": route = `/app/people/${id}`; break;
    case "pay_": route = `/app/payroll/${id}`; break;
    case "ofb_": route = `/app/offboarding/${id}`; break;
    case "rt_": route = `/app/routines/${id}`; break;
    case "exp_": route = q("/app/expenses", { expense: id }); break;
    case "ntc_": route = q("/app/compliance", { notice: id }); break;
    case "prp_": route = q("/app/inbox", { proposal: id }); break;
    case "tor_": route = q("/app/time-off", { request: id }); break;
    case "offr_": route = q("/app/people", { tab: "offers", offer: id }); break;
    case "act_": route = q("/app/audit", { entry: id }); break;
    case "fil_": route = q("/app/compliance", { tab: "filings", filing: id }); break;
    case "txa_": route = q("/app/compliance", { tab: "registrations", account: id }); break;
    case "doc_": {
      const w = firstId(data, ["document.workerId", "document.worker_id", "workerId", "worker_id"], "wrk_");
      route = w ? q(`/app/people/${w}`, { tab: "documents", doc: id }) : null;
      break;
    }
    case "rtr_": {
      const rt = firstId(data, ["run.routine_id", "routine_run.routine_id", "routine_id"], "rt_");
      route = rt ? q(`/app/routines/${rt}`, { run: id }) : null;
      break;
    }
    default: route = null;
  }
  if (!route) return null;
  const c = checkRoute(route, opts);
  return c.ok ? c.route : null;
}

/** The record kinds a list or a record read names in its data, in order (ids under an id key: id, *_id, *Id). */
export function idsInData(v: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 6 || out.length > 60 || !v || typeof v !== "object") return out;
  if (Array.isArray(v)) { for (const x of v) idsInData(x, out, depth + 1); return out; }
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (typeof x === "string" && (k === "id" || k.endsWith("_id") || k.endsWith("Id")) && ENTITY_RE.test(x) && !out.includes(x)) out.push(x);
  }
  for (const x of Object.values(v as Record<string, unknown>)) if (x && typeof x === "object") idsInData(x, out, depth + 1);
  return out;
}

// ---- the scene table --------------------------------------------------------------------------------------------

/**
 * How each read plays. record: one record (its page, ringed); list: a list page with up to three of the rows it
 * returned ringed (`page`; `filters` are the args a page keeps as list filters, each passed only when it fits the
 * page's QueryShape); stay: no move, a caption only (reports, memory, rates, routed reads with no record page, and the
 * presentation tools). A write that filed a proposal plays as proposed, a refusal as refused, whatever the tool.
 */
export type SceneSpec =
  | { kind: "record"; prefix: string | null; arg: string | null }
  | { kind: "list"; page: string; prefix: string; filters?: Readonly<Record<string, string>> }
  | { kind: "stay" };
const rec = (prefix: string | null, arg: string | null): SceneSpec => ({ kind: "record", prefix, arg });
const list = (page: string, prefix: string, filters?: Record<string, string>): SceneSpec => ({ kind: "list", page, prefix, ...(filters ? { filters } : {}) });
const stay: SceneSpec = { kind: "stay" };

export const SCENES: Readonly<Record<string, SceneSpec>> = Object.freeze({
  // records
  "records.get": rec(null, "id"),
  "people.get": rec("wrk_", "worker_id"),
  "payroll.get_run": rec("pay_", "run_id"),
  "expenses.get": rec("exp_", "expense_id"),
  "notices.get": rec("ntc_", "notice_id"),
  "documents.get": rec("doc_", "document_id"),
  "offboarding.get_case": rec("ofb_", "case_id"),
  "proposals.get": rec("prp_", "proposal_ids"),
  "tax.get_filing": rec("fil_", "filing_id"),
  "time_off.get_request": rec("tor_", "request_id"),
  "documents.get_offer": rec("offr_", "offer_id"),
  "routines.get": rec("rt_", "routine_id"),
  "routines.get_run": rec("rtr_", "routine_run_id"),
  "actions.get_entry": rec("act_", "action_id"),
  // lists
  "people.search": list("/app/people", "wrk_"),
  "expenses.list": list("/app/expenses", "exp_", { band: "filter.band", category: "filter.category" }),
  "time_off.list_requests": list("/app/time-off", "tor_"),
  "payroll.list_runs": list("/app/payroll", "pay_"),
  "actions.list": list("/app/audit", "act_"),
  "proposals.list": list("/app/inbox", "prp_"),
  "notices.list": list("/app/compliance?tab=notices", "ntc_"),
  // stay
  "reports.query": stay, "memory.search": stay, "memory.read": stay, "tax.get_rates": stay, "tax.list_registrations": stay,
  "time_off.get_balance": stay, "time_off.team_calendar": stay, "benefits.list_findings": stay, "integrations.list_sync_items": stay,
  "integrations.status": stay, "contractors.list_payouts": stay, "agent.read_artifact": stay, "actions.get_run": stay, "comms.post_update": stay,
  "tasks.brief": stay,
  // the reads routed by domain or page (wave3.ts CHAT_DOMAIN_ROUTES)
  "offboarding.list_cases": stay, "payroll.get_paycheck": stay, "time_off.list_policies": stay, "benefits.list_open_enrollment": stay,
  "benefits.list_windows": stay, "training.list_assignments": stay, "it.list_devices": stay, "it.list_accounts": stay, "offers.list": stay,
  "handoffs.list": stay, "routines.list": stay, "routines.gallery": stay, "settings.permission_matrix": stay, "compliance.calendar": stay,
  "tax.list_filings": stay, "reports.breakdown": stay,
  "ui.point": stay, "ui.navigate": stay, "ui.show": stay, "ui.say": stay, "ui.handoff": stay, "ui.steps": stay,
  // proposal tools: their outcome plays (proposed or refused); a done write would stay
  "payroll.propose_off_cycle": stay, "expenses.decide": stay, "time_off.decide": stay,
});

// ---- captions ---------------------------------------------------------------------------------------------------

/**
 * Code captions per tool: `text` with {slots} filled from CAPTION_FIELDS, or `plain` when a slot's field is missing.
 * Every slot's field is a trusted output field (a unit test checks that none is one of the tool's untrustedFields), and
 * a name keeps no "(wrk_...)" id after it.
 */
export const CAPTIONS: Readonly<Record<string, { text: string; plain: string }>> = Object.freeze({
  "people.get": { text: "Reading {name}'s record", plain: "Reading a person's record" },
  "payroll.get_run": { text: "Looking at the {payday} pay run: {flagged} paychecks need review", plain: "Looking at a pay run" },
  "expenses.get": { text: "Checking the {money} {category} expense from {name}", plain: "Checking an expense" },
  "notices.get": { text: "Reading the {kind} notice from {agency}", plain: "Reading an agency notice" },
  "documents.get": { text: "Reading the document: {status}", plain: "Reading a document" },
  "offboarding.get_case": { text: "Looking at the offboarding case: {status}", plain: "Looking at an offboarding case" },
  "proposals.get": { text: "Reading the approval card: {headline}", plain: "Reading approval cards" },
  "tax.get_filing": { text: "Reading the {form} filing for {period}", plain: "Reading a filing" },
  "time_off.get_request": { text: "Checking {name}'s time-off request: {status}", plain: "Checking a time-off request" },
  "documents.get_offer": { text: "Reading the offer for {title}: {status}", plain: "Reading an offer" },
  "routines.get": { text: "Reading the routine {name}", plain: "Reading a routine" },
  "routines.get_run": { text: "Reading a run of a routine: {status}", plain: "Reading a routine's run" },
  "actions.get_entry": { text: "Reading audit entry {seq}: {command}", plain: "Reading an audit entry" },
  "people.search": { text: "Looking people up", plain: "Looking people up" },
  "expenses.list": { text: "Listing expenses: {count} found", plain: "Listing expenses" },
  "time_off.list_requests": { text: "Listing time-off requests: {count} found", plain: "Listing time-off requests" },
  "payroll.list_runs": { text: "Listing pay runs", plain: "Listing pay runs" },
  "actions.list": { text: "Reading the audit log", plain: "Reading the audit log" },
  "proposals.list": { text: "Listing approval cards: {count} found", plain: "Listing approval cards" },
  "notices.list": { text: "Listing agency notices: {count} found", plain: "Listing agency notices" },
  "reports.query": { text: "Running a report", plain: "Running a report" },
  "memory.search": { text: "Searching company memory", plain: "Searching company memory" },
  "memory.read": { text: "Reading a memory note", plain: "Reading a memory note" },
  "tax.get_rates": { text: "Reading the tax rates", plain: "Reading the tax rates" },
  "tax.list_registrations": { text: "Reading the tax registrations", plain: "Reading the tax registrations" },
  "time_off.get_balance": { text: "Checking a time-off balance", plain: "Checking a time-off balance" },
  "time_off.team_calendar": { text: "Reading the team calendar", plain: "Reading the team calendar" },
  "benefits.list_findings": { text: "Reading the benefits reconciliation", plain: "Reading the benefits reconciliation" },
  "integrations.list_sync_items": { text: "Reading the integration sync items", plain: "Reading the integration sync items" },
  "integrations.status": { text: "Checking the integrations", plain: "Checking the integrations" },
  "contractors.list_payouts": { text: "Reading the contractor payouts", plain: "Reading the contractor payouts" },
  "agent.read_artifact": { text: "Paging through a saved result", plain: "Paging through a saved result" },
  "actions.get_run": { text: "Reading what an agent run did", plain: "Reading what an agent run did" },
  "tasks.brief": { text: "Picking up: {approved} approved, {denied} denied", plain: "Picking up the task" },
  "offboarding.list_cases": { text: "Listing offboarding cases", plain: "Listing offboarding cases" },
  "payroll.get_paycheck": { text: "Reading a paycheck's lines", plain: "Reading a paycheck's lines" },
  "time_off.list_policies": { text: "Reading the time-off policies", plain: "Reading the time-off policies" },
  "benefits.list_open_enrollment": { text: "Reading open enrollment", plain: "Reading open enrollment" },
  "benefits.list_windows": { text: "Reading the enrollment windows", plain: "Reading the enrollment windows" },
  "training.list_assignments": { text: "Reading the training assignments", plain: "Reading the training assignments" },
  "it.list_devices": { text: "Reading the company devices", plain: "Reading the company devices" },
  "it.list_accounts": { text: "Reading the IT accounts", plain: "Reading the IT accounts" },
  "offers.list": { text: "Listing offers", plain: "Listing offers" },
  "handoffs.list": { text: "Reading the hand-off cases", plain: "Reading the hand-off cases" },
  "routines.list": { text: "Listing the routines", plain: "Listing the routines" },
  "routines.gallery": { text: "Reading the routine gallery", plain: "Reading the routine gallery" },
  "settings.permission_matrix": { text: "Reading the permissions", plain: "Reading the permissions" },
  "compliance.calendar": { text: "Reading the compliance calendar", plain: "Reading the compliance calendar" },
  "tax.list_filings": { text: "Reading the tax filings", plain: "Reading the tax filings" },
  "reports.breakdown": { text: "Running a report breakdown", plain: "Running a report breakdown" },
});

/**
 * The trusted output field behind each caption slot, per tool (a dotted path into the read's data). Never a field the
 * tool lists as untrusted: a merchant, a purpose, a note or a notice body never reaches a caption.
 */
export const CAPTION_FIELDS: Readonly<Record<string, Readonly<Record<string, string>>>> = Object.freeze({
  "people.get": { name: "worker.name" },
  "payroll.get_run": { payday: "payday", flagged: "counts.needs_review" },
  "expenses.get": { money: "expense.amount_display", category: "expense.category", name: "expense.worker" },
  "notices.get": { kind: "notice.kind", agency: "notice.agency_label" },
  "documents.get": { status: "document.status" },
  "offboarding.get_case": { status: "status" },
  "proposals.get": { headline: "proposals.0.headline" },
  "tax.get_filing": { form: "filing.form", period: "filing.period" },
  "time_off.get_request": { name: "request.workerName", status: "request.status" },
  "documents.get_offer": { title: "offer.title", status: "offer.status" },
  "routines.get": { name: "routine.name" },
  "routines.get_run": { status: "run.status" },
  "actions.get_entry": { seq: "entry.seq", command: "entry.command" },
  "expenses.list": { count: "count" },
  "time_off.list_requests": { count: "count" },
  "proposals.list": { count: "count" },
  "notices.list": { count: "count" },
  "tasks.brief": { approved: "counts.approved", denied: "counts.denied" },
});

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/**
 * "Lena Brooks (wrk_0026)" reads "Lena Brooks"; underscored enums read as words ("needs_review" reads "needs review");
 * a calendar date reads as words ("2026-10-30" reads "October 30").
 */
function slotText(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v !== "string") return null;
  // A value the executor wrapped as untrusted (a tainted proposal's headline) never fills a slot: the plain words do.
  if (/<untrusted\b/i.test(v)) return null;
  const d = /^\d{4}-(\d{2})-(\d{2})$/.exec(v.trim());
  if (d && Number(d[1]) >= 1 && Number(d[1]) <= 12) return `${MONTHS[Number(d[1]) - 1]} ${Number(d[2])}`;
  const t = v.replace(/\s*\((?:[a-z]{2,5}_[A-Za-z0-9_:]+)\)\s*$/, "").replace(/\s+/g, " ").trim();
  if (!t || t.length > 80) return null;
  return /^[a-z]+(?:_[a-z]+)+$/.test(t) ? t.replace(/_/g, " ") : t;
}

/** The caption a settled read gets: its text with every slot filled from a trusted field, else its plain words. */
export function captionFor(tool: string, data: unknown): string {
  const c = CAPTIONS[tool];
  if (!c) return "Reading a record";
  // A reply after a question (no card decided) picks the task up with no counts to give.
  if (tool === "tasks.brief" && !Number(at(data, "counts.approved")) && !Number(at(data, "counts.denied"))) return c.plain;
  const fields = CAPTION_FIELDS[tool] ?? {};
  let missing = false;
  const text = c.text.replace(/\{(\w+)\}/g, (_m, slot: string) => {
    const path = fields[slot];
    const v = path ? slotText(at(data, path)) : null;
    if (v === null) { missing = true; return ""; }
    return v;
  });
  return missing ? c.plain : text;
}

/** The caption of a refusal, by its code: fixed words, never the refusal's message. */
export const REFUSAL_CAPTIONS: Readonly<Record<string, string>> = Object.freeze({
  UNKNOWN_REFERENCE: "Looked for a record that is not there or not yours to open.",
  NOT_PERMITTED: "That needs a person; it was not done.",
  TAINTED_WRITE: "That change needs a person, since this task read untrusted text.",
  DOMAIN_DUPLICATE_PROPOSAL: "That change was already decided; it was not filed again.",
  DOMAIN_ALREADY_PENDING: "That card already waits for a person; nothing new was filed.",
  INVALID_INPUT: "A call had the wrong shape; trying again.",
  UNAVAILABLE: "That tool is not part of this task.",
  OVER_CEILING: "That is over the limit the agent may propose.",
  CALL_BUDGET: "Too many calls in one step; the rest wait.",
});
export const REFUSAL_CAPTION_DEFAULT = "That call was refused; it changed nothing.";
export const ERRORS_CAPTION = "A read failed; trying another way.";
export const NOT_OPEN_CAPTION = "Looked at a record you cannot open.";
export const HOLD_CAPTION = "Working out what to check next";
export const moreCaption = (n: number): string => `Read ${n} more record${n === 1 ? "" : "s"}`;
export const proposedCaption = (headline: string): string => `Proposed for your approval: ${headline}`;

// ---- derivation ---------------------------------------------------------------------------------------------------

const registryName = (wire: string): string => wire.replace("__", ".");
const outcomeOf = (s: SceneStep) => (s.result as { outcome?: { ok?: boolean; status?: string; data?: unknown; proposalId?: string; title?: string; refusal?: { code?: string } } } | null)?.outcome;
const codeIssued = (s: SceneStep) => (s.result as { codeIssued?: boolean } | null)?.codeIssued === true;

/** A list page's link: the page plus the filters its args name that fit the page's own QueryShapes. */
export function listRoute(spec: Extract<SceneSpec, { kind: "list" }>, args: unknown, hosted: boolean): string | null {
  const { path, query } = splitRoute(spec.page);
  const params = new URLSearchParams(query ?? "");
  const keys = ASSIST_QUERY_KEYS[path] ?? {};
  for (const [arg, key] of Object.entries(spec.filters ?? {})) {
    const v = at(args, arg);
    const shape = Object.hasOwn(keys, key) ? keys[key] : undefined;
    if (typeof v === "string" && shape && !queryProblem(shape, v)) params.set(key, v);
  }
  const q = params.toString();
  const c = checkRoute(q ? `${path}?${q}` : path, { hosted });
  return c.ok ? c.route : null;
}

/**
 * One settled tool_call step as a scene, or null (an error, a step that is not a dispatched tool call). Ids come from
 * the read's data (a failed or empty read never moves the page); a code-issued step stays.
 */
export function sceneFor(step: SceneStep, ctx: SceneContext): Scene | null {
  if (step.kind !== "tool_call" || !step.toolName) return null;
  const tool = registryName(step.toolName);
  const o = outcomeOf(step);
  const base = { key: `${ctx.runId}:${step.n}`, n: step.n, segment: ctx.segment ?? 0, tool, narrationRef: step.parentN != null ? ctx.narrations?.get(step.parentN) ?? null : null };
  const make = (kind: SceneKind, route: string | null, ring: SceneRing | null, caption: string): Scene => ({ ...base, kind, route, ring, caption, dwellMs: dwellFor(caption) });
  if (step.outcome === "error" || !o) return null;
  if (step.outcome?.startsWith("pending:")) {
    const id = step.outcome.slice("pending:".length);
    const p = ctx.proposals?.[id];
    const headline = p?.headline ?? o.title ?? "a change";
    // A proposal's subject is stored as "kind:id" ("expense:exp_0002"); the id is what its page opens and rings.
    const raw = p?.subjectRef?.split(":").pop() ?? null;
    const subject = raw && ENTITY_RE.test(raw) ? raw : null;
    const route = subject && SCENE_LINKS_LANDED.some((x) => subject.startsWith(x)) ? recordRoute(subject, null, ctx) : null;
    return make("proposed", route, route && subject ? { entityIds: [subject] } : null, proposedCaption(headline));
  }
  if (o.ok === false) return make("refused", null, null, REFUSAL_CAPTIONS[o.refusal?.code ?? ""] ?? REFUSAL_CAPTION_DEFAULT);
  if (o.status !== "done") return null;
  const spec = SCENES[tool] ?? stay;
  // records.get carries the kind it resolved to; its caption is that read's.
  const resolved = tool === "records.get" ? str((step.result as { resolvedTool?: unknown } | null)?.resolvedTool) ?? str(at(o.data, "read")) : null;
  const captionTool = resolved ?? tool;
  const caption = captionFor(captionTool, o.data);
  if (codeIssued(step) || spec.kind === "stay") return make("stay", null, null, caption);
  if (spec.kind === "list") {
    const route = listRoute(spec, step.toolArgs, !!ctx.hosted);
    const ids = idsInData(o.data).filter((x) => x.startsWith(spec.prefix)).slice(0, SCENE_RING_MAX);
    return make("list", route, ids.length ? { entityIds: ids } : null, caption);
  }
  // A record: the id the call asked for, found again in what it returned (or the first of its kind there).
  const asked = spec.arg ? at(step.toolArgs, spec.arg) : null;
  const askedIds = (Array.isArray(asked) ? asked : [asked]).filter((x): x is string => typeof x === "string");
  const found = idsInData(o.data);
  const prefix = spec.prefix ?? (askedIds[0] ? recordReadOf(askedIds[0])?.prefix ?? null : null);
  const ids = askedIds.filter((x) => found.includes(x));
  const id = ids[0] ?? (prefix ? found.find((x) => x.startsWith(prefix)) ?? null : null);
  if (!id || !prefix || !SCENE_LINKS_LANDED.some((x) => id.startsWith(x))) return make("stay", null, null, caption);
  let route: string | null;
  if (prefix === "prp_" && ids.length > 1) {
    const c = checkRoute(`/app/inbox?proposals=${ids.slice(0, 6).join(",")}`, ctx);
    route = c.ok ? c.route : null;
  } else {
    // records.get carries the route the executor built for the record it resolved; it is checked again here.
    const own = tool === "records.get" ? str(at(o.data, "route")) : null;
    const c = own ? checkRoute(own, ctx) : null;
    route = c?.ok ? c.route : recordRoute(id, o.data, ctx);
  }
  if (!route) return make("stay", null, null, caption);
  // A pay run's scene rings the paychecks its read flagged (their rows end in the worker's id), not the run's header.
  const flagged = prefix === "pay_" ? flaggedWorkers(o.data) : [];
  return make("record", route, { entityIds: (flagged.length ? flagged : ids.length ? ids : [id]).slice(0, SCENE_RING_MAX) }, caption);
}

/** The workers of a pay run read's flagged paychecks, in the read's order. */
function flaggedWorkers(data: unknown): string[] {
  const rows = at(data, "flagged");
  if (!Array.isArray(rows)) return [];
  const out: string[] = [];
  for (const r of rows) {
    const w = firstId(r, ["worker_id", "flags.0.evidence.worker_id"], "wrk_") ?? /\((wrk_[0-9]{4,6})\)\s*$/.exec(str(at(r, "worker")) ?? "")?.[1] ?? null;
    if (w && !out.includes(w)) out.push(w);
  }
  return out;
}

/**
 * Scenes of a run's steps, in order, with the segment each belongs to (each terminal row ends one), the narration
 * refs, and the error rule (no scene for an error; after two, one caption). Coalesced and capped per segment.
 */
export function scenesOf(steps: readonly SceneStep[], ctx: Omit<SceneContext, "segment" | "narrations"> & { tainted?: boolean }): Scene[] {
  const narrations = new Map<number, number>();
  if (!ctx.tainted) {
    for (const s of steps) {
      const r = s.result as { narration?: unknown; grounded?: unknown } | null;
      if (s.kind === "verify" && s.stage === "post" && s.parentN != null && typeof r?.narration === "string" && r.grounded === true) narrations.set(s.parentN, s.n);
    }
  }
  const out: Scene[] = [];
  let segment = 0;
  let errors = 0;
  let erroredCaption = false;
  for (const s of steps) {
    if (s.stage === "terminal") { segment++; errors = 0; erroredCaption = false; continue; }
    if (s.kind !== "tool_call") continue;
    if (s.outcome === "error") {
      errors++;
      if (errors >= 2 && !erroredCaption) {
        erroredCaption = true;
        out.push({ key: `${ctx.runId}:${s.n}`, n: s.n, segment, kind: "stay", tool: registryName(s.toolName ?? ""), route: null, ring: null, caption: ERRORS_CAPTION, narrationRef: null, dwellMs: dwellFor(ERRORS_CAPTION) });
      }
      continue;
    }
    const scene = sceneFor(s, { ...ctx, segment, narrations });
    if (scene) out.push(scene);
  }
  return coalesce(out);
}

const ringIds = (r: SceneRing | null): string[] => (r && "entityIds" in r ? r.entityIds : []);

/**
 * Consecutive scenes on one route merge (their rings add up to three); within a segment at most SCENE_MOVES_MAX
 * scenes move the page, and the rest become caption lines ("Read 5 more records") with no move.
 */
export function coalesce(scenes: readonly Scene[]): Scene[] {
  const merged: Scene[] = [];
  for (const s of scenes) {
    const prev = merged.at(-1);
    if (prev && s.route && prev.route === s.route && prev.segment === s.segment && (s.kind === "record" || s.kind === "list") && (prev.kind === "record" || prev.kind === "list")) {
      const ids = [...new Set([...ringIds(prev.ring), ...ringIds(s.ring)])].slice(0, SCENE_RING_MAX);
      merged[merged.length - 1] = { ...prev, ring: ids.length ? { entityIds: ids } : prev.ring, caption: s.caption, narrationRef: s.narrationRef ?? prev.narrationRef, dwellMs: dwellFor(s.caption) };
      continue;
    }
    merged.push(s);
  }
  const out: Scene[] = [];
  const moves = new Map<number, number>();
  const skipped = new Map<number, Scene[]>();
  for (const s of merged) {
    if (!s.route) { out.push(s); continue; }
    const m = moves.get(s.segment) ?? 0;
    if (m < SCENE_MOVES_MAX) { moves.set(s.segment, m + 1); out.push(s); continue; }
    skipped.set(s.segment, [...(skipped.get(s.segment) ?? []), s]);
  }
  for (const [segment, rest] of skipped) {
    const last = rest.at(-1)!;
    const caption = moreCaption(rest.length);
    const line: Scene = { ...last, kind: "stay", route: null, ring: null, caption, narrationRef: null, dwellMs: dwellFor(caption) };
    const i = out.findLastIndex((x) => x.segment === segment);
    out.splice(i + 1, 0, line);
  }
  return out;
}

// ---- the Inbox finale --------------------------------------------------------------------------------------------

/** "[prp_0012] Approves Lena Brooks's meal expense so it is paid on Oct 30": one per card the run filed. */
export const PER_CARD_RE = /^\s*\[(prp_[0-9]{4,6})\]\s*(.+?)\s*$/;
export const NEXT_RE = /^\s*Next:\s*(.+?)\s*$/i;

/**
 * The answer's per-card lines and its Next line, parsed by code after the answer passed grounding: only ids this run
 * filed count; their lines leave the answer (shown on the cards instead) with the ids stripped. Unparsed lines stay.
 */
export function parseFinaleLines(answer: string, filed: readonly string[]): { perCard: Record<string, string>; after: string | null; rest: string } {
  const perCard: Record<string, string> = {};
  let after: string | null = null;
  const rest: string[] = [];
  // A Next line the model ran onto the end of the last card's line still starts its own line; a line shown on its own
  // (a beat, the Next words) carries no citation marker, which only the answer renders.
  const uncited = (t: string) => t.replace(/\s*\[res_[A-Za-z0-9_]+\]/g, "").trim();
  for (const line of answer.replace(/([.!?])[ \t]+(Next:)/g, "$1\n$2").split(/\r?\n/)) {
    const m = PER_CARD_RE.exec(line);
    if (m && filed.includes(m[1]!) && !perCard[m[1]!]) { perCard[m[1]!] = uncited(m[2]!).slice(0, 240); continue; }
    const n = NEXT_RE.exec(line);
    if (n && after === null) { after = uncited(n[1]!).slice(0, 240); continue; }
    rest.push(line);
  }
  return { perCard, after, rest: rest.join("\n").replace(/\n{3,}/g, "\n\n").trim() };
}

/**
 * A decision's reason code as any read or notice may carry it: one code-shaped token (EXPIRED, SUPERSEDED, a failure
 * code, a reason the Inbox offers such as not_needed). The decide route takes any string up to 64 characters from
 * whoever decides, often not the task's person, so anything with spaces or punctuation is their free text: the reads
 * (proposals.get, proposals.list, tasks.brief) return null for it, as they leave out the decision note.
 */
export const REASON_CODE_RE = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;
export const reasonCodeOf = (v: unknown): string | null => (typeof v === "string" && REASON_CODE_RE.test(v) ? v : null);

/**
 * Where a run's untrusted text came from, in words, by the kind before the colon of its taint source ("time_off:usr_x"
 * reads "a note an employee wrote on a time-off request"); a person reads where the text came from, not a row id.
 */
export const TAINT_KIND_WORDS: Readonly<Record<string, string>> = Object.freeze({
  chat: "a chat message someone posted",
  notice: "the text of an agency notice",
  notices: "the text of an agency notice",
  worker: "text a person entered on their own record",
  artifact: "a saved result that holds untrusted text",
  memory: "a memory note marked untrusted",
  suggestion: "a suggestion filed by a run that read untrusted text",
  routine: "the routine run that started it, which read untrusted text",
  run: "the run that started it, which read untrusted text",
  thread: "an earlier turn of this conversation, which read untrusted text",
  expenses: "text an employee entered on an expense claim",
  time_off: "a note an employee wrote on a time-off request",
  onboarding: "text a new hire entered in the portal",
  offer: "text from a candidate's offer",
  documents: "text from an uploaded document",
  integrations: "data an outside system sent",
  // The cursor assistant: text people typed that was on the screen (selected, under the pointer, or in a record).
  screen: "text people typed that was on the screen",
  // Narrated tasks' reads: a card a tainted run filed (proposals.get, proposals.list, tasks.brief: proposal:<id>), and
  // a routine's instructions or a routine run's summary (routines.get, routines.get_run: routines:<id>).
  proposal: "a card filed by a run that read untrusted text",
  routines: "a routine's instructions or a routine run's summary",
});
/** One taint source (or several, comma-separated) in words; an unknown kind reads as text from outside Weft. */
export function taintWords(src: string | null | undefined): string {
  const s = (src ?? "").trim();
  if (s.includes(",")) return [...new Set(s.split(/,\s*/).filter(Boolean).map(taintWords))].join(" and ");
  if (!s || s === "external") return "content from outside Weft";
  if (s === "mcp") return "a request from an outside MCP client";
  const kind = s.includes(":") ? s.slice(0, s.indexOf(":")) : s.split(".")[0]!;
  return Object.hasOwn(TAINT_KIND_WORDS, kind) ? TAINT_KIND_WORDS[kind]! : "untrusted text from outside Weft";
}

/** The finale's code lines (spec 7.5): never model text. */
/**
 * Why a narrated task stopped for a budget, as code records it on the terminal row (`stop`): its step cap, its rounds,
 * its spend cap, the day's (or the visitor's) spend limit, or the time one segment may take.
 */
export type TaskStopWhy = "steps" | "rounds" | "spend" | "day" | "live" | "time";
export const TASK_STOP_WORDS: Readonly<Record<TaskStopWhy, string>> = Object.freeze({
  steps: "this task used its steps",
  rounds: "this task used its rounds",
  spend: "this task reached its spend cap",
  day: "today's spend limit was reached",
  // The cumulative cap on live model spend (WEFT_LIVE_USD_CAP): it never resets, so it is not the day's limit.
  live: "the workspace's total model spend limit was reached",
  time: "this round ran out of time",
});

/** Rounds a task may take: the first segment and MAX_REQUEUES (2) wakes (packages/agent/src/loop.ts). */
export const TASK_ROUNDS = 3;
/** Whether a task is on its last round: deciding its cards ends it, and Continue now has no round to start. */
export const lastRound = (t: { round: number; rounds: number } | null | undefined): boolean => !!t && t.round >= t.rounds;

export const FINALE_COPY = {
  decideHere: "You decide here",
  approverDecides: (name: string) => `${name} decides this.`,
  selfApproval: "You filed the request, so someone else approves it.",
  tainted: (source: string) => `Approve is off because this task read untrusted text: ${taintWords(source)}. Check it and deny, or make the change yourself.`,
  toFinish: (n: number) => `To finish: decide ${n === 1 ? "this card" : `these ${n} cards`}.`,
  continues: "I continue when you decide, or press Continue now",
  lastRound: "This was the last round: decide these cards and the task ends here. The rest is yours to finish.",
  proposeOff: "Proposing changes is off in Settings, so I only looked.",
  round: (round: number, rounds: number) => `Round ${round} of ${rounds}`,
  chip: (n: number) => `${n} ${n === 1 ? "change waits" : "changes wait"} in the Inbox. Show me.`,
  stopped: (reason: string) => `I stopped here: ${reason}. Continue in Agent.`,
  accessChanged: "Your access changed, so a person should take it from here.",
  pausedRate: "Paused: too many runs in the last minute. Continue",
  pausedDay: "Paused: today's limit. Continue",
  pausedAgent: "Paused: the agent is paused right now. Continue",
  queuedBehind: (n: number) => `Queued behind ${n} run${n === 1 ? "" : "s"}`,
  decidedCard: "The agent continues this task.",
} as const;

/** How each proposal of a task ended, in code words (the done ending's outcome lines). */
export const OUTCOME_LINES: Readonly<Record<string, string>> = Object.freeze({
  executed: "Approved and executed", approved: "Approved", denied: "Denied", expired: "Expired", superseded: "Replaced by a newer proposal", failed: "Approved, but it failed when it ran", pending: "Still waiting",
});

/** The Inbox finale of a task segment that ended waiting (the trace's `finale`). */
export interface TaskFinale {
  runId: string;
  /** 1-based: the segment that ended waiting. */
  round: number;
  roundsLeft: number;
  /** Still pending, filed by this run, in the order filed, only those the viewer may see. */
  proposalIds: string[];
  cards: ApprovalCardW3[];
  /** The grounded per-card line for each id, from the answer's "[prp_...]" lines. */
  perCard: Record<string, string>;
  /** The grounded "Next:" line. */
  after: string | null;
  /** The answer without the parsed lines. */
  answer: string | null;
  /** The Inbox link that rings exactly this round's cards. */
  route: string | null;
  /** Code lines for cards a person cannot approve from here (another approver, self approval, taint), by id. */
  notes: Record<string, string>;
}

/** A task run's state for the client (the trace's `task`): its mode, round, the code words for a pause or a stop. */
export interface TaskInfo {
  mode: "task";
  round: number;
  rounds: number;
  /** Proposing is on for this run (it got the act list). */
  canPropose: boolean;
  state: "working" | "waiting" | "needs_reply" | "paused" | "done" | "stopped";
  /** Code words for a pause (admission refused, spend headroom) or an escalation, or null. */
  note: string | null;
  /** Code outcome lines per proposal once decided ("Approved and executed"). */
  outcomes: Record<string, string>;
  /** The run this one continues (a reply after needs_reply). */
  continuesRunId: string | null;
}

/**
 * The step frame the SSE route sends for a task run: the step row itself (after the redactor) with its scene as one
 * optional field when it has one, so a client that does not read scenes reads the row exactly as before.
 */
export type TaskStepFrame<S extends object = Record<string, unknown>> = S & { scene?: Scene };
