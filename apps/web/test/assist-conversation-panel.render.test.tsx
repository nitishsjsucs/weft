// The docked Weft agent panel as it renders a conversation (server-rendered, with the conversation state stubbed), in
// the revamp's turn anatomy (UI revamp features 2 and 4): a question asked at the cursor carries the red-orange arrow
// (no "Asked here" or "Asked at the pointer on ..." line), a task's label waits inside its closed work line, a woken
// task keeps its own quiet line and reads "Continuing" while it works, "Show me that" asked here offers its chips as
// "Pick one:" buttons, and Send becomes Stop only once the last run is known to be working (not while its row loads).
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { TID } from "@weft/contracts";
import { ASSIST_TID, CONVERSATION_TID, type ClosingChip } from "../../../packages/contracts/src/ext/assist";
import { CHAT_TURN_TID } from "../../../packages/contracts/src/ext/chat-turn";
import { CONVERSATION_COPY as C } from "../src/components/assist/copy";
import type { ThreadItem } from "../src/components/app/agent-context";

vi.mock("next/navigation", () => ({
  usePathname: () => "/app/people",
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));

const state: { thread: ThreadItem[] } = { thread: [] };
vi.mock("../src/components/app/agent-context", () => ({
  useAgent: () => ({
    open: true, setOpen: () => undefined, autoOpen: false, thread: state.thread, push: () => undefined, watch: () => undefined, clear: () => undefined,
    activeThreadId: "thr_0123456789abcdef0123", conversationTitle: "Who approves Lena's time off?", lastTurnAt: null, newConversation: () => "thr_x", adoptThread: () => undefined,
    beginTurn: () => undefined, addRun: () => undefined, replaceRun: () => undefined, resolveRun: (id: string) => id, setShape: () => undefined, pushError: () => undefined,
    background: [], focusTurn: null, requestFocus: () => undefined, taskDot: null, note: null, replyTask: false,
  }),
}));

const chip = (id: string, label: string): ClosingChip => ({ id, label, intent: "people.open", params: [], anchor: null } as unknown as ClosingChip);

async function render(thread: ThreadItem[]): Promise<string> {
  state.thread = thread;
  const { AgentPanel } = await import("../src/components/app/agent/agent-panel");
  return renderToStaticMarkup(<AgentPanel id="agent-panel" />);
}

describe("the panel's conversation", () => {
  it("offers several chips from \"show me that\" as Pick one:, and a Stop beside Send while the last turn works", async () => {
    const html = await render([
      { id: "1", kind: "user", text: "Who is on leave next week?", source: "panel", threadId: "thr_0123456789abcdef0123" },
      { id: "2", kind: "run", runId: "run_0001", source: "panel", threadId: "thr_0123456789abcdef0123" },
      { id: "3", kind: "user", text: "show me that", source: "panel", threadId: "thr_0123456789abcdef0123" },
      { id: "4", kind: "pick", chips: [chip("wrk_0001", "Lena Ortiz"), chip("wrk_0002", "Ruth Park")], threadId: "thr_0123456789abcdef0123" },
    ]);
    expect(html).toContain(`data-testid="${CONVERSATION_TID.pick}"`);
    expect(html).toContain("Pick one:");
    expect(html.match(new RegExp(`data-testid="${ASSIST_TID.chip}"`, "g"))).toHaveLength(2);
    expect(html).toContain("Show me Lena Ortiz");
    expect(html).toContain("Show me Ruth Park");
    // A run whose row has not arrived is not known to be working (history opened here must never flash a Stop or a
    // shimmer): Send stays Send, in the one place, and the turn's line is a neutral "Loading" with no timer.
    expect(html).not.toContain(`data-testid="${CONVERSATION_TID.stopTurn}"`);
    expect(html).toContain(`data-testid="${TID.agentSend}"`);
    expect(html.match(/data-tour="agent-send"/g)).toHaveLength(1);
    expect(html).toContain("Loading");
    expect(html).not.toContain("Starting");
    expect(html).not.toContain('data-slot="trace-line" data-status="running"');
    // Typed in the panel: no meta line under the question, no arrow in it.
    expect(html).not.toContain(C.askedHere);
    expect(html).not.toContain(`data-testid="${CONVERSATION_TID.turnMeta}"`);
    expect(html).not.toContain(`data-testid="${CHAT_TURN_TID.askedAtPointer}"`);
    // One quiet work line per run, closed: its steps (and Open full run) are not on the page until it opens.
    expect(html.match(new RegExp(`data-testid="${CHAT_TURN_TID.workLine}"`, "g"))).toHaveLength(1);
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain(`data-testid="${CHAT_TURN_TID.workRun}"`);
    expect(html).not.toMatch(/>Done<|Ran \d+ tools?|>Open run/);
  });

  it("a turn this tab just sent reads as working before its row arrives; one it saw finish stays settled-looking, never live", async () => {
    const { knownRunStatus, noteRunStatus } = await import("../src/lib/api/sse");
    // addRun (and the Agent page's send) note a run the API just accepted as queued.
    noteRunStatus("run_0101", "queued");
    const sent = await render([
      { id: "1", kind: "user", text: "Compare the last three pay runs", source: "panel", threadId: "thr_0123456789abcdef0123" },
      { id: "2", kind: "run", runId: "run_0101", source: "panel", threadId: "thr_0123456789abcdef0123", shape: "pending" },
    ]);
    expect(sent, "the live line with its shimmer at once").toContain('data-slot="trace-line" data-status="running"');
    expect(sent).not.toContain("Loading");
    // A watch read it as done: a later mount (View more details, the panel reopened) never shows it live again.
    noteRunStatus("run_0101", "done");
    expect(knownRunStatus("run_0101")).toBe("done");
    const later = await render([
      { id: "1", kind: "user", text: "Compare the last three pay runs", source: "panel", threadId: "thr_0123456789abcdef0123" },
      { id: "2", kind: "run", runId: "run_0101", source: "panel", threadId: "thr_0123456789abcdef0123", shape: "long" },
    ]);
    expect(later).not.toContain('data-slot="trace-line" data-status="running"');
    expect(later).not.toContain(`data-testid="${CONVERSATION_TID.stopTurn}"`);
    expect(later).not.toContain("Starting");
  });

  it("a task row is titled with its question, and a woken task says so on its own line, not as its title", async () => {
    const html = await render([
      { id: "1", kind: "user", text: "Pay the contractors for October", source: "cursor", threadId: "thr_0123456789abcdef0123" },
      { id: "2", kind: "run", runId: "run_0002", task: true, label: "Pay the contractors for October", source: "cursor", threadId: "thr_0123456789abcdef0123" },
      { id: "3", kind: "run", runId: "run_0003", task: true, label: "Pay the contractors for October", woken: true, threadId: "thr_0123456789abcdef0123" },
    ]);
    // Under its question the task's label is inside the closed work line, never a line of its own.
    expect(html).not.toContain("Weft task: Pay the contractors for October");
    expect(html).not.toContain(`Weft task: ${C.taskWoken}`);
    expect(html).toContain(`data-testid="${CONVERSATION_TID.woken}"`);
    expect(html).toContain(C.taskWoken);
    // Asked at the cursor: the arrow inside the bubble names where (no page known here), in place of the meta line.
    expect(html).toContain(`data-testid="${CHAT_TURN_TID.askedAtPointer}"`);
    expect(html).toContain('data-label="Asked at the pointer"');
    expect(html).toContain(", asked at the pointer");
    expect(html).not.toContain(`data-testid="${CONVERSATION_TID.turnMeta}"`);
    // Before its row arrives a task's work line is the same neutral line as any turn's: no live "Starting" or "Continuing".
    expect(html).not.toContain("Starting…");
    expect(html).not.toContain("Continuing…");
    // A task has its own Stop task: the composer keeps Send (inert while the task works, its tooltip says why).
    expect(html).not.toContain(`data-testid="${CONVERSATION_TID.stopTurn}"`);
    expect(html).toContain(`data-testid="${TID.agentSend}"`);
  });
});
