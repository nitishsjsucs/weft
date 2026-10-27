// Input: adapted from shadcn/ui (radix-nova, MIT, Copyright (c) 2023 shadcn; see NOTICE), restyled to the app's field
// (radius 8, hairline border, card fill, blue focus ring).
import type { ComponentProps } from "react";
import { cn } from "../cn";

export function Input({ className, type, ...props }: ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "h-8 w-full min-w-0 rounded-lg border border-[var(--app-border)] bg-card px-2.5 text-2 text-foreground outline-none transition-[box-shadow] duration-150 placeholder:text-gray-9 focus-visible:ring-2 focus-visible:ring-[var(--blue-9)] disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-red-9 aria-invalid:ring-2 aria-invalid:ring-red-3",
        className,
      )}
      {...props}
    />
  );
}
