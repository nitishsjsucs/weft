// Live transcription's end of turn and live words, the pure parts (the conversation spec 5; measured in the S0 spike):
// one Silero VAD probability per 32 ms frame in, segment and turn events out; LocalAgreement-2 over successive passes
// of the open segment, so words two passes agree on are committed (drawn solid) and the rest is a tentative tail
// (drawn in gray and revised in place). No DOM, no models: vitest drives it with synthetic VAD frames.

export const FRAME = 512;           // samples at 16 kHz
export const FRAME_MS = 32;
export const TURN = {
  startP: 0.5, startFrames: 2,      // speech starts at p > 0.5 for 2 frames
  keepP: 0.35,                      // and continues while p >= 0.35
  segmentPauseMs: 400,              // a pause this long commits the open segment
  minSpeechMs: 250,                 // a turn needs this much speech
  endSilenceMs: 900,                // then this much silence ends it
  continuerSilenceMs: 1500,         // held this long after a trailing continuer word ("and", "so")
  prerollFrames: 8,                 // 256 ms of audio kept before the detected onset
  postrollFrames: 4,                // 128 ms kept after the last voiced frame
  noSpeechMs: 6000,                 // nothing heard this long: no speech
  maxSegmentMs: 8000,               // an open segment this long is cut at its quietest frame (spike: long speech)
} as const;
/** Words a sentence goes on after: a turn whose last word is one of these waits 1.5 s instead of 0.9 s. */
export const CONTINUERS: ReadonlySet<string> = new Set(["and", "but", "so", "or", "because", "the", "a", "to", "of", "um", "uh", "like"]);

/** The last word of `text`, lowercased, punctuation stripped ("" for none). */
export function lastWordOf(text: string | null | undefined): string {
  const w = String(text ?? "").trim().split(/\s+/).at(-1) ?? "";
  return w.toLowerCase().replace(/[^\p{L}']/gu, "");
}
/** Whether a turn whose words so far are `text` ends on a continuer, so the end of turn waits longer. */
export const endsOnContinuer = (text: string | null | undefined): boolean => CONTINUERS.has(lastWordOf(text));

export type TurnEvent =
  | { type: "onset"; frame: number }
  | { type: "segment-open"; segment: number; from: number }
  | { type: "segment-commit"; segment: number; from: number; to: number }
  | { type: "turn-end"; from: number; to: number; reason: "silence" | "asked" | "cap" | "quiet" }
  | { type: "no-speech" };

export interface TurnOptions {
  /** The words heard so far (for the continuer hold). */
  lastWord?: () => string | undefined;
  /** An open segment this many frames long is cut at its quietest frame in the last 3 s (never the last 0.5 s). */
  maxSegmentFrames?: number;
  /** Nothing heard this long ends the turn as no speech (Infinity: never, for a window that waits on its own clock). */
  noSpeechMs?: number;
  /** A turn this many frames long from its onset ends there (VOICE_IN_MAX_SECONDS). */
  maxTurnFrames?: number;
  /**
   * False: a pause never ends the turn (agent mode's hands-free listening and push-to-talk, where the person sends).
   * The turn then ends when asked (end()), at the cap, or after `quietStopMs` of silence.
   */
  pauseEnds?: boolean;
  /** With pauseEnds false, this much silence after speech ends the turn (reason "quiet"); Infinity: never. */
  quietStopMs?: number;
}

/** Feed one probability per frame; returns what happened at that frame. */
export class TurnTracker {
  private above = 0;
  private speaking = false;
  private segOpen = false;
  private segment = -1;
  private segFrom = 0;
  private lastVoiced = -1;
  private turnFrom = -1;
  private voicedFrames = 0;
  private silent = 0;
  ended = false;
  frame = -1;
  private probs: number[] = [];
  private readonly lastWord: () => string | undefined;
  private readonly maxSegmentFrames: number;
  private readonly noSpeechMs: number;
  private readonly maxTurnFrames: number;
  private readonly pauseEnds: boolean;
  private readonly quietStopMs: number;

  constructor(o: TurnOptions = {}) {
    this.lastWord = o.lastWord ?? (() => undefined);
    this.maxSegmentFrames = o.maxSegmentFrames ?? Infinity;
    this.noSpeechMs = o.noSpeechMs ?? TURN.noSpeechMs;
    this.maxTurnFrames = o.maxTurnFrames ?? Infinity;
    this.pauseEnds = o.pauseEnds ?? true;
    this.quietStopMs = o.quietStopMs ?? Infinity;
  }

  /** Whether speech has started in this turn. */
  get heard(): boolean { return this.turnFrom >= 0; }

  push(p: number): TurnEvent[] {
    const ev: TurnEvent[] = [];
    if (this.ended) return ev;
    const f = ++this.frame;
    this.probs[f] = p;
    if (!this.speaking) {
      this.above = p > TURN.startP ? this.above + 1 : 0;
      if (this.above >= TURN.startFrames) {
        this.speaking = true;
        const onset = f - TURN.startFrames + 1;
        if (this.turnFrom < 0) { this.turnFrom = Math.max(0, onset - TURN.prerollFrames); ev.push({ type: "onset", frame: onset }); }
        if (!this.segOpen) {
          this.segOpen = true; this.segment++;
          this.segFrom = Math.max(this.lastVoiced + 1, onset - TURN.prerollFrames, 0);
          ev.push({ type: "segment-open", segment: this.segment, from: this.segFrom });
        }
        this.lastVoiced = f; this.voicedFrames += this.above; this.silent = 0;
      } else if (this.turnFrom >= 0) this.silent++;
    } else if (p >= TURN.keepP) {
      this.lastVoiced = f; this.voicedFrames++; this.silent = 0;
    } else {
      this.speaking = false; this.above = 0; this.silent = 1;
    }
    if (this.turnFrom < 0) {
      if ((f + 1) * FRAME_MS >= this.noSpeechMs) { this.ended = true; ev.push({ type: "no-speech" }); }
      return ev;
    }
    const silentMs = this.silent * FRAME_MS;
    if (this.segOpen && !this.speaking && silentMs >= TURN.segmentPauseMs) {
      this.segOpen = false;
      ev.push({ type: "segment-commit", segment: this.segment, from: this.segFrom, to: this.lastVoiced + TURN.postrollFrames });
    }
    if (this.segOpen && this.speaking && f - this.segFrom + 1 >= this.maxSegmentFrames) {
      let cut = f - 16, best = Infinity;
      for (let i = Math.max(this.segFrom + 16, f - 94); i <= f - 16; i++) if (this.probs[i]! < best) { best = this.probs[i]!; cut = i; }
      ev.push({ type: "segment-commit", segment: this.segment, from: this.segFrom, to: cut });
      this.segment++; this.segFrom = cut + 1;
      ev.push({ type: "segment-open", segment: this.segment, from: this.segFrom });
    }
    if (f - this.turnFrom + 1 >= this.maxTurnFrames) { ev.push(...this.close("cap", f)); return ev; }
    if (!this.pauseEnds) {
      // Pauses to think never end the turn; a long quiet stops it (the words are kept, never sent by this).
      if (!this.speaking && silentMs >= this.quietStopMs) ev.push(...this.close("quiet", this.lastVoiced + TURN.postrollFrames));
      return ev;
    }
    const hold = CONTINUERS.has((this.lastWord() ?? "").toLowerCase()) ? TURN.continuerSilenceMs : TURN.endSilenceMs;
    if (!this.speaking && this.voicedFrames * FRAME_MS >= TURN.minSpeechMs && silentMs >= hold) ev.push(...this.close("silence", this.lastVoiced + TURN.postrollFrames));
    return ev;
  }

  /**
   * Ends the turn now (Enter, Send now, a single right-click): the open segment commits and the turn ends at the
   * last frame heard, or as no speech when nothing was.
   */
  end(): TurnEvent[] {
    if (this.ended) return [];
    if (this.turnFrom < 0) { this.ended = true; return [{ type: "no-speech" }]; }
    return this.close("asked", Math.max(this.frame, this.lastVoiced));
  }

  private close(reason: "silence" | "asked" | "cap" | "quiet", to: number): TurnEvent[] {
    const ev: TurnEvent[] = [];
    if (this.segOpen) { this.segOpen = false; ev.push({ type: "segment-commit", segment: this.segment, from: this.segFrom, to }); }
    this.ended = true;
    ev.push({ type: "turn-end", from: this.turnFrom, to, reason });
    return ev;
  }

  get open(): { segment: number; from: number } | null { return this.segOpen ? { segment: this.segment, from: this.segFrom } : null; }
}

/** Words for agreement: lowercase, punctuation stripped. */
const key = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");

/** LocalAgreement-2: words two consecutive passes agree on are committed and never revised; the rest is tentative. */
export class LocalAgreement {
  committed: string[] = [];
  private prev: string[] = [];
  update(text: string): { committed: string[]; tentative: string[] } {
    const cur = text.split(/\s+/).filter(Boolean);
    let n = 0;
    while (n < cur.length && n < this.prev.length && key(cur[n]!) === key(this.prev[n]!)) n++;
    // Only new words join: a committed word is never redrawn, not even in another case.
    if (n > this.committed.length) this.committed = [...this.committed, ...cur.slice(this.committed.length, n)];
    this.prev = cur;
    return { committed: this.committed, tentative: cur.slice(this.committed.length) };
  }
}

/** The live words a listener shows: earlier segments' texts and the open segment's committed words, then its tentative tail. */
export function liveWords(segments: readonly (string | undefined)[], open: { committed: readonly string[]; tentative: readonly string[] } | null): { committed: string; tentative: string } {
  const committed = [...segments.filter((s): s is string => !!s && !!s.trim()), ...(open?.committed.length ? [open.committed.join(" ")] : [])].join(" ").replace(/\s+/g, " ").trim();
  return { committed, tentative: (open?.tentative ?? []).join(" ").trim() };
}

/** The whole live text, committed words then the tentative tail, as a field shows it. */
export const liveText = (w: { committed: string; tentative: string }): string => [w.committed, w.tentative].filter(Boolean).join(" ");
