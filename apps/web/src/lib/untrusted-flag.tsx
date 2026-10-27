"use client";
// Untrusted-content flagging is archived (Nitish, 2026-10-26; packages/contracts/src/ext/untrusted-flag.ts). The
// company setting comes from GET /v1/settings/agent. While it is off the app shows no taint banner, no caution line and
// no "never read the notice text" line, and never hides Approve because of taint. A row marked tainted before the flag
// was switched off reads as clean. Until the setting has loaded the flag is unknown: banners stay hidden, and a card
// whose proposal is marked tainted keeps Approve hidden (fail closed, as it waits for the proposal row).
import { createContext, useContext } from "react";
import { useGet } from "./api/hooks";

/** Tests (and any surface that already knows the setting) pass it here; absent, the hook reads the API. */
export const UntrustedFlagContext = createContext<boolean | undefined>(undefined);

/** true: flagging on; false: off (the archived default); null: not known yet. */
export function useUntrustedFlagging(): boolean | null {
  const given = useContext(UntrustedFlagContext);
  const q = useGet("/v1/settings/agent", { enabled: given === undefined });
  if (given !== undefined) return given;
  const d = q.data as { untrustedFlagging?: unknown } | undefined;
  return d ? d.untrustedFlagging === true : null;
}

/** The taint source to show, or null: only while flagging is on. */
export function shownTaint(flag: boolean | null, by: string | null | undefined, tainted = !!by): string | null {
  return flag === true && tainted ? (by ?? "external") : null;
}

/** Whether a taint mark hides Approve: on, or not known yet (fail closed). Off, taint never hides it. */
export function taintHidesApprove(flag: boolean | null, by: string | null | undefined): boolean {
  return !!by && flag !== false;
}
