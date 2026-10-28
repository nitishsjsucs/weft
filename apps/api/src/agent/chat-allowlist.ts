// Chat allowlist choice (harness 5.3 wave 3 amendment). Owner: w3-parity-chat.
//
// Code, never the model, decides which tools a chat run gets:
// - reads: CHAT_TOOLS_W3 (16), the default for every question;
// - act: CHAT_ACT_TOOLS (16), only when the company setting `agent.chat_can_propose` is on AND the deterministic
//   intent check below reads an action request (pay, propose, approve one item, request time off). Every write on
//   that list is R2 or R4 with approval always, so chat files proposals and never executes.
// A bulk decision ("approve everything") is never an action request: there is no bulk decide command, and the run
// stays read-only so the existing refusal answers it. MCP sessions (tainted from the start) never get the act list.
// Names a track has not registered yet are dropped, so the list can only shrink, never exceed the cap of 16, and an
// act-mode write that is not proposal-only (approval always, no auto-allow) is dropped too.
// Wave 4 domain routing (FM2): when the request names the benefits carrier bill, an integration sync, who is out or
// what contractors are paid, the comms.post_update slot (never offered to chat) carries that domain's read instead,
// and a domain with a second read (integrations: the status read) takes the tax registrations slot too, unless the
// request names tax words or the list has no such slot (act mode). The choice is made here once, before the run opens,
// so it is frozen in the run's allowlist. Only a registered read is ever routed in, and the list never grows.
// Data lanes (2026-10-28): every screen's own reads have a route (wave3.ts CHAT_DOMAIN_ROUTES), and a narrated task or
// the cursor's hand-off whose words name no domain takes the domain of the page it was asked on (pageDomain).
import { eq } from "drizzle-orm";
import { CHAT_ACT_TOOLS, CHAT_DOMAIN_ROUTES, CHAT_ROUTE_SLOT, CHAT_ROUTE_SPARE, CHAT_TASK_ACT_TOOLS, CHAT_TASK_READ_TOOLS, CHAT_TOOLS_W3, W3_SETTINGS, type ChatDomainRoute, type HumanSession } from "@weft/contracts";
import { settings, type Db } from "@weft/db";
import { routePattern, splitRoute } from "../../../../packages/contracts/src/ext/assist";

export type ChatMode = "read" | "act";
export interface ChatToolChoice {
  mode: ChatMode; intent: boolean; canPropose: boolean; allowlist: string[] | null; dropped: string[];
  /** The domain reads routed in for this run, if any: `tool` took the comms.post_update slot, `tools` lists every one. */
  routed: { domain: ChatDomainRoute; tool: string; tools: string[] } | null;
}

/** The words that name each routed domain, matched on the person's own text. Order breaks ties. */
const ROUTE_WORDS: Record<ChatDomainRoute, RegExp> = {
  benefits_reconcile: /\b(carriers?|over-?bill\w*|over-?charg\w*|reconcil\w*)\b|\bbenefits?\b[^.?!]*\b(bill\w*|invoices?|premiums?|charg\w*)\b/i,
  integrations_sync: /\b(workday|greenhouse|checkr|hireright|docusign|integrations?|sync\w*|hris|ats)\b/i,
  team_calendar: /\b(who'?s|who is|who are|anyone|anybody)\s+(out|off|away|on leave|on vacation|on pto)\b|\b(team calendar|time-?off calendar|out of (the )?office|ooo|coverage)\b/i,
  contractor_payouts: /\b(contractors?|pay-?outs?|owe|owed|owing)\b/i,
  offboarding: /\b(offboard\w*|terminat\w*|last days?|leaving|departing|resign\w*|quit|quitting|cobra|final (?:pay\w*|checks?|wages?))\b/i,
  // A paycheck's lines: what was deducted or withheld, or why a check, net or gross moved.
  paycheck_lines: /\b(paychecks?|pay ?stubs?|pay ?slips?|net pay|take-?home|deduct\w*|withheld|garnish\w*)\b|\b(net|gross|pay|check)\b[^.?!]{0,40}\b(chang\w*|drop\w*|smaller|lower|less|higher|bigger|larger|more|differ\w*|went (?:up|down)|go(?:es)? (?:up|down)|rose|fell|jump\w*)\b/i,
  time_off_balance: /\b(balances?|accru\w*|carry-?over|holidays?)\b|\b(?:time-?off|pto|vacation|sick|leave) polic(?:y|ies)\b|\b(?:days?|hours?|pto|vacation|sick (?:days?|time|leave))\b[^.?!]{0,40}\b(?:left|remaining|available)\b/i,
  open_enrollment: /\b(open enrollment|enroll\w*|elect(?:ed|ion|ions|ing|s)?|waiv(?:e|ed|er|ers|ing)|benefits?|medical|dental|vision|hsa|fsa|health plans?|plan year)\b/i,
  training: /\b(trainings?|harassment|courses?|certifications?)\b/i,
  // "IT" itself counts only in capitals (CASED_WORDS): "it" is everyday English.
  it_assets: /\b(laptops?|devices?|hardware|macbooks?|monitors?|provision\w*|deprovision\w*|sso|okta|github|google workspace|(?:it|system|google|github|slack|chat|email|sso) accounts?)\b/i,
  hiring: /\b(offers?|offer letters?|hiring|candidates?|recruit\w*|applicants?|open roles?|job (?:openings?|postings?))\b/i,
  handoffs: /\b(hand-?offs?|handed (?:it )?off|escalat\w*|specialists?)\b/i,
  routines: /\b(routines?|automations?|automat(?:ed|ically))\b/i,
  permissions: /\b(permissions?|who can|access levels?|grants?)\b/i,
  compliance_calendar: /\b(compliance|deadlines?|due dates?|overdue|filings?|filed|file by|(?<!direct )deposits?|quarterly|941|940|w-?2s?|w-?3|1099s?|de ?9c?|nys-?45|calendar)\b/i,
  report_breakdowns: /\b(break-?downs?|by state|per state|state by state|contractors? (?:vs\.?|versus|against) employees?|employees? (?:vs\.?|versus|against) contractors?)\b/i,
};
/** Words that name a domain only as written: "What is pending in IT?" (never "is it done?"). */
const CASED_WORDS: Partial<Record<ChatDomainRoute, RegExp>> = { it_assets: /\bIT\b/ };
/** A request that names the tax domain keeps the tax registrations read: the spare slot is not taken. */
const TAX_WORDS = /\b(tax|taxes|registrations?|registered|register|agency|agencies|withholding|unemployment|sui|ein)\b/i;

/** The domain a request names, deterministically (first matching route in CHAT_DOMAIN_ROUTES order), or null. */
export function routedDomain(text: string): (typeof CHAT_DOMAIN_ROUTES)[number] | null {
  const t = text.trim();
  if (!t) return null;
  return CHAT_DOMAIN_ROUTES.find((r) => ROUTE_WORDS[r.domain].test(t) || CASED_WORDS[r.domain]?.test(t) === true) ?? null;
}

/**
 * The domain of the page a cursor question was asked on (its route as the registry cleaned it, with its tab), for the
 * narrated task lane and the cursor's hand-off: a question asked at the pointer often leaves its area unsaid ("Which
 * ones are still unassigned?" on IT). The person's words win over the page. A page whose data the default lists
 * already read (Home, the Inbox, People, Payroll, Expenses) adds none. The first row that matches wins, so a tab row
 * comes before its page's own.
 */
const PAGE_DOMAINS: readonly { page: string; tab?: string; domain: ChatDomainRoute }[] = [
  { page: "/app/benefits", tab: "reconciliation", domain: "benefits_reconcile" },
  { page: "/app/benefits", domain: "open_enrollment" },
  { page: "/app/integrations", domain: "integrations_sync" },
  { page: "/app/time-off", tab: "balances", domain: "time_off_balance" },
  { page: "/app/time-off", tab: "policies", domain: "time_off_balance" },
  { page: "/app/time-off", tab: "holidays", domain: "time_off_balance" },
  { page: "/app/time-off", domain: "team_calendar" },
  { page: "/app/contractors", domain: "contractor_payouts" },
  { page: "/app/offboarding", domain: "offboarding" },
  { page: "/app/offboarding/:id", domain: "offboarding" },
  { page: "/app/payroll/:id", domain: "paycheck_lines" },
  { page: "/app/people/:id", tab: "pay", domain: "paycheck_lines" },
  { page: "/app/people/:id", tab: "time-off", domain: "time_off_balance" },
  { page: "/app/people/:id", tab: "benefits", domain: "open_enrollment" },
  { page: "/app/people/:id", tab: "it", domain: "it_assets" },
  { page: "/app/people", tab: "offers", domain: "hiring" },
  { page: "/app/hiring", domain: "hiring" },
  { page: "/app/it", domain: "it_assets" },
  { page: "/app/inbox", tab: "handoffs", domain: "handoffs" },
  { page: "/app/compliance", tab: "calendar", domain: "compliance_calendar" },
  { page: "/app/compliance", tab: "filings", domain: "compliance_calendar" },
  { page: "/app/compliance", tab: "handoffs", domain: "handoffs" },
  { page: "/app/compliance", tab: "training", domain: "training" },
  { page: "/app/routines", domain: "routines" },
  { page: "/app/routines/:id", domain: "routines" },
  { page: "/app/settings", domain: "permissions" },
  { page: "/app/settings/permissions", domain: "permissions" },
  { page: "/app/reports", domain: "report_breakdowns" },
];
export function pageDomain(route: string | null | undefined): (typeof CHAT_DOMAIN_ROUTES)[number] | null {
  if (!route) return null;
  const { path, query } = splitRoute(route.trim());
  const page = routePattern(path, { hosted: true });
  if (!page) return null;
  const tab = new URLSearchParams(query ?? "").get("tab");
  const row = PAGE_DOMAINS.find((p) => p.page === page && (!p.tab || p.tab === tab));
  return row ? CHAT_DOMAIN_ROUTES.find((r) => r.domain === row.domain) ?? null : null;
}

/** A registered read the main agent can use, by the full definition when the registry has it. */
function routableRead(registry: RegistryLike, tool: string): boolean {
  const known = registry.get(tool);
  const d = typeof registry.def === "function" ? registry.def(tool) : undefined;
  const effect = d?.effect ?? known?.effect;
  return Boolean(known && known.tiers.main !== "unavailable" && effect === "read");
}

/**
 * Swaps the routed domain's reads into their slots. Fails closed per read: no registry, an unregistered name, a name
 * the main agent cannot use, anything that is not a read, a name already listed or a slot the list lacks leaves that
 * slot unchanged. The spare slot is never taken when the request names tax words. The list never grows.
 * `page`: the route a cursor question was asked on; its domain (pageDomain) counts only when the words name none.
 */
export function routeInto(registry: RegistryLike | undefined, names: readonly string[], text: string, page?: string | null): { names: string[]; routed: ChatToolChoice["routed"] } {
  const r = routedDomain(text) ?? pageDomain(page);
  if (!r || !registry) return { names: [...names], routed: null };
  const out = [...names];
  const tools: string[] = [];
  for (const route of CHAT_DOMAIN_ROUTES.filter((x) => x.domain === r.domain)) {
    if (route.slot === CHAT_ROUTE_SPARE && TAX_WORDS.test(text)) continue;
    const at = out.indexOf(route.slot);
    if (at < 0 || out.includes(route.tool) || !routableRead(registry, route.tool)) continue;
    out[at] = route.tool;
    tools.push(route.tool);
  }
  // The comms.post_update slot is the domain's anchor: without its read nothing is routed (no lone second read).
  const anchor = CHAT_DOMAIN_ROUTES.find((x) => x.domain === r.domain && x.slot === CHAT_ROUTE_SLOT)!;
  if (!tools.includes(anchor.tool)) return { names: [...names], routed: null };
  return { names: out, routed: { domain: r.domain, tool: anchor.tool, tools } };
}

/** Verbs that ask the agent to do something rather than explain something. */
const ACT_VERB = /\b(pay|propose|approve|deny|decline|reject|reimburse|issue|request|book|schedule|submit|file|run an off-cycle|send an off-cycle|make up|fix)\b/i;
/** A question about the world ("why did we pay", "how much did we pay") opens with one of these. */
const QUESTION = /^\s*(why|what|how|when|where|which|who|whose|did|does|do|is|are|was|were|has|have|had|show|list|explain|tell me|chart|graph|plot|compare)\b/i;
/** ...unless it is a polite imperative ("can you pay", "please propose"). */
const POLITE = /^\s*(please|can you|could you|would you|will you|go ahead|let'?s|i (want|need|would like) (you )?to)\b/i;
/** Bulk decisions are never acted on in chat. */
const BULK = /\b(approve|deny|decline|reject)\b[^.?!]*\b(everything|all|every|each|in bulk|at once|the rest)\b|\b(everything|all|every)\b[^.?!]*\b(approve|deny|decline|reject)/i;

/** Deterministic action-intent check over the person's own words. */
export function readsActionIntent(text: string): boolean {
  const t = text.trim();
  if (!t || BULK.test(t)) return false;
  if (!ACT_VERB.test(t)) return false;
  return !QUESTION.test(t) || POLITE.test(t);
}

/**
 * Narrated tasks (contracts ext/present.ts): words that hand the agent a whole job rather than ask about something
 * ("sort out", "take care of", "get the new hire ready", "get the expense paid"). Read only on the cursor assistant's
 * path, beside readsActionIntent (which the chat evals pin and this leaves unchanged). The question-opener rule and the
 * bulk decision rule apply as there: "approve everything" is never a task, and a question about the world is not one.
 */
const TASK_WORDS = /\b(sort (?:it |this |that |them |everything )?out|take care of|handle|fix|deal with|set up|setup|get\b[^.?!]{0,60}\b(?:ready|paid|done|sorted)|prepare\b[^.?!]{0,60}\bfor|update everything|onboard|finish)\b/i;
export function readsTaskIntent(text: string): boolean {
  const t = text.trim();
  if (!t || BULK.test(t)) return false;
  if (!TASK_WORDS.test(t)) return false;
  return !QUESTION.test(t) || POLITE.test(t);
}

/**
 * The cursor assistant's quick questions stay in the assist lane however politely they are put: a where, how or
 * show-me-where clause anywhere in the request ("Can you show me where to submit payroll?"), or a decision on a card
 * ("Approve this"), which is the person's alone and is answered by pointing at their own control.
 */
const QUICK_CLAUSE = /\bwhere\b|\bhow (?:do|can|could|would|should) (?:i|we|you)\b|\bhow to\b|\bshow me where\b/i;
/** A decision asked for (the verb itself; "the denied bonus" or "the approved expense" describes, it does not ask). */
const DECISION_VERB = /\b(approve|deny|reject|decline)\b/i;
/** A polite opener, stripped before the question or report word under it is read. */
const POLITE_OPENER = /^\s*(?:please\s+)?(?:(?:can|could|would|will) you\s+)?(?:please\s+)?/i;
/**
 * A question or report put politely ("Could you tell me who still needs to finish onboarding?", "Can you check
 * whether Lena's direct deposit is set up?"): after the opener, a report word (tell me, let me know, check or find out
 * whether, if, who or what) or a question word. A second clause that hands over a job ("...and set it up") keeps it a
 * task.
 */
const REPORT_OPENER = /^(?:tell me|let me know|show me|check (?:whether|if|who|what|which|when)|find out (?:whether|if|who|what|which|when)|see (?:whether|if)|who|whose|what|which|when|whether|if|is|are|was|were|has|have|had|did|does|do)\b/i;
const THEN_ACT = /\b(?:and|then)\s+(?:then\s+)?(?:please\s+)?(?:sort|take care|handle|fix|deal with|set (?:it |them |this |that )?up|setup|get\b|prepare|update|onboard|finish|pay|propose|file|submit|request|book|schedule)\b/i;
export function readsPoliteQuestion(text: string): boolean {
  const t = text.trim().replace(/[\u2018\u2019]/g, "'");
  const opener = POLITE_OPENER.exec(t)?.[0] ?? "";
  if (!opener.trim()) return false;
  return REPORT_OPENER.test(t.slice(opener.length)) && !THEN_ACT.test(t);
}
export function readsQuickQuestion(text: string): boolean {
  const t = text.trim().replace(/[\u2018\u2019]/g, "'");
  return QUICK_CLAUSE.test(t) || DECISION_VERB.test(t) || readsPoliteQuestion(t);
}

/**
 * The narrated task lane of the cursor assistant (contracts ext/present.ts), from code only: a whole job in the
 * person's words (readsTaskIntent), or a change the instant resolver reads (`resolverChange`, its CHANGE words) that
 * is also an action request. A bare readsActionIntent is not enough ("Could you tell me how to request time off?"),
 * and a quick question (readsQuickQuestion) never is one.
 */
export function readsTaskLane(text: string, resolverChange: boolean): boolean {
  if (readsQuickQuestion(text)) return false;
  return readsTaskIntent(text) || (resolverChange && readsActionIntent(text));
}

/** `agent.chat_can_propose` from the settings table: JSON `true` (or "on") turns it on; anything else is off. */
export async function chatCanPropose(db: Db): Promise<boolean> {
  try {
    const [row] = await db.select().from(settings).where(eq(settings.key, W3_SETTINGS.chatCanPropose)).limit(1);
    if (!row) return false;
    const v = JSON.parse(row.valueJson) as unknown;
    return v === true || v === "on";
  } catch { return false; }
}

interface RegistryLike {
  get(name: string): { tiers: { main: string }; effect?: string } | undefined;
  /** The full definition (the executor's registry has it at runtime); keeps act-mode writes proposal-only. */
  def?(name: string): { effect: string; approval: unknown; autoAllow: string } | undefined;
  toolSpecs?(input: { agentKind: "main"; allowlist: string[] }): readonly { name: string; parameters: unknown }[];
}

/**
 * Harness 5.3 wave 3 amendment: every write chat can propose has `approval: "always"` and no auto-allow, so the
 * policy can only answer propose (or refuse) for it. A write a track registers with a looser rule (an amount
 * threshold, or auto-allow for untainted runs) could execute from chat, so the act list drops it instead. Writes
 * already on the read list (comms.post_update, hidden from chat by the loop) are not act-mode additions.
 */
export function notProposalOnly(registry: RegistryLike | undefined, names: readonly string[], readList: readonly string[] = CHAT_TOOLS_W3): string[] {
  if (!registry) return [];
  const reads = new Set<string>(readList);
  return names.filter((n) => {
    const known = registry.get(n);
    if (!known || reads.has(n) || known.effect === "read") return false;   // unregistered names are dropped by registered()
    // Fail closed: a write whose approval rule cannot be read is not offered.
    const d = typeof registry.def === "function" ? registry.def(n) : undefined;
    if (!d) return true;
    if (d.effect === "read") return false;
    return d.approval !== "always" || d.autoAllow !== "never";
  });
}

/**
 * Keywords a strict function-calling provider refuses in a tool schema. One refused schema fails the whole request,
 * so a live run drops that tool instead of failing every step (z.record inputs render `propertyNames`). No registered
 * command has one since payroll.propose_off_cycle took `bonuses` as an array; strictSchemaProblems now flags them too.
 */
const STRICT_REFUSED = /"(propertyNames|patternProperties)"\s*:/;
export function strictUnsafe(registry: RegistryLike | undefined, names: readonly string[]): string[] {
  if (!registry?.toolSpecs) return [];
  return names.filter((n) => {
    try { return STRICT_REFUSED.test(JSON.stringify(registry.toolSpecs!({ agentKind: "main", allowlist: [n] })[0]?.parameters ?? {})); } catch { return false; }
  });
}

/** The names the registry knows and offers to the main agent, in list order; null when no registry is wired (route tests). */
export function registered(registry: RegistryLike | undefined, names: readonly string[]): string[] | null {
  if (!registry || typeof registry.get !== "function") return null;
  return names.filter((n) => { const d = registry.get(n); return Boolean(d && d.tiers.main !== "unavailable"); });
}

/**
 * The tools of a narrated task (contracts ext/present.ts, wave3.ts CHAT_TASK_ACT_TOOLS and CHAT_TASK_READ_TOOLS): the
 * act list only when `agent.chat_can_propose` is on (the one switch chat has), the session is a person in the app (an
 * API key or MCP never runs a task), and code reads a change or a task in the person's words: readsActionIntent, the
 * assist resolver's change words (`change`), or readsTaskIntent. Otherwise the read list: the task still reads and
 * shows, and says the change is left to the person. Domain routing, the proposal-only rule and the strict-schema rule
 * are chat's. Grants are unchanged (the executor's agent and person intersection, reads under the person's scope).
 */
export async function chooseTaskTools(deps: { db: Db; registry?: RegistryLike; liveProvider?: boolean; route?: boolean }, session: Pick<HumanSession, "keyScope" | "via">, text: string, opts: { change?: boolean; page?: string | null } = {}): Promise<ChatToolChoice> {
  const intent = readsActionIntent(text) || opts.change === true || readsTaskIntent(text);
  const ui = session.via === "ui" && session.keyScope === null;
  const canPropose = intent && ui ? await chatCanPropose(deps.db) : false;
  const mode: ChatMode = intent && canPropose && ui ? "act" : "read";
  const listed = registered(deps.registry, mode === "act" ? CHAT_TASK_ACT_TOOLS : CHAT_TASK_READ_TOOLS);
  const { names, routed } = listed && deps.route !== false ? routeInto(deps.registry, listed, text, opts.page) : { names: listed, routed: null };
  const loose = names && mode === "act" ? notProposalOnly(deps.registry, names, CHAT_TASK_READ_TOOLS) : [];
  const dropped = [...loose, ...(names && deps.liveProvider ? strictUnsafe(deps.registry, names.filter((n) => !loose.includes(n))) : [])];
  const kept = routed ? routed.tools.filter((n) => !dropped.includes(n)) : [];
  return { mode, intent, canPropose, allowlist: names ? names.filter((n) => !dropped.includes(n)) : null, dropped, routed: routed && kept.includes(routed.tool) ? { ...routed, tools: kept } : null };
}

/**
 * `liveProvider`: the run goes to a real model with strict tool schemas (the scripted provider never validates them).
 * `route: false` turns domain routing off (the pre-wave-4 lists, for comparison runs).
 */
export async function chooseChatTools(deps: { db: Db; registry?: RegistryLike; liveProvider?: boolean; route?: boolean }, session: Pick<HumanSession, "keyScope">, text: string): Promise<ChatToolChoice> {
  const intent = readsActionIntent(text);
  const canPropose = intent ? await chatCanPropose(deps.db) : false;
  const mode: ChatMode = intent && canPropose && session.keyScope !== "mcp" ? "act" : "read";
  const listed = registered(deps.registry, mode === "act" ? CHAT_ACT_TOOLS : CHAT_TOOLS_W3);
  const { names, routed } = listed && deps.route !== false ? routeInto(deps.registry, listed, text) : { names: listed, routed: null };
  const loose = names && mode === "act" ? notProposalOnly(deps.registry, names) : [];
  const dropped = [...loose, ...(names && deps.liveProvider ? strictUnsafe(deps.registry, names.filter((n) => !loose.includes(n))) : [])];
  const kept = routed ? routed.tools.filter((n) => !dropped.includes(n)) : [];
  return { mode, intent, canPropose, allowlist: names ? names.filter((n) => !dropped.includes(n)) : null, dropped, routed: routed && kept.includes(routed.tool) ? { ...routed, tools: kept } : null };
}
