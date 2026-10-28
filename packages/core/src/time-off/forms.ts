// Time-off amounts in the forms people ask for (wave 4 fix group read-figures). The ledger counts minutes, while a
// person asks how many hours or days are left, used or requested. Every agent read that returns a time-off amount
// adds its hours and its days as numbers (two decimals, a day is MINUTES_PER_DAY), so an answer can state either form
// and the grounding check finds the figure in the result instead of in the model's own arithmetic.
import { MINUTES_PER_DAY } from "@weft/contracts";
import { displayName } from "./store";

const round2 = (x: number) => Math.round(x * 100) / 100;

/** Minutes as hours, two decimals: 3,293 minutes give 54.88. */
export const hoursOf = (minutes: number): number => round2(minutes / 60);
/** Minutes as working days of MINUTES_PER_DAY, two decimals: 3,293 minutes give 6.86. */
export const daysOf = (minutes: number): number => round2(minutes / MINUTES_PER_DAY);

/** `<name>_hours` and `<name>_days` for one minute amount. */
export function timeForms<N extends string>(name: N, minutes: number): Record<`${N}_hours` | `${N}_days`, number> {
  return { [`${name}_hours`]: hoursOf(minutes), [`${name}_days`]: daysOf(minutes) } as Record<`${N}_hours` | `${N}_days`, number>;
}

/** The hours and days of a balance's available, used and held minutes (the parts a person asks about). */
export function balanceForms(b: { availableMinutes: number; usedMinutes: number; holdsMinutes: number }) {
  return { ...timeForms("available", b.availableMinutes), ...timeForms("used", b.usedMinutes), ...timeForms("holds", b.holdsMinutes) };
}

/**
 * Available as a person reads it: never below the policy's floor (0 unless the policy allows a negative balance).
 * What pending and approved requests hold beyond it is `overHeld`, stated apart: a request the balance cannot cover
 * (one filed inside the waiting period, say) holds its minutes, but the balance does not go below the floor.
 */
export function shownAvailable(availableMinutes: number, allowNegativeMinutes: number): { available: number; overHeld: number } {
  const floor = allowNegativeMinutes > 0 ? -allowNegativeMinutes : 0;
  return availableMinutes < floor ? { available: floor, overHeld: floor - availableMinutes } : { available: availableMinutes, overHeld: 0 };
}

/** A balance in minutes, hours and days. */
const balanceOfMinutes = (minutes: number) => ({ minutes, hours: hoursOf(minutes), days: daysOf(minutes) });

/**
 * A request's policy balance, named for what each figure holds (review fix group expense-and-timeoff). `available` is
 * today's available balance on the request's policy, which already nets out every pending and approved request, this
 * one included; `counted` is what this request itself holds or used (0 when denied or cancelled). So `balance_now` is
 * the balance today with every open request counted, and `balance_without_this_request` adds back only this request's
 * minutes. With two pending requests on one policy both show the same balance now, and each one's balance without it
 * differs by its own minutes: neither is a running balance in request order. The fields were balance_before_request
 * and balance_after_request, which read as a running balance. Both are null when the worker has no ledger there.
 */
export function requestBalance(available: number | null, counted: number) {
  return {
    balance_now: available === null ? null : balanceOfMinutes(available),
    balance_without_this_request: available === null ? null : balanceOfMinutes(available + counted),
  };
}

/** A minute total in every form: minutes, hours and days. */
export const minuteTotal = (minutes: number) => ({ requested_minutes: minutes, ...timeForms("requested", minutes) });

export const REQUEST_TOTALS_BY = ["worker", "policy"] as const;
export type RequestTotalsBy = (typeof REQUEST_TOTALS_BY)[number];

/** Statuses whose minutes are time off (asked for, approved or taken); denied and cancelled requests are not. */
export const COUNTED_STATUSES: ReadonlySet<string> = new Set(["pending", "approved", "taken"]);
const STATUS_ORDER = ["pending", "approved", "taken", "denied", "cancelled"];

/**
 * Totals of time-off requests: `totals`, then `by_worker` and `by_policy` when asked for, so "how many days has each
 * person asked for" is a field and never a sum the model adds up. Each total counts the pending, approved and taken
 * requests (denied and cancelled ones are not time off), unless the read was filtered to one status. by_status splits
 * a total by status (count, hours and days each) where a split tells something, which keeps the default read under
 * the observation cap. Entries sort by minutes, largest first, then by key.
 */
export function requestTotals(
  rows: readonly { workerId: string; policyId: string; requestedMinutes: number; status: string }[], by: readonly RequestTotalsBy[],
  names: (workerId: string) => string, policyName: (policyId: string) => string, opts: { oneStatus?: boolean } = {},
): Record<string, unknown> {
  const counts = (r: (typeof rows)[number]) => opts.oneStatus || COUNTED_STATUSES.has(r.status);
  const split = (xs: readonly (typeof rows)[number][]) => {
    const m = new Map<string, { count: number; minutes: number }>();
    for (const r of xs) { const g = m.get(r.status) ?? { count: 0, minutes: 0 }; g.count++; g.minutes += r.requestedMinutes; m.set(r.status, g); }
    const rank = (s: string) => (STATUS_ORDER.includes(s) ? STATUS_ORDER.indexOf(s) : STATUS_ORDER.length);
    return Object.fromEntries([...m].sort(([a], [b]) => rank(a) - rank(b) || (a < b ? -1 : 1)).map(([k, g]) => [k, { count: g.count, ...timeForms("requested", g.minutes) }]));
  };
  // The overall total splits whenever it spans statuses; a worker's or policy's total only when it left a denied or
  // cancelled request out, the case a reader would otherwise misread.
  const total = (xs: readonly (typeof rows)[number][], overall = false) => {
    const c = xs.filter(counts);
    const mixed = c.length < xs.length || (overall && new Set(xs.map((r) => r.status)).size > 1);
    return { count: c.length, ...minuteTotal(c.reduce((s, r) => s + r.requestedMinutes, 0)), ...(mixed ? { by_status: split(xs) } : {}) };
  };
  const group = (key: (r: (typeof rows)[number]) => string) => {
    const m = new Map<string, (typeof rows)[number][]>();
    for (const r of rows) m.set(key(r), [...(m.get(key(r)) ?? []), r]);
    return [...m.entries()].map(([k, xs]) => [k, total(xs)] as const).sort(([a, x], [b, y]) => y.requested_minutes - x.requested_minutes || (a < b ? -1 : a > b ? 1 : 0));
  };
  const left = opts.oneStatus ? 0 : rows.filter((r) => !counts(r)).length;
  const out: Record<string, unknown> = { totals: { ...total(rows, true), ...(left ? { note: `count and hours leave out ${left} denied or cancelled requests; by_status splits every status` } : {}) } };
  if (by.includes("worker")) out.by_worker = group((r) => r.workerId).map(([id, g]) => ({ worker: names(id), ...g }));
  if (by.includes("policy")) out.by_policy = group((r) => r.policyId).map(([id, g]) => ({ policy: policyName(id), ...g }));
  return out;
}

/** A worker name with its short id, as other reads show people: "Ruth Okoro (wrk_0010)". */
export const workerRef = (w: Parameters<typeof displayName>[0] & { id: string }) => `${displayName(w)} (${w.id})`;
