"use client";
// One ask path for the cursor and the docked panel (the conversation spec 1.4). The cursor assistant, mounted once in
// the app shell, is the one owner of the screen read, the request, the effect queue and voice out; it registers them
// here, and the panel calls them through useAssistAsk(). There is exactly one owner, so an effect never plays twice.
// Notes an effect leaves for a panel turn ("X is not on the page right now") are kept per run for its RunFeed (or per
// "Pick one:" row), so a chip pressed in the panel says there why nothing moved.
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import type { AssistPlace, ClosingChip } from "../../../../../packages/contracts/src/ext/assist";

export interface AskOptions { source: "cursor" | "panel"; spoken?: boolean }
export interface AssistOwner {
  /** Sends a question in the active conversation (the panel's composer, its prompts, a retry). */
  ask(text: string, opts: AskOptions): Promise<void>;
  /**
   * A "Show me" chip pressed in the panel or on the card: checked again (checkIntent, checkRoute), then played.
   * `noteKey`: the panel turn the chip is on (its run id, or its "Pick one:" row), where a note it leaves is written.
   */
  playChip(chip: ClosingChip, noteKey?: string): void;
  /** A "Take me there" chip: the registry route, then its anchor ringed (`noteKey` as for playChip). */
  playPlace(place: AssistPlace, noteKey?: string): void;
  /** "Show me what happened": a narrated task's scenes again, with Pause, Skip and Stop. */
  replay(runId: string): void;
  /** Stops what Weft is saying (the panel's mic closes capture while Weft speaks, as the cursor's does). */
  stopSpeech(): void;
}

interface Bridge {
  owner: React.MutableRefObject<AssistOwner | null>;
  notes: Readonly<Record<string, readonly string[]>>;
  addNote: (runId: string, text: string) => void;
}
const Ctx = createContext<Bridge | null>(null);

export function AssistProvider({ children }: { children: ReactNode }) {
  const owner = useRef<AssistOwner | null>(null);
  const [notes, setNotes] = useState<Record<string, readonly string[]>>({});
  const addNote = useCallback((runId: string, text: string) => setNotes((n) => (n[runId]?.includes(text) ? n : { ...n, [runId]: [...(n[runId] ?? []), text] })), []);
  const value = useMemo(() => ({ owner, notes, addNote }), [notes, addNote]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The cursor assistant registers itself as the owner (once; its functions read their state through refs). */
export function useRegisterAssistOwner(o: AssistOwner): void {
  const b = useContext(Ctx);
  if (b) b.owner.current = o;
}

const NONE: AssistOwner = { ask: async () => undefined, playChip: () => undefined, playPlace: () => undefined, replay: () => undefined, stopSpeech: () => undefined };
/** The panel's way to the one owner. Outside the app shell (a test render) every call does nothing. */
export function useAssistAsk(): AssistOwner {
  const b = useContext(Ctx);
  return useMemo<AssistOwner>(() => ({
    ask: (t, o) => (b?.owner.current ?? NONE).ask(t, o),
    playChip: (c, k) => (b?.owner.current ?? NONE).playChip(c, k),
    playPlace: (p, k) => (b?.owner.current ?? NONE).playPlace(p, k),
    replay: (id) => (b?.owner.current ?? NONE).replay(id),
    stopSpeech: () => (b?.owner.current ?? NONE).stopSpeech(),
  }), [b]);
}

/** The notes an effect left for a run's turn, and the owner's way to add one. */
export function useAssistNotes(runId: string): readonly string[] { return useContext(Ctx)?.notes[runId] ?? []; }
export function useAddAssistNote(): (runId: string, text: string) => void {
  const b = useContext(Ctx);
  return b?.addNote ?? (() => undefined);
}
