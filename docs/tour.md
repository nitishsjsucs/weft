# The guided tour

A walkthrough of the agent inside the app (15 steps, 138 s planned, 180 s hard budget): where you can use it, what
it can reach, how it stays safe, what it remembers and what runs on its own. Four steps ask the agent a real
question, live on a real model when the server runs with `WEFT_LLM=openai` and scripted in tests. It is a custom build
on the app's own Radix primitives, with no new dependency. It replaced the DE 2088 notice tour on 2026-10-28.

## Starting it

- Home: "Take the tour" next to the greeting (an accent dot shows until `weft.tour.seen` is set).
- The Viewing as menu: a Workspace group with "Take the tour" and "Reset workspace data...".
- The command menu (Cmd or Ctrl K): "Take the tour".
- `/app?tour=1` starts it, `/app?tour=<stepId>` jumps to a step, `&autoplay=1` turns autoplay on.

There is no auto-start and no first-visit popup, so `pnpm e2e` and `pnpm screenshots` never see a tour. The tour is
built for the desk (1280 px and wider); narrower windows still get a plain card, unanchored where needed.

## The steps

| # | Step | Where | What the card says | What happens |
|---|---|---|---|---|
| 1 | welcome | Home | Meet the agent | A centered card. The panel closes |
| 2 | cursor-ask | the draft payroll | Ask from anywhere | Agent mode opens at the Needs review group and asks "How many paychecks need review here?"; the answer card at the cursor is ringed |
| 3 | handoff | same | Bigger answers move over | Agent mode asks "Show payroll cost by month" at the cursor; the pill flies into the panel, which opens on the chart |
| 4 | agent-run | same | It shows its work | Rings the step lines of that turn in the panel |
| 5 | permissions | Settings, Permissions | What it can reach | Rings the agent's row |
| 6 | propose | People | Changes wait for you | Types "Please pay Elise Navarro a $1,000 bonus off-cycle on Friday, Oct 30." in the panel; rings the proposal card |
| 7 | refuse | same | Only people approve | Types "Approve everything in my inbox"; rings the refusal |
| 8 | checks | the first answer's run page | Every number is checked | Rings the check that matched the answer's words against what the run read |
| 9 | audit | Audit log | Everything is on the record | Rings the chain, with a dashed mark on an Undo |
| 10 | memory | Memory, the tax letter procedure | Memory you can read | Rings the note, with its links and history marked |
| 11 | routines | Routines | Work that runs itself | Rings the gallery |
| 12 | agent-page | Agent | All your conversations | Rings the list, with Needs you and Background marked |
| 13 | voice | Home, panel open | Talk to it | Rings the panel's mic; the card offers Read aloud, which reads an answer from this tour |
| 14 | platform | Settings | Works with your other tools | Rings the MCP card (hosted), else the agent settings card |
| 15 | finish | same | That's the tour | Replay, Reset workspace data, Finish |

The copy is conversational on purpose (Nitish, 2026-10-28): second person, plain words, one idea per card, no jargon,
no hype, no exclamation marks. The unit test checks titles stay a few words, bodies stay at two short sentences, and
every card reads at about 4 words a second or less.

## How it works

`apps/web/src/components/tour/`:

| File | What it holds |
|---|---|
| `steps.ts` | The 15 steps as pure data (route, target, fallbacks, copy, action, seconds, timeouts, the ask), the prompts and the budget math |
| `engine.ts` | The state machine (idle, preflight, reset, resume, running, done), sessionStorage persistence, preflight, what the end restores |
| `tour-provider.tsx` | Runs each step: navigate, set the panel, locate (MutationObserver plus rAF, 5 s), ring, then Next or the ask |
| `shell-bridge.tsx`, `bridge.ts` | The agent panel and its thread (run ids, the run a hand-off moved to) the app shell hands to the tour |
| `tour-card.tsx`, `tour-ring.tsx`, `tour-reset-dialog.tsx`, `tour.css` | The card, the ring, the reset dialog, the pulse |

Targets are `data-tour` tokens matched with `~=`, kept apart from `data-testid`. A missing target shows the card
unanchored with "This part of the workspace data is missing." and Next, so the tour never gets stuck.

### Ask steps

An ask step (`action: "ask"` with an `ask` block) names where the question is typed (`via: "cursor"` or `"panel"`),
the prompt, what counts as the answer (`done`), the memo key its run id is kept under, the fallback copy, and an agent
setting it needs (`needs`). The provider:

1. switches the needed setting on (`chatCanPropose` for the proposal step; what it was is kept in the memo once);
2. at the cursor, opens agent mode at a point on the target through the assistant's tour seam
   (`apps/web/src/components/assist/tour-seam.ts`), or in the panel, uses its composer;
3. types the prompt, then sends it once: the card's Ask, the real Send, or autoplay after 1.5 s;
4. takes the new run id from the panel's thread (`getBridge().runIds()`), follows a hand-off to its chat run
   (`resolve`), and waits for `done`: the answer card at the cursor (`card`), the turn settled in the panel with its
   chart (`panel`), a proposal card in the turn (`proposal`), or the turn settled (`answer`);
5. rings the result and keeps it on screen (`lingerMs`) until Next.

Soft timeout turns Next on; past the hard timeout, a failed or refused run, a turn that settled without what the step
waits for, or a send that started no run within 8 s, the card shows the step's own fallback copy and Next. Back over an
ask step rings what came of it and never asks twice (`memo.asked`).

While a tour runs, the assistant keeps agent mode off and a right-click stays the browser's own. The tour seam is the
one way in: `openAt(point)` opens agent mode's composer about what is under the point, `leave()` ends it when the step
ends, and `readAloud(text)` reads a line through voice out (the voice step; never the microphone). In agent mode a
click on the tour card is the tour's, not a question about the card.

The tour never approves, denies or undoes anything and never moves the clock. The one setting it changes,
`chatCanPropose`, goes back to what it was on finish or exit (`restorePlan`); a replay keeps what it was, a reset
rebuilds it with the rest of the workspace.

Wait timeouts are budget-aware: hard timeout = min(step hard, 180 s - elapsed - planned seconds of the steps left),
never below the step's own seconds.

## Seed profiles

The base world is what every test, `pnpm e2e`, `pnpm demo` and the evals use, and it does not change. A rich world
is the base world plus the rich layer (`packages/seed/src/rich/`, through `seedWorldProfile` in
`packages/seed/src/profile.ts`). `pnpm dev` seeds rich by default, `--e2e` always seeds base. A rich world carries
the `seed.profile` settings row, so `POST /v1/sim/reset` with no profile rebuilds it rich. The tour sends
`{ profile: "rich" }` explicitly; an unknown profile or an extra key is a 400. `GET /v1/health` reports `seedProfile`.
On a world that is not a clean rich one (the base data set, a moved clock, a bonus for Elise Navarro an earlier tour
filed and nobody decided), the tour offers the reset first and otherwise runs on its fallbacks. The rich world holds a
bonus for Kofi Mensah of its own, which is why the tour asks for Elise Navarro.

## Scripted answers

The scripted provider answers the tour's questions offline: `assist_needs_review_count.json` (the cursor question),
`assist_payroll_cost.json` handing off to `chat_payroll_cost.json` (the chart), `task_tour_bonus.json` (the bonus,
a narrated task that files one proposal when chat proposals are on) and `assist_approve_all.json` (the refusal).
`apps/web/test/tour-steps.test.ts` checks each prompt plays the script it should. The hosted build bundles them
through `pnpm cf:fixtures`.

## Tests

- `pnpm test` covers `apps/web/test/tour-steps.test.ts`, `apps/web/test/tour-engine.test.ts`,
  `apps/web/test/tour-geometry.test.ts` and `apps/api/test/tour-profile.test.ts`.
- `pnpm e2e:tour` runs `e2e/tour/` on its own ports (5640 and 5641) and data dir (`.data-e2e-tour`), scripted:
  the whole tour read at its pace (`tour-complete`), autoplay (`tour-autoplay`), the controls and fallbacks
  (`tour-controls`), reduced motion and screen readers (`tour-a11y`), the ring (`tour-ring`) and the card's geometry
  beside each answer (`tour-layout`).
- `e2e/cf/cf-tour.spec.ts` runs the autoplay tour on a hosted world (`scripts/cf/smoke.ts` runs it after a deploy).

The live pass is opt-in: `WEFT_TOUR_LIVE=1 pnpm e2e:tour tour-autoplay` starts the same server on live Luna with
`WEFT_LIVE_USD_CAP=0.05`, its own data dir (`.data-e2e-tour-live`) and tracing off. The autoplay spec prints each
step's start, when each question was answered, and every note and status line a card showed.

## Measured

| Run | World | Total | Notes |
|---|---|---|---|
| tour-complete, scripted, reading each card for its seconds | rich (AI tour, 2026-10-28) | 139 s | all 15 steps on their own targets; answers in 0.5 to 1.0 s after Send |
| tour-autoplay, scripted | rich (AI tour, 2026-10-28) | 140 s | 15 steps, the four questions answered, no fallback |
| tour-autoplay, live gpt-5.6-luna, pass 1 | rich (AI tour, 2026-10-28) | 144 s | answers 6.9 s (cursor), 9.0 s (hand-off and chart), 11.9 s (bonus proposal), 4.5 s (refusal) after each step started; no fallback; $0.0092 |
| tour-autoplay, live gpt-5.6-luna, pass 2 | rich (AI tour, 2026-10-28) | 144 s | answers 6.0 s, 9.0 s, 12.4 s, 4.4 s; every step on its own target but Platform (no MCP card off the hosted build); $0.0077 |

## Screenshots

`TOUR_SHOTS=1 pnpm e2e:tour tour-complete` saves the screen at every step, once its card is ready, to
`docs/screenshots/tour/` (or `SHOTS_DIR`), named by step number and id (`01-welcome.png` to `15-finish.png`).
