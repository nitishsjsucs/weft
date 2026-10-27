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
