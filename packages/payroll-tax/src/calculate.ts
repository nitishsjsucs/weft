// calculatePaycheck (SPEC 7.2): pure, no I/O, integer cents, each per-period tax line rounded once, half up.
// Taxable wages per tax are computed before any tax, from the explicit reduces sets in data/2026.ts (SPEC 7.1).
import { TAX_2026, WAGE_BASES, type TaxTables, type WageBase } from "./data/2026";
import { federalIncomeTax } from "./federal";
import { fica } from "./fica";
import { futa } from "./futa";
import { fmt } from "./math";
import { stateTaxes } from "./states/index";
import type { PaycheckCalc, PaycheckInput, TaxCalcLine } from "./types";
import { ytdDeltasFromLines } from "./ytd";

function assertCents(label: string, v: number): void {
  if (!Number.isSafeInteger(v)) throw new Error(`payroll-tax: ${label} must be integer cents, got ${v}`);
}

export function taxableWages(gross: number, pretax: PaycheckInput["pretax"], t: TaxTables): Record<WageBase, number> {
  const out = Object.fromEntries(WAGE_BASES.map((b) => [b, gross])) as Record<WageBase, number>;
  for (const d of pretax) {
    const rule = t.pretax[d.code];
    if (!rule) throw new Error(`payroll-tax: unknown pre-tax deduction code ${d.code}`);
    for (const b of rule.reduces) out[b] -= d.amount_cents;
  }
  for (const b of WAGE_BASES) if (out[b] < 0) out[b] = 0;
  return out;
}

/**
 * Federal income tax on a paycheck that mixes regular and supplemental wages (wave 2, additive): the regular method
 * on the regular part, the optional flat rate on the supplemental part. Pre-tax deductions reduce the regular part
 * first, so the supplemental part is min(fit wages, supplemental cents).
 */
function splitFit(fitWages: number, suppCents: number, periods: number, w4: PaycheckInput["w4"], ytdSupplemental: number, t: TaxTables) {
  const supp = Math.min(fitWages, suppCents);
  const regular = federalIncomeTax({ fitWagesCents: fitWages - supp, periods, w4, supplemental: false, ytdSupplementalCents: ytdSupplemental }, t);
  const flat = federalIncomeTax({ fitWagesCents: supp, periods, w4, supplemental: true, ytdSupplementalCents: ytdSupplemental }, t);
  return { amountCents: regular.amountCents + flat.amountCents, trace: [...regular.trace, ...flat.trace, `FIT: regular ${fmt(regular.amountCents)} + supplemental ${fmt(flat.amountCents)} = ${fmt(regular.amountCents + flat.amountCents)}`] };
}

export function calculatePaycheck(input: PaycheckInput, tables: TaxTables = TAX_2026): PaycheckCalc {
  const t = tables;
  const periods = input.payPeriodsPerYear;
  if (!Number.isInteger(periods) || periods <= 0) throw new Error(`payroll-tax: bad payPeriodsPerYear ${periods}`);
  for (const e of input.earnings) assertCents(`earning ${e.type}`, e.amount_cents);
  for (const d of [...input.pretax, ...input.posttax]) assertCents(`deduction ${d.code}`, d.amount_cents);
  assertCents("reimbursements", input.reimbursements_cents);
  const ytd = (k: string) => input.ytd[k] ?? 0;
  const state = input.jurisdiction;
  const supplemental = input.supplemental ?? false;

  const gross = input.earnings.reduce((s, e) => s + e.amount_cents, 0);
  const pretaxTotal = input.pretax.reduce((s, d) => s + d.amount_cents, 0);
  const posttaxTotal = input.posttax.reduce((s, d) => s + d.amount_cents, 0);
  const w = taxableWages(gross, input.pretax, t);
  const trace: string[] = [`Gross ${fmt(gross)}; tables ${t.version} (${t.label}); pay date ${input.payDate}`];
  if (input.pretax.length) {
    trace.push(`Taxable wages: ${input.pretax.map((d) => `${d.code} ${fmt(d.amount_cents)} reduces ${t.pretax[d.code]!.reduces.join(", ") || "nothing"}`).join("; ")} (state income tax and SUI treatment is a modeling choice, SPEC 7.1)`);
  }

  const taxes: TaxCalcLine[] = [];
  const suppCents = supplemental ? 0 : Math.max(0, input.supplementalCents ?? 0);
  if (suppCents) assertCents("supplementalCents", suppCents);
  const fit = suppCents ? splitFit(w.fit, suppCents, periods, input.w4, ytd("supplemental"), t) : federalIncomeTax({ fitWagesCents: w.fit, periods, w4: input.w4, supplemental, ytdSupplementalCents: ytd("supplemental") }, t);
  taxes.push({ code: "fit", jurisdiction: "US", payer: "employee", taxable_wages_cents: w.fit, rate: null, amount_cents: fit.amountCents });
  trace.push(...fit.trace);
  const f = fica({ ssWagesCents: w.ss, medicareWagesCents: w.medicare, ytdSsWagesCents: ytd("ss_wages"), ytdMedicareWagesCents: ytd("medicare_wages") }, t);
  taxes.push(...f.lines);
  trace.push(...f.trace);
  const fu = futa({ futaWagesCents: w.futa, ytdFutaWagesCents: ytd("futa_wages") }, t);
  taxes.push(fu.line);
  trace.push(fu.trace);
  // State income tax splits like FIT: pre-tax deductions reduce the regular part first, so the supplemental part is
  // min(state PIT wages, supplemental cents); each state decides how the two parts are withheld.
  const st = stateTaxes({
    state, periods, ytd: input.ytd, w4: input.w4, withholding: input.state, employerRates: input.employerRates, supplemental,
    wages: { state_pit: w.state_pit, sui: w.sui, sdi: w.sdi, pfl: w.pfl, dbl: w.dbl, famli: w.famli },
    collectNyDbl: input.collectNyDbl ?? true, supplementalCents: suppCents, supplementalOnly: suppCents > 0 && suppCents >= gross,
  }, t);
  taxes.push(...st.lines);
  trace.push(...st.trace);

  const employeeTaxes = taxes.filter((x) => x.payer === "employee").reduce((s, x) => s + x.amount_cents, 0);
  const employerTaxes = taxes.filter((x) => x.payer === "employer").reduce((s, x) => s + x.amount_cents, 0);
  const net = gross - employeeTaxes - pretaxTotal - posttaxTotal;
  trace.push(`Net ${fmt(gross)} - employee taxes ${fmt(employeeTaxes)} - pre-tax ${fmt(pretaxTotal)} - post-tax ${fmt(posttaxTotal)} = ${fmt(net)} (reimbursements ${fmt(input.reimbursements_cents)} paid on top)`);

  const ytdDeltas = ytdDeltasFromLines({ state, grossCents: gross, taxes, deductions: input.pretax, supplemental, supplementalCents: suppCents });

  return {
    gross_cents: gross, taxableWages: { ...w }, taxes,
    employee_deductions_cents: pretaxTotal + posttaxTotal,
    employee_taxes_cents: employeeTaxes, employer_taxes_cents: employerTaxes, pretax_cents: pretaxTotal, posttax_cents: posttaxTotal,
    net_cents: net, ytdDeltas, trace,
  };
}
