"use client";
// A chat answer on screen: the safe Markdown subset from parseAnswer as React nodes (never HTML from the model, never a
// link it wrote), unframed and full width, with each cited result as a small gray chip named for the thing its line is
// about that opens it (answer sources: its page in this tab, the thing ringed there; its hover card says what the step
// returned and where the chip goes). A citation with no page to open is no chip, and its line reads as plain text. An
// answer that arrived while the person watched fades in over 150 ms; history never animates, and reduced motion turns
// the fade off (tokens.css).
import { Fragment, type ReactNode } from "react";
import { cn } from "@weft/ui";
import type { AnswerSource } from "../../../../../../packages/contracts/src/ext/chat-turn";
import { HOSTED } from "@/lib/hosted/flags";
import { useAssistAsk } from "../../assist/bridge";
import { sourcePlan } from "../../assist/source-core";
import { parseAnswer, type AnswerBlock, type AnswerSpan, type RecordNames } from "./answer";
import { CitationChip } from "./turn";
import type { CiteInfo } from "./work-line";

type CiteOf = (id: string) => CiteInfo | null;
/** A citation span's chip: its source (checked again) and the link it opens. */
type Chips = ReadonlyMap<AnswerSpan, { source: AnswerSource; href: string }>;
interface Ctx { cites: string[]; citeOf?: CiteOf; chips: Chips; open: (s: AnswerSource) => void }

/**
 * Each citation's source, by where it stands: the nth time the answer cites an id is that id's nth source
 * (answerSources counts the stored text the same way), checked again here (sourcePlan); one with none has no chip.
 */
function chipsOf(blocks: readonly AnswerBlock[], cites: readonly string[], sources: readonly AnswerSource[] | null | undefined, opts: { hosted?: boolean } = {}): Map<AnswerSpan, { source: AnswerSource; href: string }> {
  const by = new Map((sources ?? []).map((s) => [`${s.cite}:${s.nth}`, s]));
  const seen = new Map<string, number>();
  const out = new Map<AnswerSpan, { source: AnswerSource; href: string }>();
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

function Span({ s, x }: { s: AnswerSpan; x: Ctx }) {
  if (s.t === "b") return <strong className="font-semibold">{s.s}</strong>;
  if (s.t === "code") return <code className="rounded bg-gray-3 px-1 font-mono text-[12px]">{s.s}</code>;
  if (s.t === "cite") {
    const chip = x.chips.get(s);
    const id = x.cites[s.n - 1];
    return chip ? <CitationChip source={chip.source} href={chip.href} info={id && x.citeOf ? x.citeOf(id) : null} onOpen={() => x.open(chip.source)} /> : null;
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
 * `sources`: where each citation chip goes (the trace's sources); a citation without one is no chip. `citeOf` names
 * a cited result from the run's steps for the chip's hover card; `names` is what its results call its records
 * (recordNames), so an id in the prose reads as its record; `reading` is the Agent page's 15 px prose, about 68
 * characters a line; `animate` fades a fresh answer in. A chip pressed leaves its notes on `runId`'s turn.
 */
export function AnswerView({ text, runId, testId, untrusted = false, sources, citeOf, names, reading = false, animate = false }: { text: string; runId: string; testId?: string; untrusted?: boolean; sources?: readonly AnswerSource[] | null; citeOf?: CiteOf; names?: RecordNames; reading?: boolean; animate?: boolean }) {
  const { blocks, cites } = parseAnswer(text, names);
  const assist = useAssistAsk();
  const x: Ctx = { cites, citeOf, chips: chipsOf(blocks, cites, sources, { hosted: HOSTED }), open: (s) => assist.openSource(s, runId) };
  return (
    <div data-testid={testId} data-assist-untrusted={untrusted ? "" : undefined}
      className={cn("flex flex-col gap-2 break-words text-gray-12", reading ? "text-[15px] leading-6 *:max-w-[68ch]" : "text-2 leading-[22px]", animate && "animate-fade-in")}>
      {blocks.map((b, i) => b.kind === "ul" ? (
        <ul key={i} className="flex list-disc flex-col gap-0.5 pl-5">
          {b.items.map((spans, j) => <li key={j}><Spans spans={spans} x={x} /></li>)}
        </ul>
      ) : (
        <p key={i} className="whitespace-pre-wrap">{b.items.map((spans, j) => <Fragment key={j}><Spans spans={spans} x={x} /></Fragment>)}</p>
      ))}
    </div>
  );
}
