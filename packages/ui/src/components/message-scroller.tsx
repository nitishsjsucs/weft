"use client";
// MessageScroller: adapted from shadcn/ui (radix-nova, MIT, Copyright (c) 2023 shadcn; see NOTICE), restyled to Weft's
// tokens. The transcript's scroll container, from the headless @shadcn/react (MIT): it follows the live edge only while
// the reader is there, any upward scroll releases it, a conversation opens at its end without a long smooth scroll,
// and the jump button shows only when there is more below. It needs a parent with a fixed height. Under reduced motion
// the jump is instant.
import {
  MessageScroller as Primitive,
  useMessageScroller,
  useMessageScrollerScrollable,
  useMessageScrollerVisibility,
} from "@shadcn/react/message-scroller";
import { ArrowDown } from "lucide-react";
import type { ComponentProps } from "react";
import { cn } from "../cn";
import { scrollBehavior } from "../motion";
import { Button } from "./button";
import { useReducedMotion } from "./use-motion";

export { useMessageScroller, useMessageScrollerScrollable, useMessageScrollerVisibility };

export function MessageScrollerProvider(props: ComponentProps<typeof Primitive.Provider>) {
  return <Primitive.Provider {...props} />;
}

export function MessageScroller({ className, ...props }: ComponentProps<typeof Primitive.Root>) {
  return (
    <Primitive.Root
      data-slot="message-scroller"
      className={cn("group/message-scroller relative flex size-full min-h-0 flex-col overflow-hidden", className)}
      {...props}
    />
  );
}

export function MessageScrollerViewport({ className, ...props }: ComponentProps<typeof Primitive.Viewport>) {
  return (
    <Primitive.Viewport
      data-slot="message-scroller-viewport"
      className={cn("size-full min-h-0 min-w-0 overflow-y-auto overscroll-contain [contain:content] [scrollbar-gutter:stable] [scrollbar-width:thin] data-pending-scroll:invisible", className)}
      {...props}
    />
  );
}

export function MessageScrollerContent({ className, ...props }: ComponentProps<typeof Primitive.Content>) {
  return <Primitive.Content data-slot="message-scroller-content" className={cn("flex h-max min-h-full flex-col gap-6", className)} {...props} />;
}

/** One turn. Put scrollAnchor on the person's questions, so a new question settles near the top. */
export function MessageScrollerItem({ className, scrollAnchor = false, ...props }: ComponentProps<typeof Primitive.Item>) {
  return (
    <Primitive.Item
      data-slot="message-scroller-item"
      scrollAnchor={scrollAnchor}
      className={cn("min-w-0 shrink-0 [contain-intrinsic-size:auto_10rem] [content-visibility:auto]", className)}
      {...props}
    />
  );
}

/** "Jump to latest" (direction end) or to the start. Fades and scales from 0.95 when there is somewhere to go. */
export function MessageScrollerButton({ direction = "end", className, children, render, behavior, ...props }: ComponentProps<typeof Primitive.Button>) {
  const reduced = useReducedMotion();
  return (
    <Primitive.Button
      data-slot="message-scroller-button"
      data-direction={direction}
      direction={direction}
      behavior={behavior ?? scrollBehavior(reduced)}
      className={cn(
        "absolute left-1/2 -translate-x-1/2 rounded-full transition-[translate,scale,opacity] duration-(--dur-popover) ease-(--ease-out)",
        "data-[active=false]:pointer-events-none data-[active=false]:scale-95 data-[active=false]:opacity-0 data-[active=false]:duration-(--dur-popover-out)",
        "data-[active=true]:scale-100 data-[active=true]:opacity-100 data-[direction=end]:bottom-3 data-[direction=start]:top-3 data-[direction=start]:[&_svg]:rotate-180",
        className,
      )}
      render={render ?? <Button variant="secondary" size="icon-sm" />}
      {...props}
    >
      {children ?? (
        <>
          <ArrowDown strokeWidth={1.75} aria-hidden />
          <span className="sr-only">{direction === "end" ? "Jump to latest" : "Jump to start"}</span>
        </>
      )}
    </Primitive.Button>
  );
}
