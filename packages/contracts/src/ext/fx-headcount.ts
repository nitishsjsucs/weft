// Additive contract for the reports fix group (fix/data-reports): one headcount definition for every surface. Before it,
// the same morning read 46 (Home: status active), 47 (Reports and the exec figures), 49 (the chat pack: status active
// with the contractors), and 51 (the people digest and GET /v1/stats: status active, onboarding or offboarding, so a
// leaver past their last day and hires who start next month). Additive only. Shared by packages/core (reports, the
// exec figures, comms grounding), packages/routines (which may import only contracts), apps/api (the chat pack and
// GET /v1/stats) and the web Home screen, so every one of them counts the same people on the same day.

/** The worker fields the definition reads (a DB row and the Worker DTO both have them). */
export interface RollWorker { type: string; status: string; startDate: string; endDate: string | null; workState?: string | null }

/** A record in these statuses never counts: a draft is not a hire yet. */
export const OFF_ROLL_STATUSES: readonly string[] = ["draft"];

/** Engaged on `day` (YYYY-MM-DD): started on or before it, not past the last day (none, or on or after it), not a draft. */
function engagedOn(w: RollWorker, day: string): boolean {
  return !OFF_ROLL_STATUSES.includes(w.status) && w.startDate <= day && (w.endDate === null || w.endDate >= day);
}

/**
 * Headcount: an employee (never a contractor) employed on `day`. Someone in their notice period still counts until
 * their last day; a hire counts from their start date, whatever the onboarding status says.
 */
export function employedOn(w: RollWorker, day: string): boolean { return w.type === "employee" && engagedOn(w, day); }

/** A contractor engaged on `day`. Reported beside the headcount, never added to it. */
export function contractorOn(w: RollWorker, day: string): boolean { return w.type === "contractor" && engagedOn(w, day); }

/** A hire whose start date is after `day` (not a draft, not withdrawn). Reported beside the headcount, never added to it. */
export function notStartedOn(w: RollWorker, day: string): boolean {
  return w.type === "employee" && !OFF_ROLL_STATUSES.includes(w.status) && w.status !== "inactive" && w.startDate > day;
}

export interface Headcount {
  as_of: string;
  /** Employees employed on as_of, the headcount. */
  employees: number;
  /** The headcount by work state, keys sorted ("none" for an employee with no work state). */
  by_state: Record<string, number>;
  /** Contractors engaged on as_of: not headcount. */
  contractors: number;
  /** Hires whose start date is after as_of: not headcount yet. */
  hires_not_started: number;
}

export function headcountOf(rows: readonly RollWorker[], day: string): Headcount {
  const employed = rows.filter((w) => employedOn(w, day));
  const byState: Record<string, number> = {};
  for (const w of employed) byState[w.workState ?? "none"] = (byState[w.workState ?? "none"] ?? 0) + 1;
  return {
    as_of: day, employees: employed.length,
    by_state: Object.fromEntries(Object.entries(byState).sort(([a], [b]) => a.localeCompare(b))),
    contractors: rows.filter((w) => contractorOn(w, day)).length,
    hires_not_started: rows.filter((w) => notStartedOn(w, day)).length,
  };
}

/** "3 contractors and 3 hires who have not started yet", the people a headcount leaves out, or null for none. */
export function notCountedText(h: Pick<Headcount, "contractors" | "hires_not_started">): string | null {
  const parts = [
    h.contractors ? `${h.contractors} ${h.contractors === 1 ? "contractor" : "contractors"}` : null,
    h.hires_not_started ? `${h.hires_not_started} ${h.hires_not_started === 1 ? "hire who has" : "hires who have"} not started yet` : null,
  ].filter((p): p is string => p !== null);
  return parts.length ? parts.join(" and ") : null;
}
