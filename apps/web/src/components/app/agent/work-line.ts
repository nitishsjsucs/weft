// The work line's words (UI revamp features 2 and 4): one quiet line per turn that says what the agent did, in time
// and counts ("Worked for 4s · read 1 record"), or, while it works, the step it is on in the present tense with a
// timer ("Checking Caleb's time-off request… 3s"). The time and the counts are the server's (ext/chat-turn.ts
// turnWork on the trace); the live title is a code caption from the step's trusted fields (ext/present.ts
// captionFor), never model text. Success is silent: only a run that did not finish gives the line an error state. A
// step that failed and was recovered from stays off the chat line (the full run's trace shows it), so a good answer
// never reads as resting on a failure.
import type { RunStepRow } from "@weft/contracts";
import { isPresentationTool, turnWork, type TurnWork } from "../../../../../../packages/contracts/src/ext/chat-turn";
import { captionFor, ERRORS_CAPTION } from "../../../../../../packages/contracts/src/ext/present";
import { stepSummary, toolLabel } from "./run-steps";

export const WORK_COPY = {
  worked: (time: string) => `Worked for ${time}`,
  thinking: "Thinking",
  answering: "Writing the answer",
  opening: "Opening the page",
  proposing: "Preparing a change for your approval",
  loading: "Loading",
  starting: "Starting",
  continuing: "Continuing",
  pending: (n: number) => `${n} ${n === 1 ? "change needs" : "changes need"} you`,
  changes: (n: number) => `made ${n} ${n === 1 ? "change" : "changes"}`,
  reads: (n: number) => `read ${n} ${n === 1 ? "record" : "records"}`,
  unfinished: "it did not finish",
  stopped: "stopped",
  needsReply: "needs your reply",
  paused: "paused",
  openRun: "Open full run",
  noSteps: "No tools were needed for this answer.",
} as const;

const SEP = " · ";

/** "4s", "1m 5s": whole seconds, at least one (a turn that took 40 ms worked for 1s, not 0s). */
export function durationWords(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r ? `${m}m ${r}s` : `${m}m`;
}

const FAILED_RUN = new Set(["failed", "refused", "expired", "escalated"]);

/**
 * The settled line: the time, then at most two counts in the order a person acts on them (what needs them, what
 * changed, what was read). `error` is the line's error state: a run that ended without finishing. Failed steps the
 * run recovered from are left to the full run's trace. A narrated task that waits on a reply or a pause says so in place of the counts after the first.
 */
export function workSummary(work: TurnWork, x: { status: string | undefined; taskState?: string | null }): { title: string; error: boolean } {
  const parts: string[] = [];
  if (work.pending > 0) parts.push(WORK_COPY.pending(work.pending));
  if (work.changes > 0) parts.push(WORK_COPY.changes(work.changes));
  if (work.reads > 0) parts.push(WORK_COPY.reads(work.reads));
  const counts = parts.slice(0, 2);
  if (x.taskState === "needs_reply") counts.splice(1, 1, WORK_COPY.needsReply);
  else if (x.taskState === "paused") counts.splice(1, 1, WORK_COPY.paused);
  const failedRun = !!x.status && FAILED_RUN.has(x.status);
  if (failedRun) counts.splice(1, 1, WORK_COPY.unfinished);
  else if (x.status === "cancelled") counts.splice(1, 1, WORK_COPY.stopped);
  const tail = counts.filter(Boolean);
  const title = work.ms !== null ? [WORK_COPY.worked(durationWords(work.ms)), ...tail].join(SEP) : tail.length ? sentence(tail.join(SEP)) : WORK_COPY.worked("a moment");
  return { title, error: failedRun };
}

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** A caption up to its first colon: "Checking Caleb's time-off request: pending" reads "Checking Caleb's time-off request". */
const head = (c: string) => c.split(":")[0]!.trim();
const outcomeData = (s: RunStepRow) => (s.result as { outcome?: { data?: unknown } } | null)?.outcome?.data ?? null;
const registryName = (wire: string | null) => toolLabel(wire) ?? "";

/**
 * The present-tense step a working run is on. A tool call the model just asked for (its model step names it, its
 * result has not landed) reads as that tool's plain caption; otherwise the last tool step's caption from its trusted
 * fields stays up while the model reads it. Before any tool, "Thinking"; a presentation call is the answer being
 * written (or the page being opened).
 */
export function liveTitle(steps: readonly RunStepRow[], woken = false): string {
  const sorted = [...steps].sort((a, b) => a.n - b.n);
  const lastModel = [...sorted].reverse().find((s) => s.kind === "model_call");
  const tools = sorted.filter((s) => s.kind === "tool_call");
  if (lastModel) {
    const asked = ((lastModel.result as { toolCalls?: unknown } | null)?.toolCalls ?? []) as unknown[];
    const landed = new Set(tools.filter((t) => t.parentN === lastModel.n).map((t) => t.toolName));
    const inFlight = asked.filter((n): n is string => typeof n === "string" && !landed.has(n));
    if (inFlight.length) {
      const first = inFlight.find((n) => !isPresentationTool(n));
      if (first) return head(captionFor(registryName(first), null));
      return inFlight.some((n) => n === "ui__navigate" || n === "ui__point" || n === "ui__show") ? WORK_COPY.opening : WORK_COPY.answering;
    }
  }
  const last = [...tools].reverse().find((t) => !isPresentationTool(t.toolName));
  if (!last) return sorted.length ? WORK_COPY.thinking : woken ? WORK_COPY.continuing : WORK_COPY.starting;
  if (last.outcome?.startsWith("pending:")) return WORK_COPY.proposing;
  if (last.outcome === "error") return head(ERRORS_CAPTION);
  if (last.outcome !== "ok") return WORK_COPY.thinking;
  return head(captionFor(registryName(last.toolName), outcomeData(last)));
}

/** A narrated task's scene caption as the live title: no closing period (the line adds its own ellipsis). */
export const captionTitle = (c: string) => c.replace(/[.;]\s*$/, "").split(":")[0]!.trim();

/**
 * The live title of a working run, as the panel's work line shows it: a narrated task's latest scene caption, else the
 * step it is on (liveTitle). The status pill at the cursor shows the same words.
 */
export function runLiveTitle(x: { steps: readonly RunStepRow[]; captions?: readonly string[] | null; woken?: boolean }): string {
  const last = x.captions?.at(-1);
  return last ? captionTitle(last) : liveTitle(x.steps, x.woken);
}

/** When the open round started (wall clock, ms), for the live timer; null before the first step. */
export function roundStartMs(steps: readonly RunStepRow[], work?: TurnWork | null): number | null {
  const at = work?.roundStartedAt ?? turnWork(steps).roundStartedAt;
  const t = at ? Date.parse(at) : NaN;
  return Number.isFinite(t) ? t : null;
}

/** The live timer's words: whole seconds since the round started, never negative (a client clock a little behind). */
export function elapsedWords(startMs: number | null, nowMs: number): string | null {
  if (startMs === null) return null;
  const s = Math.max(0, Math.floor((nowMs - startMs) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

// ---- a payroll review's flagged paychecks ---------------------------------------------------------------------------

export interface FlaggedLine { name: string; text: string; heldBack: boolean }

/**
 * What a payroll review found, one line per flagged paycheck, from the run's own steps: the saved explanation from
 * payroll.explain_flags, named by the worker on the payroll.get_run row it read. A blocked paycheck is held back from
 * the submission it proposed (exclude_blocked), so its line says so. Empty when the run explained nothing.
 */
export function flaggedPaycheckLines(steps: readonly RunStepRow[]): FlaggedLine[] {
  type Row = { paycheck_id?: string; worker?: string; status?: string };
  type Item = { paycheck_id?: string; explanation?: string | null; status?: string };
  const rows = new Map<string, Row>();
  const items: Item[] = [];
  for (const s of [...steps].sort((a, b) => a.n - b.n)) {
    if (s.kind !== "tool_call" || s.outcome !== "ok") continue;
    const tool = toolLabel(s.toolName);
    const data = outcomeData(s) as { flagged?: Row[]; items?: Item[] } | null;
    if (tool === "payroll.get_run") for (const r of data?.flagged ?? []) if (r.paycheck_id) rows.set(r.paycheck_id, r);
    if (tool === "payroll.explain_flags") items.push(...(data?.items ?? []));
  }
  const seen = new Set<string>();
  return items.filter((i) => i.paycheck_id && i.explanation && i.status === "saved" && !seen.has(i.paycheck_id) && seen.add(i.paycheck_id)).map((i) => {
    const row = rows.get(i.paycheck_id!);
    const heldBack = row?.status === "blocked";
    const text = i.explanation!.trim().replace(/\.?$/, ".");
    return { name: (row?.worker ?? "A flagged paycheck").replace(/\s*\((?:wrk|ctr)_[A-Za-z0-9]+\)\s*$/, ""), text: heldBack ? `${text} Held back from the submission until this is fixed.` : text, heldBack };
  });
}

// ---- citation chips ------------------------------------------------------------------------------------------------

/** The kind of record a cited result is, by its tool's namespace. */
const KIND: Record<string, string> = {
  people: "Person", payroll: "Pay run", time_off: "Time off", expenses: "Expense", memory: "Memory", reports: "Report", tax: "Tax",
  benefits: "Benefits", notices: "Agency notice", documents: "Document", offboarding: "Offboarding", proposals: "Approval card", routines: "Routine",
  actions: "Audit log", contractors: "Contractors", integrations: "Integration", compliance: "Compliance", onboarding: "Onboarding", agent: "Saved result",
  tasks: "Task", policies: "Policy", it: "IT", comms: "Message",
};
const CHIP_CHARS = 22;
const SNIPPET_CHARS = 150;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

export interface CiteInfo { id: string; label: string; kind: string; detail: string }

/**
 * A cited result as a chip names it: the record from the step's own summary ("The Oct 30 run (draft): 48 paychecks"
 * is "Oct 30 run"), its kind from the tool's namespace, and up to 150 characters of the summary for the hover card.
 * Null when no step of the run holds the id (the chip then reads "Source n").
 */
export function citeInfo(steps: readonly RunStepRow[], id: string): CiteInfo | null {
  const s = steps.find((x) => {
    const o = (x.result as { outcome?: { resultId?: unknown; artifactRef?: unknown } } | null)?.outcome;
    return x.kind === "tool_call" && (o?.resultId === id || o?.artifactRef === id);
  });
  if (!s) return null;
  const summary = stepSummary(s);
  // The first clause names the record: a list's summary goes on after a semicolon ("5 time-off requests; Ruth Okoro: ...").
  const name = head(summary).split(";")[0]!
    .replace(/^(?:Read|Found|Checked|Listed|Looked at|Looked up|Searched|Opened)\s+/i, "")
    .replace(/^the\s+/i, "")
    // A memory page by its own title ("Read the memory page Payroll tax calendar" is "Payroll tax calendar").
    .replace(/^memory page\s+/i, "").replace(/'s memory page$/i, "")
    .replace(/\s*\([^)]*\)\s*$/, "")
    .trim();
  // records.get reads as the read it resolved to (a time-off request is Time off, not Records).
  const resolved = (s.result as { resolvedTool?: unknown } | null)?.resolvedTool;
  const ns = (typeof resolved === "string" ? resolved : toolLabel(s.toolName) ?? "").split(".")[0] ?? "";
  return { id, label: clip(sentence(name || summary), CHIP_CHARS), kind: KIND[ns] ?? (ns ? sentence(ns.replaceAll("_", " ")) : "Record"), detail: clip(summary, SNIPPET_CHARS) };
}

// ---- Copy ------------------------------------------------------------------------------------------------------------

/** What Copy puts on the clipboard: the answer as the person reads it, paragraphs and list items kept, no chips. */
export function answerCopyText(blocks: readonly { kind: "p" | "ul"; items: { t: string; s?: string }[][] }[]): string {
  const line = (spans: { t: string; s?: string }[]) => spans.map((x) => (x.t === "cite" ? "" : x.s ?? "")).join("").replace(/[ \t]+([.,;:])/g, "$1").replace(/ {2,}/g, " ").trim();
  return blocks.map((b) => (b.kind === "ul" ? b.items.map((it) => `- ${line(it)}`).join("\n") : b.items.map(line).join(""))).filter(Boolean).join("\n\n");
}
