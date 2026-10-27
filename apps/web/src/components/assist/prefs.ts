"use client";
// The cursor assistant's per-browser preferences (localStorage, every access guarded): whether the floating icon
// shows (the Viewing as menu toggles it; the hotkey and the right-click menu work either way), whether answers are
// spoken (off by default), whether the microphone stays open for a follow-up after a spoken answer (off by default,
// the conversation spec decision 3), and the conversation's switches: assist.overflow.overlay ("open", the default,
// or "offer": below 1280 px a long answer offers the panel instead of opening it over the page) and
// assist.presentScenes (off: a narrated task's scenes play only through "Show me what happened").
import { useSyncExternalStore } from "react";
import { isOverflowMode, type OverflowMode } from "./conversation-core";

const KEYS = {
  icon: "weft.assist.icon", voice: "weft.assist.voice", keepListening: "weft.assist.keepListening",
  overflow: "assist.overflow.overlay", presentScenes: "assist.presentScenes",
} as const;
type Key = keyof typeof KEYS;
const subs = new Set<() => void>();
/** This page's own choices: with storage blocked (site data turned off) a choice still holds until the page reloads. */
const chosen = new Map<Key, string>();
/** "on", "off" (or for overflow "open" or "offer"), or null (never chosen): this page's choice first, then the browser's stored one. */
export function readAssistPref(k: Key): string | null {
  const mine = chosen.get(k);
  if (mine !== undefined) return mine;
  try { return window.localStorage.getItem(KEYS[k]); } catch { return null; }
}
const read = readAssistPref;

function write(k: Key, v: string): void {
  chosen.set(k, v);
  try { window.localStorage.setItem(KEYS[k], v); } catch { /* storage blocked: the choice lasts for this page */ }
  subs.forEach((f) => f());
}
export function setAssistPref(k: Exclude<Key, "overflow">, on: boolean): void { write(k, on ? "on" : "off"); }
export function setOverflowMode(m: OverflowMode): void { write("overflow", m); }
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

/** The icon shows unless it was turned off. */
export function useAssistIcon(): boolean { return useSyncExternalStore(subscribe, () => read("icon") !== "off", () => true); }
/** Spoken answers are off unless they were turned on. */
export function useAssistVoice(): boolean { return useSyncExternalStore(subscribe, () => read("voice") === "on", () => false); }
/** Keep listening after a spoken answer: off unless turned on. */
export function useKeepListening(): boolean { return useSyncExternalStore(subscribe, () => read("keepListening") === "on", () => false); }
/** assist.overflow.overlay: "open" unless switched to "offer" (the build may set the default with NEXT_PUBLIC_WEFT_ASSIST_OVERFLOW). */
export function overflowMode(): OverflowMode {
  const v = read("overflow");
  if (isOverflowMode(v)) return v;
  const env = process.env.NEXT_PUBLIC_WEFT_ASSIST_OVERFLOW;
  return isOverflowMode(env) ? env : "open";
}
/** assist.presentScenes: a narrated task's scenes play on their own only when this is on (off by default). */
export const presentScenes = (): boolean => read("presentScenes") === "on";
