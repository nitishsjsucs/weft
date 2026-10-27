"use client";
// The composer (UI revamp feature 4), shared by the docked panel and the Agent page: one rounded input group, an
// optional strip on top (the listening line), the field, then the mic on the left and one round button on the right
// that is Send and becomes Stop while the last turn works, in the same place. Notes the composer leaves (the edit
// hint, captions, a voice note, a stop that did not go through) sit under the box, muted unless they are an error.
import type { ReactNode } from "react";
import { ArrowUp, Square } from "lucide-react";
import { InputGroup, InputGroupAddon, InputGroupButton } from "@weft/ui/components";
import { cn } from "@weft/ui";

export const COMPOSER_COPY = { send: "Send", stop: "Stop" } as const;

/**
 * The round Send that becomes Stop. `stop`: the last turn works and can be stopped here (a task keeps its own Stop
 * task in its row), so pressing it cancels that turn. Otherwise it sends; `waiting` keeps it pressable but inert
 * while a task works (aria-disabled, with `waitTitle` saying why), and `disabled` while there is nothing to send.
 */
export function SendStopButton({ stop, onSend, onStop, disabled = false, waiting = false, waitTitle, sendTestId, stopTestId, sendLabel = COMPOSER_COPY.send, stopLabel = COMPOSER_COPY.stop }: {
  stop: boolean; onSend: () => void; onStop: () => void; disabled?: boolean; waiting?: boolean; waitTitle?: string; sendTestId?: string; stopTestId?: string; sendLabel?: string; stopLabel?: string;
}) {
  if (stop) {
    return (
      <InputGroupButton data-testid={stopTestId} data-tour="agent-send" variant="primary" size="icon-sm" className="rounded-full" onClick={onStop} aria-label={stopLabel} title={stopLabel}>
        <Square className="size-3 fill-current" />
      </InputGroupButton>
    );
  }
  return (
    <InputGroupButton data-testid={sendTestId} data-tour="agent-send" variant="primary" size="icon-sm" className="rounded-full" onClick={onSend}
      disabled={disabled && !waiting} aria-disabled={waiting ? true : undefined} title={waiting ? waitTitle : sendLabel} aria-label={sendLabel}>
      <ArrowUp />
    </InputGroupButton>
  );
}

/**
 * The box: `top` (shown only when given), the field, and the bottom row (`start` on the left, the Send/Stop on the
 * right). `notes` go under the box. `tour` keeps the guided tour's target on the box.
 */
export function ComposerShell({ top, field, start, end, notes, className, tour }: { top?: ReactNode; field: ReactNode; start?: ReactNode; end: ReactNode; notes?: ReactNode; className?: string; tour?: string }) {
  return (
    <div className={cn("flex flex-col gap-1", className)}>
      <InputGroup data-tour={tour} className="rounded-2xl">
        {top ? <InputGroupAddon align="block-start" className="cursor-default font-normal">{top}</InputGroupAddon> : null}
        <div className="relative w-full min-w-0">{field}</div>
        <InputGroupAddon align="block-end" className="gap-1.5 pt-0">
          {start}
          <span className="flex-1" />
          {end}
        </InputGroupAddon>
      </InputGroup>
      {notes}
    </div>
  );
}
