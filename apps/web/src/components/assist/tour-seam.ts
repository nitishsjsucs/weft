// The one way the guided tour drives the cursor agent (owner: assist, used by tour). A person taking the tour
// right-clicks and asks the agent themselves, as they would any day (the tour card's own clicks stay the tour's). Under
// autoplay nobody is there to ask, so the tour opens agent mode here instead, at a point the step picks, and leaves it
// when the step ends. The cursor assistant registers these once; outside the app shell (a test render, the portal)
// there is no seam and an autoplayed cursor step falls back to its plain card.

export interface TourAgentSeam {
  /** Opens agent mode with its composer at `point`, about what is under it (as a right-click there would). */
  openAt(point: { x: number; y: number }): void;
  /** Leaves agent mode and closes what the cursor has open. */
  leave(): void;
  /** Reads `text` aloud through voice out, as Read aloud on an answer does; resolves true when it was spoken. */
  readAloud(text: string): Promise<boolean>;
  /** Stops what Weft is saying. */
  stopSpeaking(): void;
}

let current: TourAgentSeam | null = null;

export function registerTourAgent(s: TourAgentSeam): () => void {
  current = s;
  return () => { if (current === s) current = null; };
}

export function tourAgent(): TourAgentSeam | null { return current; }
