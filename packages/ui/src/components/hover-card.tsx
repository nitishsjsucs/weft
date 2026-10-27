"use client";
// HoverCard: adapted from shadcn/ui (radix-nova, MIT, Copyright (c) 2023 shadcn; see NOTICE), restyled like Popover.
// The preview behind a named citation chip in an answer. It grows from its trigger (pop-in, 160 ms) and leaves faster
// (110 ms); reduced motion snaps. Hover only: touch and keyboard readers need the chip itself to lead somewhere.
import { HoverCard as H } from "radix-ui";
import type { ComponentProps } from "react";
import { cn } from "../cn";

export const HOVER_CARD_OPEN_DELAY_MS = 150;
export const HOVER_CARD_CLOSE_DELAY_MS = 100;

export function HoverCard({ openDelay = HOVER_CARD_OPEN_DELAY_MS, closeDelay = HOVER_CARD_CLOSE_DELAY_MS, ...props }: ComponentProps<typeof H.Root>) {
  return <H.Root data-slot="hover-card" openDelay={openDelay} closeDelay={closeDelay} {...props} />;
}

export function HoverCardTrigger(props: ComponentProps<typeof H.Trigger>) {
  return <H.Trigger data-slot="hover-card-trigger" {...props} />;
}

export function HoverCardContent({ className, align = "start", sideOffset = 6, collisionPadding = 12, ...props }: ComponentProps<typeof H.Content>) {
  return (
    <H.Portal data-slot="hover-card-portal">
      <H.Content
        data-slot="hover-card-content"
        align={align}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          "z-50 w-72 max-w-[calc(100vw-24px)] origin-(--radix-hover-card-content-transform-origin) rounded-xl bg-card p-3 text-[13px] text-foreground shadow-[var(--shadow-menu)] outline-none",
          "data-[state=open]:animate-pop-in data-[state=closed]:animate-pop-out",
          className,
        )}
        {...props}
      />
    </H.Portal>
  );
}
