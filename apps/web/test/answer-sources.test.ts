// A citation chip's source in the browser (components/assist/source-core.ts, answer sources, Nitish 2026-10-27): the
// server's target is checked again before anything moves, as a Show me chip was, and what is outlined is rebuilt from
// validated parts only. Pure: no DOM.
import { describe, expect, it } from "vitest";
import type { AnswerSource } from "../../../packages/contracts/src/ext/chat-turn";
import { recordSelectors, sourcePage, sourcePlan } from "../src/components/assist/source-core";

const card: AnswerSource = {
  cite: "res_0003", nth: 0, label: "CA EDD response", where: "Opens the Inbox at this card", route: "/app/inbox?proposal=prp_0015", intent: "approval.card",
  params: [{ name: "proposalId", value: "prp_0015" }], outline: { kind: "anchor", anchor: "inbox-proposal" },
};
const request: AnswerSource = {
  cite: "res_0007", nth: 0, label: "Ruth Okoro's time off", where: "Opens Time Off at this request", route: "/app/time-off?request=tor_0003", intent: "timeOff.openRequest",
  params: [{ name: "requestId", value: "tor_0003" }], outline: { kind: "record", id: "tor_0003" },
};
const list: AnswerSource = { cite: "res_0003", nth: 1, label: "8 approvals", where: "Opens the Inbox", route: "/app/inbox", intent: null, params: [], outline: null };

describe("a source checked again in the browser", () => {
  it("a card rings its Inbox card through the anchor its intent rings; a request rings its own row", () => {
    expect(sourcePlan(card)).toEqual({ route: "/app/inbox?proposal=prp_0015", href: "/app/inbox?proposal=prp_0015", selectors: ['[data-tour~="inbox-card"][data-proposal-id="prp_0015"]'], label: "CA EDD response", note: null });
    expect(sourcePlan(request)?.selectors).toEqual(['[data-entity-id="tor_0003"]', '[data-entity="tor_0003"]']);
    // A list's page is only opened.
    expect(sourcePlan(list)).toMatchObject({ route: "/app/inbox", selectors: [] });
  });

  it("a route that is not the intent's own, an unknown intent or route, or a page intent is no source", () => {
    expect(sourcePlan({ ...card, route: "/app/inbox?proposal=prp_0016" })).toBeNull();
    expect(sourcePlan({ ...card, intent: "approval.approve" })).toBeNull();
    expect(sourcePlan({ ...list, route: "/app/nowhere" })).toBeNull();
    expect(sourcePlan({ ...list, route: "https://example.com/app/inbox" })).toBeNull();
    expect(sourcePlan({ ...list, intent: "tab.select", params: [{ name: "tab", value: "pending" }] })).toBeNull();
  });

  it("only what the route itself names is outlined: an anchor its intent rings, an id the route opens, never a control", () => {
    // Another anchor than the intent's, or a control that changes data, outlines nothing.
    expect(sourcePlan({ ...card, outline: { kind: "anchor", anchor: "inbox-time-off-approve" } })?.selectors).toEqual([]);
    expect(sourcePlan({ ...card, outline: { kind: "anchor", anchor: "payroll-submit" } })?.selectors).toEqual([]);
    // An id the route does not open, or one that is no id.
    expect(sourcePlan({ ...request, outline: { kind: "record", id: "tor_0009" } })?.selectors).toEqual([]);
    expect(sourcePlan({ ...request, outline: { kind: "record", id: 'tor_0003"],body' } })?.selectors).toEqual([]);
    expect(recordSelectors("wrk_0026")).toEqual(['[data-entity-id="wrk_0026"]', '[data-entity="wrk_0026"]']);
    expect(recordSelectors("x")).toEqual([]);
  });

  it("a memory note opens the Memory page at its path, a report its metric on the Reports page", () => {
    const note: AnswerSource = { ...list, label: "Payroll tax calendar", where: "Opens Memory at this note", route: "/app/memory", outline: { kind: "note", path: "knowledge/procedures/payroll-tax-calendar.md" } };
    expect(sourcePlan(note)).toEqual({ route: "/app/memory", href: "/app/memory#knowledge%2Fprocedures%2Fpayroll-tax-calendar.md", selectors: ['[data-testid="memory-file"][data-path="knowledge/procedures/payroll-tax-calendar.md"]'], label: "Payroll tax calendar", note: "knowledge/procedures/payroll-tax-calendar.md" });
    expect(sourcePlan({ ...note, outline: { kind: "note", path: "../secrets.md" } })).toMatchObject({ href: "/app/memory", selectors: [], note: null });
    expect(sourcePlan({ ...note, outline: { kind: "note", path: 'a"].md' } })).toMatchObject({ selectors: [], note: null });
    const report: AnswerSource = { ...list, label: "Payroll cost by month", route: "/app/reports?metric=payroll_cost_by_month", outline: { kind: "report", metric: "payroll_cost_by_month" } };
    expect(sourcePlan(report)?.selectors).toEqual(['[data-testid="reports-chart"][data-metric="payroll_cost_by_month"]']);
    expect(sourcePlan({ ...report, outline: { kind: "report", metric: "headcount_by_state" } })?.selectors).toEqual([]);
    expect(sourcePlan({ ...report, route: "/app/reports?metric=salaries" })).toBeNull();
  });

  it("names the page a source opens, for a note when its outline is not there", () => {
    expect(sourcePage("/app/time-off?request=tor_0003")).toBe("Time Off");
    expect(sourcePage("/app/people/wrk_0026")).toBe("People");
    expect(sourcePage("/app/payroll/pay_2026_10_30")).toBe("Payroll");
  });
});
