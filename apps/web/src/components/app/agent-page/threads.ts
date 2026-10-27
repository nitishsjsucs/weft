// The Agent page's conversations, as plain data (no React): grouping chat runs into conversations, their titles (the
// stored one, else the first question), status words, the list's sections (Needs you, then Today, Yesterday, Previous
// 7 days and Earlier on the simulated clock), search, relative times, the selection a URL names, and new thread ids.
// Unit tested in apps/web/test/agent-page.test.ts.
import type { AgentRunRow, RunStatus } from "@weft/contracts";
import type { ConversationRunRow } from "../../../../../../packages/contracts/src/ext/agent-page";
import type { AgentRunListExtras, AgentThreadMeta } from "../../../../../../packages/contracts/src/ext/agent-threads";
import { answerPlain } from "../agent/answer";
import { fmtDate } from "../format";

/** A conversation row as GET /v1/agent/runs?trigger=chat answers it: the run, its question, the thread's stored facts. */
export type ListRunRow = ConversationRunRow & AgentRunListExtras;

/** One conversation: a thread's runs, or a single run that has no thread (the side panel's runs). */
export interface Conversation {
  /** `thread:<thr_...>` or `run:<run id>`. */
  key: string;
  threadId: string | null;
  /** Oldest first. */
  runs: ConversationRunRow[];
  title: string;
  startedAt: string;
  lastAt: string;
  status: RunStatus;
  /** The thread's stored facts (a title, the archive mark), when it has any. */
  meta: AgentThreadMeta | null;
  /** Changes its turns filed that still wait for a decision. */
  pending: number;
}

export const TITLE_MAX = 72;

const byCreation = (a: { createdAt: string; id: string }, b: { createdAt: string; id: string }) =>
  a.createdAt.localeCompare(b.createdAt) || a.id.length - b.id.length || a.id.localeCompare(b.id);

/** A line of text cut at a word to `max` characters, with an ellipsis when cut. */
export function clipLine(text: string, max = TITLE_MAX): string {
  const one = text.replace(/\s+/g, " ").trim();
  if (one.length <= max) return one;
  const cut = one.slice(0, max - 1);
  const at = cut.lastIndexOf(" ");
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:.]+$/, "")}…`;
}

/**
 * The conversation's title: its first question. A run that never stored its question is titled by the first sentence
 * of its answer, and with neither by the day it ran.
 */
export function conversationTitle(runs: Pick<ConversationRunRow, "question" | "summary" | "createdAt">[]): string {
  const first = runs[0];
  if (!first) return "New conversation";
  const q = runs.find((r) => r.question?.trim())?.question;
  if (q) return clipLine(q.split("\n")[0]!);
  const answer = first.summary ? answerPlain(first.summary) : "";
  const sentence = answer.split(/(?<=[.!?])\s|:\s/)[0] ?? "";
  if (sentence.trim()) return clipLine(sentence.replace(/[.!?]$/, ""));
  return `Conversation of ${fmtDate(first.createdAt)}`;
}

/**
 * A conversation's turns, oldest first, the way the panel shows them (conversation-core turnsFromRows): an assist run
 * that handed off is not a turn of its own once the run it handed to is listed, since that run answers the same
 * question; the next run takes how it was asked (the cursor arrow, spoken) when it recorded none.
 */
export function mergeHandoffs<T extends Pick<ConversationRunRow, "question" | "terminalReason" | "asked">>(runs: readonly T[]): T[] {
  const out: T[] = [];
  let handed: T | null = null;
  runs.forEach((r, i) => {
    if (r.terminalReason === "HANDED_OFF" && i < runs.length - 1) { handed = r; return; }
    const from: T | null = handed;
    handed = null;
    out.push(from && !r.asked && from.asked && (from.question ?? "").trim() === (r.question ?? "").trim() ? { ...r, asked: from.asked } : r);
  });
  return out;
}

/** Chat runs as conversations, newest activity first. Only runs asked from the app count: a portal question, a chat
 * thread that tagged the agent and a routine draft live on their own pages. A handed-off assist run folds into the run
 * it handed to (mergeHandoffs), so the page shows and counts one turn, as the panel does. */
export function groupConversations(rows: readonly ListRunRow[]): Conversation[] {
  const groups = new Map<string, ListRunRow[]>();
  for (const r of rows) {
    if (r.trigger !== "chat" || (r.askedFrom ?? "agent") !== "agent") continue;
    const key = r.threadId ? `thread:${r.threadId}` : `run:${r.id}`;
    const g = groups.get(key);
    if (g) { if (!g.some((x) => x.id === r.id)) g.push(r); } else groups.set(key, [r]);
  }
  const out: Conversation[] = [];
  for (const [key, all] of groups) {
    const runs = mergeHandoffs(all.sort(byCreation));
    const last = runs[runs.length - 1]!;
    // The freshest read of the thread's facts wins (a rename shows on the next poll of either list).
    const meta = runs.map((r) => r.thread).filter((m): m is AgentThreadMeta => !!m).at(-1) ?? null;
    const pending = all.reduce((n, r) => n + (r.pending ?? 0), 0);
    out.push({ key, threadId: runs[0]!.threadId, runs, title: meta?.title || conversationTitle(runs), startedAt: runs[0]!.createdAt, lastAt: last.createdAt, status: last.status, meta, pending });
  }
  return out.sort((a, b) => byCreation({ createdAt: b.lastAt, id: b.runs[b.runs.length - 1]!.id }, { createdAt: a.lastAt, id: a.runs[a.runs.length - 1]!.id }));
}

/** Background work: routine and notice runs (any trigger but chat), newest first. */
export function backgroundRuns<T extends Pick<AgentRunRow, "trigger" | "createdAt" | "id">>(rows: readonly T[]): T[] {
  return rows.filter((r) => r.trigger !== "chat").sort((a, b) => byCreation(b, a));
}

/**
 * The one plain status word a run or a conversation (its latest run) carries, for a tooltip and the background run's
 * meta line. No colour: the list shows no status dots (UI revamp feature 4b); waiting changes go in "Needs you".
 */
export function statusWord(status: RunStatus | undefined): string {
  switch (status) {
    case "queued": case "running": case undefined: return "Running";
    case "waiting": case "held": return "Needs approval";
    case "done": return "Done";
    case "cancelled": case "expired": return "Stopped";
    default: return "Failed";
  }
}

/** Only a known queued or running status is work in progress: a row with no status yet is not. */
export const isWorking = (s: RunStatus | undefined) => s === "queued" || s === "running";

/** "just now", "12m ago", "3h ago", "4d ago", then the date, against the simulated clock's now. */
export function ago(iso: string, nowIso: string): string {
  const ms = Date.parse(nowIso) - Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  if (ms < 60_000) return "just now";
  const m = Math.floor(ms / 60_000);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d ago`;
  return fmtDate(iso);
}

/** "now", "12m", "3h", "4d", then the date: the list row's short age on the simulated clock. */
export function shortAgo(iso: string, nowIso: string): string {
  const ms = Date.parse(nowIso) - Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  if (ms < 60_000) return "now";
  const m = Math.floor(ms / 60_000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d`;
  return fmtDate(iso);
}

const TZ = "America/Los_Angeles";
/** The calendar day of an instant in the company's time zone, as yyyy-mm-dd. */
function dayOf(iso: string): string | null {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
const dayNumber = (day: string) => Math.round(Date.parse(`${day}T00:00:00Z`) / 86_400_000);

export const DATE_GROUPS = ["Today", "Yesterday", "Previous 7 days", "Earlier"] as const;
export type DateGroup = (typeof DATE_GROUPS)[number];
/** Which date group an instant falls in, by the company's calendar days against the simulated clock's now. */
export function dateGroup(iso: string, nowIso: string): DateGroup {
  const a = dayOf(iso), b = dayOf(nowIso);
  if (!a || !b) return "Earlier";
  const diff = dayNumber(b) - dayNumber(a);
  if (diff <= 0) return "Today";
  if (diff === 1) return "Yesterday";
  if (diff < 7) return "Previous 7 days";
  return "Earlier";
}

/** One row of the list: a conversation, or a background run (with its routine's name). */
export type ListItem =
  | { kind: "conversation"; key: string; at: string; title: string; pending: number; conversation: Conversation }
  | { kind: "background"; key: string; at: string; title: string; pending: number; run: AgentRunRow & AgentRunListExtras };

/** Words a search matches: the title and every question of a conversation; a background run's name and summary. */
function haystack(item: ListItem): string {
  if (item.kind === "conversation") return [item.title, ...item.conversation.runs.map((r) => r.question ?? "")].join("\n").toLowerCase();
  return [item.title, item.run.summary ?? ""].join("\n").toLowerCase();
}
export function matchesSearch(item: ListItem, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const h = haystack(item);
  return words.every((w) => h.includes(w));
}

export interface ListSections { needsYou: ListItem[]; groups: { label: DateGroup; items: ListItem[] }[] }

/**
 * The list as it reads top to bottom: "Needs you" pinned first (conversations and background runs with changes still
 * waiting for a decision, from both kinds whichever the filter shows; hidden while searching the archive), then the
 * filter's own items in date groups, newest first. An item in Needs you is not repeated below.
 */
export function listSections(input: {
  conversations: readonly Conversation[]; background: readonly (AgentRunRow & AgentRunListExtras)[]; routineName: (r: AgentRunRow) => string;
  filter: "threads" | "background"; query: string; now: string; archived?: boolean;
}): ListSections {
  const conv: ListItem[] = input.conversations.map((c) => ({ kind: "conversation", key: c.key, at: c.lastAt, title: c.title, pending: c.pending, conversation: c }));
  const bg: ListItem[] = input.background.map((r) => ({ kind: "background", key: `run:${r.id}`, at: r.createdAt, title: input.routineName(r), pending: r.pending ?? 0, run: r }));
  const found = (xs: ListItem[]) => xs.filter((x) => matchesSearch(x, input.query));
  const newest = (a: ListItem, b: ListItem) => b.at.localeCompare(a.at) || b.key.localeCompare(a.key);
  const needsYou = input.archived ? [] : found([...conv, ...bg]).filter((x) => x.pending > 0).sort(newest);
  const pinned = new Set(needsYou.map((x) => x.key));
  const own = found(input.filter === "background" ? bg : conv).filter((x) => !pinned.has(x.key)).sort(newest);
  const groups = DATE_GROUPS.map((label) => ({ label, items: own.filter((x) => dateGroup(x.at, input.now) === label) })).filter((g) => g.items.length > 0);
  return { needsYou, groups };
}

/** What the URL selects: a thread, a single run, or nothing (a new chat). */
export type Selection = { kind: "thread"; threadId: string } | { kind: "run"; runId: string } | { kind: "new" };

const THREAD_RE = /^thr_[A-Za-z0-9_-]{8,40}$/;
const RUN_RE = /^run_[A-Za-z0-9_]{1,40}$/;

export function selectionFromSearch(search: string): Selection {
  const q = new URLSearchParams(search);
  const t = q.get("thread");
  if (t && THREAD_RE.test(t)) return { kind: "thread", threadId: t };
  const r = q.get("run");
  if (r && RUN_RE.test(r)) return { kind: "run", runId: r };
  return { kind: "new" };
}

/**
 * The URL for a selection, keeping the page's own path (the static export's trailing slash included) and the list's
 * own keys from `keep` (the filter, the archive view, where the person came from), each only when set.
 */
export function selectionHref(pathname: string, sel: Selection, keep: Readonly<Record<string, string | null | undefined>> = {}): string {
  const q = new URLSearchParams();
  if (sel.kind === "thread") q.set("thread", sel.threadId);
  if (sel.kind === "run") q.set("run", sel.runId);
  for (const [k, v] of Object.entries(keep)) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `${pathname}?${s}` : pathname;
}

/**
 * Where "Back" and "Open in panel" go: the app page the person came from (`from`, set by the panel's expand), when it
 * is an app path other than the Agent page itself. Anything else (another origin, a script URL) is ignored.
 */
export function safeFrom(from: string | null | undefined): string | null {
  if (!from || !/^\/app(?:[/?#]|$)/.test(from) || /[\\\s]/.test(from)) return null;
  const path = from.split(/[?#]/, 1)[0]!.replace(/\/+$/, "");
  if (path === "/app/agent") return null;
  return from.slice(0, 300);
}

/** The conversation a selection names, if the list has it: a run selects its thread when it has one. */
export function findConversation(list: readonly Conversation[], sel: Selection): Conversation | null {
  if (sel.kind === "thread") return list.find((c) => c.threadId === sel.threadId) ?? null;
  if (sel.kind === "run") return list.find((c) => c.runs.some((r) => r.id === sel.runId)) ?? null;
  return null;
}

/** A new thread id: `thr_` and 20 random hex characters. */
export function newThreadId(random: (bytes: Uint8Array) => Uint8Array = (b) => crypto.getRandomValues(b)): string {
  return `thr_${Array.from(random(new Uint8Array(10)), (x) => x.toString(16).padStart(2, "0")).join("")}`;
}

