"use client";
// Live words while listening (the conversation spec screen 2), shared by the cursor's composer and reply row and the
// panel's composer. The words fill the field itself, so a click or a key in them edits them (and stops the send at the
// end of the turn); while untouched, a layer over the field draws the committed words in the text colour and the
// tentative tail in gray, revised in place, with older lines scrolling up. Not announced (aria-live off). Also here:
// the level meter beside "Listening...", and the line that says how live captions are doing (the first use's
// download, or why words now appear only when the person stops).
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type RefObject } from "react";
import { cn } from "@weft/ui";
import { ASSIST_TID } from "../../../../../packages/contracts/src/ext/assist";
import { asrState, checkLocalAsr, subscribeAsr, useLocalAsr } from "./local-asr";
import { asrAvailability } from "./local-asr-core";
import { captionsLoading, VOICE_COPY, type VoiceInMode } from "./voice-core";

/** The committed head and tentative tail of `text` (the tail as listen reported it; empty when it no longer ends the text). */
export function splitLive(text: string, tail: string | null | undefined): { head: string; tail: string } {
  const t = (tail ?? "").trim();
  if (!t || !text.endsWith(t)) return { head: text, tail: "" };
  return { head: text.slice(0, text.length - t.length), tail: t };
}

/** The layer over a field while it shows live words; `className` repeats the field's own padding and type. */
export function LiveWords({ live, text, tail, field, className }: { live: boolean; text: string; tail: string; field: RefObject<HTMLTextAreaElement | null>; className?: string }) {
  const box = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const f = field.current;
    if (!live || !f) return;
    f.scrollTop = f.scrollHeight;
    if (box.current) box.current.scrollTop = f.scrollTop;
  }, [live, text, tail, field]);
  if (!live || !text) return null;
  const w = splitLive(text, tail);
  return (
    <div ref={box} aria-hidden data-testid={ASSIST_TID.liveWords} className={cn("pointer-events-none absolute inset-0 overflow-hidden break-words whitespace-pre-wrap", className)}>
      <span>{w.head}</span>
      {w.tail ? <span data-tentative="" className="text-gray-10">{w.tail}</span> : null}
    </div>
  );
}
/** The field's own classes while the layer draws its words: the text is see-through, the caret is not. */
export const liveFieldClass = (live: boolean, text: string) => (live && text ? "text-transparent caret-[var(--gray-12)]" : "");

/** A small four-bar meter of the microphone's level. */
export function LevelMeter({ level }: { level: number | null }) {
  if (level === null) return null;
  return (
    <span aria-hidden data-testid={ASSIST_TID.level} className="flex h-3 items-end gap-px">
      {[0.08, 0.2, 0.4, 0.65].map((b, i) => <span key={b} className={cn("w-[3px] rounded-full", level >= b ? "bg-red-9" : "bg-gray-6")} style={{ height: `${40 + i * 20}%` }} />)}
    </span>
  );
}

/** How live captions are doing, for the line under a composer: the download, or why words wait for the stop. */
export function captionsLine(s: { status: string; progress: number | null }, mode: VoiceInMode): string | null {
  if (s.status === "loading" && s.progress !== null) return captionsLoading(s.progress);
  if (mode === "record" && s.status === "failed") return VOICE_COPY.captionsFailed;
  if (mode === "record" && s.status === "slow") return VOICE_COPY.captionsSlow;
  return null;
}
export function CaptionsLine({ mode, className }: { mode: VoiceInMode; className?: string }) {
  const s = useLocalAsr();
  const line = captionsLine(s, mode);
  return line ? <p data-testid={ASSIST_TID.captions} aria-live="off" className={cn("text-1 text-gray-10", className)}>{line}</p> : null;
}

/** The mic's tooltip: the stopgap's privacy line while live captions get ready and the browser's own service listens. */
export function useMicTitle(base: string, mode: VoiceInMode): string {
  useEffect(() => { void checkLocalAsr(); }, []);
  // A yes or no, so the download's progress does not render the composer around it again and again.
  const pending = useSyncExternalStore(subscribeAsr, () => asrAvailability(asrState()) === "pending", () => false);
  return mode === "live" && pending ? `${base}. ${VOICE_COPY.stopgap}` : base;
}
