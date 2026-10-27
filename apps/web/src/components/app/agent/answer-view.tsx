"use client";
// A chat answer on screen: the safe Markdown subset from parseAnswer as React nodes (never HTML from the model, never a
// link it wrote), unframed and full width, with each cited result as a small named chip (its hover card says what the
// step returned) that opens the run's trace. An answer that arrived while the person watched fades in over 150 ms;
// history never animates, and reduced motion turns the fade off (tokens.css).
import { Fragment, type ReactNode } from "react";
import { cn } from "@weft/ui";
import { parseAnswer, type AnswerSpan } from "./answer";
import { CitationChip } from "./turn";
import type { CiteInfo } from "./work-line";

type CiteOf = (id: string) => CiteInfo | null;

function Span({ s, runId, cites, citeOf }: { s: AnswerSpan; runId: string; cites: string[]; citeOf?: CiteOf }) {
  if (s.t === "b") return <strong className="font-semibold">{s.s}</strong>;
  if (s.t === "code") return <code className="rounded bg-gray-3 px-1 font-mono text-[12px]">{s.s}</code>;
  if (s.t === "cite") {
    const id = cites[s.n - 1];
    return <CitationChip n={s.n} id={id} href={`/app/runs/${runId}${id ? `#${id}` : ""}`} info={id && citeOf ? citeOf(id) : null} />;
  }
  return <>{s.s}</>;
}

/**
 * A line's spans as nodes. A citation chip and the punctuation right after it ("... decision [chip].") stay together,
 * so a chip that wraps never leaves its full stop alone on the next line.
 */
function Spans({ spans, runId, cites, citeOf }: { spans: AnswerSpan[]; runId: string; cites: string[]; citeOf?: CiteOf }) {
  const out: ReactNode[] = [];
  for (let k = 0; k < spans.length; k++) {
    const s = spans[k]!;
    const next = spans[k + 1];
    const punct = s.t === "cite" && next?.t === "text" ? /^[.,;:!?)]+/.exec(next.s)?.[0] : undefined;
    if (!punct || next?.t !== "text") { out.push(<Span key={k} s={s} runId={runId} cites={cites} citeOf={citeOf} />); continue; }
    out.push(<span key={k} className="whitespace-nowrap"><Span s={s} runId={runId} cites={cites} citeOf={citeOf} />{punct}</span>);
    const rest = next.s.slice(punct.length);
    if (rest) out.push(<Fragment key={`${k}r`}>{rest}</Fragment>);
    k++;
  }
  return <>{out}</>;
}

/**
 * `untrusted`: the answer of a run that read untrusted content (run.tainted). Its words were written after that read,
 * so the cursor assistant's screen map reads them as text people typed ([data-assist-untrusted]), never as the app's.
 * `citeOf` names a cited result from the run's steps; `reading` is the Agent page's 15 px prose, about 68 characters
 * a line; `animate` fades a fresh answer in.
 */
export function AnswerView({ text, runId, testId, untrusted = false, citeOf, reading = false, animate = false }: { text: string; runId: string; testId?: string; untrusted?: boolean; citeOf?: CiteOf; reading?: boolean; animate?: boolean }) {
  const { blocks, cites } = parseAnswer(text);
  return (
    <div data-testid={testId} data-assist-untrusted={untrusted ? "" : undefined}
      className={cn("flex flex-col gap-2 break-words text-gray-12", reading ? "text-[15px] leading-6 *:max-w-[68ch]" : "text-2 leading-[22px]", animate && "animate-fade-in")}>
      {blocks.map((b, i) => b.kind === "ul" ? (
        <ul key={i} className="flex list-disc flex-col gap-0.5 pl-5">
          {b.items.map((spans, j) => <li key={j}><Spans spans={spans} runId={runId} cites={cites} citeOf={citeOf} /></li>)}
        </ul>
      ) : (
        <p key={i} className="whitespace-pre-wrap">{b.items.map((spans, j) => <Fragment key={j}><Spans spans={spans} runId={runId} cites={cites} citeOf={citeOf} /></Fragment>)}</p>
      ))}
    </div>
  );
}
