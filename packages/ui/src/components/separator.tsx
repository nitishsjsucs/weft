"use client";
// Separator: adapted from shadcn/ui (radix-nova, MIT, Copyright (c) 2023 shadcn; see NOTICE). A hairline in the app's
// border colour; decorative unless told otherwise.
import { Separator as S } from "radix-ui";
import type { ComponentProps } from "react";
import { cn } from "../cn";

export function Separator({ className, orientation = "horizontal", decorative = true, ...props }: ComponentProps<typeof S.Root>) {
  return (
    <S.Root
      data-slot="separator"
      decorative={decorative}
      orientation={orientation}
      className={cn(
        "shrink-0 bg-[var(--app-border)] data-[orientation=horizontal]:h-px data-[orientation=horizontal]:w-full data-[orientation=vertical]:w-px data-[orientation=vertical]:self-stretch",
        className,
      )}
      {...props}
    />
  );
}
