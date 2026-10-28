// proposalVisible (packages/core/src/commands/domains.ts): a narrowed viewer reads a proposal naming no worker only
// when none of the text its page shows carries an amount, and one naming people only when every person is theirs.
// The audit found a manager with payroll: none reading the payroll cost by state through a report email's "Content to
// be sent" (the content and the agent's note now count), and reading an outsider's vacation and eleven people's
// training through proposals that name a time-off request or training assignments instead of the worker (those
// records now count as naming their person). Pure functions; no database.
import { describe, expect, it } from "vitest";
import { proposalVisible } from "../../src/commands/domains";
import { namedInRow, type ReadScope } from "../../src/people/scope";

// Her own record and one report; the time-off request and training assignment about that report are hers too.
const imani: ReadScope = {
  viewerId: "usr_imani", display: "Imani Ferreira", role: "manager", selfWorkerId: "wrk_0004", reports: new Set(["wrk_0010"]),
  grants: { people: "view", payroll: "none", comms: "view", company: "view" }, records: new Set(["tor_0003", "tra_0007"]),
};

const report = (text: string, agentNote: string | null = null) => ({
  command: "comms.send_report", domain: "comms", argsJson: JSON.stringify({ metric: "payroll_cost_by_state", from: "2026-01-01", to: "2026-10-26", recipients: ["leadership@larkspur.example"] }),
  subjectRef: "report:payroll_cost_by_state", headline: "Email \"Payroll cost by work state, 2026-01-01 to 2026-10-26\" to leadership@larkspur.example", diffJson: "[]",
  contentJson: JSON.stringify([{ label: "Recipients", text: "leadership@larkspur.example" }, { label: "Content to be sent", text }]), agentNote,
});

describe("proposalVisible for a manager", () => {
  it("withholds a report email whose content carries payroll amounts, though its headline and changes carry none", () => {
    expect(proposalVisible(imani, report("CA: gross pay $2,409,107.35, employer taxes $186,651.64\nTotal: $5,130,708.78"))).toBe(false);
  });
  it("withholds one whose agent note carries an amount", () => {
    expect(proposalVisible(imani, report("Headcount by state: CA 30, NY 12", "Total payroll cost was $5,130,708.78"))).toBe(false);
  });
  it("still shows a proposal in her domains with no amount anywhere", () => {
    expect(proposalVisible(imani, report("Headcount by state: CA 30, NY 12"))).toBe(true);
  });
  it("reads content given parsed as well as stored", () => {
    const parsed = { ...report("x"), contentJson: [{ label: "Content to be sent", text: "Total: $5,130,708.78" }] };
    expect(proposalVisible(imani, parsed)).toBe(false);
  });
  it("leaves an unnarrowed read alone", () => {
    expect(proposalVisible(null, report("Total: $5,130,708.78"))).toBe(true);
  });
});

const decide = (request: string, subjectRef: string, evidence: { label: string; ref: string }[]) => ({
  command: "time_off.decide", domain: "people", argsJson: JSON.stringify({ request_id: request, decision: "approve" }), subjectRef,
  headline: "Approve a vacation Feb 5 to Feb 6 (16 h)", diffJson: JSON.stringify([{ label: "Status", before: "pending", after: "approved" }]), contentJson: "[]", evidenceJson: JSON.stringify(evidence),
});
const reminders = (refs: string[]) => ({
  command: "training.send_reminders", domain: "people", argsJson: "{}", subjectRef: "training", headline: `Email ${refs.length} training reminders`,
  diffJson: JSON.stringify(refs.map((r) => ({ label: `${r}: California harassment prevention`, before: "assigned", after: "reminded (due 2026-11-05)" }))), contentJson: "[]",
  evidenceJson: JSON.stringify(refs.map((ref) => ({ label: "Assignment", ref }))),
});

describe("the people a proposal names", () => {
  it("a time-off decision names its request, through its args, a bare or prefixed subject and its evidence", () => {
    expect(namedInRow({ request_id: "tor_0050", decision: "approve" }, "tor_0050", [{ label: "Request", ref: "tor_0050" }]).records).toEqual(["tor_0050", "tor_0050", "tor_0050"]);
    expect(namedInRow(null, "time_off_request:tor_0003", [{ label: "worker", ref: "wrk_0010" }])).toEqual({ workers: ["wrk_0010"], records: ["tor_0003"] });
  });
  it("a batch names every worker in its assignments, and a subject names the worker it is keyed on", () => {
    expect(namedInRow({ assignments: [{ worker_id: "wrk_0054", course_code: "ca" }, { worker_id: "wrk_0056", course_code: "ca" }] }).workers).toEqual(["wrk_0054", "wrk_0056"]);
    expect(namedInRow({ worker_id: "wrk_0018" }, "wrk_0018:device").workers).toEqual(["wrk_0018", "wrk_0018"]);
    expect(namedInRow({ note: "see tor_0003 and wrk_0001 in the thread" }, "#general")).toEqual({ workers: [], records: [] });
  });
});

describe("proposalVisible for a manager, by the people a proposal names", () => {
  it("withholds the decision on an outsider's request, though it names only the request", () => {
    expect(proposalVisible(imani, decide("tor_0050", "tor_0050", [{ label: "Request", ref: "tor_0050" }]))).toBe(false);
  });
  it("shows the decision on her report's request", () => {
    expect(proposalVisible(imani, decide("tor_0003", "time_off_request:tor_0003", [{ label: "request", ref: "tor_0003" }, { label: "worker", ref: "wrk_0010" }]))).toBe(true);
    expect(proposalVisible(imani, decide("tor_0003", "tor_0003", [{ label: "Request", ref: "tor_0003" }]))).toBe(true);
  });
  it("withholds a reminder batch naming anyone's training outside her reports, and shows one about her report only", () => {
    expect(proposalVisible(imani, reminders(["tra_0007", "tra_0001"]))).toBe(false);
    expect(proposalVisible(imani, reminders(["tra_0007"]))).toBe(true);
  });
  it("fails closed when the scope carries no person records", () => {
    const { records: _r, ...bare } = imani;
    expect(proposalVisible(bare, decide("tor_0003", "tor_0003", [{ label: "Request", ref: "tor_0003" }]))).toBe(false);
  });
});
