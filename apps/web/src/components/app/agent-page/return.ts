// Between the side panel and the Agent page (UI revamp feature 4b): the app page the person was last on (so "Open in
// panel" goes back there even without ?from=), and the one-time request that the panel opens on arrival. Both live in
// sessionStorage (this tab only); every read and write tolerates blocked storage.
import { OPEN_IN_PANEL_KEY } from "../../../../../../packages/contracts/src/ext/agent-threads";
import { safeFrom } from "./threads";

const LAST_PATH_KEY = "weft.agent.lastPath";
const store = (): Storage | null => { try { return window.sessionStorage; } catch { return null; } };

/** The shell calls this on every app page but the Agent page: the place "Open in panel" returns to. */
export function rememberAppPath(href: string): void {
  const safe = safeFrom(href);
  if (!safe) return;
  try { store()?.setItem(LAST_PATH_KEY, safe); } catch { /* blocked */ }
}

/** Where the person was before the Agent page: `from` first, then the last app page seen in this tab, else Home. */
export function returnPath(from: string | null | undefined): string {
  const f = safeFrom(from);
  if (f) return f;
  try { return safeFrom(store()?.getItem(LAST_PATH_KEY)) ?? "/app"; } catch { return "/app"; }
}

/** Asks the shell to open the side panel once the next page is shown. */
export function requestOpenInPanel(): void {
  try { store()?.setItem(OPEN_IN_PANEL_KEY, "1"); } catch { /* blocked */ }
}

/** True once after requestOpenInPanel: the shell opens the panel instead of restoring the saved preference. */
export function consumeOpenInPanel(): boolean {
  try {
    const s = store();
    if (s?.getItem(OPEN_IN_PANEL_KEY) !== "1") return false;
    s.removeItem(OPEN_IN_PANEL_KEY);
    return true;
  } catch { return false; }
}
