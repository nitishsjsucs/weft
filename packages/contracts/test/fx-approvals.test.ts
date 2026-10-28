// Who decides a proposal (ext/fx-approvals.ts): approve on the card's domain, or the routed approver of a
// time_off.decide card. The audit found every pending card naming the routine owner as its approver, and a manager's
// "approvals for you" counting cards only someone else could approve. Pure functions.
import { describe, expect, it } from "vitest";
import { approverWords, canDecideProposal, routedRequestOf, splitByDecider, viewerDecides } from "../src/ext/fx-approvals";

const imani = { id: "usr_imani", grants: { people: "view", payroll: "none", comms: "view", company: "view" } };
const theo = { id: "usr_theo", grants: { people: "view", payroll: "approve", comms: "view", company: "view" } };
const vic = { id: "usr_dana", grants: { people: "approve", payroll: "approve", comms: "approve", company: "approve" } };
const timeOff = { kind: "action", command: "time_off.decide", domain: "people", args: { request_id: "tor_0003", decision: "approve" } };
const training = { kind: "action", command: "training.send_reminders", domain: "people", args: {} };
const payroll = { kind: "action", command: "payroll.submit_run", domain: "payroll", args: { run_id: "pay_2026_10_30" } };

describe("canDecideProposal", () => {
  it("the routed approver decides a time-off card with people: view; no one else gains anything", () => {
    expect(canDecideProposal(imani, timeOff, "usr_imani")).toBe(true);
    expect(canDecideProposal(imani, timeOff, "usr_dana")).toBe(false);
    expect(canDecideProposal(imani, timeOff, null)).toBe(false);
    expect(canDecideProposal(imani, training, "usr_imani")).toBe(false);
    expect(canDecideProposal(theo, timeOff, "usr_imani")).toBe(false);
  });
  it("approve on the domain decides any card in it, the routed one too", () => {
    expect(canDecideProposal(vic, timeOff, "usr_imani")).toBe(true);
    expect(canDecideProposal(theo, payroll, null)).toBe(true);
    expect(canDecideProposal(imani, payroll, null)).toBe(false);
  });
  it("a suggestion needs view; unknown grants hold nothing", () => {
    expect(canDecideProposal(imani, { kind: "suggestion", command: null, domain: "people" }, null)).toBe(true);
    expect(canDecideProposal({ id: "usr_x", grants: null }, payroll, null)).toBe(false);
  });
});

describe("the helpers around it", () => {
  it("routedRequestOf reads the request from stored or parsed args, only for a time-off decision", () => {
    expect(routedRequestOf(timeOff)).toBe("tor_0003");
    expect(routedRequestOf({ command: "time_off.decide", argsJson: JSON.stringify({ request_id: "tor_0050" }) })).toBe("tor_0050");
    expect(routedRequestOf({ command: "time_off.decide", argsJson: "not json" })).toBeNull();
    expect(routedRequestOf(training)).toBeNull();
  });
  it("splitByDecider keeps the order on both sides", () => {
    const { mine, others } = splitByDecider(imani, [payroll, timeOff, training], (p) => (p === timeOff ? "usr_imani" : null));
    expect(mine).toEqual([timeOff]);
    expect(others).toEqual([payroll, training]);
  });
  it("viewerDecides reads the route's flag, and a row without it counts as the viewer's", () => {
    expect(viewerDecides({ id: "prp_1", viewerDecides: false })).toBe(false);
    expect(viewerDecides({ id: "prp_1", viewerDecides: true })).toBe(true);
    expect(viewerDecides({ id: "prp_1" })).toBe(true);
  });
  it("approverWords names one, two or three people, and counts the rest", () => {
    expect(approverWords([])).toBeNull();
    expect(approverWords(["Theo Marsh"])).toBe("Theo Marsh");
    expect(approverWords(["Theo Marsh", "Vic Akisole"])).toBe("Theo Marsh or Vic Akisole");
    expect(approverWords(["A", "B", "C"])).toBe("A, B or C");
    expect(approverWords(["A", "B", "C", "D", "E"])).toBe("A, B, C or 2 others");
  });
});
