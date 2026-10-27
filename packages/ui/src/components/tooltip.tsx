"use client";
// Tooltip: adapted from shadcn/ui (radix-nova, MIT, Copyright (c) 2023 shadcn; see NOTICE), restyled to Weft's tokens.
// An ink chip at 12 px. Only the first tooltip waits (delayDuration) and fades in over 125 ms; moving to a neighbour
// within skipDelayDuration opens it instantly with no animation (Radix marks that data-state=instant-open).
import { Tooltip as T } from "radix-ui";
import type { ComponentProps } from "react";
import { cn } from "../cn";

export const TOOLTIP_DELAY_MS = 500;
export const TOOLTIP_SKIP_DELAY_MS = 300;

export function TooltipProvider({ delayDuration = TOOLTIP_DELAY_MS, skipDelayDuration = TOOLTIP_SKIP_DELAY_MS, ...props }: ComponentProps<typeof T.Provider>) {
  return <T.Provider data-slot="tooltip-provider" delayDuration={delayDuration} skipDelayDuration={skipDelayDuration} {...props} />;
}

export function Tooltip(props: ComponentProps<typeof T.Root>) {
  return <T.Root data-slot="tooltip" {...props} />;
}

export function TooltipTrigger(props: ComponentProps<typeof T.Trigger>) {
  return <T.Trigger data-slot="tooltip-trigger" {...props} />;
}

export function TooltipContent({ className, sideOffset = 6, collisionPadding = 8, children, ...props }: ComponentProps<typeof T.Content>) {
  return (
    <T.Portal>
      <T.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          "z-50 inline-flex w-fit max-w-xs origin-(--radix-tooltip-content-transform-origin) items-center gap-1.5 rounded-md bg-gray-12 px-2 py-1 text-1 text-background has-data-[slot=kbd]:pr-1",
          "data-[state=delayed-open]:animate-tooltip-in",
          className,
        )}
        {...props}
      >
        {children}
      </T.Content>
    </T.Portal>
  );
}
