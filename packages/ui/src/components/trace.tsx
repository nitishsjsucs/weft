"use client";
// Trace: adapted from shadcn/ui (radix-nova, MIT, Copyright (c) 2023 shadcn; see NOTICE), restyled to Weft's tokens.
// One quiet line per agent step, and the collapsible "work line" that opens to the steps. A TraceLine's status is
// running, error or pending (unset means done); a running line's title shimmers (tokens.css, off under reduced motion).
// Status always shows in the title's words too, never in colour alone.
import { ChevronRight } from "lucide-react";
import type { ComponentProps } from "react";
import { cn } from "../cn";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./collapsible";

export type TraceStatus = "running" | "error" | "pending";

export function Trace({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="trace"
      className={cn(
        "flex w-full min-w-0 flex-col gap-1.5",
        // a link, button or dialog trigger wrapping a line keeps the line's shape and gets the focus ring
        "*:has-[>[data-slot=trace-line]]:flex *:has-[>[data-slot=trace-line]]:w-fit *:has-[>[data-slot=trace-line]]:max-w-full *:has-[>[data-slot=trace-line]]:min-w-0 *:has-[>[data-slot=trace-line]]:rounded-md *:has-[>[data-slot=trace-line]]:text-left *:has-[>[data-slot=trace-line]]:outline-none *:has-[>[data-slot=trace-line]]:focus-visible:ring-2 *:has-[>[data-slot=trace-line]]:focus-visible:ring-[var(--blue-9)]",
        className,
      )}
      {...props}
    />
  );
}

export function TraceLine({ className, status, ...props }: ComponentProps<"span"> & { status?: TraceStatus }) {
  return (
    <span
      data-slot="trace-line"
      data-status={status}
      className={cn(
        "flex w-fit max-w-full min-w-0 items-center gap-1.5 text-[13px] leading-5 text-gray-11 transition-colors duration-150",
        "in-[a,button]:cursor-pointer in-[a:hover,button:hover]:text-foreground",
        "data-[status=error]:text-red-11 data-[status=error]:in-[a:hover,button:hover]:text-red-11 data-[status=pending]:opacity-60",
        className,
      )}
      {...props}
    />
  );
}

/** Decorative. Before the title it names the action; after it, it acts as an indicator. */
export function TraceIcon({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      data-slot="trace-icon"
      aria-hidden="true"
      className={cn(
        "flex size-4 shrink-0 items-center justify-center [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-3.5 [[data-slot=trace-title]~&]:-ml-0.5",
        className,
      )}
      {...props}
    />
  );
}

/** One sentence; it truncates. Present tense while running, past tense when done. */
export function TraceTitle({ className, ...props }: ComponentProps<"span">) {
  return <span data-slot="trace-title" className={cn("min-w-0 truncate", className)} {...props} />;
}

/** Muted detail after the title (a timer, a count); it never truncates. */
export function TraceDescription({ className, ...props }: ComponentProps<"span">) {
  return <span data-slot="trace-description" className={cn("shrink-0 text-gray-10 tabular-nums", className)} {...props} />;
}

type CollapsibleRootProps = ComponentProps<typeof Collapsible>;

/** Closed by default; the person's toggle wins. Controlled use needs both open and onOpenChange. */
export function TraceCollapsible({
  className,
  ...props
}: Omit<CollapsibleRootProps, "asChild" | "open"> &
  ({ open?: undefined } | { open: boolean; onOpenChange: NonNullable<CollapsibleRootProps["onOpenChange"]> })) {
  return <Collapsible data-slot="trace-collapsible" className={cn("flex w-full min-w-0 flex-col", className)} {...props} />;
}

export function TraceCollapsibleTrigger({ className, children, ...props }: Omit<ComponentProps<typeof CollapsibleTrigger>, "asChild">) {
  return (
    <CollapsibleTrigger
      data-slot="trace-collapsible-trigger"
      className={cn(
        "group/trace-trigger flex w-fit max-w-full min-w-0 cursor-pointer items-center gap-1 rounded-md text-left text-gray-11 outline-none transition-colors duration-150 hover:text-foreground focus-visible:ring-2 focus-visible:ring-[var(--blue-9)] has-[[data-status=error]]:text-red-11",
        className,
      )}
      {...props}
    >
      {children}
      <TraceIcon className="transition-transform duration-(--dur-collapse-open) ease-(--ease-out) group-aria-expanded/trace-trigger:rotate-90">
        <ChevronRight strokeWidth={1.75} />
      </TraceIcon>
    </CollapsibleTrigger>
  );
}

/** The steps under the work line. Opens with a height animation (200 ms, closes in 150 ms); reduced motion snaps. */
export function TraceCollapsibleContent({ className, children, ...props }: Omit<ComponentProps<typeof CollapsibleContent>, "asChild">) {
  return (
    <CollapsibleContent
      data-slot="trace-collapsible-content"
      className="group/trace-content min-w-0 overflow-hidden data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down"
      {...props}
    >
      <div
        data-slot="trace-collapsible-content-inner"
        className={cn(
          "mt-1.5 mb-1 ml-[7px] min-w-0 border-l border-[var(--app-border)] pr-1 pl-3.5 text-[13px] leading-relaxed wrap-break-word text-gray-11 group-data-[state=open]/trace-content:animate-fade-in",
          className,
        )}
      >
        {children}
      </div>
    </CollapsibleContent>
  );
}
