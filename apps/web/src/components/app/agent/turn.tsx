"use client";
// One chat turn's parts (UI revamp features 2 and 4), shared by the docked panel and the Agent page so the two never
// disagree: the person's question as a soft grey bubble (a small red-orange arrow inside when it was asked at the
// cursor), the one quiet work line that opens to the steps, up to four outline action buttons under the answer (the
// rest in More), Copy and Retry as quiet icons, a citation chip named for its source that opens it with its hover card
// (and a labelled item's bold label as the link to its source, with the same card), and the quiet note a turn ends on
// when it did not finish. Built from the shadcn-derived primitives in @weft/ui (MIT; NOTICE).
import Link from "next/link";
import { Fragment, useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { Check, Copy, Ellipsis, Mic, MousePointer2, RotateCcw } from "lucide-react";
import {
  Bubble, BubbleContent, Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, HoverCard, HoverCardContent, HoverCardTrigger,
  Marker, MarkerContent, MarkerIcon, Message, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger, TraceCollapsible, TraceCollapsibleContent,
  TraceCollapsibleTrigger, TraceDescription, TraceLine, TraceTitle,
} from "@weft/ui/components";
import { cn } from "@weft/ui";
import { staggerDelay } from "@weft/ui/motion";
import { CHAT_TURN_TID, TURN_ACTIONS_MAX, type AnswerSource } from "../../../../../../packages/contracts/src/ext/chat-turn";
import { CONVERSATION_COPY as C } from "../../assist/copy";
import type { CiteInfo } from "./work-line";

export const TURN_COPY = {
  copy: "Copy",
  copied: "Copied",
  retry: "Retry",
  more: "More",
  open: "Open",
  sourceAria: (label: string, where: string) => `Source: ${label}. ${where}`,
  /** A labelled item's label link: its own words first, so the name a person sees is the name they say. */
  labelAria: (text: string, where: string) => `${text}. ${where}`,
} as const;

/** A quiet hint on hover (and keyboard focus) for an icon or a control; the control keeps its own aria-label. */
export function Hint({ label, children, side = "top" }: { label: string; children: ReactNode; side?: "top" | "bottom" | "left" | "right" }) {
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent side={side} data-agent-panel-overlay="">{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

// ---- the question ----------------------------------------------------------------------------------------------

/**
 * The person's question: a heading (focus moves here for "Open in panel") in a muted bubble at the end of the
 * row, with "You asked:" for a screen reader, the mic when it was spoken, and, when it was asked at the cursor, the
 * agent's red-orange arrow whose label names the page (`pointer`, "Asked at the pointer on Home", in place of the
 * old line under the bubble). `reading`: the Agent page's larger type. `line`: the answer card at the cursor's copy of
 * the bubble, one line cut with an ellipsis (the whole question in its title), and no heading (the panel's own turn
 * keeps the one focus moves to).
 */
export function QuestionBubble({ text, spoken = false, pointer = null, reading = false, testId, line = false }: { text: string; spoken?: boolean; pointer?: string | null; reading?: boolean; testId?: string; line?: boolean }) {
  if (line) {
    return (
      <Message align="end">
        <Bubble variant="muted" align="end" className="max-w-[85%]">
          <BubbleContent asChild className="rounded-[16px_16px_6px_16px] text-2 leading-[22px]">
            <p title={text} className="flex items-center gap-1.5">
              <span className="sr-only">{C.youAsked("")}</span>
              {spoken ? <Mic className="size-3.5 shrink-0 text-gray-10" role="img" aria-label={C.spokenQuestion} /> : null}
              <span className="min-w-0 truncate" data-testid={testId}>{text}</span>
            </p>
          </BubbleContent>
        </Bubble>
      </Message>
    );
  }
  return (
    <Message align="end">
      <Bubble variant="muted" align="end" className="max-w-[85%]">
        <BubbleContent asChild className={cn("rounded-[16px_16px_6px_16px]", reading && "px-3.5 py-2.5")}>
          <h3 data-turn-heading="" tabIndex={-1} className={cn("flex items-start gap-1.5 font-normal break-words whitespace-pre-wrap outline-none focus-visible:ring-2 focus-visible:ring-[var(--blue-9)]", reading ? "text-[15px] leading-6" : "text-2 leading-[22px]")}>
            <span className="sr-only">{C.youAsked("")}</span>
            {pointer ? (
              <Hint label={pointer}>
                <span data-testid={CHAT_TURN_TID.askedAtPointer} data-label={pointer} aria-hidden className={cn("inline-flex shrink-0 text-agent", reading ? "mt-1" : "mt-[3px]")}>
                  <MousePointer2 className="size-3.5" strokeWidth={2} fill="currentColor" fillOpacity={0.12} aria-hidden />
                </span>
              </Hint>
            ) : null}
            {spoken ? <Mic className={cn("size-3.5 shrink-0 text-gray-10", reading ? "mt-1" : "mt-[3px]")} role="img" aria-label={C.spokenQuestion} /> : null}
            <span className="min-w-0" data-testid={testId}>{text}</span>
            {/* Read after the question: "You asked: ..., asked at the pointer on Inbox". */}
            {pointer ? <span className="sr-only">{`, ${pointer.charAt(0).toLowerCase()}${pointer.slice(1)}`}</span> : null}
          </h3>
        </BubbleContent>
      </Bubble>
    </Message>
  );
}

// ---- the work line ---------------------------------------------------------------------------------------------

/**
 * The turn's one quiet work line, closed by default (the person's click wins and stays for the turn): the settled
 * summary, or the live step with its shimmer and timer. It opens to the steps with a height animation. `statusTestId`
 * marks the latest turn's line as the conversation's status (TID.agentStatus) with the run's status beside it. A
 * settled line wraps in a narrow panel rather than cutting its counts off; the live step stays one line.
 */
export function WorkLine({ title, timer, running, error, status, statusTestId, children }: {
  title: string; timer?: string | null; running: boolean; error: boolean; status: string; statusTestId?: string; children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <TraceCollapsible open={open} onOpenChange={setOpen} data-tour="agent-tool-lines" data-open={open ? "" : undefined}>
      <TraceCollapsibleTrigger data-testid={CHAT_TURN_TID.workLine} data-status={status}>
        <TraceLine status={running ? "running" : error ? "error" : undefined}>
          <TraceTitle data-testid={statusTestId} data-status={statusTestId ? status : undefined} className={running ? undefined : "whitespace-normal"}>{running ? `${title}…` : settledTitle(title)}</TraceTitle>
          {timer ? <TraceDescription>{timer}</TraceDescription> : null}
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent data-testid={CHAT_TURN_TID.workSteps}>{children}</TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

/** A settled title's parts ("Worked for 4s", "read 1 record") each kept on one line, so a wrap falls between them. */
function settledTitle(title: string): ReactNode {
  const parts = title.split(" · ");
  if (parts.length < 2) return title;
  return parts.map((p, i) => <Fragment key={i}>{i ? " · " : null}<span className="whitespace-nowrap">{p}</span></Fragment>);
}

// ---- the action buttons ----------------------------------------------------------------------------------------

export interface TurnAction {
  key: string;
  label: string;
  onClick: () => void;
  icon?: ReactNode;
  disabled?: boolean;
  testId?: string;
  attrs?: Record<string, string>;
}

/**
 * Up to four outline buttons under the answer, in priority order; any more wait in a More menu. When `animate` (an
 * answer that arrived while the person watched; history never animates) they fade and rise 4 px over 200 ms, 40 ms
 * apart. They are clickable from the first frame; reduced motion turns the motion off (tokens.css).
 */
export function TurnActions({ actions, animate = false, label }: { actions: readonly TurnAction[]; animate?: boolean; label?: string }) {
  if (!actions.length) return null;
  const shown = actions.slice(0, TURN_ACTIONS_MAX);
  const rest = actions.slice(TURN_ACTIONS_MAX);
  const motion = (i: number) => (animate ? { className: "animate-rise-in", style: { animationDelay: staggerDelay(i) } } : { className: "", style: undefined });
  return (
    <div data-testid={CHAT_TURN_TID.actions} role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {shown.map((a, i) => {
        const m = motion(i);
        return (
          <Button key={a.key} type="button" variant="secondary" size="sm" disabled={a.disabled} onClick={a.onClick} data-testid={a.testId} {...a.attrs}
            className={cn("max-w-full", m.className)} style={m.style}>
            {a.icon}<span className="truncate">{a.label}</span>
          </Button>
        );
      })}
      {rest.length ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="secondary" size="sm" data-testid={CHAT_TURN_TID.actionsMore} aria-label={TURN_COPY.more} className={motion(shown.length).className} style={motion(shown.length).style}>
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          {/* Portaled outside the panel: marked as the panel's, so agent mode leaves its clicks alone. */}
          <DropdownMenuContent align="start" data-agent-panel-overlay="">
            {rest.map((a) => <DropdownMenuItem key={a.key} disabled={a.disabled} onSelect={() => a.onClick()} data-testid={a.testId} {...a.attrs}>{a.icon}{a.label}</DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}

// ---- Copy and Retry --------------------------------------------------------------------------------------------

/** Writes text to the clipboard; false when the browser refused. */
export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

/**
 * The answer's quiet actions, Copy and Retry only (no thumbs). Copy shows a check for two seconds. `quiet`: an older
 * turn, whose icons show on hover or focus (always on a touch screen); the latest turn always shows them.
 */
export function AnswerFooter({ text, onRetry, quiet = false }: { text: string; onRetry: (() => void) | null; quiet?: boolean }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const copy = async () => {
    if (!(await copyText(text))) return;
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 2_000);
  };
  return (
    <div data-slot="message-footer" className={cn("relative -ml-1.5 flex items-center gap-0.5 transition-opacity duration-(--dur-swap)", quiet && "opacity-0 group-hover/turn:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100")}>
      <Hint label={copied ? TURN_COPY.copied : TURN_COPY.copy}>
        <Button type="button" variant="ghost" size="icon-sm" data-testid={CHAT_TURN_TID.copy} aria-label={copied ? TURN_COPY.copied : TURN_COPY.copy} onClick={() => void copy()} className="size-7 text-gray-10 [&_svg]:size-3.5">
          {copied ? <Check /> : <Copy />}
        </Button>
      </Hint>
      {onRetry ? (
        <Hint label={TURN_COPY.retry}>
          <Button type="button" variant="ghost" size="icon-sm" data-testid={CHAT_TURN_TID.retry} aria-label={TURN_COPY.retry} onClick={onRetry} className="size-7 text-gray-10 [&_svg]:size-3.5">
            <RotateCcw />
          </Button>
        </Hint>
      ) : null}
      <span role="status" aria-live="polite" className="sr-only">{copied ? TURN_COPY.copied : ""}</span>
    </div>
  );
}

// ---- citation chips and label links ----------------------------------------------------------------------------

/** The test id of a labelled item's bold label once it is the link to the item's source. */
export const ANSWER_LABEL_TID = "agent-answer-label";

/** A press opens the source in this tab (`onOpen`); a new tab or window from the link keeps the browser's own way. */
const openOnPress = (onOpen: () => void) => (e: React.MouseEvent<HTMLAnchorElement>) => {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  onOpen();
};

/**
 * The card a source's link opens on hover or keyboard focus, a chip's or a label's alike: the record's kind and up to
 * 150 characters of what the step returned, where the link goes, and Open, which goes there as well. `children` is the
 * link, given the press that opens the source. The press closes the card, and it stays closed until the person comes
 * back to the link (the pointer onto it, or focus), so a card opened by keyboard focus or left under the pointer never
 * stays over the page they went to.
 */
function SourceCard({ source, href, info, onOpen, children }: { source: AnswerSource; href: string; info: CiteInfo | null; onOpen: () => void; children: (press: (e: React.MouseEvent<HTMLAnchorElement>) => void) => ReactElement }) {
  const [shown, setShown] = useState(false);
  const went = useRef(false);
  const press = openOnPress(() => { went.current = true; setShown(false); onOpen(); });
  const back = () => { went.current = false; };
  return (
    <HoverCard open={shown} onOpenChange={(open) => { if (!open || !went.current) setShown(open); }}>
      <HoverCardTrigger asChild onPointerEnter={back} onFocus={back}>{children(press)}</HoverCardTrigger>
      <HoverCardContent data-testid={CHAT_TURN_TID.citeCard} data-agent-panel-overlay="" className="flex w-64 flex-col gap-1">
        {info ? <span className="text-0 font-medium tracking-wide text-gray-10 uppercase">{info.kind}</span> : null}
        {info ? <span className="text-[13px] leading-5 break-words text-gray-12">{info.detail}</span> : null}
        <span data-testid={CHAT_TURN_TID.citeWhere} className="text-1 text-gray-10">{source.where}</span>
        <Link href={href} onClick={press} className="mt-1 w-fit text-1 font-medium text-gray-11 underline underline-offset-3 hover:text-foreground">{TURN_COPY.open}</Link>
      </HoverCardContent>
    </HoverCard>
  );
}

/**
 * A cited result as a small gray chip in the answer, named for the thing its line is about (answer sources, Nitish
 * 2026-10-27: "Ruth Okoro's time off", "8 approvals"). Pressed, it opens that thing's own page in this tab with the
 * thing ringed (`onOpen`, the bridge's openSource); its link is that page too. Its hover card says where it goes. A
 * line keeps one chip at most, and a labelled item none (its label is the link: SourceLabel).
 */
export function CitationChip({ source, href, info, onOpen }: { source: AnswerSource; href: string; info: CiteInfo | null; onOpen: () => void }) {
  return (
    <SourceCard source={source} href={href} info={info} onOpen={onOpen}>
      {(press) => <Link href={href} onClick={press} data-testid="agent-answer-cite" data-cite={source.cite} data-route={source.route} aria-label={TURN_COPY.sourceAria(source.label, source.where)}
        className="mr-px ml-0.5 inline-flex h-5 max-w-[14rem] -translate-y-px items-center rounded-md bg-gray-a3 px-1.5 align-middle text-1 leading-none font-medium text-gray-11 no-underline transition-colors duration-150 outline-none hover:bg-gray-a4 hover:text-foreground focus-visible:ring-2 focus-visible:ring-[var(--blue-9)]">
        <span className="truncate">{source.label}</span>
      </Link>}
    </SourceCard>
  );
}

/**
 * A labelled item's **bold label** as the link to the item's source (Nitish, 2026-10-27): it goes where the item's
 * chip would (this tab, the panel left open, the thing ringed) with the same hover card, and the item shows no chip.
 * It reads as the bold text it is, with a quiet underline on hover and the focus ring from the keyboard; a screen
 * reader hears the label, then where it goes. A label whose item has no source with a page stays plain bold.
 */
export function SourceLabel({ text, source, href, info, onOpen }: { text: string; source: AnswerSource; href: string; info: CiteInfo | null; onOpen: () => void }) {
  return (
    <SourceCard source={source} href={href} info={info} onOpen={onOpen}>
      {(press) => <Link href={href} onClick={press} data-testid={ANSWER_LABEL_TID} data-cite={source.cite} data-route={source.route} aria-label={TURN_COPY.labelAria(text, source.where)}
        className="-mx-0.5 rounded-sm px-0.5 text-inherit no-underline decoration-gray-8 underline-offset-[3px] outline-none hover:underline focus-visible:ring-2 focus-visible:ring-[var(--blue-9)]">
        <strong className="font-semibold">{text}</strong>
      </Link>}
    </SourceCard>
  );
}

// ---- the end of a turn that did not finish -----------------------------------------------------------------------

/**
 * A quiet note in the answer's place: "Something went wrong. Try again." with Retry (an error state in its words and
 * icon, never a red box), or "Stopped. Nothing else changes." The run's own reason stays in the work line's steps.
 */
export function TurnNote({ kind, text, onRetry, testId, retryTestId, icon, title }: { kind: "error" | "note"; text: string; onRetry?: (() => void) | null; testId?: string; retryTestId?: string; icon?: ReactNode; title?: string }) {
  return (
    <Marker role={kind === "error" ? "alert" : "status"} data-testid={testId} className={kind === "error" ? "text-red-11" : undefined}>
      {icon ? <MarkerIcon>{icon}</MarkerIcon> : null}
      <MarkerContent title={title}>{text}</MarkerContent>
      {onRetry ? (
        <Button type="button" variant="ghost" size="xs" data-testid={retryTestId} onClick={onRetry} className="text-gray-12">
          <RotateCcw className="size-3" />{TURN_COPY.retry}
        </Button>
      ) : null}
    </Marker>
  );
}
