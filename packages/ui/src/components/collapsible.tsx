"use client";
// Collapsible: adapted from shadcn/ui (radix-nova, MIT, Copyright (c) 2023 shadcn; see NOTICE). Radix Collapsible with
// data-slot names. CollapsibleContent sets --radix-collapsible-content-height, which the collapsible-down and
// collapsible-up animations (theme.css) use for the height; reduced motion snaps.
import { Collapsible as C } from "radix-ui";
import type { ComponentProps } from "react";

export function Collapsible(props: ComponentProps<typeof C.Root>) {
  return <C.Root data-slot="collapsible" {...props} />;
}

export function CollapsibleTrigger(props: ComponentProps<typeof C.CollapsibleTrigger>) {
  return <C.CollapsibleTrigger data-slot="collapsible-trigger" {...props} />;
}

export function CollapsibleContent(props: ComponentProps<typeof C.CollapsibleContent>) {
  return <C.CollapsibleContent data-slot="collapsible-content" {...props} />;
}
