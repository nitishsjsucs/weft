// Per-period benefit amounts from the plan shapes the seed writes (packages/seed/src/benefits.ts): the employer's
// share of a health plan is prices_json.employer, and the 401(k) match stops at match_json.up_to_bps of gross.
import { describe, expect, it } from "vitest";
import { benefitAmounts } from "../../src/payroll/compute";

type Plan = Parameters<typeof benefitAmounts>[0];
type Enrollment = Parameters<typeof benefitAmounts>[1];
const plan = (type: string, pretaxCode: string, prices: object, match: object | null = null) =>
  ({ id: "bpl_0001", companyId: "cmp_larkspur", carrier: "Juniper Mutual", category: "health", type, name: type, pretaxCode, pricesJson: JSON.stringify(prices), matchJson: match ? JSON.stringify(match) : null }) as Plan;
const enrollment = (e: Partial<Enrollment>) => ({ id: "ben_0001", workerId: "wrk_0001", planId: "bpl_0001", tier: null, employeeCents: null, deferralBps: null, status: "active", effectiveFrom: "2026-01-01", effectiveTo: null, ...e }) as Enrollment;

describe("benefit amounts per period", () => {
  it("reads the employer's share of a health plan from prices_json.employer", () => {
    const ppo = plan("medical", "section125_medical", { ee: 9_500, ee_spouse: 21_000, ee_children: 18_500, family: 31_000, employer: 38_000 });
    expect(benefitAmounts(ppo, enrollment({ tier: "family", employeeCents: 31_000 }), 500_000)).toMatchObject({ employeeCents: 31_000, employerCents: 38_000 });
    const hsa = plan("hsa", "hsa_cafeteria", { employer: 2_500, min_election: 5_000, max_election: 15_000 });
    expect(benefitAmounts(hsa, enrollment({ employeeCents: 7_500 }), 500_000)).toMatchObject({ employeeCents: 7_500, employerCents: 2_500 });
  });

  it("lets match_json.employer_cents win over the price, and pays nothing when neither is set", () => {
    expect(benefitAmounts(plan("dental", "section125_medical", { ee: 800, employer: 2_400 }, { employer_cents: 3_000 }), enrollment({}), 500_000).employerCents).toBe(3_000);
    expect(benefitAmounts(plan("vision", "section125_medical", { ee: 300 }), enrollment({}), 500_000)).toMatchObject({ employeeCents: 300, employerCents: 0 });
  });

  it("matches 100% of the 401(k) deferral up to match_json.up_to_bps of gross", () => {
    const k401 = (upTo: number) => plan("401k", "401k_traditional", {}, { match_bps: 10_000, up_to_bps: upTo, min_deferral_bps: 300, max_deferral_bps: 1_000 });
    // 6% of $5,000.00 deferred; the match stops at 4% ($200.00), or at 3% ($150.00) when the plan says so.
    expect(benefitAmounts(k401(400), enrollment({ deferralBps: 600 }), 500_000)).toMatchObject({ employeeCents: 30_000, employerCents: 20_000 });
    expect(benefitAmounts(k401(300), enrollment({ deferralBps: 600 }), 500_000).employerCents).toBe(15_000);
    expect(benefitAmounts(k401(400), enrollment({ deferralBps: 300 }), 500_000).employerCents).toBe(15_000);
    // The older cap_bps key still reads.
    expect(benefitAmounts(plan("401k", "401k_traditional", {}, { match_bps: 5_000, cap_bps: 600 }), enrollment({ deferralBps: 800 }), 500_000).employerCents).toBe(15_000);
  });
});
