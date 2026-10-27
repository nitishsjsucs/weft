// The Agent page's plain logic (components/app/agent-page/threads.ts and return.ts) and its place in the shell: chat
// runs grouped into conversations (a thread's turns together, a run with no thread on its own, other surfaces left
// out), titles (the stored one, else the first question), status words (no dots), the list's sections (Needs you, then
// date groups on the simulated clock), search, relative times, the selection a URL names with the list's own keys,
// where Back and Open in panel go, thread ids, the sidebar item after Inbox, the breadcrumb, and the side panel rule.
import { describe, expect, it } from "vitest";
import type { AgentRunRow, RunStatus } from "@weft/contracts";
import {
  ago, backgroundRuns, clipLine, conversationTitle, dateGroup, findConversation, groupConversations, isWorking, listSections, matchesSearch, newThreadId, safeFrom,
  selectionFromSearch, selectionHref, shortAgo, statusWord, type ListRunRow,
} from "../src/components/app/agent-page/threads";
import { consumeOpenInPanel, rememberAppPath, requestOpenInPanel, returnPath } from "../src/components/app/agent-page/return";
import { crumbs, NAV, navGroups } from "../src/components/app/nav";
import { isAgentPage } from "../src/components/app/shell/app-shell";

let n = 0;
function run(p: Partial<ListRunRow> & { at: string }): ListRunRow {
  n += 1;
  return {
    id: p.id ?? `run_${String(n).padStart(4, "0")}`, companyId: "cmp_larkspur", kind: "main", parentRunId: null, threadId: p.threadId ?? null, routineRunId: null,
    trigger: p.trigger ?? "chat", attended: true, provider: "scripted", model: "scripted", effort: "low", cacheKey: p.cacheKey ?? "weft:main:chat:cmp_larkspur",
    status: (p.status ?? "done") as RunStatus, terminalReason: null, tainted: false, taintedBy: null, checklist: null, budget: { steps: 12, usd: 0.1, minutes: 10 },
    stepsUsed: 1, requeues: 0, consecutiveErrors: 0, costUsdMicros: p.costUsdMicros ?? 0, tokens: { input: 0, cached: 0, cacheWrite: 0, output: 0, reasoning: 0 },
    createdAt: p.at, endedAt: p.at, summary: p.summary ?? "Done.", question: p.question === undefined ? "A question" : p.question, askedFrom: p.askedFrom ?? "agent",
    ...(p.thread !== undefined ? { thread: p.thread } : {}), ...(p.pending !== undefined ? { pending: p.pending } : {}),
  };
}

describe("groupConversations folds a handed-off assist run into the run it handed to", () => {
  const asked = { source: "cursor" as const, spoken: false, route: "/app", page: "Home" };
  const handed = { ...run({ id: "run_0101", at: "2026-10-26T15:00:00.000Z", threadId: "thr_hhhhhhhhhh", question: "Why is the NY raise flagged in the Oct 30 payroll?", summary: "Handed to the agent: an analysis." }), terminalReason: "HANDED_OFF" as const, asked };
  const chat = run({ id: "run_0102", at: "2026-10-26T15:00:01.000Z", threadId: "thr_hhhhhhhhhh", question: "Why is the NY raise flagged in the Oct 30 payroll?", summary: "Brianna's raise..." });

  it("shows and counts one turn, and that turn keeps the cursor arrow", () => {
    const [c] = groupConversations([chat, handed]);
    expect(c!.runs.map((r) => r.id)).toEqual(["run_0102"]);
    expect(c!.runs[0]!.asked).toEqual(asked);
    expect(c!.status).toBe("done");
  });

  it("keeps the next run's own asked, and a different question gets nothing from the handoff", () => {
    const own = { ...asked, source: "panel" as const };
    expect(groupConversations([handed, { ...chat, asked: own }])[0]!.runs[0]!.asked).toEqual(own);
    expect(groupConversations([handed, { ...chat, question: "Something else" }])[0]!.runs[0]!.asked).toBeUndefined();
  });

  it("keeps a handed-off run while the run it handed to is not listed yet", () => {
    expect(groupConversations([handed])[0]!.runs.map((r) => r.id)).toEqual(["run_0101"]);
  });
});

describe("groupConversations", () => {
  const rows = [
    run({ id: "run_0001", at: "2026-10-26T15:00:00.000Z", threadId: "thr_aaaaaaaaaa", question: "Show payroll cost by month" }),
    run({ id: "run_0003", at: "2026-10-26T15:10:00.000Z", threadId: "thr_aaaaaaaaaa", question: "And for September?", status: "running" }),
    run({ id: "run_0002", at: "2026-10-26T15:05:00.000Z", question: "Who starts next week?" }),
    run({ id: "run_0004", at: "2026-10-20T09:00:00.000Z", question: null, summary: "Payroll cost by month for 2026: January to August from the imported history." }),
    run({ id: "run_0005", at: "2026-10-26T15:20:00.000Z", askedFrom: "portal", question: "How much PTO do I have?" }),
    run({ id: "run_0006", at: "2026-10-26T15:21:00.000Z", askedFrom: "mention", question: "@weft status?" }),
    run({ id: "run_0007", at: "2026-10-26T15:22:00.000Z", askedFrom: "routine_draft", question: "Every Friday, post open approvals" }),
    run({ id: "run_0008", at: "2026-10-26T15:23:00.000Z", trigger: "routine:rtr_0001", question: null }),
  ];
  const list = groupConversations(rows);

  it("puts a thread's turns together, oldest first, and a run with no thread on its own", () => {
    expect(list.map((c) => c.key)).toEqual(["thread:thr_aaaaaaaaaa", "run:run_0002", "run:run_0004"]);
    expect(list[0]!.runs.map((r) => r.id)).toEqual(["run_0001", "run_0003"]);
    expect(list[0]!.threadId).toBe("thr_aaaaaaaaaa");
    expect(list[1]!.threadId).toBeNull();
  });

  it("orders by the latest turn and takes the status of the latest turn", () => {
    expect(list[0]!.lastAt).toBe("2026-10-26T15:10:00.000Z");
    expect(list[0]!.status).toBe("running");
    expect(list[1]!.status).toBe("done");
  });

  it("leaves out portal questions, chat mentions, routine drafts and background runs", () => {
    const ids = list.flatMap((c) => c.runs.map((r) => r.id));
    for (const id of ["run_0005", "run_0006", "run_0007", "run_0008"]) expect(ids).not.toContain(id);
  });

  it("titles a conversation by its first question, else by its first answer's opening sentence", () => {
    expect(list[0]!.title).toBe("Show payroll cost by month");
    expect(list[2]!.title).toBe("Payroll cost by month for 2026");
    expect(conversationTitle([{ question: null, summary: null, createdAt: "2026-10-20T16:00:00.000Z" }])).toBe("Conversation of Oct 20");
    expect(conversationTitle([])).toBe("New conversation");
    expect(clipLine("word ".repeat(40), 30).length).toBeLessThanOrEqual(30);
    expect(clipLine("word ".repeat(40), 30).endsWith("…")).toBe(true);
  });

  it("does not count a run twice when the thread read and the list both hold it", () => {
    const twice = groupConversations([...rows.slice(0, 2), rows[0]!]);
    expect(twice[0]!.runs).toHaveLength(2);
  });

  it("finds the conversation a URL selects, a run inside a thread included", () => {
    expect(findConversation(list, { kind: "thread", threadId: "thr_aaaaaaaaaa" })?.key).toBe("thread:thr_aaaaaaaaaa");
    expect(findConversation(list, { kind: "run", runId: "run_0003" })?.key).toBe("thread:thr_aaaaaaaaaa");
    expect(findConversation(list, { kind: "run", runId: "run_0002" })?.key).toBe("run:run_0002");
    expect(findConversation(list, { kind: "new" })).toBeNull();
  });

  it("titles a thread by its stored title (the agent's or the person's) and adds up its waiting changes", () => {
    const meta = { id: "thr_bbbbbbbbbb", title: "Payroll cost by month, 2026", titleSource: "ai" as const, archivedAt: null };
    const [c] = groupConversations([
      run({ at: "2026-10-26T10:00:00.000Z", threadId: "thr_bbbbbbbbbb", question: "Show payroll cost by month", thread: meta, pending: 1 }),
      run({ at: "2026-10-26T10:05:00.000Z", threadId: "thr_bbbbbbbbbb", question: "And September?", thread: meta, pending: 2 }),
    ]);
    expect(c!.title).toBe("Payroll cost by month, 2026");
    expect(c!.meta).toEqual(meta);
    expect(c!.pending).toBe(3);
    const [plain] = groupConversations([run({ at: "2026-10-26T10:00:00.000Z", threadId: "thr_cccccccccc", question: "Who starts next week?", thread: null })]);
    expect(plain!.title).toBe("Who starts next week?");
    expect(plain!.pending).toBe(0);
  });
});

describe("background work", () => {
  it("is every run but chat, newest first", () => {
    const rows = [
      { id: "run_0001", trigger: "routine:rtr_0001", createdAt: "2026-10-20T00:00:00.000Z" },
      { id: "run_0002", trigger: "chat", createdAt: "2026-10-21T00:00:00.000Z" },
      { id: "run_0003", trigger: "routine:rtr_0002", createdAt: "2026-10-22T00:00:00.000Z" },
    ] as Pick<AgentRunRow, "id" | "trigger" | "createdAt">[];
    expect(backgroundRuns(rows).map((r) => r.id)).toEqual(["run_0003", "run_0001"]);
  });
});

describe("status words and times", () => {
  it("names every run status in one plain word set, with no colour", () => {
    expect(statusWord("running")).toBe("Running");
    expect(statusWord("queued")).toBe("Running");
    expect(statusWord("waiting")).toBe("Needs approval");
    expect(statusWord("held")).toBe("Needs approval");
    expect(statusWord("done")).toBe("Done");
    expect(statusWord("failed")).toBe("Failed");
    expect(statusWord("refused")).toBe("Failed");
    expect(statusWord("cancelled")).toBe("Stopped");
  });

  it("reads times against the simulated clock", () => {
    const now = "2026-10-26T15:30:00.000Z";
    expect(ago("2026-10-26T15:29:40.000Z", now)).toBe("just now");
    expect(ago("2026-10-26T15:18:00.000Z", now)).toBe("12m ago");
    expect(ago("2026-10-26T12:30:00.000Z", now)).toBe("3h ago");
    expect(ago("2026-10-23T15:30:00.000Z", now)).toBe("3d ago");
    expect(ago("2026-10-06T15:30:00.000Z", now)).toBe("Oct 6");
    expect(shortAgo("2026-10-26T15:29:40.000Z", now)).toBe("now");
    expect(shortAgo("2026-10-26T15:18:00.000Z", now)).toBe("12m");
    expect(shortAgo("2026-10-26T12:30:00.000Z", now)).toBe("3h");
    expect(shortAgo("2026-10-23T15:30:00.000Z", now)).toBe("3d");
    expect(shortAgo("2026-10-06T15:30:00.000Z", now)).toBe("Oct 6");
  });

  it("groups by the company's calendar day (Pacific), not by 24 hour spans", () => {
    const now = "2026-10-26T16:00:00.000Z";   // 9:00 Monday PT
    expect(dateGroup("2026-10-26T07:30:00.000Z", now)).toBe("Today");       // 00:30 PT the same day
    expect(dateGroup("2026-10-26T06:30:00.000Z", now)).toBe("Yesterday");   // 23:30 PT the day before
    expect(dateGroup("2026-10-22T16:00:00.000Z", now)).toBe("Previous 7 days");
    expect(dateGroup("2026-10-19T16:00:00.000Z", now)).toBe("Earlier");
    expect(dateGroup("not a date", now)).toBe("Earlier");
  });
});

describe("the list's sections", () => {
  const now = "2026-10-26T16:00:00.000Z";
  const conversations = groupConversations([
    run({ id: "run_0101", at: "2026-10-26T15:00:00.000Z", threadId: "thr_today00001", question: "Show payroll cost by month" }),
    run({ id: "run_0102", at: "2026-10-25T18:00:00.000Z", threadId: "thr_yday000001", question: "Pay Hollis Grey an off-cycle bonus", pending: 1, status: "waiting" }),
    run({ id: "run_0103", at: "2026-10-10T18:00:00.000Z", threadId: "thr_old0000001", question: "What do the travel claims add up to?" }),
  ]);
  const bg = [
    { ...run({ id: "run_0201", at: "2026-10-26T09:00:00.000Z", trigger: "routine:rtr_0001", cacheKey: "weft:routine:rt_people_digest:cmp_larkspur", summary: "Posted the digest." }), pending: 0 },
    { ...run({ id: "run_0202", at: "2026-10-24T09:00:00.000Z", trigger: "routine:rtr_0002", cacheKey: "weft:routine:rt_agency_notice:cmp_larkspur", status: "waiting" }), pending: 2 },
  ];
  const routineName = (r: AgentRunRow) => (r.cacheKey.includes("digest") ? "People digest" : "Agency notice handling");

  it("pins Needs you on top with only what waits for a decision, from both kinds, and repeats none of it below", () => {
    const s = listSections({ conversations, background: bg, routineName, filter: "threads", query: "", now });
    expect(s.needsYou.map((x) => x.key)).toEqual(["thread:thr_yday000001", "run:run_0202"]);
    expect(s.groups.map((g) => g.label)).toEqual(["Today", "Earlier"]);
    expect(s.groups.flatMap((g) => g.items.map((x) => x.key))).toEqual(["thread:thr_today00001", "thread:thr_old0000001"]);
    const b = listSections({ conversations, background: bg, routineName, filter: "background", query: "", now });
    expect(b.needsYou).toHaveLength(2);
    expect(b.groups.flatMap((g) => g.items.map((x) => x.title))).toEqual(["People digest"]);
  });

  it("searches titles and every question, and the archive shows no Needs you", () => {
    const s = listSections({ conversations, background: bg, routineName, filter: "threads", query: "travel claims", now });
    expect(s.needsYou).toEqual([]);
    expect(s.groups.flatMap((g) => g.items.map((x) => x.key))).toEqual(["thread:thr_old0000001"]);
    expect(matchesSearch({ kind: "conversation", key: "k", at: now, title: "Anything", pending: 0, conversation: conversations[0]! }, "PAYROLL month")).toBe(true);
    expect(listSections({ conversations, background: bg, routineName, filter: "threads", query: "", now, archived: true }).needsYou).toEqual([]);
  });
});

describe("selection in the URL", () => {
  it("reads ?thread= and ?run=, ignoring anything malformed", () => {
    expect(selectionFromSearch("?thread=thr_0123456789abcdef")).toEqual({ kind: "thread", threadId: "thr_0123456789abcdef" });
    expect(selectionFromSearch("?run=run_0042")).toEqual({ kind: "run", runId: "run_0042" });
    expect(selectionFromSearch("?thread=evil%3Cscript%3E")).toEqual({ kind: "new" });
    expect(selectionFromSearch("")).toEqual({ kind: "new" });
  });

  it("writes it back on the page's own path, the export's trailing slash included, with the list's own keys", () => {
    expect(selectionHref("/app/agent", { kind: "thread", threadId: "thr_0123456789abcdef" })).toBe("/app/agent?thread=thr_0123456789abcdef");
    expect(selectionHref("/app/agent/", { kind: "run", runId: "run_0042" })).toBe("/app/agent/?run=run_0042");
    expect(selectionHref("/app/agent/", { kind: "new" })).toBe("/app/agent/");
    expect(selectionHref("/app/agent", { kind: "run", runId: "run_0042" }, { tab: "background", archived: null, from: "/app/payroll" })).toBe("/app/agent?run=run_0042&tab=background&from=%2Fapp%2Fpayroll");
    expect(selectionHref("/app/agent", { kind: "new" }, { tab: null })).toBe("/app/agent");
  });

  it("goes Back and Open in panel only to an app page other than this one", () => {
    expect(safeFrom("/app/payroll?run=pay_0001")).toBe("/app/payroll?run=pay_0001");
    expect(safeFrom("/app")).toBe("/app");
    for (const bad of ["https://evil.example/app", "//evil.example", "/apples", "/app/agent", "/app/agent/?thread=thr_x", "javascript:alert(1)", "/app\\evil", null, ""]) expect(safeFrom(bad)).toBeNull();
  });

  it("mints thread ids the API accepts", () => {
    const id = newThreadId();
    expect(id).toMatch(/^thr_[0-9a-f]{20}$/);
    expect(newThreadId()).not.toBe(id);
    expect(newThreadId((b) => b.fill(255))).toBe(`thr_${"ff".repeat(10)}`);
  });
});

describe("the shell", () => {
  it("lists Agent right after Inbox and keeps every other item and slug", () => {
    const main = NAV[0]!.items.map((i) => i.slug);
    expect(main).toEqual(["home", "inbox", "agent", "payroll", "people", "hiring", "offboarding"]);
    const agent = NAV[0]!.items[2]!;
    expect(agent).toMatchObject({ label: "Agent", href: "/app/agent" });
    expect(navGroups(true).flatMap((g) => g.items).map((i) => i.slug)).toContain("agent");
  });

  it("reads the breadcrumb Agent > conversation title", () => {
    expect(crumbs("/app/agent", "Off-cycle pay for Lena")).toEqual([{ label: "Agent", href: "/app/agent" }, { label: "Off-cycle pay for Lena" }]);
    expect(crumbs("/app/agent", null)).toEqual([{ label: "Agent", href: "/app/agent" }]);
    // Other list pages keep their one crumb whatever title is registered.
    expect(crumbs("/app/inbox", "Something")).toEqual([{ label: "Inbox", href: "/app/inbox" }]);
  });

  it("keeps the side panel closed by default on the Agent page only", () => {
    expect(isAgentPage("/app/agent")).toBe(true);
    expect(isAgentPage("/app/inbox")).toBe(false);
    expect(isAgentPage("/app/agents")).toBe(false);
  });
});

describe("between the panel and the page", () => {
  it("remembers the last app page, prefers ?from=, and opens the panel once on arrival", () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
    const g = globalThis as { window?: unknown };
    const had = g.window;
    g.window = { sessionStorage: storage };
    try {
      expect(returnPath(null)).toBe("/app");
      rememberAppPath("/app/time-off?tab=requests");
      rememberAppPath("/app/agent?thread=thr_0123456789abcdef");   // the Agent page itself is never the way back
      expect(returnPath(null)).toBe("/app/time-off?tab=requests");
      expect(returnPath("/app/payroll")).toBe("/app/payroll");
      expect(returnPath("https://evil.example")).toBe("/app/time-off?tab=requests");
      expect(consumeOpenInPanel()).toBe(false);
      requestOpenInPanel();
      expect(consumeOpenInPanel()).toBe(true);
      expect(consumeOpenInPanel()).toBe(false);
    } finally {
      g.window = had;
    }
  });
});

describe("a run is working only when its status says so", () => {
  it("queued and running work; a row with no status yet, and every settled status, do not", () => {
    expect(isWorking("queued")).toBe(true);
    expect(isWorking("running")).toBe(true);
    expect(isWorking(undefined), "no status yet: not working (history must not flash a Stop)").toBe(false);
    for (const s of ["waiting", "held", "done", "failed", "refused", "escalated", "expired", "cancelled"] as const) expect(isWorking(s), s).toBe(false);
  });
});
