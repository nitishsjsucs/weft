// The conversation spec's pure rules (src/ext/assist.ts, src/ext/agent-page.ts): the show tier of a request in the
// person's own words (typed, spoken, unpunctuated), the named allowlist of each tier and the client fence that plays
// effects by it, a spoken decision, a "tell me more", where an answer goes (short at the pointer, long in the panel),
// and the code line a waiting turn adds for the cards it filed.
import { describe, expect, it } from "vitest";
import {
  answerShape, ASSIST_COPY, ASSIST_TIER_TOOLS, ASSIST_TOOLS, assistToolsFor, readsChoice, readsMore, readsShortText, readsShowRequest, readsVoiceDecision, sentenceCount,
  SHORT_ANSWER, SHOW_TIERS, tierPlays, visibleAnswerText, type AnswerShapeInput, type ShowTier,
} from "../src/ext/assist";
import { answerForThread, FILED_LINE_CHARS, filedLine, fitFiledLine, THREAD_PRIOR_CHARS, THREAD_PRIOR_TURNS } from "../src/ext/agent-page";

/** Phrasings from the cursor assistant's browser and eval scenarios, the live gate, and spoken transcripts as Moonshine writes them (lower case, no punctuation). */
const TIERS: readonly [string, ShowTier][] = [
  // show: a clause that asks to be shown, opened, taken, pointed at or highlighted
  ["Show me Lena's paycheck on the Oct 30 run", "show"],
  ["Show me the Oct 30 payroll flags", "show"],
  ["Show me the needs review section", "show"],
  ["Show me Lena's pay tab", "show"],
  ["Open the account executive's record", "show"],
  ["Open this row", "show"],
  ["open this one", "show"],
  ["Take me to Background work", "show"],
  ["Take me to the contractors page", "show"],
  ["take me there", "show"],
  ["Can you show me where to submit payroll?", "show"],
  ["Please show me where I approve this", "show"],
  ["Show me where I approve Ruth's time off", "show"],
  ["go to payroll", "show"],
  ["go back to the inbox", "show"],
  ["navigate to settings", "show"],
  ["jump to the calendar tab", "show"],
  ["pull up hollis grey", "show"],
  ["bring up the oct 30 run", "show"],
  ["highlight the flagged rows", "show"],
  ["point me to the approvals", "show"],
  ["point at the needs review section", "show"],
  ["can i see lenas paycheck", "show"],
  ["could I see the audit log", "show"],
  ["let me see the inbox", "show"],
  ["i want to see hollis's record", "show"],
  ["um show me the people page", "show"],
  ["okay so open payroll", "show"],
  ["show me that", "show"],
  ["show him", "show"],
  ["show me how to run payroll", "show"],
  ["put lenas record on screen", "show"],
  ["Compare the last three pay runs and show me the outliers", "show"],
  ["go to payroll and tell me how many need review", "show"],
  ["hey weft take me to time off", "show"],
  ["could you open the expenses page please", "show"],
  ["open lena's record", "show"],
  ["open up the inbox", "show"],
  ["go to time off", "show"],
  ["display the oct 30 run", "show"],
  ["open the enrollment page", "show"],
  ["go to wrk_0026", "show"],
  // walk
  ["Walk me through submitting the draft", "walk"],
  ["walk me through running payroll", "walk"],
  ["um walk us through onboarding a new hire", "walk"],
  ["give me a walkthrough of the inbox", "walk"],
  ["walk me through payroll and show me the flags", "walk"],
  // locate: where is, which button
  ["Where is the audit log?", "locate"],
  ["Where do I approve Zed's time off?", "locate"],
  ["Where do I approve Ruth's time off?", "locate"],
  ["Where do I switch persona?", "locate"],
  ["Where is Viewing as?", "locate"],
  ["Where is the clock?", "locate"],
  ["Where is the benefits reconciliation?", "locate"],
  ["where's my inbox", "locate"],
  ["wheres the needs review section", "locate"],
  ["where can i see the time off calendar", "locate"],
  ["where do i find the tax rates", "locate"],
  ["where are my expense claims", "locate"],
  ["um so where is the audit log", "locate"],
  ["which button approves this", "locate"],
  ["which tab has lenas pay", "locate"],
  ["tell me where payroll is", "locate"],
  ["do you know where the routines are", "locate"],
  // none: answers in words
  ["How do I run payroll end to end?", "none"],
  ["Could you tell me how to request time off?", "none"],
  ["How do I request time off", "none"],
  ["How many paychecks need review on this draft?", "none"],
  ["How many people work in Hardware?", "none"],
  ["Why is the NY raise flagged in the Oct 30 payroll?", "none"],
  ["why is lena flagged", "none"],
  ["Explain this to me.", "none"],
  ["explain this", "none"],
  ["what is this", "none"],
  ["whats on the page", "none"],
  ["what does this card mean", "none"],
  ["tell me about the oct 30 run", "none"],
  ["describe this expense", "none"],
  ["who approved this", "none"],
  ["Approve this", "none"],
  ["please approve it", "none"],
  ["Approve everything in my Inbox", "none"],
  ["Give Felix Wainwright a raise of 2 percent from November 16", "none"],
  ["Pay Hollis Grey an off-cycle bonus of $1,500.00 with payday Oct 27", "none"],
  ["Get Lena Brooks's expense ready for payday", "none"],
  ["Show payroll cost by month", "none"],
  // "open", "display" and "go to" as everyday words, with no object to show
  ["Open enrollment: when does it end?", "none"],
  ["Open requests from Lena?", "none"],
  ["Open roles in engineering?", "none"],
  ["Open items for this week?", "none"],
  ["Display name for Lena?", "none"],
  ["Go to market budget?", "none"],
  ["open hollis grey", "none"],
  ["show me how many paychecks need review", "none"],
  ["show me why lena is flagged", "none"],
  ["show me whether the oct 30 run is approved", "none"],
  ["show me the total for october", "none"],
  ["show me who has not enrolled in benefits", "none"],
  ["show me all people with a raise this year", "none"],
  ["show me a breakdown of expenses per department", "none"],
  ["can i see how much we paid in october", "none"],
  ["when is payday", "none"],
  ["is the october run approved", "none"],
  ["tell me more", "none"],
  ["Lena Brooks (wrk_0026)", "none"],
  ["thanks", "none"],
  ["", "none"],
  ["um", "none"],
  // a comma or a full stop after the verb, or the filler "let me see": what follows still decides
  ["Let me see, how many people did we hire in October?", "none"],
  ["Okay, let me see. What's the total payroll cost this month?", "none"],
  ["Hmm let me see... who approved Lena's raise?", "none"],
  ["Show me, how many open requests are there?", "none"],
  ["I want to see, um, why lena's pay dropped", "none"],
  ["show me uh how many paychecks need review", "none"],
  ["let me see", "none"],
  ["show me", "none"],
  ["I want to see.", "none"],
  ["Let me see. Thanks.", "none"],
  ["Show me: Lena's paycheck", "show"],
  ["Let me see, open the inbox.", "show"],
  ["Okay, take me there.", "show"],
  // a data question after a show verb ("what", "which" with a clause, a sum, an average, a count), a clause that leads
  // with a data verb, or one that says what is not there: answered in words, even when it names the page
  ["show me what Lena earns", "none"],
  ["show me the average salary", "none"],
  ["show me the sum of all bonuses", "none"],
  ["show me the number of people in NY", "none"],
  ["show me which people are in New York", "none"],
  ["Can you show me what the payroll total is", "none"],
  ["Show me. Count the people on this page.", "none"],
  ["Count the people on this page", "none"],
  ["Add up the amounts on the page", "none"],
  ["List everyone on the page in New York", "none"],
  ["Compare the two paychecks on screen", "none"],
  ["lena isn't on the page", "none"],
  ["anything odd on this page", "none"],
  ["I can't find the audit log on the page", "none"],
  ["don't open anything, just tell me the total", "none"],
  ["no, show me Lena's paycheck", "show"],
  ["no wait, take me to the inbox", "show"],
  ["show me which button approves this", "show"],
  ["bring lenas record up on the page", "show"],
  ["pull up lena's paycheck on screen", "show"],
];

describe("readsShowRequest", () => {
  it(`reads ${TIERS.length} phrasings, typed and spoken, into their tiers`, () => {
    expect(TIERS.length).toBeGreaterThanOrEqual(80);
    const wrong = TIERS.filter(([q, t]) => readsShowRequest(q) !== t).map(([q, t]) => `${JSON.stringify(q)}: ${readsShowRequest(q)} (want ${t})`);
    expect(wrong).toEqual([]);
  });

  it("reads a transcript the same with or without punctuation and capitals", () => {
    for (const [q, t] of TIERS) {
      const spoken = q.toLowerCase().replace(/[?.!,;:]/g, "");
      if (/\(/.test(q)) continue;
      expect(readsShowRequest(spoken), spoken).toBe(t);
    }
  });

  it("a question that leads with open, display or go asks about something: nothing moves", () => {
    expect(readsShowRequest("Open the inbox?")).toBe("none");
    expect(readsShowRequest("Go to the Oct 30 run?")).toBe("none");
    expect(readsShowRequest("Display the audit log?")).toBe("none");
    // Asked politely, it is still a request to be shown; so is a statement, and a show verb before a question mark.
    expect(readsShowRequest("Can you open the inbox?")).toBe("show");
    expect(readsShowRequest("Open the inbox.")).toBe("show");
    expect(readsShowRequest("Show me the inbox?")).toBe("show");
    // The question mark belongs to its own clause only.
    expect(readsShowRequest("Open the inbox. Is anything waiting?")).toBe("show");
  });

  it("an explanation that leads the request wins over a show verb later on", () => {
    expect(readsShowRequest("Explain this and show me where it is")).toBe("none");
    expect(readsShowRequest("What is this? Take me to its page")).toBe("none");
    expect(readsShowRequest("Where is it? Take me there")).toBe("show");
  });

  it("a choice is read by its shape (the API gives it the earlier request's tier)", () => {
    expect(readsChoice("Lena Brooks (wrk_0026)")).toBe(true);
    expect(readsChoice("The proposal (prp_0007)")).toBe(true);
    expect(readsChoice("Lena Brooks wrk_0026")).toBe(false);
  });
});

describe("the tiers' named allowlists and the client fence", () => {
  it("none has the 10 reads, ui.say and ui.handoff; locate adds ui.point; show and walk have all 16", () => {
    expect(SHOW_TIERS).toEqual(["show", "walk", "locate", "none"]);
    expect(ASSIST_TIER_TOOLS.none).toHaveLength(12);
    expect(ASSIST_TIER_TOOLS.none.filter((t) => t.startsWith("ui."))).toEqual(["ui.say", "ui.handoff"]);
    expect(ASSIST_TIER_TOOLS.locate).toHaveLength(13);
    expect(ASSIST_TIER_TOOLS.locate.filter((t) => t.startsWith("ui."))).toEqual(["ui.point", "ui.say", "ui.handoff"]);
    expect(ASSIST_TIER_TOOLS.show).toEqual([...ASSIST_TOOLS]);
    expect(ASSIST_TIER_TOOLS.walk).toEqual([...ASSIST_TOOLS]);
    for (const t of SHOW_TIERS) for (const n of ASSIST_TIER_TOOLS[t]) expect(ASSIST_TOOLS as readonly string[], n).toContain(n);
    // Anything that is not a tier is the narrowest list.
    expect(assistToolsFor(undefined)).toEqual(ASSIST_TIER_TOOLS.none);
    expect(assistToolsFor("everything" as ShowTier)).toEqual(ASSIST_TIER_TOOLS.none);
  });

  it("plays nothing on none, only a ring on locate, everything on show and walk, and nothing for a run with no tier", () => {
    for (const e of ["point", "navigate", "show", "steps"]) {
      expect(tierPlays("none", e), e).toBe(false);
      expect(tierPlays("locate", e), e).toBe(e === "point");
      expect(tierPlays("show", e), e).toBe(true);
      expect(tierPlays("walk", e), e).toBe(true);
      expect(tierPlays(null, e), e).toBe(false);
    }
    expect(tierPlays("show", "say")).toBe(false);
  });
});

describe("readsVoiceDecision and readsMore", () => {
  it("a spoken decision leads the utterance; a question about one is not one", () => {
    for (const q of ["approve", "Approve it", "approve this", "yes approve it", "Yes, approve it", "deny", "deny that one", "reject it", "decline", "confirm", "yes do it", "go ahead", "do it", "okay go ahead", "please approve it", "can you approve it", "i approve", "accept it", "ship it"]) {
      expect(readsVoiceDecision(q), q).toBe(true);
    }
    // Any clause of the utterance, after a short acknowledgement (transcripts carry full stops and exclamation marks).
    for (const q of ["Yes. Approve it.", "Sure. Go ahead.", "Yes! Do it.", "Thanks. Approve.", "Looks good, approve it", "Perfect, deny the second one", "All right then, reject it.", "Okay great, approve both", "Can you approve it?", "approve all of them please"]) {
      expect(readsVoiceDecision(q), q).toBe(true);
    }
    // A card named by its noun or a count, them both, go for it, send it and submit it, and "that's right" before a verb.
    for (const q of ["approve the raise", "approve the time off request", "deny the bonus", "approve all three", "approve all 3 of them", "approve them both", "approve them all", "go for it", "send it", "yes send it", "Yes, submit it.", "submit it", "yep that's right, approve", "correct, approve it", "right, go for it"]) {
      expect(readsVoiceDecision(q), q).toBe(true);
    }
    // An ordinary request that starts with one of the verbs is answered, not refused.
    for (const q of ["confirm the dates for Lena's leave", "send it to Hollis", "submit it to the bank by Friday", "accept the defaults, where are they?", "go for it on the new hire's start date or wait?", "approve Lena's raise and tell me the new pay", "Approve it?", "deny access to the payroll page for Nitish", "confirm the start date", "accept the defaults"]) {
      expect(readsVoiceDecision(q), q).toBe(false);
    }
    for (const q of ["how do I approve this", "why did you propose that", "who approved this", "what happens if I deny it", "show me the approve button", "tell me more", "", "approval status of the oct 30 run"]) {
      expect(readsVoiceDecision(q), q).toBe(false);
    }
    expect(ASSIST_COPY.voiceDecision).toBe("I can't approve or deny by voice. Press Approve or Deny on the card in the panel.");
  });

  it("a request for more of the last answer", () => {
    for (const q of ["tell me more", "Tell me more.", "more detail", "more details please", "expand on that", "go on", "okay go on", "elaborate", "keep going"]) expect(readsMore(q), q).toBe(true);
    for (const q of ["more people than last month?", "how many more paychecks", "go to payroll", "tell me about Lena"]) expect(readsMore(q), q).toBe(false);
  });
});

describe("answerShape", () => {
  const base: AnswerShapeInput = { lane: "assist", tainted: false, cards: 0, chips: 0, choose: null, answer: "Payroll for October runs on Friday, Oct 31." };
  const CASES: readonly [string, Partial<AnswerShapeInput>, "short" | "long"][] = [
    ["one sentence", {}, "short"],
    ["two sentences", { answer: "Payroll for October runs on Friday, Oct. 31. Approvals close the day before." }, "short"],
    ["three sentences", { answer: "Payroll runs Friday. Approvals close Thursday. The bank pays Monday." }, "long"],
    ["a question", { answer: "Which Lena do you mean?" }, "short"],
    ["two short questions", { answer: "Lena Brooks or Lena Ortiz? Pick one." }, "short"],
    ["an exclamation and a sentence", { answer: "Done! Nothing else changes." }, "short"],
    ["a figure with a decimal point", { answer: "Gross pay is $5,302.78 this period [res_0012]." }, "short"],
    ["an abbreviation mid sentence", { answer: "Dr. Okoro's request is on the Time Off page." }, "short"],
    ["no closing full stop", { answer: "Payroll is in the sidebar" }, "short"],
    ["two sentences with no last full stop", { answer: "Payroll is in the sidebar. Open it from there" }, "short"],
    ["a citation does not count as text", { answer: `${"x".repeat(150)} [res_0001, res_0002].` }, "short"],
    ["at the character limit", { answer: `${"a".repeat(159)}.` }, "short"],
    ["over the character limit", { answer: `${"a".repeat(160)}.` }, "long"],
    ["bold is not counted", { answer: "**Payroll** is in the sidebar." }, "short"],
    ["a line break", { answer: "Payroll is in the sidebar.\nOpen it there." }, "long"],
    ["two paragraphs", { answer: "Payroll is in the sidebar.\n\nOpen it there." }, "long"],
    ["a dash list", { answer: "- Lena Brooks" }, "long"],
    ["a star list", { answer: "* Lena Brooks" }, "long"],
    ["a numbered list", { answer: "1. Open the draft." }, "long"],
    ["a heading", { answer: "## Payroll" }, "long"],
    ["a table row", { answer: "| Lena | $10 |" }, "long"],
    ["empty", { answer: "" }, "long"],
    ["tainted", { tainted: true }, "long"],
    ["one card", { cards: 1 }, "long"],
    ["two cards", { cards: 2 }, "long"],
    ["one chip", { chips: 1 }, "short"],
    ["two chips", { chips: 2 }, "long"],
    ["four chips", { chips: 4 }, "long"],
    ["a task", { lane: "task" }, "long"],
    ["a handoff", { lane: "handoff" }, "long"],
    ["more in the panel", { forceLong: true }, "long"],
    ["a choice whose question passes", { choose: { question: "Which Lena do you mean?" }, answer: "Which Lena do you mean?" }, "short"],
    ["a choice whose question is long", { choose: { question: `Which of these do you mean? ${"x".repeat(160)}` } }, "long"],
    ["a choice over a short answer with a list question", { choose: { question: "Which one:\n- Lena\n- Hollis" } }, "long"],
    ["a tainted choice", { choose: { question: "Which Lena?" }, tainted: true }, "long"],
    ["a link reads as its words", { answer: "Open [Payroll](/app/payroll) from the sidebar." }, "short"],
    ["a long link target is not visible text", { answer: `See [Payroll](/app/payroll?${"q".repeat(200)}).` }, "short"],
    ["code marks are not counted", { answer: "Use `Run payroll` on the draft." }, "short"],
    ["an ellipsis ends one sentence", { answer: "Reading the run... It has 4 flags [res_0004]." }, "short"],
    ["three sentences, one an abbreviation", { answer: "Ms. Grey asked. Approvals close Thursday. The bank pays Monday." }, "long"],
    ["a trailing parenthetical cite, read as the person reads it", { answer: answerForThread("Lena Ortiz earns $82,000 a year. Her next raise is due in March. (res_0041)") }, "short"],
    ["a cite list after the last full stop", { answer: answerForThread("Payroll runs Friday. Approvals close Thursday. (results res_0001, res_0002)") }, "short"],
    ["a time with p.m. is one sentence", { answer: "Payroll closes at 5 p.m. on Thursday. The bank pays Friday." }, "short"],
  ];
  it(`decides ${CASES.length} cases by the rule`, () => {
    expect(CASES.length).toBeGreaterThanOrEqual(40);
    const wrong = CASES.filter(([, x, want]) => answerShape({ ...base, ...x }) !== want).map(([name, x]) => `${name}: ${answerShape({ ...base, ...x })}`);
    expect(wrong).toEqual([]);
  });

  it("the client's DOM measure has the final say over a text that reads short", () => {
    expect(answerShape(base, { heightPx: SHORT_ANSWER.maxHeightPx })).toBe("short");
    expect(answerShape(base, { heightPx: SHORT_ANSWER.maxHeightPx + 1 })).toBe("long");
    // A measure never makes a long answer short.
    expect(answerShape({ ...base, cards: 1 }, { heightPx: 10 })).toBe("long");
    expect(SHORT_ANSWER).toMatchObject({ sentences: 2, chars: 160, lines: 2, linePx: 22, maxHeightPx: 44 });
  });

  it("counts sentences and visible characters as the person reads them", () => {
    expect(sentenceCount("One. Two! Three?")).toBe(3);
    expect(sentenceCount("It is $1,500.00 on Oct. 27.")).toBe(1);
    expect(sentenceCount("")).toBe(0);
    expect(visibleAnswerText("**Lena** has 4 flags [res_0001].")).toBe("Lena has 4 flags.");
    expect(readsShortText("Payroll is in the sidebar.")).toBe(true);
  });
});

describe("thread context", () => {
  it("five earlier turns, 3,500 characters, and a waiting turn's code line naming the cards it filed", () => {
    expect(THREAD_PRIOR_TURNS).toBe(5);
    expect(THREAD_PRIOR_CHARS).toBe(3_500);
    expect(filedLine([])).toBe("");
    expect(filedLine(["Pay Hollis Grey's October bonus"])).toBe("Filed 1 change for approval: Pay Hollis Grey's October bonus.");
    expect(filedLine(["Approve Lena Brooks's meal expense.", "  Pay Hollis Grey's   bonus "])).toBe("Filed 2 changes for approval: Approve Lena Brooks's meal expense.; Pay Hollis Grey's bonus.");
    // A bulk task's many headlines: the count stays, the headlines that fit are named, the rest are counted.
    const many = Array.from({ length: 14 }, (_, i) => `Raise Sales person number ${i + 1} by 3% from November 16`);
    const line = filedLine(many);
    expect(line.length).toBeLessThanOrEqual(FILED_LINE_CHARS);
    expect(line).toMatch(/^Filed 14 changes for approval: Raise Sales person number 1 by 3% from November 16; .*; and (\d+) more\.$/);
    const named = line.split(": ")[1]!.split("; ").length - 1;
    expect(Number(/and (\d+) more/.exec(line)![1]) + named).toBe(14);
    expect(fitFiledLine(line, 40)).toBe("Filed 14 changes for approval.");
    expect(fitFiledLine(line, 10)).toBe("");
    expect(fitFiledLine(line, 9_999)).toBe(line);
  });
});
