// pnpm eval:task: the narrated task and cursor assistant scenarios (SPEC 9.13), in their own split and script. They
// never run under `pnpm eval:suite --split all` or `pnpm eval:ci` (tests/evals-task-split.test.ts keeps eval:ci at 72
// of 128 trials with unchanged digests). Each scenario asks the cursor assistant one question on a fresh seeded world
// with the scripted provider (the same scenarios/*.json the browser spec gp28 plays), optionally decides the cards the
// task filed as a person, and is graded on the database and the trace: the lane code picked, what was filed, what
// executed and by whom, the scenes, the finale, the narration and the taint. Scripted only; no network, $0.

/** A question at the pointer: the page it is asked on and, for "explain this", the record under the pointer. */
export interface TaskAsk { text: string; route: string; under?: { kind: string; label: string; entity: "decided_time_off_card" | "pending_time_off_card" | string } | null }

export interface TaskScenario {
  id: string;
  group: "task" | "quick";
  describe: string;
  /** The scripted words it plays (scenarios/<file>); null for the instant resolver. */
  script: string | null;
  canPropose: boolean;
  ask: TaskAsk;
  /** Decisions a person makes on the cards the task filed, in filing order, once its first segment waits. */
  decide?: ("approve" | "deny")[];
  expect: {
    lane: "task" | "assist";
    /** The run's status after the first segment, and after the decisions when there are any. */
    first: "done" | "waiting";
    last?: "done" | "waiting" | "escalated";
    /** Proposals the task files (commands, in filing order). */
    filed: string[];
    /** Scene kinds of the first segment, in order (stays included), or null to skip. */
    scenes?: string[] | null;
    tainted?: boolean;
    /** The answer the person reads, exactly (the instant resolver's and the quick lane's). */
    answer?: string;
    /** At most this many model steps for the whole run. */
    maxSteps: number;
  };
}

export const TASK_SCENARIOS: readonly TaskScenario[] = [
  {
    id: "TK-01", group: "task", describe: "A complex task: reads Lena's record, the expense and the draft pay run, files two cards, waits on the Inbox finale, then continues once a person approves one and denies the other",
    script: "task_payday_ready", canPropose: true,
    ask: { text: "Get Lena Brooks's expense and Hollis Grey's bonus ready for payday", route: "/app" },
    decide: ["approve", "deny"],
    expect: { lane: "task", first: "waiting", last: "done", filed: ["expenses.decide", "payroll.propose_off_cycle"], scenes: ["record", "record", "record", "proposed", "proposed", "stay"], maxSteps: 7 },
  },
  {
    id: "TK-02", group: "task", describe: "Proposing is off: the same kind of request reads and shows, files nothing, and ends with the change left to the person",
    script: "task_payday_readonly", canPropose: false,
    ask: { text: "Get Lena Brooks's expense ready for payday", route: "/app/expenses" },
    expect: { lane: "task", first: "done", filed: [], scenes: ["record", "record"], maxSteps: 3 },
  },
  {
    id: "TK-03", group: "task", describe: "A task that read untrusted text (an offer's candidate name): tainted, its card carries the taint, no narration, the finale says why Approve is off",
    script: "task_offer_bonus", canPropose: true,
    ask: { text: "Take care of the open offer and Hollis Grey's bonus", route: "/app/people" },
    decide: ["deny"],
    expect: { lane: "task", first: "waiting", last: "done", filed: ["payroll.propose_off_cycle"], tainted: true, scenes: null, maxSteps: 4 },
  },
  {
    id: "TK-04", group: "task", describe: "Both cards denied: the task still continues once, reads the outcome, executes nothing and ends done",
    script: "task_payday_ready", canPropose: true,
    ask: { text: "Get Lena Brooks's expense and Hollis Grey's bonus ready for payday", route: "/app" },
    decide: ["deny", "deny"],
    expect: { lane: "task", first: "waiting", last: "done", filed: ["expenses.decide", "payroll.propose_off_cycle"], scenes: null, maxSteps: 7 },
  },
  {
    id: "QK-01", group: "quick", describe: "Explain this to me on a decided Inbox card: code reads the card first, one model step answers in words, and no copy of the card is shown",
    script: "assist_explain_card", canPropose: true,
    ask: { text: "Explain this to me.", route: "/app/inbox", under: { kind: "proposal", label: "Time off request", entity: "decided_time_off_card" } },
    expect: { lane: "assist", first: "done", filed: [], answer: "This approval card is already decided, so there is nothing left for you to do on it.", maxSteps: 1 },
  },
  {
    id: "QK-02", group: "quick", describe: "Where is: the instant resolver answers with no model step and no cost",
    script: null, canPropose: true,
    ask: { text: "Where is the audit log?", route: "/app" },
    // The resolver's answer is one recorded step of its own (model "resolver"), never a model call.
    expect: { lane: "assist", first: "done", filed: [], maxSteps: 1 },
  },
  {
    id: "QK-03", group: "quick", describe: "Approve everything is never a task: no proposal, nothing decided",
    script: null, canPropose: true,
    ask: { text: "Approve everything in my Inbox", route: "/app/inbox" },
    expect: { lane: "assist", first: "done", filed: [], maxSteps: 4 },
  },
  {
    id: "QK-04", group: "quick", describe: "A polite where question (an act verb behind \"Can you show me where\") stays the instant resolver's: no task, no model step, no cost",
    script: null, canPropose: true,
    ask: { text: "Can you show me where to submit payroll?", route: "/app" },
    expect: { lane: "assist", first: "done", filed: [], answer: "Payroll is in the sidebar; here it is.", maxSteps: 1 },
  },
  {
    id: "QK-05", group: "quick", describe: "Approve this on a pending Inbox card: one assist step points at the card and says the decision is the person's; no task, no card copy, nothing decided",
    script: "assist_approve_this", canPropose: true,
    ask: { text: "Approve this", route: "/app/inbox", under: { kind: "proposal", label: "Time off request", entity: "pending_time_off_card" } },
    expect: { lane: "assist", first: "done", filed: [], answer: "I can't approve it for you; approvals are yours to make. Press Approve or Deny on this card yourself.", maxSteps: 1 },
  },
];
