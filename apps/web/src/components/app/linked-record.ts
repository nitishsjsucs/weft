"use client";
// A record named in a page's link (contracts ext/assist.ts ASSIST_QUERY_KEYS: ?request=tor_..., ?offer=offr_...,
// ?doc=doc_..., ?entry=act_..., ?run=rtr_..., ?filing=fil_..., ?account=txa_..., and the Inbox's ?proposals=): each
// listed row carries data-entity-id, and the page scrolls the named rows into view and rings them with the same class
// the Inbox's ?proposal= link uses, for as long as the link names them. Read with the page's other keys (url-state.ts,
// replaceState), so a narrated task's scene and a link pasted into the address bar show the same thing.
import { useEffect } from "react";
import { useUrlState } from "@/lib/url-state";
import { reducedMotion } from "../tour/dom";

/** The ring a linked record gets (the Inbox's ?proposal= card has the same). */
export const LINK_RING = ["ring-2", "ring-[var(--blue-9)]", "rounded-xl"] as const;
/** How long a page waits for a named row to render (its list may still be loading). */
export const LINK_WAIT_MS = 4_000;

/** The element for one record id, by its data-entity-id (or a selector the page gives instead). */
const nodeFor = (id: string, selector?: (id: string) => string): HTMLElement | null => {
  try { return document.querySelector<HTMLElement>(selector ? selector(id) : `[data-entity-id="${CSS.escape(id)}"]`); } catch { return null; }
};

/**
 * Rings the rows these ids name once they render (looking again for up to LINK_WAIT_MS), and scrolls the first into
 * view; the ring comes off when the link stops naming them. `selector` finds a row another way (the Inbox's cards).
 */
export function useLinkedRing(ids: readonly string[], opts: { selector?: (id: string) => string; scroll?: boolean } = {}): void {
  const key = ids.join(",");
  useEffect(() => {
    if (!key) return;
    const want = key.split(",");
    const ringed = new Set<HTMLElement>();
    let scrolled = opts.scroll === false;
    const t0 = Date.now();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const look = () => {
      timer = null;
      for (const id of want) {
        const el = nodeFor(id, opts.selector);
        if (!el || ringed.has(el)) continue;
        el.classList.add(...LINK_RING);
        ringed.add(el);
        if (!scrolled) { scrolled = true; el.scrollIntoView({ block: "center", behavior: reducedMotion() ? "auto" : "smooth" }); }
      }
      if (ringed.size < want.length && Date.now() - t0 < LINK_WAIT_MS) timer = setTimeout(look, 150);
    };
    timer = setTimeout(look, 50);
    return () => { if (timer) clearTimeout(timer); for (const el of ringed) el.classList.remove(...LINK_RING); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** A page's record key: its id when it has the kind's shape, ringed and scrolled to once its row renders. */
export function useLinkedRecord(key: string, valid: RegExp): string | null {
  const [id] = useUrlState(key, (v) => valid.test(v));
  useLinkedRing(id ? [id] : []);
  return id;
}
