// The instant path for "where is X" and "how do I Y" (research/cursor-assistant.md 4.3): a deterministic resolver over
// the help corpus, the screen map's labels and the nav registry. When it matches confidently, the assist run plays its
// answer through the same presentation tools and the same executor checks, on a stand-in provider that makes no model
// call and costs nothing. What it plays follows the request's show tier (the conversation spec 3.4): "none" answers in
// words with a "Take me there" chip, "locate" points on this page or answers in words with the chip, "show" opens the
// page and points, "walk" plays the walkthrough. Anything else (a question that needs data, a request to change
// something, two equally good matches) goes to the model.
import type { ModelProvider } from "@weft/contracts";
import {
  anchorOn, ASSIST_ANCHORS, ASSIST_HELP, ASSIST_NAV, CHOICE_TEXT_RE, ENTITY_RE, readsShowRequest, recordReadOf, routePattern, splitRoute, type AssistInput, type ScreenItem, type ShowTier,
} from "../../../contracts/src/ext/assist";

export interface AssistCall { name: "ui__point" | "ui__navigate" | "ui__show" | "ui__say" | "ui__handoff" | "ui__steps"; args: Record<string, unknown> }
/**
 * help, screen, nav: an instant answer; choice: a pick from an earlier question's options; handoff: a change request,
 * which code hands to the full agent; pointer: an explain question about a record the person's access does not open
 * (the pointer read was refused), answered in code words with no model call; voice: a spoken approve or deny while the
 * thread has open proposals, answered in code words (voice never decides a card).
 * `place`: where the answer lives, when it was said in words instead of moving there (a request that did not ask to be
 * shown); the trace offers it as the "Take me there" chip.
 */
export interface AssistResolution { via: "help" | "screen" | "nav" | "choice" | "handoff" | "pointer" | "voice"; id: string; calls: AssistCall[]; place?: { route: string; anchor: string | null; label: string } }

/** A request to change something (not a where or how question): the full agent takes it, with proposals a person approves. */
const CHANGE = /^(?:(?:please|can you|could you|would you|i want to|i need to|help me)\s+)?(?:give|raise|pay|fix|change|update|set|add|remove|delete|terminate|fire|hire|enroll|cancel|submit|run|process|correct|adjust|book|request|schedule|send|email|file|create|reimburse|issue|increase|decrease|transfer|offboard|onboard|correct|rehire)\b/;
/**
 * Decisions on a proposal (approve, deny) are a person's alone, so they are not handed off: the assistant shows the
 * proposal's approval card and the person makes the call (the model's own answer).
 */
export function readsAsChange(question: string): boolean {
  return CHANGE.test(norm(question));
}
/**
 * A request for what needs attention across an area ("Can you explain everything in time off that I have to look at
 * that's important?"): the assist reads cannot list time-off requests, approvals, expenses or offers, so the full
 * agent takes it (Nitish, 2026-10-28: asked on Home, the assist read the four approved requests the page listed and
 * left out the three waiting for a decision). Both an overview word and an area are needed; "what is waiting" alone
 * or a question about one record is not one. "decid[e]" matches the word without spelling the approval API's name, which
 * the brain never does (tests/boundaries.test.ts rule 3).
 */
const OVERVIEW = /\b(?:everything|anything|all (?:the )?(?:things|items)|what(?:'s| is| are| do| does| should)?)\b[^.?!]{0,80}\b(?:important|attention|(?:look|looking) (?:at|into)|waiting|pending|outstanding|overdue|due (?:this|next|today|tomorrow|soon)|coming up|to (?:do|review|decid[e])|i should know|on my plate)\b/;
const AREA = /\b(?:time off|time-off|leave|pto|vacations?|sick|approvals?|inbox|expenses?|payroll|pay runs?|hiring|offers?|onboarding|offboarding|benefits|compliance|taxes|notices|training|contractors?)\b/;
/** Home and the Inbox gather every area: there, what needs attention or what is waiting names them all (contracts ASSIST_NAV). */
const EVERY_AREA_PAGES: readonly string[] = ["/app", "/app/inbox"];
/** `route`: the page asked on; on Home or the Inbox an overview needs no area word ("What's waiting for me?"). */
export function readsAsOverview(question: string, route?: string | null): boolean {
  const t = norm(question);
  if (!OVERVIEW.test(t)) return false;
  return AREA.test(t) || (!!route && EVERY_AREA_PAGES.includes(routePattern(route) ?? ""));
}

/**
 * What the assist reads cannot list (contracts ASSIST_READS: people, pay runs, tax rates, notices, the audit log,
 * memory, and one record by its id). Asked about any of these, the cursor has nothing to read the answer from, so the
 * full agent takes it: its lists hold time-off requests, approvals and expenses, and code routes in each area's own
 * read (apps/api chat-allowlist.ts, from the words or the page). Audit 2026-10-28: "Who is out today?", "Which laptops
 * are still unassigned?" and "What's overdue on the compliance calendar?" stayed with a model that could read none.
 */
const BEYOND = new RegExp(`\\b(?:${[
  // time off and who is out
  "time off", "time-off", "pto", "vacations?", "sick", "on leave", "leave requests?", "holidays?", "ooo", "out of (?:the )?office", "balances?", "accru\\w*",
  "(?:who'?s|who is|who are|anyone|anybody) (?:out|off|away)", "(?:is|are) \\w+(?:'s)? (?:out|off|away)",
  // approvals and the Inbox ("approval" alone may be a pay run's own deadline)
  "approvals", "(?:needs?|awaiting|waiting (?:for|on)|pending) (?:my |your )?approval", "inbox", "proposals?", "cards?", "my queue",
  // expenses
  "expenses?", "claims?", "receipts?", "reimburse\\w*", "mileage",
  // benefits
  "benefits?", "open enrollment", "enroll\\w*", "elect(?:ed|ion|ions|ing)?", "waiv(?:e|ed|er|ers|ing)", "medical", "dental", "vision", "carriers?", "premiums?",
  // IT ("IT" itself only in capitals, below)
  "laptops?", "devices?", "hardware", "macbooks?", "provision\\w*", "deprovision\\w*", "sso", "github", "google workspace", "(?:it|system|google|github|slack|chat|email) accounts?",
  // contractors, hiring and integrations
  "contractors?", "pay-?outs?", "hiring", "offers?", "candidates?", "recruit\\w*", "applicants?", "open roles?",
  "integrations?", "sync\\w*", "workday", "greenhouse", "checkr", "hireright", "docusign", "conflicts?",
  // reports, routines and permissions
  "charts?", "graphs?", "plot", "trends?", "turnover", "break-?downs?", "routines?", "automations?", "permissions?", "who can",
  // the compliance calendar, filings, registrations, training and hand-offs
  "compliance", "overdue", "filings?", "filed", "registrations?", "registered", "trainings?", "harassment", "courses?", "hand-?offs?", "escalat\\w*",
].join("|")})\\b`);
const BEYOND_CASED = /\bIT\b/;
/** Offboarding: one person's case steps are in people.get, so only a question that names no one (the list) is beyond. */
const OFFBOARDING = /\b(?:offboard\w*|terminat\w*|last days?|leaving|cobra)\b/;
/** Pages the assist reads cannot list (contracts ASSIST_READS): there an ordinary data question is the full agent's. */
const NO_READ_PAGES: readonly string[] = ["/app/inbox", "/app/time-off", "/app/expenses", "/app/benefits", "/app/it", "/app/contractors", "/app/hiring", "/app/integrations", "/app/reports", "/app/routines", "/app/offboarding", "/app/settings", "/app/settings/permissions"];
/** Compliance tabs other than rates and notices (the registrations tab is its default) list what the assist cannot read. */
const COMPLIANCE_READ_TABS: readonly string[] = ["rates", "notices"];
/** What the assist reads do hold: a person's details, a pay run, a tax rate, a notice, the audit log. */
const ASSIST_AREA = /\b(?:salary|salaries|pay rates?|title|job title|manager|department|start date|address|bank|w-?4|pay ?runs?|payroll|payday|tax rates?|rates?|sui|suta|futa|notices?|audit)\b/;
/** A question or a report asked for, not a remark ("thanks", "ok"). */
const ASKS = /^(?:(?:please|can you|could you|would you|will you)\s+)*(?:who|whose|what|which|when|why|how|is|are|was|were|has|have|had|did|does|do|should|will|any|anything|list|tell me|show me|give me|summari[sz]e|explain|check|find|count)\b/;
/** A decision asked for ("Approve Ruth's time off", "Approve everything in my Inbox"): the person's own, answered at the pointer. */
const DECIDES = /^(?:(?:please|can you|could you|would you|will you|go ahead and)\s+)*(?:approve|deny|reject|decline|sign off)\b/;
/** About the page itself (what it is for, what a word on it means): answered from the screen map, no data needed. */
const ABOUT_PAGE = /^(?:(?:please|can you|could you)\s+)*(?:(?:what(?:'s| is)|explain) (?:this|the) (?:page|screen|tab|view)\b|what (?:does|can) (?:this|the) (?:page|screen|tab|view) (?:do|show|mean)\b|what (?:does|do) [^.?!]{1,60} mean\b)/;
/** "this" or "here" means what is under the pointer (the assist prompt rule 3). */
const DEICTIC = /\b(?:this|these|here)\b/;

/** The record under the pointer (or selected), when records.get has a read for its kind; a paycheck reads as its run. */
function pointerRecord(input: AssistInput): string | null {
  const raw = input.cursor.under?.entity ?? input.cursor.selection?.entity ?? null;
  const id = raw?.split(":")[0] ?? null;
  return id && ENTITY_RE.test(id) && recordReadOf(id) ? id : null;
}

/**
 * A question that needs data the assist reads cannot list: it names such an area, or it is asked on a page whose data
 * they cannot list and names nothing they hold. The cursor keeps a decision (the person's own), a request to be shown
 * (it moves the page), a question about the page itself, and "this" or "here" about a record under the pointer that
 * records.get reads.
 */
export function readsBeyondAssist(question: string, input: AssistInput, show: ShowTier = "none"): boolean {
  const t = norm(question);
  if (!t || DECIDES.test(t) || show === "show" || show === "walk" || ABOUT_PAGE.test(t)) return false;
  if (DEICTIC.test(t) && pointerRecord(input)) return false;
  if (BEYOND.test(t) || BEYOND_CASED.test(question) || (OFFBOARDING.test(t) && namesIn(question.trim()).length === 0)) return true;
  const { path, query } = splitRoute(input.screen.route);
  const page = routePattern(path) ?? path;
  const tab = new URLSearchParams(query ?? "").get("tab") ?? input.screen.tab ?? "";
  const noRead = NO_READ_PAGES.includes(page) || (page === "/app/compliance" && !COMPLIANCE_READ_TABS.includes(tab));
  return noRead && (ASKS.test(t) || question.trim().endsWith("?")) && !ASSIST_AREA.test(t);
}
/** "Lena Brooks (wrk_0026)": the person picked one of an earlier question's options (contracts choiceText). */
const CHOICE = CHOICE_TEXT_RE;
/**
 * An earlier request that only asked to open a record ("Open the account executive's record"): a choice answers it by
 * opening the one picked. One that asked for something about the record (a paycheck, a tab, a figure) goes to the
 * model with the earlier turn, so the choice continues that request instead.
 */
const OPEN_ONLY = /^(?:(?:please|can you|could you)\s+)?(?:open|show(?: me)?|go to|take me to|pull up|bring up|find)\b(?:(?!\b(?:paychecks?|pay ?stubs?|pay|tax(?:es)?|withholding|time off|pto|leave|benefits?|salary|expenses?|documents?|onboarding|tab|flags?|history|why|how|when|what)\b).)*$/;
const CHOICE_INTENT: Record<string, { intent: string; param: string }> = { wrk_: { intent: "people.open", param: "workerId" }, pay_: { intent: "payroll.open", param: "payrollId" }, prp_: { intent: "approval.card", param: "proposalId" } };

/** Questions about where something is or how to do something, in the person's words. */
const WHERE_HOW = /^(?:where(?:'s| is| are| do| can| would| should)?|how (?:do|can|would|should) (?:i|we|you)|how to|take me|go to|bring me|show me where|find)\b/;
/** A polite opener before a where or how question ("Can you show me where...", "Could you tell me how to..."). */
const POLITE_OPENER = /^(?:(?:please|kindly|can you|could you|would you|will you|tell me|show me)\s+)+(?=(?:where|how|show me where|take me|go to|bring me|find)\b)/;
/** A how question about doing something ("how do I add a contractor"), not about finding a place: a page answers where to start. */
const HOW_TO_DO = /^how (?:do|can|would|should) (?:i|we|you) (?!find|get to|open|reach|see|go to|navigate|locate|get there)\w+|^how to (?!find|get to|open|reach|see|go to|navigate|locate)\w+/;
/** Questions that need data (a figure, a reason, a time) go to the model, which reads before it answers. */
const NEEDS_DATA = /\b(?:how (?:many|much|long|often)|why|total|sum|average|count|balance|cost|owe|when (?:is|was|does|did|are|were))\b/;

const STOP = new Set(["the", "a", "an", "is", "are", "do", "i", "we", "my", "our", "to", "of", "on", "in", "for", "where", "how", "can", "find", "go", "me", "show", "take", "it", "this", "that", "page", "button", "there", "would", "should", "s", "you", "with", "and"]);

function norm(text: string): string {
  return text.toLowerCase().replace(/[‘’]/g, "'").replace(/[?!.,;:]+/g, " ").replace(/\s+/g, " ").trim();
}
const words = (s: string) => norm(s).split(" ").filter((w) => w && !STOP.has(w));

/**
 * The app's own words: every word of a page's label and words, a help entry's label and an anchor's label. Written in
 * capitals in a question ("Where is the Audit log?", "How do I change Tax rates?") they name a place, not a person.
 */
const APP_WORDS = new Set([
  ...ASSIST_NAV.flatMap((n) => [n.label, ...n.words]), ...ASSIST_HELP.map((h) => h.label), ...Object.values(ASSIST_ANCHORS).map((a) => a.label), "Approve",
].flatMap((l) => l.toLowerCase().split(/[^a-z]+/)).filter((w) => w.length > 2));

/** Capitalized words after the first that are not the app's own words: a name the question points at ("Ruth"). */
export function namesIn(text: string): string[] {
  return text.split(/\s+/).slice(1).map((w) => w.replace(/['’]s$|[^A-Za-z]/g, "")).filter((w) => /^[A-Z][a-z]{2,}$/.test(w) && !APP_WORDS.has(w.toLowerCase()));
}

/**
 * Nav words that are also everyday English: "Where is it?", "How do I access their documents?", "How do I exit this?"
 * name no page. The pages keep their other words ("laptops", "who can", "termination").
 */
const NAV_COMMON = new Set(["it", "access", "accounts", "exit", "start", "history", "leave"]);
const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/**
 * Whether a phrase names what the question asks about: a match the question only names as an owner ("the new hire's
 * bank account", "Payroll's owner") asks about a field of that thing, which is no answer for the place it names.
 */
function asksAbout(re: RegExp, text: string): boolean {
  const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
  for (const m of text.matchAll(g)) if (!text.startsWith("'s", m.index + m[0].length)) return true;
  return false;
}
/** The words that name a nav page, as patterns: a label in capitals matches only as written ("IT", never "it"). */
function navNames(n: (typeof ASSIST_NAV)[number]): { re: RegExp; cased: boolean; len: number }[] {
  const out: { re: RegExp; cased: boolean; len: number }[] = [];
  const cased = /^[A-Z]{2,4}$/.test(n.label);
  if (cased) out.push({ re: new RegExp(`\\b${esc(n.label)}\\b`), cased: true, len: n.label.length });
  for (const w of [...(cased ? [] : [n.label.toLowerCase()]), ...n.words]) {
    if (NAV_COMMON.has(w) || STOP.has(w)) continue;
    out.push({ re: new RegExp(`\\b${esc(w)}\\b`), cased: false, len: w.length });
  }
  return out;
}

const inside = (inner: ScreenItem, outer: ScreenItem) => {
  const [x, y, w, h] = inner.box, [X, Y, W, H] = outer.box;
  return x >= X - 1 && y >= Y - 1 && x + w <= X + W + 1 && y + h <= Y + H + 1;
};

/**
 * On the current page: the item the answer names (a card for the person, then its control), else the anchor. When the
 * question names someone and no card on the map is theirs, it is never the first card with that anchor (that would
 * ring another person's Approve): the anchor goes with the name as its hint, and the client rings the card holding
 * that name or says plainly that it is not there.
 */
function targetHere(input: AssistInput, anchor: string | null, label: string, names: string[]): string | null {
  const items = input.screen.items.filter((i) => !i.untrusted);
  const cards = names.length ? items.filter((i) => (i.kind === "card" || i.kind === "row") && names.some((n) => i.label.includes(n))) : [];
  if (cards.length === 1) {
    // "Approve it here": the control inside that person's card with the anchor's label, when the map has it.
    const want = norm(label).split(" ")[0] ?? "";
    const control = items.find((i) => i.kind === "button" && inside(i, cards[0]!) && norm(i.label).startsWith(want));
    return `@${(control ?? cards[0]!).n}`;
  }
  if (anchor) {
    const byAnchor = names.length ? undefined : items.find((i) => i.anchor === anchor);
    if (byAnchor) return `@${byAnchor.n}`;
    if (anchorOn(anchor, input.screen.route)) return `#${anchor}`;
  }
  return null;
}

const say = (text: string): AssistCall => ({ name: "ui__say", args: { text } });
/** Whether a tier lets the answer move the page (navigate, show, steps); "locate" only rings what is on this page. */
const moves = (show: ShowTier) => show === "show" || show === "walk";

/**
 * The calls for a place the answer names. On this page it is pointed at (never a move that loses the page, its drawer
 * or its tab) when the request asked where it is or to be shown it, and only named in words otherwise. On another page
 * it is opened only when the request asked to be shown; otherwise the answer is the words, and the place is the
 * "Take me there" chip.
 */
function answer(route: string, anchor: string | null, label: string, text: string, input: AssistInput, names: string[], hosted: boolean, show: ShowTier): Pick<AssistResolution, "calls" | "place"> {
  const here = input.screen.route.split("?")[0]!;
  // The answer's page, or an anchor that is on this page too (the top bar's, on every page).
  const same = routePattern(here) === route || here === route || (!!anchor && !!anchorOn(anchor, input.screen.route, { hosted }));
  if (same) {
    const t = targetHere(input, anchor, label, names);
    if (t && show === "none") return { calls: [say(text)] };
    if (t) return { calls: [{ name: "ui__point", args: { target: t, label, hint: t.startsWith("#") ? names[0] ?? null : null } }, say(text)] };
  }
  if (!moves(show)) return { calls: [say(text)], place: { route, anchor, label } };
  return { calls: [{ name: "ui__navigate", args: { route, target: anchor ? `#${anchor}` : null, label, hint: names[0] ?? null } }, say(text)] };
}

/** A walkthrough the request did not ask to be walked through: its steps in words, one line each, within ui.say's 600 characters. */
function stepsInWords(steps: NonNullable<(typeof ASSIST_HELP)[number]["steps"]>): string {
  const lines = ["Here are the steps; say walk me through it to see each one on the page."];
  for (const [i, st] of steps.entries()) {
    const first = /^[^.]*\./.exec(st.text)?.[0] ?? st.text;
    const line = `${i + 1}. ${st.label}: ${first}`;
    if (lines.join("\n").length + line.length + 1 > 600) break;
    lines.push(line);
  }
  return lines.join("\n");
}

/**
 * The resolution, or null when the question is not a where or how question the resolver can answer for sure.
 * `earlier`: the thread's last earlier question, when the exchange continues a conversation; a choice continues it.
 */
export function resolveAssist(question: string, input: AssistInput, opts: { hosted?: boolean; earlier?: string | null; show?: ShowTier } = {}): AssistResolution | null {
  const t = norm(question);
  if (!t) return null;
  // The request's show tier (the API reads it once per run and passes it; a choice takes the earlier request's).
  const show = opts.show ?? readsShowRequest(question);
  const choice = CHOICE.exec(question.trim());
  if (choice) {
    const id = choice[2]!;
    const label = choice[1]!.trim();
    const before = opts.earlier?.trim() ?? "";
    // A change the person asked for earlier ("give Lena a raise", two Lenas): the full agent takes it with the one picked.
    if (before && readsAsChange(before)) {
      return { via: "handoff", id: "change", calls: [{ name: "ui__handoff", args: { reason: "change", task: `${before.slice(0, 480)} (the person means ${label.slice(0, 80)}, ${id})` } }] };
    }
    // Anything but a plain open: the model reads the earlier turn and continues it with the id picked. A request that
    // did not ask to be shown gets its answer in words from the model too.
    if ((before && !OPEN_ONLY.test(norm(before))) || !moves(show)) return null;
    const c = CHOICE_INTENT[id.slice(0, 4)]!;
    return { via: "choice", id, calls: [{ name: "ui__show", args: { intent: c.intent, params: [{ name: c.param, value: id }], target: null, action: null, label: label.slice(0, 40) } }, { name: "ui__say", args: { text: `Here is ${label.slice(0, 80)}.` } }] };
  }
  const where = WHERE_HOW.test(t.replace(POLITE_OPENER, "")) && !NEEDS_DATA.test(t);
  // A walkthrough question ("walk me through payroll", "how do I run payroll end to end") is a how question too.
  const walk = ASSIST_HELP.find((h) => h.steps && h.phrases.some((p) => new RegExp(p).test(t)));
  if (walk) {
    // Played on the page only when the request asked to be walked through or shown; otherwise the steps in words.
    if (!moves(show)) return { via: "help", id: walk.id, calls: [say(stepsInWords(walk.steps!))], place: { route: walk.route, anchor: walk.anchor, label: walk.label } };
    const steps = walk.steps!.map((st) => ({ route: st.route, target: `#${st.anchor}`, label: st.label, text: st.text }));
    return { via: "help", id: walk.id, calls: [{ name: "ui__steps", args: { steps } }, say(walk.answer)] };
  }
  if (!where) {
    if (readsAsChange(question)) return { via: "handoff", id: "change", calls: [{ name: "ui__handoff", args: { reason: "change", task: question.trim().slice(0, 600) } }] };
    const analysis = (id: string): AssistResolution => ({ via: "handoff", id, calls: [{ name: "ui__handoff", args: { reason: "analysis", task: question.trim().slice(0, 600) } }] });
    if (readsAsOverview(question, input.screen.route)) return analysis("overview");
    return readsBeyondAssist(question, input, show) ? analysis("beyond") : null;
  }
  const names = namesIn(question.trim());

  // 1. The help corpus: the first entry whose phrase matches (the corpus is ordered most specific first).
  const help = ASSIST_HELP.find((h) => !h.steps && h.phrases.some((p) => asksAbout(new RegExp(p), t)));
  if (help) return { via: "help", id: help.id, ...answer(help.route, help.anchor, help.label, help.answer, input, names, !!opts.hosted, show) };

  // 2. A label on screen that the question names in full, when exactly one element has it.
  const qw = new Set(words(question));
  const labelled = input.screen.items.filter((i) => !i.untrusted && i.kind !== "landmark" && i.label.trim().length >= 4 && words(i.label).length > 0 && words(i.label).length <= 4 && words(i.label).every((w) => qw.has(w)));
  const distinct = [...new Map(labelled.map((i) => [norm(i.label), i])).values()];
  if (distinct.length === 1) {
    const i = distinct[0]!;
    // The answer names the thing, so it still reads right in the panel, away from the pointer.
    if (show === "none") return { via: "screen", id: `item-${i.n}`, calls: [say(`${i.label.slice(0, 60)} is on this page.`)] };
    return { via: "screen", id: `item-${i.n}`, calls: [{ name: "ui__point", args: { target: `@${i.n}`, label: i.label.slice(0, 40) } }, say(`${i.label.slice(0, 60)} is on this page; I'm pointing at it.`)] };
  }

  // 3. A page the question names, when exactly one page matches best. A word that is also plain English ("it",
  // "access", "exit") never names a page by itself, and a label in capitals ("IT") counts only as written.
  const scored = ASSIST_NAV.filter((n) => !n.hosted || opts.hosted).map((n) => ({ n, len: Math.max(0, ...navNames(n).filter((w) => asksAbout(w.re, w.cased ? question : t)).map((w) => w.len)) }))
    .filter((x) => x.len > 0).sort((a, b) => b.len - a.len);
  if (scored.length && (scored.length === 1 || scored[0]!.len > scored[1]!.len)) {
    const n = scored[0]!.n;
    const here = input.screen.route.split("?")[0] === n.href;
    // "How do I add a contractor?": the page is where it starts, said as such (not as if the question were where).
    const doing = HOW_TO_DO.test(t.replace(POLITE_OPENER, ""));
    if (here) return { via: "nav", id: n.slug, calls: [say(doing ? `Start here, on ${n.label}.` : `You are on ${n.label}.`)] };
    if (!moves(show)) return { via: "nav", id: n.slug, calls: [say(doing ? `Start on ${n.label}, in the sidebar.` : `${n.label} is in the sidebar.`)], place: { route: n.href, anchor: null, label: n.label } };
    return { via: "nav", id: n.slug, calls: [{ name: "ui__navigate", args: { route: n.href, target: null, label: n.label } }, say(doing ? `Start on ${n.label}, in the sidebar; here it is.` : `${n.label} is in the sidebar; here it is.`)] };
  }
  return null;
}

/** The model label the resolver's runs carry (provider scripted, model resolver): no model call, $0. */
export const RESOLVER_LABEL = "Resolver, no model";

/**
 * The stand-in provider for a resolved run: its first step plays the resolution's calls, and a later step (only when
 * the executor refused one of them) ends with a plain line. Usage is zero.
 */
export function resolverProvider(res: AssistResolution | null | undefined): ModelProvider {
  const zero = { input: 0, cached: 0, cacheWrite: 0, output: 0, reasoning: 0 };
  return {
    id: "scripted", model: "resolver", label: RESOLVER_LABEL, live: false,
    async step(req) {
      const step = req.history.filter((h) => h.kind === "model").length;
      if (step === 0 && res) {
        const toolCalls = res.calls.map((c, i) => ({ callId: `call_resolver_${i + 1}`, name: c.name, argumentsJson: JSON.stringify(c.args) }));
        return { stop: "tool_calls", text: "", toolCalls, native: { resolver: true, id: res.id, calls: toolCalls }, usage: zero, servedBy: "resolver", requestId: null };
      }
      const text = "I could not show that on this page. Ask the agent from the panel for more.";
      return { stop: "final", text, toolCalls: [], native: { resolver: true, step, text }, usage: zero, servedBy: "resolver", requestId: null };
    },
  };
}
