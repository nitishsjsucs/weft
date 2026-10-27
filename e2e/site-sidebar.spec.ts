// The main navigation (UI revamp feature 3, Nitish 2026-10-26). At 1024 px and wider the sidebar collapses to a 56 px
// icon strip and never disappears; the choice is remembered on every page and across a reload; while collapsed,
// resting the pointer on the strip peeks the full menu over the page with no reflow and mouse-out closes it; the
// small round toggle on the sidebar's right edge (shown on hover) pins it; the header has no sidebar toggle there; the
// width animates over 220 ms and reduced motion snaps. Below 1024 px the bar keeps the drawer's toggle.
import type { Page } from "@playwright/test";
import { expect, openApp, test, tid } from "./fixtures";
import { W3_SHELL_TID as S } from "../packages/contracts/src/w3/testids-shell";
import { W3_TOPBAR_SHELL_DOM as DOM } from "../packages/contracts/src/ext/w3-topbar-shell";
import { SIDEBAR_STRIP_PX, SIDEBAR_TID } from "../packages/contracts/src/ext/ui-revamp-shell";

const FULL_PX = 244;
const header = (page: Page) => page.locator(`header:has([data-testid="${S.envPill}"])`);
const width = (page: Page, sel: string) => page.locator(sel).evaluate((e) => Math.round(e.getBoundingClientRect().width));
/**
 * The page column's left edge, less the 1 px hairline it starts with: it moves only when the person's choice
 * changes, never for a peek.
 */
const mainLeft = (page: Page) => page.locator("[data-app-main]").evaluate((e) => Math.round(e.getBoundingClientRect().left) - 1);
const menuWidth = (page: Page) => page.locator(`#${DOM.sidebar}`).evaluate((e) => Math.round(e.parentElement!.getBoundingClientRect().width));
const away = (page: Page) => page.mouse.move(900, 500);

test("the sidebar collapses to an icon strip, remembers it, peeks on hover and pins with the edge toggle", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const dock = page.getByTestId(SIDEBAR_TID.dock);
  const toggle = page.getByTestId(SIDEBAR_TID.toggle);

  await test.step("expanded by default; the header has no sidebar toggle; the edge toggle shows on hover", async () => {
    await openApp(page, "/app/people");
    await away(page);
    await expect(dock).toHaveAttribute("data-state", "expanded");
    await expect.poll(() => width(page, `[data-testid="${SIDEBAR_TID.dock}"]`)).toBe(FULL_PX);
    await expect(header(page).getByRole("button", { name: "Toggle sidebar" })).toHaveCount(0);
    await expect(header(page).getByRole("button", { name: /search/i })).toHaveCount(0);
    await expect.poll(() => toggle.evaluate((e) => getComputedStyle(e).opacity)).toBe("0");
    await page.locator(`#${DOM.sidebar}`).hover();
    await expect.poll(() => toggle.evaluate((e) => getComputedStyle(e).opacity)).toBe("1");
    // Round, on the right edge, near the top.
    const box = (await toggle.boundingBox())!;
    expect(Math.round(box.width)).toBe(24);
    expect(Math.round(box.x + box.width / 2)).toBe(FULL_PX);
    expect(box.y).toBeLessThan(40);
  });

  await test.step("the toggle collapses it to the strip: icons in place, labels faded, the page moves left", async () => {
    const before = await page.getByTestId(tid.nav("people")).locator("svg").first().boundingBox();
    await toggle.click();
    await expect(dock).toHaveAttribute("data-state", "collapsed");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await away(page);
    await expect.poll(() => width(page, `[data-testid="${SIDEBAR_TID.dock}"]`)).toBe(SIDEBAR_STRIP_PX);
    await expect.poll(() => mainLeft(page)).toBe(SIDEBAR_STRIP_PX);
    const after = await page.getByTestId(tid.nav("people")).locator("svg").first().boundingBox();
    expect(Math.round(after!.x)).toBe(Math.round(before!.x));
    expect(Math.round(after!.y)).toBe(Math.round(before!.y));
    // Every link keeps its name; the label is only faded.
    await expect(page.getByRole("link", { name: "People" })).toBeVisible();
    await expect.poll(() => page.getByTestId(tid.nav("people")).locator("span.truncate").evaluate((e) => getComputedStyle(e).opacity)).toBe("0");
    // Search stays, as an icon.
    await expect(page.getByTestId(S.sidebarSearch)).toBeVisible();
  });

  await test.step("the choice is remembered across a reload and on every page, the Agent page included", async () => {
    for (const path of ["/app/people", "/app/inbox", "/app/agent"]) {
      await openApp(page, path);
      await away(page);
      await expect(dock).toHaveAttribute("data-state", "collapsed");
      await expect.poll(() => mainLeft(page)).toBe(SIDEBAR_STRIP_PX);
    }
    await openApp(page, "/app/people");
  });

  await test.step("resting the pointer on the strip peeks the full menu over the page; mouse-out closes it", async () => {
    await page.mouse.move(28, 400);
    await expect(dock).toHaveAttribute("data-peek", "true");
    await expect.poll(() => menuWidth(page)).toBe(FULL_PX);
    expect(await mainLeft(page), "a peek does not move the page").toBe(SIDEBAR_STRIP_PX);
    await expect.poll(() => page.getByTestId(tid.nav("people")).locator("span.truncate").evaluate((e) => getComputedStyle(e).opacity)).toBe("1");
    await away(page);
    await expect(dock).not.toHaveAttribute("data-peek", "true");
    await expect.poll(() => menuWidth(page)).toBe(SIDEBAR_STRIP_PX);
  });

  await test.step("the toggle pins the peek open, and the choice is saved", async () => {
    await page.mouse.move(28, 400);
    await expect(dock).toHaveAttribute("data-peek", "true");
    await toggle.click();
    await expect(dock).toHaveAttribute("data-state", "expanded");
    await expect(dock).not.toHaveAttribute("data-peek", "true");
    await away(page);
    await expect.poll(() => mainLeft(page)).toBe(FULL_PX);
    await openApp(page, "/app/inbox");
    await expect(dock).toHaveAttribute("data-state", "expanded");
  });

  await test.step("from the keyboard: Tab into the strip peeks it, Escape closes the peek", async () => {
    await page.locator(`#${DOM.sidebar}`).hover();
    await toggle.click();
    await away(page);
    await expect(dock).toHaveAttribute("data-state", "collapsed");
    await toggle.focus();
    await page.keyboard.press("Tab");
    await expect(dock).toHaveAttribute("data-peek", "true");
    await expect(page.getByTestId(S.sidebarSearch)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dock).not.toHaveAttribute("data-peek", "true");
    // Focus stays where it was, on the strip's search icon.
    await expect(page.getByTestId(S.sidebarSearch)).toBeFocused();
    // New agent thread is only in the full menu: Escape on it moves focus to Search, never to the page body.
    await toggle.focus();
    await page.keyboard.press("Tab");
    await expect(dock).toHaveAttribute("data-peek", "true");
    await page.keyboard.press("Tab");
    await expect(page.getByTestId(S.newThread)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dock).not.toHaveAttribute("data-peek", "true");
    await expect(page.getByTestId(S.sidebarSearch)).toBeFocused();
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(dock).toHaveAttribute("data-state", "expanded");
  });
});

test("the width animates over 220 ms on the ease-out curve and snaps under reduced motion", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page, "/app/people");
  const timing = () => page.getByTestId(SIDEBAR_TID.dock).evaluate((e) => { const s = getComputedStyle(e); return { duration: s.transitionDuration, easing: s.transitionTimingFunction, property: s.transitionProperty }; });
  expect(await timing()).toEqual({ duration: "0.22s", easing: "cubic-bezier(0.23, 1, 0.32, 1)", property: "width" });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(async () => (await timing()).duration).toBe("1e-05s");
});

test("below 1024 px the sidebar is a drawer and the bar keeps its toggle", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 800 });
  await openApp(page, "/app/people");
  await expect(page.getByTestId(SIDEBAR_TID.dock)).toHaveCount(0);
  const toggle = header(page).getByRole("button", { name: "Toggle sidebar" });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(page.locator(`#${DOM.sidebar}`)).toBeVisible();
  // The drawer is always the full menu.
  await expect(page.locator(`#${DOM.sidebar}`)).not.toHaveAttribute("data-collapsed", "true");
});
