// Proposal cards read plainly (UI revamp feature 5, Nitish 2026-10-26), in the Inbox and in the panel: a plain risk
// level on every card (Low, Medium or High from the tier), plain chips only when notable ("Moves money $1,500",
// "Can't be undone", "Sends to 2 people"), the tier code, the command, the run link and the audit number behind a
// Details toggle, the Field / Before / After table lighter with shorter labels, and evidence by readable source titles
// with a link icon instead of raw URLs. Pure helpers and static renders.
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { W3_CHAT_TID, type ApprovalCardW3, type Proposal, type RiskClass } from "@weft/contracts";
import { DiffTable } from "@weft/ui/components";
import { PROPOSAL_CARD_TID as T } from "../../../packages/contracts/src/ext/ui-revamp-shell";
import { evidenceItems, moneyWords, proposalChips, riskLevel, riskTierLine, sendsTo, shortLabel, sourceTitle } from "../src/components/app/proposal-facts";
import { CardDetails, proposalDetails } from "../src/components/app/proposal-parts";
import { RiskLevelChip } from "../src/components/app/risk";
import { ProposalCard } from "../src/components/app/inbox/proposal-card";
import { ApprovalCard } from "../src/components/app/agent/approval-card";
import { refHref } from "../src/components/app/refs";
import { humanLine } from "../src/components/app/copy";

vi.mock("next/navigation", () => ({ usePathname: () => "/app/inbox", useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }), useSearchParams: () => new URLSearchParams() }));

const STATUTE = "https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=GOV&sectionNum=12950.1";
const base: Proposal = {
  id: "prp_0200", companyId: "cmp_larkspur", kind: "action", command: "payroll.propose_off_cycle", args: {}, argsHash: "h", subjectRef: "wrk_0018", subjectHash: "s",
  risk: "R4", moneyCents: 150_000, reversible: false, headline: "Off-cycle pay (bonus) for 1 worker",
  diff: [
    { label: "Kofi Mensah (wrk_0018): Bonus (supplemental wages, federal flat 22 percent)", before: "$0.00", after: "$1,500.00" },
    { label: "Kofi Mensah (wrk_0018): net pay", before: "$0.00", after: "$1,016.38" },
  ],
  content: [], evidence: [{ label: "Worker", ref: "wrk_0018" }, { label: "Statute", ref: STATUTE }, { label: "Statute", ref: STATUTE }],
  agentNote: null, taintedBy: null, proposerRunId: "run_0007", routineRunId: null, onBehalfOf: "usr_dana", supersedes: null,
  createdAt: "2026-10-26T15:30:00.000Z", expiresAt: "2026-10-29T15:30:00.000Z", status: "pending",
  decidedBy: null, decidedAt: null, decisionCode: null, decisionNote: null, executedActionSeq: null,
};
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");
const inbox = (over: Partial<Proposal> = {}) => renderToStaticMarkup(createElement(ProposalCard, { p: { ...base, ...over } }));

describe("the plain risk level", () => {
  it("maps the five tiers on Low, Medium and High, and nothing for an unknown tier", () => {
    const levels = (["R0", "R1", "R2", "R3", "R4"] as RiskClass[]).map(riskLevel);
    expect(levels).toEqual(["low", "low", "medium", "medium", "high"]);
    expect(riskLevel(null)).toBeNull();
    expect(riskLevel("R9")).toBeNull();
    expect(riskTierLine("R3")).toBe("R3, messages or outside systems");
  });

  it("reads as words with no tier code, and only High keeps a colour", () => {
    const low = renderToStaticMarkup(createElement(RiskLevelChip, { risk: "R1" }));
    const mid = renderToStaticMarkup(createElement(RiskLevelChip, { risk: "R3" }));
    const high = renderToStaticMarkup(createElement(RiskLevelChip, { risk: "R4" }));
    expect(text(low).trim()).toBe("Low risk");
    expect(text(mid).trim()).toBe("Medium risk");
    expect(text(high).trim()).toBe("High risk");
    for (const h of [low, mid]) expect(h).toContain("bg-gray-3");
    expect(high).toContain("bg-red-3");
    for (const h of [low, mid, high]) { expect(text(h)).not.toMatch(/R\d/); expect(h).not.toMatch(/\stitle="/); }
    expect(renderToStaticMarkup(createElement(RiskLevelChip, { risk: null }))).toBe("");
  });
});

describe("the plain chips", () => {
  it("money in whole dollars when it is whole, and nothing for no money", () => {
    expect(moneyWords(150_000)).toBe("$1,500");
    expect(moneyWords(161_475)).toBe("$1,614.75");
    expect(proposalChips({ moneyCents: 150_000, reversible: true })).toEqual(["Moves money $1,500"]);
    expect(proposalChips({ moneyCents: 0, reversible: true })).toEqual([]);
    expect(proposalChips({ moneyCents: null, reversible: true })).toEqual([]);
  });

  it("can't be undone only when the stored change says so (unknown says nothing)", () => {
    expect(proposalChips({ moneyCents: null, reversible: false })).toEqual(["Can't be undone"]);
    expect(proposalChips({ moneyCents: null, reversible: null })).toEqual([]);
    expect(proposalChips({ moneyCents: null })).toEqual([]);
  });

  it("who it sends to, from the stored recipients, an address block or the channel", () => {
    expect(sendsTo({ args: { recipients: ["a@larkspur.example", "b@larkspur.example"] } })).toBe("Sends to 2 people");
    expect(sendsTo({ args: { recipients: ["leadership@larkspur.example"] } })).toBe("Sends to leadership@larkspur.example");
    expect(sendsTo({ args: {}, content: [{ label: "To", text: "billing@carrier.example" }, { label: "Subject", text: "x" }] })).toBe("Sends to billing@carrier.example");
    expect(sendsTo({ args: {}, content: [{ label: "Recipients", text: "a@x.example, b@x.example, A@x.example" }] })).toBe("Sends to 2 people");
    expect(sendsTo({ args: { channel: "#general", text: "Summer hours start Monday." } })).toBe("Posts to #general");
    expect(sendsTo({ args: { channel: "not a channel" } })).toBeNull();
    expect(sendsTo({ args: null, content: [{ label: "Content to be sent", text: "hello" }] })).toBeNull();
  });

  it("orders money, then undo, then reach; a suggestion has none", () => {
    expect(proposalChips({ moneyCents: 150_000, reversible: false, args: { channel: "#payroll" } })).toEqual(["Moves money $1,500", "Can't be undone", "Posts to #payroll"]);
    expect(proposalChips({ kind: "suggestion", moneyCents: 150_000, reversible: false })).toEqual([]);
  });
});

describe("shorter labels in the changes table", () => {
  it("drops a long aside and keeps the full label for the tooltip; short labels stay", () => {
    expect(shortLabel("Kofi Mensah: Bonus (supplemental wages, federal flat 22 percent)")).toEqual({ label: "Kofi Mensah: Bonus", full: "Kofi Mensah: Bonus (supplemental wages, federal flat 22 percent)" });
    expect(shortLabel("Excluded (blocked)")).toEqual({ label: "Excluded (blocked)", full: null });
    expect(shortLabel("Status")).toEqual({ label: "Status", full: null });
  });

  it("the table is light: no box or header band, muted heads, hairlines, the full label as the cell's title", () => {
    const html = renderToStaticMarkup(createElement(DiffTable, { rows: [{ label: "Bonus", title: "Bonus (supplemental wages, federal flat 22 percent)", before: "$0.00", after: "$1,500.00" }] }));
    expect(text(html)).toMatch(/Field Before After Bonus \$0\.00 \$1,500\.00/);
    expect(html).not.toContain("border border-");
    expect(html).not.toContain("bg-gray-2");
    expect(html).not.toContain("line-through");
    expect(html).toContain('title="Bonus (supplemental wages, federal flat 22 percent)"');
  });
});

describe("readable evidence titles", () => {
  it("names statutes, regulations and IRS pages by citation, agency pages by agency and page", () => {
    expect(sourceTitle(STATUTE)).toBe("Cal. Gov. Code §12950.1");
    expect(sourceTitle("https://www.nysenate.gov/legislation/laws/LAB/201-G")).toBe("N.Y. Lab. Law §201-G");
    expect(sourceTitle("https://www.ecfr.gov/current/title-29/section-2590.701-6")).toBe("29 CFR §2590.701-6");
    expect(sourceTitle("https://www.irs.gov/publications/p15")).toBe("IRS Publication 15");
    expect(sourceTitle("https://www.irs.gov/forms-pubs/about-form-1099-nec")).toBe("IRS Form 1099-NEC");
    expect(sourceTitle("https://edd.ca.gov/en/payroll_taxes/due_dates_and_delinquency_dates/")).toBe("California EDD: Due dates and delinquency dates");
    expect(sourceTitle("https://www.dir.ca.gov/dlse/Paid_Sick_Leave.htm")).toBe("California DIR: Paid sick leave");
    expect(sourceTitle("https://www.nyc.gov/site/dca/about/paid-sick-leave-FAQs.page")).toBe("New York City: Paid sick leave FAQs");
    expect(sourceTitle("https://cdle.colorado.gov/infos")).toBe("Colorado Labor and Employment");
    expect(sourceTitle("https://www.tax.ny.gov/pdf/current_forms/wt/nys45i.pdf")).toBe("New York Tax Department");
    expect(sourceTitle("https://agency.example/rates")).toBe("agency.example");
  });

  it("is never a raw URL, and is null for anything that is not a web address", () => {
    for (const u of [STATUTE, "https://www.ilga.gov/legislation/ilcs/fulltext.asp?DocName=077500050K2-109", "https://tax.colorado.gov/withholding-tax-filing"]) {
      const t = sourceTitle(u)!;
      expect(t).not.toMatch(/https?:|\?|=|\.gov\//);
    }
    for (const r of ["wrk_0018", "notice:ntc_0001", "javascript:alert(1)", "", "Not reversible"]) expect(sourceTitle(r)).toBeNull();
  });

  it("lists each source once: a web page by title, a record by its label and page, the rest by label", () => {
    const items = evidenceItems(base.evidence, refHref, humanLine);
    expect(items).toEqual([
      { title: "Worker", href: "/app/people/wrk_0018", external: false, ref: "wrk_0018" },
      { title: "Cal. Gov. Code §12950.1", href: STATUTE, external: true, ref: STATUTE },
    ]);
    expect(evidenceItems([{ label: "Reversible", ref: "Not reversible: filed with the agency" }], refHref, humanLine)[0]!.href).toBeNull();
    // Ten records that open nothing and read the same are one chip with a count, their refs in its tooltip.
    const many = evidenceItems(Array.from({ length: 10 }, (_, i) => ({ label: "Assignment", ref: `tra_${String(i + 1).padStart(4, "0")}` })), refHref, humanLine);
    expect(many).toEqual([{ title: "Assignment ×10", href: null, external: false, ref: expect.stringMatching(/^tra_0001, tra_0002, .*tra_0010$/) }]);
  });
});

describe("the Inbox card", () => {
  it("shows the risk level and the chips, and keeps the tier code, the command, the run and the audit number out of sight", () => {
    const html = inbox({ status: "executed", decidedBy: "usr_dana", decidedAt: "2026-10-26T16:00:00.000Z", executedActionSeq: 12 });
    const t = text(html);
    expect(html).toContain(`data-testid="${T.riskLevel}" data-level="high" data-risk="R4">High risk<`);
    expect(t).toContain("Moves money $1,500");
    expect(t).toContain("Can't be undone");
    expect(t).not.toMatch(/\bR4\b|external or irreversible/);
    expect(t).not.toContain("payroll.propose_off_cycle");
    expect(t).not.toContain("audit #12");
    expect(html).not.toContain("/app/runs/run_0007");
    // The facts the old four-field grid carried are chips now; who it is for and who proposed it stay in words.
    expect(t).not.toMatch(/Moves money (No|\$1,500\.00)|Reversible|On behalf of/);
    expect(t).toContain("For Vic Akisole");
    expect(t).toContain("Proposed by Weft agent");
    expect(html).toContain(`data-testid="${T.detailsToggle}" `);
    expect(html).toMatch(new RegExp(`aria-expanded="false"[^>]*data-testid="${T.detailsToggle}"`));
  });

  it("its Details hold the tier, the command, the agent run and the audit row", () => {
    const open = renderToStaticMarkup(createElement(CardDetails, { defaultOpen: true, items: proposalDetails({ ...base, executedActionSeq: 12 }) }));
    const t = text(open);
    expect(t).toContain("Risk tier R4, external or irreversible");
    expect(t).toContain("Command payroll.propose_off_cycle");
    expect(t).toContain("Agent run Open run");
    expect(t).toContain("Audit audit #12");
    expect(open).toContain('href="/app/runs/run_0007"');
    expect(open).toContain('href="/app/audit"');
  });

  it("has the lighter table with shorter labels and readable evidence with a link icon", () => {
    const html = inbox();
    const t = text(html);
    expect(t).toContain("Field Before After Kofi Mensah: Bonus $0.00 $1,500.00");
    expect(html).toContain('title="Kofi Mensah: Bonus (supplemental wages, federal flat 22 percent)"');
    expect(t).toContain("Evidence Worker Cal. Gov. Code §12950.1");
    expect(t).not.toContain("leginfo");
    expect(html).toMatch(/<a href="https:\/\/leginfo[^"]*" target="_blank" rel="noopener noreferrer"[^>]*><svg[^>]*lucide-link/);
    expect(t.match(/Cal\. Gov\. Code/g)).toHaveLength(1);
  });

  it("keeps the tour's and the e2e hooks", () => {
    const html = inbox();
    for (const hook of ['data-tour="proposal-risk"', 'data-tour="proposal-diff"', 'data-tour="proposal-evidence"', 'data-tour="proposal-approve"', 'data-command="payroll.propose_off_cycle"']) expect(html).toContain(hook);
  });

  it("a suggestion gets its level but no chips", () => {
    const t = text(inbox({ kind: "suggestion", risk: "R3", moneyCents: null }));
    expect(t).toContain("Medium risk");
    expect(t).not.toContain("Can't be undone");
  });

  it("a suggestion stored with no tier, as real ones are, reads Low risk with no tier line in Details", () => {
    const html = inbox({ kind: "suggestion", risk: null, moneyCents: null });
    const t = text(html);
    expect(t).toContain("Low risk");
    expect(html).toContain('data-level="low"');
    const details = text(renderToStaticMarkup(createElement(CardDetails, { defaultOpen: true, items: proposalDetails({ ...base, risk: null }) })));
    expect(details).not.toContain("Risk tier");
  });

  it("any other card with no known tier shows no made-up level", () => {
    expect(text(inbox({ risk: null }))).not.toMatch(/(Low|Medium|High) risk/);
  });
});

describe("the panel's approval card", () => {
  const card: ApprovalCardW3 = {
    proposalId: "prp_0200", headline: "Off-cycle pay (bonus) for 1 worker", risk: "R4", moneyCents: 150_000, routineName: null, subjectName: "Kofi Mensah", approverName: null,
    fields: [{ label: "Kofi Mensah (wrk_0018): Bonus (supplemental wages, federal flat 22 percent)", value: "$0.00 to $1,500.00" }], status: "pending",
  };
  const chat = (props: Partial<Parameters<typeof ApprovalCard>[0]> = {}) => renderToStaticMarkup(createElement(ApprovalCard, { card, ...props }));

  it("shows the level, the money chip and shorter labels, with no tier code", () => {
    const html = chat();
    const t = text(html);
    expect(t).toContain("High risk");
    expect(t).toContain("Moves money $1,500");
    expect(t).not.toMatch(/\bR4\b|external or irreversible/);
    expect(t).toContain("Kofi Mensah: Bonus");
    expect(html).toContain('title="Kofi Mensah: Bonus (supplemental wages, federal flat 22 percent)"');
    // Without its proposal row the card cannot tell whether it can be undone, so it says nothing about it.
    expect(t).not.toContain("Can't be undone");
    expect(html).toContain(W3_CHAT_TID.cardApprove(card.proposalId));
    expect(html).toContain(`data-testid="${T.detailsToggle}"`);
  });

  it("with its proposal row it adds the undo chip, and Details hold the command and the run", () => {
    const t = text(chat({ proposal: base }));
    expect(t).toContain("Can't be undone");
    expect(t).not.toContain("payroll.propose_off_cycle");
    const details = text(renderToStaticMarkup(createElement(CardDetails, { defaultOpen: true, items: proposalDetails(base) })));
    expect(details).toContain("Command payroll.propose_off_cycle");
  });

  it("a lower tier reads Low or Medium in grey", () => {
    const html = chat({ card: { ...card, risk: "R2", moneyCents: null } });
    expect(text(html)).toContain("Medium risk");
    expect(text(html)).not.toContain("Moves money");
    expect(html).not.toContain("bg-red-3");
  });
});
