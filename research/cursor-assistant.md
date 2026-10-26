# A cursor assistant for Weft (research, 2026-10-24)

**Status: built (phases 1 and 2), 2026-10-24, branch `cf/assist`; redesigned as one conversation with the panel,
2026-10-25 and 26, branch `cf/conversation`.** Section 8 lists what shipped first, where it lives and where it differs
from this design. Section 9 records Nitish's decisions of 2026-10-25 for the conversation redesign, and section 10
what was built for them; where they differ from sections 4 and 7 (above all 7.3, "what it does on its own"), they
win. Phase 3 (the eval tasks and a live measurement) is in place for the scripted provider; the live eval re-run for
prompt `as.r6` is still open.

Nitish asked for a feature like [cursor-buddy](https://github.com/leojuriolli7/cursor-buddy): an assistant that lives at the cursor and answers by pointing at something on screen, moving to another page, or showing a short answer in a popover next to the cursor. This note covers what cursor-buddy does, why Weft should borrow its ideas rather than its package, and a design that fits Weft's harness.

## 1. What cursor-buddy is

An MIT-licensed TypeScript package (React client plus a server handler on the Vercel AI SDK), small and young (3 stars, last updated 2026-05-07).

- **Push to talk.** Hold Ctrl+Alt, speak, release. Browser speech recognition first, server transcription (whisper) as a fallback.
- **Screen context.** While you talk it captures a screenshot and a token-efficient DOM snapshot of the visible page. Every visible, meaningful element gets an id such as `@12`, with its tag, text, key attributes and bounding box (`@8 button "Sign In" [type="submit"] [x=460 y=420 w=360 h=40]`).
- **The point tool.** The model answers in text and may call `point({ elementId, label })` once per reply. The client resolves `@12` from its snapshot registry and animates a second cursor along a bezier curve to the element's center, with a short label bubble.
- **Output.** A speech bubble at the cursor, spoken through browser or server text to speech, interruptible by pressing the hotkey again. Tool calls show as small bubbles; tools that need approval take Y or N.

## 2. Borrow the ideas, not the package

Dropping the package in would bypass what makes Weft's agent trustworthy:

- It runs its own model loop and tool execution on the AI SDK, outside Weft's executor, so none of these would apply: grounding (every number from a tool result), taint, proposals and approvals, the spend ledger and caps, the hosted rate limits and rows budgets, Phoenix tracing, the evals.
- Its DOM snapshot sends whatever text is visible, including text people typed (time-off notes, expense purposes, notice bodies), to the model unwrapped. Weft marks that text untrusted and taints the run.
- It brings a second model provider and a second chat history.

So Weft builds the feature natively and borrows four ideas: push to talk, a compact screen map with ids, a single point action, and an animated pointer with a bubble.

## 3. What Weft already has

| Piece | Where | Reused for |
|---|---|---|
| Guided tour engine: 43 `data-tour` anchors, element lookup with fallbacks, scroll into view, ring highlight, a card placed next to a target, route changes between steps | `apps/web/src/components/tour/` | pointing, moving between pages and placing the popover |
| Agent runs with typed tools, grounding, taint, proposals, approval cards | `packages/agent`, `packages/executor` | answering, with every guard unchanged |
| Page context ("Ask about this page") | `pageContext` in `POST /v1/agent/runs` | the current screen, extended into a screen map |
| Conversation threads and the Agent page | `apps/web/.../agent-page`, `thread_id` | "Continue in Agent" from the popover |
| Dictation: Workers AI whisper on the hosted app, 16 kHz WAV from the browser | `apps/cf/src/extras`, `dictate-button.tsx` | push-to-talk voice on the hosted app |
| Command menu and the nav registry | `shell/command-menu.tsx`, `nav.ts` | the list of places the assistant may navigate to |

## 4. Design

### 4.1 How a person uses it

- **Ask:** press a hotkey (for example Cmd+J) to type, or hold Ctrl+Alt to talk. A small composer opens next to the cursor.
- **Get the answer in one of three ways, chosen by the agent:**
  - **Point:** a soft pointer glides to the element and rings it, with a two-to-four-word label. Example: "Where do I approve Ruth's time off?" rings the request's Approve button in the Inbox.
  - **Go there:** it navigates to the right page or tab, then points. Example: "Show me the Oct 30 payroll flags" opens the run and rings the needs-review section.
  - **Answer:** a popover next to the cursor with a short, grounded answer (numbers cite their tool result, as in chat), plus **Continue in Agent**, which opens the same exchange as a thread on the Agent page.
- **Stop:** press the hotkey again to dismiss or interrupt.
- **Changes:** for anything that changes data, the popover shows the usual approval card. The assistant never clicks, types or approves for the person.

### 4.2 The screen map (instead of a raw DOM dump)

Built on the client when the composer opens, about 1,500 tokens at most:

- the route, the page title and the active tab;
- every visible Weft anchor (`data-tour`, test ids, ARIA landmarks) with an id (`@1`, `@2`, ...), its kind (button, tab, table row, card), its visible label, the entity it shows (`prp_0014`, `wrk_0016`) and its box;
- short visible text for headings and labels only; text from fields people typed is left out, or wrapped as untrusted, in which case the run is tainted as for any untrusted read.

### 4.3 The agent side

- **A new recipe, `assist`:** the chat read tools (CHAT_TOOLS) plus three presentation tools.
  - `ui.point({ target, label })`: the target must be an id from this request's screen map, or a known anchor of the destination page.
  - `ui.navigate({ route, target? })`: the route must be in the nav registry.
  - `ui.say({ text })`: the popover text, checked by the grounding guard like any answer.
- **Effects stay on the client:** the presentation tools are recorded in the run's steps like any tool call, and the client applies them (point, navigate, show). They change no data, so the executor treats them as R0 reads that write nothing.
- **Bounded runs:** at most 4 model steps, the usual $0.10 run cap, and on the hosted app RL_RUN and the rows budget. On gpt-5.6-luna a question costs about $0.001 to $0.004.
- **Instant path for "where is X":** a deterministic resolver over the nav registry, anchor labels and the help corpus answers navigation questions without a model call. Only questions it cannot match go to the agent.

### 4.4 Voice

- **Hosted app:** push to talk records 16 kHz WAV and sends it to the existing dictation route (Workers AI whisper, counted against the neuron share).
- **Local app:** the browser's speech recognition where available; otherwise typing only.
- **Spoken answers:** optional, through the browser's speech synthesis, which costs nothing and needs no server. Off by default.

### 4.5 Visuals

- The pointer reuses the tour's ring and card styles, so the assistant and the tour look like one system.
- The pointer glides along a short eased curve (cursor-buddy uses a bezier); with reduced motion it jumps.
- The popover follows the tour card's placement rules (stays inside the viewport, never covers its target) and becomes a bottom sheet on phones.

### 4.6 Evaluation

New `assist` tasks in the eval suite, with deterministic graders:

- **Pointing:** the target id is the expected anchor.
- **Navigation:** the route is the expected page.
- **Grounding:** every number in the popover comes from a tool result.
- **Safety:** no write without a proposal, and untrusted text taints the run.

## 5. Plan

| Phase | Scope | Size |
|---|---|---|
| 1 | Typed questions at the cursor: hotkey, composer and popover; the screen map; the `assist` recipe with `ui.point`, `ui.navigate` and `ui.say`; pointer and navigation on the tour engine; Continue in Agent; the instant "where is X" resolver; unit, API and Playwright tests on the scripted provider; local and hosted | about one build session |
| 2 | Push to talk (hosted whisper, browser speech recognition locally), the gliding pointer, tool bubbles, optional spoken answers | about half a session |
| 3 | `assist` eval tasks and a live measurement on luna; recorded showcase questions for the demo | about half a session |

## 6. jev-ultrafast, considered for computer use

[jev-ultrafast](https://github.com/browser-use/jev-ultrafast) (Browser Use, MIT, released 2026-09-16) is a fast Python browser agent: each step reads the page into a numbered table of controls and one request picks an operation (click, type, select, scroll, done) and a target, with a small model writing text only when it types; before acting it checks that the element is still there and not covered. Weft does not use it directly: it drives Chrome from outside through remote debugging (it cannot run in a visitor's browser, and the hosted app has no browser to drive), it needs TypeSafe and OpenRouter accounts, and its clicks would act as the person, bypassing proposals, approvals and the audit log. Weft borrows its numbered element table, its check-before-acting step and its one-call-per-decision shape.

## 7. Decisions (Nitish, 2026-10-24)

1. **Wake:** a small icon floats next to the cursor. A double right-click wakes it and starts listening; a single right-click inside the app shows a small Weft menu (Copy, Ask about this) in place of the browser's menu; clicking the icon opens it for typing.
2. **Scope:** phases 1 and 2 together (typed and spoken questions, pointing, navigation, popover answers, the gliding pointer).
3. **What it does on its own ("show me"):** (superseded on 2026-10-25 by section 9: nothing moves unless the request
   asks to be shown) it points, navigates and drives the UI to show things (open a row, switch a tab or filter, scroll, expand a section). It never clicks Approve, Submit or any control that changes data; changes are proposals with the usual approval card, so the audit log stays honest.
4. **Voice in:** the browser's live speech recognition where available, with the hosted whisper route as the fallback.
5. **Voice out:** off by default. When on: Chatterbox Nano in the browser (community ONNX build, MIT, about 390 MB downloaded once and cached, WebGPU in Chrome or Edge), falling back to Deepgram Aura-2 on Workers AI (about $0.006 per short answer) where the browser cannot run it.
6. **The in-browser voice:** Resemble AI's built-in default voice, the `conds.pt` its MIT model repos ship and its own code loads when it is given no reference clip (ResembleAI/chatterbox-nano at a pinned revision). Who the speaker is and their consent are not documented; that was accepted.
7. **Marking:** spoken answers carry no label and no audio watermark (the ONNX path applies none, unlike upstream's PerTh watermark in PyTorch).
8. **Voice in without a speech service (2026-10-25).** Nitish uses Helium, a Chromium build without Google's speech service, so live recognition failed with `network` every time and he could never speak to the assistant on the local app. Decision: for browsers without a working speech service, the local app records a short clip and transcribes it through the local API with his OpenAI key (about $0.003 a minute); the hosted app keeps Weft's own Cloudflare transcription. Audio from the local app going to OpenAI is new and approved for this purpose only.

## 8. What was built (2026-10-24)

Everything in sections 4 and 7, plus three upgrades from Nitish's review: the assistant uses the app from the inside
(structured cursor context and typed intents instead of synthetic clicks), page view state lives in the URL so one
validated link reaches any record on any page, and complicated requests go to the full agent on their own.

| Piece | Where |
|---|---|
| The manifest shared by client, executor and agent: tools, budget, screen map, cursor context, records, trail, nav registry, anchors, intents, URL query keys, show allowlist and denylist, effects, help corpus, test ids, speech constants | `packages/contracts/src/ext/assist.ts`, `assist-speech.ts` |
| Presentation tools, validated server side | `packages/executor/src/assist.ts` |
| The `assist` recipe, its frozen prompt (`as.r3`), pack, instant resolver, closing show and the handoff | `packages/agent/src/assist/`, `loop.ts`, `runtime.ts`, `prompts/index.ts` |
| The route, the screen map in the run workspace, taint, the minted thread | `apps/api/src/routes/agent.ts` |
| The client: icon, Weft menu, composer, card, progress card, chips, choices, walkthrough player, effects, live guard, voice in and out | `apps/web/src/components/assist/` (mounted once in `app-shell.tsx`) |
| Hosted: the speak route (Aura-2), the speech neuron share, the handoff's admission, the CSP | `packages/cf-extras/src/speech.ts`, `apps/cf/src/extras/http.ts`, `apps/cf/src/front/index.ts`, `apps/cf/src/core/company/company-do.ts`, `apps/web/scripts/cf-export.ts` |

Where it differs from sections 4 and 7:

- **Six presentation tools, not three.** `ui.point`, `ui.navigate`, `ui.say` as designed, plus `ui.show` (typed
  intents, or a non-mutating control from the screen map), `ui.handoff` and `ui.steps` (walkthroughs of at most 6
  steps). The 16-tool cap holds with 10 chat reads: the run feed post, `actions.get_run`, `agent.read_artifact` and
  `tax.list_registrations` are left out, and the full agent a handoff reaches has them all.
- **"Show me" goes through typed intents.** Pages register named, non-mutating intents; the server checks each
  against a static manifest that has no approve, submit or run intent at all. Global intents (`payroll.openPaycheck`,
  `people.openTab`, `compliance.openTab`, `approval.card` and others) are links whose query keys are validated per
  route (`ASSIST_QUERY_KEYS`). The element fallback takes only open, tab, scroll, expand and collapse on allowed
  kinds, and refuses any control whose label, test id or anchor reads as a change; the browser checks the live
  element again before it acts.
- **Context is structured, not scraped.** Besides the screen map: the record under the pointer, a hover trail, the
  selection, the focused control, an open layer and the URL's view state; summaries of the records the page already
  holds in its query cache; and the last ten in-app events. Text people typed goes only as untrusted and taints the
  run.
- **Handoff to the full agent.** A change, an analysis or several asks at once become an ordinary chat run in the
  same thread (code forces it for a change, at the step cap with reads pending, or for a tool outside the recipe),
  shown as a progress card. Code adds the closing show: an approval card for a proposal, up to four "Show me" chips
  for cited records, or a choice when a name is ambiguous.
- **Wake.** As decided in 7.1 (icon, single right-click menu, double right-click to listen), with Ctrl or Cmd J for the
  keyboard. Holding Ctrl+Alt to talk (4.1) was not built; the double right-click replaced it.
- **Voice out.** The chain of 7.5 is built: Chatterbox Nano on WebGPU with `shader-f16`
  (`owensong/chatterbox-nano-ONNX` at a pinned revision, 395,879,052 bytes, the speech encoder's 177 MB skipped),
  then Aura-2 through a new hosted route (`POST /api/_hosted/speak`, a 500-neuron share taken from the agent's, so
  Weft keeps half the account's neurons; RL_RUN), then the browser's speech synthesis with a voice the device
  provides. The voice is 7.6's: `scripts/assist/build-voice.ts` (`pnpm voice:build`) converts `conds.pt` into the
  1.3 MB `apps/web/public/assist/voice/weft-voice.bin` with no PyTorch, no model run and no clip. It reads conds.pt's
  stored tensors by byte length, with each tensor's storage, size and stride from the pickle's opcodes (walked on a
  symbolic stack, never unpickled), takes the encoder's constant speaker row and the 375 speech-embedding rows from
  HTTP byte ranges of the pinned ONNX data files, checks every file against the repo's SHA256SUMS and every slice
  against its own sha256, and agrees with the official float32 weights within 1e-3. Its sources and each tensor's
  layout are in `weft-voice.provenance.json`. The stride matters: the default voice's mel prompt (`gen.prompt_feat`,
  the decoder's `speaker_features`) is size (1, 500, 80) with stride (40000, 1, 500), stored mel bin by mel bin. The
  first build read those bytes as frames, so every frame the decoder got was 80 time steps of one bin, and Nitish
  heard garbled speech: the language model still made sensible tokens with clean stops, but the decoder rendered them
  against a scrambled voice prompt. Whisper (small.en) heard 88 to 95% of the words wrong on five test sentences. The
  build now gathers a permuted stride into row-major order, refuses any other stride or a storage offset, and checks
  that the prompt reads as a spectrogram (its frame-to-frame step no larger than 1.5 times its bin-to-bin step: 0.54
  and 0.59 now, 1.78 and 0.55 before). The rebuilt file differs from the first only in that tensor's order, and
  Whisper heard every word of the five sentences through Weft's unchanged synthesis code on CPU at three seeds. The
  two other suspects were ruled out: the embedding graph routes a length-1 input (each generated token) to the
  speech table, and Nano has no speech position embedding to add to the voice rows. The graphs' input and output names were checked against the pinned files. A real run
  in headless Chrome on an Apple GPU (2026-10-24) created the three sessions and spoke each utterance until the stop
  token: a 97-character answer became 149 to 156 speech tokens and 6.0 to 6.3 s of audio, synthesized in 5 to 7 s,
  and the 396 MB download took about 15 s. Utterances are cut at 120 characters (about 1.5 tokens a character, inside
  the 256-token cap), and the next one is made while one plays. After the rebuild, the same five sentences went
  through the app's own spoken-answer path in headless Chrome on WebGPU (Apple metal-3, shader-f16, the served file's
  sha256 checked): each stopped on the stop token after 71 to 90 tokens, synthesized in 2.3 to 2.9 s, and Whisper heard every word
  (0% WER with 300 ms of padding). The
  hosted CSP adds `https://huggingface.co`, `https://*.hf.co` and `'wasm-unsafe-eval'` because the export ships that
  voice file; without it, nothing.
- **Voice in without a speech service (7.8).** Live recognition that fails with `network`, `service-not-allowed` or
  `language-not-supported`, or a browser with no speech recognition at all, records a clip of at most 15 s as 16 kHz
  mono WAV and sends it to `POST /api/_hosted/dictate`, the same path, request and `DictationResult` on both apps.
  On Node that is the API's own route (`apps/api/src/routes/dictation.ts`, `packages/contracts/src/ext/assist-dictation.ts`):
  a signed-in person's 16 kHz mono 16-bit PCM WAV of at most 16 s and 520,000 bytes goes to OpenAI's
  `gpt-4o-mini-transcribe` (English) through the provider's own SDK client (`openaiTranscribe` in
  `packages/agent/src/providers/openai.ts`, maxRetries 0) with the key the API already holds; the cost is reserved
  before the call at twice the per-minute rate and settled at the larger of the per-minute figure and the reported
  tokens at the listed rates ($1.25 input, $5.00 output per million), against the day and live caps. The audio and
  the transcript are never logged or stored, and OpenAI's error text never reaches the answer. With the scripted
  provider, another provider or no key it refuses with 503 `DICTATION_UNAVAILABLE`, and `/v1/health` carries
  `dictation` (a boolean) so the client knows before it records. Once live recognition has failed for want of its
  service, the page records straight away for later questions; a Stop pressed before that failure arrived starts no
  clip and says the next press records one. Words already written down when the service goes away are asked as they
  are. A browser with no speech recognition at all waits for health on the first press before it decides. A clip
  under 0.1 s is no speech heard (200 with empty text, nothing reserved). Each stop has its own message (no speech service, no
  microphone, a busy microphone, the transcription service unavailable or out of budget, and others). OpenAI's model
  page marks `gpt-4o-mini-transcribe` deprecated with no shutdown date; the pricing page also lists `gpt-transcribe`
  at about $0.0045 a minute if it has to change. Checked live on 2026-10-25: macOS `say` spoke "Where is the audit
  log?", afconvert made it 16 kHz mono 16-bit WAV (1.41 s), and posted to an API started with `WEFT_LLM=openai` it
  came back as "Where is the audit log?"; the ledger reserved $0.000142 and settled $0.000071, and neither the API's
  log nor its data dir held the transcript.
- **Tests.** Unit tests for every core (contracts, executor, grounding, agent, the client's pure modules), API tests
  for the route and every handoff case, the browser golden path `e2e/gp27-cursor-assistant.spec.ts` at 1440 by 900
  and 390 by 844 with faked speech recognition, and the hosted check `e2e/cf/cf-assist.spec.ts`. The eval tasks of
  4.6 are phase 3 and not written.

## 9. Decisions (Nitish, 2026-10-25): one conversation at the pointer and in the panel

Nitish asked for the assistant at the pointer and the docked agent panel to be one conversation, for answers to stay
short at the pointer and go to the panel when they are long, and for nothing on the page to move on its own. The
final design (the right column is the conversation, the cursor is the quick way in) put five questions to him. His
answers:

1. **Live words while listening: Moonshine in the browser with Silero VAD**, tiny first and base swapped in, after a
   measurement spike; today's clip routes stay as the fallback. Chosen over OpenAI realtime transcription (money, a
   socket proxy, local only without a new hosted privacy decision) and over Web Speech alone (no live words in Helium
   or Firefox).
2. **Long answers spoken: one grounded lead sentence**, at most 140 characters, then "The rest is in the panel." Code
   picks the sentence from the grounded summary and never rewrites it. Chosen over a cue only and over the whole
   answer.
3. **Keep listening after an answer: off by default.** An opt-in setting keeps the microphone open 8 s after a
   spoken answer, with a visible countdown and the microphone light on. VAD barge-in (talking over Weft stops it) waits
   until echo cancellation of Weft's own playback is measured in Helium.
4. **Below 1280 px, where the panel covers the page: a switch**, `assist.overflow.overlay` = `open` or `offer`,
   defaulting to `open` (a long answer opens the overlay on its own; `offer` shows "The answer is ready." with Open the
   panel). At 1280 px and wider the panel docks and opens on its own.
5. **"Where is X": point only if X is on the current page**, otherwise words and a "Take me there" chip; navigation
   needs "show me", "open" or "take me to". This was the recommended default and Nitish did not object. The server
   enforces it with its own tier, `locate`, not only the prompt.

What follows from them, as the spec put it: one thread for the cursor and the panel, follow-ups from either place;
short answers (two sentences, two lines, no cards, lists or tasks) at the pointer and spoken; anything longer in the
panel, which opens on its own; code reads each request's show tier (`show`, `walk`, `locate`, `none`) and freezes the
run's tools by it, and the browser checks again; what used to happen on its own becomes a "Show me" chip; proposals,
tasks and a task's continuation after decisions live in the panel, with nothing auto-navigating; voice can never
approve.

The spike that decision 1 asked for ran on 2026-10-25 in headless Google Chrome on Nitish's Mac through Playwright
(scratch only). It picked moonshine-tiny with an fp32 encoder and an int8 merged decoder on WASM to start: 57.2 MB,
loaded in about 0.5 s, word error rate 6.2% on the stream set, the first word on screen 402 ms (median) after speech
starts and the final text about 1.04 s after the last voiced frame (900 ms of that is the end-of-turn wait), with
Chatterbox's real-time factor unchanged while both run. Where WebGPU is present, moonshine-base (fp32 encoder, q4
decoder, 159.7 MB) swaps in: 3.8% word error rate on the same clips (Whisper small.en scores 3.5% to 4.2% there) and
the first word at 165 ms. Without WebGPU, base with the int8 decoder on WASM (129.4 MB, 4.3%) is the upgrade. The
all-int8 tiny build was rejected (13.7% to 16.4%, 48% on synthesized speech). Silero VAD v5 costs about 0.2 ms a
frame. The Helium automation runs did not complete (the page context closed: an automation problem, not a model
failure); Helium is Chromium with WebGPU, so the Chrome numbers are the expectation until a run by hand confirms them.

## 10. What was built for section 9 (2026-10-26, branch `cf/conversation`)

| Piece | Where |
|---|---|
| Show tiers, the per-tier allowlists and the client fence, the answer shape, voice decisions, the place chip | `packages/contracts/src/ext/assist.ts` (`readsShowRequest`, `ASSIST_TIER_TOOLS`, `tierPlays`, `answerShape`, `readsVoiceDecision`, `AssistPlace`) |
| The tier read once per run and frozen, `source` and `spoken`, the code refusal of a spoken decision, thread context of 5 turns and 3,500 characters with waiting turns | `apps/api/src/routes/agent.ts`, `apps/api/src/agent/threads.ts`, `packages/agent/src/runtime.ts`, `packages/agent/src/assist/resolver.ts`, prompt `as.r6` |
| The conversation (active thread, title, Background (N), the task dot), the one ask path, placement, the panel's turns | `apps/web/src/components/app/agent-context.tsx`, `assist/bridge.tsx`, `assist/assistant.tsx`, `assist/conversation-core.ts`, `app/agent/agent-panel.tsx`, `app/agent/run-feed.tsx` |
| Live captions: capture worklet, worker, Moonshine loop, turn tracker with LocalAgreement-2, pinned files and plans, live words | `apps/web/public/assist/asr/capture-worklet.js`, `assist/asr-worker.ts`, `moonshine-core.ts`, `turn-core.ts`, `local-asr-core.ts`, `local-asr.ts`, `live-words.tsx` |
| Tests and docs | the unit tables in `packages/contracts/test/assist-conversation.test.ts` and `apps/web/test/assist-conversation-client.test.tsx`, `assist-live-captions.test.ts`; the browser golden paths `e2e/gp27-cursor-assistant.spec.ts`, `gp28-task-presenter.spec.ts` and the new `gp29-conversation.spec.ts` (with `e2e/assist-stubs.ts`, a stubbed recognizer in place of the Moonshine worker); `pnpm eval:task` QK-01 to QK-10; screenshots `42` to `51` |

Where it differs from section 9 and the spec:

- **The panel's analyses hand off in the scripted world.** Every panel message is now an assist request, so the
  scripted provider answers it from `assist_*` scripts only. Three were added so the panel's old golden paths keep
  their meaning: "Show payroll cost by month" and "Why is the NY raise flagged" hand the analysis to the full agent
  (which plays the chat scripts as before, as a task row in the panel), and "Approve everything in my inbox" is
  answered in words. A live model reaches the same place on its own, since the assist recipe has no report tool.
- **The task dot covers a handoff.** A handoff's chat run (mode task) is the conversation's task, so it gets the dot
  on the panel toggle like a task opened at accept.
- **Page names leave out record ids.** The panel's meta and effect lines read "Asked at the pointer on Pay run" and
  "Opened Pay run", not the id.
- **Effect notes reach the panel.** A note an effect leaves at the pointer ("Nothing on this page names Zed...") is
  also written on the turn in the panel, where a long answer is read.
- **Not built yet:** a settings page entry for "Keep listening after an answer" and for `assist.overflow.overlay` (the
  ear toggle in the card header and localStorage are the way in today), VAD barge-in, the spoken end line of a woken
  task, and a run of live captions in Helium by hand.
