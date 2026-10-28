// A citation chip's source in the browser (answer sources, Nitish 2026-10-27; contracts ext/chat-turn.ts AnswerSource).
// The server built it from the run's own steps; here it is checked again before anything moves, as a Show me chip was
// (the intent through checkIntent, the route through checkRoute, and the route must be the intent's own), and what is
// outlined is rebuilt into selectors from validated parts only: an anchor the intent rings, a record id the route
// itself names, a memory note's path of its shape, a report's metric the route opens. Pure: no DOM.
import { ASSIST_ANCHORS, ASSIST_NAV, checkIntent, checkRoute, ENTITY_RE, fillSelectors, intentDef, splitRoute } from "../../../../../packages/contracts/src/ext/assist";
import { MEMORY_NOTE_RE, type AnswerSource } from "../../../../../packages/contracts/src/ext/chat-turn";

/** What a source opens: the route (checked), the link (a memory note's hash added), what is outlined there and its words. */
export interface SourcePlan { route: string; href: string; selectors: string[]; label: string; note: string | null }

/** A record's own row or header on its page: the id it carries (data-entity-id), or a tagged record (data-entity). */
export const recordSelectors = (id: string): string[] => (ENTITY_RE.test(id) ? [`[data-entity-id="${id}"]`, `[data-entity="${id}"]`] : []);

/** A source checked again, or null when its route or intent does not validate here (it then has no chip). */
export function sourcePlan(s: AnswerSource, opts: { hosted?: boolean } = {}): SourcePlan | null {
  const r = checkRoute(s.route, opts);
  if (!r.ok) return null;
  let params: Record<string, string> = {};
  if (s.intent !== null) {
    const c = checkIntent(s.intent, s.params, []);
    const own = c.ok && c.def.scope === "global" && c.route ? checkRoute(c.route, opts) : null;
    if (!c.ok || !own?.ok || own.route !== r.route) return null;
    params = c.params;
  }
  const o = s.outline;
  const { path, query } = splitRoute(r.route);
  let selectors: string[] = [];
  let note: string | null = null;
  if (o?.kind === "anchor") {
    const a = Object.hasOwn(ASSIST_ANCHORS, o.anchor) ? ASSIST_ANCHORS[o.anchor]! : null;
    // Only the anchor the intent itself rings, never a control that changes data.
    if (a && !a.mutating && s.intent !== null && intentDef(s.intent)?.anchor === o.anchor) selectors = fillSelectors(a.selectors, params);
  } else if (o?.kind === "record") {
    if (r.ids.includes(o.id)) selectors = recordSelectors(o.id);
  } else if (o?.kind === "note") {
    if (path === "/app/memory" && MEMORY_NOTE_RE.test(o.path)) { note = o.path; selectors = [`[data-testid="memory-file"][data-path="${o.path}"]`]; }
  } else if (o?.kind === "report") {
    if (path === "/app/reports" && new URLSearchParams(query ?? "").get("metric") === o.metric) selectors = [`[data-testid="reports-chart"][data-metric="${o.metric}"]`];
  }
  return { route: r.route, href: note ? `${r.route}#${encodeURIComponent(note)}` : r.route, selectors, label: s.label.slice(0, 60), note };
}

/** The page a route opens, by its sidebar name ("Time Off"), for a note when what it outlines is not there. */
export function sourcePage(route: string): string {
  const p = splitRoute(route).path;
  return ASSIST_NAV.find((n) => n.href === p)?.label ?? ASSIST_NAV.filter((n) => n.href !== "/app" && p.startsWith(`${n.href}/`)).sort((a, b) => b.href.length - a.href.length)[0]?.label ?? "the page";
}
