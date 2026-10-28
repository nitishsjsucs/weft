// Agent mode at the cursor (UI revamp, Nitish 2026-10-26, feature 1). A quick right-click starts agent mode: the cursor
// becomes the agent cursor and a composer opens next to it about the thing under it; holding the right button talks
// (push-to-talk) and a double right-click listens hands-free. The answer is a small card next to the cursor (option B,
// Nitish 2026-10-27, the panel's own turn anatomy, small): the conversation's title with "Open in panel" and Close, the
// question on one line, a summary of three lines that always says what it is about, one action row (at most one Show me
// chip or Take me there, Copy, Read aloud) and a follow-up field. While a question works the cursor shows a one-line
// status pill instead (hand-off variant 1, Nitish 2026-10-27); an answer that cannot live in the card (a hand-off, a
// task, a long answer) opens the panel on its own, and the pill says it is ready there. Every answer opens with a
// short grounded summary: the prompt asks for it, and code takes it from the grounded answer (dialogueSummary) and
// adds what waits for a decision from the stored cards (agentBrief), so the dialogue and the spoken answer never carry
// model text that the grounding check did not see. Additive; types, constants and pure helpers only.
import { answerForThread } from "./agent-page";
import { ABBREVIATIONS, visibleAnswerText } from "./assist";

/** Test ids of agent mode's own surfaces (the dialogue itself keeps ASSIST_TID.popover, its follow-up field ASSIST_TID.reply). */
export const AGENT_MODE_TID = {
  /** The cue beside the cursor: data-cue is "mode", "talk", "listen" or "think". */
  cue: "agent-cue",
  /** The level bars beside the cursor while it listens. */
  bars: "agent-bars",
  /** The small spinner beside the cursor while the agent thinks. */
  spinner: "agent-spinner",
  /** The red-orange outline on the thing under the agent cursor. */
  outline: "agent-outline",
  /**
   * The answer card at the cursor (option B, Nitish 2026-10-27): its summary, and the header's "Open in panel" icon
   * (`details`, the old "View more details" link's id), which opens the panel on the full answer.
   */
  summary: "agent-summary",
  details: "agent-details",
  /** The card's header title (the conversation's title, else the question) and its one-line question bubble. */
  cardTitle: "agent-card-title",
  question: "agent-card-question",
  /**
   * The card's one action row, its Copy and its Read aloud. With the archived answer actions switched on (off by
   * default, Nitish 2026-10-27) it holds at most one Show me chip or Take me there before them.
   */
  actions: "agent-card-actions",
  copy: "agent-card-copy",
  readAloud: "agent-card-read-aloud",
  /**
   * The status pill at the cursor (Nitish 2026-10-27): data-state is "working" (a spinner, the live line and Stop) or
   * "stopped" (the person stopped it there). `pillLine` is its live line while it works, and `pillOpen` the press on it
   * that opens the panel early on the turn's live work. When the answer is the panel's, the pill flies into the panel
   * and lands on its turn: `flight` is that move's own element, there only while it flies.
   */
  pill: "agent-pill",
  pillLine: "agent-pill-line",
  pillOpen: "agent-pill-open",
  flight: "agent-pill-flight",
  /**
   * A question over a few candidates with the choice buttons archived (answerActionsOn off): the line under the answer
   * in the panel and on the Agent page that names them, for the person to type or say one.
   */
  chooseLine: "agent-choose-line",
} as const;

/**
 * The dialogue's summary, about 240 characters: whole sentences fitted to three lines of the card's 14 px text
 * (`shown`), with four lines as the hard clamp.
 */
export const DIALOGUE_SUMMARY = { lines: 4, shown: 3, chars: 240 } as const;

/** The words code writes into a summary (never model text). */
export const AGENT_BRIEF_COPY = {
  waitsOne: (headline: string) => `It waits for your approval: ${headline}.`,
  waitsOneShort: "One change waits for your approval.",
  waitsMany: (n: number) => `${n} changes wait for your approval.`,
} as const;

/** Sentences of one passage, as written: an abbreviation's full stop ends none. */
function sentencesOf(text: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (const m of text.matchAll(/[.!?]+(?=\s|$)/g)) {
    const end = m.index + m[0].length;
    const before = text.slice(from, m.index).trim().split(/\s+/).at(-1)?.toLowerCase() ?? "";
    if (m[0] === "." && ABBREVIATIONS.has(before.replace(/[^a-z.]/g, ""))) continue;
    out.push(text.slice(from, end).trim());
    from = end;
  }
  const rest = text.slice(from).trim();
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

/** `text` cut to `max` characters: whole sentences while they fit, else the first one cut at a word with an ellipsis. */
export function fitSentences(text: string, max: number = DIALOGUE_SUMMARY.chars): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  let out = "";
  for (const s of sentencesOf(t)) {
    const next = out ? `${out} ${s}` : s;
    if (next.length > max) break;
    out = next;
  }
  if (out) return out;
  return `${t.slice(0, max - 1).replace(/\s+\S*$/, "").replace(/[\s,;:]+$/, "")}…`;
}

const LIST_RE = /^\s*(?:[-*+•]|\d{1,2}[.)])\s+/;
const HEADING_RE = /^\s*#{1,6}\s+/;
const TABLE_RE = /^\s*\|/;

/**
 * The summary the dialogue shows for an answer: its opening passage as the person reads it (answerForThread: no
 * result ids, no "What I read:" receipt), up to the first blank line, cut to whole sentences within 240 characters. A
 * heading is skipped; an opening line that introduces a list ("Three paychecks need review:") takes the list's items
 * after it, joined in one sentence, so the summary still says what the list holds. Code picks and cuts, never
 * rewrites, so every figure in it is one the grounding check saw. Null when the answer has no prose.
 */
export function dialogueSummary(answer: string | null | undefined): string | null {
  const lines = answerForThread(answer).split("\n");
  let i = 0;
  while (i < lines.length && (!lines[i]!.trim() || HEADING_RE.test(lines[i]!))) i++;
  const head: string[] = [];
  for (; i < lines.length; i++) {
    const l = lines[i]!;
    if (!l.trim() || LIST_RE.test(l) || TABLE_RE.test(l) || HEADING_RE.test(l)) break;
    head.push(l.trim());
  }
  let lead = visibleAnswerText(head.join(" "));
  if (/:$/.test(lead) || (!lead && i < lines.length && LIST_RE.test(lines[i]!))) {
    const items: string[] = [];
    for (; i < lines.length && (LIST_RE.test(lines[i]!) || !lines[i]!.trim()); i++) {
      const item = visibleAnswerText(lines[i]!.replace(LIST_RE, "")).replace(/[.;,]+$/, "");
      if (item) items.push(item);
    }
    if (items.length) {
      const joined = `${lead ? `${lead} ` : ""}${items.join("; ")}.`;
      lead = joined.length <= DIALOGUE_SUMMARY.chars ? joined : `${joined.slice(0, DIALOGUE_SUMMARY.chars - 1).replace(/\s+\S*$/, "").replace(/[\s,;:]+$/, "")}…`;
    }
  }
  return lead ? fitSentences(lead) : null;
}

/** A summary already says that something waits for the person: it names approval, a decision or the Inbox. */
const SAYS_WAITING_RE = /\b(?:approv\w*|waits? for (?:you|your)|your decision|inbox)\b/i;

/**
 * The run's dialogue summary (the trace's `brief`): the answer's summary, and, when the run filed changes that still
 * wait and the summary does not say so, one code line that does, with the stored card's headline when there is one
 * card ("It waits for your approval: Raise Lena Brooks's pay to $96,000."). Within 240 characters (the answer's
 * sentences give way first). Null when there is neither.
 */
export function agentBrief(x: { answer: string | null | undefined; waiting: readonly { headline: string }[] }): string | null {
  const lead = dialogueSummary(x.answer);
  const n = x.waiting.length;
  if (!n || (lead && SAYS_WAITING_RE.test(lead))) return lead;
  const headline = n === 1 ? x.waiting[0]!.headline.replace(/[.\s]+$/, "").trim() : "";
  const full = n === 1 && headline ? AGENT_BRIEF_COPY.waitsOne(headline) : n === 1 ? AGENT_BRIEF_COPY.waitsOneShort : AGENT_BRIEF_COPY.waitsMany(n);
  if (!lead) return fitSentences(full);
  // The headline gives way before the answer's own first sentence does.
  const clause = DIALOGUE_SUMMARY.chars - full.length - 1 >= 80 ? full : n === 1 ? AGENT_BRIEF_COPY.waitsOneShort : full;
  return `${fitSentences(lead, DIALOGUE_SUMMARY.chars - clause.length - 1)} ${clause}`;
}

/** Code's closing line on a brief (AGENT_BRIEF_COPY): what waits for the person, kept whenever the dialogue shortens. */
const WAITING_CLAUSE_RE = /(?:It waits for your approval: .+\.|One change waits for your approval\.|\d+ changes wait for your approval\.)$/;

/**
 * The summary as the dialogue shows it, the longest form that `fits` (the page measures four lines at the dialogue's
 * own width; 240 characters is more than four lines hold there, and a clamp would cut a sentence mid-way): all of it;
 * else the answer's sentences dropped from the end one at a time, always keeping code's closing line about what waits
 * for approval; else the first sentence alone cut at a word. Code drops and cuts, never rewrites.
 */
export function fitDialogue(text: string, fits: (s: string) => boolean): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t || fits(t)) return t;
  const clause = WAITING_CLAUSE_RE.exec(t)?.[0] ?? "";
  const lead = sentencesOf(clause ? t.slice(0, t.length - clause.length) : t);
  const join = (...parts: string[]) => parts.filter(Boolean).join(" ");
  for (let k = lead.length - 1; k >= 1; k--) {
    const s = join(...lead.slice(0, k), clause);
    if (fits(s)) return s;
  }
  const first = lead[0] ?? "";
  for (let n = first.length - 8; n >= 24; n -= 8) {
    const s = join(`${first.slice(0, n).replace(/\s+\S*$/, "").replace(/[\s,;:]+$/, "")}…`, clause);
    if (fits(s)) return s;
  }
  return clause || first;
}

/** What a trace carries for the dialogue (the trace route adds it beside AssistTraceExtras). */
export interface AgentModeTraceExtras {
  /** The run's dialogue summary (agentBrief), once it answered; null before, or when it has no prose and filed nothing. */
  brief?: string | null;
}
