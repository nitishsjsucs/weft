// The conversation the cursor and the docked Weft agent panel share, the pure parts (the conversation spec, sections 1,
// 2, 4, 6 and 8): when a cursor question continues the active thread, the conversation's title, the spoken openers
// and follow-ups code reads ("new question", "stop", "show me that"), where an answer goes (the pointer, the panel, or
// an offer to open it), what voice out says for each shape, the pointer's line, the panel's meta and effect lines, the
// task dot on the panel toggle, and the stored conversation with the thread rebuilt from the runs list. No DOM here.
import { answerForThread, isThreadId, type ConversationRunRow } from "../../../../../packages/contracts/src/ext/agent-page";
import { ABBREVIATIONS, answerShape, assistPageName, SHORT_ANSWER, visibleAnswerText, type AnswerShape, type AssistClosing, type AssistEffect, type ClosingChip } from "../../../../../packages/contracts/src/ext/assist";
import { AGENT_BRIEF_COPY, dialogueSummary } from "../../../../../packages/contracts/src/ext/agent-mode";
import type { SpokenTraceExtras } from "../../../../../packages/contracts/src/ext/spoken";
import { ASSIST_COPY, CONVERSATION_COPY as C } from "./copy";

/** A cursor question continues the active conversation when its last turn is under 10 minutes old. */
export const CONVERSATION_IDLE_MS = 600_000;
/** The conversation's title: its first question, cut at a word to 60 characters. */
export const TITLE_CHARS = 60;
/** The one-line pointer to a long answer closes after this long. */
export const POINTER_MS = 5_000;
/** A task or handoff's working line stays on the card this long. */
export const TASK_LINE_MS = 3_000;
/** The opt-in follow-up window after a spoken answer. */
export const KEEP_LISTENING_MS = 8_000;
/** A long answer's spoken lead sentence is at most this long. */
export const LEAD_CHARS = 140;
/** At this width and wider the panel docks as the right column; below it the panel overlays the page. */
export const DOCK_MIN_PX = 1280;
/** The session storage key of the active conversation. */
export const CONVERSATION_KEY = "weft.agent.thread.v1";

/**
 * The card's header names the conversation. Until it has a name of its own (its first question, cut by
 * conversationTitleOf, stands in until the agent writes a title), a header that would only repeat the question in the
 * bubble below says "Weft agent" instead (Nitish, 2026-10-27: the question is never shown twice).
 */
export function cardTitleFor(conversation: string | null | undefined, question: string | null | undefined): string {
  const words = (s: string | null | undefined) => (s ?? "").replace(/(?:…|\.\.\.)$/, "").replace(/\s+/g, " ").trim().replace(/[?.!]+$/, "").toLowerCase();
  const t = (conversation ?? "").trim();
  const q = words(question);
  const repeats = !!q && (words(t) === q || (/(?:…|\.\.\.)$/.test(t) && q.startsWith(words(t))));
  return t && !repeats ? t : C.panelTitle;
}

export function conversationTitleOf(question: string): string {
  const t = String(question ?? "").replace(/\s+/g, " ").trim();
  if (t.length <= TITLE_CHARS) return t;
  const cut = t.slice(0, TITLE_CHARS);
  const word = cut.replace(/\s+\S*$/, "");
  return `${(word.length >= TITLE_CHARS / 2 ? word : cut).replace(/[\s,.;:]+$/, "")}…`;
}

export interface ActiveConversation { threadId: string | null; lastTurnAt: number | null }
/** Whether a question at the pointer continues the active conversation (the panel's composer always does). */
export function continuesConversation(c: ActiveConversation | null | undefined, now: number): boolean {
  return !!c?.threadId && c.lastTurnAt !== null && Number.isFinite(c.lastTurnAt) && now - c.lastTurnAt >= 0 && now - c.lastTurnAt < CONVERSATION_IDLE_MS;
}

const FILLER = String.raw`(?:(?:um+|uh+|okay|ok|so|right|alright)[\s,]+)*`;
const NEW_QUESTION_RE = new RegExp(String.raw`^\s*${FILLER}new question\b[\s,.:;!?]*`, "i");
/** A spoken "new question" at the very start of a turn starts a fresh conversation; the two words are not sent. */
export function readsNewQuestion(text: string): { fresh: boolean; text: string } {
  const t = String(text ?? "");
  const m = NEW_QUESTION_RE.exec(t);
  return m ? { fresh: true, text: t.slice(m[0].length).trim() } : { fresh: false, text: t.trim() };
}

/** A whole utterance of "stop", "cancel", "never mind" or "stop that" while a turn works runs the Stop path. */
const STOP_RE = /^(?:(?:okay|ok|no|wait)[\s,]+)?(?:stop(?: that| it)?|cancel(?: that| it)?|never ?mind)(?:\s+please)?[.!]*$/i;
export const readsStopWord = (text: string): boolean => STOP_RE.test(String(text ?? "").trim());

/**
 * What a spoken stop word does in the panel: "stop" (the Stop path, as the Stop button) only while the last turn works
 * and it is not a task (a task has its own Stop task); otherwise "drop" (the words are not sent, nothing is
 * cancelled: a task waiting on approval, or a turn that is over, is never stopped by voice). Null: not a stop word.
 */
export function spokenStopPlan(x: { text: string; working: boolean; task: boolean }): "stop" | "drop" | null {
  if (!readsStopWord(x.text)) return null;
  return x.working && !x.task ? "stop" : "drop";
}

/** "Show me that", "show me it", "show him", "show her", "show them", "this one": the previous turn's chip, played here. */
const DEICTIC_RE = /^(?:(?:okay|ok|so|and|yes|yeah|great|thanks)[\s,]+)*(?:(?:can you |could you |please )?show (?:me )?(?:that|it|this|that one|this one|him|her|them)|this one|that one)(?:\s+please)?[.!?]*$/i;
export const readsDeictic = (text: string): boolean => DEICTIC_RE.test(String(text ?? "").trim());

export type DeicticPlan = { kind: "play"; chip: ClosingChip } | { kind: "pick"; chips: ClosingChip[] } | { kind: "run" };
/** One chip from the previous turn plays at once (no run, no model call); several are offered as "Pick one:"; none sends a show run. */
export function deicticPlan(chips: readonly ClosingChip[] | null | undefined): DeicticPlan {
  const c = chips ?? [];
  if (c.length === 1) return { kind: "play", chip: c[0]! };
  if (c.length > 1) return { kind: "pick", chips: [...c] };
  return { kind: "run" };
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** The ways a question can name an option: its label's words ("Avery Chen"), and a pay run its payday ("October 30"). */
function optionWords(c: Pick<ClosingChip, "id" | "label">): string[] {
  const words = [c.label.replace(/^the\s+/i, "").replace(/\s+pay run$/i, "").trim().toLowerCase()].filter((w) => w.length > 2);
  const day = /^pay_\d{4}_(\d{2})_(\d{2})$/.exec(c.id);
  const month = day ? MONTHS[Number(day[1]) - 1] : undefined;
  if (day && month) words.push(`${month} ${Number(day[2])}`.toLowerCase(), `${month.slice(0, 3)} ${Number(day[2])}`.toLowerCase());
  return words;
}
/**
 * The candidates an answer's closing question asks the person to pick from, for the line that names them while the
 * choice buttons are archived (answerActionsOn): only when that question asks which one ("Which one do you mean?",
 * "Who should I open?") or names two of them. closingShow offers a choice for any closing question after a read of a
 * few people or pay runs, and a yes or no follow-up ("Would you like me to check its flagged paychecks?") picks
 * nothing, so it gets no such line. Empty otherwise.
 */
export function pickOptions(choose: AssistClosing["choose"] | null | undefined): ClosingChip[] {
  if (!choose || choose.options.length < 2) return [];
  const q = (choose.question.split(/(?<=[.!?])\s+/).filter((x) => x.trim().endsWith("?")).at(-1) ?? "").toLowerCase();
  if (!q) return [];
  const named = choose.options.filter((o) => optionWords(o).some((w) => q.includes(w))).length;
  return /\b(?:which|who|whom|whose)\b|\bdo you mean\b/.test(q) || named >= 2 ? [...choose.options] : [];
}

export type OverflowMode = "open" | "offer";
export const isOverflowMode = (v: unknown): v is OverflowMode => v === "open" || v === "offer";
export type Placement = "cursor" | "panel" | "offer";
/**
 * Where a finished answer goes: a short one stays at the pointer; a long one opens the panel, except below the docked
 * width with the switch assist.overflow.overlay on "offer", where the pointer offers to open it instead.
 */
export function placeAnswer(x: { shape: AnswerShape; width: number; overflow: OverflowMode }): Placement {
  if (x.shape === "short") return "cursor";
  return x.width < DOCK_MIN_PX && x.overflow === "offer" ? "offer" : "panel";
}

/**
 * Where a finished cursor answer goes at the desk (Nitish 2026-10-27): the panel when it cannot live in the card (its
 * shape is long: more than one paragraph, more than two sentences, a list, steps, a table or approval cards; or it
 * carries a chart or names more than one record), else the card, where the person was looking. A hand-off or a task is
 * the panel's from the moment it is known. An answer is never shown in the card and then moved: the status pill flies
 * into the panel with it.
 */
export function answerHome(x: { shape: AnswerShape; chips: number; charts: number }): "card" | "panel" {
  return x.shape === "long" || x.charts > 0 || x.chips > SHORT_ANSWER.chips ? "panel" : "card";
}

/** How a hand-off's or a task's run ended, for the status pill at the cursor (null while it works). */
export type HeldEnd = "ready" | "decision" | "stopped" | "failed";
const PARKED = new Set(["waiting", "held"]);
const WORKING_RUN = new Set(["queued", "running"]);
/**
 * How the run behind the status pill settled: its answer is ready, or it filed changes that wait for the person's
 * decision (`pending`, the run's own filed cards still pending: filedPending), or it was stopped, or it ended without an
 * answer. Every end but "stopped" flies the pill into the panel, which shows the answer, the approval cards or the
 * failure with Retry; a stopped turn says so in the pill. Null while it works (or before its first status).
 */
export function heldEnd(x: { status: string | null | undefined; pending: number }): HeldEnd | null {
  if (!x.status || WORKING_RUN.has(x.status)) return null;
  if (PARKED.has(x.status)) return x.pending > 0 ? "decision" : "ready";
  if (x.status === "done") return "ready";
  return x.status === "cancelled" ? "stopped" : "failed";
}

/**
 * Sentences of a visible answer, kept as written: only ".", "!" and "?" end one (an abbreviation's full stop, "p.m."
 * or "Dr.", ends none; a colon mid sentence, "has no raise: Lena, Sam and Ana.", is part of it).
 */
function sentences(text: string): string[] {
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

/**
 * A long answer's spoken lead: the first sentence of the grounded summary (as the person reads it: answerForThread,
 * with no result ids) that is 20 or more characters and is not a list's intro (a sentence or a line that ends in
 * ":"), cut at a word to 140 characters. Code picks the sentence and never rewrites it. Lists and headings are skipped
 * (their lines are not sentences of the prose); null when the answer has none.
 */
export function leadSentence(summary: string | null | undefined): string | null {
  const lines = answerForThread(summary).split(/\n(?:What I read:|Sources?:)\s*\n/)[0]!
    .split("\n").filter((l) => l.trim() && !/^\s*(?:[-*+•]|\d{1,2}[.)]|#{1,6})\s/.test(l) && !/^\s*\|/.test(l));
  // A line that ends in ":" introduces what follows (a list): it ends its passage, so it is never joined to the next line's sentence.
  const passages: string[] = [];
  let cur: string[] = [];
  for (const l of lines) {
    cur.push(l.trim());
    if (/:\s*$/.test(l)) { passages.push(cur.join(" ")); cur = []; }
  }
  if (cur.length) passages.push(cur.join(" "));
  for (const p of passages) {
    for (const s of sentences(visibleAnswerText(p))) {
      if (s.length < 20 || s.endsWith(":")) continue;
      if (s.length <= LEAD_CHARS) return s;
      const cut = s.slice(0, LEAD_CHARS).replace(/\s+\S*$/, "").replace(/[\s,;:]+$/, "");
      return `${cut}…`;
    }
  }
  return null;
}

/** What the client reads of a finished assist trace to place its answer. */
export interface ShapeTrace {
  shape?: AnswerShape | null;
  run: { summary?: string | null; tainted?: boolean | null };
  cards?: readonly unknown[] | null;
  closing?: Pick<AssistClosing, "chips" | "choose"> | null;
}
/**
 * Where a finished answer belongs at the pointer: the server's shape, and for a short one the same rule again on the
 * answer as the person reads it (answerForThread, as the server shapes it, so a "(res_0041)" after the last full stop
 * is no third sentence), with the DOM measure of that text at the card's width (`measure`) having the final say.
 */
export function cursorShape(t: ShapeTrace, measure: (text: string) => number): AnswerShape {
  if (t.shape !== "short") return "long";
  const closing = t.closing ?? null;
  const answer = answerForThread(t.run.summary);
  const text = closing?.choose ? closing.choose.question : answer;
  return answerShape({ lane: "assist", tainted: !!t.run.tainted, cards: t.cards?.length ?? 0, chips: closing?.chips.length ?? 0, choose: closing?.choose ?? null, answer }, { heightPx: measure(text) });
}

/**
 * How the opt-in follow-up window listens: no silence limit of its own (the window has its clock), and live words only.
 * It opens without a press of the mic, so when live captions fail it closes quietly: no recorded clip and no browser
 * speech service takes over (either would send room audio off the device unasked).
 */
export const FOLLOW_WINDOW_LISTEN = { noSpeechMs: null, fallback: false } as const;

/** Below the docked width the open panel is a modal overlay over the page (never on the Agent page, which has none). */
export const panelOverlays = (x: { width: number; open: boolean; agentPage: boolean }): boolean => !x.agentPage && x.open && x.width < DOCK_MIN_PX;

/**
 * A spoken turn into a field that already holds a typed draft: the live words are shown after the draft, and the end
 * of the turn does not send (`holds`), so what was typed is kept and the person sends the whole with Enter. With no
 * draft, the words are the field's and the turn ends as before.
 */
export function draftTurn(draft: string): { holds: boolean; text: (words: string) => string } {
  const base = String(draft ?? "").trim();
  return { holds: !!base, text: (words) => { const w = String(words ?? "").trim(); return base ? (w ? `${base} ${w}` : base) : String(words ?? ""); } };
}

/**
 * The line a run the API would not start shows, on the card and in the panel's red row: the spec's "Something went
 * wrong. Try again.", except for a reason the person can act on (too many requests, the spend cap). The error's own
 * tag and message go in the row's tooltip, never in its words.
 */
export function runErrorLine(e: unknown): string {
  const tag = (e as { tag?: unknown } | null)?.tag;
  const status = (e as { status?: unknown } | null)?.status;
  if (tag === "BUDGET_EXCEEDED") return C.runBudget;
  if (tag === "RATE_LIMITED" || status === 429) return C.runBusy;
  return C.runFailed;
}

/** What a trace says about the approval cards of a run, for its filed count. */
export interface FiledTrace {
  cardsFiled?: readonly string[] | null;
  cards?: readonly { proposalId: string; status?: string | null }[] | null;
  proposals?: readonly { id: string; status: string }[] | null;
}
/**
 * How many changes this run filed that still wait for a decision: the ids the run itself filed (trace.cardsFiled), not
 * the copies of existing cards it only showed (ui.show approval.card), and only those still pending. This count is
 * what voice out and the pointer say ("I filed one change...", "1 change waits..."); it comes from the trace, never
 * from model text.
 */
export function filedPending(t: FiledTrace | null | undefined): number {
  const ids = [...new Set(t?.cardsFiled ?? [])];
  return ids.filter((id) => {
    const status = t?.proposals?.find((p) => p.id === id)?.status ?? t?.cards?.find((c) => c.proposalId === id)?.status ?? "pending";
    return status === "pending";
  }).length;
}

/**
 * The dialogue's summary of a finished run (agent mode, feature 1): the trace's `brief` (code took it from the
 * grounded answer and added what waits for a decision), else the answer's opening sentences (dialogueSummary). Null
 * when the run said nothing.
 */
export function dialogueLine(t: { brief?: string | null; run: { summary?: string | null } }): string | null {
  return (t.brief ?? "").trim() || dialogueSummary(t.run.summary);
}

/**
 * `cards`: the changes the run filed that wait for a decision (filedPending), never the cards it only showed. `brief`:
 * the dialogue's summary from the trace, when it carries one. `spoken`: the trace's summary written to be heard
 * (contracts ext/spoken.ts), when it carries one.
 */
export interface SpokenInput { shape: AnswerShape; summary: string | null | undefined; tainted: boolean; cards: number; brief?: string | null; spoken?: string | null }
/**
 * What voice out says once a run is over (never for an error or a background run), short or long alike, and never the
 * full answer the panel shows (Nitish, 2026-10-26): the run's spoken summary, written to be heard (the trace's
 * `spoken`, Nitish 2026-10-27), with code's line about the changes the run filed that wait for a decision when it does
 * not say so itself; without one, the dialogue's summary, which says that too (the brief adds it from the stored
 * cards); without either, filed changes say their count. It never says that the agent is working on it or where the
 * answer is. A tainted answer (untrusted-content flagging on) is never read: voice says only that it is not. Null when
 * there is nothing to say.
 */
export function spokenLine(x: SpokenInput & { agentPage?: boolean }): string | null {
  // The Agent page has no panel: the answer is in the page's feed, below.
  const below = !!x.agentPage;
  if (x.tainted) return below ? C.untrustedVoiceBelow : C.untrustedVoice;
  // What the person reads: no result ids, bracketed or in parentheses ("... in March. (res_0041)" is not read as "()").
  const heard = (t: string) => visibleAnswerText(t).replace(/\s+/g, " ").trim() || null;
  const spoken = x.spoken?.trim() ? heard(x.spoken) : null;
  if (spoken) return x.cards > 0 && !SAYS_WAITING_RE.test(spoken) ? `${spoken} ${x.cards === 1 ? AGENT_BRIEF_COPY.waitsOneShort : AGENT_BRIEF_COPY.waitsMany(x.cards)}` : spoken;
  const line = dialogueLine({ brief: x.brief, run: { summary: x.summary } });
  if (line && (x.cards === 0 || x.brief)) return heard(line);
  if (x.cards > 0) return filedVoice(x.cards, below);
  return null;
}

/** A line that already says something waits for the person (agentBrief's own test): approval, a decision, the Inbox. */
const SAYS_WAITING_RE = /\b(?:approv\w*|waits? for (?:you|your)|your decision|inbox)\b/i;
const filedVoice = (n: number, below: boolean): string => (below ? (n === 1 ? C.filedOneBelow : C.filedManyBelow(n)) : n === 1 ? C.filedOne : C.filedMany(n));

/** What a task or a handoff says once it settles waiting on the changes it filed: the voice line and the pointer's, or null. */
export function filedNotice(n: number, agentPage = false): { voice: string; pointer: string } | null {
  return n > 0 ? { voice: filedVoice(n, agentPage), pointer: agentPage ? C.waitsBelow(n) : C.waits(n) } : null;
}

/**
 * When the card's pointer (5 s) or a task's line (3 s) closes on its own: never while Weft is speaking, so the spoken
 * line is heard to the end; the countdown starts once speech ends. Null: no timer.
 */
export function autoCloseMs(view: string, talking: boolean): number | null {
  if (talking) return null;
  return view === "pointer" ? POINTER_MS : view === "task" ? TASK_LINE_MS : null;
}

/**
 * What the card's status region says for a long answer: where it is, with the panel's key only when focus stayed
 * where it was (once focus is on the answer's heading, that key would take it away again); on the Agent page, below.
 */
export function pointerStatus(x: { focusMoved: boolean; agentPage: boolean }): string {
  if (x.agentPage) return C.below;
  return x.focusMoved ? C.srInPanelHere : C.srInPanel;
}

/** The line under a closed follow-up window: a phone has no double right-click, so it names the mic there. */
export const keepTalkingLine = (touch: boolean): string => (touch ? C.keepTalkingTouch : C.keepTalking);

/**
 * Whether the opt-in follow-up window may open the microphone in this voice in mode. Only where words arrive live
 * (live captions, or the browser's own service) can it tell that anyone spoke and close quietly on silence; a recorded
 * clip would be sent for transcription whether or not anyone spoke (and a transcriber writes "Thank you." for
 * silence), so in record mode the window only says how to keep talking.
 */
export const followWindowListens = (mode: string): boolean => mode === "local" || mode === "live";

/**
 * The follow-up window for a spoken answer the panel holds (its follow-ups are the panel's): once the answer was said,
 * the cursor asks the composer that holds the conversation (the panel's, or the Agent page's) to open its mic. Each
 * request is taken once, by one composer, and only while fresh, so a panel opened later never opens the mic for an old
 * answer.
 */
export const FOLLOW_FRESH_MS = 2_000;
export const takesFollowRequest = (req: { n: number; at: number } | null, taken: number, now: number): boolean => !!req && req.n > taken && now - req.at <= FOLLOW_FRESH_MS;

/**
 * The words while the mic listens, by voice in mode. Live words ("local", "live") end the turn on a pause and can be
 * clicked to edit; a recorded clip ("record") has no pause detection and no words until it is sent, so the person
 * ends it with Send.
 */
export function listenCopy(mode: string): { placeholder: string; hint: string } {
  return mode === "record" ? { placeholder: ASSIST_COPY.listening, hint: C.recordHint } : { placeholder: C.speakNow, hint: C.finishHint };
}

/**
 * How a conversation run that ended without an answer reads in the panel: "failed" (a red row, "Something went
 * wrong. Try again.", with Retry) for a failed, refused or expired run; "stopped" ("Stopped. Nothing else changes.")
 * for a cancelled one. Null for anything else (a routine's own statuses keep their words).
 */
export function endedRow(status: string | undefined): "failed" | "stopped" | null {
  if (status === "cancelled") return "stopped";
  return status === "failed" || status === "refused" || status === "expired" ? "failed" : null;
}

/**
 * Ctrl or Cmd Shift J, with focus outside the panel: the newest turn's heading when its answer is news (the panel has
 * not had focus since it arrived, so a screen reader told "Press Ctrl or Cmd Shift J to read it" lands on it), else
 * the composer. With focus on a turn's heading, the composer; anywhere else in the panel, back to the page.
 */
export function panelHotkeyTarget(x: { inPanel: boolean; onHeading: boolean; latestRunId: string | null; visitedRunId: string | null; headingThere: boolean }): "heading" | "composer" | "back" {
  if (x.inPanel) return x.onHeading ? "composer" : "back";
  return x.latestRunId && x.latestRunId !== x.visitedRunId && x.headingThere ? "heading" : "composer";
}

/** A focus request (Read it, More in the panel, a long answer) is acted on once, by whichever view shows it first. */
export function focusToPlay<T extends { n: number }>(f: T | null | undefined, used: ReadonlySet<number>): T | null {
  return f && !used.has(f.n) ? f : null;
}

/** The previous finished turn's closing chips, with the turn they came from. */
export interface TurnChips { chips: readonly ClosingChip[]; threadId: string | null; runId: string; at: number; principal: string }
/**
 * The chips "show me that" may play: only the previous turn's, only when the question continues that same
 * conversation for the same person inside the 10 minute window. Null otherwise (the words are then a normal run).
 */
export function deicticChips(last: TurnChips | null | undefined, now: { threadId: string | null | undefined; at: number; principal: string }): readonly ClosingChip[] | null {
  if (!last || !now.threadId || last.threadId !== now.threadId || last.principal !== now.principal) return null;
  const age = now.at - last.at;
  return age >= 0 && age < CONVERSATION_IDLE_MS ? last.chips : null;
}

/** A handoff's chain of run ids (assist run to the chat run it handed to), followed to the run that holds the turn now. */
export function resolveRunAlias(aliases: ReadonlyMap<string, string>, id: string): string {
  let cur = id;
  for (let i = 0; i < 8 && aliases.has(cur); i++) cur = aliases.get(cur)!;
  return cur;
}

/**
 * The active conversation, stamped when a run in it settles (an answer lands, a task waits or wakes): a slow turn or
 * a task waiting on approvals keeps the 10 minute window open from when it last did something, not from the question.
 */
export function touchConversation<T extends { threadId: string | null; lastTurnAt: number | null }>(a: T, runThreadId: string | null | undefined, now: number): T {
  return a.threadId && runThreadId === a.threadId && (a.lastTurnAt === null || now > a.lastTurnAt) ? { ...a, lastTurnAt: now } : a;
}

/**
 * The panel's log announces a finished answer once (the caller keeps which runs it announced across the panel's
 * remounts), and only when its finish is news: the panel saw it working, or it is a turn of this session (a long answer
 * the cursor just sent here opens the panel after it finished). A turn rebuilt from the runs list (a reload, an adopted
 * thread) is not read out again. A short answer asked at the pointer is the card's to announce, and with voice out on
 * the answer is spoken instead.
 */
export function logLine(x: { sawWorking: boolean; rebuilt?: boolean; working: boolean; lead: string | null; source?: string | null; shape?: string | null; voiceOn: boolean }): string | null {
  if ((!x.sawWorking && x.rebuilt !== false) || x.working || !x.lead || x.voiceOn) return null;
  if (x.source === "cursor" && x.shape === "short") return null;
  return C.answered(x.lead);
}

/** A task row's state line in the panel (the conversation spec, screen 8). */
export function taskStateLine(x: { status: string | undefined; state?: string | null; pending: number; woken?: boolean }): string {
  if (x.state === "needs_reply") return "Needs your reply";
  if (x.state === "paused") return "Paused";
  if (!x.status || x.status === "queued" || x.status === "running") return x.woken ? C.taskState.continuing : C.taskState.working;
  if (x.status === "waiting" || x.state === "waiting") return C.taskState.waiting(x.pending);
  if (x.status === "done") return C.taskState.finished;
  return x.status === "cancelled" ? "Stopped" : x.status;
}

/** The live words' field grows with them, up to four 24 px lines (older lines then scroll up). */
export const LIVE_LINES = 4;
export const liveFieldHeight = (scrollHeight: number, linePx = 24, padPx = 8): number => Math.min(Math.max(scrollHeight, linePx + padPx), LIVE_LINES * linePx + padPx);

/**
 * Whether voice must ask for a finished turn's spoken words before it says it (contracts ext/spoken.ts, POST
 * SPOKEN_PATH): a chat run that answered, whose trace says it has none yet (`spoken: null`; a server before them sends
 * none at all), and whose answer may be read aloud (a tainted one never is). Only voice asks, so an answer nobody hears
 * costs no call.
 */
export function needsSpoken(t: (SpokenTraceExtras & { run: { status?: string; trigger?: string; terminalReason?: string | null; tainted?: boolean | null; summary?: string | null } }) | null | undefined): boolean {
  if (!t || t.spoken !== null || t.run.tainted || !t.run.summary?.trim()) return false;
  return (t.run.status === "done" || t.run.status === "waiting") && t.run.terminalReason !== "HANDED_OFF" && (t.run.trigger ?? "chat") === "chat";
}

/**
 * What voice out says for a finished turn, from its trace (spokenLine): its `spoken` summary when it has one, and the
 * filed count is the run's own (filedPending). The cursor's voice out, the card's Read aloud and the panel's spoken
 * answers all say this line.
 */
export function turnVoiceLine(t: FiledTrace & SpokenTraceExtras & { brief?: string | null; run: { summary?: string | null; tainted?: boolean | null } }, shape: AnswerShape, agentPage = false): string | null {
  return spokenLine({ shape, summary: t.run.summary, tainted: !!t.run.tainted, cards: filedPending(t), agentPage, brief: t.brief ?? null, spoken: t.spoken ?? null });
}

/** The pointer the cursor shrinks to once a long answer is in the panel (on the Agent page: below it). */
export function pointerLine(x: { cards: number; placement: Placement; agentPage?: boolean }): string {
  if (x.cards > 0) return x.agentPage ? C.waitsBelow(x.cards) : C.waits(x.cards);
  if (x.agentPage) return C.below;
  return x.placement === "offer" ? C.ready : C.inPanel;
}

/** A page's name as a person reads it: a record page's id is left out ("Pay run", not "Pay run pay_2026_10_30"). */
export const pageWords = (name: string | null | undefined): string | null => (name ? name.replace(/\s+[a-z]{2,5}_[A-Za-z0-9_]+$/, "").trim() || name : null);

/** A panel turn's meta line: where it was asked. */
export function askedMeta(source: "cursor" | "panel" | "background" | null | undefined, page: string | null | undefined): string | null {
  if (source === "cursor") return C.askedAt(pageWords(page));
  if (source === "panel") return C.askedHere;
  return null;
}

/** A page's name for the meta line, from the route the turn was asked on. */
export const pageOfRoute = (route: string | null | undefined): string | null => (route ? assistPageName(route) : null);

/**
 * The quiet code-written line a played effect leaves in the panel ("Opened People", "Pointed at Needs review"). A
 * tainted run's labels are model words written after untrusted text and are left out, as the trail leaves them out.
 */
export function effectLine(e: AssistEffect, tainted: boolean): string | null {
  if (e.effect === "say" || e.effect === "handoff") return null;
  if (e.effect === "steps") return C.effect.walk;
  if (e.effect === "navigate") return C.effect.opened(pageWords(assistPageName(e.route))!);
  const label = tainted ? null : e.label;
  if (e.effect === "point") return C.effect.pointed(label || "something on the page");
  return label ? C.effect.showed(label) : e.via === "intent" && e.route ? C.effect.opened(pageWords(assistPageName(e.route))!) : C.effect.showed("something on the page");
}

export type TaskDot = "working" | "waiting" | "done";
const WORKING = new Set(["queued", "running"]);
/** The dot on the header's panel toggle for the conversation's tasks: waiting on you first, then working, then done. */
export function taskDotOf(tasks: readonly { status: string | undefined; state?: string | null }[]): TaskDot | null {
  if (!tasks.length) return null;
  if (tasks.some((t) => t.status === "waiting" || t.state === "waiting" || t.state === "needs_reply")) return "waiting";
  if (tasks.some((t) => !t.status || WORKING.has(t.status))) return "working";
  return "done";
}
export const taskDotLabel = (d: TaskDot): string => C.taskDot[d];

/**
 * Escape in layers: speech stops first, then listening is cancelled (its words dropped), then the card closes.
 * `page`: what has the key is the page's (a mic listening in the panel or the Agent page composer, or a menu, dialog
 * or field the person went to while the cursor's turn is open): it takes the Escape before the card does ("page").
 */
export function escapeLayer(s: { speaking: boolean; listening: boolean; open: boolean; page?: boolean }): "speech" | "listening" | "page" | "close" | null {
  if (s.speaking) return "speech";
  if (s.listening) return "listening";
  if (!s.open) return null;
  return s.page ? "page" : "close";
}

/** Ctrl or Cmd Shift J: focus moves between the page and the panel composer (the panel opens if needed). */
export function isPanelHotkey(e: { key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; isComposing?: boolean; keyCode?: number }): boolean {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || !e.shiftKey || e.isComposing || e.keyCode === 229) return false;
  return e.key.toLowerCase() === "j" || (e.code === "KeyJ" && !/^[a-z]$/i.test(e.key));
}

// ---- the stored conversation and the thread rebuilt from the runs list -----------------------------------------

export interface StoredConversation { threadId: string; title: string; lastTurnAt: number | null }
/**
 * Each person's conversation has its own entry (weft.agent.thread.v1:<principal>), and the entry names the person:
 * after a "Viewing as" switch or a reload, the panel never adopts another person's thread.
 */
export const conversationKey = (principal?: string | null): string => (principal ? `${CONVERSATION_KEY}:${principal}` : CONVERSATION_KEY);
export function readConversation(store: () => Storage | null, principal?: string | null): StoredConversation | null {
  try {
    const raw = store()?.getItem(conversationKey(principal));
    const v = raw ? (JSON.parse(raw) as (Partial<StoredConversation> & { principal?: unknown }) | null) : null;
    if (!v || !isThreadId(v.threadId)) return null;
    if (principal && v.principal !== principal) return null;
    return { threadId: v.threadId, title: typeof v.title === "string" ? v.title.slice(0, TITLE_CHARS + 1) : "", lastTurnAt: typeof v.lastTurnAt === "number" && Number.isFinite(v.lastTurnAt) ? v.lastTurnAt : null };
  } catch { return null; }
}
export function writeConversation(store: () => Storage | null, v: StoredConversation | null, principal?: string | null): void {
  try {
    if (!v) store()?.removeItem(conversationKey(principal));
    else store()?.setItem(conversationKey(principal), JSON.stringify(principal ? { ...v, principal } : v));
  } catch { /* storage blocked: the conversation lasts for this page */ }
}

export interface RebuiltTurn { question: string; runId: string; source: "cursor" | "panel" | null; spoken: boolean; route: string | null; page: string | null; task: boolean; createdAt: string }
type TurnRow = Pick<ConversationRunRow, "id" | "question" | "createdAt" | "mode" | "asked"> & { terminalReason?: string | null };
/**
 * The turns of a thread as GET /v1/agent/runs?thread_id= lists them (the viewer's own), oldest first. An assist run
 * that handed off is not a turn of its own: the chat run it handed to answers the same question, and takes how it was
 * asked (where, spoken) from it, as the live thread showed it.
 */
export function turnsFromRows(rows: readonly TurnRow[]): RebuiltTurn[] {
  const out: RebuiltTurn[] = [];
  let handed: TurnRow | null = null;
  for (const r of [...rows].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))) {
    if (r.terminalReason === "HANDED_OFF") { handed = r; continue; }
    const asked = r.asked ?? (handed && (handed.question ?? "").trim() === (r.question ?? "").trim() ? handed.asked : null) ?? null;
    handed = null;
    out.push({
      question: (r.question ?? "").trim(), runId: r.id, source: asked?.source ?? null, spoken: asked?.spoken === true,
      route: asked?.route ?? null, page: asked?.page ?? null, task: r.mode === "task", createdAt: r.createdAt,
    });
  }
  return out;
}

/** A closing chip's words: a proposal's card says where it is ("Show me in the Inbox", or on the Inbox "Show me the card"); a record says its name. */
export function chipText(c: Pick<ClosingChip, "intent" | "label" | "id">, pathname: string, recordLabel: (c: { id: string; label: string }) => string): string {
  if (c.intent === "approval.card") return pathname === "/app/inbox" ? C.showCard : C.showInbox;
  return `Show me ${recordLabel(c)}`;
}

/** Which closing chips a turn shows: at most 4 in the panel, at most 1 on a short answer at the pointer. */
export const chipsFor = <T,>(chips: readonly T[] | null | undefined, where: "panel" | "cursor"): T[] => (chips ?? []).slice(0, where === "panel" ? 4 : 1);
