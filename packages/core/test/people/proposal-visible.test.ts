// proposalVisible (packages/core/src/commands/domains.ts): a narrowed viewer reads a proposal naming no worker only
// when none of the text its page shows carries an amount. The audit found a manager with payroll: none reading the
// payroll cost by state through a report email's "Content to be sent"; the content and the agent's note now count.
// Pure function; no database.
import { describe, expect, it } from "vitest";
import { proposalVisible } from "../../src/commands/domains";
import type { ReadScope } from "../../src/people/scope";

const imani: ReadScope = { viewerId: "usr_imani", display: "Imani Ferreira", role: "manager", selfWorkerId: "wrk_0004", reports: new Set(["wrk_0010"]), grants: { people: "view", payroll: "none", comms: "view", company: "view" } };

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
