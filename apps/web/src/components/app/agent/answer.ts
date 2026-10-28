// A chat answer as copy, at display time only. The model writes plain text with Markdown habits (**bold**, `code`,
// "- " bullets) and cites the tool results it rests on by id. The grounding check runs on the stored text, which never
// changes here; this module only decides what a person reads: a small safe Markdown subset (bold, inline code, bullet
// lists; never HTML or links), each cited result as a numbered source chip, no record ids (an id used as a line label
// goes, saying its record's name where the line does not; any other id reads as its record's name from the run's
// results, else a generic word), a run of short lines that each give one item as a list, no enum codes and no ISO dates.
import { bracketedIds, CODE_WORDS, humanDateText, humanLine, sentenceCase } from "../copy";

export type AnswerSpan = { t: "text"; s: string } | { t: "b"; s: string } | { t: "code"; s: string } | { t: "cite"; n: number };
/** `head`: a group label, a bold line on its own that heads the list after it ("**Waiting for you**"). */
export interface AnswerBlock { kind: "p" | "ul"; items: AnswerSpan[][]; head?: boolean }
export interface ParsedAnswer { blocks: AnswerBlock[]; cites: string[] }

/** A cited result or saved artifact: `res_0001`, art_ab12. */
const CITE_ID = "(?:res|art)_[A-Za-z0-9]+";
/** One citation as the model writes it: bare, backticked, bracketed or bold. */
const CITE_ONE = `(?:\\*\\*|\`|\\[)?\\b(${CITE_ID})\\b(?:\\*\\*|\`|\\])?`;
const SENTINEL = (i: number) => `\u0001${i}\u0001`;
const SENTINEL_RE = /\u0001(\d+)\u0001/g;
/** Any other row id the model may quote (people, pay rates, requests, proposals, runs). */
const OTHER_ID = "(?:wrk|prt|tor|exp|prp|ofr|hir|ntc|run|rtr|doc|cnt|pyc|psn|usr)_[A-Za-z0-9_]*\\d[A-Za-z0-9_]*";
/** Any record id, of every kind, but never a citation (res_, art_). */
const RECORD_ID = "(?!(?:res|art)_)[a-z]{2,5}_[A-Za-z0-9_]*\\d[A-Za-z0-9_]*";

/** What the run's results call each record, by id (recordNames). */
export type RecordNames = ReadonlyMap<string, string>;

// ---- an id used as a line label ---------------------------------------------------------------------------------

/** A list marker the line already had ("- ", "1. "). */
const MARK_RE = /^(\s*(?:[-*•+]|\d{1,2}[.)])\s+)/;
/**
 * The label at a line's start: "[prp_0015] ", "**prp_0015**: ", "`prp_0015` - ". A bare id that runs on into the
 * sentence ("prp_0015 waits for you") is prose, not a label, and reads as its record's name.
 */
const LABEL_RE = new RegExp(`^(?:\\*\\*)?(?:\\[\\s*\`?(?:${RECORD_ID})\`?\\s*\\]|\\(\\s*\`?(?:${RECORD_ID})\`?\\s*\\)|\`?(?:${RECORD_ID})\`?(?:\\*\\*)?(?=\\s*[:\\u2013\\u2014]|\\s+-\\s))(?:\\*\\*)?\\s*[:\\u2013\\u2014-]?\\s*(?=\\S)`);

const LABEL_ID_RE = new RegExp(RECORD_ID);

/**
 * A labelled line without its label id. A card's line after its id is its headline, which already names it ("[prp_0015]
 * File one CA EDD response..."), and so is a line that says its record's name: the id just goes. Any other line keeps
 * who or what the label named, in words: "pay_2026_10_30: draft, 4 paychecks flagged" reads "The Oct 30 run: draft, 4
 * paychecks flagged", "wrk_0026: raise to $95,000 pending" reads "Lena Brooks: raise to $95,000 pending" (the generic
 * word when the run names no one, unless the line is a sentence of its own).
 */
function unlabelled(label: string, rest: string, names: RecordNames | undefined): string {
  const id = LABEL_ID_RE.exec(label)![0];
  const name = names?.get(id) ?? null;
  const sentence = /^[A-Z]/.test(rest);
  if (id.startsWith("prp_") && sentence) return rest;
  if (name && rest.toLowerCase().includes(name.replace(/^the /i, "").toLowerCase())) return rest;
  if (!name && sentence && !id.startsWith("pay_")) return rest;
  // A kind with no word of its own ("ofb_0001") would only read as its id: it goes.
  const said = name ?? humanLine(id);
  if (said === id) return rest;
  // "[id] waits for you" runs on from its label; "id: draft" and "id - draft" set what follows apart.
  const apart = /[:\u2013\u2014]|\s-\s*$|-\s*$/.test(label.slice(label.indexOf(id) + id.length));
  return `${sentenceCase(said)}${apart ? ":" : ""} ${rest}`;
}

/**
 * Ids used as line labels go: the live model wrote the cards waiting for a decision as "[prp_0015] File one CA EDD
 * response..." lines (a task ends that way, contracts ext/present.ts PER_CARD_RE), which once read "[the proposal]
 * File...". The line keeps what its label named when it does not say it itself (unlabelled). A run of two or more
 * labelled lines (blank lines between them do not break it) is a run of items, one each, and reads as a list; a lone
 * labelled line stays a line of its paragraph.
 */
function dropLineLabels(text: string, names: RecordNames | undefined): string {
  const lines = text.split("\n");
  const labelled = lines.map((l) => {
    const mark = MARK_RE.exec(l)?.[1] ?? "";
    const m = LABEL_RE.exec(l.slice(mark.length));
    return m ? { mark, rest: unlabelled(m[0], l.slice(mark.length + m[0].length), names) } : null;
  });
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const at = labelled[i];
    if (!at) { out.push(lines[i]!); continue; }
    // The labelled lines of this run, and any blank lines between them.
    let j = i;
    const run = [i];
    for (let k = i + 1; k < lines.length; k++) {
      if (labelled[k]) { run.push(k); j = k; continue; }
      if (lines[k]!.trim()) break;
    }
    if (run.length === 1) { out.push(`${at.mark}${at.rest}`); continue; }
    for (const k of run) out.push(`- ${labelled[k]!.rest}`);
    i = j;
  }
  return out.join("\n");
}

// ---- a run of item lines ----------------------------------------------------------------------------------------

/**
 * A line that introduces items by counting them ("Two approvals are waiting for you", "You have 8 approvals waiting");
 * never a day ("from November 23 waits").
 */
const COUNT_RE = /(?<!\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+)\b(two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d{1,3})\s+(?:[a-z-]+\s+){0,2}[a-z-]+s\b/i;
const COUNT_WORDS = ["two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
/** A line that goes on with the prose rather than giving an item: a closing question, a lead-in word, a pronoun. */
const NOT_ITEM_RE = /\?$|^(?:Next|Note|Notes|Then|Also|So|But|And|Or|Source|Sources|Why|Tip|It|Its|They|Their|This|That|These|Those|There|Here|He|She|His|Her|Nothing|None|Both|All|Each|Would|Should|Do|Does|Can|Shall|Want)\b/;
const ITEM_CHARS = 120;
const CITES_RE = new RegExp(`\\s*(?:\\*\\*|\`|\\[)?\\b${CITE_ID}\\b(?:\\*\\*|\`|\\])?`, "g");

/**
 * A run of short lines that each give one item reads as a list (Nitish, 2026-10-27), labelled or not: two or more lines
 * in a row of one sentence each, at most ITEM_CHARS without their citations, after a line that introduces them, by a
 * colon at its end or by counting them (as many as it counts, or fewer). A blank line may follow a colon. Lines that go
 * on with the prose (a closing question, "Next:", one that starts with a pronoun) are not items.
 */
function itemRuns(text: string): string {
  const lines = text.split("\n");
  const plain = (l: string) => l.replace(CITES_RE, "").trim();
  const item = (l: string) => {
    const p = plain(l);
    return !!p && !BULLET.test(l) && p.length <= ITEM_CHARS && !/[.!?]\s+\S/.test(p) && !p.endsWith(":") && !NOT_ITEM_RE.test(p);
  };
  for (let i = 0; i < lines.length - 2; i++) {
    const intro = plain(lines[i]!);
    if (!intro || BULLET.test(lines[i]!)) continue;
    const colon = intro.endsWith(":");
    const count = COUNT_RE.exec(intro)?.[1]?.toLowerCase();
    const word = count ? COUNT_WORDS.indexOf(count) : -1;
    const most = !count ? 0 : word >= 0 ? word + 2 : Number(count);
    if (!colon && most < 2) continue;
    let j = i + 1;
    if (colon) while (j < lines.length && !lines[j]!.trim()) j++;
    let k = j;
    while (k < lines.length && item(lines[k]!)) k++;
    if (k - j < 2 || (!colon && k - j > most)) continue;
    for (let n = j; n < k; n++) lines[n] = `- ${lines[n]!.trim()}`;
    i = k - 1;
  }
  return lines.join("\n");
}

// ---- an id in prose, named --------------------------------------------------------------------------------------

/** Nouns that may stand before an id ("the notice ntc_0004"). */
const ID_NOUNS = "notice|worker|person|proposal|card|request|time-off request|expense|offer|filing|account|case";
/** An id in prose; never one inside a path ("entities/people/wrk_0026.md" is a memory page). */
const PROSE_ID_RE = new RegExp(`(?<![\\w/])((?:[Tt]he )?(?:(?:${ID_NOUNS}) )?)(${RECORD_ID})(?![\\w/]|\\.\\w)(?!,\\s+[A-Z][a-z]+ [A-Z])`, "g");

/**
 * An id in prose reads as its record when the run's results name it ("waits on ntc_0004" is "waits on the CA EDD
 * benefit charge notice", "wrk_0026's raise" is "Lena Brooks's raise"). "the notice ntc_0004" becomes the name; a
 * noun without "the" ("Lena Brooks's expense exp_0005") already names it, so only the id goes. An id in square brackets
 * that points at the words before it goes, and one the sentence needs as a noun reads as a bare one ("Waiting on
 * [prp_0015] and [prp_0016]": bracketedIds). An id the results do not name is left for humanLine's generic word ("the
 * proposal"), as is an id right before the name it stands for ("exp_0005, Kenji Watanabe: ...").
 */
function nameIds(text: string, names: RecordNames | undefined): string {
  const t = bracketedIds(text, RECORD_ID);
  if (!names?.size) return t;
  return t.replace(PROSE_ID_RE, (m, pre: string, id: string, at: number, all: string) => {
    const name = names.get(id);
    if (!name) return m;
    if (pre && !/^the /i.test(pre)) return pre.trimEnd();
    const start = /(?:^|\n|[.!?]\s+)$/.test(all.slice(0, at)) || /^The /.test(pre);
    return start ? name[0]!.toUpperCase() + name.slice(1) : name;
  });
}

/** What a person's record of each kind is called after their name ("Ruth Okoro's time-off request"). */
const OWNED_NOUN: Record<string, string> = { tor: "time-off request", exp: "expense", offr: "offer", ofr: "offer", ofb: "offboarding case" };
/** What an agency's record of each kind is ("the CA EDD benefit charge notice"). */
const AGENCY_NOUN: Record<string, string> = { ntc: "notice", fil: "filing", txa: "account" };
/**
 * A proposal's headline is a command ("File DE 9 for Q3 with CA EDD: ..."): one led by a verb reads "the proposal to
 * file DE 9 for Q3 with CA EDD"; any other reads by its subject ("the proposal for Hollis Grey").
 */
const HEADLINE_VERBS = new Set(["File", "Pay", "Approve", "Deny", "Send", "Email", "Post", "Order", "Change", "Set", "Update", "Dispute", "Remind", "Assign", "Cancel", "Clear", "Require", "Store", "Unblock", "Register", "Submit", "Escalate", "Draft", "Create", "Add", "Remove", "Grant", "Enroll", "Start", "Reply", "Respond", "Correct", "Refund", "Reimburse", "Schedule", "Run", "Give"]);
/** A read's "Name (id)" field, as the concise reads write a person ("worker": "Lena Brooks (wrk_0026)"). */
const NAME_FIELD_RE = /^(.{1,80}) \(((?:wrk|prp|tor|exp|ntc)_[A-Za-z0-9_]{1,40})\)$/;
const ENTITY_ID_RE = new RegExp(`^${RECORD_ID}$`);

const words = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim().replace(/\s*\([a-z]{2,5}_[A-Za-z0-9_:]+\)\s*$/, "").slice(0, 60) : null);

/** What a record's read calls it, or null when the read gives no name worth saying. */
function nameOf(o: Record<string, unknown>, id: string): string | null {
  const kind = id.slice(0, id.indexOf("_"));
  if (kind === "wrk") return words(o.name) ?? words(o.display_name) ?? words(o.displayName);
  if (OWNED_NOUN[kind]) {
    const worker = o.worker && typeof o.worker === "object" ? (o.worker as { name?: unknown }).name : o.worker;
    const who = words(o.worker_name) ?? words(o.workerName) ?? words(worker);
    return who ? `${who}'s ${OWNED_NOUN[kind]}` : null;
  }
  if (AGENCY_NOUN[kind]) {
    const agency = words(o.agency_label) ?? words(o.agencyLabel);
    const what = kind === "ntc" ? words(o.kind)?.replaceAll("_", " ") ?? words(o.form_code) : kind === "fil" ? words(o.form_code) ?? words(o.form) : words(o.account_type)?.replaceAll("_", " ");
    return agency ? `the ${[agency, what].filter(Boolean).join(" ")} ${AGENCY_NOUN[kind]}` : null;
  }
  if (kind === "prp") {
    const head = typeof o.headline === "string" ? o.headline.split(/:\s/)[0]!.trim() : "";
    const verb = head.split(" ")[0] ?? "";
    if (HEADLINE_VERBS.has(verb) && head.length <= 60) return `the proposal to ${verb.toLowerCase()}${head.slice(verb.length)}`;
    const subject = o.subject && typeof o.subject === "object" ? words((o.subject as { name?: unknown }).name) : null;
    return subject ? `the proposal for ${subject}` : null;
  }
  return null;
}

function collectNames(v: unknown, out: Map<string, string>, depth: number): void {
  if (depth > 6 || out.size > 200 || !v || typeof v !== "object") return;
  if (Array.isArray(v)) { for (const x of v) collectNames(x, out, depth + 1); return; }
  const o = v as Record<string, unknown>;
  const put = (id: string, name: string | null) => { if (name && !out.has(id)) out.set(id, name); };
  if (typeof o.id === "string" && ENTITY_ID_RE.test(o.id)) put(o.id, nameOf(o, o.id));
  // A record of a person's names the person beside it: { worker_id: "wrk_0003", worker_name: "Ruth Okoro" }.
  const wid = o.worker_id ?? o.workerId;
  if (typeof wid === "string" && wid.startsWith("wrk_")) put(wid, words(o.worker_name) ?? words(o.workerName));
  for (const x of Object.values(o)) {
    const m = typeof x === "string" ? NAME_FIELD_RE.exec(x) : null;
    if (m && m[2]!.startsWith("wrk_")) put(m[2]!, words(m[1]));
  }
  for (const x of Object.values(o)) if (x && typeof x === "object") collectNames(x, out, depth + 1);
}

/**
 * What a run's results call the records they return, by id: a person by their name, a person's request or expense by
 * whose it is, an agency's notice, filing or account by the agency and what it is, a proposal by what it does. Only
 * reads that succeeded count; the first name a record is given wins.
 */
export function recordNames(steps: readonly { kind: string; result?: unknown }[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const s of steps) {
    if (s.kind !== "tool_call") continue;
    const o = (s.result as { outcome?: { ok?: boolean; data?: unknown } } | null)?.outcome;
    if (o?.ok) collectNames(o.data, out, 0);
  }
  return out;
}

/** Citations become numbered sentinels (the same id keeps its number); everything else is plain text. */
function extractCites(text: string): { text: string; cites: string[] } {
  const cites: string[] = [];
  const num = (id: string) => { let i = cites.indexOf(id); if (i < 0) { cites.push(id); i = cites.length - 1; } return i; };
  let out = text;
  // A parenthetical that only points at results: "(res_0014)", "(result `res_0007`)", "(source: res_1, res_2)".
  out = out.replace(/\s*\(([^()\n]{0,100})\)/g, (all, inner: string) => {
    const ids = [...inner.matchAll(new RegExp(CITE_ID, "g"))].map((m) => m[0]);
    if (!ids.length) return all;
    const rest = inner.replace(new RegExp(CITE_ONE, "g"), "").replace(/\b(see|from|per|the|and|in|results?|search|tool|people|payroll|policy|record|source:?|sources:?|ids?)\b/gi, "").replace(/[\s,;:.`*]+/g, "");
    return rest === "" ? ` ${ids.map((id) => SENTINEL(num(id))).join("")}` : all;
  });
  // "..., tied to action result res_0001." points only at the result: the clause goes, its chip stays.
  out = out.replace(new RegExp(`,?\\s*\\b(?:tied|linked|attached|traced)\\s+(?:back\\s+)?to\\s+(?:the\\s+)?(?:(?:action|tool|payroll) )?results?\\s+(?:id\\s+)?${CITE_ONE}`, "gi"), (_m, id: string) => ` ${SENTINEL(num(id))}`);
  // "result `res_0001`", "payroll result res_0227": the noun goes, the citation stays.
  out = out.replace(new RegExp(`\\b(?:(?:payroll|tool|people search|policy|search|action) )?results?\\s+(?:id\\s+)?${CITE_ONE}`, "gi"), (_m, id: string) => SENTINEL(num(id)));
  out = out.replace(new RegExp(CITE_ONE, "g"), (_m, id: string) => SENTINEL(num(id)));
  return { text: out, cites };
}

/**
 * Words for the rest of the answer: no other ids (named from the run's results where it can), no enum codes, audit
 * rows as "audit #N", dates as days.
 */
function wordsOnly(text: string, names?: RecordNames): string {
  return humanLine(humanDateText(nameIds(text
    .replace(new RegExp(`\\s*\\(\\s*\`?${OTHER_ID}\`?(?:\\s*,\\s*\`?${OTHER_ID}\`?)*\\s*\\)`, "g"), "")
    .replace(new RegExp(`\`(${OTHER_ID}|pay_\\d{4}_\\d{2}_\\d{2}|\\d{4}-\\d{2}-\\d{2}(?:T[\\d:.]+(?:Z|[+-]\\d{2}:\\d{2})?)?|\\$?[\\d,]+(?:\\.\\d+)?%?)\``, "g"), "$1"), names)
    // A pay rate the sentence points at by its row id. A clause that is only the pointer goes with its verb ("...,
    // recorded under pay rate prt_0052." and "..., under pay rate record prt_0052." end at the date before them); a
    // pointer the sentence leans on keeps its preposition and noun ("comes from pay rate prt_0052, set at" is "comes
    // from the new pay rate, set at").
    .replace(/,\s*(?:and\s+)?(?:(?:was|is|are)\s+)?(?:recorded|stored|saved|filed|logged|kept|captured)\s+(?:under|in|as|with|on)\s+(?:the\s+)?(?:new\s+)?pay rate(?:\s+(?:record|row|id))?\s+`?prt_[A-Za-z0-9_]+`?(?=\s*(?:[.,;)\u0001]|$))/gm, "")
    .replace(/,\s*(?:under|in|as|per|on|from|with)\s+(?:the\s+)?(?:new\s+)?pay rate(?:\s+(?:record|row|id))?\s+`?prt_[A-Za-z0-9_]+`?(?=\s*(?:[.;)\u0001]|$))/gm, "")
    .replace(/\b(under|in|as|per|on|from|with)\s+(?:the\s+)?(?:new\s+)?pay rate(?:\s+(?:record|row|id))?\s+`?prt_[A-Za-z0-9_]+`?/g, "$1 the new pay rate")
    .replace(/\b(?:pay rate|rate)(?:\s+(?:record|id))?\s+`?prt_[A-Za-z0-9_]+`?/g, "pay rate")
    .replace(/\b(?:the )?(?:audit )?action (?:with )?(?:sequence|seq\.?)(?: number)? (?:\*\*)?(\d+)(?:\*\*)?/gi, "audit #$1")
    .replace(/\b(?:audit )?(?:sequence|seq\.?) (?:\*\*)?(\d+)(?:\*\*)?/gi, "audit #$1")
    .replace(/\b(recorded|logged|saved) (in|as|by) action #?(\d+)\b/g, (_m, v: string, p: string, n: string) => `${v} ${p === "by" ? "in" : p} audit #${n}`)
    .replace(/\baudit #(\d+)\s*\(audit #\1\)/g, "audit #$1")
    .replace(/(`?)\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b\1/g, (_m, _q: string, c: string) => CODE_WORDS[c] ?? c.toLowerCase().replaceAll("_", " "))));
}

/** Dashes as Weft's copy writes them: a day or number range reads "23 to 25", any other dash a comma. */
function dashes(text: string): string {
  return text.replace(/(\d)\s*[\u2013\u2014]\s*(\d)/g, "$1 to $2").replace(/\s*[\u2013\u2014]\s*/g, ", ");
}
/** Leftover pointers once the ids are chips: "Source: [1]." keeps the chip; "Source: ." goes. */
function tidy(text: string): string {
  return text
    .replace(/\b(?:Sources?|Cited|See):?\s*(?=\u0001)/g, "")
    .replace(/\b(?:Sources?|Cited):?\s*(?:[,;.]\s*)+(?=$|\n|[A-Z])/gm, "")
    .replace(/\s+(\u0001\d+\u0001)/g, " $1")
    .replace(/(\u0001\d+\u0001)\s*,\s*(?=\u0001)/g, "$1")
    .replace(/(\u0001\d+\u0001)\s+(?=\u0001)/g, "$1")
    .replace(/,\s*(?=\u0001\d+\u0001\s*[.;]?\s*(?:$|\n))/gm, " ")
    .replace(/\(\s*\)/g, "")
    .replace(/[ \t]+([.,;:!?])/g, "$1")
    .replace(/([.!?])[ \t]+[.,;:](?!\d)/g, "$1")
    .replace(/,\s*\./g, ".")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+\n/g, "\n");
}

function inline(line: string): AnswerSpan[] {
  const out: AnswerSpan[] = [];
  const re = /\*\*([^*\n]+?)\*\*|`([^`\n]+)`|\u0001(\d+)\u0001/g;
  let at = 0;
  const text = (s: string) => { const v = s.replace(/\*\*|__/g, ""); if (v) out.push({ t: "text", s: v }); };
  /**
   * Bold or code words, with any citation inside them a chip of its own where it stands ("**Ruth Okoro, November 23
   * to 27 [res_0007]**"), so every citation is counted in the order the server counts them (chipsOf) and no sentinel
   * shows. The spaces at its edges stay plain text, as before a chip anywhere else.
   */
  const marked = (t: "b" | "code", s: string) => {
    let from = 0;
    const piece = (p: string) => {
      const lead = /^\s*/.exec(p)![0], core = p.trim(), tail = p.slice(lead.length + core.length);
      if (lead) out.push({ t: "text", s: lead });
      if (core) out.push({ t, s: core });
      if (tail) out.push({ t: "text", s: tail });
    };
    for (const m of s.matchAll(SENTINEL_RE)) {
      piece(s.slice(from, m.index));
      out.push({ t: "cite", n: Number(m[1]) + 1 });
      from = m.index + m[0].length;
    }
    piece(s.slice(from));
  };
  for (const m of line.matchAll(re)) {
    text(line.slice(at, m.index));
    if (m[1] !== undefined) marked("b", m[1]);
    else if (m[2] !== undefined) marked("code", m[2]);
    else out.push({ t: "cite", n: Number(m[3]) + 1 });
    at = m.index + m[0].length;
  }
  text(line.slice(at));
  return out;
}

const BULLET = /^\s*(?:[-*•]|\d+[.)])\s+/;
/** A bold line on its own ("**Waiting for you**", "**On file:**"). */
const BOLD_LINE = /^\s*\*\*[^*\n]+\*\*\s*:?\s*$/;

/**
 * The answer as blocks of spans; `cites` lists the cited ids in chip order (chip n is cites[n - 1]). `names`: what the
 * run's results call its records (recordNames), so an id in the prose reads as its record. A bold line on its own
 * right before a list is that list's group label, a block of its own even with no blank line before it.
 */
export function parseAnswer(raw: string, names?: RecordNames): ParsedAnswer {
  const { text, cites } = extractCites(itemRuns(dropLineLabels(raw.replace(/\r\n/g, "\n"), names)));
  const lines = tidy(dashes(wordsOnly(text, names))).split("\n").map((l) => l.replace(/^\s{0,3}#{1,6}\s+/, "").trimEnd());
  const blocks: AnswerBlock[] = [];
  for (const [i, l] of lines.entries()) {
    if (!l.trim()) { blocks.push({ kind: "p", items: [] }); continue; }
    if (BOLD_LINE.test(l) && BULLET.test(lines.slice(i + 1).find((n) => n.trim()) ?? "")) { blocks.push({ kind: "p", items: [inline(l)], head: true }); continue; }
    if (BULLET.test(l)) {
      const last = blocks[blocks.length - 1];
      const item = inline(l.replace(BULLET, ""));
      if (last?.kind === "ul") last.items.push(item); else blocks.push({ kind: "ul", items: [item] });
      continue;
    }
    const last = blocks[blocks.length - 1];
    if (last?.kind === "p" && last.items.length) last.items.push([{ t: "text", s: "\n" }, ...inline(l)]);
    else blocks.push({ kind: "p", items: [inline(l)] });
  }
  return { blocks: blocks.filter((b) => b.items.length > 0), cites };
}

/** One line of plain words for a list (Recent answers): no chips, no Markdown marks, lines joined. */
export function answerPlain(raw: string, names?: RecordNames): string {
  const { blocks } = parseAnswer(raw, names);
  return blocks
    .flatMap((b) => b.items.map((spans) => spans.map((s) => (s.t === "cite" ? "" : s.s)).join("").replace(/\s*\n\s*/g, " ").trim()))
    .filter(Boolean)
    .join(" ")
    .replace(/([.!?])(?:\s+[.,;:](?!\d))+/g, "$1")
    .replace(/\s+([.,;:])/g, "$1")
    .replace(/ {2,}/g, " ")
    .trim()
    .replace(SENTINEL_RE, "");
}
