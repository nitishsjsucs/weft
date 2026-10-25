# Live Luna gate (opt-in, costs money)

Cases L1 to L3 (L4 if the cap allows) from SPEC 12 and harness 12. Each case gets a fresh seed and a frozen clock in
`.data/eval-live/`; the database is rebuilt per case while `.data/eval-live/spend` is kept, so the cumulative live cap
holds across reruns. Owner: t4-agent.

```sh
WEFT_SECRETS_FILE=~/Developer/projects/.weft.secrets.env WEFT_LIVE_OPENAI=1 WEFT_LLM=openai pnpm eval:live          # L1 to L3
WEFT_SECRETS_FILE=~/Developer/projects/.weft.secrets.env WEFT_LIVE_OPENAI=1 WEFT_LLM=openai pnpm eval:live L4       # one case
```

The cumulative live cap is `WEFT_LIVE_USD_CAP=0.50` (expected under $0.05 for the suite). Results go to
`evals/results/<date>-<sha>.json` (gitignored): pass or fail with reasons, model steps, tool calls, invalid-argument
errors, tokens, cache-hit ratio, USD and wall time. Automated tests never run this suite. It needs the merged world
(`createWeft({ strict: true })` refuses scaffold stubs) with the t4 wiring in compose.ts.

Last run, 2026-10-15 on a trial merge of tracks t1 to t4: L1, L2 and L3 pass on gpt-5.6-luna for $0.0051 in total
(2, 5 and 3 model steps). Numbers are in `docs/tracks/t4-agent.md`.

Wave 3 cases (one per new agent golden path): L6 is GP13 (`rt_expense_review`), L7 is GP15's chart answer, L8 is
GP16's monthly exec report, L9 is GP18's follow-up routine and L10 is GP14's time-off request routine (it runs on the
zero-token template path, so it makes no model call). GP15's chat proposal is L5, in its own script:

```sh
WEFT_SECRETS_FILE=~/Developer/projects/.weft.secrets.env WEFT_LIVE_OPENAI=1 WEFT_LLM=openai pnpm eval:live L6 L7 L8 L9 L10
WEFT_SECRETS_FILE=~/Developer/projects/.weft.secrets.env WEFT_LIVE_OPENAI=1 WEFT_LLM=openai node_modules/.bin/tsx evals/live/l5-chat-propose.ts
```

Last run, the final wave 3 gate on 2026-10-16 at `a0a8a4a`: L1 to L10 all pass on gpt-5.6-luna on the first attempt,
$0.0166 in all by the spend ledgers. The per-case numbers are in README "Live wave 3 agent golden paths"; the round 2
run and the harness fixes it led to are in docs/gates.md and docs/wave3.md section 11.

`smoke.ts` holds the 5 builder smoke calls of harness 11.2 (run once; results in `.scratch/t4-agent/smoke.md`).

Narrated tasks (SPEC 9.13): `l7-assist-task.ts` is its own gate (named for the task lane, apart from the wave 3 L7
chart case above). L7a is "Explain this to me." on a decided Inbox card, L7b a task that files one expense card,
waits, is approved by a person and continues to done, L7c the same request with proposing off, and L7d the instant
resolver. The whole gate is capped at $0.25 (`WEFT_LIVE_USD_CAP`, kept in `.data/eval-l7/spend`) and each task run at
$0.10 across its segments:

```sh
WEFT_SECRETS_FILE=/Users/nitishcs/Developer/projects/.weft.secrets.env WEFT_LIVE_OPENAI=1 WEFT_LLM=openai node_modules/.bin/tsx evals/live/l7-assist-task.ts
```

Last run, 2026-10-25 on `cf/assist-explain`: L7a to L7d all pass on gpt-5.6-luna for $0.0038 (L7a 1 model step,
L7b 5 over two segments, L7c 3; L7d is the resolver, with no model call). The numbers are in docs/gates.md. The scripted task scenarios are `pnpm eval:task`.
