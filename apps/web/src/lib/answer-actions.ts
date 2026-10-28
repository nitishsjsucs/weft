"use client";
// The action buttons under an agent answer are archived (Nitish, 2026-10-27), everywhere an answer shows (the cursor's
// card, the agent panel, the Agent page): Show me <record>, Show me what happened, Show me in the Inbox and Show me the
// card, Take me there, the "Which one did you mean" choice buttons (the person types or says the name instead), and the
// spoken "show me that" that replays them. Their code and tests stay behind this one switch, off by default and with
// no UI: on only while localStorage weft.flags.answerActions is "on" in this browser (tests switch it on to keep
// testing the archived code). Copy, Retry, Read aloud, an approval card's Approve and Deny, and a task's Continue now
// and Stop task are not behind it.
import { useSyncExternalStore } from "react";

export const ANSWER_ACTIONS_KEY = "weft.flags.answerActions";

/** The archived answer actions are switched on in this browser (off by default, and off when storage is blocked). */
export function answerActionsOn(): boolean {
  try { return window.localStorage.getItem(ANSWER_ACTIONS_KEY) === "on"; } catch { return false; }
}

const subscribe = (f: () => void) => {
  const on = (e: StorageEvent) => { if (e.key === null || e.key === ANSWER_ACTIONS_KEY) f(); };
  window.addEventListener("storage", on);
  return () => window.removeEventListener("storage", on);
};

/** The switch for a render: off on the server and through hydration, then answerActionsOn. */
export function useAnswerActions(): boolean {
  return useSyncExternalStore(subscribe, answerActionsOn, () => false);
}
