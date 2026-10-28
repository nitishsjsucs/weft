// The spoken answer (src/spoken.ts, contracts ext/spoken.ts): the <spoken> block is cut off a chat answer before
// anything reads it (the step row, the grounding check, the stored answer); its figures are checked against the
// on-screen answer, number words read back as digits, money allowed its rounding, a day only inside a date and "plus N
// more" exact; the run ends at once with the block when it passes, or none. Only when voice asks (the runtime's
// spoken(), POST /v1/agent/runs/:id/spoken) does a live provider make one small call, and the scripted provider or any
// failure gets code's own summary, kept on the terminal row for the trace and the next ask.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelProvider, ModelStepRequest, ModelStepResult, SimClock, SpendLedger, ToolOutcome } from "@weft/contracts";
import { closeDb, migrate, openDb, type Db } from "@weft/db";
import { CHAT_TOOLS, checkSpoken, cleanForEar, codeSpoken, createAgentRuntime, createSpendLedger, draftSpoken, figuresOf, LUNA, scriptedProvider, settleSpoken, spokenOf, SPOKEN_PROMPT, summarize, type Script, type SpokenCheck, type SpokenRecord } from "../src/index";
import { withoutSpoken } from "../src/spoken";
import { reserveUsd, usdToMicros } from "../src/cost";
import { aigKindOf } from "../src/providers/gateway";
import { splitSpoken, SPOKEN_LIMITS } from "../../contracts/src/ext/spoken";
import { createFakeExecutor } from "./fake-executor";

const ANSWER = [
  "Eight approvals wait for you; the earliest is due October 30 at 11:00 PM [res_0101].",
  "- **Lena Brooks's raise**: $96,250.00 a year, due October 30 [res_0102]",
  "- **October 30 pay run**: 42 paychecks, $412,345.67 gross, 3.4% above September [res_0103]",
  "- **Mira Delgado's expense**: $86.40 for a client lunch, due November 2",
  "Plus five more, due later in November.",
].join("\n");

describe("the split (contracts splitSpoken)", () => {
  it("cuts the block off the end, and the marker is gone from the answer", () => {
    const { answer, spoken } = splitSpoken(`Eight approvals wait for you [res_0101].\n- **A**: due soon\n\n<spoken>\nEight approvals wait for you. The first is due soon.\n</spoken>`);
    expect(answer).toBe("Eight approvals wait for you [res_0101].\n- **A**: due soon");
    expect(spoken).toBe("Eight approvals wait for you. The first is due soon.");
    expect(answer).not.toMatch(/spoken/i);
  });

  it("reads a block left open to the end, takes the last of several, and cuts a stray closing tag", () => {
    expect(splitSpoken("The answer.\n<spoken>Say this")).toEqual({ answer: "The answer.", spoken: "Say this" });
    const two = splitSpoken("Lead.\n<spoken>first</spoken>\nMore.\n<spoken>second</spoken>");
    expect(two).toEqual({ answer: "Lead.\n\nMore.", spoken: "second" });
    expect(splitSpoken("The answer.</spoken>")).toEqual({ answer: "The answer.", spoken: null });
    expect(splitSpoken("The answer.\n<spoken></spoken>")).toEqual({ answer: "The answer.", spoken: null });
    expect(splitSpoken("The answer.\n<spoken>Spoken: Say this.</spoken>").spoken).toBe("Say this.");
  });

  it("never takes a task's per-card or Next lines: a block left open, or a Spoken label, stops at the first of them", () => {
    const finale = "[prp_0007] Approves the meal expense so it is paid with the next payroll.\nNext: I will submit the run once it is decided.";
    // An unclosed block before them, and a closed one with them inside: the lines stay the answer's (parseFinaleLines).
    expect(splitSpoken(`Filed one change [res_0001].\n<spoken>One change waits for your approval.\n${finale}`)).toEqual({ answer: `Filed one change [res_0001].\n\n${finale}`, spoken: "One change waits for your approval." });
    expect(splitSpoken(`Filed one change.\n<spoken>One change waits.\n${finale}\n</spoken>`)).toEqual({ answer: `Filed one change.\n\n${finale}`, spoken: "One change waits." });
    expect(splitSpoken(`Filed one change.\n\nSpoken: One change waits for your approval.\n${finale}`)).toEqual({ answer: `Filed one change.\n${finale}`, spoken: "One change waits for your approval." });
    // Where they belong, before the block, nothing moves.
    expect(splitSpoken(`Filed one change.\n${finale}\n<spoken>One change waits.</spoken>`)).toEqual({ answer: `Filed one change.\n${finale}`, spoken: "One change waits." });
  });

  it("takes a last paragraph labelled Spoken when the model wrote the label instead of the tags", () => {
    expect(splitSpoken("The answer.\n\nSpoken: Say this now.")).toEqual({ answer: "The answer.", spoken: "Say this now." });
    expect(splitSpoken("The answer.\n\n**Spoken:** Say this now.")).toEqual({ answer: "The answer.", spoken: "Say this now." });
    // Prose after a blank line is no block, and text with no marker comes back exactly as written.
    const prose = "Spoken: is a word.\n\nThe rest of the answer.";
    expect(splitSpoken(`Lead.\n${prose}`)).toEqual({ answer: `Lead.\n${prose}`, spoken: null });
    const plain = "  Gross pay rose by $320.00 [res_0041].\n";
    expect(splitSpoken(plain)).toEqual({ answer: plain, spoken: null });
  });

  it("cuts it from a provider's native items too, leaving reasoning exactly as sent", () => {
    const reasoning = { type: "reasoning", encrypted_content: "x", summary: [{ type: "summary_text", text: "Then a <spoken> block." }] };
    const native = [reasoning, { type: "message", role: "assistant", content: [{ type: "output_text", text: "The answer.\n<spoken>Say it.</spoken>" }] }];
    expect(withoutSpoken(native)).toEqual([reasoning, { type: "message", role: "assistant", content: [{ type: "output_text", text: "The answer." }] }]);
    expect(withoutSpoken({ scripted: true, text: "A.\n<spoken>B.</spoken>", calls: 0 })).toEqual({ scripted: true, text: "A.", calls: 0 });
    expect(withoutSpoken([{ role: "assistant", content: "A.\n<spoken>B.</spoken>" }])).toEqual([{ role: "assistant", content: "A." }]);
  });
});

describe("the number check", () => {
  const good = "Eight approvals wait for you. The most urgent is Lena Brooks's raise, about ninety-six thousand dollars, due October thirtieth at eleven p.m. Next are the pay run, up three point four percent, and Mira Delgado's expense. Plus five more.";

  it("passes words that say the answer's own figures", () => {
    expect(checkSpoken(good, ANSWER)).toEqual({ ok: true, offending: [], words: wordsOf(good), sentences: 3 });
  });

  it("reads number words back as digits: counts, days, clock times, years, percents and money", () => {
    const f = figuresOf("Eleven requests, a hundred dollars, nine oh five a.m., October twenty-third to twenty-seventh, twenty twenty-six, three point four percent, twelve hundred dollars and forty cents.");
    expect(f.numbers.map((n) => [n.value, n.money, n.percent])).toEqual([[11, false, false], [100, true, false], [3.4, false, true], [1200.4, true, false]]);
    expect(f.times).toEqual([{ h: 9, m: 5, meridiem: "am" }]);
    // The year said after a range of days is the range's year.
    expect(f.dates).toEqual([{ y: 2026, m: 10, d: 23 }, { y: 2026, m: 10, d: 27 }]);
    expect(checkSpoken("Eleven requests are open, the last at eleven p.m.", "11 requests are open; the last closes at 11:00 PM.").ok).toBe(true);
    expect(checkSpoken("It is due October thirtieth, twenty twenty-six, at noon.", "Due October 30, 2026 at 12:00 PM.").ok).toBe(true);
    expect(checkSpoken("Eight are waiting.", "8 are waiting.").ok).toBe(true);
  });

  it("fails a figure the answer does not hold, and says which", () => {
    expect(checkSpoken("Ten approvals wait for you.", ANSWER)).toMatchObject({ ok: false, offending: ["10"] });
    expect(checkSpoken("The raise is due October thirty-first.", ANSWER)).toMatchObject({ ok: false, offending: ["-10-31"] });
    expect(checkSpoken("The earliest is due at ten p.m.", ANSWER)).toMatchObject({ ok: false, offending: ["10:00pm"] });
    expect(checkSpoken("The pay run is up four percent.", ANSWER)).toMatchObject({ ok: false, offending: ["4 percent"] });
    expect(checkSpoken("Eleven are waiting.", "8 are waiting.").ok).toBe(false);
  });

  it("allows money its rounding, within half of its own last written digit, and no further", () => {
    expect(checkSpoken("The raise is about ninety-six thousand dollars.", ANSWER).ok).toBe(true);
    expect(checkSpoken("The raise is ninety-six thousand two hundred fifty dollars.", ANSWER).ok).toBe(true);
    expect(checkSpoken("The raise is about ninety-seven thousand dollars.", ANSWER).ok).toBe(false);
    expect(checkSpoken("The lunch was about eighty-six dollars.", ANSWER).ok).toBe(true);
    expect(checkSpoken("The lunch was eighty-six dollars and forty cents.", ANSWER).ok).toBe(true);
    expect(checkSpoken("The lunch was about eighty-seven dollars.", ANSWER).ok).toBe(false);
    expect(checkSpoken("Gross pay is about four hundred thousand dollars.", ANSWER).ok).toBe(true);
    expect(checkSpoken("Gross pay is about five hundred thousand dollars.", ANSWER).ok).toBe(false);
  });

  it("checks a count only against the answer's numbers that are no date: a day passes only inside its date", () => {
    // The answer has no ten, only November 10: "Ten approvals" once passed on the date's day.
    const dated = "Eight approvals wait for you; the CA EDD response is due November 10 [res_0003].";
    expect(checkSpoken("Ten approvals wait for you.", dated)).toMatchObject({ ok: false, offending: ["10"] });
    expect(checkSpoken("Eight approvals wait. The CA EDD response is due November tenth.", dated).ok).toBe(true);
    expect(checkSpoken("Eight approvals wait. The CA EDD response is due November 10.", dated).ok).toBe(true);
    // A day after another month is another date, and the date's year said alone is still its year.
    expect(checkSpoken("The CA EDD response is due December tenth.", dated).ok).toBe(false);
    expect(checkSpoken("It is due in twenty twenty-six.", "It is due November 10, 2026.").ok).toBe(true);
    expect(checkSpoken("Twenty six are due.", "It is due November 26, 2026.").ok).toBe(false);
  });

  it("takes plus N more as exact: the answer's count less the items the spoken text names", () => {
    const items = "8 are waiting.\n- **The raise**: due Friday\n- **The bonus**: due Monday\n- **Ruth Okoro's time off**: due Tuesday";
    expect(checkSpoken("Eight are waiting. The raise and the bonus come first, plus six more.", items).ok).toBe(true);
    expect(checkSpoken("Eight are waiting. The raise, the bonus and Ruth Okoro's time off come first, plus five more.", items).ok).toBe(true);
    // Any gap of one to four items once passed; only the exact remainder does now.
    for (const n of ["four", "five", "seven", "twelve"]) expect(checkSpoken(`Eight are waiting. The raise and the bonus come first, plus ${n} more.`, items).ok, n).toBe(false);
    // An item named in other words counts only when every word of its label is said.
    expect(checkSpoken("Eight are waiting. Ruth's time off comes first, plus seven more.", items).ok).toBe(false);
    expect(checkSpoken("Eight are waiting. Ruth's time off comes first, plus eight more.", items).ok).toBe(true);
    // With no count of its own, the answer's items and its remainder are the count.
    expect(checkSpoken("The raise comes first, plus three more.", "- **The raise**: due Friday\n- **The bonus**: due Monday\nPlus two more.").ok).toBe(true);
    expect(checkSpoken("The raise is the one that is due first.", "The raise is due first.").ok).toBe(true);
  });

  it("holds at most four sentences and sixty words", () => {
    const long = Array.from({ length: SPOKEN_LIMITS.words + 1 }, () => "word").join(" ");
    expect(checkSpoken(long, ANSWER)).toMatchObject({ ok: false, offending: [], words: 61 });
    expect(checkSpoken("", ANSWER).ok).toBe(false);
    const five = "Eight approvals wait. They are urgent. Lena Brooks's raise is first. The pay run is next. Mira Delgado's expense waits.";
    expect(checkSpoken(five, ANSWER)).toMatchObject({ ok: false, offending: [], sentences: 5 });
    expect(checkSpoken(five.replace(" They are urgent.", ""), ANSWER)).toMatchObject({ ok: true, sentences: 4 });
  });
});

describe("code's own summary (the fallback)", () => {
  it("is the opening sentence and the first bullet, for the ear, and passes the check", () => {
    const said = codeSpoken(ANSWER)!;
    expect(said).toBe("Eight approvals wait for you; the earliest is due October thirtieth at eleven p.m. Lena Brooks's raise, about ninety-six thousand dollars a year, due October thirtieth.");
    expect(said).not.toMatch(/[[\]()*#$%]|res_|\d/);
    expect(checkSpoken(said, ANSWER).ok).toBe(true);
  });

  it("leaves out a task's per-card and Next lines, the receipt's list, ids and asides, and stays within sixty words", () => {
    expect(codeSpoken("Filed two changes [res_0001].\n[prp_0001] Approves the meal expense.\nNext: I will submit the run.")).toBe("Filed two changes.");
    expect(codeSpoken("[prp_0001] Approves the meal expense.\nNext: I will submit the run.")).toBeNull();
    expect(codeSpoken("I could not match the figures in my answer to the records I read, so here is what those records say.\n\nWhat I read:\n- Read pay_2026_10_30 flagged rows (res_0200)"))
      .toBe("I could not match the figures in my answer to the records I read, so here is what those records say.");
    expect(codeSpoken("Proposed an off-cycle payment of $1,234.56 for Owen Mercer (wrk_0031) on 2026-11-02; it waits for approval.")).toBe("Proposed an off-cycle payment of about one thousand two hundred dollars for Owen Mercer on November second, twenty twenty-six; it waits for approval.");
    const long = `${Array.from({ length: 40 }, (_, i) => `word${"abcdefghijklmnopqrstuvwxyz"[i % 26]}`).join(" ")}, and then ${Array.from({ length: 40 }, () => "more").join(" ")}.`;
    expect(wordsOf(codeSpoken(long)!)).toBeLessThanOrEqual(SPOKEN_LIMITS.words);
  });

  it("rounds money once, from the amount itself, to two significant figures, and reads an abbreviated month as its date", () => {
    // $1,249.99 was rounded to $1,250 first and then to 1,300, which its own check refused.
    const money = "The bonus is $1,249.99 for Owen Mercer.";
    expect(codeSpoken(money)).toBe("The bonus is about one thousand two hundred dollars for Owen Mercer.");
    expect(checkSpoken(codeSpoken(money)!, money).ok).toBe(true);
    expect(codeSpoken("Gross pay is $96,250.00 a year.")).toBe("Gross pay is about ninety-six thousand dollars a year.");
    expect(codeSpoken("It costs $999.60.")).toBe("It costs about one thousand dollars.");
    // "Oct. 30" was "Oct. Thirty": the month's full stop opened a new sentence before its date was read.
    const dated = "The run pays on Oct. 30 at 9:00 AM.";
    expect(codeSpoken(dated)).toBe("The run pays on October thirtieth at nine a.m.");
    expect(checkSpoken(codeSpoken(dated)!, dated).ok).toBe(true);
    expect(codeSpoken("See No. 5 on the list. 8 approvals wait.")).toBe("See No. five on the list. Eight approvals wait.");
  });

  it("cleans a model's words for the ear without changing what they say", () => {
    expect(cleanForEar("**Lena Brooks** (Engineering) is due [res_0001] in the panel (prp_0001).")).toBe("Lena Brooks, Engineering, is due.");
    expect(cleanForEar("Two requests: tor_0003 (Nov 23 to 27, 24 hours) and tor_0007 (Dec 14, 8 hours).")).toBe("Two requests: Nov 23 to 27, 24 hours, and Dec 14, 8 hours.");
    expect(cleanForEar("<spoken>- Audit #12 ran on screen.</spoken>")).toBe("Audit 12 ran.");
  });
});

describe("the words a run ends with (draftSpoken)", () => {
  it("keeps the model's block when it passes, and writes a figure it left in digits in words", () => {
    expect(draftSpoken(ANSWER, "**8** approvals wait for you. The most urgent is due October 30 [res_0101].")).toMatchObject({
      source: "model", text: "Eight approvals wait for you. The most urgent is due October thirtieth.", draft: { ok: true }, call: null,
    });
  });

  it("settles none when the block fails or is missing, so nothing waits on a call; the cursor assistant keeps code's summary", () => {
    expect(draftSpoken(ANSWER, "Ten approvals wait for you.")).toEqual({ text: null, source: null, draft: { ok: false, offending: ["10"], words: 5, sentences: 1 }, call: null });
    expect(draftSpoken(ANSWER, null)).toEqual({ text: null, source: null, draft: null, call: null });
    expect(draftSpoken(ANSWER, null, { code: true })).toEqual({ text: codeSpoken(ANSWER), source: "code", draft: null, call: null });
  });
});

describe("settling the words on demand (settleSpoken)", () => {
  const result = (text: string, x: Partial<ModelStepResult> = {}): ModelStepResult => ({ stop: "final", text, toolCalls: [], native: [], usage: { input: 300, cached: 0, cacheWrite: 0, output: 40, reasoning: 0 }, servedBy: "t", requestId: "req_1", ...x });
  const settled: number[] = [];
  const ledger = (ok = true): SpendLedger => ({
    reserve: async () => (ok ? { ok: true, reservationId: "r1" } : { ok: false, code: "BUDGET_EXCEEDED", cap: "run", spentMicros: 1 }),
    settle: async (_id, micros) => { settled.push(micros); }, release: async () => undefined, spent: async () => 0,
  });
  const reqs: ModelStepRequest[] = [];
  const live = (reply: (r: ModelStepRequest) => ModelStepResult | Promise<ModelStepResult>): ModelProvider => ({ id: "openai", model: "gpt-5.6-luna", label: "l", live: true, step: async (r) => { reqs.push(r); return reply(r); } });
  const failedDraft = checkSpoken("Ten approvals wait for you.", ANSWER);
  const input: { runId: string; companyId: string; model: string; answer: string; draft: SpokenCheck | null; call: boolean } = { runId: "run_0001", companyId: "cmp_larkspur", model: "gpt-5.6-luna", answer: ANSWER, draft: failedDraft, call: true };
  const go = (p: ModelProvider, l = ledger(), extra: Partial<typeof input> = {}) => settleSpoken({ provider: p, ledger: l, prices: LUNA }, { ...input, ...extra });
  /** What a call that came back with nothing counted settles at: its input estimate, as the loop's failed live step. */
  const inputEstimate = (r: ModelStepRequest) => usdToMicros(reserveUsd(Math.ceil((r.frozenPrompt.length + JSON.stringify(r.history).length) / 4), 0, LUNA));

  it("makes one small call, with the finished answer as data and the gateway kind spoken, and keeps a passing reply", async () => {
    reqs.length = 0; settled.length = 0;
    const s = await go(live(() => result("Eight approvals wait for you. Lena Brooks's raise is due October thirtieth.")));
    expect(s.record).toMatchObject({ source: "call", text: "Eight approvals wait for you. Lena Brooks's raise is due October thirtieth.", draft: { ok: false, offending: ["10"] }, call: { check: { ok: true }, requestId: "req_1" } });
    expect(reqs).toHaveLength(1);
    expect(reqs[0]).toMatchObject({ frozenPrompt: SPOKEN_PROMPT, tools: [], effort: "low", cacheKey: "weft:main:spoken:cmp_larkspur" });
    expect(aigKindOf(reqs[0]!.cacheKey)).toBe("spoken");
    const asked = (reqs[0]!.history[0] as { text: string }).text;
    expect(asked.startsWith("<answer>")).toBe(true);
    expect(asked).not.toContain("res_0101");
    // Counted like any model call: reserved under the run and settled at its real cost.
    expect(s.usage).toEqual({ input: 300, cached: 0, cacheWrite: 0, output: 40, reasoning: 0 });
    expect(s.costMicros).toBeGreaterThan(0);
    expect(settled).toEqual([s.costMicros]);
  });

  it("falls back to code's summary when the reply fails its check, throws, times out or the ledger refuses; a call with nothing counted settles at its input estimate", async () => {
    reqs.length = 0; settled.length = 0;
    const failed = await go(live(() => result("Nine approvals wait for you.")), ledger(), { draft: null });
    expect(failed.record).toMatchObject({ source: "code", text: codeSpoken(ANSWER), draft: null, call: { check: { ok: false, offending: ["9"] } } });
    expect(failed.costMicros).toBe(settled[0]);
    const threw = await go(live(() => { throw new Error("down"); }));
    expect(threw.record).toMatchObject({ source: "code", call: { check: null, requestId: null } });
    expect(threw).toMatchObject({ usage: null, costMicros: inputEstimate(reqs.at(-1)!) });
    const timedOut = await go(live(() => result("", { stop: "error", usage: { input: 0, cached: 0, cacheWrite: 0, output: 0, reasoning: 0 }, error: { code: "PROVIDER_TIMEOUT", message: "slow", retryable: true } })));
    expect(timedOut.record).toMatchObject({ source: "code" });
    expect(timedOut.costMicros).toBe(inputEstimate(reqs.at(-1)!));
    expect(settled.slice(1)).toEqual([threw.costMicros, timedOut.costMicros]);
    reqs.length = 0;
    const refused = await go(live(() => result("x")), ledger(false));
    expect(refused.record).toMatchObject({ source: "code", call: null });
    expect(refused.costMicros).toBe(0);
    expect(reqs).toHaveLength(0);
  });

  it("makes no call on the scripted provider, nor for a run that asks for none (the cursor assistant)", async () => {
    const scripted: ModelProvider = { ...live(() => result("x")), live: false };
    reqs.length = 0;
    expect((await go(scripted)).record).toMatchObject({ source: "code", call: null });
    expect((await go(live(() => result("x")), ledger(), { call: false })).record).toMatchObject({ source: "code", call: null });
    expect(reqs).toHaveLength(0);
  });
});

describe("through the loop, and on demand", () => {
  const clock: SimClock = { now: () => "2026-10-26T16:00:00.000Z", rate: () => 0, advance: async () => undefined, set: async () => undefined };
  let dataDir: string;
  let db: Db;
  let n = 0;
  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "weft-spoken-"));
    db = openDb({ dataDir });
    await migrate(db);
  });
  afterEach(async () => {
    await closeDb(db);
    rmSync(dataDir, { recursive: true, force: true });
  });

  const read: ToolOutcome = { ok: true, status: "done", resultId: "res_0200", data: { flagged: [{ worker: "Rowan Achebe", before_cents: 400000, after_cents: 432000, result_id: "res_0041" }] }, summary: "Read pay_2026_10_30 flagged rows", actionSeq: null, artifactRef: null, tainted: false, label: "synthetic" };
  const exec = () => createFakeExecutor([...CHAT_TOOLS.map((name) => ({ name, effect: "read" as const })), { name: "payroll.get_run", effect: "read" as const, handler: () => read }]);
  const script = (answer: string): Script => ({ match: "raise", agents: { main: [
    { output: [{ type: "function_call", name: "payroll__get_run", arguments: { run_id: "pay_2026_10_30" } }] },
    { output: [{ type: "text", text: answer }] },
  ] } });
  const ask = async (provider: ModelProvider) => {
    const rt = createAgentRuntime({ db, clock, executor: exec(), provider, ledger: createSpendLedger({ dir: join(dataDir, "spend"), caps: { runUsd: 0.1, dayUsd: 2, liveUsd: 0.5 } }), routinesView: { get: async () => null } });
    const h = { runId: `run_${String(++n).padStart(4, "0")}`, token: "tok" };
    await rt.startChat(h, { text: "Why is the raise flagged?", recipe: "chat", pageContext: null });
    const run = await rt.settled(h.runId);
    const steps = await rt.store.steps(h.runId);
    await rt.idle();
    const terminalOf = async () => (await rt.store.steps(h.runId)).findLast((s) => s.stage === "terminal")!;
    return { rt, run, steps, terminal: steps.findLast((s) => s.stage === "terminal")!, model: steps.findLast((s) => s.kind === "model_call")!, terminalOf };
  };
  const ANSWERED = "Gross pay for Rowan Achebe rose to $4,320.00 after a raise [res_0041].";
  const CODE = "Gross pay for Rowan Achebe rose to about four thousand three hundred dollars after a raise.";

  it("cuts the block before the step row, the grounding check and the stored answer, and ends at once with none when it fails", async () => {
    // The block holds a figure no result has: it never reaches the grounding check, so no repair is spent on it.
    const { rt, run, steps, terminal, model, terminalOf } = await ask(scriptedProvider({ scriptsDir: dataDir, scripts: { chat_raise: script(`${ANSWERED}\n\n<spoken>Rowan Achebe's gross pay rose to about four thousand three hundred dollars after a raise. It was nine hundred ninety-nine dollars.</spoken>`) } }));
    expect(run).toMatchObject({ status: "done", summary: ANSWERED });
    expect((model.result as { text: string }).text).toBe(ANSWERED);
    expect(steps.filter((s) => s.kind === "notice")).toEqual([]);
    // No other step holds the block: the model step's text and its native items (replayed to the model) are cut too.
    expect(JSON.stringify(steps.filter((s) => s.stage !== "terminal"))).not.toMatch(/spoken|nine hundred/);
    // The block's second sentence names a figure the answer does not hold: no words yet, so the trace has none.
    expect((terminal.result as { spoken: SpokenRecord }).spoken).toMatchObject({ text: null, source: null, draft: { ok: false, offending: ["$999"] }, call: null });
    expect(spokenOf(steps)).toBeNull();
    // Voice asks: the scripted provider gets code's summary, kept on the terminal row for the trace and the next ask.
    expect(await rt.spoken(run.id, { answer: ANSWERED })).toBe(CODE);
    const kept = await terminalOf();
    expect((kept.result as { spoken: SpokenRecord; status: string }).spoken).toMatchObject({ source: "code", text: CODE, draft: { ok: false } });
    expect((kept.result as { status: string }).status).toBe("done");
    expect(spokenOf(await rt.store.steps(run.id))).toBe(CODE);
    expect(await rt.spoken(run.id, { answer: "something else entirely" })).toBe(CODE);
    expect((await rt.store.steps(run.id)).length, "no step is added").toBe(steps.length);
  });

  it("keeps a block that passes, and with no block ends with none", async () => {
    const kept = await ask(scriptedProvider({ scriptsDir: dataDir, scripts: { chat_raise: script(`${ANSWERED}\n<spoken>Rowan Achebe's gross pay rose to about four thousand three hundred dollars after a raise.</spoken>`) } }));
    expect(kept.run.summary).toBe(ANSWERED);
    expect((kept.terminal.result as { spoken: SpokenRecord }).spoken).toMatchObject({ source: "model", text: "Rowan Achebe's gross pay rose to about four thousand three hundred dollars after a raise." });
    expect(await kept.rt.spoken(kept.run.id, { answer: ANSWERED })).toBe("Rowan Achebe's gross pay rose to about four thousand three hundred dollars after a raise.");
    const none = await ask(scriptedProvider({ scriptsDir: dataDir, scripts: { chat_raise: script(ANSWERED) } }));
    expect((none.terminal.result as { spoken: SpokenRecord }).spoken).toEqual({ text: null, source: null, draft: null, call: null });
  });

  it("on a live provider the run makes no call of its own; voice's ask makes one, once, counted in the run's cost and its trace", async () => {
    const inner = scriptedProvider({ scriptsDir: dataDir, scripts: { chat_raise: script(ANSWERED) } });
    const spokenCalls: ModelStepRequest[] = [];
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => { release = r; });
    // Counted as live (the scripted words, at Luna's prices), as the run cap tests do.
    const provider: ModelProvider = { ...inner, live: true, step: async (r) => {
      if (r.frozenPrompt !== SPOKEN_PROMPT) return inner.step(r);
      spokenCalls.push(r);
      await held;
      return { stop: "final", text: "Rowan Achebe's gross pay rose to about four thousand three hundred dollars.", toolCalls: [], native: [], usage: { input: 200, cached: 0, cacheWrite: 0, output: 20, reasoning: 0 }, servedBy: "scripted", requestId: "req_s" };
    } };
    const { rt, run, steps, terminal, terminalOf } = await ask(provider);
    expect(spokenCalls, "the run ended at once, with no second call").toHaveLength(0);
    expect((terminal.result as { spoken: SpokenRecord }).spoken).toMatchObject({ source: null, text: null });
    const modelCost = steps.filter((s) => s.kind === "model_call").reduce((a, s) => a + s.costUsdMicros, 0);
    expect(run.costUsdMicros).toBe(modelCost);
    // Two asks at once make one call; a third, later, reads the kept words.
    const [a, b] = [rt.spoken(run.id, { answer: ANSWERED }), rt.spoken(run.id, { answer: ANSWERED })];
    await vi.waitFor(() => expect(spokenCalls).toHaveLength(1));
    release();
    expect(await a).toBe("Rowan Achebe's gross pay rose to about four thousand three hundred dollars.");
    expect(await b).toBe(await a);
    expect(await rt.spoken(run.id, { answer: ANSWERED })).toBe(await a);
    expect(spokenCalls).toHaveLength(1);
    expect(spokenCalls[0]!.runId).toBe(run.id);
    const kept = await terminalOf();
    expect((kept.result as { spoken: SpokenRecord }).spoken).toMatchObject({ source: "call", call: { requestId: "req_s" } });
    expect(kept.usage).toEqual({ input: 200, cached: 0, cacheWrite: 0, output: 20, reasoning: 0 });
    expect(kept.costUsdMicros).toBeGreaterThan(0);
    const after = (await rt.store.getRun(run.id))!;
    expect(after.costUsdMicros).toBe(modelCost + kept.costUsdMicros);
    expect(summarize(await rt.store.steps(run.id))).toMatchObject({ modelCalls: 2, usd: after.costUsdMicros / 1e6 });
  });
});

function wordsOf(s: string): number {
  return s.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w)).length;
}

describe("a closing tag written without its bracket", () => {
  it("still closes the block, so no tag reaches the spoken words or the answer (seen live, 2026-10-28)", async () => {
    const { splitSpoken } = await import("../../contracts/src/ext/spoken");
    const out = splitSpoken("Three pending time-off items need attention.\n\n<spoken>\nThree pending time-off items need attention. Ruth Okoro's vacation has a coverage conflict. </spoken");
    expect(out.answer).toBe("Three pending time-off items need attention.");
    expect(out.spoken).toBe("Three pending time-off items need attention. Ruth Okoro's vacation has a coverage conflict.");
  });
});

