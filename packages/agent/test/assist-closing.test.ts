// The closing show code builds when an assist exchange ends (packages/agent/src/assist/closing.ts): a filed proposal
// becomes its approval card, the records the answer cites become at most four "Show me" chips through the validated
// intents and routes, an answer that asks a question offers a read's candidates as choices, and nothing is offered for
// a read the answer does not cite.
import { describe, expect, it } from "vitest";
import { CLOSING_CHIPS, chipFor, closingShow, entitiesIn } from "../src/assist/closing";

const read = (resultId: string, data: unknown, toolName = "people__search") => ({ kind: "tool_call", toolName, outcome: "ok", result: { outcome: { ok: true, status: "done", resultId, data } } });
const PEOPLE = { workers: [
  { id: "wrk_0026", name: "Lena Brooks (wrk_0026)", title: "Account Executive" },
  { id: "wrk_0031", name: "Lena Ortiz", title: "Account Executive" },
] };
const RUNS = { runs: ["pay_2026_10_30", "pay_2026_10_15", "pay_2026_09_30", "pay_2026_09_15", "pay_2026_08_31"].map((id) => ({ id, period_start: `2026-${id.slice(9, 11)}-01`, period_end: id.slice(4).replaceAll("_", "-") })) };

describe("the closing show", () => {
  it("a filed proposal is its approval card, which opens the Inbox on it and rings its card", () => {
    const steps = [{ kind: "tool_call", toolName: "payroll__propose_off_cycle", outcome: "pending:prp_0007", result: null }];
    const c = closingShow(steps, "I proposed the off-cycle payment; it waits for your approval.");
    expect(c.proposals).toEqual(["prp_0007"]);
    expect(c.chips).toEqual([{ id: "prp_0007", label: "The proposal", intent: "approval.card", params: [{ name: "proposalId", value: "prp_0007" }], route: "/app/inbox?proposal=prp_0007", anchor: "inbox-proposal", selectors: ['[data-tour~="inbox-card"][data-proposal-id="prp_0007"]'] }]);
    expect(c.choose).toBeNull();
  });

  it("cited records become chips, at most four, named without their ids; an uncited read offers nothing", () => {
    const steps = [read("res_0001", RUNS, "payroll__list_runs"), read("res_0002", PEOPLE)];
    const c = closingShow(steps, "The open draft stands out [res_0001].");
    expect(c.chips).toHaveLength(CLOSING_CHIPS);
    expect(c.chips.every((x) => x.intent === "payroll.open" && /^\/app\/payroll\/pay_/.test(x.route ?? ""))).toBe(true);
    expect(c.chips.map((x) => x.id)).not.toContain("wrk_0026");
    const people = closingShow(steps, "Lena Brooks is one of them [res_0002].");
    expect(people.chips.map((x) => [x.id, x.label, x.route])).toEqual([["wrk_0026", "Lena Brooks", "/app/people/wrk_0026"]]);
    expect(closingShow(steps, "Nothing cited here.").chips).toEqual([]);
  });

  it("offers no chip for what the person is already looking at: the record under the pointer or the page's record", () => {
    const steps = [read("res_0001", RUNS, "payroll__list_runs"), read("res_0002", PEOPLE)];
    const c = closingShow(steps, "Lena Brooks is on the open draft [res_0001] [res_0002].", { here: new Set(["pay_2026_10_30", "wrk_0031"]) });
    expect(c.chips.map((x) => x.id)).not.toContain("pay_2026_10_30");
    expect(c.chips.map((x) => x.id)).not.toContain("wrk_0031");
    expect(c.chips.map((x) => x.id)).toContain("wrk_0026");
  });

  it("offers only the records the answer names, however far down the cited list, in the order it names them", () => {
    const many = { people: Array.from({ length: 20 }, (_, i) => ({ id: `wrk_${String(i + 1).padStart(4, "0")}`, name: `Person ${i + 1}` })) };
    const steps = [read("res_0003", many)];
    expect(closingShow(steps, "Person 17 had the largest change [res_0003].").chips.map((x) => x.id)).toEqual(["wrk_0017"]);
    expect(closingShow(steps, "wrk_0020 and wrk_0019 stand out [res_0003].").chips.map((x) => x.id)).toEqual(["wrk_0020", "wrk_0019"]);
    // An answer that names none of them speaks of the list as a whole: its first records are offered.
    expect(closingShow(steps, "Twenty people changed teams [res_0003].").chips.map((x) => x.id)).toEqual(["wrk_0001", "wrk_0002", "wrk_0003", "wrk_0004"]);
  });

  it("a short answer offers chips only for the records it names, so a one-fact answer can stay at the pointer", () => {
    const many = { people: Array.from({ length: 20 }, (_, i) => ({ id: `wrk_${String(i + 1).padStart(4, "0")}`, name: `Person ${i + 1}` })) };
    const steps = [read("res_0003", many), read("res_0001", RUNS, "payroll__list_runs")];
    const at = { atPointer: true };
    expect(closingShow(steps, "Person 17 had the largest change [res_0003].", at).chips.map((x) => x.id)).toEqual(["wrk_0017"]);
    expect(closingShow(steps, "The October payroll has 48 paychecks. Four need review [res_0001].", at).chips).toEqual([]);
    expect(closingShow(steps, "Person 2 reports to Person 3 [res_0003].", at).chips.map((x) => x.id)).toEqual(["wrk_0002", "wrk_0003"]);
    // A parenthetical cite after the last full stop is no third sentence: the answer still reads short.
    expect(closingShow(steps, "Person 17 had the largest change. It was in March. (res_0003)", at).chips.map((x) => x.id)).toEqual(["wrk_0017"]);
    // An answer that is never at the pointer (the full agent's, after a handoff) offers its list's first records only when
    // it names none of them.
    expect(closingShow(steps, "Person 17 had the largest change [res_0003].").chips.map((x) => x.id)).toEqual(["wrk_0017"]);
    expect(closingShow(steps, "The October payroll has 48 paychecks. Four need review [res_0001].").chips).toHaveLength(4);
  });

  it("an answer that asks which one offers a read's few candidates as choices, and then no chips", () => {
    const c = closingShow([read("res_0002", PEOPLE)], "Two people are account executives. Which one do you mean?");
    expect(c.choose?.options.map((o) => o.id)).toEqual(["wrk_0026", "wrk_0031"]);
    expect(c.chips).toEqual([]);
    // Five or more candidates (or one) is not a choice.
    expect(closingShow([read("res_0001", RUNS, "payroll__list_runs")], "Which run?").choose?.options.length).toBe(5);
    expect(closingShow([read("res_0003", { workers: [PEOPLE.workers[0]] })], "Which one?").choose).toBeNull();
  });

  it("a person's time-off requests say whose and when, only the ones the answer dates are offered, and no two chips read the same", () => {
    // Ruth Okoro's vacation question on the review copy (2026-10-27): her person record and five requests in one read,
    // four of them past. Each request carried her name, so four chips read "Show me Ruth Okoro".
    const req = (id: string, startAt: string, endAt: string, status: string) => ({ id, workerId: "wrk_0010", workerName: "Ruth Okoro", status, startAt, endAt, requested_hours: 24 });
    const steps = [
      read("res_0245", { worker: { id: "wrk_0010", name: "Ruth Okoro (wrk_0010)", start_date: "2024-08-12" } }, "people__get"),
      read("res_0246", { by_worker: [{ worker: "Ruth Okoro (wrk_0010)", count: 5 }], requests: [
        req("tor_0003", "2026-11-23", "2026-11-27", "pending"), req("tor_0034", "2026-04-01", "2026-04-02", "taken"),
        req("tor_0035", "2026-08-24", "2026-08-25", "taken"), req("tor_0036", "2026-01-08", "2026-01-12", "taken"), req("tor_0037", "2026-07-17", "2026-07-20", "taken"),
      ] }, "time_off__list_requests"),
    ];
    const summary = "Ruth Okoro will have 89 vacation hours left after Thanksgiving week, assuming her pending 24-hour request is approved. The request covers November 23 to November 25; November 26 and 27 are company holidays and use 0 hours [res_0245] [res_0246].";
    const c = closingShow(steps, summary);
    expect(c.chips.map((x) => [x.id, x.label])).toEqual([["wrk_0010", "Ruth Okoro"], ["tor_0003", "Ruth Okoro's time off, Nov 23 to 27"]]);
    expect(c.chips[1]!.intent).toBe("timeOff.openRequest");
    // A month change, one day, and no dates at all.
    const one = (o: Record<string, unknown>) => [...entitiesIn({ requests: [{ id: "tor_0009", workerName: "Ana Diaz", ...o }] })][0]![1];
    expect(one({ startAt: "2026-11-30", endAt: "2026-12-02" })).toBe("Ana Diaz's time off, Nov 30 to Dec 2");
    expect(one({ startAt: "2026-11-30", endAt: "2026-11-30" })).toBe("Ana Diaz's time off, Nov 30");
    expect(one({})).toBe("Ana Diaz's time off");
    // Two records whose words come out the same: one chip.
    const twins = closingShow([read("res_0001", { requests: [{ id: "tor_0001", workerName: "Ana Diaz" }, { id: "tor_0002", workerName: "Ana Diaz" }] }, "time_off__list_requests")], "Two requests [res_0001].");
    expect(twins.chips.map((x) => x.id)).toEqual(["tor_0001"]);
  });

  it("a balance answered from the company's whole request list offers the person asked about, never the list's other people", () => {
    // Ruth Okoro's balance on the review copy (2026-10-27, run_0048): time_off.list_requests with no worker filter, all
    // 148 requests as a preview of ten rows, Grace's, Oscar's and Kenji's first. Four chips read Ruth, Grace, Oscar, Kenji.
    const row = (id: string, workerName: string, startAt: string, endAt: string) => ({ id, workerId: "wrk_x", workerName, status: "approved", startAt, endAt });
    const steps = [read("res_2248", { count: 148, preview: [
      row("tor_0001", "Grace Adeyemi", "2026-11-23", "2026-11-25"), row("tor_0002", "Oscar Lindqvist", "2026-11-23", "2026-11-25"),
      row("tor_0003", "Ruth Okoro", "2026-11-23", "2026-11-27"), row("tor_0004", "Kenji Watanabe", "2026-10-29", "2026-10-29"),
      row("tor_0005", "Ben Ashdown", "2026-10-28", "2026-10-28"),
    ] }, "time_off__list_requests")];
    const answer = "Ruth Okoro will have 89 vacation hours left after Thanksgiving week. The request charges 24 hours across November 23 to 25; November 26 and 27 are company holidays and charge 0 hours. [res_2248]";
    expect(closingShow(steps, answer).chips.map((x) => [x.id, x.label])).toEqual([["tor_0003", "Ruth Okoro's time off, Nov 23 to 27"]]);
    // Who is out: the people it names, each with the request it dates.
    const out = closingShow(steps, "Grace Adeyemi and Oscar Lindqvist are out November 23 to 25 [res_2248].");
    expect(out.chips.map((x) => x.id)).toEqual(["tor_0001", "tor_0002"]);
  });

  it("an agency's records say what tells them apart, and only the one the answer names by agency and date is offered", () => {
    // The filing and deposit deadlines answer on the review copy (2026-10-27, run_0013): notices__list returned four
    // notices with no name, and four chips read "Show me Notice".
    const n = (id: string, agency_label: string, kind: string, form_code: string, respond_by: string | null) => ({ id, agency_label, kind, form_code, respond_by, status: "in_review" });
    const steps = [read("res_0230", { total: 4, notices: [
      n("ntc_0001", "NY DOL", "rate_change", "UI rate notice", null), n("ntc_0002", "TX TWC", "rate_change", "C-1", null),
      n("ntc_0003", "IRS", "deposit_schedule_change", "CP 136", null), n("ntc_0004", "CA EDD", "benefit_charge", "DE 428T", "2026-11-20"),
    ] }, "notices__list")];
    expect([...entitiesIn(steps[0]!.result.outcome.data)].map(([, label]) => label)).toEqual([
      "NY DOL rate change notice", "TX TWC rate change notice", "IRS deposit schedule change notice", "CA EDD benefit charge notice, due Nov 20",
    ]);
    const answer = "Upcoming tax deadlines are:\n\n• Monday, November 2: Q3 Form 941, CA DE 9 and DE 9C, NYS-45, and Texas C-3 filings.\n• Friday, November 20: CA EDD benefit-charge notice response deadline. [res_0230]";
    expect(closingShow(steps, answer).chips.map((x) => [x.id, x.label])).toEqual([["ntc_0004", "CA EDD benefit charge notice, due Nov 20"]]);
    // A tax account by its agency and type.
    expect([...entitiesIn({ accounts: [{ id: "txa_0002", agency_label: "CA EDD", account_type: "combined" }] })]).toEqual([["txa_0002", "CA EDD combined account"]]);
  });

  it("a refused or failed read and a presentation tool's own result are never sources", () => {
    const refused = { ...read("res_0004", PEOPLE), result: { outcome: { ok: false, status: "refused", resultId: "res_0004", data: PEOPLE } } };
    const ui = read("res_0005", { id: "wrk_0026" }, "ui__show");
    expect(closingShow([refused, ui], "See [res_0004] and [res_0005].").chips).toEqual([]);
  });

  it("chips go through the same checks: an unknown kind of record has none, and hosted routes validate too", () => {
    // Every kind with a page of its own opens through its intent (a notice, a time-off request, an offer, an audit
    // entry); a kind with no page (a pay schedule) and a document (its page is its worker's) have none.
    expect(chipFor("ntc_0001", "A notice")).toMatchObject({ intent: "compliance.openNotice", route: "/app/compliance?notice=ntc_0001" });
    expect(chipFor("tor_0003", "A request")).toMatchObject({ intent: "timeOff.openRequest", route: "/app/time-off?request=tor_0003" });
    expect(chipFor("offr_0001", "An offer")).toMatchObject({ intent: "people.openOffer", route: "/app/people?tab=offers&offer=offr_0001" });
    expect(chipFor("act_0211", "An entry")).toMatchObject({ intent: "audit.openEntry", route: "/app/audit?entry=act_0211" });
    expect(chipFor("ps_0001", "A pay schedule")).toBeNull();
    expect(chipFor("doc_0001", "A document")).toBeNull();
    expect(chipFor("wrk_0026", "Lena Brooks", { hosted: true })).toMatchObject({ intent: "people.open", route: "/app/people/wrk_0026" });
    expect([...entitiesIn({ deep: { deeper: [{ worker_id: "wrk_0042", worker_name: "Hollis Grey" }] } })]).toEqual([["wrk_0042", "Hollis Grey"]]);
    // payroll.get_run's concise rows name the person as "Name (id)", and a flag's evidence carries only the id.
    const run = { run_id: "pay_2026_10_30", period: "2026-10-16 to 2026-10-31", flagged: [{ paycheck_id: "pc_1", worker: "Lena Brooks (wrk_0026)", flags: [{ evidence: { worker_id: "wrk_0026" } }] }, { flags: [{ evidence: { worker_id: "wrk_0031" } }], worker: "Owen Mercer (wrk_0031)" }] };
    expect([...entitiesIn(run)]).toEqual([["pay_2026_10_30", "Pay run"], ["wrk_0026", "Lena Brooks"], ["wrk_0031", "Owen Mercer"]]);
  });
});
