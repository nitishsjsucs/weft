// Agent mode's dialogue summary (ext/agent-mode.ts, UI revamp feature 1): the answer's opening passage as the person
// reads it, cut to whole sentences within four lines, a list's items when the opening line introduces one, and what
// waits for a decision from the stored cards, in code's words. Pure.
import { describe, expect, it } from "vitest";
import { AGENT_BRIEF_COPY, agentBrief, DIALOGUE_SUMMARY, dialogueSummary, fitDialogue, fitSentences } from "../src/ext/agent-mode";

describe("the dialogue's summary of an answer", () => {
  it("is the opening passage as the person reads it: no result ids, no receipt, no Markdown", () => {
    expect(dialogueSummary("Four paychecks need review on this draft [res_0004].")).toBe("Four paychecks need review on this draft.");
    expect(dialogueSummary("Caleb's sick leave for Oct 26 is **approved** (res_0012). The note on it was written by Caleb.\n\nDetails:\n- one\n- two"))
      .toBe("Caleb's sick leave for Oct 26 is approved. The note on it was written by Caleb.");
    expect(dialogueSummary("Lena Brooks is paid on Friday.\nWhat I read:\n- payroll.get_run")).toBe("Lena Brooks is paid on Friday.");
  });

  it("stops at the first blank line, list, table or heading, and skips a heading at the top", () => {
    expect(dialogueSummary("## Payroll\nThe October 30 run is a draft.\nIt has four flags.\n\nMore below.")).toBe("The October 30 run is a draft. It has four flags.");
    expect(dialogueSummary("Two runs differ.\n| Run | Total |\n| a | b |")).toBe("Two runs differ.");
  });

  it("takes a list's items when the opening line introduces it, so it still says what the list holds", () => {
    expect(dialogueSummary("Three people need review:\n- Lena Ortiz\n- Sam Lee\n- Ana Ruiz\n\nEach has a raise over the band.")).toBe("Three people need review: Lena Ortiz; Sam Lee; Ana Ruiz.");
    expect(dialogueSummary("- Lena Ortiz\n- Sam Lee")).toBe("Lena Ortiz; Sam Lee.");
  });

  it("is at most four lines: whole sentences while they fit, else the first cut at a word", () => {
    const sentence = "The October payroll has several items that need a decision from you before it can be approved and sent to the bank today.";
    const two = dialogueSummary(`${sentence} ${sentence} ${sentence}`)!;
    expect(two.length).toBeLessThanOrEqual(DIALOGUE_SUMMARY.chars);
    expect(two).toBe(`${sentence}`.length * 2 + 1 <= DIALOGUE_SUMMARY.chars ? `${sentence} ${sentence}` : sentence);
    const one = dialogueSummary("word ".repeat(80).trim())!;
    expect(one.length).toBeLessThanOrEqual(DIALOGUE_SUMMARY.chars);
    expect(one.endsWith("…")).toBe(true);
    expect(fitSentences("Short one. Another.", 12)).toBe("Short one.");
    // An abbreviation's full stop ends no sentence.
    expect(fitSentences("Payroll closes at 5 p.m. on Thursday. The bank pays Friday.", 40)).toBe("Payroll closes at 5 p.m. on Thursday.");
  });

  it("is null when the answer has no prose", () => {
    expect(dialogueSummary("")).toBeNull();
    expect(dialogueSummary(null)).toBeNull();
    expect(dialogueSummary("[res_0001]")).toBeNull();
  });
});

describe("the dialogue's fit to four lines at its own width", () => {
  // A stand-in for the page's measure: a line fits when it is at most `max` characters.
  const within = (max: number) => (s: string) => s.length <= max;

  it("shows all of it when it fits, else drops the answer's sentences from the end, never cutting one mid-way", () => {
    const text = "Ben Ashdown's request is pending because a waiting period blocks October 28. The leave becomes usable on December 30.";
    expect(fitDialogue(text, within(400))).toBe(text);
    expect(fitDialogue(text, within(90))).toBe("Ben Ashdown's request is pending because a waiting period blocks October 28.");
  });

  it("keeps code's closing line about what waits for approval when it drops sentences", () => {
    const text = `Felix Wainwright's raise is ready. It starts November 16 at 3 percent. ${AGENT_BRIEF_COPY.waitsOne("Raise Felix Wainwright's pay to $185,400")}`;
    const fit = fitDialogue(text, within(120));
    expect(fit).toBe(`Felix Wainwright's raise is ready. ${AGENT_BRIEF_COPY.waitsOne("Raise Felix Wainwright's pay to $185,400")}`);
    expect(fitDialogue(`One long opening sentence that keeps going on about the run and its people. ${AGENT_BRIEF_COPY.waitsMany(2)}`, within(70)))
      .toMatch(/… 2 changes wait for your approval\.$/);
  });

  it("cuts a single sentence that cannot fit at a word, with an ellipsis", () => {
    const fit = fitDialogue("Flora Quinn is flagged because gross pay rose 57.7 percent and she worked 120 hours this period", within(60));
    expect(fit.length).toBeLessThanOrEqual(60);
    expect(fit).toMatch(/^Flora Quinn is flagged\b.*\S…$/);
  });
});

describe("the run's brief", () => {
  it("is the summary, with what waits for a decision added from the stored card when the summary does not say it", () => {
    expect(agentBrief({ answer: "I drafted Lena Brooks's raise [res_1].", waiting: [{ headline: "Raise Lena Brooks's pay to $96,000." }] }))
      .toBe("I drafted Lena Brooks's raise. It waits for your approval: Raise Lena Brooks's pay to $96,000.");
    expect(agentBrief({ answer: "Done.", waiting: [{ headline: "a" }, { headline: "b" }] })).toBe(`Done. ${AGENT_BRIEF_COPY.waitsMany(2)}`);
    // Already said: nothing is added.
    expect(agentBrief({ answer: "I filed the raise; it waits for your approval in the Inbox.", waiting: [{ headline: "Raise" }] })).toBe("I filed the raise; it waits for your approval in the Inbox.");
    // No prose of its own: the card says what it is.
    expect(agentBrief({ answer: "", waiting: [{ headline: "Approve Ruth Park's vacation" }] })).toBe("It waits for your approval: Approve Ruth Park's vacation.");
    expect(agentBrief({ answer: "Nothing to change.", waiting: [] })).toBe("Nothing to change.");
    expect(agentBrief({ answer: null, waiting: [] })).toBeNull();
  });

  it("stays within four lines: the answer's sentences give way first, then the headline", () => {
    const long = "The October payroll has several items that need a decision from you before it can be sent today. ".repeat(3).trim();
    const b = agentBrief({ answer: long, waiting: [{ headline: "Approve the expense for the offsite" }] })!;
    expect(b.length).toBeLessThanOrEqual(DIALOGUE_SUMMARY.chars);
    expect(b).toMatch(/It waits for your approval: Approve the expense for the offsite\.$/);
    const huge = agentBrief({ answer: long, waiting: [{ headline: "x".repeat(200) }] })!;
    expect(huge.length).toBeLessThanOrEqual(DIALOGUE_SUMMARY.chars);
    expect(huge.endsWith(AGENT_BRIEF_COPY.waitsOneShort)).toBe(true);
  });

  it("has no dashes in code's own words", () => {
    for (const l of [AGENT_BRIEF_COPY.waitsOne("x"), AGENT_BRIEF_COPY.waitsOneShort, AGENT_BRIEF_COPY.waitsMany(3)]) expect(l).not.toMatch(new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`));
  });
});
