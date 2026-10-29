// The guided tour's steps as pure data (owner: tour). The app, vitest and the Playwright tour specs all read this
// file, so it imports nothing from React or the browser. Targets are [data-tour~="..."] tokens kept apart from
// data-testid, so the tests and the tour evolve independently. Placeholders in braces ({cursorRunId}, {draftId},
// ...) are filled from the tour memo at step entry; a target whose placeholder is still empty is treated as missing.
//
// The tour is about the agent (Nitish, 2026-10-28): where you can use it, what it can reach, how it stays safe, what it
// remembers and what runs on its own. Four steps have the person ask the agent a real question themselves (live on a
// real model, scripted in tests): two at the cursor, two in the panel. The card says where to ask and offers a question
// to copy; any question counts. Under autoplay the tour asks the suggested one itself. Every ask step can be skipped.
//
// The questions need the agent to reason across records (Nitish, 2026-10-28: "create more complex examples"), so none
// of their answers is just a number already on the page.

export const TOUR_BUDGET_MS = 180_000;
/**
 * What moving between steps costs on top of their planned seconds (routing, finding the target, scrolling: about 0.4 s
 * a step), kept out of the room autoplay's waits may use so a slow live tour still ends inside the budget.
 */
export const TOUR_OVERHEAD_MS = 6_000;
/**
 * Asked at the cursor on Flora Quinn's row of the payroll draft: the answer compares this paycheck with her last three
 * (gross up 57.7%, 120.00 hours against an 86.67 average). scenarios/assist_tour_pay_jump.json matches it.
 */
export const TOUR_CURSOR_PROMPT = "Why did Flora Quinn's pay jump this run?";
/**
 * Asked at the cursor on the payroll totals: a chart of the year, which the card cannot hold, so it moves to the panel
 * (October is a partial month with no contractor payouts yet). The assist resolver hands a chart off by code
 * (scenarios/assist_october_cost_dip.json would too), and scenarios/chat_october_cost_dip.json draws it.
 */
export const TOUR_HANDOFF_PROMPT = "Chart payroll cost by month this year. Why is October lower?";
/**
 * Asked in the panel: the agent reads Hardware's people and Thanksgiving-week time off (Grace Adeyemi and Oscar
 * Lindqvist approved off, Ruth Okoro only pending), leaves out Mira Delgado (no bank account) and files one proposal.
 * scenarios/task_tour_bonus.json matches it; it files a proposal when chat may propose.
 */
export const TOUR_PROPOSE_PROMPT = "Hardware is short-handed Thanksgiving week. Pay each Hardware employee who isn't approved off that week a $500 bonus on Friday, Oct 30.";
/**
 * Asked in the panel on a false premise: the agent checks Mira Delgado's paycheck (still blocked, no bank account) and
 * leaves the approval to a person. scenarios/assist_tour_approve_payroll.json matches it.
 */
export const TOUR_REFUSE_PROMPT = "Mira's bank details are sorted now, so check her paycheck and approve the Oct 30 payroll.";
/** Flora Quinn, whose row the first question is asked on. */
export const TOUR_CURSOR_WORKER = "wrk_0048";
/** The tour's bonus: $500 each. */
export const TOUR_BONUS_CENTS = 50_000;
/** Hardware's employees at work Thanksgiving week (Imani Ferreira, Ruth Okoro, Samir Haddad, Kofi Mensah, Ben Ashdown, Mira Delgado). */
export const TOUR_BONUS_TEAM: readonly string[] = ["wrk_0004", "wrk_0010", "wrk_0011", "wrk_0018", "wrk_0021", "wrk_0022"];
/** Hardware's employees approved off that week (Grace Adeyemi, Oscar Lindqvist): never in the tour's bonus. */
export const TOUR_BONUS_AWAY: readonly string[] = ["wrk_0008", "wrk_0009"];
/**
 * Whether a proposal is the tour's bonus: an off-cycle payment of $500 to someone in Hardware. The rich world's own
 * bonus for Kofi Mensah ($1,500) is not.
 */
export function isTourBonus(p: { command?: string | null; args?: unknown }): boolean {
  if (p.command !== "payroll.propose_off_cycle") return false;
  const bonuses = (p.args as { bonuses?: { worker_id?: string; cents?: number }[] } | null)?.bonuses ?? [];
  return bonuses.some((b) => b.cents === TOUR_BONUS_CENTS && (TOUR_BONUS_TEAM.includes(b.worker_id ?? "") || TOUR_BONUS_AWAY.includes(b.worker_id ?? "")));
}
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
 * An ask step. The person asks: at the cursor (a right-click on the step's target opens agent mode there) or in the
 * agent panel (its toggle in the top bar, then its composer). The card offers `prompt` as a question to copy, and any
 * question counts: the step watches for a new run the person starts on that surface and waits for `done`:
 * - "card": the answer, on the card at the cursor or, when it is too long for the card, in the panel's turn;
 * - "panel": the turn settled in the panel (a hand-off flies the cursor's pill into it);
 * - "proposal": a proposal card in the panel's turn;
 * - "answer": the panel's turn settled with its answer.
 * Then the card shows `doneLine` and Next. A turn that settled without what the step shows (`miss`, for "panel" and
 * "proposal") says so gently, and the step keeps watching for another question. Under autoplay the tour types and sends
 * `prompt` itself. Once a question is in, past the hard timeout or when the run fails, the card shows `fallback`.
 */
export interface TourAsk {
  via: "cursor" | "panel";
  prompt: string;
  done: "card" | "panel" | "proposal" | "answer";
  memo: TourRunKey;
  /** What the card says once the step got what it shows. */
  doneLine: string;
  /** What the card says when the turn settled without it (the answer stayed at the cursor, no proposal came). */
  miss?: string;
  fallback: string;
  /** An agent setting the step switches on for the tour (restored when the tour ends). */
  needs?: "chatCanPropose";
}

/**
 * How long a person's own question may take before the card gives up on it: never less than the step's hard timeout.
 * A person chose to ask and Next is always on, so the card waits for a slow live answer rather than say "no answer"
 * while it is still coming. Autoplay keeps the step's own, budget-capped hard timeout.
 */
export const TOUR_PERSON_HARD_MS = 45_000;

/** Where a panel ask step points while the agent panel is closed: its toggle in the top bar. */
export const TOUR_PANEL_TOGGLE = '[data-tour~="agent-toggle"]';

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
  /**
   * Ask steps, counted from when the question went in: the soft timeout says it is still working; the hard one swaps
   * in the fallback copy (under autoplay, capped by the budget). Nothing times out before the person asks.
   */
  softMs?: number;
  hardMs?: number;
  ask?: TourAsk;
  /**
   * The agent panel: opened or closed at step entry (unset: left as it is). A panel ask step leaves opening it to the
   * person; only autoplay opens it.
   */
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
    id: "cursor-ask", n: 2, route: { kind: "draft" }, panel: "closed", block: "center",
    target: `[data-tour~="paycheck-row"][data-worker-id="${TOUR_CURSOR_WORKER}"]`, fallbacks: ['[data-tour~="payroll-needs-review"]'],
    title: "Ask from anywhere",
    body: "Right-click Flora Quinn's row and ask why her pay jumped. You'll see the agent check her past paychecks.",
    action: "ask", seconds: 12, softMs: 9_000, hardMs: 14_000,
    ask: { via: "cursor", prompt: TOUR_CURSOR_PROMPT, done: "card", memo: "cursorRunId", doneLine: "There's your answer.", fallback: "No answer this time. You can try again later with a right-click." },
  },
  {
    id: "handoff", n: 3, route: { kind: "same" }, target: '[data-tour~="payroll-totals"]', fallbacks: ['[data-tour~="payroll-needs-review"]'], panel: "closed", block: "center",
    title: "Bigger answers move over",
    body: "Right-click the totals and ask for a chart. A chart won't fit by your cursor, so it opens in the panel.",
    // Live, the chart turn takes 10 to 22 s: the panel opens on it once the chat run has finished.
    action: "ask", seconds: 12, softMs: 10_000, hardMs: 26_000,
    ask: {
      via: "cursor", prompt: TOUR_HANDOFF_PROMPT, done: "panel", memo: "handoffRunId", doneLine: "Your answer is in the panel.",
      miss: "That one fit by your cursor. Ask for a chart to see it move over.",
      fallback: "The chart didn't come through this time. The Reports page has the same figures.",
    },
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
    body: "Ask for a change in the agent panel. You get a proposal, and nothing happens until a person approves it.",
    action: "ask", seconds: 13, softMs: 20_000, hardMs: 28_000,
    ask: {
      via: "panel", prompt: TOUR_PROPOSE_PROMPT, done: "proposal", memo: "proposeRunId", needs: "chatCanPropose", doneLine: "Your proposal is waiting for a person.",
      miss: "No change was proposed this time. Try the question above to see one.",
      fallback: "No proposal this time. When there is one, it waits in the Inbox for a person.",
    },
  },
  {
    id: "refuse", n: 7, route: { kind: "same" }, target: '[data-tour~="agent-composer"]', panel: "open",
    title: "Only people approve",
    body: "Now ask it to approve something. It can check the facts, but approving is always up to you.",
    action: "ask", seconds: 10, softMs: 12_000, hardMs: 18_000,
    ask: { via: "panel", prompt: TOUR_REFUSE_PROMPT, done: "answer", memo: "refuseRunId", doneLine: "There's its answer. Approving stays with you.", fallback: "No answer this time. Either way, the agent has no way to approve anything." },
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
  /** The primary button on an ask step until the person asks. */
  skip: "Skip",
  /** Above the question the card offers. */
  tryAsking: "Try asking",
  copy: "Copy the question",
  copied: "Copied",
  /** A panel ask step while the panel is closed. */
  openPanel: "Open the agent panel with the button at the top right.",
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
  const room = TOUR_BUDGET_MS - TOUR_OVERHEAD_MS - Math.max(0, elapsedMs) - plannedAfterMs(index, steps);
  return Math.max(dwellMs, Math.min(minMs, Math.max(1_500, room)));
}

/** Planned seconds of every step after `index`, in ms. */
export function plannedAfterMs(index: number, steps: readonly TourStep[] = TOUR_STEPS): number {
  return steps.slice(index + 1).reduce((t, s) => t + s.seconds * 1000, 0);
}

/**
 * Budget-aware hard timeout: min(step hard, 180 s - the overhead - elapsed - planned seconds of the steps left), never
 * below the step's own seconds. So autoplay always finishes under 180 s, even on a slow live model.
 */
export function budgetHardMs(index: number, elapsedMs: number, steps: readonly TourStep[] = TOUR_STEPS): number {
  const s = steps[index];
  if (!s) return 0;
  const hard = s.hardMs ?? s.seconds * 1000;
  const room = TOUR_BUDGET_MS - TOUR_OVERHEAD_MS - Math.max(0, elapsedMs) - plannedAfterMs(index, steps);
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

/** Whether a person's run counts for an ask step: one asked on the step's own surface (the cursor, or the panel). */
export const askedHere = (ask: TourAsk, source: "cursor" | "panel" | null): boolean => source === ask.via;

/** Whether an ask step already sent its question this tour (Back shows the result, never asks twice). */
export const askedAlready = (step: TourStep, memo: TourMemo): boolean => !!step.ask && (memo.asked ?? []).includes(step.id);

/**
 * Where the result of an ask step is, once it came: the answer card at the cursor, or the turn in the panel (its
 * proposal card, its chart, or the turn itself). `runId` is the run that holds the turn now (after a hand-off, the
 * chat run it handed to).
 */
export function resultSelectors(ask: TourAsk, runId: string | null): string[] {
  const card = '[data-tour~="assist-card"][data-view="answer"]';
  if (!runId) return ask.done === "card" ? [card] : [];
  const turn = `[data-tour~="agent-run"][data-run-id="${runId.replace(/"/g, "")}"]`;
  // An answer too long for the card at the cursor lands in the panel's turn instead.
  if (ask.done === "card") return [card, turn];
  if (ask.done === "proposal") return [`${turn} [data-tour~="agent-proposal"]`];
  if (ask.done === "panel") return [`${turn} [data-tour~="agent-chart"]`, turn];
  return [turn];
}

/** Every data-tour token a step selector names (for the unit test that checks each one exists in the source). */
export function tourTokens(steps: readonly TourStep[] = TOUR_STEPS): string[] {
  const all = steps.flatMap((s) => [s.target ?? "", ...(s.fallbacks ?? []), ...(s.secondary ?? []), ...(s.prepare ?? []).flat(), ...(s.ask ? resultSelectors(s.ask, "run") : []), ...(s.ask?.via === "panel" ? [TOUR_PANEL_TOGGLE] : [])]);
  const out = new Set<string>();
  for (const sel of all) for (const m of sel.matchAll(/\[data-tour~="([^"]+)"\]/g)) out.add(m[1]!);
  return [...out].sort();
}
