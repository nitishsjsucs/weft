// The closing show of an assist exchange (the cursor assistant): what code, not the model, offers when a run ends,
// built from the run's own steps with no extra model call. A proposal the run filed becomes an approval.card chip
// (the card itself is in the trace's cards, and the intent rings its Inbox card); the records the answer is about
// become "Show me" chips (the ones in its cited results that it names, at most four; an answer that names none offers
// its list's first records), each through the same validated intents and routes the presentation tools use; and an answer that ends in a
// question while a read returned a few candidates offers them as choices, so the person picks one instead of typing.
// Pure: the trace route calls it on read.
import { answerForThread } from "../../../contracts/src/ext/agent-page";
import { ASSIST_ANCHORS, checkIntent, checkRoute, CLOSING_CHIPS, ENTITY_RE, fillSelectors, readsShortText, type AssistClosing, type ClosingChip } from "../../../contracts/src/ext/assist";

export { CLOSING_CHIPS, type AssistClosing, type ClosingChip };
interface StepLike { kind: string; toolName?: string | null; outcome?: string | null; result?: unknown }

/**
 * The intent each kind of record opens through; a proposal shows its approval card (and rings its Inbox card). Every
 * kind with a page of its own (ext/present.ts recordRoute) has one; a document and a routine's run open on their
 * worker's or routine's page, which a chip of one id cannot name, so they have none.
 */
const OPEN: Record<string, { intent: string; param: string }> = {
  wrk_: { intent: "people.open", param: "workerId" }, pay_: { intent: "payroll.open", param: "payrollId" }, prp_: { intent: "approval.card", param: "proposalId" },
  exp_: { intent: "expenses.open", param: "expenseId" }, ntc_: { intent: "compliance.openNotice", param: "noticeId" }, tor_: { intent: "timeOff.openRequest", param: "requestId" },
  offr_: { intent: "people.openOffer", param: "offerId" }, act_: { intent: "audit.openEntry", param: "entryId" }, rt_: { intent: "routines.open", param: "routineId" },
  ofb_: { intent: "offboarding.open", param: "caseId" }, fil_: { intent: "compliance.openFiling", param: "filingId" }, txa_: { intent: "compliance.openAccount", param: "accountId" },
};
/** The kind of an id, longest prefix first ("offr_" is never read as "of"). */
const kindOf = (id: string): string | null => Object.keys(OPEN).filter((p) => id.startsWith(p)).sort((a, b) => b.length - a.length)[0] ?? null;
/** A record of a person's that is not the person (a time-off request, an expense) carries its owner's name in one of these. */
const OWNER_KEYS = ["worker_name", "workerName"];
const ID_KEYS = ["id", "worker_id", "workerId", "run_id", "payroll_run_id", "proposal_id", "proposalId", "expense_id", "notice_id", "request_id", "offer_id", "action_id", "routine_id", "case_id", "filing_id", "tax_account_id"];
const LABEL_KEYS = ["name", "display_name", "displayName", "worker_name", "workerName", "headline", "title_text"];

/** A read's name often carries its id ("Lena Brooks (wrk_0026)"); the chip shows the name only. */
const bare = (s: string) => s.replace(/\s*\((?:[a-z]{2,5}_[A-Za-z0-9_:]+)\)\s*$/, "").trim().slice(0, 60);

function labelOf(o: Record<string, unknown>, id: string): string {
  const k0 = kindOf(id);
  const agency = k0 ? agencyLabel(o, k0) : null;
  if (agency) return agency;
  for (const k of LABEL_KEYS) {
    const v = o[k];
    // A person's request or expense says whose it is and what it is (and when), so its chip never reads as the person.
    if (typeof v === "string" && bare(v) && OWNER_KEYS.includes(k) && k0 && k0 !== "wrk_") {
      const span = spanOf(o);
      return `${bare(v)}'s ${OWNED_NOUN[k0] ?? (KIND_LABEL[k0] ?? "record").toLowerCase()}${span ? `, ${span}` : ""}`.slice(0, 60);
    }
    if (typeof v === "string" && bare(v)) return bare(v);
    if (v && typeof v === "object" && typeof (v as { name?: unknown }).name === "string" && bare((v as { name: string }).name)) return bare((v as { name: string }).name);
  }
  if (id.startsWith("pay_")) {
    const a = o.period_start ?? o.periodStart, b = o.period_end ?? o.periodEnd;
    return typeof a === "string" && typeof b === "string" ? `Payroll ${a} to ${b}` : "Pay run";
  }
  const k = kindOf(id);
  return (k && KIND_LABEL[k]) || "Record";
}
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const dayOf = (v: unknown): { y: number; m: number; d: number } | null => {
  const m = typeof v === "string" ? /^(\d{4})-(\d{2})-(\d{2})/.exec(v) : null;
  return m && MONTHS[Number(m[2]) - 1] ? { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) } : null;
};
const datesOf = (o: Record<string, unknown>) => ({ a: dayOf(o.startAt ?? o.start_date ?? o.startDate), b: dayOf(o.endAt ?? o.end_date ?? o.endDate) });
/** A dated record's days as a chip says them: "Nov 23", "Nov 23 to 27", "Nov 30 to Dec 2". */
function spanOf(o: Record<string, unknown>): string | null {
  const { a, b } = datesOf(o);
  if (!a) return null;
  const head = `${MONTHS[a.m - 1]!.slice(0, 3)} ${a.d}`;
  if (!b || (b.y === a.y && b.m === a.m && b.d === a.d)) return head;
  return b.y === a.y && b.m === a.m ? `${head} to ${b.d}` : `${head} to ${MONTHS[b.m - 1]!.slice(0, 3)} ${b.d}`;
}
/** How an answer can name a day ("November 23", "Nov 23", "2026-11-23"), lowercased. */
const dayWords = ({ y, m, d }: { y: number; m: number; d: number }): string[] => [
  `${MONTHS[m - 1]!.toLowerCase()} ${d}`, `${MONTHS[m - 1]!.slice(0, 3).toLowerCase()} ${d}`, `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`,
];
/** How an answer can name a dated record's days, its first and its last. */
function dateWords(o: Record<string, unknown>): string[] {
  return Object.values(datesOf(o)).filter((x): x is { y: number; m: number; d: number } => !!x).flatMap(dayWords);
}
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const agencyOf = (o: Record<string, unknown>) => text(o.agency_label) ?? text(o.agencyLabel);
const formOf = (o: Record<string, unknown>) => text(o.form_code) ?? text(o.formCode) ?? text(o.form);
const dueOf = (o: Record<string, unknown>) => dayOf(o.respond_by ?? o.respondBy ?? o.due_date ?? o.dueDate);
const shortDay = (x: { m: number; d: number }) => `${MONTHS[x.m - 1]!.slice(0, 3)} ${x.d}`;
/**
 * An agency's record has no name of its own, so its chip says what tells it apart: "CA EDD benefit charge notice, due
 * Nov 20", "IRS DE 9 filing, due Nov 2", "CA EDD combined account". Four notices once all read "Show me Notice"
 * (Nitish, 2026-10-27).
 */
function agencyLabel(o: Record<string, unknown>, k: string): string | null {
  const agency = agencyOf(o);
  const due = dueOf(o);
  const tail = due ? `, due ${shortDay(due)}` : "";
  if (k === "ntc_") {
    const kind = text(o.kind)?.replaceAll("_", " ");
    const head = [agency, kind ?? formOf(o)].filter(Boolean).join(" ");
    return head ? `${head} notice${tail}`.slice(0, 60) : null;
  }
  if (k === "fil_") {
    const head = [agency, formOf(o), text(o.period_label) ?? text(o.period)].filter(Boolean).join(" ");
    return head ? `${head} filing${tail}`.slice(0, 60) : null;
  }
  if (k === "txa_") {
    const head = [agency, text(o.account_type)].filter(Boolean).join(" ");
    return head ? `${head} account`.slice(0, 60) : null;
  }
  return null;
}
/** What a person's record of each kind is called after their name ("Ruth Okoro's time off"). */
const OWNED_NOUN: Record<string, string> = { tor_: "time off", exp_: "expense", offr_: "offer", ofb_: "offboarding" };
/** What a record of each kind reads as when its read gives no name. */
const KIND_LABEL: Record<string, string> = {
  wrk_: "Person", pay_: "Pay run", prp_: "Proposal", exp_: "Expense", ntc_: "Notice", tor_: "Time-off request", offr_: "Offer", act_: "Audit entry",
  rt_: "Routine", ofb_: "Offboarding case", fil_: "Filing", txa_: "Tax account",
};

/** A read's "Name (id)" field, as the concise reads write a person ("worker": "Lena Brooks (wrk_0026)"). */
const NAMED = /^(.{1,80}) \(((?:wrk|pay|prp)_[A-Za-z0-9_]{1,40})\)$/;
const FALLBACK = new Set(["Person", "Pay run", "Proposal", "Record", "Expense", "Notice", "Time-off request", "Offer", "Audit entry", "Routine", "Offboarding case", "Filing", "Tax account"]);

/**
 * The records a value names, in order: objects whose id key holds a worker, pay run or proposal id, with a label, and
 * "Name (id)" fields. A record first met without a name (a flag's evidence) takes the name when a later field has it.
 * `days`: for a time-off request or a record with a due date, the ways an answer can name its days. `aliases`: what
 * else an answer calls a record with no name of its own: a person's request or expense by the person, an agency's
 * notice, filing or account by the agency (and a notice or filing by its form).
 */
export function entitiesIn(v: unknown, out: Map<string, string> = new Map(), depth = 0, days?: Map<string, string[]>, aliases?: Map<string, string[]>): Map<string, string> {
  if (depth > 6 || out.size > 40 || !v || typeof v !== "object") return out;
  if (Array.isArray(v)) { for (const x of v) entitiesIn(x, out, depth + 1, days, aliases); return out; }
  const o = v as Record<string, unknown>;
  const put = (id: string, label: string) => { if (!out.has(id) || (FALLBACK.has(out.get(id)!) && !FALLBACK.has(label))) out.set(id, label); };
  for (const k of ID_KEYS) {
    const id = o[k];
    if (typeof id === "string" && ENTITY_RE.test(id) && kindOf(id)) {
      put(id, labelOf(o, id));
      if (days && !id.startsWith("wrk_") && !days.has(id)) {
        const due = dueOf(o);
        const w = id.startsWith("tor_") ? dateWords(o) : due ? dayWords(due) : [];
        if (w.length) days.set(id, w);
      }
      if (aliases && !id.startsWith("wrk_") && !aliases.has(id)) {
        const who = OWNER_KEYS.map((k) => o[k]).find((x): x is string => typeof x === "string" && !!bare(x));
        const names = who ? [bare(who)] : [agencyOf(o), id.startsWith("txa_") ? null : formOf(o)].filter((x): x is string => !!x && x.length > 1);
        if (names.length) aliases.set(id, names);
      }
      break;
    }
  }
  for (const x of Object.values(o)) {
    const m = typeof x === "string" ? NAMED.exec(x) : null;
    if (m && ENTITY_RE.test(m[2]!) && kindOf(m[2]!)) put(m[2]!, bare(m[1]!));
  }
  for (const x of Object.values(o)) if (x && typeof x === "object") entitiesIn(x, out, depth + 1, days, aliases);
  return out;
}

/** A chip for a record, or null when its intent or route does not validate. */
export function chipFor(id: string, label: string, opts: { hosted?: boolean } = {}): ClosingChip | null {
  const k = kindOf(id);
  const o = k ? OPEN[k] : undefined;
  if (!o) return null;
  const params = [{ name: o.param, value: id }];
  const c = checkIntent(o.intent, params, []);
  if (!c.ok || (c.route && !checkRoute(c.route, opts).ok)) return null;
  const anchor = c.def.anchor ?? null;
  return { id, label, intent: o.intent, params, route: c.route, anchor, selectors: anchor ? fillSelectors(ASSIST_ANCHORS[anchor]?.selectors ?? [], c.params) : [] };
}

const outcomeOf = (s: StepLike) => (s.result as { outcome?: { ok?: boolean; status?: string; resultId?: string; data?: unknown } } | null)?.outcome;

/**
 * `here`: the records the person is already looking at (the one under the pointer, the page's own record): no chip.
 * `atPointer`: an assist run's own answer, which stays at the pointer when it is short.
 */
export function closingShow(steps: readonly StepLike[], summary: string | null, opts: { hosted?: boolean; here?: ReadonlySet<string>; atPointer?: boolean } = {}): AssistClosing {
  const reads = steps.filter((s) => s.kind === "tool_call" && !(s.toolName ?? "").startsWith("ui__") && outcomeOf(s)?.ok && outcomeOf(s)?.status === "done");
  const proposals = [...new Set(steps.flatMap((s) => (s.kind === "tool_call" && s.outcome?.startsWith("pending:") ? [s.outcome.slice("pending:".length)] : [])))].filter((p) => ENTITY_RE.test(p));
  const cited = new Set((summary ?? "").match(/\bres_[A-Za-z0-9_]+\b/g) ?? []);
  const sources = cited.size ? reads.filter((s) => cited.has(outcomeOf(s)!.resultId ?? "")) : [];
  const chips: ClosingChip[] = [];
  const add = (id: string, label: string) => {
    // Never two chips with the same words: a second one could only open the same thing again or confuse which is which.
    // (A pay run's generic "Pay run" is shown by its date, "the Oct 30 pay run", so pay runs never read the same.)
    const same = (c: ClosingChip) => c.label.toLowerCase() === label.toLowerCase() && !(id.startsWith("pay_") && FALLBACK.has(label));
    if (chips.length >= CLOSING_CHIPS || chips.some((c) => c.id === id || same(c)) || opts.here?.has(id)) return;
    const c = chipFor(id, label, opts);
    if (c) chips.push(c);
  };
  for (const p of proposals) add(p, "The proposal");
  // The chips are what the answer is about: the records it names, and nothing else from the lists it read. Ruth Okoro's
  // balance answered from all 148 of the company's requests offered Grace, Oscar and Kenji as well, the first rows of that
  // list filling the four places (Nitish, 2026-10-27).
  const said = (summary ?? "").toLowerCase();
  const at = (t: string) => {
    const m = new RegExp(`(?<![a-z0-9_])${t.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9_])`).exec(said);
    return m ? m.index : -1;
  };
  const days = new Map<string, string[]>();
  const aliases = new Map<string, string[]>();
  const cands = sources.flatMap((s) => [...entitiesIn(outcomeOf(s)!.data, new Map(), 0, days, aliases)]);
  const first = (xs: readonly string[] | undefined) => Math.min(...(xs ?? []).map(at).filter((i) => i >= 0), Infinity);
  // Where the answer first names a record, or -1: its id; its name; for a record with no name of its own (a person's
  // request or expense, an agency's notice), what else it is called (the person, the agency, the form) and, when it has
  // days, one of its days too (a person's other requests, an agency's other notices are not the one asked about); for
  // a dated record with nothing else to call it, one of its days.
  const where = ([id, label]: [string, string]): number => {
    const also = aliases.has(id) ? first(aliases.get(id)) : null;
    const day = days.has(id) ? first(days.get(id)) : null;
    const byWords = also !== null ? (also < Infinity && (day === null || day < Infinity) ? also : -1)
      : day !== null ? (day < Infinity ? day : -1)
      : !FALLBACK.has(label) && label.length > 2 ? at(label) : -1;
    const hits = [at(id), byWords].filter((i) => i >= 0);
    return hits.length ? Math.min(...hits) : -1;
  };
  // People first, then in the order the answer names them.
  const named = cands.map((c) => ({ c, i: where(c) })).filter((x) => x.i >= 0)
    .sort((a, b) => Number(!a.c[0].startsWith("wrk_")) - Number(!b.c[0].startsWith("wrk_")) || a.i - b.i).map((x) => x.c);
  // Only an answer that names none of them speaks of the list as a whole ("the open draft stands out" over the last
  // pay runs): its first records are offered then. A short answer at the pointer (one paragraph of at most two
  // sentences) offers none even so: as chips they would make a one-fact answer leave the pointer for the panel
  // (measured on the live model, as.r6). It is read as the person reads it (answerForThread): a "(res_0041)" after the
  // last full stop is no sentence.
  const rest = named.length || (opts.atPointer && readsShortText(answerForThread(summary))) ? [] : cands;
  for (const [id, label] of [...named, ...rest]) add(id, label);
  // A question with a few candidates from one read: the person picks one (people first, then any list).
  let choose: AssistClosing["choose"] = null;
  const text = (summary ?? "").trim();
  if (text.endsWith("?")) {
    for (const s of [...reads].reverse()) {
      const found = [...entitiesIn(outcomeOf(s)!.data)].filter(([id]) => id.startsWith("wrk_") || id.startsWith("pay_"));
      if (found.length < 2 || found.length > 5) continue;
      const options = found.map(([id, label]) => chipFor(id, label, opts)).filter((c): c is ClosingChip => !!c);
      if (options.length >= 2) { choose = { question: text.slice(0, 300), options }; break; }
    }
  }
  return { chips: choose ? [] : chips, choose, proposals };
}
