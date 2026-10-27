// What a proposal card says in plain words (UI revamp feature 5), shared by the Inbox card and the panel's approval
// card. Every card shows a plain risk level (Low, Medium or High, mapped from the risk tier) and plain chips only when
// they matter: it moves money, it can't be undone, it sends to people. The tier code, the command, the run link and
// the audit number are internal details behind the card's Details toggle. The changes table keeps shorter labels, and
// evidence that is a web page reads as its source's title, not its raw URL. Pure; every value comes from the
// proposal's stored fields, never model text.
import { formatCents, type RiskClass } from "@weft/contracts";

export type RiskLevel = "low" | "medium" | "high";

/**
 * The five tiers on three plain levels. Reads and drafts are Low; an internal write and a message or a call to an
 * outside system are Medium (a message that can't be unsent also gets the "Can't be undone" chip); an external or
 * irreversible change (moving money, a filing) is High, the one level that keeps its colour.
 */
export const RISK_LEVEL: Record<RiskClass, RiskLevel> = { R0: "low", R1: "low", R2: "medium", R3: "medium", R4: "high" };
export const RISK_LEVEL_WORD: Record<RiskLevel, string> = { low: "Low risk", medium: "Medium risk", high: "High risk" };
/** The tier's own words, for the Details toggle. */
export const RISK_TIER_WORDS: Record<RiskClass, string> = { R0: "read", R1: "draft", R2: "internal write", R3: "messages or outside systems", R4: "external or irreversible" };

const isTier = (r: unknown): r is RiskClass => typeof r === "string" && Object.hasOwn(RISK_LEVEL, r);

/** The plain level for a tier code, or null when the card carries no known tier. */
export function riskLevel(risk: string | null | undefined): RiskLevel | null {
  return isTier(risk) ? RISK_LEVEL[risk] : null;
}

/**
 * The plain level a card shows. Every card shows one (feature 5): a suggestion is stored with no tier, and since it
 * changes nothing until someone starts it, it reads Low. Any other card with no known tier shows none.
 */
export function cardRiskLevel(risk: string | null | undefined, kind?: string | null): RiskLevel | null {
  return riskLevel(risk) ?? (kind === "suggestion" ? "low" : null);
}

/** "R4, external or irreversible": the tier as the Details toggle shows it. */
export function riskTierLine(risk: string | null | undefined): string | null {
  return isTier(risk) ? `${risk}, ${RISK_TIER_WORDS[risk]}` : null;
}

/** "$1,500" for whole dollars, "$1,614.75" otherwise. */
export function moneyWords(cents: number): string {
  const s = formatCents(cents);
  return s.endsWith(".00") ? s.slice(0, -3) : s;
}

export interface ChipFacts {
  kind?: string;
  moneyCents: number | null;
  /** Unknown (the chat card without its proposal row) shows no chip. */
  reversible?: boolean | null;
  args?: unknown;
  content?: { label: string; text: string }[];
}

const ADDRESS_LIST = /^(?:to|recipients?)$/i;

/**
 * Who a change sends to, when the stored change says it: the recipients it emails ("Sends to 2 people", or the one
 * address), or the channel it posts in ("Posts to #general"). Null when it sends nothing or the card cannot tell.
 */
export function sendsTo(f: Pick<ChipFacts, "args" | "content">): string | null {
  const args = f.args && typeof f.args === "object" ? (f.args as Record<string, unknown>) : {};
  let to: string[] = [];
  if (Array.isArray(args.recipients)) to = args.recipients.filter((x): x is string => typeof x === "string" && x.trim() !== "");
  if (!to.length) {
    const block = f.content?.find((c) => ADDRESS_LIST.test(c.label.trim()));
    if (block) to = block.text.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
  }
  const unique = [...new Set(to.map((x) => x.toLowerCase()))];
  if (unique.length === 1) return `Sends to ${to[0]!.trim()}`;
  if (unique.length > 1) return `Sends to ${unique.length} people`;
  if (typeof args.channel === "string" && /^#[\w-]{1,40}$/.test(args.channel)) return `Posts to ${args.channel}`;
  return null;
}

/**
 * The card's plain chips, only when notable, most consequential first. A suggestion changes nothing until someone
 * starts it, so it has none.
 */
export function proposalChips(f: ChipFacts): string[] {
  if (f.kind === "suggestion") return [];
  const out: string[] = [];
  if (f.moneyCents && f.moneyCents > 0) out.push(`Moves money ${moneyWords(f.moneyCents)}`);
  if (f.reversible === false) out.push("Can't be undone");
  const reach = sendsTo(f);
  if (reach) out.push(reach);
  return out;
}

/** A parenthetical this long is detail, not the field's name ("Bonus (supplemental wages, federal flat 22 percent)"). */
const LONG_ASIDE = /\s*\(([^()]{14,})\)/g;

/**
 * A changes-table label, shorter: a long parenthetical aside goes (the full label stays as the cell's title). Labels
 * are expected after humanLine, so ids are already gone.
 */
export function shortLabel(label: string): { label: string; full: string | null } {
  const t = label.trim();
  const short = t.replace(LONG_ASIDE, "").replace(/\s{2,}/g, " ").trim();
  return short && short !== t ? { label: short, full: t } : { label: t, full: null };
}

// ---------- evidence ----------

const CA_CODES: Record<string, string> = { GOV: "Gov.", LAB: "Lab.", UIC: "Unemp. Ins.", RTC: "Rev. & Tax.", CIV: "Civ.", BPC: "Bus. & Prof.", HSC: "Health & Saf." };
const NY_LAWS: Record<string, string> = { LAB: "Lab.", TAX: "Tax", EXC: "Exec." };
/** Agency sites by host (without www.), named as a person would name them. */
const SITES: Record<string, string> = {
  "irs.gov": "IRS", "edd.ca.gov": "California EDD", "dir.ca.gov": "California DIR", "leginfo.legislature.ca.gov": "California Legislature",
  "twc.texas.gov": "Texas Workforce Commission", "tax.ny.gov": "New York Tax Department", "ny.gov": "New York State", "nyc.gov": "New York City",
  "nysenate.gov": "New York Senate", "cdle.colorado.gov": "Colorado Labor and Employment", "tax.colorado.gov": "Colorado Department of Revenue",
  "ilga.gov": "Illinois General Assembly", "ecfr.gov": "eCFR", "dol.gov": "U.S. Department of Labor", "ssa.gov": "Social Security Administration",
};
const ACRONYMS: Record<string, string> = { faq: "FAQ", faqs: "FAQs", irs: "IRS", fte: "FTE", ui: "UI", sui: "SUI" };
/** Path segments that name nothing ("/en/", "/infos", "/faces/"). */
const EMPTY_SEGMENT = /^(?:en|es|index|default|home|infos?|faces|site|current|pages?)$/i;

/** The last path segment as words ("due_dates_and_delinquency_dates" is "Due dates and delinquency dates"), or null. */
function pageWords(pathname: string): string | null {
  const segs = pathname.split("/").map((s) => { try { return decodeURIComponent(s); } catch { return s; } }).map((s) => s.replace(/\.(?:html?|page|aspx?|php|xhtml|pdf)$/i, "")).filter((s) => s && !EMPTY_SEGMENT.test(s));
  const last = segs[segs.length - 1];
  // A code-like name ("nys45i", "077500050K2-109") says nothing to a reader.
  if (!last || !/[a-z]{3,}[-_ ][a-z]/i.test(last)) return null;
  const words = last.split(/[-_ ]+/).filter(Boolean).map((w) => ACRONYMS[w.toLowerCase()] ?? w.toLowerCase());
  const text = words.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * A readable title for a source URL: a statute or regulation by its citation ("Cal. Gov. Code §12950.1",
 * "29 CFR §2590.701-6"), an IRS publication or form by its name, else the agency's name and the page's own words.
 * Null for anything that is not an http(s) URL.
 */
export function sourceTitle(ref: string): string | null {
  let u: URL;
  try { u = new URL(ref.trim()); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  if (host === "leginfo.legislature.ca.gov") {
    const code = u.searchParams.get("lawCode"); const sec = u.searchParams.get("sectionNum");
    if (code && sec) return `Cal. ${CA_CODES[code.toUpperCase()] ?? code.toUpperCase()} Code §${sec}`;
  }
  let m = host === "nysenate.gov" ? /^\/legislation\/laws\/([A-Z]{2,5})\/([\w.-]+)/i.exec(u.pathname) : null;
  if (m) return `N.Y. ${NY_LAWS[m[1]!.toUpperCase()] ?? m[1]!.toUpperCase()} Law §${m[2]!.toUpperCase()}`;
  m = host === "ecfr.gov" ? /\/title-(\d+)\/section-([\w.-]+)/i.exec(u.pathname) : null;
  if (m) return `${m[1]} CFR §${m[2]}`;
  if (host === "irs.gov") {
    m = /\/publications\/p(\d+[a-z]?)\b/i.exec(u.pathname);
    if (m) return `IRS Publication ${m[1]!.toUpperCase()}`;
    m = /\/about-form-([\w-]+)/i.exec(u.pathname);
    if (m) return `IRS Form ${m[1]!.toUpperCase()}`;
  }
  const site = SITES[host] ?? host;
  const page = pageWords(u.pathname);
  return page ? `${site}: ${page}` : site;
}

export interface EvidenceItem {
  title: string;
  /** An app page (a record) or a web page; null when the ref opens nothing. */
  href: string | null;
  /** A web page outside the app (opens in a new tab). */
  external: boolean;
  /** The raw ref, for the title tooltip. */
  ref: string;
}

/**
 * A proposal's evidence as a reader sees it, each source once: a web page by its readable title, a record by its
 * label and the page it opens (`hrefOf`, refs.ts), anything else by its label.
 */
export function evidenceItems(evidence: { label: string; ref: string }[], hrefOf: (ref: string) => string | null, words: (text: string) => string = (t) => t): EvidenceItem[] {
  const seen = new Set<string>();
  const out: EvidenceItem[] = [];
  for (const e of evidence) {
    const ref = e.ref.trim();
    const key = `${e.label.trim()}\u0000${ref}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const web = sourceTitle(ref);
    if (web) { out.push({ title: web, href: ref, external: true, ref }); continue; }
    const href = ref ? hrefOf(ref) : null;
    const label = e.label.trim();
    if (href) { out.push({ title: label || ref, href, external: false, ref }); continue; }
    // A plain ref worth reading ("Not reversible", a form name) shows after its label; an id never does.
    const extra = ref && !label.includes(ref) && !/^not reversible/i.test(label) && !/^[a-z]{2,5}_\w*\d/.test(ref) ? ` ${words(ref)}` : "";
    out.push({ title: `${words(label) || label}${extra}`.trim(), href: null, external: false, ref });
  }
  // Records that open nothing and read the same ("Assignment" ten times) are one chip with a count.
  const counts = new Map<string, number>();
  for (const e of out) if (!e.href) counts.set(e.title, (counts.get(e.title) ?? 0) + 1);
  const shown = new Set<string>();
  return out.flatMap((e) => {
    const n = e.href ? 1 : counts.get(e.title) ?? 1;
    if (n === 1) return [e];
    if (shown.has(e.title)) return [];
    shown.add(e.title);
    return [{ ...e, title: `${e.title} ×${n}`, ref: out.filter((x) => !x.href && x.title === e.title).map((x) => x.ref).join(", ") }];
  });
}
