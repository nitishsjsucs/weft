// The sources an answer cites (packages/agent/src/assist/sources.ts, Nitish 2026-10-27): each citation chip names the
// record its line is about and opens it on its own page through the Show me chips' validated intents and routes, a
// line about a whole list opens that list's page with nothing outlined, the same chip never shows twice in a row, and a
// cited result with no page to open has no chip at all.
import { describe, expect, it } from "vitest";
import { answerSources, headlineWords } from "../src/assist/sources";

const read = (resultId: string, data: unknown, toolName: string, toolArgs: unknown = {}) => ({ kind: "tool_call", toolName, toolArgs, outcome: "ok", result: { outcome: { ok: true, status: "done", resultId, data } } });
const card = (id: string, headline: string, subject: { id: string | null; name: string | null }) => ({ id, command: "notices.draft_response", headline, subject, status: "pending" });
const CARDS = read("res_0003", { status: "pending", count: 8, more: false, proposals: [
  card("prp_0015", "File one CA EDD response to the benefit charge notice", { id: "ntc_0004", name: "CA EDD" }),
  card("prp_0016", "Approve Ruth Okoro's time off, Nov 23 to 27", { id: "tor_0003", name: "Ruth Okoro" }),
  ...Array.from({ length: 6 }, (_, i) => card(`prp_00${20 + i}`, `Pay contractor invoice ${i + 1}`, { id: null, name: null })),
] }, "proposals__list", { status: "pending" });
const req = (id: string, workerName: string, startAt: string, endAt: string) => ({ id, workerId: "wrk_0010", workerName, status: "pending", startAt, endAt });
const REQUESTS = read("res_0007", { count: 3, requests: [req("tor_0003", "Ruth Okoro", "2026-11-23", "2026-11-27"), req("tor_0007", "Ruth Okoro", "2026-12-14", "2026-12-15"), req("tor_0009", "Grace Adeyemi", "2026-11-23", "2026-11-25")] }, "time_off__list_requests", { status: "pending" });

describe("answer sources", () => {
  it("a line about one card of a list opens the Inbox at that card, named by what it is about", () => {
    const s = answerSources([CARDS], "Eight cards wait for you.\n- File one CA EDD response by Nov 20 [res_0003].\n- [prp_0016] Approve Ruth's time off [res_0003].");
    expect(s.map((x) => [x.cite, x.nth, x.label, x.route, x.outline])).toEqual([
      ["res_0003", 0, "CA EDD response", "/app/inbox?proposal=prp_0015", { kind: "anchor", anchor: "inbox-proposal" }],
      ["res_0003", 1, "Ruth Okoro's time off", "/app/inbox?proposal=prp_0016", { kind: "anchor", anchor: "inbox-proposal" }],
    ]);
    expect(s[0]).toMatchObject({ where: "Opens the Inbox at this card", intent: "approval.card", params: [{ name: "proposalId", value: "prp_0015" }] });
    // The card's own kind before what it is about: its subject (the notice, the request) is never the chip.
    expect(s.map((x) => x.route)).not.toContain("/app/compliance?notice=ntc_0004");
    expect(headlineWords("File one CA EDD response to the benefit charge notice")).toBe("CA EDD response");
    expect(headlineWords("Approve Ruth Okoro's time off, Nov 23 to 27")).toBe("Ruth Okoro's time off");
    expect(headlineWords("Pay")).toBeNull();
  });

  it("a person's request opens Time Off at that request, by whose it is and its days, and outlines its row", () => {
    const s = answerSources([REQUESTS], "Ruth Okoro's November 23 to 27 request is the one waiting [res_0007].");
    expect(s).toEqual([{ cite: "res_0007", nth: 0, label: "Ruth Okoro's time off", where: "Opens Time Off at this request", route: "/app/time-off?request=tor_0003", intent: "timeOff.openRequest", params: [{ name: "requestId", value: "tor_0003" }], outline: { kind: "record", id: "tor_0003" } }]);
    // Her two requests in one answer say what tells them apart.
    const two = answerSources([REQUESTS], "Ruth Okoro asked for November 23 to 27 [res_0007].\nRuth Okoro also asked for December 14 and 15 [res_0007].");
    expect(two.map((x) => [x.label, x.route])).toEqual([["Ruth Okoro's time off, Nov 23 to 27", "/app/time-off?request=tor_0003"], ["Ruth Okoro's time off, Dec 14 to 15", "/app/time-off?request=tor_0007"]]);
  });

  it("a line about the whole list says what the list is and opens its page with nothing outlined, never twice in a row", () => {
    const s = answerSources([CARDS], "Eight cards wait for a decision [res_0003].\nMost of them are contractor invoices [res_0003].");
    expect(s).toEqual([{ cite: "res_0003", nth: 0, label: "8 approvals", where: "Opens the Inbox", route: "/app/inbox", intent: null, params: [], outline: null }]);
    // Between two chips for the list, one for a card: each shows.
    const mixed = answerSources([CARDS], "Eight cards wait [res_0003].\nThe CA EDD response is due first [res_0003].\nThe rest can wait [res_0003].");
    expect(mixed.map((x) => [x.nth, x.label])).toEqual([[0, "8 approvals"], [1, "CA EDD response"], [2, "8 approvals"]]);
    // Two requests and a list filter the page keeps: the filter rides along.
    const travel = read("res_0011", { count: 4, expenses: [{ id: "exp_0001", worker_name: "Ana Diaz" }, { id: "exp_0002", worker_name: "Ben Ashdown" }] }, "expenses__list", { category: "travel" });
    expect(answerSources([travel], "The travel claims add up to $1,240 [res_0011].")).toMatchObject([{ label: "4 expenses", route: "/app/expenses?filter.category=travel", outline: null }]);
  });

  it("a citation cites its own sentence: a list sentence before a card's sentence in one paragraph gets the list's chip", () => {
    // Nitish's "8 pending proposals" chips (2026-10-27): the list sentence once took the CA EDD card named after its
    // citation, and the CA EDD sentence then lost its chip as a repeat.
    expect(answerSources([CARDS], "Eight cards wait for you [res_0003]. The CA EDD response is due first [res_0003].").map((x) => [x.nth, x.label, x.route]))
      .toEqual([[0, "8 approvals", "/app/inbox"], [1, "CA EDD response", "/app/inbox?proposal=prp_0015"]]);
    // A comma does not end the sentence, but the words before the next citation are that one's.
    expect(answerSources([CARDS], "Eight cards wait for you [res_0003], the CA EDD response first [res_0003].").map((x) => [x.nth, x.label]))
      .toEqual([[0, "8 approvals"], [1, "CA EDD response"]]);
    // A sentence with no citation of its own lends its names to none.
    expect(answerSources([CARDS], "The CA EDD response is due first. Eight cards wait [res_0003].").map((x) => x.label)).toEqual(["8 approvals"]);
    // A citation in the middle of its sentence still cites the words after it when no later citation claims them.
    expect(answerSources([REQUESTS], "Ruth Okoro's request [res_0007] starts November 23.").map((x) => x.route)).toEqual(["/app/time-off?request=tor_0003"]);
  });

  it("a labelled bullet is about its label, wherever in the item its citation sits, and two labelled items in a row both keep theirs", () => {
    // The live answer's shape (Nitish, 2026-10-27): two sentences an item, the citation on the second, which names
    // nothing; its own sentence alone once sent both labels to the Inbox list, and the second as a repeat to none.
    const answer = [
      "Eight approvals wait for you; the earliest is due November 20.",
      "- **CA EDD response**: due November 20. It needs a signed reply [res_0003].",
      "- **Ruth Okoro's time off**: November 23 to 27. It waits for a decision [res_0003].",
      "- **Contractor invoices**: six of them. They can wait [res_0003].",
      "The rest can wait too [res_0003].",
    ].join("\n");
    expect(answerSources([CARDS], answer).map((x) => [x.nth, x.label, x.route])).toEqual([
      [0, "CA EDD response", "/app/inbox?proposal=prp_0015"],
      [1, "Ruth Okoro's time off", "/app/inbox?proposal=prp_0016"],
      // A label that names no card is the whole list's, as its item is.
      [2, "8 approvals", "/app/inbox"],
    ]);
    // Two labelled items about one thing each keep their source (their labels are the links, never chips side by side),
    // and a line after them that is no labelled item still gets no repeat.
    const same = ["- **Pending approvals**: eight in all. Most are invoices [res_0003].", "- **The rest**: all invoices. None is urgent [res_0003].", "They can all wait [res_0003]."].join("\n");
    expect(answerSources([CARDS], same).map((x) => [x.nth, x.route])).toEqual([[0, "/app/inbox"], [1, "/app/inbox"]]);
    // The label decides before the item's other words: a label naming the card wins over a person the item mentions.
    expect(answerSources([CARDS], "- **CA EDD response**: Ruth Okoro signs it. Due November 20 [res_0003].").map((x) => x.route)).toEqual(["/app/inbox?proposal=prp_0015"]);
    // With no label, a bullet's citation still cites its own sentence.
    expect(answerSources([CARDS], "- CA EDD response: due November 20. It needs a signed reply [res_0003].").map((x) => x.route)).toEqual(["/app/inbox"]);
  });

  it("two cards for one person: the line's longer match wins, so her expense opens her expense's card", () => {
    const hers = read("res_0003", { status: "pending", count: 3, proposals: [
      card("prp_0016", "Approve Ruth Okoro's time off, Nov 23 to 27", { id: "tor_0003", name: "Ruth Okoro" }),
      card("prp_0017", "Approve Ruth Okoro's expense for $120", { id: "exp_0009", name: "Ruth Okoro" }),
      card("prp_0015", "File one CA EDD response to the benefit charge notice", { id: "ntc_0004", name: "CA EDD" }),
    ] }, "proposals__list", { status: "pending" });
    expect(answerSources([hers], "Ruth Okoro's expense needs your approval [res_0003].").map((x) => [x.label, x.route])).toEqual([["Ruth Okoro's expense", "/app/inbox?proposal=prp_0017"]]);
    expect(answerSources([hers], "Three cards wait [res_0003]. Ruth Okoro's expense is one [res_0003].").map((x) => [x.nth, x.label]))
      .toEqual([[0, "3 approvals"], [1, "Ruth Okoro's expense"]]);
    // Her name alone is her first card, as before.
    expect(answerSources([hers], "Ruth Okoro waits for you [res_0003].").map((x) => x.route)).toEqual(["/app/inbox?proposal=prp_0016"]);
  });

  it("a read of one record goes to that record: a pay run by its period, a notice by its agency", () => {
    const run = read("res_0021", { run_id: "pay_2026_10_30", period: "2026-10-16 to 2026-10-31", payday: "2026-10-30", flagged: [{ worker: "Lena Brooks (wrk_0026)" }] }, "payroll__get_run", { run_id: "pay_2026_10_30" });
    expect(answerSources([run], "Four paychecks need review on this draft [res_0021].")).toMatchObject([{ label: "Oct 16 to 31 payroll", route: "/app/payroll/pay_2026_10_30", intent: "payroll.open", outline: { kind: "record", id: "pay_2026_10_30" } }]);
    // A person the line names in it is the chip instead.
    expect(answerSources([run], "Lena Brooks's paycheck is flagged [res_0021].")).toMatchObject([{ label: "Lena Brooks", route: "/app/people/wrk_0026" }]);
    // records.get's read names its record inside the wrapper the alias adds (kind, id, route), and is that read.
    const viaRecords = read("res_0060", { request: { id: "tor_0003", workerName: "Ruth Okoro", startAt: "2026-11-23", endAt: "2026-11-27" }, kind: "tor_", id: "tor_0003", route: "/app/time-off?request=tor_0003", read: "time_off.get_request" }, "records__get", { id: "tor_0003" });
    expect(answerSources([{ ...viaRecords, result: { ...viaRecords.result, resolvedTool: "time_off.get_request" } }], "It waits for a decision [res_0060].")).toMatchObject([{ label: "Ruth Okoro's time off", route: "/app/time-off?request=tor_0003", outline: { kind: "record", id: "tor_0003" } }]);
    const notice = read("res_0030", { notice: { id: "ntc_0004", agency_label: "CA EDD", kind: "benefit_charge", form_code: "DE 428T", respond_by: "2026-11-20" } }, "notices__get", { notice_id: "ntc_0004" });
    expect(answerSources([notice], "It asks for a response by November 20 [res_0030].")).toMatchObject([{ label: "CA EDD benefit charge notice", where: "Opens Taxes & Compliance at this notice", route: "/app/compliance?notice=ntc_0004" }]);
  });

  it("a report goes to its report on the Reports page and a memory note to the Memory page at that note", () => {
    const report = read("res_0040", { metric: "payroll_cost_by_month", rows: [] }, "reports__query", { metric: "payroll_cost_by_month" });
    expect(answerSources([report], "Payroll cost rose in October [res_0040].")).toEqual([{ cite: "res_0040", nth: 0, label: "Payroll cost by month", where: "Opens this report in Reports", route: "/app/reports?metric=payroll_cost_by_month", intent: null, params: [], outline: { kind: "report", metric: "payroll_cost_by_month" } }]);
    const note = read("res_0041", { path: "knowledge/procedures/payroll-tax-calendar.md", body: "# Payroll tax calendar\n\nDeposits are due..." }, "memory__read", { path: "knowledge/procedures/payroll-tax-calendar.md" });
    expect(answerSources([note], "Deposits are due on the 15th [res_0041].")).toMatchObject([{ label: "Payroll tax calendar", where: "Opens Memory at this note", route: "/app/memory", outline: { kind: "note", path: "knowledge/procedures/payroll-tax-calendar.md" } }]);
    // A search with several notes names none of them.
    const hits = read("res_0042", { hits: [{ path: "knowledge/a.md" }, { path: "knowledge/b.md" }] }, "memory__search");
    expect(answerSources([hits], "Two notes mention it [res_0042].")).toEqual([]);
  });

  it("a source with no page to open has no chip: a calculation, the rates, a saved artifact, a failed read, an uncited read", () => {
    const rates = read("res_0050", { count: 2, rates: [{ id: "rate_ca_sui", jurisdiction: "CA", code: "SUI", rate_display: "3.4%" }, { id: "rate_ca_ett", jurisdiction: "CA", code: "ETT", rate_display: "0.1%" }] }, "tax__get_rates");
    const calc = read("res_0051", { stdout: "1240" }, "code__run");
    const failed = { ...read("res_0052", { proposals: [] }, "proposals__list"), result: { outcome: { ok: false, status: "refused", resultId: "res_0052", data: {} } } };
    const answer = "The CA SUI rate is 3.4% [res_0050]. The claims add up to $1,240 [res_0051] [art_ab12]. Nothing else [res_0052].";
    expect(answerSources([rates, calc, failed], answer)).toEqual([]);
    expect(answerSources([CARDS], "Nothing cited here.")).toEqual([]);
    expect(answerSources([CARDS], null)).toEqual([]);
  });

  it("citations side by side cite the words before them, and each citation is counted where it stands", () => {
    const person = read("res_0245", { worker: { id: "wrk_0010", name: "Ruth Okoro (wrk_0010)" } }, "people__get", { worker_id: "wrk_0010" });
    const s = answerSources([person, REQUESTS], "Ruth Okoro will have 89 hours left after her November 23 to 27 request [res_0245] [res_0007].");
    expect(s.map((x) => [x.cite, x.route])).toEqual([["res_0245", "/app/people/wrk_0010"], ["res_0007", "/app/time-off?request=tor_0003"]]);
    // A citation that leads its line cites what follows it.
    expect(answerSources([REQUESTS], "[res_0007] Grace Adeyemi is out November 23 to 25.")).toMatchObject([{ route: "/app/time-off?request=tor_0009" }]);
    // Hosted routes validate the same way.
    expect(answerSources([REQUESTS], "Grace Adeyemi is out November 23 to 25 [res_0007].", { hosted: true })).toMatchObject([{ route: "/app/time-off?request=tor_0009" }]);
  });
});
