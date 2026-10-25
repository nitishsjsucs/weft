"use client";
// The narrated task's presenter (contracts ext/present.ts; the pure parts are presenter-core.ts). It plays a task run's
// scenes on the page while the run works: each scene opens its checked route (the router, or the page's own view keys
// in place: effects.ts goTo), waits for its ring targets the way the tour does, scrolls the first into view (above the
// phone's sheet) and rings them, while the task card shows the scene's code caption and, under it, the grounded
// narration line. Then it holds for the scene's dwell (paused while the person hovers or focuses the card, or pressed
// Pause). When the segment ends waiting, the Inbox finale plays: the round's cards ringed, one beat per card pointing
// at where the person decides, then what finishes the task. The run never waits for any of this.
//
// It only moves and rings. It has no way to press anything: no click, no key, no input event; a ring target that is
// a control changing data (MUTATING_MARK, or a button whose words read as one) is never ringed. Every move first asks
// whether it may (mayShowNow from where the last scene left the page); the person's own input hands them the screen,
// and from then on scenes are caption lines until they press Resume.
import type { Proposal, RunStepRow } from "@weft/contracts";
import { readsMutating } from "../../../../../packages/contracts/src/ext/assist";
import { dwellFor, type Scene, type SceneRing, type TaskFinale } from "../../../../../packages/contracts/src/ext/present";
import { sleep, waitForAny } from "../tour/dom";
import { TASK_COPY } from "./copy";
import { actionable, kindOf, labelOf, MUTATING_MARK, OWN } from "./dom";
import { bringIntoView, goTo } from "./effects";
import {
  acceptScenes, condenseReplay, emptyQueue, finaleBeats, finaleKey, lastSegment, movesPage, narrationFor, RING_WAIT_MS, ringSelectors, runOfKey, sceneDwell, skipScenes, takeScene,
  type FinaleBeat, type QueuedScene, type SceneQueue,
} from "./presenter-core";

/** What the task card shows, and what the page has ringed, at this moment. */
export interface PresenterView {
  scene: QueuedScene | null;
  narration: string | null;
  /** No scene waiting while the run works: the last scene holds with "Working out what to check next". */
  holding: boolean;
  beat: FinaleBeat | null;
  /** The finale could not move the page (the person has the screen): it waits as a chip. */
  finaleChip: number | null;
  /** The finale's last beat is up. */
  finaleDone: boolean;
  /** Earlier captions, oldest first (the latest few). */
  lines: string[];
  /** Every caption line so far, counting the ones `lines` no longer holds (the card keys its rows by it). */
  lineCount: number;
  rings: HTMLElement[];
  point: { el: HTMLElement; label: string } | null;
  paused: boolean;
  tookOver: boolean;
  quiet: boolean;
  replaying: boolean;
  /** Scenes played so far in this card (the first one offers Watch quietly under reduced motion). */
  played: number;
}

export const IDLE_VIEW: PresenterView = {
  scene: null, narration: null, holding: false, beat: null, finaleChip: null, finaleDone: false, lines: [], lineCount: 0, rings: [], point: null,
  paused: false, tookOver: false, quiet: false, replaying: false, played: 0,
};

export interface PresenterEnv {
  /** The path and query now. */
  here(): string;
  push(href: string): void;
  /** Room the phone's sheet takes (0 elsewhere). */
  sheetRoom(): number;
  /** Whether the page may move now, given where the last scene left it (surface-core.ts mayShowNow). */
  mayShow(home: string): boolean;
  /** A route the presenter itself is opening: a change to it is not the person's. */
  expectRoute(route: string | null): void;
  /** Where the page was left after a move (the assistant's closing show compares against it). */
  left(): void;
  /** The pointer is over the card, or the person focused one of its controls: the dwell does not run. */
  hovered(): boolean;
  /** Whether a continuation may play on its own now (presenter-core.ts watching). */
  watchingNow(): boolean;
  onView(v: PresenterView): void;
}

const LINES_MAX = 5;

/** The element for one group of selectors: the first match that is visible and not covered, outside the assistant's own surfaces. */
function pick(selectors: readonly string[]): HTMLElement | null {
  for (const sel of selectors) {
    let nodes: NodeListOf<HTMLElement>;
    try { nodes = document.querySelectorAll<HTMLElement>(sel); } catch { continue; }
    for (const n of nodes) if (!n.closest(OWN) && actionable(n)) return n;
  }
  return null;
}

/**
 * Never rung: anything the page marks as changing data, and a control (a button, a menu item, a field) whose own
 * words or test id read as a change. A row or a card that holds such a control is still rung (it is not pressed).
 */
export function ringRefused(el: HTMLElement): boolean {
  if (el.closest(MUTATING_MARK)) return true;
  const k = kindOf(el);
  if (k !== "button" && k !== "menuitem" && k !== "field") return false;
  return readsMutating(labelOf(el).label) || readsMutating(el.dataset.testid ?? null);
}

/** A scene's ring targets on the page now: waits for the first (up to RING_WAIT_MS), scrolls it into view, then all that show. */
export async function findRings(ring: SceneRing | null, signal: AbortSignal, room: number): Promise<HTMLElement[]> {
  const groups = ringSelectors(ring);
  if (!groups.length) return [];
  const hit = await waitForAny([...groups[0]!], RING_WAIT_MS, signal);
  if (!hit || signal.aborted) return [];
  const first = pick(groups[0]!) ?? hit.el;
  if (!ringRefused(first)) await bringIntoView(first, room);
  if (signal.aborted) return [];
  const out: HTMLElement[] = [];
  for (const g of groups) {
    const el = pick(g);
    if (el && !ringRefused(el) && !out.includes(el)) out.push(el);
  }
  return out;
}

export class TaskPresenter {
  private q: SceneQueue = emptyQueue();
  private replayQ: Scene[] = [];
  private v: PresenterView = { ...IDLE_VIEW };
  private steps: readonly RunStepRow[] = [];
  private tainted = false;
  private working = false;
  private finale: TaskFinale | null = null;
  private lastFinale: TaskFinale | null = null;
  private proposals: readonly Pick<Proposal, "id" | "expiresAt">[] = [];
  private played = new Set<string>();
  /** Finales whose round is over (the task went on, or ended): never played, even if a stale watch still holds one. */
  private over = new Set<string>();
  private narrated = new Set<number>();
  private home: string;
  private segment = -1;
  private afterFinale = false;
  /** Where the page was when "Show me what happened" started (a task with no finale waiting goes back there). */
  private replayFrom: string | null = null;
  private pumping = false;
  private wake: (() => void) | null = null;
  private skipCtrl = new AbortController();
  private readonly ctrl = new AbortController();

  constructor(private readonly env: PresenterEnv, opts: { quiet?: boolean; home?: string } = {}) {
    this.v.quiet = !!opts.quiet;
    this.home = opts.home ?? env.here();
  }

  get view(): PresenterView { return this.v; }
  private get signal(): AbortSignal { return this.ctrl.signal; }
  private set(patch: Partial<PresenterView>) {
    this.v = { ...this.v, ...patch };
    if (!this.signal.aborted) this.env.onView(this.v);
  }
  private poke() { const w = this.wake; this.wake = null; w?.(); }
  /** Waits for something new (a scene, the finale, Resume); dispose wakes it too. */
  private idle(): Promise<void> {
    return this.signal.aborted ? Promise.resolve() : new Promise((resolve) => { this.wake = resolve; });
  }
  private line(caption: string) {
    const lines = [...this.v.lines, caption].slice(-LINES_MAX);
    this.set({ lines, lineCount: this.v.lineCount + 1 });
  }

  /**
   * The run as the watch has it now: its scenes (accepted once each, in step order), its steps (for narration), whether
   * it is tainted and still working, and its finale while it waits. `seen`: scenes already shown before this card
   * opened (a reopened card plays only what is new). The watch's finale replaces the queued one, null included: once
   * the run works again (the person decided, or pressed Continue now) or the finale is gone, that round is over, and
   * its finale, its chip and its finish beat go with it.
   */
  feed(input: { scenes: readonly Scene[]; steps: readonly RunStepRow[]; tainted: boolean; working: boolean; finale: TaskFinale | null; proposals?: readonly Pick<Proposal, "id" | "expiresAt">[] }): void {
    if (this.signal.aborted) return;
    this.steps = input.steps;
    this.tainted = input.tainted;
    this.working = input.working;
    this.proposals = input.proposals ?? this.proposals;
    // A finale the watch still holds while the run works is the round before's (the trace has not been read again).
    const k = input.finale ? finaleKey(input.finale) : null;
    if (input.working && k) this.over.add(k);
    if (input.working || !k || (this.lastFinale && k !== finaleKey(this.lastFinale))) this.roundOver(k);
    this.finale = k && !this.played.has(k) && !this.over.has(k) ? input.finale : null;
    // The same round's finale with fewer cards (the person decided some while the others wait): what the card, the
    // chip and the replay's end say follows it, not the count the finale played with.
    if (input.finale && this.lastFinale && k === finaleKey(this.lastFinale) && input.finale.proposalIds.join(",") !== this.lastFinale.proposalIds.join(",")) this.recount(input.finale);
    const before = this.q.queue.length;
    this.q = acceptScenes(this.q, input.scenes);
    if (this.q.queue.length !== before || this.finale || !this.working) this.poke();
    if (!this.pumping) void this.pump();
    else if (!this.v.scene && !this.v.beat) this.set({ holding: this.working && !this.q.queue.length });
  }

  /** Marks every scene so far as shown (a card reopened from the pill shows what is new; the rest is the replay's). */
  seen(scenes: readonly Scene[]): void {
    // Only the step marks: a scene that never played moved no page, so it counts against no segment's moves, and the
    // segment it reached is where the card is now (a replay of it is not a continuation).
    const lastN = { ...this.q.lastN };
    for (const s of scenes) { const run = runOfKey(s.key); if (run && s.n > (lastN[run] ?? -1)) lastN[run] = s.n; }
    this.q = { ...this.q, queue: [], lastN };
    if (scenes.length) this.segment = Math.max(this.segment, lastSegment(scenes));
  }

  /**
   * The round the last finale belonged to is over: its chip, its finish beat and its replay are gone. `next`: the
   * finale the watch has now (a later round's), which stays playable.
   */
  private roundOver(next: string | null = null): void {
    if (this.finale && finaleKey(this.finale) !== next) this.over.add(finaleKey(this.finale));
    this.finale = null;
    const f = this.lastFinale;
    if (!f) return;
    this.over.add(finaleKey(f));
    this.lastFinale = null;
    this.set({ finaleChip: null, finaleDone: false, ...(this.v.beat ? { beat: null, rings: [], point: null } : {}) });
  }

  /** The played round's finale as it is now: its finish beat and chip count rebuilt from it. */
  private recount(f: TaskFinale): void {
    const finish = finaleBeats(f, this.proposals, { tainted: this.tainted }).at(-1) ?? null;
    if (!finish) { this.roundOver(); return; }
    this.lastFinale = f;
    const patch: Partial<PresenterView> = {};
    if (this.v.finaleChip !== null) patch.finaleChip = f.proposalIds.length;
    if (this.v.beat?.kind === "finish") patch.beat = finish;
    if (Object.keys(patch).length) this.set(patch);
  }

  pause(): void { this.set({ paused: true }); }
  resume(): void {
    this.home = this.env.here();
    // A finale the take-over left as a chip plays now, from where the person is (as the chip's Show me does).
    const chipped = this.v.finaleChip !== null && this.lastFinale !== null;
    if (chipped) this.finale = this.lastFinale;
    this.set({ paused: false, tookOver: false, finaleChip: null, ...(chipped ? { finaleDone: false } : {}) });
    this.poke();
    if (chipped && !this.pumping) void this.pump();
  }
  /**
   * Continue now: the task goes on at the person's word, from where they are. The finale is not played again (a chip
   * it left is dropped with its round), and the next segment's scenes play without waiting for the person to be still.
   */
  continued(): void {
    this.home = this.env.here();
    this.roundOver();
    this.afterFinale = false;
    this.set({ paused: false, tookOver: false, finaleChip: null, finaleDone: false });
    this.poke();
  }
  /** The person's own input: from now on nothing moves until Resume; lines keep coming. */
  takeOver(): void {
    if (this.v.tookOver) return;
    this.set({ tookOver: true, rings: [], point: null });
    this.env.expectRoute(null);
  }
  setQuiet(on: boolean): void {
    this.set({ quiet: on, ...(on ? { rings: [], point: null } : {}) });
    if (!on) this.home = this.env.here();
  }
  /** Skip: to the latest scene, or once the segment ended, to the finale. */
  skip(): void {
    const { q, skipped } = skipScenes(this.q, !this.working);
    this.q = q;
    for (const s of skipped) this.line(s.caption);
    this.skipCtrl.abort();
    this.poke();
  }
  /** The finale chip's Show me: the finale plays, moving the page. */
  showFinale(): void {
    this.home = this.env.here();
    this.set({ tookOver: false, paused: false, finaleChip: null, finaleDone: false });
    if (this.lastFinale) this.finale = this.lastFinale;
    this.poke();
    if (!this.pumping) void this.pump();
  }
  /** "Show me what happened": a segment's scenes again, one per route, then back to where the task is. */
  replay(scenes: readonly Scene[], segment: number): void {
    this.replayQ = condenseReplay(scenes, segment);
    if (!this.replayQ.length) return;
    this.home = this.env.here();
    this.replayFrom = this.home;
    this.set({ tookOver: false, paused: false, replaying: true });
    this.poke();
    if (!this.pumping) void this.pump();
  }
  dispose(): void {
    this.ctrl.abort();
    this.skipCtrl.abort();
    this.poke();
    this.env.expectRoute(null);
  }

  /** Holds `ms` of dwell: not while paused or hovered; Skip or the end of the presenter cuts it short. */
  private async dwell(ms: number): Promise<void> {
    this.skipCtrl = new AbortController();
    const skip = this.skipCtrl.signal;
    let left = ms;
    while (left > 0 && !skip.aborted && !this.signal.aborted) {
      await sleep(100, this.signal);
      if (!this.v.paused && !this.env.hovered()) left -= 100;
    }
  }

  private moving(): boolean { return movesPage({ quiet: this.v.quiet, tookOver: this.v.tookOver }) && !document.hidden; }

  /** Opens a route when the page may move; false when it may not (the person moved on: they get the screen). */
  private async open(route: string): Promise<boolean> {
    if (!this.env.mayShow(this.home)) { this.takeOver(); return false; }
    this.env.expectRoute(route);
    const ok = await goTo(route, { here: this.env.here, push: this.env.push, signal: this.signal });
    this.home = this.env.here();
    this.env.left();
    return ok && !this.signal.aborted;
  }

  private async playScene(s: QueuedScene, replay = false): Promise<void> {
    // A replay shows captions only: a condensed scene's caption is a later step's, so no batch's line fits under it.
    const n = replay ? null : narrationFor(s, this.steps, this.tainted, this.narrated);
    if (n) this.narrated.add(n.ref);
    const narration = n?.text ?? null;
    const waiting = this.q.queue.length;
    // A continuation after the finale plays on its own only once the person has been still on the page where they decided.
    // A replay the person asked for plays at once.
    if (this.afterFinale && !replay && s.segment > this.segment) {
      this.afterFinale = false;
      const until = Date.now() + 10_000;
      while (!this.signal.aborted && !this.env.watchingNow() && Date.now() < until) await sleep(250, this.signal);
      if (this.env.watchingNow()) { this.home = this.env.here(); this.set({ tookOver: false }); }
      else this.takeOver();
    }
    // A later segment's first scene: the round before is over, whatever the watch said (its chip and finish go).
    if (!replay && s.segment > this.segment && this.lastFinale) this.roundOver();
    this.segment = Math.max(this.segment, s.segment);
    this.set({ scene: s, narration, holding: false, beat: null, point: null, rings: [], played: this.v.played + 1 });
    if (s.route && this.moving() && !this.v.paused) {
      const ok = await this.open(s.route);
      if (ok && this.moving()) {
        const rings = await findRings(s.ring, this.signal, this.env.sheetRoom());
        if (!this.signal.aborted && this.moving()) this.set({ rings });
      }
    }
    await this.dwell(sceneDwell(s, narration, waiting));
    if (!this.signal.aborted) this.line(s.caption);
  }

  private async playFinale(f: TaskFinale): Promise<void> {
    this.played.add(finaleKey(f));
    this.lastFinale = f;
    this.afterFinale = true;
    const beats = finaleBeats(f, this.proposals, { tainted: this.tainted });
    if (!beats.length) return;
    // Over before it played a beat (the task went on): nothing of it shows. The same round recounted (recount) is not.
    const key = finaleKey(f);
    const gone = () => !this.lastFinale || finaleKey(this.lastFinale) !== key;
    // The round's finale as it is now (a card decided meanwhile leaves the count it ends with).
    const now = () => this.lastFinale ?? f;
    const finish = () => finaleBeats(now(), this.proposals, { tainted: this.tainted }).at(-1) ?? beats.at(-1)!;
    if (!this.moving() || this.v.paused || !this.env.mayShow(this.home)) {
      // The person has the screen: the finale waits as a chip, its last words on the card.
      this.set({ scene: null, narration: null, holding: false, beat: finish(), finaleChip: now().proposalIds.length, finaleDone: true, rings: [], point: null });
      return;
    }
    for (const b of beats) {
      if (this.signal.aborted || gone()) return;
      if (b.kind === "finish") { this.set({ beat: finish(), finaleDone: true, point: null }); return; }
      if (!this.moving()) { this.set({ beat: finish(), finaleChip: now().proposalIds.length, finaleDone: true, rings: [], point: null }); return; }
      if (b.kind === "open") {
        // A new finale starts fresh: nothing of an earlier round's chip or finish carries into it.
        this.set({ scene: null, narration: null, holding: false, beat: b, finaleChip: null, finaleDone: false, rings: [], point: null });
        // The Inbox rings this round's cards itself (?proposals=).
        await this.open(b.route);
        await this.dwell(dwellFor(TASK_COPY.openInbox));
        continue;
      }
      const card = this.moving() ? await findRings({ entityIds: [b.id] }, this.signal, this.env.sheetRoom()) : [];
      if (gone()) return;
      const el = card[0] ?? null;
      const decide = el?.querySelector<HTMLElement>("[data-decide-area]") ?? null;
      this.set({ beat: b, rings: el ? [el] : [], point: decide && actionable(decide) ? { el: decide, label: "You decide here" } : null });
      await this.dwell(dwellFor([b.facts.headline, b.line ?? "", b.note ?? ""].join(" ")));
    }
  }

  /**
   * The replay's end: back to where the task is. A task waiting on this round's cards returns to its Inbox finale
   * (the page, when it may move, and the finish beat on the card); any other goes back to where the replay started.
   */
  private async afterReplay(): Promise<void> {
    const f = this.lastFinale;
    const from = this.replayFrom;
    this.replayFrom = null;
    const finish = f ? finaleBeats(f, this.proposals, { tainted: this.tainted }).at(-1) ?? null : null;
    const route = f && finish ? f.route : from;
    if (route && this.moving() && !this.v.paused && route !== this.env.here()) await this.open(route);
    if (this.signal.aborted) return;
    this.set({ replaying: false, ...(finish ? { scene: null, narration: null, beat: finish, finaleDone: true, rings: [], point: null } : {}) });
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (!this.signal.aborted) {
        if (this.v.paused) { await this.idle(); continue; }
        const replay = this.replayQ.shift();
        if (replay) {
          await this.playScene({ ...replay }, true);
          if (!this.replayQ.length) await this.afterReplay();
          continue;
        }
        const { scene, skipped, q } = takeScene(this.q);
        this.q = q;
        for (const s of skipped) this.line(s.caption);
        if (scene) { await this.playScene(scene); continue; }
        const f = this.finale;
        if (f && !this.working) {
          this.finale = null;
          await this.playFinale(f);
          continue;
        }
        this.set({ holding: this.working });
        await this.idle();
      }
    } finally {
      this.pumping = false;
    }
  }
}
