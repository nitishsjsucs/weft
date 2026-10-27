// Untrusted-content flagging (taint, harness 6.2) is archived (Nitish, 2026-10-26: "archive this feature"). One
// company setting switches it, off unless a row says true. While it is off no run is tainted (no run taint, no thread
// inheritance), no banner or caution line shows and no Approve is hidden; every change the agent decides on in a
// conversation (chat, the cursor assistant, tasks) waits for approval instead, including the ones that used to run on
// their own in an untainted run (an internal message, a non-admin IT account). Scheduled and event routines keep their
// auto-allowed sends and routine Auto autonomy (Nitish's update of 17:20 PDT). The code stays so the flag can return:
// tests and evals that exercise it switch it on explicitly.
// Additive; constants and pure helpers only.

/** The settings row key (JSON `true` or `false`; a missing row reads as off). */
export const UNTRUSTED_FLAG_SETTING = "agent.untrusted_flagging";

/** Off: the archived default. */
export const UNTRUSTED_FLAG_DEFAULT = false;

/** A settings row's value_json as the flag: only JSON `true` turns it on. */
export function untrustedFlagOf(valueJson: string | null | undefined): boolean {
  if (valueJson === null || valueJson === undefined) return UNTRUSTED_FLAG_DEFAULT;
  try { return JSON.parse(valueJson) === true; } catch { return UNTRUSTED_FLAG_DEFAULT; }
}

/** The reason policy() gives a change it files as a proposal only because the flag is archived. */
export const ARCHIVED_FLAG_REASON = "every agent change in a conversation needs approval while untrusted-content flagging is archived";
