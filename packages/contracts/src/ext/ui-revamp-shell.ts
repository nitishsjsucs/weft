// The main navigation and the proposal cards (UI revamp, Nitish 2026-10-26, features 3 and 5). Additive; constants
// only. The sidebar collapses to an icon strip and never disappears; the person's last choice is kept in this browser.
// A proposal card always shows a plain risk level (Low, Medium or High from the risk tier) and plain chips when they
// matter; the tier code, the command, the run link and the audit number sit behind the card's Details toggle.

/** Test ids of the collapsible sidebar. */
export const SIDEBAR_TID = {
  /** The docked sidebar's column: data-state collapsed or expanded, data-peek while the strip shows the full menu. */
  dock: "sidebar-dock",
  /** The small round toggle on the sidebar's right edge: aria-expanded, aria-controls the sidebar. */
  toggle: "sidebar-toggle",
  /** The dot on the Inbox icon while the sidebar is a strip (the count when it is full). */
  inboxDot: "sidebar-inbox-dot",
} as const;

/** localStorage key holding "1" while the person keeps the sidebar collapsed, "0" once they expand it. */
export const SIDEBAR_COLLAPSED_KEY = "weft.sidebarCollapsed";

/** The strip's width in px (tokens.css --app-sidebar-strip-w); the full sidebar is --app-sidebar-w (244 px). */
export const SIDEBAR_STRIP_PX = 56;

/** How long the pointer rests on the strip before the full menu peeks over the page, in ms. */
export const SIDEBAR_PEEK_DELAY_MS = 100;

/** Test ids of a proposal card's parts, shared by the Inbox card and the panel's approval card. */
export const PROPOSAL_CARD_TID = {
  /** The plain risk level chip: data-level low, medium or high; data-risk the tier code. */
  riskLevel: "proposal-risk-level",
  /** The row of plain chips ("Moves money $1,500", "Can't be undone", "Sends to 2 people"). */
  chips: "proposal-chips",
  /** The Details toggle (aria-expanded) and the internal details it opens. */
  detailsToggle: "proposal-details-toggle",
  details: "proposal-details",
  /** The evidence list with readable source titles. */
  evidence: "proposal-evidence",
} as const;
