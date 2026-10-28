// Stand-ins for the browser's voice in, shared by the golden paths and the screenshots: live captions with a stubbed
// recognizer in place of the Moonshine worker, so no model is ever downloaded in a test.
import type { Page } from "@playwright/test";

/**
 * Live captions with a stubbed recognizer: Cache Storage says the first model is cached (or, `fresh`, that it is
 * not, so the stub reports a download), the live captions worker is a stand-in that answers each turn from
 * `window.__asrQueue` (live words in three passes, committed then tentative, then the final text when the turn ends;
 * a listener with its own clock hears silence; in agent mode's push-to-talk and hands-free, where a pause never ends
 * the turn, the final text comes only when the page ends it), and the microphone is a quiet tone whose tracks the page
 * can check. The capture worklet is the real one.
 */
export async function stubbedCaptions(page: Page, utterances: string[], opts: { fresh?: boolean; finalAfterMs?: number } = {}): Promise<void> {
  await page.addInitScript(({ queue, fresh, finalAfter }: { queue: string[]; fresh: boolean; finalAfter: number }) => {
    const w = window as unknown as Record<string, unknown>;
    w.__asrQueue = [...queue];
    w.__asrBegins = 0;
    w.__tracks = [];
    // No browser speech service: live captions are the only live words here.
    delete w.SpeechRecognition;
    delete w.webkitSpeechRecognition;
    const open = caches.open.bind(caches);
    caches.open = (async (name: string) => (name === "weft-asr-v1"
      ? { match: async () => (fresh ? undefined : new Response("cached")), put: async () => undefined, keys: async () => [], delete: async () => true }
      : open(name))) as typeof caches.open;
    navigator.mediaDevices.getUserMedia = async () => {
      const ctx = new AudioContext();
      const tone = ctx.createOscillator(), gain = ctx.createGain(), out = ctx.createMediaStreamDestination();
      gain.gain.value = 0.05;
      tone.connect(gain).connect(out);
      tone.start();
      (w.__tracks as MediaStreamTrack[]).push(...out.stream.getTracks());
      return out.stream;
    };
    type Msg = { type: string; id?: string; opts?: { noSpeechMs: number | null; pauseEnds?: boolean } };
    class StubAsr {
      onmessage: ((e: { data: unknown }) => void) | null = null;
      onerror: ((e: unknown) => void) | null = null;
      private turns = new Map<string, { timers: ReturnType<typeof setTimeout>[]; text: string; ended: boolean }>();
      private emit(data: unknown) { this.onmessage?.({ data }); }
      postMessage(m: Msg) {
        if (m.type === "init") {
          if (fresh) [0, 35, 70, 100].forEach((p, i) => setTimeout(() => this.emit({ type: "progress", loaded: p * 572_000, total: 57_200_000 }), 150 + i * 400));
          setTimeout(() => this.emit({ type: "ready", model: "tiny", ep: "wasm", probeMs: 90 }), fresh ? 1_900 : 50);
          return;
        }
        const id = m.id!;
        if (m.type === "begin") {
          w.__asrBegins = (w.__asrBegins as number) + 1;
          // A listener with its own clock (the "stop" ear while a spoken question works, the follow-up window) hears silence.
          const sends = m.opts?.pauseEnds === false;
          const text = m.opts?.noSpeechMs === null && !sends ? "" : (w.__asrQueue as string[]).shift() ?? "";
          const t = { timers: [] as ReturnType<typeof setTimeout>[], text, ended: false };
          this.turns.set(id, t);
          if (!text) return;
          const words = text.split(" ");
          const at = (ms: number, f: () => void) => t.timers.push(setTimeout(() => { if (!t.ended) f(); }, ms));
          const pass = (committed: number, tentative: number) => ({ type: "words", id, committed: words.slice(0, committed).join(" "), tentative: words.slice(committed, committed + tentative).join(" ") });
          at(150, () => { this.emit({ type: "onset", id }); this.emit({ type: "level", id, level: 0.5 }); });
          at(300, () => this.emit(pass(0, 2)));
          at(700, () => this.emit(pass(2, 2)));
          // Held a while with a tentative tail, so the page can be read in that state.
          at(1_100, () => this.emit(pass(Math.max(1, words.length - 1), 1)));
          if (!sends) at(finalAfter, () => { t.ended = true; this.emit({ type: "final", id, text }); });
          return;
        }
        const t = this.turns.get(id);
        if (!t) return;
        t.timers.forEach(clearTimeout);
        if (m.type === "end" && !t.ended) { t.ended = true; this.emit(t.text ? { type: "final", id, text: t.text } : { type: "no-speech", id }); }
        if (m.type === "cancel") t.ended = true;
      }
      terminate() { for (const t of this.turns.values()) t.timers.forEach(clearTimeout); }
      addEventListener() { /* the page sets onmessage */ }
      removeEventListener() { /* nothing to remove */ }
    }
    const Real = window.Worker;
    w.Worker = function Worker(this: unknown, url: string | URL, o?: WorkerOptions) {
      return o?.name === "weft-asr" ? new StubAsr() : new Real(url, o);
    };
  }, { queue: utterances, fresh: !!opts.fresh, finalAfter: opts.finalAfterMs ?? 3_200 });
}

/**
 * The browser's speech recognition, stood in (agent mode's push-to-talk and hands-free, UI revamp feature 1): it
 * hears `window.__assistHeard` and keeps listening until the page stops it, so a pause never ends the turn. Live
 * captions stay off (no AudioWorklet), so voice in is this stand-in and no model is downloaded.
 */
export async function fakeSpeech(page: Page, heard: string): Promise<void> {
  await page.addInitScript((words: string) => {
    const w = window as unknown as Record<string, unknown>;
    w.__assistHeard = words;
    class FakeRecognition {
      lang = "en-US"; interimResults = true; continuous = false; maxAlternatives = 1;
      onresult: ((e: unknown) => void) | null = null;
      onerror: ((e: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      private live = true;
      start() {
        const text = String(w.__assistHeard ?? "");
        const result = (t: string, isFinal: boolean) => Object.assign([{ transcript: t }], { isFinal });
        setTimeout(() => { if (this.live) this.onresult?.({ resultIndex: 0, results: [result(text, true)] }); }, 200);
      }
      stop() { if (this.live) { this.live = false; this.onend?.(); } }
      abort() { this.live = false; }
    }
    w.SpeechRecognition = FakeRecognition;
    w.webkitSpeechRecognition = FakeRecognition;
    delete w.AudioWorkletNode;
  }, heard);
}

/**
 * The browser's speech synthesis, stood in (voice out's last engine): one local English voice, every utterance's words
 * kept in `window.__spoken`, each one heard for `holdMs` (or until the page cancels it, counted in
 * `window.__speechCancels`). No WebGPU adapter, so the in-browser voice model is never downloaded. `noVoice`: the
 * device has no voice at all, so no engine can speak (spoken answers are not available in this browser).
 */
export async function fakeVoiceOut(page: Page, opts: { holdMs?: number; noVoice?: boolean } = {}): Promise<void> {
  await page.addInitScript(({ holdMs, noVoice }: { holdMs: number; noVoice: boolean }) => {
    const w = window as unknown as Record<string, unknown>;
    w.__spoken = [] as string[];
    w.__speechCancels = 0;
    const voice = { name: "Test voice", lang: "en-US", localService: true, default: true, voiceURI: "test" };
    let current: { u: FakeUtterance; t: ReturnType<typeof setTimeout> } | null = null;
    class FakeUtterance {
      text: string; voice: unknown = null; volume = 1; rate = 1; pitch = 1; lang = "en-US";
      onend: ((e: unknown) => void) | null = null;
      onerror: ((e: { error: string }) => void) | null = null;
      constructor(text = "") { this.text = text; }
    }
    const synth = {
      getVoices: () => (noVoice ? [] : [voice]),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      speaking: false,
      speak(u: FakeUtterance) {
        if (!u.text) { setTimeout(() => u.onend?.({}), 0); return; }
        (w.__spoken as string[]).push(u.text);
        synth.speaking = true;
        current = { u, t: setTimeout(() => { current = null; synth.speaking = false; u.onend?.({}); }, holdMs) };
      },
      cancel() {
        w.__speechCancels = (w.__speechCancels as number) + 1;
        const c = current;
        current = null;
        synth.speaking = false;
        if (c) { clearTimeout(c.t); c.u.onerror?.({ error: "canceled" }); }
      },
      pause: () => undefined,
      resume: () => undefined,
    };
    Object.defineProperty(window, "speechSynthesis", { configurable: true, value: synth });
    w.SpeechSynthesisUtterance = FakeUtterance;
    Object.defineProperty(Navigator.prototype, "gpu", { configurable: true, get: () => ({ requestAdapter: async () => null }) });
  }, { holdMs: opts.holdMs ?? 6_000, noVoice: !!opts.noVoice });
}

/**
 * Switches the archived answer actions on (lib/answer-actions.ts, off by default since Nitish's 2026-10-27 decision):
 * the tests of the code behind it (Show me, Take me there, the choices, Show me what happened, "show me that").
 */
export async function answerActionsOn(page: Page): Promise<void> {
  await page.addInitScript(() => { try { window.localStorage.setItem("weft.flags.answerActions", "on"); } catch { /* storage blocked */ } });
}

/** One flight of the status pill into the panel (flight.tsx), as Element.animate was asked for it. */
export interface PillFlightLog {
  runId: string | null; duration: number | null; easing: string | null;
  from: { left: number; top: number; width: number; height: number } | null; to: { left: number; top: number; width: number; height: number } | null;
}

/** What the cursor's surface showed and how it moved, as `watchCursorSurface` records it in the page. */
export interface CursorSurfaceLog {
  /** Every summary the answer card showed at the cursor, in order (each once while it stays). */
  cards: string[];
  /** Every state the status pill showed at the cursor, in order (each once while it stays). */
  pills: string[];
  /** Each morph the answer surface ran (the card shrinking to the pill and growing back): the form it took, and its timing. */
  morphs: { form: string; duration: number | null; easing: string | null; fromWidth: string | null; toWidth: string | null }[];
  /**
   * Each time the agent panel opened (it was not on the page, then it was): what the cursor showed at that moment, the
   * pill's state ("working", "stopped"), "flight" while the pill flies into the panel, "card" or "none" (the pill went
   * with no flight, under reduced motion). A panel that opens only as the pill flies in reads "flight".
   */
  opened: string[];
  /** Each flight of the pill into the panel: its timing and its two ends in viewport pixels. */
  flights: PillFlightLog[];
}

/**
 * Records what the cursor's answer surface shows (each card summary and each pill state, so a test can say an answer
 * was never shown in the card first), what it showed each time the agent panel opened, every animation it runs
 * through Element.animate (the morph between the card and the status pill), and each flight of the pill into the
 * panel, into `window.__cursorSurface`. Read it back with `cursorSurface(page)`.
 */
export async function watchCursorSurface(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const log = { cards: [] as string[], pills: [] as string[], morphs: [] as unknown[], opened: [] as string[], flights: [] as unknown[] };
    (window as unknown as { __cursorSurface: unknown }).__cursorSurface = log;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (this: Element, frames: Keyframe[] | PropertyIndexedKeyframes | null, opts?: number | KeyframeAnimationOptions) {
      if (this.getAttribute("data-testid") === "assist-popover") {
        const k = Array.isArray(frames) ? frames : [];
        const o = typeof opts === "object" ? opts : { duration: opts };
        log.morphs.push({
          form: this.getAttribute("data-form") ?? "card", duration: typeof o.duration === "number" ? o.duration : null, easing: o.easing ?? null,
          fromWidth: (k[0]?.width as string | undefined) ?? null, toWidth: (k.at(-1)?.width as string | undefined) ?? null,
        });
      }
      // The flight's own box (its words fade on an inner element): from the pill's rect to the turn's.
      if (this.getAttribute("data-testid") === "agent-pill-flight") {
        const k = Array.isArray(frames) ? frames : [];
        const o = typeof opts === "object" ? opts : { duration: opts };
        const box = (f: Keyframe | undefined) => (f && typeof f.width === "string" ? { left: parseFloat(String(f.left)), top: parseFloat(String(f.top)), width: parseFloat(String(f.width)), height: parseFloat(String(f.height)) } : null);
        log.flights.push({ runId: this.getAttribute("data-run-id"), duration: typeof o.duration === "number" ? o.duration : null, easing: o.easing ?? null, from: box(k[0]), to: box(k.at(-1)) });
      }
      return animate.call(this, frames, opts);
    };
    let card: string | null = null;
    let pill: string | null = null;
    let panel = false;
    const look = () => {
      const surface = document.querySelector('[data-testid="assist-popover"]');
      const summary = surface?.querySelector('[data-testid="agent-summary"]')?.textContent ?? null;
      if (summary && summary !== card) log.cards.push(summary);
      card = summary;
      const state = surface?.querySelector('[data-testid="agent-pill"]')?.getAttribute("data-state") ?? null;
      if (state && state !== pill) log.pills.push(state);
      pill = state;
      const open = !!document.querySelector("[data-agent-panel]");
      const flying = !!document.querySelector('[data-testid="agent-pill-flight"]');
      if (open && !panel) log.opened.push(flying ? "flight" : state ?? (summary ? "card" : "none"));
      panel = open;
    };
    new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  });
}

export const cursorSurface = (page: Page): Promise<CursorSurfaceLog> => page.evaluate(() => (window as unknown as { __cursorSurface: CursorSurfaceLog }).__cursorSurface);
