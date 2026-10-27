"use client";
// "Viewing as" as the last segment of the environment pill: a Radix DropdownMenu with one radio item per seeded
// person who can sign in, grouped by role, then the new-hire portal personas (research/wave3/topbar-design.md 5.6, D7),
// and the workspace's own items: the tour, the reset, the assistant icon on a touch screen, and the assistant's voice
// switches (Speak answers and keep listening, moved here from the answer card, Nitish 2026-10-27).
import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@weft/ui/components";
import { cn } from "@weft/ui";
import { TID, type W2OnboardingOfferDetail } from "@weft/contracts";
import { PRINCIPALS, setPrincipal, useGet, usePrincipal } from "@/lib/api/hooks";
import { firstName, groupPersonas, initials, roleLabel } from "./env";
import { segmentClass } from "./segment";
import { useTour } from "../../tour/tour-provider";
import { ASSIST_TID } from "../../../../../../packages/contracts/src/ext/assist";
import { ASSIST_COPY, CONVERSATION_COPY } from "../../assist/copy";
import { setAssistPref, useAssistIcon, useAssistVoice, useKeepListening } from "../../assist/prefs";
import { primeVoice } from "../../assist/voice-out";

/** New-hire personas from sent, viewed or accepted offers. They sign in to the portal only (PORTAL_ONLY elsewhere). */
function usePortalPersonas(): { id: string; name: string }[] {
  const offers = useGet("/v1/offers", { query: { limit: 100 }, refreshMs: 15_000 });
  const rows = (offers.data?.data ?? []) as unknown as W2OnboardingOfferDetail[];
  return rows
    .filter((o) => o.personaPrincipalId && (o.status === "sent" || o.status === "viewed" || o.status === "accepted"))
    .map((o) => ({ id: o.personaPrincipalId!, name: `${o.candidateFirst} ${o.candidateLast}`.trim() }));
}

/** The 20 px amber initials avatar: amber marks a dev-auth control, as the mock-data banner does. */
export function PersonaAvatar({ name, className }: { name: string; className?: string }) {
  return (
    <span aria-hidden data-avatar="" className={cn("grid size-5 shrink-0 place-items-center rounded-full bg-[var(--demo-bg)] text-[10px] leading-none font-semibold text-[var(--demo-fg)]", className)}>
      {initials(name)}
    </span>
  );
}

/**
 * A touch screen with no hovering pointer (a phone): no Ctrl or Cmd J and, on iOS, no right-click, so the docked icon
 * is the one way to the assistant there.
 */
function useTouchOnly(): boolean {
  const [touch, setTouch] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(hover: none) and (pointer: coarse)");
    const on = () => setTouch(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return touch;
}

/**
 * A switch in the menu: its name and its state ("On" or "Off"), a menuitemcheckbox, and the menu stays open on a press
 * so the next switch it reveals is right there.
 */
function SwitchItem({ testId, label, on, onToggle }: { testId: string; label: string; on: boolean; onToggle: () => void }) {
  return (
    <DropdownMenuItem role="menuitemcheckbox" aria-checked={on} data-testid={testId} data-on={on ? "true" : "false"} onSelect={(e) => { e.preventDefault(); onToggle(); }}>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span aria-hidden className={cn("shrink-0 text-1", on ? "font-medium text-foreground" : "text-gray-10")}>{on ? ASSIST_COPY.switchOn : ASSIST_COPY.switchOff}</span>
    </DropdownMenuItem>
  );
}

export function PersonaMenu() {
  const tour = useTour();
  const assistIcon = useAssistIcon();
  const voiceOn = useAssistVoice();
  const keepListening = useKeepListening();
  const touchOnly = useTouchOnly();
  const who = usePrincipal();
  const portal = usePortalPersonas();
  const current = PRINCIPALS.find((p) => p.id === who) ?? PRINCIPALS[0];
  const first = firstName(current.name);
  const groups = groupPersonas(PRINCIPALS);

  // Announce a switch to screen readers (the trigger's visible text shrinks in narrow tiers).
  const [said, setSaid] = useState("");
  const prev = useRef(current.id);
  useEffect(() => {
    if (prev.current !== current.id) setSaid(`Now viewing as ${current.name}`);
    prev.current = current.id;
  }, [current.id, current.name]);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          data-testid={TID.viewingAs}
          data-seg=""
          aria-label={`Viewing as ${current.name}. Switches the signed-in person, dev auth only`}
          className={cn(segmentClass, "w-7 justify-center px-0 @min-[480px]:w-auto @min-[480px]:justify-start @min-[480px]:pr-2 @min-[480px]:pl-1")}
        >
          <PersonaAvatar name={current.name} />
          <span className="hidden font-normal text-gray-11 @min-[760px]:inline">Viewing as</span>
          <span className="hidden @min-[480px]:inline">{first}</span>
          <ChevronDown aria-hidden strokeWidth={1.5} className="hidden size-3.5 text-gray-10 @min-[480px]:block" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-[min(340px,calc(100vw-24px))]">
          <DropdownMenuLabel>Viewing as</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={current.id} onValueChange={(v) => setPrincipal(v)}>
            {groups.map((g) => (
              <DropdownMenuGroup key={g.group} aria-label={g.group}>
                {groups.length > 1 ? <DropdownMenuLabel className="pt-2 text-0 text-gray-10">{g.group}</DropdownMenuLabel> : null}
                {g.people.map((p) => (
                  <DropdownMenuRadioItem key={p.id} value={p.id} data-persona={p.id}>
                    <PersonaAvatar name={p.name} />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate font-medium">{p.name}</span>
                      <span className="truncate text-1 text-gray-11">{p.title}, {roleLabel(p.role)}</span>
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuGroup>
            ))}
          </DropdownMenuRadioGroup>
          {portal.length ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup aria-label="New-hire portal">
                <DropdownMenuLabel>New-hire portal</DropdownMenuLabel>
                {portal.map((p) => (
                  <DropdownMenuItem key={p.id} data-persona={`portal:${p.id}`} onSelect={() => window.location.assign(`/portal?as=${encodeURIComponent(p.id)}`)}>
                    <PersonaAvatar name={p.name} />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate font-medium">{p.name}</span>
                      <span className="truncate text-1 text-gray-11">Opens the portal as this new hire</span>
                    </span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </>
          ) : null}
          <DropdownMenuSeparator />
          <p className="px-2 pt-1 pb-1.5 text-1 text-gray-11">
            Switches the signed-in person. Dev auth only, and self-approval checks treat each persona as a different person on purpose.
          </p>
          <DropdownMenuSeparator />
          <DropdownMenuGroup aria-label="Workspace">
            <DropdownMenuLabel>Workspace</DropdownMenuLabel>
            <DropdownMenuItem data-tour="tour-menu-start" onSelect={() => tour.start()}>Take the tour</DropdownMenuItem>
            <DropdownMenuItem data-tour="tour-menu-reset" onSelect={() => tour.openReset()}>Reset workspace data…</DropdownMenuItem>
            {/* Only a touch screen has the assistant's icon (docked in the corner); with a mouse, a right-click starts agent mode. */}
            {touchOnly ? (
              <DropdownMenuItem data-testid={ASSIST_TID.toggle} data-on={assistIcon ? "true" : "false"} onSelect={() => setAssistPref("icon", !assistIcon)}>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{assistIcon ? "Hide the assistant icon" : "Show the assistant icon"}</span>
                  <span className="truncate text-1 text-gray-11">On a touch screen the icon is the way in</span>
                </span>
              </DropdownMenuItem>
            ) : null}
            {/* Spoken answers (off by default), primed inside this press so an answer later may play; and, only while
                they are on, the microphone kept open for a follow-up after a spoken answer. */}
            <SwitchItem testId={ASSIST_TID.voiceOut} label={ASSIST_COPY.voiceOn} on={voiceOn} onToggle={() => { const on = !voiceOn; setAssistPref("voice", on); if (on) primeVoice(); }} />
            {voiceOn ? <SwitchItem testId={ASSIST_TID.keepListening} label={CONVERSATION_COPY.keepListening} on={keepListening} onToggle={() => setAssistPref("keepListening", !keepListening)} /> : null}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <span className="sr-only" aria-live="polite">{said}</span>
    </>
  );
}
