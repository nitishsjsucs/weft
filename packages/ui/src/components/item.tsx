// Item: adapted from shadcn/ui (radix-nova, MIT, Copyright (c) 2023 shadcn; see NOTICE), restyled to Weft's tokens.
// A row or small card: media, a title and description, actions. The proposal card is an outline Item (radius 12, the
// app's hairline like Card); a list row is the default variant. asChild makes the whole Item a link.
import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import type { ComponentProps } from "react";
import { cn } from "../cn";
import { Separator } from "./separator";

export function ItemGroup({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      role="list"
      data-slot="item-group"
      className={cn("group/item-group flex w-full flex-col gap-3 has-data-[size=sm]:gap-2 has-data-[size=xs]:gap-1.5", className)}
      {...props}
    />
  );
}

export function ItemSeparator({ className, ...props }: ComponentProps<typeof Separator>) {
  return <Separator data-slot="item-separator" orientation="horizontal" className={cn("my-2", className)} {...props} />;
}

export const itemVariants = cva(
  "group/item flex w-full flex-wrap items-center rounded-xl border text-[13px] outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--blue-9)] [a]:hover:bg-gray-a3",
  {
    variants: {
      variant: {
        default: "border-transparent",
        outline: "border-[var(--app-border)] bg-card shadow-xs",
        muted: "border-transparent bg-well",
      },
      size: {
        default: "gap-3 px-3.5 py-3",
        sm: "gap-2.5 px-3 py-2.5",
        xs: "gap-2 px-2.5 py-2 in-data-[slot=dropdown-menu-content]:p-0",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

export function Item({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: ComponentProps<"div"> & VariantProps<typeof itemVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "div";
  return <Comp data-slot="item" data-variant={variant} data-size={size} className={cn(itemVariants({ variant, size }), className)} {...props} />;
}

export const itemMediaVariants = cva(
  "flex shrink-0 items-center justify-center gap-2 group-has-data-[slot=item-description]/item:translate-y-0.5 group-has-data-[slot=item-description]/item:self-start [&_svg]:pointer-events-none",
  {
    variants: {
      variant: {
        default: "bg-transparent",
        icon: "size-6 rounded-md bg-gray-3 text-gray-11 [&_svg:not([class*='size-'])]:size-3.5",
        image: "size-10 overflow-hidden rounded-md group-data-[size=sm]/item:size-8 group-data-[size=xs]/item:size-6 [&_img]:size-full [&_img]:object-cover",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

export function ItemMedia({ className, variant = "default", ...props }: ComponentProps<"div"> & VariantProps<typeof itemMediaVariants>) {
  return <div data-slot="item-media" data-variant={variant} className={cn(itemMediaVariants({ variant }), className)} {...props} />;
}

export function ItemContent({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="item-content"
      className={cn("flex min-w-0 flex-1 flex-col gap-1 group-data-[size=xs]/item:gap-0 [&+[data-slot=item-content]]:flex-none", className)}
      {...props}
    />
  );
}

export function ItemTitle({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="item-title" className={cn("line-clamp-1 flex w-fit items-center gap-2 leading-snug font-medium text-foreground underline-offset-4", className)} {...props} />;
}

export function ItemDescription({ className, ...props }: ComponentProps<"p">) {
  return (
    <p
      data-slot="item-description"
      className={cn("line-clamp-2 text-left leading-normal font-normal text-gray-11 group-data-[size=xs]/item:text-1 [&>a]:underline [&>a]:underline-offset-4 [&>a:hover]:text-foreground", className)}
      {...props}
    />
  );
}

export function ItemActions({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="item-actions" className={cn("flex items-center gap-2", className)} {...props} />;
}

export function ItemHeader({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="item-header" className={cn("flex basis-full items-center justify-between gap-2", className)} {...props} />;
}

export function ItemFooter({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="item-footer" className={cn("flex basis-full items-center justify-between gap-2", className)} {...props} />;
}
