// Spinner: adapted from shadcn/ui (radix-nova, MIT, Copyright (c) 2023 shadcn; see NOTICE). The small "thinking" mark
// beside a live status line. It stops turning under reduced motion; the words next to it carry the meaning.
import { LoaderCircle } from "lucide-react";
import type { ComponentProps } from "react";
import { cn } from "../cn";

export function Spinner({ className, ...props }: ComponentProps<"svg">) {
  return <LoaderCircle data-slot="spinner" role="status" aria-label="Working" className={cn("size-3.5 animate-spin motion-reduce:animate-none", className)} strokeWidth={1.75} {...props} />;
}
