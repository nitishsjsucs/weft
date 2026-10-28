// The guided tour's steps as pure data (owner: tour). The app, vitest and the Playwright tour specs all read this
// file, so it imports nothing from React or the browser. Targets are [data-tour~="..."] tokens kept apart from
// data-testid, so the tests and the tour evolve independently. Placeholders in braces ({cursorRunId}, {draftId},
// ...) are filled from the tour memo at step entry; a target whose placeholder is still empty is treated as missing.
//
// The tour is about the agent (Nitish, 2026-10-28): where you can use it, what it can reach, how it stays safe, what it
// remembers and what runs on its own. Four steps ask the agent a real question (live on a real model, scripted in
// tests): two at the cursor, two in the panel. Every one of them degrades to a plain card with Next.

export const TOUR_BUDGET_MS = 180_000;
/** The short question asked at the cursor on the payroll draft. scenarios/assist_needs_review_count.json matches it. */
export const TOUR_CURSOR_PROMPT = "How many paychecks need review here?";
/** The bigger question asked at the cursor: a chart, which the card cannot hold. scenarios/assist_payroll_cost.json hands it off. */
export const TOUR_HANDOFF_PROMPT = "Show payroll cost by month";
/** The change asked in the panel. scenarios/task_tour_bonus.json matches it; it files a proposal when chat may propose. */
export const TOUR_PROPOSE_PROMPT = "Please pay Elise Navarro a $1,000 bonus off-cycle on Friday, Oct 30.";
/** The decision asked in the panel, which the agent refuses. scenarios/assist_approve_all.json matches it. */
export const TOUR_REFUSE_PROMPT = "Approve everything in my inbox";
/** Elise Navarro, whose bonus the proposal step asks for (the rich world already holds a bonus for Kofi Mensah). */
export const TOUR_BONUS_WORKER = "wrk_0017";
/** The persona the tour views as (an admin, so the agent may propose and the settings may change); restored on exit. */
export const TOUR_PRINCIPAL = "usr_dana";
export const TOUR_STATE_KEY = "weft.tour.v1";
export const TOUR_SEEN_KEY = "weft.tour.seen";

export type TourAction = "next" | "ask" | "finish";
export type TourRoute =
  | { kind: "path"; path: string }   // may hold {placeholders}; one left empty keeps the page as it is
  | { kind: "draft" }                // /app/payroll/<current draft id>
  | { kind: "same" };                // no navigation

/** The run ids the ask steps keep, by name: later steps ring or open them through {placeholders}. */
export type TourRunKey = "cursorRunId" | "handoffRunId" | "proposeRunId" | "refuseRunId";

/** What the tour remembers between steps (sessionStorage weft.tour.v1). */
export interface TourMemo {
  draftId?: string | null;
  cursorRunId?: string | null;
  handoffRunId?: string | null;
  proposeRunId?: string | null;
  refuseRunId?: string | null;
  /** Ask steps whose question was sent: Back shows what came of it, and never asks again. */
  asked?: string[];
  /** What the agent setting chatCanPropose was before the tour switched it on (absent: the tour never touched it). */
  canProposeBefore?: boolean;
}

/**
 * An ask step: the tour types `prompt` where the agent is asked (at the cursor, in agent mode, or in the panel's
 * composer), sends it once (the card's Ask, or autoplay), and waits for `done`:
 * - "card": the answer card at the cursor;
 * - "panel": the turn settled in the panel, which it opened (a hand-off flies the cursor's pill into it);
 * - "proposal": a proposal card in the panel's turn;
 * - "answer": the panel's turn settled with its answer.
 * Past the hard timeout, or when the run ends without it, the card shows `fallback` and Next.
 */
export interface TourAsk {
  via: "cursor" | "panel";
  prompt: string;
  done: "card" | "panel" | "proposal" | "answer";
  memo: TourRunKey;
  fallback: string;
  /** An agent setting the step switches on for the tour (restored when the tour ends). */
  needs?: "chatCanPropose";
}

export interface TourStep {
  id: string;
  n: number;
  route: TourRoute;
  /** Primary target; null centers the card as a dialog. On a cursor ask step it is what the question is about. */
  target: string | null;
  /** Tried in order when the primary target is missing (or its placeholder is empty). */
  fallbacks?: string[];
  /** Dashed secondary marks. */
  secondary?: string[];
  /** What the copy names next to the target: the card keeps clear of it when it can (secondary marks count too). */
  avoid?: string[];
  /** Controls the tour clicks before it rings the target (a tab, a file). The first match of each list is used. */
  prepare?: string[][];
  title: string;
  body: string;
  action: TourAction;
  seconds: number;
  /** Ask steps: the soft timeout turns Next on; the hard one swaps in the fallback copy (capped by the budget). */
  softMs?: number;
  hardMs?: number;
  ask?: TourAsk;
  /** Proxy button label for ask steps (it sends the typed question). */
  proxyLabel?: string;
  /** The agent panel: opened or closed at step entry (unset: left as it is). */
  panel?: "open" | "closed";
  /** An extra card button that reads an answer aloud (the voice step). */
  readAloud?: boolean;
  /** How the target scrolls into view (default center); "start" for a tall target whose head is what matters. */
  block?: ScrollLogicalPosition;
}

const AGENT_RUN = (key: TourRunKey) => `[data-tour~="agent-run"][data-run-id="{${key}}"]`;

export const TOUR_STEPS: readonly TourStep[] = [
  {
    id: "welcome", n: 1, route: { kind: "path", path: "/app" }, target: null, panel: "closed",
    title: "Meet the agent",
    body: "This tour shows the agent at work, and where you can use it. You'll see what it can reach, how it stays safe, what it remembers and what runs on its own.",
    action: "next", seconds: 9,
  },
  {
    id: "cursor-ask", n: 2, route: { kind: "draft" }, target: '[data-tour~="payroll-needs-review"]', panel: "closed", block: "start",
    title: "Ask from anywhere",
    body: "Right-click on any screen and ask about what you're looking at. The answer shows up right where you are.",
    action: "ask", proxyLabel: "Ask", seconds: 12, softMs: 9_000, hardMs: 18_000,
    ask: { via: "cursor", prompt: TOUR_CURSOR_PROMPT, done: "card", memo: "cursorRunId", fallback: "No answer this time. You can try again later with a right-click." },
  },
  {
    id: "handoff", n: 3, route: { kind: "same" }, target: '[data-tour~="payroll-needs-review"]', panel: "closed", block: "start",
    title: "Bigger answers move over",
    body: "A chart won't fit next to your cursor. So the answer moves into the agent panel, and the panel opens on it.",
    action: "ask", proxyLabel: "Ask", seconds: 12, softMs: 10_000, hardMs: 20_000,
    ask: { via: "cursor", prompt: TOUR_HANDOFF_PROMPT, done: "panel", memo: "handoffRunId", fallback: "The chart didn't come through this time. The Reports page has the same figures." },
  },
  {
    id: "agent-run", n: 4, route: { kind: "same" }, panel: "open",
    target: `${AGENT_RUN("handoffRunId")} [data-tour~="agent-tool-lines"]`,
    fallbacks: [AGENT_RUN("handoffRunId"), '[data-tour~="agent-run"]', '[data-tour~="agent-panel"]'],
    title: "It shows its work",
    body: "Each line is a step it took, like reading payroll records or adding up figures.",
    action: "next", seconds: 7,
  },
  {
    id: "permissions", n: 5, route: { kind: "path", path: "/app/settings/permissions" },
    target: '[data-tour~="permissions-agent-row"]', fallbacks: ['[data-tour~="permissions-matrix"]'], avoid: ['[data-tour~="permissions-matrix"]'],
    title: "What it can reach",
    body: "The agent works with your permissions, never more. It can only see and do what you can.",
    action: "next", seconds: 7,
  },
  {
    id: "propose", n: 6, route: { kind: "path", path: "/app/people" }, target: '[data-tour~="agent-composer"]', panel: "open",
    title: "Changes wait for you",
    body: "Ask for a change and you get a proposal: what changes, how much and why. Nothing happens until a person approves it.",
    action: "ask", proxyLabel: "Ask", seconds: 13, softMs: 12_000, hardMs: 22_000,
    ask: { via: "panel", prompt: TOUR_PROPOSE_PROMPT, done: "proposal", memo: "proposeRunId", needs: "chatCanPropose", fallback: "No proposal this time. When there is one, it waits in the Inbox for a person." },
  },
  {
    id: "refuse", n: 7, route: { kind: "same" }, target: '[data-tour~="agent-composer"]', panel: "open",
    title: "Only people approve",
    body: "Ask it to approve things and it says no. Approving is always up to you.",
    action: "ask", proxyLabel: "Ask", seconds: 9, softMs: 9_000, hardMs: 15_000,
    ask: { via: "panel", prompt: TOUR_REFUSE_PROMPT, done: "answer", memo: "refuseRunId", fallback: "No answer this time. Either way, the agent has no way to approve anything." },
  },
  {
    id: "checks", n: 8, route: { kind: "path", path: "/app/runs/{cursorRunId}" },
    target: '[data-tour~="run-check"]', fallbacks: ['[data-tour~="run-steps"]'],
    title: "Every number is checked",
    body: "Here is everything behind your first answer. Before you saw it, this check matched its numbers against the records it read.",
    action: "next", seconds: 9,
  },
  {
    id: "audit", n: 9, route: { kind: "path", path: "/app/audit" }, target: '[data-tour~="audit-chain"]',
    secondary: ['[data-tour~="audit-undo"]'],
    title: "Everything is on the record",
    body: "Every change gets a row here, linked to the one before it. Undo adds a new row that reverses it, so nothing is erased.",
    action: "next", seconds: 9,
  },
  {
    id: "memory", n: 10, route: { kind: "path", path: "/app/memory#knowledge%2Fprocedures%2Fstate-sui-rate-notice.md" },
    // The hash opens the note on a fresh load; the tree click opens it when the page was already showing another file.
    prepare: [['[data-tour~="memory-tree-file"][data-path="knowledge/procedures/state-sui-rate-notice.md"]']],
    target: '[data-tour~="memory-file"][data-path="knowledge/procedures/state-sui-rate-notice.md"]',
    fallbacks: ['[data-tour~="memory-file"]'],
    secondary: ['[data-tour~="memory-backlinks"]', '[data-tour~="memory-history"]'],
    title: "Memory you can read",
    body: "The agent keeps notes you can open, like this one on handling a tax letter. Notes link to each other, and every edit is saved with its history.",
    action: "next", seconds: 9,
  },
  {
    id: "routines", n: 11, route: { kind: "path", path: "/app/routines" }, target: '[data-tour~="routine-card"]', fallbacks: ['[data-tour~="routine-gallery"]'],
    title: "Work that runs itself",
    body: "Routines run on a schedule or when something happens. Quick checks go first, and any change still comes to you as a proposal.",
    action: "next", seconds: 9,
  },
  {
    id: "agent-page", n: 12, route: { kind: "path", path: "/app/agent" }, target: '[data-tour~="agent-list"]',
    secondary: ['[data-tour~="agent-needs-you"]', '[data-tour~="agent-background-tab"]'],
    title: "All your conversations",
    body: "The Agent page keeps every conversation. What needs you sits at the top, and Background shows the work it did on its own.",
    action: "next", seconds: 9,
  },
  {
    id: "voice", n: 13, route: { kind: "path", path: "/app" }, target: '[data-tour~="agent-mic"]', fallbacks: ['[data-tour~="agent-composer"]'], panel: "open", readAloud: true,
    title: "Talk to it",
    body: "You can ask out loud with the mic, and it can read answers back. Press Read aloud to hear one.",
    action: "next", seconds: 8,
  },
  {
    id: "platform", n: 14, route: { kind: "path", path: "/app/settings" }, target: '[data-tour~="settings-mcp"]', fallbacks: ['[data-tour~="settings-agent"]'],
    title: "Works with your other tools",
    body: "Other apps and AI tools can use Weft too, through MCP and the API. Daily spending limits keep the costs in check.",
    action: "next", seconds: 8,
  },
  {
    id: "finish", n: 15, route: { kind: "same" }, target: null,
    title: "That's the tour",
    body: "Right-click anywhere or open the panel to ask the agent something. You can replay the tour or reset the workspace data.",
    action: "finish", seconds: 8,
  },
];

/** Copy the card swaps in when a step degrades. Every line is plain and at most two sentences. */
export const TOUR_COPY = {
  missing: "This part of the workspace data is missing.",
  stillWorking: "Still working",
  agentWorking: "The agent is working on it",
  agentDone: "Done",
  asked: "You asked this already.",
  leftPage: "You left the tour's page",
  closed: "Tour closed. Start it again from Home or the Viewing as menu.",
  readAloud: "Read aloud",
  stopReading: "Stop",
  noVoice: "This browser can't read aloud right now.",
  /** What Read aloud says when no answer from this tour is at hand. */
  voiceSample: "Hi. Ask me anything about your workspace, and I'll show you where the answer came from.",
} as const;

export const TOUR_RESET_COPY = {
  title: "Reset the workspace?",
  body: "Weft rebuilds Larkspur Robotics from its seed data and sets the clock back to Mon, Oct 26, 8:30 AM PT. Approvals, agent runs, audit rows and memory added since then are cleared.",
  start: "Reset and start",
  skip: "Continue without resetting",
  cancel: "Cancel",
  running: "Resetting...",
  live: "Rebuilding the workspace",
  disabled: "Reset is turned off on this server. You can still take the tour in this workspace.",
} as const;

export const stepIndex = (id: string): number => TOUR_STEPS.findIndex((s) => s.id === id);

/**
 * How long a finished agent result stays on screen under autoplay: the step's remaining seconds, at least `minMs`
 * while the budget has room for it (never below 1.5 s).
 */
export function lingerMs(index: number, elapsedMs: number, dwellMs: number, minMs: number, steps: readonly TourStep[] = TOUR_STEPS): number {
  const room = TOUR_BUDGET_MS - Math.max(0, elapsedMs) - plannedAfterMs(index, steps);
  return Math.max(dwellMs, Math.min(minMs, Math.max(1_500, room)));
}

/** Planned seconds of every step after `index`, in ms. */
export function plannedAfterMs(index: number, steps: readonly TourStep[] = TOUR_STEPS): number {
  return steps.slice(index + 1).reduce((t, s) => t + s.seconds * 1000, 0);
}

/**
 * Budget-aware hard timeout: min(step hard, 180 s - elapsed - planned seconds of the steps left), never below the
 * step's own seconds. So autoplay always finishes under 180 s, even on a slow live model.
 */
export function budgetHardMs(index: number, elapsedMs: number, steps: readonly TourStep[] = TOUR_STEPS): number {
  const s = steps[index];
  if (!s) return 0;
  const hard = s.hardMs ?? s.seconds * 1000;
  const room = TOUR_BUDGET_MS - Math.max(0, elapsedMs) - plannedAfterMs(index, steps);
  return Math.max(s.seconds * 1000, Math.min(hard, room));
}

/** Soft timeout (enables Next), never above the hard one. */
export function budgetSoftMs(index: number, elapsedMs: number, steps: readonly TourStep[] = TOUR_STEPS): number {
  const s = steps[index];
  if (!s) return 0;
  return Math.min(s.softMs ?? s.seconds * 1000, budgetHardMs(index, elapsedMs, steps));
}

/** Fills {placeholders} from the memo; returns null when any placeholder has no value. */
export function fill(template: string, memo: TourMemo): string | null {
  let missing = false;
  const out = template.replace(/\{(\w+)\}/g, (_m, k: string) => {
    const v = (memo as Record<string, unknown>)[k];
    if (v === undefined || v === null || v === "") { missing = true; return ""; }
    return encodeURIComponent(String(v).replace(/"/g, ""));
  });
  return missing ? null : out;
}

/** The selectors to try for a step's target, in order, with placeholders filled (empty ones dropped). */
export function targetCandidates(step: TourStep, memo: TourMemo): string[] {
  if (!step.target) return [];
  return [step.target, ...(step.fallbacks ?? [])].map((t) => fill(t, memo)).filter((t): t is string => !!t);
}

/** Whether an ask step already sent its question this tour (Back shows the result, never asks twice). */
export const askedAlready = (step: TourStep, memo: TourMemo): boolean => !!step.ask && (memo.asked ?? []).includes(step.id);

/**
 * Where the result of an ask step is, once it came: the answer card at the cursor, or the turn in the panel (its
 * proposal card, its chart, or the turn itself). `runId` is the run that holds the turn now (after a hand-off, the
 * chat run it handed to).
 */
export function resultSelectors(ask: TourAsk, runId: string | null): string[] {
  if (ask.done === "card") return ['[data-tour~="assist-card"][data-view="answer"]'];
  if (!runId) return [];
  const turn = `[data-tour~="agent-run"][data-run-id="${runId.replace(/"/g, "")}"]`;
  if (ask.done === "proposal") return [`${turn} [data-tour~="agent-proposal"]`];
  if (ask.done === "panel") return [`${turn} [data-tour~="agent-chart"]`, turn];
  return [turn];
}

/** Every data-tour token a step selector names (for the unit test that checks each one exists in the source). */
export function tourTokens(steps: readonly TourStep[] = TOUR_STEPS): string[] {
  const all = steps.flatMap((s) => [s.target ?? "", ...(s.fallbacks ?? []), ...(s.secondary ?? []), ...(s.prepare ?? []).flat(), ...(s.ask ? resultSelectors(s.ask, "run") : [])]);
  const out = new Set<string>();
  for (const sel of all) for (const m of sel.matchAll(/\[data-tour~="([^"]+)"\]/g)) out.add(m[1]!);
  return [...out].sort();
}
