// One chat turn (UI revamp features 2 and 4), shared by the docked panel and the Agent page: the work line's words
// (the server's time and counts, the live step in the present tense with a timer, success silent and errors only in an
// error state), named citation chips with their hover card, up to four outline action buttons that rise in only when
// fresh, Copy and Retry as the only answer actions, the quiet note a turn that did not finish ends on, the question's
// red-orange arrow in place of the old meta line, and the composer's Send that becomes Stop. Static renders and pure
// helpers.
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { RunStepRow } from "@weft/contracts";
import { CHAT_TURN_TID } from "../../../packages/contracts/src/ext/chat-turn";
import { CONVERSATION_TID } from "../../../packages/contracts/src/ext/assist";
import { CONVERSATION_COPY as C } from "../src/components/assist/copy";
import { answerCopyText, citeInfo, durationWords, elapsedWords, flaggedPaycheckLines, liveTitle, roundStartMs, WORK_COPY, workSummary } from "../src/components/app/agent/work-line";
import { parseAnswer } from "../src/components/app/agent/answer";

vi.mock("next/navigation", () => ({ usePathname: () => "/app", useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }), useSearchParams: () => new URLSearchParams() }));

const RUN_SOURCE = {
  cite: "res_0002", nth: 0, label: "Oct 16 to 31 payroll", where: "Opens this pay run in Payroll", route: "/app/payroll/pay_2026_10_30", intent: "payroll.open",
  params: [{ name: "payrollId", value: "pay_2026_10_30" }], outline: { kind: "record" as const, id: "pay_2026_10_30" },
};
const work = (x: Partial<{ ms: number | null; reads: number; changes: number; pending: number; failed: number }> = {}) => ({ ms: 4_000, roundStartedAt: null, reads: 0, changes: 0, pending: 0, failed: 0, steps: 0, ...x });
let n = 0;
const row = (x: Partial<RunStepRow>): RunStepRow => ({
  runId: "run_0001", n: ++n, parentN: null, stage: "dispatch", kind: "tool_call", callId: null, toolName: null, toolArgs: null, outcome: "ok", result: null, native: null,
  usage: null, costUsdMicros: 0, attempt: 1, requestId: null, prefixHash: null, timings: null, createdAt: "2026-10-26T17:00:00.000Z", ...x,
});

describe("the work line's words", () => {
  it("settled: the time, then at most two counts, in the order a person acts on them", () => {
    expect(workSummary(work({ reads: 1 }), { status: "done" })).toEqual({ title: "Worked for 4s · read 1 record", error: false });
    expect(workSummary(work({ reads: 3, pending: 2 }), { status: "waiting" }).title).toBe("Worked for 4s · 2 changes need you · read 3 records");
    expect(workSummary(work({ reads: 3, failed: 1, pending: 1, changes: 2 }), { status: "waiting" }).title).toBe("Worked for 4s · 1 change needs you · made 2 changes");
    expect(workSummary(work({ changes: 1 }), { status: "done" }).title).toBe("Worked for 4s · made 1 change");
    expect(workSummary(work(), { status: "done" }).title).toBe("Worked for 4s");
  });

  it("success is silent: only a failed step or a run that did not finish gives it an error state", () => {
    expect(workSummary(work({ reads: 2 }), { status: "done" }).error).toBe(false);
    expect(workSummary(work({ pending: 2 }), { status: "waiting" }).error).toBe(false);
    // A step the run recovered from stays off the chat line and does not turn it red; the full run shows it.
    expect(workSummary(work({ reads: 1, failed: 1 }), { status: "done" })).toEqual({ title: "Worked for 4s · read 1 record", error: false });
    expect(workSummary(work({ reads: 1 }), { status: "failed" })).toEqual({ title: "Worked for 4s · read 1 record · it did not finish", error: true });
    expect(workSummary(work({ reads: 1 }), { status: "cancelled" })).toEqual({ title: "Worked for 4s · read 1 record · stopped", error: false });
  });

  it("a task that waits on a reply or a pause says so", () => {
    expect(workSummary(work({ reads: 2 }), { status: "done", taskState: "needs_reply" }).title).toBe("Worked for 4s · read 2 records · needs your reply");
    expect(workSummary(work(), { status: "waiting", taskState: "paused" }).title).toBe("Worked for 4s · paused");
  });

  it("whole seconds, at least one, then minutes", () => {
    expect(durationWords(40)).toBe("1s");
    expect(durationWords(4_400)).toBe("4s");
    expect(durationWords(65_000)).toBe("1m 5s");
    expect(durationWords(120_000)).toBe("2m");
    expect(workSummary(work({ ms: null, reads: 1 }), { status: "done" }).title).toBe("Read 1 record");
  });

  it("the live timer counts from the round's start on the server's clock, never below zero", () => {
    const start = Date.parse("2026-10-26T17:00:00.000Z");
    expect(elapsedWords(start, start + 3_400)).toBe("3s");
    expect(elapsedWords(start, start - 2_000)).toBe("0s");
    expect(elapsedWords(start, start + 75_000)).toBe("1m 15s");
    expect(elapsedWords(null, start)).toBeNull();
    n = 0;
    expect(roundStartMs([row({ kind: "context", stage: "assemble" })])).toBe(start);
    expect(roundStartMs([], { ms: null, roundStartedAt: "2026-10-26T17:00:05.000Z", reads: 0, changes: 0, pending: 0, failed: 0, steps: 0 })).toBe(start + 5_000);
  });

  it("the live step: a code caption in the present tense from the step's trusted fields, never model text", () => {
    n = 0;
    expect(liveTitle([])).toBe(WORK_COPY.starting);
    expect(liveTitle([], true)).toBe(WORK_COPY.continuing);
    const model = row({ kind: "model_call", stage: "model", result: { toolCalls: ["time_off__get_request"] } });
    expect(liveTitle([row({ kind: "context", stage: "assemble" })])).toBe(WORK_COPY.thinking);
    // Asked for, not landed yet: the tool's plain caption.
    expect(liveTitle([model])).toBe("Checking a time-off request");
    // Landed: its caption from the trusted fields stays up while the model reads it (the status after the colon goes).
    const landed = row({ parentN: model.n, toolName: "time_off__get_request", result: { outcome: { ok: true, data: { request: { worker: "Caleb Odum", status: "approved" } } } } });
    expect(liveTitle([model, landed])).toMatch(/^Checking .*time-off request$/);
    const model2 = row({ kind: "model_call", stage: "model", result: { toolCalls: ["people__get"] } });
    expect(liveTitle([model, landed, model2, row({ parentN: model2.n, toolName: "people__get", result: { outcome: { ok: true, data: { worker: { name: "Lena Brooks" } } } } })])).toBe("Reading Lena Brooks's record");
    expect(liveTitle([row({ kind: "model_call", stage: "model", result: { toolCalls: ["ui__say"] } })])).toBe(WORK_COPY.answering);
    expect(liveTitle([row({ toolName: "people__set_pay_rate", outcome: "pending:prp_0001" })])).toBe(WORK_COPY.proposing);
  });
});

describe("citation chips", () => {
  it("name the record from the cited step, with its kind and a short snippet for the hover card", () => {
    n = 0;
    const steps = [row({ toolName: "payroll__get_run", result: { outcome: { ok: true, resultId: "res_0002", summary: "pay_2026_10_30 (draft): 48 paychecks, 4 need review, 1 blocked" } } })];
    const c = citeInfo(steps, "res_0002")!;
    expect(c.label).toBe("Oct 30 run");
    expect(c.kind).toBe("Pay run");
    expect(c.detail).toMatch(/48 paychecks, 4 need review/);
    expect(c.detail).not.toMatch(/pay_2026/);
    expect(citeInfo(steps, "res_9999")).toBeNull();
    // records.get is the kind of the read it resolved to.
    const viaRecords = [row({ toolName: "records__get", result: { resolvedTool: "time_off.get_request", outcome: { ok: true, resultId: "res_0060", summary: "Time-off request (pending) for Ruth Okoro" } } })];
    expect(citeInfo(viaRecords, "res_0060")?.kind).toBe("Time off");
    // A list's summary names its records before the semicolon; the chip stops there (Ruth Okoro's vacation answer, 2026-10-27).
    const listed = [{ ...steps[0]!, result: { outcome: { ok: true, status: "done", resultId: "res_0246", summary: "5 time-off requests; Ruth Okoro: Nov 26 and Nov 27 are company holidays, charged 0 hours" } } }] as typeof steps;
    expect(citeInfo(listed, "res_0246")?.label).toBe("5 time-off requests");
    // A memory page by its title, not "Memory page Payroll t..." (the deadlines answer, 2026-10-27).
    const page = [{ ...steps[0]!, toolName: "memory__read", toolArgs: { path: "knowledge/facts/payroll-tax-calendar.md" }, result: { outcome: { ok: true, status: "done", resultId: "res_0229", summary: "Read knowledge/facts/payroll-tax-calendar.md", data: { path: "knowledge/facts/payroll-tax-calendar.md", body: "# Payroll tax calendar\n\nForm 941 is due..." } } } }] as typeof steps;
    expect(citeInfo(page, "res_0229")?.label).toBe("Payroll tax calendar");
    const long = citeInfo([row({ toolName: "memory__search", result: { outcome: { ok: true, resultId: "res_1", summary: "x".repeat(400) } } })], "res_1")!;
    expect(long.label.length).toBeLessThanOrEqual(22);
    expect(long.detail.length).toBeLessThanOrEqual(150);
  });

  // Answer sources (Nitish, 2026-10-27): a chip is named for the thing its line is about and opens it, no longer the
  // run page; a citation with no page to open is no chip (it read "Source n" and opened the run before).
  it("render as a link to the source, named for it, with a hover card that says where it goes", async () => {
    const { CitationChip } = await import("../src/components/app/agent/turn");
    const named = renderToStaticMarkup(<CitationChip source={RUN_SOURCE} href="/app/payroll/pay_2026_10_30" info={{ id: "res_0002", label: "Oct 30 run", kind: "Pay run", detail: "48 paychecks" }} onOpen={() => {}} />);
    expect(named).toContain('data-testid="agent-answer-cite"');
    expect(named).toContain('data-cite="res_0002"');
    expect(named).toContain('href="/app/payroll/pay_2026_10_30"');
    expect(named).toContain('data-route="/app/payroll/pay_2026_10_30"');
    expect(named).toContain(">Oct 16 to 31 payroll<");
    expect(named).toContain('aria-label="Source: Oct 16 to 31 payroll. Opens this pay run in Payroll"');
    expect(named).not.toContain("/app/runs/");
  });

  it("the answer view draws a chip for each citation with a source, and none, with no space left behind, for one without", async () => {
    const { AnswerView } = await import("../src/components/app/agent/answer-view");
    const html = renderToStaticMarkup(<AnswerView text="Four paychecks need review [res_0002]." runId="run_0001" sources={[RUN_SOURCE]} citeOf={() => ({ id: "res_0002", label: "Oct 30 run", kind: "Pay run", detail: "48 paychecks" })} />);
    expect(html).toContain(">Oct 16 to 31 payroll<");
    expect(html).toContain('href="/app/payroll/pay_2026_10_30"');
    expect(html).not.toContain("animate-fade-in");
    const none = renderToStaticMarkup(<AnswerView text="The CA SUI rate is 3.4% [res_0009]. Four need review [res_0002]." runId="run_0001" sources={[RUN_SOURCE]} />);
    expect(none.match(/data-testid="agent-answer-cite"/g)).toHaveLength(1);
    expect(none).toContain("3.4%. Four need review");
    // A source counted for another place in the answer is not this citation's: the second res_0002 has none.
    const twice = renderToStaticMarkup(<AnswerView text="Four need review [res_0002]. The run is a draft [res_0002]." runId="run_0001" sources={[RUN_SOURCE]} />);
    expect(twice.match(/data-testid="agent-answer-cite"/g)).toHaveLength(1);
    expect(twice).toContain("The run is a draft.");
    // A source whose route does not validate in the browser is no chip either.
    expect(renderToStaticMarkup(<AnswerView text="See [res_0002]." runId="run_0001" sources={[{ ...RUN_SOURCE, route: "/app/nowhere" }]} />)).not.toContain("agent-answer-cite");
    expect(renderToStaticMarkup(<AnswerView text="Hi." runId="run_0001" animate />)).toContain("animate-fade-in");
    expect(renderToStaticMarkup(<AnswerView text="Hi." runId="run_0001" reading />)).toContain("max-w-[68ch]");
  });

  it("a citation inside bold counts where it stands, so the next citation of that result gets its own source", async () => {
    const { AnswerView } = await import("../src/components/app/agent/answer-view");
    // As the server counts this answer (assist/sources.ts): res_0007's first citation is Ruth's request, its second Grace's.
    const req = (nth: number, label: string, id: string) => ({ cite: "res_0007", nth, label, where: "Opens Time Off at this request", route: `/app/time-off?request=${id}`, intent: "timeOff.openRequest", params: [{ name: "requestId", value: id }], outline: { kind: "record" as const, id } });
    const html = renderToStaticMarkup(<AnswerView text={"**Ruth Okoro, November 23 to 27 [res_0007]** waits for you.\nGrace Adeyemi is out November 23 to 25 [res_0007]."} runId="run_0001"
      sources={[req(0, "Ruth Okoro's time off", "tor_0003"), req(1, "Grace Adeyemi's time off", "tor_0009")]} />);
    const hrefs = [...html.matchAll(/data-testid="agent-answer-cite"[^>]*href="([^"]+)"|href="([^"]+)"[^>]*data-testid="agent-answer-cite"/g)].map((m) => m[1] ?? m[2]);
    expect(hrefs).toEqual(["/app/time-off?request=tor_0003", "/app/time-off?request=tor_0009"]);
    expect(html.indexOf("tor_0009")).toBeGreaterThan(html.indexOf("Grace Adeyemi is out"));
    expect(html).toContain("<strong class=\"font-semibold\">Ruth Okoro, November 23 to 27</strong>");
    expect(html).not.toContain("\u0001");
  });

  it("a chip keeps the punctuation after it, so a wrapped chip never leaves its full stop alone on a line", async () => {
    const { AnswerView } = await import("../src/components/app/agent/answer-view");
    const html = renderToStaticMarkup(<AnswerView text="Eight claims wait [res_0002]. Two are Mateo's." runId="run_0001" sources={[RUN_SOURCE]} />);
    expect(html).toMatch(/<span class="whitespace-nowrap"><a [^>]*data-testid="agent-answer-cite"[^>]*>.*?<\/a>\.<\/span> Two are Mateo/);
    // A chip with no punctuation after it is left as it was.
    expect(renderToStaticMarkup(<AnswerView text="Wait [res_0002] for it" runId="run_0001" sources={[RUN_SOURCE]} />)).not.toContain("whitespace-nowrap");
  });
});

// Bold labels are the links to sources (Nitish, 2026-10-27): the agent writes several items as bullets, each starting
// with a bold label naming it; that label goes where the bullet's chip would, and the bullet shows no chip.
describe("label links and the answer's reading", () => {
  const REQUEST = { cite: "res_0007", nth: 0, label: "Ruth Okoro's time off", where: "Opens Time Off at this request", route: "/app/time-off?request=tor_0003", intent: "timeOff.openRequest", params: [{ name: "requestId", value: "tor_0003" }], outline: { kind: "record" as const, id: "tor_0003" } };
  const RUNS = { cite: "res_0008", nth: 0, label: "3 pay runs", where: "Opens Payroll", route: "/app/payroll", intent: null, params: [], outline: null };
  const LIST = "Here is what needs you:\n- **Ruth Okoro's request**: November 23 to 27 waits for a decision [res_0007].\n- **Recent pay runs**: all three are on record [res_0008].\n- **Tax rates**: the employer rates are the ones on file [res_0009].";
  const links = (html: string) => [...html.matchAll(/<a [^>]*data-testid="agent-answer-label"[^>]*>/g)].map((m) => m[0]);

  it("a labelled bullet's bold label is a real link to its source, with no chip, named for a screen reader by its words and where it goes", async () => {
    const { AnswerView } = await import("../src/components/app/agent/answer-view");
    const html = renderToStaticMarkup(<AnswerView text={LIST} runId="run_0001" sources={[REQUEST, RUNS]} />);
    expect(html).not.toContain('data-testid="agent-answer-cite"');
    const [ruth, runs, ...rest] = links(html);
    expect(rest).toEqual([]);
    expect(ruth).toContain('href="/app/time-off?request=tor_0003"');
    expect(ruth).toContain('data-cite="res_0007"');
    expect(ruth).toContain('aria-label="Ruth Okoro&#x27;s request. Opens Time Off at this request"');
    expect(runs).toContain('href="/app/payroll"');
    expect(html).toMatch(/<li><a [^>]*data-testid="agent-answer-label"[^>]*><strong class="font-semibold">Ruth Okoro&#x27;s request<\/strong><\/a>: November 23 to 27 waits for a decision\.<\/li>/);
    // It reads as text: no chip colours, a quiet underline on hover and the focus ring from the keyboard.
    expect(ruth).toMatch(/class="[^"]*\btext-inherit\b[^"]*\bno-underline\b[^"]*\bhover:underline\b[^"]*\bfocus-visible:ring-2\b/);
    expect(ruth).not.toContain("bg-gray-a3");
  });

  it("an item of two sentences whose citation sits on the second: its label links to the source code built for the whole item", async () => {
    // The live answer's shape (2026-10-27): each card's facts, then a sentence that cites the cards read. Code builds
    // each item's source from its label (packages/agent sources.ts), one per item even when two in a row are the same.
    const { AnswerView } = await import("../src/components/app/agent/answer-view");
    const card = (nth: number, label: string, id: string) => ({ cite: "res_0003", nth, label, where: "Opens the Inbox at this card", route: `/app/inbox?proposal=${id}`, intent: "approval.card", params: [{ name: "proposalId", value: id }], outline: { kind: "anchor" as const, anchor: "inbox-proposal" } });
    const text = "Two cards wait for you.\n- **CA EDD response**: due November 20. It needs a signed reply [res_0003].\n- **Ruth Okoro's time off**: November 23 to 27. It waits for a decision [res_0003].\n- **Still the CA EDD response**: its notice. It is the same card [res_0003].";
    const html = renderToStaticMarkup(<AnswerView text={text} runId="run_0001" sources={[card(0, "CA EDD response", "prp_0015"), card(1, "Ruth Okoro's time off", "prp_0016"), card(2, "CA EDD response", "prp_0015")]} />);
    const hrefs = links(html).map((a) => /href="([^"]+)"/.exec(a)![1]);
    expect(hrefs).toEqual(["/app/inbox?proposal=prp_0015", "/app/inbox?proposal=prp_0016", "/app/inbox?proposal=prp_0015"]);
    expect(html).not.toContain('data-testid="agent-answer-cite"');
    expect(html).toMatch(/<li><a [^>]*data-testid="agent-answer-label"[^>]*><strong class="font-semibold">CA EDD response<\/strong><\/a>: due November 20\. It needs a signed reply\.<\/li>/);
  });

  it("a label with no source with a page stays plain bold, and its bullet has no chip", async () => {
    const { AnswerView } = await import("../src/components/app/agent/answer-view");
    const html = renderToStaticMarkup(<AnswerView text={LIST} runId="run_0001" sources={[REQUEST, RUNS]} />);
    expect(html).toContain('<li><strong class="font-semibold">Tax rates</strong>: the employer rates are the ones on file.</li>');
    // A source whose route does not validate in the browser is no link either.
    const bad = renderToStaticMarkup(<AnswerView text={LIST} runId="run_0001" sources={[{ ...REQUEST, route: "/app/nowhere" }]} />);
    expect(links(bad)).toEqual([]);
    expect(bad).toContain('<strong class="font-semibold">Ruth Okoro&#x27;s request</strong>');
  });

  it("a line that is not one labelled item keeps one chip at most, for its first source", async () => {
    const { AnswerView } = await import("../src/components/app/agent/answer-view");
    const both = { ...RUNS, nth: 0 };
    const one = renderToStaticMarkup(<AnswerView text="Ruth's request and the recent pay runs need you [res_0007] [res_0008]." runId="run_0001" sources={[REQUEST, both]} />);
    expect(one.match(/data-testid="agent-answer-cite"/g)).toHaveLength(1);
    expect(one).toContain('href="/app/time-off?request=tor_0003"');
    expect(one).not.toContain('href="/app/payroll"');
    // A bullet with no bold label at its start keeps its chip, and bold later in it is plain.
    const bullet = renderToStaticMarkup(<AnswerView text={"Waiting:\n- Ruth's request is **pending** [res_0007].\n- The runs are on record [res_0008]."} runId="run_0001" sources={[REQUEST, RUNS]} />);
    expect(bullet.match(/data-testid="agent-answer-cite"/g)).toHaveLength(2);
    expect(links(bullet)).toEqual([]);
    // Each line of a paragraph keeps its own one chip.
    const lines = renderToStaticMarkup(<AnswerView text={"Ruth's request waits [res_0007].\nThe runs are on record [res_0008]."} runId="run_0001" sources={[REQUEST, RUNS]} />);
    expect(lines.match(/data-testid="agent-answer-cite"/g)).toHaveLength(2);
  });

  it("prose and list items read at a line height of 1.5 with 0.75em between them, in a column near 68 characters, in the panel and on the Agent page", async () => {
    const { AnswerView } = await import("../src/components/app/agent/answer-view");
    for (const reading of [false, true]) {
      const html = renderToStaticMarkup(<AnswerView text={"Two things need you.\n**Waiting for you**\n- one\n- two"} runId="run_0001" reading={reading} />);
      const root = /^<div class="([^"]+)"/.exec(html)![1]!.split(" ");
      expect(root).toEqual(expect.arrayContaining(["leading-[1.5]", "gap-[0.75em]", "*:max-w-[68ch]", reading ? "text-[15px]" : "text-2"]));
      expect(html).toContain('<ul class="flex list-disc flex-col gap-[0.75em] pl-5">');
      // The group label (a bold line that heads a list) has a little more room above it.
      expect(html).toContain('<p data-answer-head="" class="whitespace-pre-wrap mt-[0.5em]"><strong class="font-semibold">Waiting for you</strong></p>');
    }
    // A group label that opens the answer has nothing above it to keep apart from.
    expect(renderToStaticMarkup(<AnswerView text={"**Waiting for you**\n- one"} runId="run_0001" />)).toContain('<p data-answer-head="" class="whitespace-pre-wrap">');
  });
});

describe("the turn's parts", () => {
  it("the question: a heading in a soft grey bubble; asked at the cursor, the red-orange arrow names the page", async () => {
    const { QuestionBubble } = await import("../src/components/app/agent/turn");
    const here = renderToStaticMarkup(<QuestionBubble text="Who is out?" />);
    expect(here).toMatch(/<h3[^>]*data-turn-heading/);
    expect(here).toContain("bg-gray-a3");
    expect(here).toContain(C.youAsked(""));
    expect(here).not.toContain(CHAT_TURN_TID.askedAtPointer);
    expect(here).not.toContain(C.askedHere);
    const there = renderToStaticMarkup(<QuestionBubble text="Who is out?" pointer="Asked at the pointer on Payroll" spoken />);
    expect(there).toContain(`data-testid="${CHAT_TURN_TID.askedAtPointer}"`);
    expect(there).toContain('data-label="Asked at the pointer on Payroll"');
    // A screen reader hears it after the question, not before.
    expect(there).toMatch(/Who is out\?<\/span><span class="sr-only">, asked at the pointer on Payroll<\/span>/);
    expect(there).toContain("text-agent");
    expect(there).toContain(`aria-label="${C.spokenQuestion}"`);
  });

  it("the work line is closed by default; while running its title shimmers with a timer; an error is its only colour", async () => {
    const { WorkLine } = await import("../src/components/app/agent/turn");
    const live = renderToStaticMarkup(<WorkLine title="Checking a time-off request" timer="3s" running error={false} status="running" statusTestId="agent-status"><span>steps</span></WorkLine>);
    expect(live).toContain('aria-expanded="false"');
    expect(live).toContain('data-status="running"');
    expect(live).toContain("Checking a time-off request…");
    expect(live).toContain(">3s<");
    expect(live).not.toContain(">steps<");
    expect(live).toMatch(/<span data-slot="trace-title"[^>]*data-testid="agent-status"[^>]*data-status="running"/);
    const done = renderToStaticMarkup(<WorkLine title="Worked for 4s · read 1 record" running={false} error={false} status="done"><span>steps</span></WorkLine>);
    expect(done).not.toMatch(/data-status="(?:running|error)"/);
    expect(done).not.toContain("…");
    const bad = renderToStaticMarkup(<WorkLine title="Worked for 4s · it did not finish" running={false} error status="failed"><span /></WorkLine>);
    expect(bad).toContain('data-status="error"');
  });

  it("at most four outline buttons, the rest in More; they rise in 40 ms apart only when fresh", async () => {
    const { TurnActions } = await import("../src/components/app/agent/turn");
    const acts = Array.from({ length: 6 }, (_, i) => ({ key: String(i), label: `Show me ${i}`, onClick: () => undefined }));
    const html = renderToStaticMarkup(<TurnActions actions={acts} animate />);
    expect(html.match(/>Show me \d</g)).toHaveLength(4);
    expect(html).toContain(`data-testid="${CHAT_TURN_TID.actionsMore}"`);
    expect(html).toContain("animate-rise-in");
    expect(html).toContain("animation-delay:calc(var(--stagger) * 1)");
    const history = renderToStaticMarkup(<TurnActions actions={acts.slice(0, 2)} />);
    expect(history).not.toContain("animate-rise-in");
    expect(history).not.toContain(CHAT_TURN_TID.actionsMore);
    expect(renderToStaticMarkup(<TurnActions actions={[]} />)).toBe("");
  });

  it("Copy and Retry are the answer's only actions; an older turn's show on hover", async () => {
    const { AnswerFooter } = await import("../src/components/app/agent/turn");
    const html = renderToStaticMarkup(<AnswerFooter text="Four paychecks need review." onRetry={() => undefined} />);
    expect(html).toContain(`data-testid="${CHAT_TURN_TID.copy}"`);
    expect(html).toContain(`data-testid="${CHAT_TURN_TID.retry}"`);
    expect(html).not.toMatch(/thumb|Good answer|Bad answer/i);
    expect(html).not.toContain("opacity-0");
    expect(renderToStaticMarkup(<AnswerFooter text="x" onRetry={null} quiet />)).toContain("group-hover/turn:opacity-100");
    expect(renderToStaticMarkup(<AnswerFooter text="x" onRetry={null} />)).not.toContain(CHAT_TURN_TID.retry);
  });

  it("Copy takes the answer as it reads: paragraphs and list items kept, no chips or ids", () => {
    const { blocks } = parseAnswer("Four paychecks need review [res_0002].\n\n- Mira Delgado\n- Lena Brooks");
    expect(answerCopyText(blocks)).toBe("Four paychecks need review.\n\n- Mira Delgado\n- Lena Brooks");
  });

  it("a turn that did not finish ends on a quiet note with Retry, never a red box", async () => {
    const { EndedRow } = await import("../src/components/app/agent/run-feed");
    const failed = renderToStaticMarkup(<EndedRow ended="failed" reason="PROVIDER_DOWN" onRetry={() => undefined} />);
    expect(failed).toContain('data-slot="marker"');
    expect(failed).not.toContain("bg-red-3");
    expect(failed).toContain('title="PROVIDER_DOWN"');
    expect(failed).toContain(`data-testid="${CONVERSATION_TID.retry}"`);
  });

  it("the composer's one round button is Send, and Stop while the last turn works", async () => {
    const { SendStopButton } = await import("../src/components/app/agent/composer");
    const send = renderToStaticMarkup(<SendStopButton stop={false} onSend={() => undefined} onStop={() => undefined} sendTestId="s" stopTestId="t" />);
    expect(send).toContain('data-testid="s"');
    expect(send).toContain('aria-label="Send"');
    const stop = renderToStaticMarkup(<SendStopButton stop onSend={() => undefined} onStop={() => undefined} sendTestId="s" stopTestId="t" />);
    expect(stop).toContain('data-testid="t"');
    expect(stop).toContain('aria-label="Stop"');
    expect(stop).not.toContain('data-testid="s"');
    const wait = renderToStaticMarkup(<SendStopButton stop={false} waiting waitTitle="Wait" onSend={() => undefined} onStop={() => undefined} />);
    expect(wait).toContain('aria-disabled="true"');
    expect(wait).toContain('title="Wait"');
  });
});

describe("a payroll review's flagged paychecks", () => {
  it("names each explained paycheck by its worker and marks the blocked one held back", () => {
    const ok = (n: number, toolName: string, data: unknown) => row({ n, kind: "tool_call", toolName, outcome: "ok", result: { outcome: { ok: true, data } } });
    const steps = [
      ok(5, "payroll__get_run", { flagged: [{ paycheck_id: "pyc_1", worker: "Mira Delgado (wrk_0022)", status: "blocked" }, { paycheck_id: "pyc_2", worker: "Flora Quinn (wrk_0030)", status: "draft" }] }),
      ok(10, "payroll__explain_flags", { items: [
        { paycheck_id: "pyc_1", status: "saved", explanation: "No active bank account for direct deposit." },
        { paycheck_id: "pyc_2", status: "saved", explanation: "Gross pay increased 57.7%" },
        { paycheck_id: "pyc_3", status: "refused", explanation: null },
      ] }),
    ];
    expect(flaggedPaycheckLines(steps)).toEqual([
      { name: "Mira Delgado", text: "No active bank account for direct deposit. Held back from the submission until this is fixed.", heldBack: true },
      { name: "Flora Quinn", text: "Gross pay increased 57.7%.", heldBack: false },
    ]);
    expect(flaggedPaycheckLines([])).toEqual([]);
  });
});
