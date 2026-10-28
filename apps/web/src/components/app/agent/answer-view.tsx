"use client";
// A chat answer on screen: the safe Markdown subset from parseAnswer as React nodes (never HTML from the model, never a
// link it wrote), unframed and full width. A list item that starts with a **bold label** naming its item has that label
// as the link to the item's source (Nitish, 2026-10-27), and no chip; any other line keeps one small gray chip at most,
// named for the thing it is about. Either opens its source (answer sources: its page in this tab, the thing ringed
// there) with a hover card that says what the step returned and where it goes. A citation with no page to open is no
// chip, and its line reads as plain text; a label with none stays plain bold. Prose and list items read at a line
// height of 1.5 with 0.75em between paragraphs and between items, in a column near 68 characters, and a group label
// (a bold line that heads a list) has a little more room above it. An answer that arrived while the person watched
// fades in over 150 ms; history never animates, and reduced motion turns the fade off (tokens.css).
import { Fragment, type ReactNode } from "react";
import { cn } from "@weft/ui";
import type { AnswerSource } from "../../../../../../packages/contracts/src/ext/chat-turn";
import { HOSTED } from "@/lib/hosted/flags";
import { useAssistAsk } from "../../assist/bridge";
import { sourcePlan } from "../../assist/source-core";
import { parseAnswer, type AnswerBlock, type AnswerSpan, type RecordNames } from "./answer";
import { CitationChip, SourceLabel } from "./turn";
import type { CiteInfo } from "./work-line";

type CiteOf = (id: string) => CiteInfo | null;
/** A source as the answer opens it: the source (checked again) and the link it opens. */
type Source = { source: AnswerSource; href: string };
/** `chips`: the citation spans drawn as chips; `labels`: the bold labels that are their item's source link. */
interface Ctx { citeOf?: CiteOf; chips: ReadonlyMap<AnswerSpan, Source>; labels: ReadonlyMap<AnswerSpan, Source>; open: (s: AnswerSource) => void }

/**
 * Each citation's source, by where it stands: the nth time the answer cites an id is that id's nth source
 * (answerSources counts the stored text the same way), checked again here (sourcePlan); one with none has no source.
 */
function sourcesOf(blocks: readonly AnswerBlock[], cites: readonly string[], sources: readonly AnswerSource[] | null | undefined, opts: { hosted?: boolean } = {}): Map<AnswerSpan, Source> {
  const by = new Map((sources ?? []).map((s) => [`${s.cite}:${s.nth}`, s]));
  const seen = new Map<string, number>();
  const out = new Map<AnswerSpan, Source>();
  for (const b of blocks) for (const spans of b.items) for (const s of spans) {
    if (s.t !== "cite") continue;
    const id = cites[s.n - 1];
    if (!id) continue;
    const nth = seen.get(id) ?? 0;
    seen.set(id, nth + 1);
    const source = by.get(`${id}:${nth}`);
    const plan = source ? sourcePlan(source, opts) : null;
    if (source && plan) out.set(s, { source, href: plan.href });
  }
  return out;
}

/** A list item's label: the bold words it starts with ("**Ruth Okoro's time off**: ..."), or null. */
function labelOf(spans: readonly AnswerSpan[]): AnswerSpan | null {
  const first = spans.find((s) => s.t !== "text" || s.s.trim());
  return first?.t === "b" ? first : null;
}

/**
 * What each line shows of its sources (Nitish, 2026-10-27). A line's source is its first citation that has one. A
 * list item that starts with a bold label is a labelled item: its label is the link to that source and it shows no
 * chip (a label with no source stays plain bold). Code built a labelled item's sources from its label and its whole
 * item (packages/agent sources.ts), so the first is the item's own wherever its citation sits, and one in a row with
 * the same target is kept. Any other line, a list item or a line of a paragraph, keeps that one chip and no other.
 */
export function lineSources(blocks: readonly AnswerBlock[], all: ReadonlyMap<AnswerSpan, Source>): { chips: Map<AnswerSpan, Source>; labels: Map<AnswerSpan, Source> } {
  const chips = new Map<AnswerSpan, Source>();
  const labels = new Map<AnswerSpan, Source>();
  for (const b of blocks) for (const spans of b.items) {
    const first = spans.find((s) => all.has(s));
    const label = b.kind === "ul" ? labelOf(spans) : null;
    if (!first) continue;
    if (label) labels.set(label, all.get(first)!);
    else chips.set(first, all.get(first)!);
  }
  return { chips, labels };
}

function Span({ s, x }: { s: AnswerSpan; x: Ctx }) {
  if (s.t === "b") {
    const label = x.labels.get(s);
    if (!label) return <strong className="font-semibold">{s.s}</strong>;
    return <SourceLabel text={s.s} source={label.source} href={label.href} info={x.citeOf ? x.citeOf(label.source.cite) : null} onOpen={() => x.open(label.source)} />;
  }
  if (s.t === "code") return <code className="rounded bg-gray-3 px-1 font-mono text-[12px]">{s.s}</code>;
  if (s.t === "cite") {
    const chip = x.chips.get(s);
    return chip ? <CitationChip source={chip.source} href={chip.href} info={x.citeOf ? x.citeOf(chip.source.cite) : null} onOpen={() => x.open(chip.source)} /> : null;
  }
  return <>{s.s}</>;
}

/**
 * A line's spans as nodes. A citation chip and the punctuation right after it ("... decision [chip].") stay together,
 * so a chip that wraps never leaves its full stop alone on the next line. A citation with no chip goes with the space
 * before it ("... is pending.").
 */
function Spans({ spans: all, x }: { spans: AnswerSpan[]; x: Ctx }) {
  const spans: AnswerSpan[] = [];
  for (const s of all) {
    const prev = spans.at(-1);
    if (s.t === "cite" && !x.chips.has(s)) { if (prev?.t === "text") spans[spans.length - 1] = { t: "text", s: prev.s.replace(/[ \t]+$/, "") }; continue; }
    spans.push(s);
  }
  const out: ReactNode[] = [];
  for (let k = 0; k < spans.length; k++) {
    const s = spans[k]!;
    const next = spans[k + 1];
    const punct = s.t === "cite" && next?.t === "text" ? /^[.,;:!?)]+/.exec(next.s)?.[0] : undefined;
    if (!punct || next?.t !== "text") { out.push(<Span key={k} s={s} x={x} />); continue; }
    out.push(<span key={k} className="whitespace-nowrap"><Span s={s} x={x} />{punct}</span>);
    const rest = next.s.slice(punct.length);
    if (rest) out.push(<Fragment key={`${k}r`}>{rest}</Fragment>);
    k++;
  }
  return <>{out}</>;
}

/**
 * `untrusted`: the answer of a run that read untrusted content (run.tainted). Its words were written after that read,
 * so the cursor assistant's screen map reads them as text people typed ([data-assist-untrusted]), never as the app's.
 * `sources`: where each citation goes (the trace's sources); a citation without one is no chip and no label link.
 * `citeOf` names a cited result from the run's steps for the hover card; `names` is what its results call its records
 * (recordNames), so an id in the prose reads as its record; `reading` is the Agent page's 15 px prose (the panel's is
 * 14 px); `animate` fades a fresh answer in. A source opened leaves its notes on `runId`'s turn.
 */
export function AnswerView({ text, runId, testId, untrusted = false, sources, citeOf, names, reading = false, animate = false }: { text: string; runId: string; testId?: string; untrusted?: boolean; sources?: readonly AnswerSource[] | null; citeOf?: CiteOf; names?: RecordNames; reading?: boolean; animate?: boolean }) {
  const { blocks, cites } = parseAnswer(text, names);
  const assist = useAssistAsk();
  const { chips, labels } = lineSources(blocks, sourcesOf(blocks, cites, sources, { hosted: HOSTED }));
  const x: Ctx = { citeOf, chips, labels, open: (s) => assist.openSource(s, runId) };
  return (
    <div data-testid={testId} data-assist-untrusted={untrusted ? "" : undefined}
      className={cn("flex flex-col gap-[0.75em] break-words text-gray-12 *:max-w-[68ch]", reading ? "text-[15px]" : "text-2", "leading-[1.5]", animate && "animate-fade-in")}>
      {blocks.map((b, i) => b.kind === "ul" ? (
        <ul key={i} className="flex list-disc flex-col gap-[0.75em] pl-5">
          {b.items.map((spans, j) => <li key={j}><Spans spans={spans} x={x} /></li>)}
        </ul>
      ) : (
        <p key={i} data-answer-head={b.head ? "" : undefined} className={cn("whitespace-pre-wrap", b.head && i > 0 && "mt-[0.5em]")}>{b.items.map((spans, j) => <Fragment key={j}><Spans spans={spans} x={x} /></Fragment>)}</p>
      ))}
    </div>
  );
}
