"use client";
// ConfirmDialog: a Radix alert dialog for a step that cannot be undone (the Agent page's Delete). A centred card over a
// light scrim, styled like the menus (13 px text, radius 12): a title, one line on what happens, then Cancel and the
// action. Focus starts on Cancel; Escape and the scrim cancel. `contentProps` reach the card (a test id, a surface mark).
import { AlertDialog as D } from "radix-ui";
import type { HTMLAttributes, ReactNode } from "react";
import { Button } from "./button";

export function ConfirmDialog({ open, onOpenChange, title, description, confirm, cancel = "Cancel", danger = false, onConfirm, onCloseAutoFocus, contentProps }: {
  open: boolean; onOpenChange: (open: boolean) => void; title: ReactNode; description: ReactNode; confirm: ReactNode; cancel?: ReactNode;
  danger?: boolean; onConfirm: () => void; onCloseAutoFocus?: (e: Event) => void;
  contentProps?: HTMLAttributes<HTMLDivElement> & Record<`data-${string}`, string | undefined>;
}) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/20" />
        <div className="pointer-events-none fixed inset-0 z-50 grid place-items-center p-4">
          <D.Content {...contentProps} onCloseAutoFocus={onCloseAutoFocus}
            className="pointer-events-auto w-[min(400px,100%)] rounded-xl bg-card p-4 text-[13px] shadow-[var(--shadow-modal)] outline-none data-[state=open]:animate-[weft-pop_.2s_ease-out] motion-reduce:data-[state=open]:animate-none">
            <D.Title className="text-[14px] leading-5 font-semibold text-gray-12">{title}</D.Title>
            <D.Description className="mt-1 leading-5 text-gray-11">{description}</D.Description>
            <div className="mt-4 flex justify-end gap-2">
              <D.Cancel asChild><Button variant="secondary" size="sm">{cancel}</Button></D.Cancel>
              <D.Action asChild><Button variant={danger ? "danger" : "primary"} size="sm" onClick={onConfirm}>{confirm}</Button></D.Action>
            </div>
          </D.Content>
        </div>
      </D.Portal>
    </D.Root>
  );
}
