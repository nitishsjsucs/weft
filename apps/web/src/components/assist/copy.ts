// The cursor assistant's words. Plain, short, no dashes; numbers only from tool results (the answers themselves).
export const ASSIST_COPY = {
  iconLabel: "Ask Weft about this page (Ctrl or Cmd J)",
  placeholder: "Ask about this page...",
  aboutThis: (label: string) => `About: ${label}`,
  listening: "Listening...",
  transcribing: "Writing down what you said...",
  working: "Working...",
  handedOff: "The agent is working on it",
  handedOffDone: "The agent answered",
  stop: "Stop",
  stopped: "Stopped. Nothing else changes.",
  stoppedHeading: "The agent stopped",
  stopFailed: "It did not stop. Press Stop to try again.",
  openInAgent: "Open in Agent",
  continueInAgent: "Continue in Agent",
  showMe: (label: string) => `Show me ${label}`,
  choose: "Pick one:",
  notFound: (label: string) => `${label} is not on the page right now, so I did not point at anything else.`,
  covered: (label: string) => `${label} is covered by something open. Close it and ask again.`,
  openedNotFound: (page: string, label: string) => `I opened ${page}, but ${label} did not appear there.`,
  nothingFor: (name: string, page?: string) => `${page ? `I opened ${page}, but nothing there` : "Nothing on this page"} names ${name}, so I did not point at anyone else's.`,
  notOnPage: "That is not on this page.",
  notOpened: (label: string) => `${label} did not open from here, so nothing on the page changed.`,
  clearAbout: (label: string) => `Do not ask about ${label}`,
  refused: "Shown, not pressed: only you can make that change.",
  /** The Viewing as menu's switch for spoken answers, and the state every switch there says. */
  voiceOn: "Speak answers",
  switchOn: "On",
  switchOff: "Off",
  voiceDownloading: (pct: number) => `Downloading the voice once (${pct}%)`,
  voiceUnavailable: "Spoken answers are not available in this browser.",
  close: "Close",
  send: "Ask",
  mic: "Speak your question",
  walkNext: "Next",
  walkBack: "Back",
  walkDone: "Done",
  walkStep: (i: number, n: number) => `Step ${i} of ${n}`,
  walkWaiting: "Waiting for this part of the page. Follow the step before to get here.",
  walkRefused: "This step names a control only you press, so it is not ringed.",
  error: "Something went wrong. Try again, or ask on the Agent page.",
} as const;

/**
 * The conversation's words (the cursor and the docked Weft agent panel share one thread; the conversation spec,
 * screens 1 to 12). Plain and short, no dashes; counts come from the trace, never from model text.
 */
export const CONVERSATION_COPY = {
  label: "Weft assistant",
  panelTitle: "Weft agent",
  newConversation: "New conversation",
  startNew: "Start a new conversation",
  continues: (title: string) => `Continues: ${title}`,
  openPage: "Open on the Agent page",
  closePanel: "Close agent panel",
  backToPage: "Back to page",
  emptyBody: "Ask about payroll, people, taxes or anything on this page. The agent reads through the same tools you do and asks before it changes anything.",
  placeholder: "Ask the agent...",
  followUp: "Ask a follow-up...",
  panelMic: "Speak your message",
  sendWait: "Wait for this answer, or press Stop",
  send: "Send",
  message: "Message the agent",
  background: (n: number) => `Background (${n})`,
  backgroundShow: "Show",
  backgroundHide: "Hide",
  backgroundSub: "Runs that started on their own",
  youAsked: (q: string) => `You asked: ${q}`,
  spokenQuestion: "Spoken question",
  askedAt: (page: string | null) => (page ? `Asked at the pointer on ${page}` : "Asked at the pointer"),
  askedHere: "Asked here",
  answered: (lead: string) => `Weft agent: ${lead}`,
  inPanel: "The answer is in the panel.",
  below: "The answer is below.",
  ready: "The answer is ready.",
  readIt: "Read it",
  openPanel: "Open the panel",
  waits: (n: number) => (n === 1 ? "1 change waits for your decision in the panel." : `${n} changes wait for your decision in the panel.`),
  srInPanel: "The answer is in the Weft agent panel. Press Ctrl or Cmd Shift J to read it.",
  /** Focus already moved to the answer in the panel: no key to press. */
  srInPanelHere: "The answer is in the Weft agent panel.",
  srAsked: (q: string) => `You asked: ${q}`,
  working: "Working on it in the panel.",
  /** The Agent page has no panel: the task's turn is in the page's feed. */
  workingBelow: "Working on it below.",
  morePanel: "More in the panel",
  restInPanel: "The rest is in the panel.",
  untrustedVoice: "Its answer is in the panel, marked as untrusted.",
  filedOne: "I filed one change for your approval. It is in the panel. Nothing changes until you approve.",
  filedMany: (n: number) => `I filed ${n} changes for your approval. They are in the panel. Nothing changes until you approve.`,
  /** The Agent page has no panel: what voice out and the pointer say there, where the answer is in the page's feed. */
  restBelow: "The rest is below.",
  untrustedVoiceBelow: "Its answer is below, marked as untrusted.",
  filedOneBelow: "I filed one change for your approval. It is below. Nothing changes until you approve.",
  filedManyBelow: (n: number) => `I filed ${n} changes for your approval. They are below. Nothing changes until you approve.`,
  waitsBelow: (n: number) => (n === 1 ? "1 change waits for your decision below." : `${n} changes wait for your decision below.`),
  waiting: "Waiting for your decision. Approve or Deny on each card.",
  showInbox: "Show me in the Inbox",
  showCard: "Show me the card",
  stopHint: "Say \"stop\" to cancel.",
  stopped: "Stopped. Nothing else changes.",
  runFailed: "Something went wrong. Try again.",
  /** A run the API would not start for a reason the person can act on (the error's own tag stays in the row's tooltip). */
  runBusy: "Too many questions at once. Wait a moment, then try again.",
  runBudget: "The agent's spend cap is used up for now. Try again later.",
  retry: "Retry",
  emptyTurn: "I didn't catch that. Say it again, or type.",
  threadRefused: "That conversation is not available. Starting a new one.",
  rebuildFailed: "Earlier turns could not be loaded. New answers still appear here.",
  /** The Viewing as menu's switch (shown while Speak answers is on): the microphone stays open 8 s after a spoken answer. */
  keepListening: "Keep listening after a spoken answer",
  followWindow: "Listening for a follow-up",
  followLeft: (s: number) => `Listening for ${s} more seconds`,
  stopListening: "Stop listening",
  keepTalking: "Double right-click to keep talking.",
  /** A phone has no double right-click. */
  keepTalkingTouch: "Press the mic to keep talking.",
  speakNow: "Speak now.",
  /** Live words: a pause never sends (Nitish, 2026-10-27); the person sends when they finish. */
  finishHint: "Press Enter or Send when you finish. Click the words to edit. Esc to cancel.",
  /** A recorded clip (no live words) has no pause to end it: the person sends it. */
  recordHint: "Press Send when you finish. Esc to cancel.",
  editHint: "Edit, then press Enter to ask.",
  sendNow: "Send now",
  typeInstead: "Type instead",
  agentPageNote: "A follow-up sees the last five turns of this conversation.",
  taskRow: (label: string) => `Weft task: ${label}`,
  taskWoken: "Your decision is in. The task continued.",
  taskState: {
    working: "Working", continuing: "Continuing...", finished: "Finished",
    waiting: (n: number) => (n > 0 ? `Waiting for your decision on ${n} ${n === 1 ? "card" : "cards"}` : "Waiting on you"),
  },
  taskDot: { working: "Task: working", waiting: "Task: waiting on you", done: "Task: done" },
  effect: { opened: (page: string) => `Opened ${page}`, pointed: (label: string) => `Pointed at ${label}`, showed: (label: string) => `Showed ${label}`, walk: "Started a walkthrough" },
  takeMeThere: "Take me there",
} as const;

/**
 * A narrated task's own words on its card (contracts ext/present.ts has the scene captions and the finale's lines).
 * Plain and short, no dashes, no numbers but counts code read.
 */
export const TASK_COPY = {
  label: "Weft task",
  pause: "Pause",
  resume: "Resume",
  skip: "Skip",
  stopTask: "Stop task",
  stopping: "Stopping...",
  stopFailed: "It did not stop. Press Stop task to try again.",
  stopped: "Stopped. Any card it filed stays in the Inbox for you.",
  continueNow: "Continue now",
  continuing: "Continuing...",
  continueFailed: "It did not continue. Try again in a moment.",
  takeover: "You have the screen. Nothing moves until you press Resume.",
  openInbox: "These wait for your decision in the Inbox.",
  onlyLooked: "I only looked; any change here is yours to make.",
  settings: "Open Settings",
  replay: "Show me what happened",
  /** The composer opened over a task that ended on a question: what is typed answers it and the task goes on. */
  reply: "Reply",
  replying: "Your answer continues the task",
  newQuestion: "Ask something new instead",
  expand: "Show the whole card",
  collapse: "Show less",
  earlier: "Earlier",
  decidesHere: "Approve or Deny on the card",
  showFinale: "Show me",
  started: "Starting the task",
  outcomes: "What happened",
  /** What a screen reader hears in place of a tainted task's answer (the card marks the answer itself untrusted). */
  answerUntrusted: "Its answer is on the card, marked as untrusted.",
  forWho: (name: string) => `For ${name}`,
  moves: (money: string) => `Moves ${money}`,
  expires: (when: string) => `Expires ${when}`,
  asker: (name: string) => `Asked by ${name}`,
  cardOf: (i: number, n: number) => `Card ${i} of ${n}`,
} as const;

/**
 * Agent mode's words at the cursor (UI revamp, Nitish 2026-10-26, feature 1): the cue beside the cursor, the answer
 * card's buttons (Open in panel, or Show below on the Agent page; Read aloud; the replay's "View more details"), what a
 * task or a choice says there with its context, and what hands-free listening and push-to-talk say when they stop
 * without sending. Plain, no dashes; an answer's own words come from its summary.
 */
export const AGENT_MODE_COPY = {
  modePill: "Agent mode · Esc to leave",
  talking: "Talking… release to send",
  viewDetails: "View more details",
  openInPanel: "Open in panel",
  /** The Agent page has no panel: the card's header button brings the turn into view in the page's own feed, below. */
  showBelow: "Show below",
  readAloud: "Read aloud",
  stopReading: "Stop reading aloud",
  /**
   * A task or a handoff works in the conversation: the dialogue says on what, never only where. `below`: on the Agent
   * page, which has no panel, its steps are in the page's feed.
   */
  working: (question: string, below = false) => {
    const q = question.trim().replace(/[.?!]+$/, "");
    return `Working on ${q ? `“${q.length > 90 ? `${q.slice(0, 89).replace(/\s+\S*$/, "")}…` : q}”` : "it"}. The answer shows here when it is ready; ${below ? "its steps and any change it prepares are below." : "Open in panel shows its steps and any change it prepares."}`;
  },
  /** A task or a handoff that ended without an answer (it failed or was stopped): on what, and where its steps are. */
  taskEnded: (question: string, below = false) => {
    const q = question.trim().replace(/[.?!]+$/, "");
    return `${q ? `“${q.length > 90 ? `${q.slice(0, 89).replace(/\s+\S*$/, "")}…` : q}”` : "This"} stopped before it had an answer. ${below ? "Its steps are below." : "Open in panel shows its steps."}`;
  },
  /** "Show me that" with several things from the last answer: which one, by name. */
  which: (names: readonly string[]) => `Which one did you mean: ${names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names.at(-1)}` : names[0] ?? "this"}? Type or say it.`,
  /** An answer with no prose of its own (it only moved the page); on the Agent page its steps are below. */
  noWords: "Done. Open in panel shows the steps it took.",
  noWordsBelow: "Done. The steps it took are below.",
  /**
   * The status pill at the cursor once the turn is the panel's (hand-off variant 1, Nitish 2026-10-27): its answer is
   * ready there, or changes it filed wait for a decision there, or it ended without an answer. The Agent page has no
   * panel: the turn is below, in its feed.
   */
  ready: "Ready in the panel",
  readyBelow: "Ready below",
  decision: "Needs your decision in the panel",
  decisionBelow: "Needs your decision below",
  failed: "Something went wrong. See the panel.",
  failedBelow: "Something went wrong. See below.",
  speakNow: "Speak now.",
  handsFree: "Listening hands-free. Pauses never send: double right-click or press Enter to send, Esc to cancel.",
  holdHint: "Talking. Release the right button to send.",
  /** The hands-free pill's buttons (option B): what they do, and their keys in the tooltip. */
  cancelListening: "Cancel",
  cancelTitle: "Cancel (Esc)",
  sendTitle: "Send (Enter or a double right-click)",
  sendTitleHold: "Send (release the right button)",
  /** The composer's mic: live words send on a pause, a recorded clip when the person sends it. */
  sendTitleTurn: "Send (Enter)",
  sendTitleRecord: "Send (Enter)",
  /** Hands-free or push-to-talk stopped without the person sending: the words stay for Enter. */
  quietStopped: "Stopped listening after a minute of quiet. Your words are kept: press Enter to send.",
  keptWords: "Stopped listening. Your words are kept: press Enter to send.",
  srEntered: "Agent mode. Click anything to ask about it. Escape leaves.",
  srLeft: "Agent mode off.",
} as const;
