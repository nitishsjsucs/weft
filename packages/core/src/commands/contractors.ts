// contractors.* commands (wave 2, docs/wave2.md). Owner: w2-benefits-contractors. Append WeftCommand definitions to this array; commands/index.ts concatenates it.
import { z } from "zod";
import { and, count, eq } from "drizzle-orm";
import { formatCents } from "@weft/contracts";
import { contractorPayments, workers } from "@weft/db";
import type { WeftCommand } from "../shared/deps";
import { canonicalJson } from "../shared/canonical-json";
import { sha256Hex } from "../shared/hash";
import { DomainRefusal, readCommand, responseFormatField, writeCommand } from "../demo/define";
import { lookups } from "../people/queries";
import { listFxRates, listPayouts, PAYOUT_CREDENTIAL_REF, planPayouts, toPayoutDto } from "../contractors/index";

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date is YYYY-MM-DD");

const Month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "month is YYYY-MM");
const ListInput = z.object({ worker_id: z.string().optional(), rail_status: z.enum(["pending", "sent", "delivered", "returned"]).optional(), month: Month.optional(), ...responseFormatField });
type ListInput = z.infer<typeof ListInput>;
const listPayoutsCmd = readCommand({
  name: "contractors.list_payouts", domain: "payroll",
  summary: "List contractor payouts with currency, fixed FX rate, USD cents and rail status.",
  description: "List contractor payouts, optionally for one scheduled month (YYYY-MM): contractor, amount in their currency (minor units), fixed FX rate, USD cents, scheduled date, status (scheduled, paid, failed) and rail status. total_usd sums all but returned ones (failed on the rail, paid nothing), totaled apart; in_flight is not yet delivered. A payout exists only once scheduled and approved.",
  input: ListInput,
  async run(i: ListInput, ctx, deps) {
    const rows = (await listPayouts(deps.tx, ctx.companyId, { workerId: i.worker_id, status: i.rail_status })).filter((r) => !i.month || r.scheduledFor.startsWith(`${i.month}-`));
    const L = await lookups(deps.tx, ctx.companyId);
    const payouts = rows.map((r) => ({ ...toPayoutDto(r), worker: L.person(r.workerId), status: r.status, usd_display: formatCents(r.usdCents) }));
    // A returned payout (failed on the rail, reissued as a new payout) paid nothing: it is totaled apart, so the total
    // is what was paid or is on its way, and over delivered payouts it matches what Reports count.
    const returned = rows.filter((r) => r.status === "failed" || r.railStatus === "returned");
    const counted = rows.filter((r) => !returned.includes(r));
    const inFlight = counted.filter((r) => r.status !== "paid");
    const sum = (xs: typeof rows) => xs.reduce((a, p) => a + p.usdCents, 0);
    const total = sum(counted);
    const [{ c: onFile } = { c: 0 }] = await deps.tx.select({ c: count() }).from(workers).where(and(eq(workers.companyId, ctx.companyId), eq(workers.type, "contractor")));
    // What an empty list covers (round 1 R5, R6): no row means nothing was scheduled, not that nothing is owed by contract.
    const scope = [i.month ? `scheduled in ${i.month}` : "", i.rail_status ? `with rail status ${i.rail_status}` : "", i.worker_id ? `for ${i.worker_id}` : ""].filter(Boolean).join(" ");
    const back = returned.length ? `; ${returned.length} returned (${formatCents(sum(returned))}, not paid and not in the total)` : "";
    // An empty list is not a zero balance: with no payout rows there is no total, and the summary says what is missing.
    const summary = payouts.length === 0
      ? `No contractor payouts${scope ? ` ${scope}` : ""}; ${onFile} contractors on file. This list holds scheduled and sent payouts only, so it does not show what contract rates accrue before a payout is scheduled and approved`
      : `Listed ${payouts.length} payouts${scope ? ` ${scope}` : ""}, total ${formatCents(total)}${back}`;
    const totals = payouts.length ? {
      total_usd_cents: total, total_usd_display: formatCents(total),
      ...(inFlight.length ? { in_flight_count: inFlight.length, in_flight_usd_cents: sum(inFlight), in_flight_usd_display: formatCents(sum(inFlight)) } : {}),
      ...(returned.length ? { returned_count: returned.length, returned_usd_cents: sum(returned), returned_usd_display: formatCents(sum(returned)), returned_note: "Returned payouts failed on the rail and paid nothing; total_usd leaves them out" } : {}),
    } : { total_usd_cents: null, total_usd_display: null };
    return { data: { count: payouts.length, payouts, ...totals, month: i.month ?? null, contractors_on_file: onFile }, summary };
  },
});

const FxInput = z.object({ ...responseFormatField });
type FxInput = z.infer<typeof FxInput>;
const listFxCmd = readCommand({
  name: "contractors.list_fx_rates", domain: "payroll",
  summary: "List the fixed synthetic FX table used for contractor payouts.",
  description: "List the fixed synthetic FX table (not market data): currency, USD per unit as a decimal string, as-of date and source. Payouts convert minor units with these rates, rounding half up to whole USD cents.",
  input: FxInput,
  async run(_i: FxInput, _ctx, deps) {
    const rates = (await listFxRates(deps.tx)).map((r) => ({ currency: r.currency, usd_per_unit: r.usdPerUnit, as_of: r.asOf, source: r.source }));
    return { data: { count: rates.length, rates }, summary: `Listed ${rates.length} FX rates` };
  },
});

const ScheduleInput = z.object({ worker_ids: z.array(z.string().startsWith("wrk_")).min(1).max(50), scheduled_for: Day });
type ScheduleInput = z.infer<typeof ScheduleInput>;
async function plan(i: ScheduleInput, companyId: string, deps: Parameters<WeftCommand["run"]>[2]) {
  const p = await planPayouts(deps.tx, companyId, i.worker_ids, i.scheduled_for);
  if (!p.ok) throw new DomainRefusal(p.code as `DOMAIN_${string}`, p.message, "List contractors with people.search (type contractor)", { worker_ids: ["wrk_0049"], scheduled_for: i.scheduled_for });
  return p;
}
const schedulePayoutsCmd = writeCommand({
  name: "contractors.schedule_payouts", summary: "Propose monthly payouts to global contractors through the payment rail.",
  description: "Propose this month's payouts for the given contractors (worker_ids) on scheduled_for. Amounts come from each contractor's contract rate and the fixed FX table, never from arguments. An agent's call is always a proposal (a person's direct call runs it); approval books each payment on the payment rail simulator (pending, then sent, then delivered).",
  input: ScheduleInput, domain: "payroll", needs: "edit", effect: "external", risk: () => "R4", approval: "always", reversible: false, ceilingKey: "agent.payroll_run_cents",
  amountCents: async (i, ctx, deps) => { const p = await planPayouts(deps.tx, ctx.companyId, i.worker_ids, i.scheduled_for); return p.ok ? p.totalUsdCents : null; },
  async preview(i: ScheduleInput, ctx, deps) {
    const p = await plan(i, ctx.companyId, deps);
    return {
      title: `Pay ${p.lines.length} contractor${p.lines.length === 1 ? "" : "s"} ${formatCents(p.totalUsdCents)} on ${i.scheduled_for}`,
      diff: p.lines.map((l) => ({ label: l.name, before: "no payout", after: `${(l.amountMinor / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${l.currency} at ${l.fxRate} = ${formatCents(l.usdCents)}` })),
      content: [], moneyCents: p.totalUsdCents, // The worker ids are part of the subject, so a proposal for other contractors on the same date never supersedes this one.
      subjectRef: `contractor_payouts:${i.scheduled_for}:${[...new Set(i.worker_ids)].sort().join(",")}`,
      subjectHash: sha256Hex(canonicalJson({ at: i.scheduled_for, lines: p.lines.map((l) => [l.workerId, l.amountMinor, l.currency, l.fxRate, l.usdCents]) })),
      evidence: p.lines.map((l) => ({ label: `${l.name} contract rate`, ref: l.workerId })),
    };
  },
  async run(i: ScheduleInput, ctx, deps) {
    const p = await plan(i, ctx.companyId, deps);
    const credential = await deps.resolveCredential(PAYOUT_CREDENTIAL_REF);
    const out: { id: string; worker_id: string; usd_cents: number; rail_ref: string; rail_status: string }[] = [];
    for (const l of p.lines) {
      const id = await deps.newId("cpy_");
      await deps.tx.insert(contractorPayments).values({ id, workerId: l.workerId, amountMinor: l.amountMinor, currency: l.currency, fxRate: l.fxRate, usdCents: l.usdCents, status: "scheduled", scheduledFor: i.scheduled_for, railStatus: "pending", railRef: null, sentAt: null, deliveredAt: null });
      const r = await deps.sims.rail.send({ paymentId: id, amountMinor: l.amountMinor, currency: l.currency, credential });
      await deps.tx.update(contractorPayments).set({ railRef: r.railRef, railStatus: r.status }).where(eq(contractorPayments.id, id));
      out.push({ id, worker_id: l.workerId, usd_cents: l.usdCents, rail_ref: r.railRef, rail_status: r.status });
    }
    return { data: { count: out.length, total_usd_cents: p.totalUsdCents, total_usd_display: formatCents(p.totalUsdCents), payouts: out }, summary: `Booked ${out.length} payouts on the rail (${formatCents(p.totalUsdCents)})`, moneyCents: p.totalUsdCents };
  },
});

export const contractorsCommands: WeftCommand[] = [listPayoutsCmd, listFxCmd, schedulePayoutsCmd];
