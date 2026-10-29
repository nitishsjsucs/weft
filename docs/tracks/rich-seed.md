# Track rich-seed: data on every screen

Branch `feat/rich-seed`, cut from main at 8e626f0 and kept current with main. The ask (2026-10-18): "make sure nothing
is empty, I want data everywhere", without moving a test, an e2e run, an eval world digest or a golden number.

## The two profiles

- `WEFT_SEED_PROFILE=base|rich` (`packages/seed/src/profile.ts`). `seedWorldProfile(target, "base")` is exactly
  `seedWorld()`; `"rich"` runs `seedWorld()` and then the rich layer in `packages/seed/src/rich/`.
- `pnpm dev` seeds rich by default (`--profile base` opts out). `pnpm dev --e2e`, `pnpm e2e`, `pnpm test`, `pnpm demo`
  and the eval worlds always use base. `pnpm demo:scenario` resets to the running world's own profile (rich under
  `pnpm dev`; `--profile base` opts out). The seed CLI defaults to base.
- A rich world carries a `seed.profile` settings row (base worlds carry none, so the base digest is unchanged).
  `POST /v1/sim/reset` rebuilds the world with the profile it was seeded with, or the one in `{ profile }`.
- Base digest: unchanged by the rich layer (`950933e7ed6a...10d9` when this track landed; re-pinned on 2026-10-23 to
  `dca6930b3d5e...c6c4` by the clean-workspace copy change, and on 2026-10-28 to `2be8bebc761c...466a` when the payroll
  engine began counting each health plan's employer share), checked by `packages/seed/test/digest-hosted.test.ts` and the
  eval suite's pinned digests. The rich digest is the same on every seed; it is not pinned, so the layer can grow.

## Rules the layer keeps

- Planted proposals take their risk class from the command, and cards come from the command's own preview
  (`Layer.preview`), so a seeded card reads like the live one for the same call. Since 2026-10-23 the waiting cards
  (the Oct 30 submit and the rest) are the recorded showcase runs' own, not planted.

- It only adds rows. Planted rows are byte-identical to base: the three processed Weft pay runs (Sep 15, Sep 30 and
  Oct 15) and their paychecks, every current worker's YTD ledger, the base expenses, time-off requests and ledger,
  Noor's offer (less the send records it completes), the NY DOL notice, the draft filings and calendar items, workers
  `wrk_0001` to `wrk_0051` and the open October reconciliation. The exceptions are base rows a year of history would
  contradict, each asserted in `profile.test.ts`: Owen Mercer and Jonah Pell are offboarded; the opening time-off
  balances (dated Oct 15 in base) are dated Jan 1, where the history starts, and held to the policy's cap; Lucy
  Harrow's Oct 23 day off (`tor_0006`, decided at the seed instant in base) was asked for two weeks ahead and reads
  taken; the 2027 open enrollment elections are dated inside the window, and Mira Delgado, whose new-hire election is
  still open, has not started the 2027 one; base workers are dated 21 days before their start; the base world's one
  action (the NY raise, `act_0001`) keeps its ids and contents but takes its place in the time-ordered log, and every
  reference to its seq moves with it.
- Where the history changes what the engine owes a planted row, the layer runs the engine's own code as of that moment:
  the Oct 30 draft is the engine's recompute (the claims approved before it was created ride it, Owen Mercer's final
  pay dropped him, the approved leave in its period puts its lines on), Owen's final pay is `offboarding.final_pay`,
  and Kofi Mensah's life event is `benefits.report_life_event` and `benefits.elect_in_window` run as him.
- Ids come from the app's id counters, instants are fixed and before the seed time (Mon Oct 26 2026 8:30 PT), and
  nothing calls a model. Until 2026-10-23 agent runs were scripted-provider transcripts at $0.00; since then every run
  is a real one, recorded once on the live model and replayed from `rich/showcase.json` (below).
- Names of record carry no suffix, every domain is `*.example`, and documents, mail and notices read as the company's own (2026-10-23: the `(demo)` suffix, the DEMO DOCUMENT line and the SIMULATED notice headers were removed).
- Domain math holds: imported runs equal each worker's YTD import code by code and satisfy the SPEC 7.4 totals
  identities; time off is drawn through ledger `use` rows with a balancing import per policy dated with the opening
  balance (the part over the cap on the days the usage frees room), so Available today is the base import and every
  as-of balance of 2026 is between zero and the cap; contractor payouts convert at the fixed FX table and land two
  business days after booking.
- Decisions follow the engine's rules: time-off history is routed by core `routeRequest` with its reasons, and no one
  decides their own request or claim (Nitish's go to Sam, the HR manager, and Theo, the payroll admin). Reconciliation,
  disputes and the open enrollment window are the commands' own runs (`runDirect` at the instant they happened).

## What the layer adds, by part

| File | Adds |
| --- | --- |
| `rich/index.ts` | The past payrolls Theo submitted and the NY rate update (applied when the notice was resolved, Feb 16) on the action log, decided and pending proposals with a hash-chained approval audit, hand-offs, about 215 hash-chained actions in time order, time-off history (136 requests from January to August; 2 people out on Oct 26), onboarding checklists and signed documents (a waiver record for everyone with no enrollments), the July leaver, Owen Mercer's completed case and Jonah Pell's open resignation, contractor payouts, the returns the previous provider filed, more notices, this year's IRS deposit schedule notice and its hand-off, the 2023 registrations, Kofi Mensah's life event, memory pages with wiki links and 30-plus memory commits |
| `rich/motion.ts` | Offers in draft, viewed, accepted, expired and voided states with outbox mail and background checks, logged as `documents.create_offer` and `documents.send_offer` (Tess's and Marisol's as the Greenhouse import, `integrations.record_delivery` and `integrations.record_ats_hire`); Elias Brandt, Hardware, starts Nov 30, at 4 of 7 (benefits wait for the new-hire window that opens on the first day), with the W-4 and DE 4 on file; 18 paid expense claims; Greenhouse deliveries and sync items; the August and September reconciliations (stored invoices, benefits.reconcile runs, one finding in August and two in September, one disputed by email); device orders; contractor accounts, tablets and agreements |
| `rich/portal-hires.ts` | Odette Marsh, NY, starts Nov 2, 7 of 7 with a bank account, benefits elected in the portal, a home office claim declined because it was bought before the start date, and the NY harassment prevention course; Tobias Wren, CA, starts Nov 30, 2 of 7; their offers, mail, checks and devices |
| `rich/turnover.ts` | Six 2026 joiners and leavers (three summer interns, a seasonal Austin Yard technician, a quality inspector and a sales hire), each inactive with documents, a finished checklist, suspended accounts, a completed offboarding case (the COBRA notice emailed to the enrolled ones) and an engine-computed YTD import; the July leaver gets his import here |
| `rich/pay-history.ts` | 16 imported Jan to Aug runs and two California final pay runs (dismissal runs on the last day), each paycheck the engine's own result for its period, so the paychecks add up to each worker's YTD import code by code; the paid claims ride the run that reimbursed them (outside gross and net, inside the totals; the one past 60 days, found by its ACCOUNTABLE_WINDOW check, is a taxable reimbursement earning on top of the salary); monthly federal deposits, due on business days |
| `rich/showcase.ts` and `rich/showcase.json` | The showcase runs (2026-10-23): eight recorded conversations and the routine runs the world needs, with everything they wrote, replayed as the last step (README "The showcase runs"; `pnpm seed:record-showcase` records them) |

Jan to Aug runs are shown as Imported (`taxDataVersion "imported"`, no approver, no bank batch): the base seed says
Larkspur ran payroll on a previous provider until Aug 31, so Weft never ran them.

## Story beats left for the tour

DE 2088 is not delivered, the October reconciliation is not run, the 8 expenses are still in review, Noor's offer is
still Sent, Colorado is not registered (no registration is planted: accepting Noor's offer files both, per tax account),
and the pay_2026_10_30 submit waits for Theo (its proposal has `subjectHash: null`, so approving it runs the submit
fresh). `pnpm demo:scenario` resets to the world's own profile and counts these seeded pending proposals as clean; it
refuses only a pending proposal newer than the seed.

## App changes that came with the data

- Home and Payroll fetch every run, so a year of history no longer hides the open draft; Payroll lists newest first
  with an Imported badge. Home counts time off from today, shows the time-off decisions routed to the viewer beside
  Approvals waiting, and shows a manager (Imani) a Your team card: reports out today, decisions for her, approved
  time off ahead and the hires joining her team.
- The run view has a not-found state. The agent panel has page-aware prompts and recent answers.
- A contractor's Pay and tax tab describes the payment rail and the W-8BEN instead of the paycheck block.
- Settings drops the "come next" line and links Permissions, Integrations and Routines.
- The audit table no longer needs a sideways scroll at 1440 px (the Summary column takes the free width, the
  command wraps, the run id truncates).
- Portal: training calls the API as the portal persona, so a new hire no longer sees or completes Nitish's course.
  The portal's time off is the Request time off section in `components/portal/w4-people.tsx` (balances, the form
  and the person's own requests from `GET /v1/portal/time-off`); the wave 3 slot `components/portal/time-off/section.tsx`
  stays empty on purpose so there is one section, not two.
- Chain status after a restart: an API process that did not seed found the memory repo lazily and never read its
  chain head, so once anything read memory, verify reported a git lag of the whole log ("Chain broken" on the audit
  page). Base worlds hid it (a lag of 1 is tolerated). `ensureRoot` in `packages/executor/src/memory/store.ts` now
  reads the head when it finds the repo.

## Tests

- `packages/seed/test/profile.test.ts`: base equals `seedWorld()`; rich is deterministic, its planted rows equal base,
  the action chain verifies with no git lag, imported gross equals the YTD import per worker, every 2026 departure is
  an inactive worker with a completed case and imported pay, there are hires before October in four or more months,
  reimbursements on imported runs equal their paychecks, the totals identities hold and no paid claim is unlinked.
- `apps/api/test/rich-portal.test.ts`: new-hire personas at 0, 2, 4 and 7 of their checklist (taken by their offer letter); the policies the portal's time-off section
  offers NY and CA hires; the persona's own claim and training; a second process on the same rich data keeps the
  chain valid after a memory read.
- `apps/api/test/sim-reset-profile.test.ts` and `tests/demo-scenario.test.ts`: reset keeps or picks the profile.
- `e2e/rich-data.spec.ts` (`pnpm e2e:rich`, `playwright.rich.config.ts`): seeds rich fresh, visits every audited
  route, clicks each top-level tab and fails on an empty-state line or missing content; checks the Reports hires,
  departures, reimbursements and contractor series through the API, the audit table's overflow, a manager's Home and
  Odette's portal (time off, NY training, her claim).

Run it on other ports with `WEFT_RICH_WEB_PORT`, `WEFT_RICH_API_PORT` and `WEFT_RICH_DATA_DIR`.

## Known gaps

- Headcount in Reports starts at 45 plus the leavers in January, not about 38: the base YTD import puts the 45 current
  employees on payroll from Jan 1, and their start dates are planted. The joiners and leavers give the hires and
  departures chart its curve instead.
- The device status enum has no repair or returned state, so a leaver's returned laptop is told in the offboarding
  step, not on IT. The base laptops are all one model; the rich layer adds a workstation, field tablets and a
  delivered laptop for the new hires.
- Most routines stay disabled: enabling them in a dev world would spend on live runs. Until 2026-10-23 every routine
  the gallery shows had a scripted past run; since the recorded showcase runs replaced them, the routines the world
  needs have real runs and the rest read "Last run: none yet". The folded `rt_compliance_notices` is left out of
  `GET /v1/routines` (`?include=retired` returns it).
- Odette's home office claim calls itself a pre-start equipment stipend. The policy engine blocks an expense
  dated before the start date as outside employment, so its stored checks are the engine's and Nitish declined it. The
  profile test fails any other claim dated before its worker's start.
- Resolved reconciliation findings (the carrier credited them on the next invoice) carry that in their detail: the
  engine has no resolve command, and a re-run of the month on its stored invoice would reopen them. October stays
  un-run.
- An as-of balance before a request was approved still counts the approved days after the date as held, as the
  engine's ledger sum does; the history adds no accruals between the opening balance and today.
- Base chat messages are re-dated in the rich layer to the day each one talks about (Ana and Ben's welcome on Oct 1,
  the Oct 15 settlement on Oct 15); a channel lists in time order.
- Workday stays unsynced on purpose: a sync hands People, Compensation and Time off to Workday.

## Demo round 2 (dp/r2-data-and-seed)

- Greenhouse: the seeded sync items use the engine's detail shapes (`label`, `weft_value`, `vendor_value`,
  `offer_version`, `application_ref`), so step 19 reads "Start date changed in Greenhouse (offer version 2): Weft has
  Nov 16, 2026, Greenhouse has Nov 23, 2026" on Marisol Quint's offer, and Take Greenhouse value applies a date.
- Offers: every sent, viewed, accepted, expired or voided offer's letter and agreement come from core's
  `offerLetterFor` and `confidentialityText`, as `documents.send_offer` writes them. Only accepted offers have a
  background check; the follow-up routine names Tobias Wren's pending check (estimate Oct 30).
- Routine runs: every seeded run of a cron routine sits at a slot its own cron produces (`cronSlot` reads the PREBUILT
  trigger) with the engine's `cron:<slot>` ref; event routines carry `event:<name>:<subject>`. (Since 2026-10-23 the
  recorded runs keep the same rule for their cron runs, and the rest are a person's Run now with a `manual:` ref.) The Austin office laptop
  routine names Lucia Ferrante, its one Austin hire; the life-event routine reads a closed marriage window.
- Owen Mercer: his last day (Oct 23) is planted in base; the rich layer offboards him as the engine does: he resigned
  on Oct 9, Theo ran his final pay on Thu Oct 22 (`offboarding.final_pay`: a dismissal run paying Fri Oct 23 with his
  wages through the last day and his unused vacation, which also dropped him from the Oct 30 draft), and at close of
  business on Oct 23 his accounts were suspended in Weft and the identity provider, the laptop locked, the COBRA notice
  emailed to his personal address and his enrollments ended through Oct 31. The case is complete and he is inactive,
  so Home, People, Offboarding and Reports agree on 47 employees.
- Benefits in the imported history: the salaried leavers (Rafael Ostrander, Wen Talbot, Dorian Pike) carry their
  enrollments, 401(k) included, on their imported paychecks until they leave; the enrollments end through the month
  of the last day. Employer benefits per month now move with them. Since 2026-10-28 the engine counts each health
  plan's employer share, so imported paychecks carry it too.
- The July leaver (Rafael Ostrander, California) was paid on a dismissal run on his last day, Jul 17, as California
  requires; offboarding step details read days and name accounts as IT names them (Google Workspace, Team chat); the
  quality inspector leaver is Wen Talbot, not a second Calloway.
- Audit log: the layer writes the whole log in time order (`Layer.flushActions`), the base world's one action (Lena's
  raise, Oct 9) included at its time-ordered seq, and the pay rate, the Oct 30 flag evidence and the memory timeline
  bullet cite that seq. The page lists by time (`GET /v1/actions?order=time`), shows each row's #, has Show older, and
  an `#audit-N` link pages back until that row has loaded.
- Not done here: the Weekly people digest description still reads "9:00 PT"; the routine rows are in every eval world,
  so that word moves all 110 eval digests and waits for a deliberate re-pin.

## Leftovers (fix/data-leftovers, 2026-10-28)

- Offers, Greenhouse imports and offboarding cases are logged under the registry's own commands
  (`documents.create_offer`, `documents.send_offer`, `integrations.record_delivery`, `integrations.record_ats_hire`,
  `offboarding.terminate`), with the commands' arguments and summaries; the deliveries carry Greenhouse's action names
  and are written in the order Greenhouse sent them. `people.create_worker` (the 2026 hires) is still not a registry
  command: no command creates a worker without an offer.
- The returns for periods before Weft's first payday (the 2025 annual returns, the 2026 first and second quarters)
  were filed by the previous provider: accepted records with their due dates, filing dates, confirmations and, for
  2026, the return the imported runs give, with no Weft prepare or file action and no agency mail from Weft.
- Time-off history ends Aug 31: Weft's processed runs (Sep 1 to Oct 15) carry no leave lines, so no day off falls
  inside them. A cancelled request was withdrawn while pending and has no decider.
- Everyone whose onboarding benefits selection is done has enrollments or a signed Benefits election recording the
  waiver (eight base employees, Jonah Pell among them, and the leavers who were never enrolled).
- Completed leavers hold suspended accounts (Workspace and chat, GitHub in engineering and hardware) mirrored in the
  identity provider, and their step details are the engine's words; every COBRA step that says emailed has its
  `cobra_notice` email from core's template.
- Kofi Mensah reported his marriage from his own portal sign-in (`benefits.report_life_event` records the employee
  as the reporter) and chose no change in the window. His sign-in is an employee's, not a new-hire persona, so it is
  not in the Viewing as menu and has no new-hire portal.
- Hand-off reasons and expense reason codes are values of their enums: the late claim paid as taxable wages has no
  reason code (approve_taxable records none).
- Elias Brandt starts Nov 30, so Hardware's team on Ruth Okoro's Nov 23 to 25 request is 9, and
  `time_off.team_calendar` and a recheck of `tor_0003` give its stored check, 3 of 9 out (33.3%).
