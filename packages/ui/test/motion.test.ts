import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AGENT_COLOR } from "../src/index";
import { DURATION, EASE, duration, freshIds, prefersReducedMotion, scrollBehavior, STAGGER_MS, RISE_PX, MESSAGE_RISE_PX, PRESS_SCALE, staggerDelay } from "../src/motion";

const tokens = readFileSync(new URL("../src/tokens.css", import.meta.url), "utf8");
const theme = readFileSync(new URL("../src/theme.css", import.meta.url), "utf8");
const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const rootBlock = tokens.slice(tokens.indexOf(":root {"), tokens.indexOf("\n}\n", tokens.indexOf(":root {")));
const reducedBlock = (() => {
  const at = tokens.indexOf("@media (prefers-reduced-motion: reduce) {\n  /* 0.01ms");
  return tokens.slice(at, tokens.indexOf("\n}\n", at));
})();

describe("motion tokens", () => {
  it("motion.ts mirrors every duration in tokens.css", () => {
    for (const [name, ms] of Object.entries(DURATION)) expect(rootBlock, name).toMatch(new RegExp(`--dur-${kebab(name)}: ${ms}ms;`));
    expect(rootBlock).toContain(`--stagger: ${STAGGER_MS}ms;`);
    expect(rootBlock).toContain(`--rise: ${RISE_PX}px;`);
    expect(rootBlock).toContain(`--rise-message: ${MESSAGE_RISE_PX}px;`);
    expect(rootBlock).toContain(`--press-scale: ${String(PRESS_SCALE).replace(/^0/, "")};`);
  });

  it("the easings match in tokens.css, theme.css and motion.ts, and the sidebar uses the decided curve", () => {
    for (const [name, value] of Object.entries(EASE)) {
      expect(rootBlock).toContain(`--ease-${kebab(name)}: ${value};`);
      expect(theme).toContain(`--ease-${kebab(name)}: ${value};`);
    }
    // Decisions, feature 3: about 220 ms, ease-out, cubic-bezier(0.23, 1, 0.32, 1).
    expect(EASE.out.replace(/\s/g, "")).toBe("cubic-bezier(.23,1,.32,1)");
    expect(DURATION.sidebar).toBe(220);
  });

  it("follows the decided values: answer fades in 150 ms, buttons rise 4 px over 200 ms, 40 ms apart", () => {
    expect(DURATION.answer).toBe(150);
    expect(DURATION.enter).toBe(200);
    expect(RISE_PX).toBe(4);
    expect(STAGGER_MS).toBe(40);
    // every UI duration stays under 300 ms except the drawer, which the research allows up to 400 ms, and the pill's
    // flight into the panel, which Nitish set at about 450 to 600 ms (2026-10-27)
    for (const [name, ms] of Object.entries(DURATION)) if (name !== "drawer" && name !== "fly") expect(ms, name).toBeLessThan(300);
    expect(DURATION.fly).toBeGreaterThanOrEqual(450);
    expect(DURATION.fly).toBeLessThanOrEqual(600);
  });

  it("reduced motion turns every revamp duration, the stagger and the movement off", () => {
    expect(reducedBlock).not.toBe("");
    for (const name of Object.keys(DURATION)) expect(reducedBlock, name).toMatch(new RegExp(`--dur-${kebab(name)}: \\.01ms;`));
    for (const t of ["--stagger: 0ms;", "--rise: 0px;", "--rise-message: 0px;", "--press-scale: 1;"]) expect(reducedBlock).toContain(t);
    // the running trace title's shimmer stops too
    expect(tokens).toMatch(/prefers-reduced-motion: reduce\)[\s\S]*\[data-slot="trace-line"\]\[data-status="running"\] > \[data-slot="trace-title"\] \{ animation: none;/);
  });

  it("the revamp's animations take their durations from the tokens, so reduced motion reaches them", () => {
    const names = ["fade-in", "rise-in", "message-in", "pop-in", "pop-out", "tooltip-in", "collapsible-down", "collapsible-up"];
    for (const n of names) {
      expect(theme, n).toMatch(new RegExp(`--animate-${n}: weft-${n} var\\(--dur-[a-z-]+\\) var\\(--ease-out\\)`));
      expect(tokens, n).toContain(`@keyframes weft-${n} `);
    }
    expect(tokens).toContain("var(--radix-collapsible-content-height)");
  });

  it("adds the agent red-orange as a token and a Tailwind colour", () => {
    expect(AGENT_COLOR).toBe("#e54d2e");
    expect(rootBlock).toContain(`--agent: ${AGENT_COLOR};`);
    expect(theme).toContain("--color-agent: var(--agent);");
  });
});

describe("motion helpers", () => {
  it("staggerDelay steps on the --stagger token, caps the row and ignores bad input", () => {
    expect(staggerDelay(0)).toBe("0ms");
    expect(staggerDelay(1)).toBe("calc(var(--stagger) * 1)");
    expect(staggerDelay(3)).toBe("calc(var(--stagger) * 3)");
    expect(staggerDelay(9)).toBe("calc(var(--stagger) * 3)");
    expect(staggerDelay(9, 5)).toBe("calc(var(--stagger) * 5)");
    expect(staggerDelay(-2)).toBe("0ms");
    expect(staggerDelay(Number.NaN)).toBe("0ms");
    expect(staggerDelay(1.7)).toBe("calc(var(--stagger) * 1)");
  });

  it("duration and scrollBehavior snap under reduced motion", () => {
    expect(duration("answer", false)).toBe(150);
    expect(duration("answer", true)).toBe(0);
    expect(scrollBehavior(false)).toBe("smooth");
    expect(scrollBehavior(true)).toBe("auto");
  });

  it("prefersReducedMotion reads the media query and never throws", () => {
    const win = (matches: boolean) => ({ matchMedia: (q: string) => ({ matches: matches && q === "(prefers-reduced-motion: reduce)" }) }) as unknown as Window;
    expect(prefersReducedMotion(win(true))).toBe(true);
    expect(prefersReducedMotion(win(false))).toBe(false);
    expect(prefersReducedMotion(undefined)).toBe(false);
    expect(prefersReducedMotion({ matchMedia: () => { throw new Error("no"); } } as unknown as Window)).toBe(false);
    expect(prefersReducedMotion({} as Window)).toBe(false);
  });

  it("freshIds: history never animates, only what arrives after the list settles", () => {
    // still loading: nothing is fresh and there is no baseline yet
    let s = freshIds(null, [], false);
    expect(s.baseline).toBeNull();
    expect([...s.fresh]).toEqual([]);
    s = freshIds(s.baseline, ["a"], false);
    expect(s.baseline).toBeNull();
    expect([...s.fresh]).toEqual([]);
    // loaded: everything on screen is history
    s = freshIds(s.baseline, ["a", "b"], true);
    expect([...(s.baseline ?? [])]).toEqual(["a", "b"]);
    expect([...s.fresh]).toEqual([]);
    // a new turn arrives: only it is fresh, and it stays fresh on later renders
    s = freshIds(s.baseline, ["a", "b", "c"], true);
    expect([...s.fresh]).toEqual(["c"]);
    s = freshIds(s.baseline, ["a", "b", "c", "d"], true);
    expect([...s.fresh]).toEqual(["c", "d"]);
    // the baseline never moves, even if ready flips back
    s = freshIds(s.baseline, ["a", "b", "c", "d"], false);
    expect([...(s.baseline ?? [])]).toEqual(["a", "b"]);
    expect([...s.fresh]).toEqual(["c", "d"]);
  });

  it("an empty conversation that settles empty animates its first turn", () => {
    let s = freshIds(null, [], true);
    expect(s.baseline?.size).toBe(0);
    s = freshIds(s.baseline, ["q1"], true);
    expect([...s.fresh]).toEqual(["q1"]);
  });
});
