// The sources an answer cites (answer sources, Nitish 2026-10-27): each gray chip in a chat answer names the thing its
// line is about and takes the person to it. Code, not the model, builds every target from the run's own steps when the
// trace is read. For each citation in the stored answer: the record its own sentence names (citedWords) among the
// records the cited result returned (the closing show's matching, closing.ts namedIn: ids, names, a person's or an
// agency's records by whose they are and their days), the read's own kind first; else the one record a read of one
// record returned; else the page of the list the sentence is about ("8 approvals", nothing outlined there). A report
// goes to its report on the Reports page and a memory note to the Memory page at that note. A record opens through the
// same validated intent and route a Show me chip did (chipFor), so a chip can only go where a chip may go; a cited
// result with no page to open (a calculation, a saved artifact, a read with no route) has no target, and the answer
// reads it as plain text. A labelled list item ("- **Label**: ...") is about what its label names, then its whole
// item, wherever its citation sits. The same chip never shows twice in a row, except for a labelled item, which shows
// no chip (its label is the link). Pure: the trace route calls it on read.
import { checkRoute, ENTITY_RE } from "../../../contracts/src/ext/assist";
import { MEMORY_NOTE_RE, type AnswerSource } from "../../../contracts/src/ext/chat-turn";
import { listRoute, SCENES } from "../../../contracts/src/ext/present";
import { ReportMetric } from "../../../contracts/src/wave3";
import { bare, chipFor, dayOf, dayWords, entitiesIn, kindOf, labelOf, namedIn } from "./closing";

interface StepLike { kind: string; toolName?: string | null; toolArgs?: unknown; outcome?: string | null; result?: unknown }
type Outcome = { ok?: boolean; status?: string; resultId?: string; data?: unknown };
const outcomeOf = (s: StepLike) => (s.result as { outcome?: Outcome } | null)?.outcome;
const registryName = (wire: string | null | undefined) => (wire ?? "").replace("__", ".");

/** A citation as the answer view reads one (apps/web answer.ts): a tool result's id, or a saved artifact's. */
const CITE_RE = /\b(?:res|art)_[A-Za-z0-9]+\b/g;
/** What may stand between two citations of one group ("[res_1] [res_2]", "(res_1, res_2)", "res_1 and res_2"). */
const BETWEEN_RE = /^[ \t,;()[\]`*]*(?:and[ \t]*)?[ \t,;()[\]`*]*$/;

/** What the hover card says a record of each kind opens to. */
const OPENS: Record<string, string> = {
  wrk_: "Opens their page in People", pay_: "Opens this pay run in Payroll", prp_: "Opens the Inbox at this card", exp_: "Opens Expenses at this expense",
  ntc_: "Opens Taxes & Compliance at this notice", tor_: "Opens Time Off at this request", offr_: "Opens People at this offer", act_: "Opens the audit log at this entry",
  rt_: "Opens this routine", ofb_: "Opens this offboarding case", fil_: "Opens Taxes & Compliance at this filing", txa_: "Opens Taxes & Compliance at this account",
};
/** What a record of each kind is called when its read gives no words fit for a chip. */
const GENERIC: Record<string, string> = {
  wrk_: "Person", pay_: "Pay run", prp_: "Approval card", exp_: "Expense", ntc_: "Agency notice", tor_: "Time-off request", offr_: "Offer", act_: "Audit entry",
  rt_: "Routine", ofb_: "Offboarding case", fil_: "Filing", txa_: "Tax account",
};
/** What a list read holds, by its tool ("8 approvals", "148 time-off requests"), and where its chip goes. */
const LISTS: Record<string, { one: string; many: string; where: string }> = {
  "proposals.list": { one: "approval", many: "approvals", where: "Opens the Inbox" },
  "expenses.list": { one: "expense", many: "expenses", where: "Opens Expenses" },
  "time_off.list_requests": { one: "time-off request", many: "time-off requests", where: "Opens Time Off" },
  "payroll.list_runs": { one: "pay run", many: "pay runs", where: "Opens Payroll" },
  "people.search": { one: "person", many: "people", where: "Opens People" },
  "actions.list": { one: "audit entry", many: "audit entries", where: "Opens the audit log" },
  "notices.list": { one: "agency notice", many: "agency notices", where: "Opens the notices in Taxes & Compliance" },
};
/**
 * The anchors that outline the record itself once its intent opened it (its Inbox card, its expense's drawer). Any
 * other record is outlined by its own row or header (data-entity-id), never by a part of its page (a person's tabs).
 */
const OUTLINE_ANCHORS = new Set(["inbox-proposal", "expense-drawer"]);
const CHIP_CHARS = 40;

/** A chip's words: plain text only (never a wrapped untrusted value), cut at a word within CHIP_CHARS. */
function chipWords(s: string | null | undefined, kind: string | null): string {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  if (!t || /[<>]/.test(t)) return (kind && GENERIC[kind]) || "Source";
  if (t.length <= CHIP_CHARS) return t;
  const cut = t.slice(0, CHIP_CHARS + 1).replace(/\s+\S*$/, "");
  return cut.length > 8 ? cut : t.slice(0, CHIP_CHARS);
}

/** Words that lead a proposal's headline (a command) and the small words after them ("File one CA EDD response"). */
const LEAD_VERB = /^(?:file|pay|approve|deny|send|email|post|order|change|set|update|dispute|remind|assign|cancel|clear|require|store|unblock|register|submit|escalate|draft|create|add|remove|grant|enroll|start|reply|respond|correct|refund|reimburse|schedule|run|give|adjust|record|move|raise|offer|hire|end|terminate)\s+/i;
/**
 * A proposal by what it is about, from its stored headline: "File one CA EDD response to the benefit charge notice" is
 * "CA EDD response", "Approve Ruth Okoro's time off, Nov 23 to 27" is "Ruth Okoro's time off". Null when nothing of
 * two words or more is left.
 */
export function headlineWords(headline: unknown): string | null {
  if (typeof headline !== "string" || /[<>]/.test(headline)) return null;
  const t = headline.split(/:\s/)[0]!.replace(LEAD_VERB, "").replace(/^(?:one|the|a|an)\s+/i, "")
    .split(/,\s|\s(?:to the|to|for the|for|on the|with|by|about|from|in the)\s(?!\d)/)[0]!.trim();
  return t.split(" ").length >= 2 ? t : null;
}

/** A memory note as a chip says it: its first heading, a person's page as theirs ("Lena Brooks's memory page"). */
function noteWords(path: string, body: unknown): string {
  const title = typeof body === "string" ? /^#\s+(.+)$/m.exec(body)?.[1]?.trim() : undefined;
  if (title) return path.startsWith("entities/people/") ? `${title}'s memory page` : title;
  const file = path.split("/").pop()!.replace(/\.md$/, "").replace(/[-_]+/g, " ");
  return file.charAt(0).toUpperCase() + file.slice(1);
}

type Target = Omit<AnswerSource, "cite" | "nth"> & { long: string };

/** A record's target: its intent and route as a Show me chip had them (chipFor), or null when they do not validate. */
function recordTarget(id: string, o: Record<string, unknown> | undefined, label: string, hosted: boolean): Target | null {
  const k = kindOf(id);
  const chip = k ? chipFor(id, label, { hosted }) : null;
  if (!k || !chip?.route) return null;
  const short = k === "prp_" ? headlineWords(o?.headline) : o ? labelOf(o, id, { short: true }) : label;
  const long = k === "prp_" ? (typeof o?.headline === "string" ? bare(o.headline) : null) : o ? labelOf(o, id) : label;
  return {
    label: chipWords(short, k), long: chipWords(long ?? short, k), where: OPENS[k]!, route: chip.route, intent: chip.intent, params: chip.params,
    outline: chip.anchor && OUTLINE_ANCHORS.has(chip.anchor) ? { kind: "anchor", anchor: chip.anchor } : { kind: "record", id },
  };
}

/** The ids a read of one record asked for and got back (sceneFor's rule), else the first of its kind it returned. */
function primaryOf(step: StepLike, prefix: string | null, arg: string | null, found: readonly string[]): string | null {
  const asked = arg ? (step.toolArgs as Record<string, unknown> | null | undefined)?.[arg] : null;
  const ids = (Array.isArray(asked) ? asked : [asked]).filter((x): x is string => typeof x === "string" && found.includes(x));
  return ids[0] ?? (prefix ? found.find((x) => x.startsWith(prefix)) ?? null : null);
}

/**
 * Where one cited result's chip goes from the words it cites, or null when it has no page to open. `segs` are those
 * words in the order they are asked: a labelled item's label, then the whole item; any other line's cited words
 * (citedWords). The first that names a record the result returned decides; else the read's own record or list does.
 */
function targetFor(step: StepLike, segs: readonly string[], hosted: boolean): Target | null {
  const o = outcomeOf(step)!;
  const data = o.data;
  const resolved = registryName(step.toolName) === "records.get" ? (step.result as { resolvedTool?: unknown } | null)?.resolvedTool ?? (data as { read?: unknown } | null)?.read : null;
  const tool = typeof resolved === "string" ? resolved : registryName(step.toolName);
  const spec = SCENES[tool];
  const own = spec?.kind === "list" || spec?.kind === "record" ? spec.prefix : null;
  const days = new Map<string, string[]>();
  const aliases = new Map<string, string[]>();
  const objs = new Map<string, Record<string, unknown>>();
  const cands = [...entitiesIn(data, new Map(), 0, days, aliases, objs)];
  // A pay run is named by its payday or the last day of its period ("the Oct 30 run"); a card by what it is about and
  // by whom it is for ("the CA EDD response", "Ruth Okoro's card").
  for (const [id] of cands) {
    const x = objs.get(id);
    if (!x) continue;
    if (id.startsWith("pay_")) {
      const w = [dayOf(x.payday), dayOf(x.period_end ?? x.periodEnd)].filter((d): d is NonNullable<typeof d> => !!d).flatMap(dayWords);
      if (w.length) days.set(id, w);
    }
    if (id.startsWith("prp_")) {
      const subject = (x.subject as { name?: unknown } | null | undefined)?.name;
      const names = [headlineWords(x.headline), typeof subject === "string" ? bare(subject) : null].filter((n): n is string => !!n && n.length > 2);
      if (names.length && !aliases.has(id)) aliases.set(id, names);
    }
  }
  // The record the words are about: what they name first, its read's own kind before what that kind's rows only
  // mention (a card's subject, a pay run's people); at the same place the longer match ("Ruth Okoro's expense" is her
  // expense's card, not her time off's, though both cards are hers), and on the same words the request before the
  // person whose it is.
  for (const seg of segs) {
    const named = namedIn(seg, cands, days, aliases)
      .sort((a, b) => Number(own !== null && !a.id.startsWith(own)) - Number(own !== null && !b.id.startsWith(own)) || a.i - b.i || b.len - a.len || Number(a.id.startsWith("wrk_")) - Number(b.id.startsWith("wrk_")));
    for (const n of named) {
      const t = recordTarget(n.id, objs.get(n.id), n.label, hosted);
      if (t) return t;
    }
  }
  const label = (id: string) => cands.find((c) => c[0] === id)?.[1] ?? "";
  if (spec?.kind === "record") {
    const id = primaryOf(step, spec.prefix, spec.arg, cands.map((c) => c[0]));
    return id ? recordTarget(id, objs.get(id), label(id), hosted) : null;
  }
  if (spec?.kind === "list") {
    const rows = cands.filter(([id]) => id.startsWith(spec.prefix));
    if (rows.length === 1) return recordTarget(rows[0]![0], objs.get(rows[0]![0]), rows[0]![1], hosted);
    const route = listRoute(spec, step.toolArgs, hosted);
    const words = LISTS[tool];
    if (!route || !words) return null;
    const d = (data ?? {}) as { count?: unknown; total?: unknown; status?: unknown };
    const n = typeof d.count === "number" ? d.count : typeof d.total === "number" ? d.total : rows.length;
    const noun = tool === "proposals.list" && d.status !== undefined && d.status !== "pending" ? (n === 1 ? "approval card" : "approval cards") : n === 1 ? words.one : words.many;
    const text = n > 0 ? `${n} ${noun}` : noun.charAt(0).toUpperCase() + noun.slice(1);
    return { label: text, long: text, where: words.where, route, intent: null, params: [], outline: null };
  }
  if (tool === "reports.query") {
    const m = (data as { metric?: unknown } | null)?.metric;
    const metric = typeof m === "string" && (ReportMetric.options as readonly string[]).includes(m) ? m : null;
    const r = metric ? checkRoute(`/app/reports?metric=${metric}`, { hosted }) : null;
    if (!metric || !r?.ok) return null;
    const words = metric.replaceAll("_", " ");
    const text = words.charAt(0).toUpperCase() + words.slice(1);
    return { label: text, long: text, where: "Opens this report in Reports", route: r.route, intent: null, params: [], outline: { kind: "report", metric } };
  }
  if (tool === "memory.read" || tool === "memory.search") {
    const d = data as { path?: unknown; body?: unknown; hits?: { path?: unknown }[] } | null;
    const paths = tool === "memory.read" ? [d?.path] : [...new Set((d?.hits ?? []).map((h) => h.path))];
    const path = paths.length === 1 && typeof paths[0] === "string" && MEMORY_NOTE_RE.test(paths[0]) ? paths[0] : null;
    const r = path ? checkRoute("/app/memory", { hosted }) : null;
    if (!path || !r?.ok) return null;
    const text = chipWords(noteWords(path, tool === "memory.read" ? d?.body : null), null);
    return { label: text, long: text, where: "Opens Memory at this note", route: r.route, intent: null, params: [], outline: { kind: "note", path } };
  }
  // A read with no page of its own that returned one record (a person's balance) is about that record.
  if (cands.length === 1) return recordTarget(cands[0]![0], objs.get(cands[0]![0]), cands[0]![1], hosted);
  return null;
}

const keyOf = (t: Pick<AnswerSource, "route" | "outline">) => `${t.route}|${JSON.stringify(t.outline)}`;

/** Where a sentence stops: its full stop, question or exclamation mark and closing marks, then a space or the end. */
const STOP_RE = /(?<!(?:^|[^A-Za-z])[A-Za-z])[.!?]+["')\]*_]*(?=\s|$)/g;
type Group = { start: number; end: number };

/**
 * The words a citation group cites: its own sentence, never the line's other sentences or what another citation in it
 * cites (Nitish's "8 pending proposals" chips, 2026-10-27: "Eight cards wait for you [res_3]. The CA EDD response is
 * due first [res_3]." once gave the first citation the CA EDD card and dropped the second as a repeat). That is the
 * sentence's words before it, back to where the sentence or the citation before it ends, and the words after it to the
 * sentence's end, unless a later citation in the sentence closes them (then they are that one's). A citation that
 * leads its sentence cites the words after it.
 */
function citedWords(text: string, g: Group, prev: Group | undefined, next: Group | undefined): string {
  const lineStart = text.lastIndexOf("\n", g.start - 1) + 1;
  const nl = text.indexOf("\n", g.end);
  const lineEnd = nl < 0 ? text.length : nl;
  const from = prev && prev.end > lineStart ? prev.end : lineStart;
  let start = from;
  for (const m of text.slice(from, g.start).matchAll(STOP_RE)) start = from + m.index + m[0].length;
  const stop = text.slice(g.end, lineEnd).matchAll(STOP_RE).next().value;
  const end = stop ? g.end + stop.index : lineEnd;
  const closes = next && next.start < Math.min(end, lineEnd) ? next.start : null;
  const before = text.slice(start, g.start);
  const after = text.slice(g.end, closes ?? end);
  if (!/[A-Za-z0-9]{2}/.test(before)) return after;
  return closes === null ? `${before} ${after}` : before;
}

/** A list item that opens with a bold label ("- **CA EDD response**: due November 20 ..."): its label and its words. */
const LABELLED_RE = /^\s*(?:[-*\u2022]|\d+[.)])\s+(\*\*|__)(.+?)\1/;
function labelledItem(text: string, g: Group): { label: string; item: string } | null {
  const lineStart = text.lastIndexOf("\n", g.start - 1) + 1;
  const nl = text.indexOf("\n", g.end);
  const line = text.slice(lineStart, nl < 0 ? text.length : nl);
  const m = LABELLED_RE.exec(line);
  return m ? { label: m[2]!, item: line.replace(LABELLED_RE, "$2").replace(CITE_RE, " ").replace(/[*[\]]+/g, " ") } : null;
}

/** Every citation of a chat answer that has a page to open, in the answer's order (none when it has no citations). */
export function answerSources(steps: readonly StepLike[], summary: string | null | undefined, opts: { hosted?: boolean } = {}): AnswerSource[] {
  const text = (summary ?? "").replace(/\r\n/g, "\n");
  const reads = new Map<string, StepLike>();
  for (const s of steps) {
    const o = outcomeOf(s);
    if (s.kind === "tool_call" && !(s.toolName ?? "").startsWith("ui__") && o?.ok && o.status === "done" && typeof o.resultId === "string" && ENTITY_RE.test(o.resultId)) reads.set(o.resultId, s);
  }
  const cites = [...text.matchAll(CITE_RE)].slice(0, 80).map((m) => ({ id: m[0], start: m.index, end: m.index + m[0].length }));
  // Citations side by side ("[res_1] [res_2]") cite the same words (citedWords).
  const groups: { start: number; end: number; ids: string[] }[] = [];
  for (const c of cites) {
    const g = groups.at(-1);
    if (g && BETWEEN_RE.test(text.slice(g.end, c.start))) { g.ids.push(c.id); g.end = c.end; } else groups.push({ start: c.start, end: c.end, ids: [c.id] });
  }
  const seen = new Map<string, number>();
  const out: (AnswerSource & { long: string })[] = [];
  let last: string | null = null;
  groups.forEach((g, gi) => {
    // A labelled item is about what its label names, wherever in the item its citation sits (Nitish, 2026-10-27:
    // "- **CA EDD response**: due November 20. It needs a signed reply [res_3]." is that card, not the list it is in).
    const labelled = labelledItem(text, g);
    const segs = labelled ? [labelled.label, labelled.item] : [citedWords(text, g, groups[gi - 1], groups[gi + 1])];
    for (const id of g.ids) {
      const nth = seen.get(id) ?? 0;
      seen.set(id, nth + 1);
      const step = reads.get(id);
      const t = step ? targetFor(step, segs, !!opts.hosted) : null;
      if (!t) continue;
      // Never the same chip twice in a row: the second would only open the same thing again. A labelled item shows
      // no chip (its label is the link), so its source is always kept, even beside the same one.
      const key = keyOf(t);
      if (key === last && !labelled) continue;
      last = key;
      out.push({ cite: id, nth, ...t });
    }
  });
  // Two different things that would read the same say what tells them apart (a request's days, a notice's due date).
  return out.map(({ long, ...s }) => (out.some((x) => x.label === s.label && keyOf(x) !== keyOf(s)) ? { ...s, label: long } : s));
}
