// The Agent page and conversation threads (additive; README "The Agent page", SPEC 11.3). A person's conversation with
// the agent is a thread: every chat run started from the Agent page carries the same `thr_` id on agent_runs.thread_id,
// and a follow-up gets the thread's earlier turns (question and final answer only, bounded) in its context pack. The
// side panel continues the active conversation, and so does the assistant at the pointer: one thread holds the turns
// from both. Types, constants and pure helpers only.
import type { AgentRunRow } from "../trace";

/** A thread id as the client mints it: `thr_` and 8 to 40 letters, digits, `_` or `-`. */
export const THREAD_ID_RE = /^thr_[A-Za-z0-9_-]{8,40}$/;
export const isThreadId = (v: unknown): v is string => typeof v === "string" && THREAD_ID_RE.test(v);

const CITE = String.raw`\b(?:res|art)_[A-Za-z0-9]+\b`;
/**
 * A parenthetical or a bracket that only points at results: "(res_0041)", "(results res_1, res_2)", "(source: `art_ab`)",
 * "[res_0019]", "[res_1, res_2]". Left in, a bracket after the last full stop read as one more sentence (an empty "[]"),
 * so a two-sentence answer went to the panel (measured on the live model, as.r6).
 */
const CITE_LIST = String.raw`(?:\s*(?:results?|sources?|see|ids?|from)\s*:?\s*)?(?:\x60?${CITE}\x60?(?:\s*(?:,|;|and)\s*)?)+`;
const ONLY_CITES = new RegExp(String.raw`\s*(?:\(${CITE_LIST}\)|\[${CITE_LIST}\])`, "gi");

/**
 * An earlier answer as a follow-up reads it, and the answer the person reads at the pointer and hears spoken: its prose only. The grounded receipt's "What I read:" list (tool result
 * summaries) is left out, and so are the result ids it cited, which name nothing in the new run.
 */
export function answerForThread(summary: string | null | undefined): string {
  let t = (summary ?? "").replace(/\r\n/g, "\n");
  const receipt = t.search(/(?:^|\n)What I read:\s*\n/);
  if (receipt >= 0) t = t.slice(0, receipt);
  t = t.replace(ONLY_CITES, "").replace(new RegExp(String.raw`\x60?${CITE}\x60?`, "g"), "");
  return t.split("\n").map((l) => l.replace(/[ \t]{2,}/g, " ").replace(/\s+([.,;:])/g, "$1").trimEnd()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** At most this many earlier turns reach a follow-up's context pack (the most recent ones). */
export const THREAD_PRIOR_TURNS = 5;
/** At most this many characters of earlier question and answer text in all (tags and labels not counted); about 900 input tokens. */
export const THREAD_PRIOR_CHARS = 3_500;

/** A filed line is at most this long: its count stays, and the headlines that do not fit become "and K more". */
export const FILED_LINE_CHARS = 600;
const FILED_LINE_RE = /^(Filed (\d+) changes? for approval)(?:: (.*?))?(?:; and (\d+) more)?\.$/;

/**
 * A filed line cut to `max` characters, keeping its count: "Filed 14 changes for approval: <the headlines that fit>; and
 * K more.", or "Filed 14 changes for approval." when none fit. "" when not even that fits (or the line is not one).
 */
export function fitFiledLine(line: string, max: number): string {
  const l = String(line ?? "").trim();
  if (l.length <= max) return l;
  const m = FILED_LINE_RE.exec(l);
  if (!m) return "";
  const head = m[1]!;
  const total = Number(m[2]);
  const titles = m[3] ? m[3].split("; ") : [];
  for (let k = titles.length - 1; k >= 0; k--) {
    const fit = k ? `${head}: ${titles.slice(0, k).join("; ")}; and ${total - k} more.` : `${head}.`;
    if (fit.length <= max) return fit;
  }
  return "";
}

/**
 * The code-written line an earlier turn that waits on approval adds to its answer, so a follow-up ("why did you propose
 * that?") knows what it filed: the cards' headlines, as the approval cards show them, never model text. A bulk task's
 * many headlines are cut to FILED_LINE_CHARS, and the count stays ("...; and 9 more.").
 */
export function filedLine(titles: readonly string[], max = FILED_LINE_CHARS): string {
  const t = titles.map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (!t.length) return "";
  const whole = `Filed ${t.length} ${t.length === 1 ? "change" : "changes"} for approval: ${t.join("; ")}.`.replace(/\.\.$/, ".");
  return fitFiledLine(whole, max) || `Filed ${t.length} ${t.length === 1 ? "change" : "changes"} for approval.`;
}

/** GET /v1/agent/runs filters. `chat` and `thread_id` list the viewer's own conversations only (runs that acted for
 * them); `background` lists routine and notice runs (any trigger other than chat) under the usual run visibility. */
export const AGENT_RUN_TRIGGERS = ["chat", "background"] as const;
export type AgentRunTriggerFilter = (typeof AGENT_RUN_TRIGGERS)[number];

/** Where a chat run was asked: the app (Agent page, side panel, API or an MCP client), the employee portal, a chat
 * thread that tagged the agent, or the Routines page's draft box. Only `agent` runs are conversations on the page. */
export type AskedFrom = "agent" | "portal" | "mention" | "routine_draft";

/** A row of GET /v1/agent/runs filtered by `trigger=chat` or `thread_id`: the run plus the person's question (null when
 * the run never stored one) and where it was asked. Unfiltered lists keep AgentRunRow. */
export interface ConversationRunRow extends AgentRunRow { question: string | null; askedFrom: AskedFrom; asked?: AskedVia | null }
/**
 * How a conversation turn was asked (additive; the conversation spec 1.1 and 2.3), for the panel's meta line ("Asked at
 * the pointer on Payroll", "Asked here") and the spoken question's mic glyph when the thread is rebuilt from the runs
 * list: where (the pointer or the panel; null when the client did not say), whether it was spoken, and the page it was
 * asked on (the cleaned route and its name). Null on a run that recorded none.
 */
export interface AskedVia { source: "cursor" | "panel" | null; spoken: boolean; route: string | null; page: string | null }

/** Test ids on the Agent page. */
export const AGENT_PAGE_TID = {
  page: "agent-page",
  newChat: "agent-page-new-chat",
  listToggle: "agent-page-list-toggle",
  list: "agent-page-list",
  threadsTab: "agent-page-tab-threads",
  backgroundTab: "agent-page-tab-background",
  thread: "agent-page-thread",
  threadsEmpty: "agent-page-threads-empty",
  background: "agent-page-background",
  backgroundEmpty: "agent-page-background-empty",
  title: "agent-page-title",
  model: "agent-page-model",
  cost: "agent-page-cost",
  turn: "agent-page-turn",
  question: "agent-page-question",
  start: "agent-page-start",
  composer: "agent-page-composer",
  send: "agent-page-send",
  composerNote: "agent-page-composer-note",
  /** The composer's microphone on a local app (the hosted app's is its dictation button). */
  mic: "agent-page-mic",
} as const;

/** The sidebar's New agent thread button, pressed on the Agent page, asks the page for a new chat (instead of opening the side panel). */
export const AGENT_PAGE_NEW_CHAT_EVENT = "weft:agent-page:new-chat";
/** The Agent page's path. */
export const AGENT_PAGE_PATH = "/app/agent";
