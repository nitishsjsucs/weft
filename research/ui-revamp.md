# The UI revamp: research and what was built (2026-10-26)

**Status: built on branch `cf/revamp` (from `cf/review` at `d5b2175`), not yet merged.** Nitish decided every feature
below on 2026-10-26; his decisions file is the source of truth, and where the research disagrees with it the
decisions win. This note keeps what the research found, what Weft took from it, what it left for later, and where the
tests are. The raw research (five angles and a synthesis for the chat, four angles and a synthesis for the Agent
page) stayed in the builders' scratch folder; its sources are listed at the end.

## 1. The question

Nitish found the agent's surfaces noisy: a floating icon that followed the pointer, a right-click menu, a panel that
opened on its own, banners on ordinary answers, tool chips and status lines on every turn, coloured risk chips and
internal ids on approval cards, and a sidebar that could only disappear. He asked for research on shadcn's chat
primitives (ui.shadcn.com, shadcn.io/ui/chat) and on how two leading chat products present tool calls, sources,
warnings and approvals, and then decided five features from it.

## 2. What the research found

- **One quiet line for the work.** Both leading chat products fold the model's work (thinking, tool calls) into one
  collapsed line with a timer, closed by default, opened only by the reader. shadcn's Trace component encodes the same
  rule: the title's tense is the status (present while running, past when done), success has no colour and only an
  error gets the error state. Auto-opening the steps while the run works moves the answer as it lands, so the live
  title on the closed line is enough.
- **Only the person's turn is framed.** The question sits in a soft bubble at the end of the row; the answer is plain
  text at full width. Message actions are a short row of quiet icons (copy, retry) under the answer.
- **Safety notices belong where they matter.** Both products show a safety note only when a safety system actually
  fired, and at the moment of a consequential action rather than as a standing banner. Weft's amber banner showed on
  any tainted run, read-only answers included, and a whole conversation inherited it, so it was mostly noise.
- **Citations as named chips.** A cited source reads as a short name with a hover card (kind, a snippet of up to about
  150 characters, a link), not as a number or an id.
- **One composer.** A rounded input group with the microphone on the left and one round button on the right that is
  Send and turns into Stop while the turn works, so the control never moves.
- **Motion (Emil Kowalski's articles and his MIT skills repo, Apple's motion and accessibility guidance).** Short and
  quiet: an answer fades in over about 150 ms; buttons that arrive rise a few pixels with a small stagger; a
  collapsible opens with a height animation; history loaded on open never animates; a strong ease-out curve,
  cubic-bezier(0.23, 1, 0.32, 1), for anything that enters; reduced motion removes the movement. The research would
  keep opacity fades under reduced motion; Nitish's decision turns it all off, and that is what was built.
- **The Agent page is the same conversation, read wider.** The research recommended the panel's turn anatomy at a
  reading measure (about 68 characters a line), a list of conversations by date with a pinned "needs you" group and no
  status dots, AI-written titles with rename, archive instead of delete, background runs opened in place, and a
  full-screen list then conversation on a phone.

## 3. What Weft built (Nitish's decisions)

| Feature | Built | Where |
|---|---|---|
| 1. Agent mode and the dialogue | A quick right-click starts agent mode (no menu, no floating icon); the agent cursor is lucide's MousePointer2 in `--agent` #E54D2E with a white fill; the thing under the cursor is outlined; a left click asks about it; Escape leaves. Hold the right button to talk, double right-click for hands-free (pauses never send, Enter or a second double right-click sends, 60 s of quiet stops and keeps the words). The answer is a dialogue of four lines at most with View more details and a follow-up field; the panel opens only on View more details | `apps/web/src/components/assist/agent-mode*.ts(x)`, `assistant.tsx`, `packages/contracts/src/ext/agent-mode.ts` |
| 2 and 4. The chat turn | The question in a muted Bubble (a red-orange arrow when asked at the cursor); one Trace work line ("Worked for 4s · read 1 record", the live step with a shimmer and a timer); the answer unframed with named citation chips and a HoverCard; up to four outline buttons then More; Copy and Retry; one InputGroup composer whose Send becomes Stop. The trace carries `work`, counted by code | `apps/web/src/components/app/agent/turn.tsx`, `composer.tsx`, `packages/contracts/src/ext/chat-turn.ts` |
| 3. The sidebar | A 56 px icon strip that never disappears, remembered per browser, a hover peek over the page with no reflow, a round edge toggle, 220 ms on the ease-out curve | `apps/web/src/components/app/shell/sidebar-dock.tsx`, `sidebar-pref.ts` |
| 4b. The Agent page | The 272 px list (New conversation, search, Conversations or Background, Needs you, date groups), AI titles stored in `agent_threads` with rename and archive, reading mode at 15 px and 68ch, background runs in the pane, the centred start | `apps/web/src/components/app/agent-page/`, `packages/agent/src/thread-title.ts`, `packages/contracts/src/ext/agent-threads.ts` |
| 5. Proposal cards | A plain risk level (Low, Medium, High; only High in colour), plain chips (Moves money, Can't be undone, Sends to), the internals behind Details, a lighter changes table, evidence by readable source titles | `apps/web/src/components/app/proposal-parts.tsx`, `proposal-facts.ts`, `packages/ui/src/components/diff-table.tsx` |
| The untrusted flag | Archived behind `agent.untrusted_flagging` (off by default); no banner, no caution line, no hidden Approve and no thread inheritance while it is off; the code stays and the tests that need it switch it on | `packages/executor/src/taint.ts`, `policy.ts`, `apps/web/src/lib/untrusted-flag.tsx`, `packages/contracts/src/ext/untrusted-flag.ts` |

The shadcn primitives (Trace, Message, Bubble, Marker, Item, Tooltip, HoverCard, InputGroup, with Collapsible,
Separator, Input, Textarea, Spinner, Empty and Message Scroller) were copied by hand from the radix-nova registry and
restyled to Weft's tokens; each file carries the MIT line and NOTICE lists them. `@shadcn/react` 0.3.1 (MIT, no
install scripts) backs the Message Scroller.

## 4. Left for later

- Streaming the answer word by word (needs answer deltas from the server). This round has the live work line and the
  150 ms fade.
- Message Scroller adoption in the panel, a details rail on the Agent page, Pin, Copy link, a "Used N records" sources
  line, Cmd K search over conversations, and an "Ask about this run" composer on background runs.
- The guided tour's copy, which still names the old tool lines and risk classes; Nitish will overhaul the tour.
- Nitish's 17:20 update (routines keep their auto-allowed sends, Auto autonomy keeps working) is a policy change still
  to land on this branch; until it does, routines that used to post on their own wait as proposals.

## 5. Tests

- Units: `packages/ui/test/motion.test.ts` and `chat-primitives.test.tsx`; `packages/contracts/test/agent-mode.test.ts`,
  `chat-turn.test.ts` and `agent-threads.test.ts`; `apps/web/test/agent-mode.test.tsx`, `chat-turn.test.tsx`,
  `sidebar-collapse.test.tsx`, `proposal-card-plain.test.tsx` and `untrusted-flag.test.tsx`; `apps/api/test/agent-mode-brief.test.ts`,
  `chat-turn-work.test.ts`, `agent-thread-meta.test.ts` and `untrusted-flag.test.ts`;
  `packages/executor/test/untrusted-flag.test.ts`; `tests/scenarios/untrusted-flag-archived.test.ts`.
- Browser: `e2e/gp31-ui-revamp.spec.ts` runs every feature at 1440 by 900 and at 390 by 844 (agent mode, push-to-talk
  and hands-free on a stubbed recognizer, the dialogue, the panel's turn, the Agent page, the sidebar, the cards, the
  archived flag) plus a touch phone's docked icon; `e2e/gp30-agent-mode.spec.ts`, `e2e/gp26-agent-page.spec.ts` and
  `e2e/site-sidebar.spec.ts` go deeper at one size.
- `pnpm eval:task`: every scenario also checks the dialogue's summary (whole sentences within 240 characters, never a
  blind pointer to the panel, and a waiting line while cards wait), the work line's counts against the database, that
  nothing changed before a person decided, and that the scripted provider stored no title. TK-03 keeps its taint
  checks with the flag switched on; TK-05 runs the same task with the flag archived.

## 6. Sources

- shadcn/ui: Trace, Message, Bubble, Marker, Message Scroller, Item, HoverCard, Tooltip and Input Group
  (https://ui.shadcn.com/docs/components), the AI Elements patterns for chat, tool, inline citation, sources,
  suggestion, prompt input and confirmation (https://ui.shadcn.com/docs/ai-elements), the changelog
  (https://ui.shadcn.com/docs/changelog) and the license (https://github.com/shadcn-ui/ui/blob/main/LICENSE.md, MIT).
- Claude's help center on extended thinking (the collapsed, timed thinking section and its scoped safety message):
  https://support.claude.com/en/articles/10574485-using-extended-thinking.
- OpenAI's ChatKit reference (workflow summaries collapsed by default with a duration, levelled notices kept apart from
  answers): https://openai.github.io/chatkit-python/.
- Emil Kowalski's writing on interface motion (https://emilkowal.ski/ui) and Apple's Human Interface Guidelines on
  motion and accessibility.
- Some details of the two chat products came from memory or third-party teardowns and were not verified; Weft takes
  their patterns only, never their strings or assets.
