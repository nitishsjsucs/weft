"use client";
// InputGroup: adapted from shadcn/ui (radix-nova, MIT, Copyright (c) 2023 shadcn; see NOTICE), restyled to Weft's
// tokens. The one rounded composer: a textarea (or input) with addons inline (mic left, Send right) or as a block row
// above or below. Clicking an addon's empty space focuses the field, the textarea included (upstream focused inputs
// only); clicking a button in it does not.
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps, MouseEvent } from "react";
import { cn } from "../cn";
import { Button, type ButtonProps } from "./button";
import { Input } from "./input";
import { Textarea } from "./textarea";

const CONTROL = "[data-slot=input-group-control]";

export function InputGroup({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="input-group"
      role="group"
      className={cn(
        "group/input-group relative flex h-9 w-full min-w-0 items-center rounded-xl border border-[var(--app-border)] bg-card shadow-xs outline-none transition-[border-color,box-shadow] duration-150",
        "has-[[data-slot=input-group-control]:focus-visible]:border-gray-8 has-disabled:opacity-50",
        "has-[[data-slot][aria-invalid=true]]:border-red-9 has-[[data-slot][aria-invalid=true]]:ring-2 has-[[data-slot][aria-invalid=true]]:ring-red-3",
        "has-[>[data-align=block-end]]:h-auto has-[>[data-align=block-end]]:flex-col has-[>[data-align=block-start]]:h-auto has-[>[data-align=block-start]]:flex-col has-[>textarea]:h-auto",
        "has-[>[data-align=block-end]]:[&>input]:pt-3 has-[>[data-align=block-start]]:[&>input]:pb-3 has-[>[data-align=inline-end]]:[&>input]:pr-1.5 has-[>[data-align=inline-start]]:[&>input]:pl-1.5",
        className,
      )}
      {...props}
    />
  );
}

/**
 * The addon's click: focus the group's field unless the click landed on a button. Returns whether it focused, so the
 * rule can be tested without a DOM.
 */
export function focusGroupControl(addon: Pick<HTMLElement, "parentElement">, target: EventTarget | null): boolean {
  const el = target as { closest?: (selector: string) => Element | null } | null;
  if (el?.closest?.("button")) return false;
  const control = addon.parentElement?.querySelector<HTMLElement>(CONTROL);
  if (!control) return false;
  control.focus();
  return true;
}

export const inputGroupAddonVariants = cva(
  "flex h-auto cursor-text items-center justify-center gap-2 py-1.5 text-[13px] font-medium text-gray-11 select-none group-data-[disabled=true]/input-group:opacity-50 [&>svg:not([class*='size-'])]:size-4",
  {
    variants: {
      align: {
        "inline-start": "order-first pl-2 has-[>button]:ml-[-0.25rem] has-[>kbd]:ml-[-0.15rem]",
        "inline-end": "order-last pr-2 has-[>button]:mr-[-0.25rem] has-[>kbd]:mr-[-0.15rem]",
        "block-start": "order-first w-full justify-start px-3 pt-2.5 group-has-[>input]/input-group:pt-2.5 [.border-b]:pb-2",
        "block-end": "order-last w-full justify-start px-2 pb-2 group-has-[>input]/input-group:pb-2 [.border-t]:pt-2",
      },
    },
    defaultVariants: { align: "inline-start" },
  },
);

export function InputGroupAddon({ className, align = "inline-start", onClick, ...props }: ComponentProps<"div"> & VariantProps<typeof inputGroupAddonVariants>) {
  return (
    <div
      role="group"
      data-slot="input-group-addon"
      data-align={align}
      className={cn(inputGroupAddonVariants({ align }), className)}
      onClick={(e: MouseEvent<HTMLDivElement>) => {
        onClick?.(e);
        if (!e.defaultPrevented) focusGroupControl(e.currentTarget, e.target);
      }}
      {...props}
    />
  );
}

const sizeToButton = { xs: "xs", sm: "sm", "icon-xs": "icon-sm", "icon-sm": "icon-sm" } as const;

export const inputGroupButtonVariants = cva("shadow-none", {
  variants: {
    size: {
      xs: "gap-1 px-1.5 [&>svg:not([class*='size-'])]:size-3.5",
      sm: "",
      "icon-xs": "size-6 rounded-md p-0 [&>svg:not([class*='size-'])]:size-3.5",
      "icon-sm": "size-7 rounded-lg p-0",
    },
  },
  defaultVariants: { size: "xs" },
});

export function InputGroupButton({
  className,
  type = "button",
  variant = "ghost",
  size = "xs",
  ...props
}: Omit<ButtonProps, "size"> & VariantProps<typeof inputGroupButtonVariants>) {
  const s = size ?? "xs";
  return <Button type={type} data-size={s} variant={variant} size={sizeToButton[s]} className={cn(inputGroupButtonVariants({ size: s }), className)} {...props} />;
}

export function InputGroupText({ className, ...props }: ComponentProps<"span">) {
  return <span className={cn("flex items-center gap-2 text-[13px] text-gray-11 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4", className)} {...props} />;
}

export function InputGroupInput({ className, ...props }: ComponentProps<"input">) {
  return (
    <Input
      data-slot="input-group-control"
      className={cn("flex-1 rounded-none border-0 bg-transparent shadow-none ring-0 focus-visible:ring-0 disabled:bg-transparent aria-invalid:ring-0", className)}
      {...props}
    />
  );
}

export function InputGroupTextarea({ className, ...props }: ComponentProps<"textarea">) {
  return (
    <Textarea
      data-slot="input-group-control"
      className={cn("min-h-0 flex-1 resize-none rounded-none border-0 bg-transparent px-3 py-2.5 shadow-none ring-0 focus-visible:ring-0 disabled:bg-transparent aria-invalid:ring-0", className)}
      {...props}
    />
  );
}
