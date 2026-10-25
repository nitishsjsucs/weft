// The narrated task's presenter, the pure parts (presenter.ts plays them on the page; contracts ext/present.ts derives
// the scenes). A task run's settled tool steps arrive as scenes, keyed runId:n; this keeps the queue of scenes still to
// play (each accepted once, in step order, consecutive scenes on one route merged with their rings added up to three,
// at most SCENE_MOVES_MAX page moves a segment and the rest as one "Read N more records" line), the dwell each one
// gets (the shared formula, halved while more than CATCH_UP_AT wait, so the finale starts soon after the segment
// ends), the grounded narration line a scene shows (only from a grounded verify row of an untainted run, once per
// batch), where a scene's ring is looked for on the page, the Inbox finale as beats of code words, the replay of a
// segment condensed to one scene per route, the task's state as the icon's pill says it, and when a continuation may
// play on its own. Nothing here touches the page, and nothing here can press anything.
import type { ApprovalCardW3, Proposal, RunStepRow } from "@weft/contracts";
import { ASSIST_ANCHORS, ENTITY_RE, fillSelectors } from "../../../../../packages/contracts/src/ext/assist";
import {
  dwellFor, FINALE_COPY, moreCaption, SCENE_MOVES_MAX, SCENE_RING_MAX, type Scene, type SceneRing, type TaskFinale, type TaskInfo,
} from "../../../../../packages/contracts/src/ext/present";
import { humanLine } from "../app/copy";
import { TASK_COPY } from "./copy";

/** More than this many scenes waiting: each dwell is halved and list scenes coalesce (spec 5.5). */
export const CATCH_UP_AT = 4;
/** How long a target page may take to open, and a ring target to render, before the scene plays as a caption. */
export const ROUTE_WAIT_MS = 8_000;
export const RING_WAIT_MS = 3_000;
/** A continuation plays on its own only after the person has been still this long on the page where they decided. */
export const WATCH_IDLE_MS = 1_500;

/** A scene in the queue; `more` counts the scenes a "Read N more records" line stands for. */
export type QueuedScene = Scene & { more?: number };

export interface SceneQueue {
  queue: QueuedScene[];
  /** The highest step number accepted per run: a scene at or below it (a merged trace scene, a repeat) is not queued twice. */
  lastN: Readonly<Record<string, number>>;
  /** Page moves accepted per run and segment ("run_1:0"). */
  moves: Readonly<Record<string, number>>;
}

export const emptyQueue = (): SceneQueue => ({ queue: [], lastN: {}, moves: {} });

/** "run_0012:7" reads run_0012. */
export const runOfKey = (key: string): string => key.slice(0, Math.max(0, key.lastIndexOf(":")));
const segKey = (s: Scene) => `${runOfKey(s.key)}:${s.segment}`;
const ringIds = (r: SceneRing | null): string[] => (r && "entityIds" in r ? r.entityIds : []);
const moves = (s: Scene) => s.route !== null;
const mergeable = (a: Scene, b: Scene) => a.route !== null && a.route === b.route && a.segment === b.segment && runOfKey(a.key) === runOfKey(b.key)
  && (a.kind === "record" || a.kind === "list") && (b.kind === "record" || b.kind === "list");

/**
 * Takes new scenes into the queue, in step order. A scene is accepted once (by run and step number). One on the same
 * route as the last scene waiting merges into it (rings added, up to three; the later caption). Past SCENE_MOVES_MAX
 * page moves in a segment, a scene that would move becomes part of one caption line ("Read 3 more records").
 */
export function acceptScenes(q: SceneQueue, incoming: readonly Scene[]): SceneQueue {
  const queue = [...q.queue];
  const lastN = { ...q.lastN };
  const mv = { ...q.moves };
  for (const s of [...incoming].sort((a, b) => a.n - b.n)) {
    const run = runOfKey(s.key);
    if (!run || s.n <= (lastN[run] ?? -1)) continue;
    lastN[run] = s.n;
    const tail = queue.at(-1);
    if (tail && !tail.more && mergeable(tail, s)) {
      const ids = [...new Set([...ringIds(tail.ring), ...ringIds(s.ring)])].slice(0, SCENE_RING_MAX);
      queue[queue.length - 1] = { ...tail, ring: ids.length ? { entityIds: ids } : tail.ring, caption: s.caption, narrationRef: s.narrationRef ?? tail.narrationRef, dwellMs: dwellFor(s.caption) };
      continue;
    }
    if (moves(s)) {
      const k = segKey(s);
      const used = mv[k] ?? 0;
      if (used >= SCENE_MOVES_MAX) {
        const i = queue.findIndex((x) => x.more && segKey(x) === k);
        const count = (i >= 0 ? queue[i]!.more! : 0) + 1;
        const line: QueuedScene = { ...s, kind: "stay", route: null, ring: null, caption: moreCaption(count), narrationRef: null, dwellMs: dwellFor(moreCaption(count)), more: count };
        if (i >= 0) queue.splice(i, 1);
        queue.push(line);
        continue;
      }
      mv[k] = used + 1;
    }
    queue.push({ ...s });
  }
  return { queue, lastN, moves: mv };
}

/**
 * The next scene to play. While catching up (more than CATCH_UP_AT waiting), a list scene followed by another list
 * scene is passed over as a caption line (`skipped`) instead of opening its page.
 */
export function takeScene(q: SceneQueue): { scene: QueuedScene | null; skipped: QueuedScene[]; q: SceneQueue } {
  const queue = [...q.queue];
  const skipped: QueuedScene[] = [];
  while (queue.length > CATCH_UP_AT && queue[0]!.kind === "list" && queue[1]?.kind === "list") skipped.push(queue.shift()!);
  const scene = queue.shift() ?? null;
  return { scene, skipped, q: { ...q, queue } };
}

/** Skip: every waiting scene but the latest is passed over (to the finale itself once the segment has ended). */
export function skipScenes(q: SceneQueue, toFinale: boolean): { q: SceneQueue; skipped: QueuedScene[] } {
  const keep = toFinale ? [] : q.queue.slice(-1);
  const skipped = q.queue.slice(0, q.queue.length - keep.length);
  return { q: { ...q, queue: keep }, skipped };
}

/** The dwell: the shared formula over the caption and the narration, halved while catching up. */
export function sceneDwell(scene: Pick<Scene, "caption">, narration: string | null, waiting: number): number {
  const d = dwellFor(scene.caption, narration);
  return waiting > CATCH_UP_AT ? Math.round(d / 2) : d;
}

/**
 * The narration line a scene shows: the model's one line beside its batch, only from a post verify row the loop marked
 * grounded, never in a tainted run, never for a step code issued itself. `shown` holds the verify rows already shown, so
 * a batch's line appears once, under its first scene.
 */
export function narrationFor(scene: Pick<Scene, "n" | "narrationRef">, steps: readonly RunStepRow[], tainted: boolean, shown?: ReadonlySet<number>): { text: string; ref: number } | null {
  if (tainted) return null;
  const tool = steps.find((s) => s.n === scene.n);
  if ((tool?.result as { codeIssued?: unknown } | null)?.codeIssued === true) return null;
  const row = scene.narrationRef !== null
    ? steps.find((s) => s.n === scene.narrationRef)
    : tool?.parentN != null ? steps.find((s) => s.kind === "verify" && s.stage === "post" && s.parentN === tool.parentN && typeof (s.result as { narration?: unknown } | null)?.narration === "string") : undefined;
  const r = row?.result as { narration?: unknown; grounded?: unknown } | null | undefined;
  if (!row || row.kind !== "verify" || typeof r?.narration !== "string" || r.grounded !== true) return null;
  const text = r.narration.replace(/\s+/g, " ").trim().slice(0, 160);
  if (!text || shown?.has(row.n)) return null;
  return { text, ref: row.n };
}

/**
 * Where a scene's ring is looked for: each record by the id the page puts on its row or header (data-entity-id), then
 * a proposal card, a tagged record, or a row whose test id ends in the id; or a known anchor with its params. Ids that
 * do not have an id's shape name nothing.
 */
export function ringSelectors(ring: SceneRing | null): string[][] {
  if (!ring) return [];
  if ("anchor" in ring) {
    const a = Object.hasOwn(ASSIST_ANCHORS, ring.anchor) ? ASSIST_ANCHORS[ring.anchor]! : null;
    return a && !a.mutating ? [fillSelectors(a.selectors, ring.params)] : [];
  }
  return ring.entityIds.filter((id) => ENTITY_RE.test(id)).slice(0, SCENE_RING_MAX).map((id) => [
    `[data-entity-id="${id}"]`, `[data-proposal-id="${id}"]`, `[data-entity="${id}"]`, `[data-testid$="-${id}"]`,
  ]);
}

// ---- the Inbox finale ---------------------------------------------------------------------------------------------

/** The code facts of one card, from its stored preview and the proposal row (never model text). */
export interface CardFacts { headline: string; moneyCents: number | null; subjectName: string | null; approverName: string | null; expiresAt: string | null }

export type FinaleBeat =
  | { kind: "open"; route: string; ids: string[] }
  | { kind: "card"; id: string; index: number; total: number; facts: CardFacts; line: string | null; note: string | null }
  | { kind: "finish"; lines: string[] };

/**
 * The finale as beats: open the Inbox on this round's cards (all ringed), one beat per card (its facts, the agent's
 * grounded line for it, and a code note for a card the person cannot approve from here), then what finishes the task.
 * A tainted run's beats carry no model line (the server's finale has none either; this holds if it ever did). On the
 * last round the finish says the task ends with these cards, not that it continues.
 */
export function finaleBeats(f: TaskFinale, proposals: readonly Pick<Proposal, "id" | "expiresAt">[] = [], opts: { tainted?: boolean } = {}): FinaleBeat[] {
  const model = !opts.tainted;
  const cards = f.proposalIds.map((id) => f.cards.find((c) => c.proposalId === id)).filter((c): c is ApprovalCardW3 => !!c);
  if (!cards.length) return [];
  const beats: FinaleBeat[] = [];
  if (f.route) beats.push({ kind: "open", route: f.route, ids: cards.map((c) => c.proposalId) });
  cards.forEach((c, i) => beats.push({
    kind: "card", id: c.proposalId, index: i, total: cards.length,
    facts: { headline: c.headline, moneyCents: c.moneyCents, subjectName: c.subjectName, approverName: c.approverName, expiresAt: proposals.find((p) => p.id === c.proposalId)?.expiresAt ?? null },
    line: model ? f.perCard[c.proposalId] ?? null : null, note: f.notes[c.proposalId] ?? null,
  }));
  beats.push({ kind: "finish", lines: [FINALE_COPY.toFinish(cards.length), ...(model && f.after ? [f.after] : []), f.roundsLeft === 0 ? FINALE_COPY.lastRound : FINALE_COPY.continues] });
  return beats;
}

/** "Round 2 of 3" from the second round on; nothing on the first. */
export const roundLabel = (t: Pick<TaskInfo, "round" | "rounds"> | null | undefined): string | null => (t && t.round > 1 ? FINALE_COPY.round(t.round, t.rounds) : null);

/** A finale is played once per run and round. */
export const finaleKey = (f: Pick<TaskFinale, "runId" | "round">): string => `${f.runId}:finale:${f.round}`;

// ---- not watching ---------------------------------------------------------------------------------------------------

/**
 * "Show me what happened": a segment's scenes condensed to one per route (rings added up to three, the latest caption).
 * No narration shows under a replayed scene (the presenter plays it with replay set, so no batch lookup runs either).
 */
export function condenseReplay(scenes: readonly Scene[], segment: number): Scene[] {
  const out: Scene[] = [];
  for (const s of scenes) {
    if (s.segment !== segment || !s.route) continue;
    const i = out.findIndex((x) => x.route === s.route);
    if (i < 0) { out.push({ ...s, key: `${s.key}:replay`, narrationRef: null }); continue; }
    const prev = out[i]!;
    const ids = [...new Set([...ringIds(prev.ring), ...ringIds(s.ring)])].slice(0, SCENE_RING_MAX);
    out[i] = { ...prev, ring: ids.length ? { entityIds: ids } : prev.ring, caption: s.caption, dwellMs: dwellFor(s.caption) };
  }
  return out;
}

/** The latest segment a run's scenes reached. */
export const lastSegment = (scenes: readonly Scene[]): number => scenes.reduce((m, s) => Math.max(m, s.segment), 0);

export type PillState = TaskInfo["state"];
/** The icon's pill, in code words. */
export const PILL_WORDS: Readonly<Record<PillState, string>> = {
  working: "Working", waiting: "Waiting on you", needs_reply: "Needs your reply", paused: "Paused", done: "Done", stopped: "Stopped",
};
/** A task's state for the pill: the trace's own, or read from the run row before the trace has it. */
export function pillState(task: Pick<TaskInfo, "state"> | null | undefined, status: string | undefined): PillState | null {
  if (task) return task.state;
  if (!status) return null;
  if (status === "queued" || status === "running") return "working";
  if (status === "waiting") return "waiting";
  if (status === "done") return "done";
  return "stopped";
}
/** Whether a task is still the card's to follow: waiting is not over for a task (it continues once the person decides). */
export const taskOver = (status: string | undefined): boolean => status === "done" || status === "failed" || status === "refused" || status === "escalated" || status === "expired" || status === "cancelled";

/**
 * Whether the icon's pill follows a task whose card closed: one that goes on (it works, or waits for the person), and
 * one that ended on a question, so the reply still reaches it (needs your reply). Never one the person stopped.
 */
export function followsInBackground(e: { task: boolean; status: string | undefined; state: PillState | null | undefined; stopped: boolean }): boolean {
  if (!e.task || e.stopped) return false;
  return !taskOver(e.status) || e.state === "needs_reply";
}

/**
 * The thread what the person types next answers: the open card's task that ended on a question, else the one the
 * pill follows in that state; null for a new request.
 */
export function replyThread(open: { threadId: string; state: PillState | null | undefined } | null, followed: { threadId: string; state: PillState | null | undefined } | null): string | null {
  if (open?.state === "needs_reply") return open.threadId;
  if (followed?.state === "needs_reply") return followed.threadId;
  return null;
}

/**
 * Whether Continue now's answer ends the round on the card: only a task the server requeued goes on. A pause (a cap,
 * the rate, a refused admission), an ignored press or a failed request leaves the round's finale, chip and finish.
 */
export const continueEndsRound = (outcome: unknown): boolean => outcome === "requeued";

// ---- spoken answers -------------------------------------------------------------------------------------------------

/**
 * What spoken answers say when a run ends: its answer, or for a run that read untrusted text only that its answer is
 * on the card, marked untrusted (as the card's status line says it). The model wrote that answer after it read the
 * text, so the assistant's own voice never reads it out unmarked.
 */
export function spokenAnswer(run: { summary?: string | null; tainted?: boolean | null } | null | undefined): string | null {
  if (!run?.summary) return null;
  return run.tainted ? TASK_COPY.answerUntrusted : run.summary;
}

/**
 * What a scene's caption says aloud: the card's words for it (a card's headline, never its ids or ISO dates), and
 * nothing once the task is over, so a scene still playing never cuts off or talks over the answer being said.
 */
export function spokenCaption(caption: string, over: boolean): string | null {
  if (over) return null;
  const words = humanLine(caption).trim();
  return words || null;
}

/** Whether a continuation plays on its own: the card is open, the page visible, nothing of the person's in the way, and they have been still. */
export function watching(s: { cardOpen: boolean; visible: boolean; mayShow: boolean; idleMs: number }): boolean {
  return s.cardOpen && s.visible && s.mayShow && s.idleMs >= WATCH_IDLE_MS;
}

/** A person's own input outside the task card: the presenter hands them the screen (pure modifier keys do not count). */
export function isTakeOver(e: { type: string; inCard: boolean; key?: string }): boolean {
  if (e.inCard) return false;
  if (e.type === "keydown") return !!e.key && !["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn"].includes(e.key);
  return e.type === "pointerdown" || e.type === "wheel" || e.type === "touchstart";
}

/**
 * What holds a scene's dwell while the person is on the task card: a pointer they moved over it, or a control they
 * reached from the keyboard (counted once they have touched the page). Pressing a control on the card (Resume, Skip,
 * Show me what happened), by pointer or by key, lets go: the press asked the presentation to go on, and the control
 * keeps focus and the pointer rests on it after the press. It holds again only on the next pointer move over the card
 * or the next focus the person moves (Tab).
 */
export interface CardHold { pointer: boolean; focus: boolean }
export const NO_HOLD: CardHold = Object.freeze({ pointer: false, focus: false });
export type CardHoldEvent =
  | { type: "pointermove"; trusted: boolean; touch: boolean }
  | { type: "pointerleave" }
  | { type: "focus"; control: boolean; visible: boolean }
  | { type: "blur" }
  | { type: "activate" };
export function holdOn(h: CardHold, e: CardHoldEvent): CardHold {
  switch (e.type) {
    case "pointermove": return e.trusted && !e.touch ? { ...h, pointer: true } : h;
    case "pointerleave": return { ...h, pointer: false };
    case "focus": return { ...h, focus: e.control && e.visible };
    case "blur": return { ...h, focus: false };
    case "activate": return { ...NO_HOLD };
  }
}
export const cardHeld = (h: CardHold, touched: boolean): boolean => h.pointer || (h.focus && touched);

/** Whether a scene may move the page: not while quiet, taken over, or paused. */
export const movesPage = (s: { quiet: boolean; tookOver: boolean }): boolean => !s.quiet && !s.tookOver;

/** "Watch quietly", remembered for this viewer (storage may be unavailable: then it is off). */
export const QUIET_KEY = "weft.assist.task.quiet.v1";
export function readQuiet(store: () => Storage | null): boolean {
  try { return store()?.getItem(QUIET_KEY) === "1"; } catch { return false; }
}
export function writeQuiet(store: () => Storage | null, on: boolean): void {
  try { if (on) store()?.setItem(QUIET_KEY, "1"); else store()?.removeItem(QUIET_KEY); } catch { /* storage blocked */ }
}
