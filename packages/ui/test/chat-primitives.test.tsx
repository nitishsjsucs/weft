import { readdirSync, readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  Bubble, BubbleContent, focusGroupControl, HoverCard, HoverCardContent, HoverCardTrigger, InputGroup, InputGroupAddon,
  InputGroupButton, InputGroupTextarea, Item, ItemContent, ItemTitle, Marker, MarkerContent, Message, MessageContent,
  Spinner, Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceLine, TraceTitle,
} from "../src/components/index";

const dir = new URL("../src/components/", import.meta.url);
const notice = readFileSync(new URL("../../../NOTICE", import.meta.url), "utf8");
const ADAPTED = ["bubble", "collapsible", "empty", "hover-card", "input", "input-group", "item", "marker", "message", "message-scroller", "separator", "spinner", "textarea", "tooltip", "trace"];

describe("shadcn primitives in @weft/ui", () => {
  it("every adapted file keeps the MIT attribution and is listed in NOTICE", () => {
    const files = readdirSync(dir).filter((f) => f.endsWith(".tsx")).map((f) => f.replace(/\.tsx$/, ""));
    for (const name of ADAPTED) {
      expect(files, name).toContain(name);
      const src = readFileSync(new URL(`${name}.tsx`, dir), "utf8");
      expect(src, name).toMatch(/adapted from shadcn\/ui \(radix-nova, MIT, Copyright \(c\) 2023 shadcn; see NOTICE\)/);
    }
    const listed = notice.match(/packages\/ui\/src\/components\/\{([^}]+)\}\.tsx/)?.[1]?.split(",").map((s) => s.trim()) ?? [];
    expect(listed.sort()).toEqual([...ADAPTED].sort());
    expect(notice).toContain("Copyright (c) 2023 shadcn");
  });

  it("restyled to Weft's tokens: no shadcn token Weft does not define, and no tw-animate-css class", () => {
    // Weft's --muted is a text colour, so bg-muted would paint dark grey; Weft has no popover, ring, input,
    // destructive, secondary or primary-foreground tokens; tw-animate-css is not installed.
    const foreign = /\b(?:bg-muted|text-muted-foreground|bg-popover|text-popover-foreground|ring-ring|border-ring|border-input|bg-input|text-destructive|bg-destructive|border-destructive|bg-secondary|text-secondary-foreground|text-primary-foreground|bg-primary)\b|\b(?:animate-in|animate-out|fade-in-0|fade-out-0|zoom-in-95|zoom-out-95|slide-in-from-[a-z]+-2)\b|\bdata-(?:open|closed):|\bshimmer\b(?!-)|IconPlaceholder|@\/registry/;
    for (const name of ADAPTED) {
      const src = readFileSync(new URL(`${name}.tsx`, dir), "utf8").replace(/^\/\/.*$/gm, "");
      expect(src.match(foreign)?.[0], name).toBeUndefined();
    }
  });

  it("Trace: a line carries its status, and the work line starts closed", () => {
    const html = renderToStaticMarkup(
      <Trace>
        <TraceLine status="running"><TraceTitle>Reading Caleb's time-off request</TraceTitle></TraceLine>
        <TraceCollapsible>
          <TraceCollapsibleTrigger><TraceLine><TraceTitle>Worked for 4s</TraceTitle></TraceLine></TraceCollapsibleTrigger>
          <TraceCollapsibleContent>steps</TraceCollapsibleContent>
        </TraceCollapsible>
      </Trace>,
    );
    expect(html).toContain('data-slot="trace-line" data-status="running"');
    expect(html).toMatch(/data-slot="trace-collapsible-trigger"[^>]*aria-expanded="false"[^>]*data-state="closed"|aria-expanded="false"[^>]*data-slot="trace-collapsible-trigger"/);
    expect(html).not.toContain(">steps<");
    // the chevron is decorative
    expect(html).toMatch(/data-slot="trace-icon" aria-hidden="true"/);
  });

  it("Trace: a controlled work line renders its steps when open", () => {
    const html = renderToStaticMarkup(
      <TraceCollapsible open onOpenChange={() => {}}>
        <TraceCollapsibleTrigger>Worked for 4s</TraceCollapsibleTrigger>
        <TraceCollapsibleContent>Read 1 record</TraceCollapsibleContent>
      </TraceCollapsible>,
    );
    expect(html).toContain("Read 1 record");
    expect(html).toContain("animate-collapsible-down");
  });

  it("Bubble: the person's turn is the soft grey bubble by default; ghost is unframed and full width", () => {
    const asked = renderToStaticMarkup(<Message align="end"><MessageContent><Bubble align="end"><BubbleContent>When is payday?</BubbleContent></Bubble></MessageContent></Message>);
    expect(asked).toContain('data-variant="muted"');
    expect(asked).toContain("*:data-[slot=bubble-content]:bg-gray-a3");
    expect(asked).toContain('data-align="end"');
    const answer = renderToStaticMarkup(<Bubble variant="ghost"><BubbleContent>Friday.</BubbleContent></Bubble>);
    expect(answer).toContain('data-variant="ghost"');
    expect(answer).toContain("data-[variant=ghost]:max-w-full");
  });

  it("Marker, Item and Spinner render with their slots", () => {
    expect(renderToStaticMarkup(<Marker variant="separator"><MarkerContent>Today</MarkerContent></Marker>)).toContain('data-variant="separator"');
    const card = renderToStaticMarkup(<Item variant="outline" size="sm"><ItemContent><ItemTitle>Assign training</ItemTitle></ItemContent></Item>);
    expect(card).toContain('data-variant="outline"');
    expect(card).toContain('data-size="sm"');
    const spin = renderToStaticMarkup(<Spinner />);
    expect(spin).toContain('role="status"');
    expect(spin).toContain("motion-reduce:animate-none");
  });

  it("InputGroup: the textarea is the group's control, and buttons default to type=button", () => {
    const html = renderToStaticMarkup(
      <InputGroup>
        <InputGroupTextarea aria-label="Message" />
        <InputGroupAddon align="block-end"><InputGroupButton size="icon-sm" aria-label="Send">S</InputGroupButton></InputGroupAddon>
      </InputGroup>,
    );
    expect(html).toContain('data-slot="input-group-control"');
    expect(html).not.toContain('data-slot="textarea"');
    expect(html).toMatch(/<button[^>]*type="button"[^>]*aria-label="Send"|<button[^>]*aria-label="Send"[^>]*type="button"/);
  });

  it("HoverCard: closed until hovered", () => {
    const html = renderToStaticMarkup(<HoverCard><HoverCardTrigger>Cal. Gov. Code §12950.1</HoverCardTrigger><HoverCardContent>preview</HoverCardContent></HoverCard>);
    expect(html).toContain("Cal. Gov. Code §12950.1");
    expect(html).not.toContain("preview");
  });
});

describe("focusGroupControl (the addon's click)", () => {
  const group = () => {
    const control = { focused: false, focus() { this.focused = true; } };
    const parent = { querySelector: (sel: string) => (sel === "[data-slot=input-group-control]" ? control : null) };
    return { control, addon: { parentElement: parent } as unknown as HTMLElement };
  };
  const target = (inButton: boolean) => ({ closest: (sel: string) => (sel === "button" && inButton ? {} : null) }) as unknown as EventTarget;

  it("focuses the field (textarea or input) when the click lands on empty addon space", () => {
    const { control, addon } = group();
    expect(focusGroupControl(addon, target(false))).toBe(true);
    expect(control.focused).toBe(true);
  });

  it("leaves focus alone when the click lands on a button in the addon", () => {
    const { control, addon } = group();
    expect(focusGroupControl(addon, target(true))).toBe(false);
    expect(control.focused).toBe(false);
  });

  it("does nothing without a field or a parent", () => {
    expect(focusGroupControl({ parentElement: { querySelector: () => null } } as unknown as HTMLElement, target(false))).toBe(false);
    expect(focusGroupControl({ parentElement: null } as unknown as HTMLElement, null)).toBe(false);
  });
});
