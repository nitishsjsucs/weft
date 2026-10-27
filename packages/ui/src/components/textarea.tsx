// Textarea: adapted from shadcn/ui (radix-nova, MIT, Copyright (c) 2023 shadcn; see NOTICE), restyled to the app's
// field. It grows with its content (field-sizing) where the browser supports it.
import type { ComponentProps } from "react";
import { cn } from "../cn";

export function Textarea({ className, ...props }: ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-16 w-full rounded-lg border border-[var(--app-border)] bg-card px-2.5 py-2 text-2 text-foreground outline-none transition-[box-shadow] duration-150 placeholder:text-gray-9 focus-visible:ring-2 focus-visible:ring-[var(--blue-9)] disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-red-9 aria-invalid:ring-2 aria-invalid:ring-red-3",
        className,
      )}
      {...props}
    />
  );
}
