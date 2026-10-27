"use client";
import { useRef, useSyncExternalStore } from "react";
import { freshIds, prefersReducedMotion, REDUCED_MOTION_QUERY } from "../motion";

function subscribe(onChange: () => void): () => void {
  try {
    const mq = window.matchMedia(REDUCED_MOTION_QUERY);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  } catch {
    return () => {};
  }
}

/** Follows the reduced-motion setting live. False during the server render (CSS handles the first paint anyway). */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, () => prefersReducedMotion(), () => false);
}

/**
 * `isFresh(id)` is true for items that arrived after the list first settled (see freshIds): animate those, never the
 * history that was there when the conversation opened. Pass `ready = false` while the history is still loading.
 */
export function useFreshIds(ids: readonly string[], ready = true): (id: string) => boolean {
  const baseline = useRef<ReadonlySet<string> | null>(null);
  const next = freshIds(baseline.current, ids, ready);
  // Safe to run twice in one render pass (strict mode): once the baseline is set it never changes.
  baseline.current = next.baseline;
  return (id: string) => next.fresh.has(id);
}
