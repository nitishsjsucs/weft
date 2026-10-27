// Bubble: adapted from shadcn/ui (radix-nova, MIT, Copyright (c) 2023 shadcn; see NOTICE), restyled to Weft's tokens.
// The framed surface of a message. Weft frames only the person's turn (muted, the soft grey bubble); the agent's answer
// is ghost (no frame, full width). BubbleContent with asChild turns the surface into a link or a button. Reactions are
// left out: Weft's answers carry Copy and Retry only.
import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import type { ComponentProps } from "react";
import { cn } from "../cn";

export const bubbleVariants = cva(
  "group/bubble relative flex w-fit max-w-[80%] min-w-0 flex-col gap-1 group-data-[align=end]/message:self-end data-[align=end]:self-end data-[variant=ghost]:max-w-full",
  {
    // Class names stay literal so Tailwind's scanner finds them.
    variants: {
      variant: {
        muted: "*:data-[slot=bubble-content]:bg-gray-a3 *:data-[slot=bubble-content]:text-foreground [&>[data-slot=bubble-content]:is(button,a):hover]:bg-gray-a4",
        default: "*:data-[slot=bubble-content]:bg-gray-12 *:data-[slot=bubble-content]:text-background [&>[data-slot=bubble-content]:is(button,a):hover]:bg-gray-11",
        outline: "*:data-[slot=bubble-content]:bg-card *:data-[slot=bubble-content]:shadow-[var(--shadow-border)] [&>[data-slot=bubble-content]:is(button,a):hover]:bg-gray-2",
        ghost: "*:data-[slot=bubble-content]:rounded-none *:data-[slot=bubble-content]:bg-transparent *:data-[slot=bubble-content]:p-0 [&>[data-slot=bubble-content]:is(button,a):hover]:bg-gray-a3",
        destructive: "*:data-[slot=bubble-content]:bg-red-3 *:data-[slot=bubble-content]:text-red-11",
      },
    },
    defaultVariants: { variant: "muted" },
  },
);

export function BubbleGroup({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="bubble-group" className={cn("flex min-w-0 flex-col gap-2", className)} {...props} />;
}

export function Bubble({
  variant = "muted",
  align = "start",
  className,
  ...props
}: ComponentProps<"div"> & VariantProps<typeof bubbleVariants> & { align?: "start" | "end" }) {
  return <div data-slot="bubble" data-variant={variant} data-align={align} className={cn(bubbleVariants({ variant }), className)} {...props} />;
}

export function BubbleContent({ asChild = false, className, ...props }: ComponentProps<"div"> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "div";
  return (
    <Comp
      data-slot="bubble-content"
      className={cn(
        "w-fit max-w-full min-w-0 overflow-hidden rounded-xl px-3 py-2 leading-relaxed wrap-break-word group-data-[align=end]/bubble:self-end",
        "[button]:text-left [button,a]:outline-none [button,a]:transition-colors [button,a]:duration-150 [button,a]:focus-visible:ring-2 [button,a]:focus-visible:ring-[var(--blue-9)]",
        className,
      )}
      {...props}
    />
  );
}
