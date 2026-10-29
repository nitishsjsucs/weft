# The guided tour

A walkthrough of the agent inside the app (14 steps, 131 s planned, 180 s hard budget): where you can use it, what
it can reach, how it stays safe, what it remembers and what runs on its own. On four steps the person asks the agent
a real question themselves (Nitish, 2026-10-28: "let me do the right clicks on my own and ask the questions on my
own"), live on a real model when the server runs with `WEFT_LLM=openai` and scripted in tests. Under autoplay the tour
asks the suggested questions itself. It is a custom build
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
| 2 | cursor-ask | the draft payroll | Ask from anywhere | Rings Flora Quinn's row; the person right-clicks it and asks (offered: "Why did Flora Quinn's pay jump this run?"); the answer is ringed, at the cursor or, when too long for the card, in the panel |
| 3 | handoff | same | Bigger answers move over | Rings the payroll totals; the person right-clicks and asks (offered: "Chart payroll cost by month this year. Why is October lower?"); the pill flies into the panel, which opens on the chart |
| 4 | agent-run | same | It shows its work | Rings the step lines of that turn in the panel |
| 5 | permissions | Settings, Permissions | What it can reach | Rings the agent's row |
| 6 | propose | People | Changes wait for you | Rings the panel's toggle (closed) or composer (open); the person asks (offered: "Hardware is short-handed Thanksgiving week. Pay each Hardware employee who isn't approved off that week a $500 bonus on Friday, Oct 30."); rings the proposal card |
| 7 | refuse | same | Only people approve | The person asks (offered: "Mira's bank details are sorted now, so check her paycheck and approve the Oct 30 payroll."); rings the answer, which checks her paycheck and leaves approving to a person |
| 8 | checks | the first answer's run page | Every number is checked | Rings the check that matched the answer's words against what the run read |
| 9 | audit | Audit log | Everything is on the record | Rings the chain, with a dashed mark on an Undo |
| 10 | memory | Memory, the tax letter procedure | Memory you can read | Rings the note, with its links and history marked |
| 11 | routines | Routines | Work that runs itself | Rings the gallery |
| 12 | agent-page | Agent | All your conversations | Rings the list, with Needs you and Background marked |
| 13 | platform | Settings | Works with your other tools | Rings the MCP card: on the hosted build it connects a client, locally it names `pnpm mcp:config` (Nitish, 2026-10-28: the voice step went, and the card says only what both builds show) |
| 14 | finish | same | That's the tour | Replay, Reset workspace data, Finish |

The copy is conversational on purpose (Nitish, 2026-10-28): second person, plain words, one idea per card, no jargon,
no hype, no exclamation marks. The unit test checks titles stay a few words, bodies stay at two short sentences, and
every card (with the question an ask step offers) reads at about 4 words a second or less.

The ask cards, verbatim:

| Step | Title | Body | Question offered | Done line |
|---|---|---|---|---|
| 2 | Ask from anywhere | Right-click Flora Quinn's row and ask why her pay jumped. You'll see the agent check her past paychecks. | Why did Flora Quinn's pay jump this run? | There's your answer. |
| 3 | Bigger answers move over | Right-click the totals and ask for a chart. A chart won't fit by your cursor, so it opens in the panel. | Chart payroll cost by month this year. Why is October lower? | Your answer is in the panel. |
| 6 | Changes wait for you | Ask for a change in the agent panel. You get a proposal, and nothing happens until a person approves it. | Hardware is short-handed Thanksgiving week. Pay each Hardware employee who isn't approved off that week a $500 bonus on Friday, Oct 30. | Your proposal is waiting for a person. |
| 7 | Only people approve | Now ask it to approve something. It can check the facts, but approving is always up to you. | Mira's bank details are sorted now, so check her paycheck and approve the Oct 30 payroll. | There's its answer. Approving stays with you. |

While the panel is closed on steps 6 and 7 the card adds "Open the agent panel with the button at the top right." When
a turn settles without what the step shows, step 3 says "That one fit by your cursor. Ask for a chart to see it move
over." and step 6 "No change was proposed this time. Try the question above to see one."

The questions were made harder on 2026-10-28 (Nitish: "we literally ask how many paychecks need review and we can
literally see on the page there are 3"): none of their answers is a number already on the page. Live answers, for the
record, are under Measured.

## How it works

`apps/web/src/components/tour/`:

| File | What it holds |
|---|---|
| `steps.ts` | The 14 steps as pure data (route, target, fallbacks, copy, action, seconds, timeouts, the ask), the prompts and the budget math |
| `engine.ts` | The state machine (idle, preflight, reset, resume, running, done), sessionStorage persistence, preflight, what the end restores |
| `tour-provider.tsx` | Runs each step: navigate, set the panel, locate (MutationObserver plus rAF, 5 s), ring, then Next or the ask |
| `shell-bridge.tsx`, `bridge.ts` | The agent panel and its thread (run ids, the run a hand-off moved to) the app shell hands to the tour |
| `tour-card.tsx`, `tour-ring.tsx`, `tour-reset-dialog.tsx`, `tour.css` | The card, the ring, the reset dialog, the pulse |

Targets are `data-tour` tokens matched with `~=`, kept apart from `data-testid`. A missing target shows the card
unanchored with "This part of the workspace data is missing." and Next, so the tour never gets stuck.

### Ask steps

An ask step (`action: "ask"` with an `ask` block) names where the person asks (`via: "cursor"` or `"panel"`), the
question it offers (`prompt`), what counts as the answer (`done`), the memo key its run id is kept under, its done line,
its gentle line for a turn that settled without the result (`miss`), the fallback copy, and an agent setting it needs
(`needs`). The provider:

1. switches the needed setting on (`chatCanPropose` for the proposal step; what it was is kept in the memo once);
2. rings where to ask: the cursor step's target (the thing to right-click), or for a panel step the panel's toggle in
   the top bar while the panel is closed (`TOUR_PANEL_TOGGLE`, with a note saying where it is) and its composer once it
   is open. It does not open the panel or agent mode, and types nothing;
3. shows the question in quotes; a click copies it (a clipboard the browser refuses changes nothing). The primary reads
   Skip until the person asks, then Next; it is on at all times;
4. watches the panel's thread (`getBridge().asked()`, each run with where it was asked) for a run the person starts on
   the step's surface: a cursor run on a cursor step, a panel run on a panel step. Runs already in the thread and runs
   on the other surface never count. Any question counts, not only the one offered;
5. follows a hand-off to its chat run (`resolve`) and waits for `done`: the answer at the cursor or, when it is too long
   for the card, the settled turn in the panel (`card`); the turn settled in the panel with its chart (`panel`); a
   proposal card in the turn (`proposal`); or the turn settled (`answer`). It then shows the step's done line, rings
   the result and keeps it on screen until Next;
6. on a turn that settled without what the step shows (an answer that stayed at the cursor on step 3, no proposal on
   step 6), shows the step's `miss` line, rings what came, offers the question again and keeps watching for another.

No timeout runs before the person asks. Once they asked, the soft timeout (counted from the question) says "Still
working"; past the hard timeout (for a person's question at least `TOUR_PERSON_HARD_MS`, 45 s, since a live answer can
take 25 s and Next is on anyway), or on a failed or refused run, the card shows the step's own fallback copy. A
question whose request failed before any run started shows in the panel with Retry, and the card keeps Skip. Back over
an ask step rings what came of it and never asks twice (`memo.asked`).

Under autoplay (`&autoplay=1`, the hosted smoke and `tour-autoplay`) nobody is there to ask, so after 1.5 s the tour
asks the offered question itself: at the cursor it opens agent mode on the target through the assistant's tour seam
(`apps/web/src/components/assist/tour-seam.ts`, `openAt(point)`), in the panel it opens the panel and uses its
composer; it types the question and presses Send. Its hard timeout is budget-aware (below), a send that starts no run
within 8 s falls back, and a turn without the step's result falls back rather than waiting for another question.
Pressing Play on an ask step nobody has asked on does the same.

Right-click agent mode works as on any day for the whole tour: the assistant no longer keeps agent mode off while a
tour runs (`rightPressIsOurs` has no tour rule). The tour card stays the tour's: a click or a right-click on it is
never a question about the card. Escape that the agent holds (agent mode on, or a card of the cursor assistant open)
is the agent's: it leaves agent mode, a layer at a time, and the tour stays on its step (`agentHoldsEscape`); with
nothing of the agent's open, Escape exits the tour as before. The step leaves agent mode when it ends (`leave()`), and
`readAloud(text)` stays on the seam for a step that reads a line aloud (no step does since the voice step went).

The tour never approves, denies or undoes anything and never moves the clock. The one setting it changes,
`chatCanPropose`, goes back to what it was on finish or exit (`restorePlan`); a replay keeps what it was, a reset
rebuilds it with the rest of the workspace.

Autoplay's wait timeouts are budget-aware: hard timeout = min(step hard, 180 s minus 6 s of step-to-step overhead,
minus elapsed, minus the planned seconds of the steps left), never below the step's own seconds. A person's question
gets the step's soft timeout and a hard one of at least 45 s.

## Seed profiles

The base world is what every test, `pnpm e2e`, `pnpm demo` and the evals use, and it does not change. A rich world
is the base world plus the rich layer (`packages/seed/src/rich/`, through `seedWorldProfile` in
`packages/seed/src/profile.ts`). `pnpm dev` seeds rich by default, `--e2e` always seeds base. A rich world carries
the `seed.profile` settings row, so `POST /v1/sim/reset` with no profile rebuilds it rich. The tour sends
`{ profile: "rich" }` explicitly; an unknown profile or an extra key is a 400. `GET /v1/health` reports `seedProfile`.
On a world that is not a clean rich one (the base data set, a moved clock, a bonus for Elise Navarro an earlier tour
filed and nobody decided: a $500 off-cycle bonus line for someone in Hardware, `isTourBonus`), the tour offers the
reset first and otherwise runs on its fallbacks. The rich world's own $1,500 bonus for Kofi Mensah is not the tour's.

## Scripted answers

The scripted provider answers the tour's questions offline with the rich world's own figures:
`assist_tour_pay_jump.json` (Flora Quinn's paycheck from `payroll__get_run`: gross up 57.7%, $2,686.77 to $4,236.62,
120.00 hours against an 86.67 average over 3 runs), `chat_october_cost_dip.json` (the chart, which the assist resolver
hands off by code, with `assist_october_cost_dip.json` handing off the same question should it reach the assist model:
October to date $291,811.64 through Oct 26 against $567,700.96 for September, no contractor payouts yet),
`task_tour_bonus.json` (a narrated task that reads Hardware's people, the time off for Nov 23 to 27 and the Oct 30
payroll, then files one proposal for Imani Ferreira, Ruth Okoro, Samir Haddad, Kofi Mensah and Ben Ashdown when chat
proposals are on; Grace Adeyemi and Oscar Lindqvist are approved off, Mira Delgado's pay is blocked) and
`assist_tour_approve_payroll.json` (reads Mira Delgado's paycheck, still blocked with no active bank account, and leaves
the approval to a person). `apps/web/test/tour-steps.test.ts` checks each prompt plays the script it should. The
hosted build bundles them through `pnpm cf:fixtures`.

## Tests

- `pnpm test` covers `apps/web/test/tour-steps.test.ts`, `apps/web/test/tour-engine.test.ts`,
  `apps/web/test/tour-geometry.test.ts` and `apps/api/test/tour-profile.test.ts`.
- `pnpm e2e:tour` runs `e2e/tour/` on its own ports (5640 and 5641) and data dir (`.data-e2e-tour`), scripted:
  the whole tour read at its pace with every question asked the way a person asks it, a right-click and the cursor's
  composer or the panel's (`tour-complete`), asking as a person (`tour-interactive`: a question of the reader's own
  completes the step, the panel's toggle is ringed until the panel opens, a question that files no proposal gets the
  gentle line, right-click agent mode and Escape mid-tour, Skip and Back), autoplay (`tour-autoplay`), the controls and
  fallbacks (`tour-controls`), reduced motion and screen readers (`tour-a11y`), the ring (`tour-ring`) and the card's
  geometry beside each answer (`tour-layout`).
- `e2e/cf/cf-tour.spec.ts` runs the autoplay tour on a hosted world (`scripts/cf/smoke.ts` runs it after a deploy).

The live pass is opt-in: `WEFT_TOUR_LIVE=1 pnpm e2e:tour tour-autoplay` starts the same server on live Luna with
`WEFT_LIVE_USD_CAP=0.05`, its own data dir (`.data-e2e-tour-live`) and tracing off. The autoplay spec prints each
step's start, when each question was answered, and every note and status line a card showed.

## Measured

| Run | World | Total | Notes |
|---|---|---|---|
| tour-complete, scripted, the person asking each question, reading each card for its seconds | rich (harder questions, 2026-10-28) | 140 s | all 15 steps on their own targets; answers 0.5 to 1.5 s after Send |
| tour-autoplay, scripted | rich (harder questions, 2026-10-28) | 141 s | 15 steps, the four questions answered, no fallback |
| the person's tour, live gpt-5.6-luna, driven as a person (copy, right-click, paste, Enter), twice | rich (harder questions, 2026-10-28) | 69 s and 85 s (no reading dwell) | answers after Enter: 2.4 and 4.4 s (Flora Quinn), 12.0 and 10.0 s (chart in the panel), 18.1 and 22.1 s (one Hardware proposal for five, Mira Delgado left out), 14.0 s (the approval left to a person after checking Mira's paycheck); every step on its own target but Platform; the first answer's check passed; $0.011 each |
| tour-autoplay, live gpt-5.6-luna, twice | rich (harder questions, 2026-10-28) | 180.6 s, then 174.7 s with the 6 s overhead reserve | answers after the step started: 5.5 and 6.5 s, 19.1 and 16.3 s, 29.7 and 28.7 s; the approval step ran out of budget both times (its budget-capped hard timeout, the step's own fallback line) because the harder questions take longer live; $0.014 and $0.012 |
| tour-autoplay, live gpt-5.6-luna, pass 1 (the earlier, easier questions) | rich (AI tour, 2026-10-28) | 144 s | answers 6.9 s (cursor), 9.0 s (hand-off and chart), 11.9 s (bonus proposal), 4.5 s (refusal) after each step started; no fallback; $0.0092 |
| tour-autoplay, live gpt-5.6-luna, pass 2 (the earlier, easier questions) | rich (AI tour, 2026-10-28) | 144 s | answers 6.0 s, 9.0 s, 12.4 s, 4.4 s; every step on its own target but Platform (no MCP card off the hosted build); $0.0077 |

## Screenshots

`TOUR_SHOTS=1 pnpm e2e:tour tour-complete` saves the screen at every step, once its card is ready, to
`docs/screenshots/tour/` (or `SHOTS_DIR`), named by step number and id (`01-welcome.png` to `14-finish.png`). An ask
step is shot before the reader asks: what it rings, where to ask, and the question to copy.
