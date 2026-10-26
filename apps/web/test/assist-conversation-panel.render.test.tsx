// The docked Weft agent panel as it renders a conversation (server-rendered, with the conversation state stubbed): a
// task row titled with its question, a woken task's own quiet line under its title and its state in the spec's words,
// "Show me that" asked here with several chips offered as "Pick one:", and a Stop beside Send while the last turn
// works (the Send tooltip names it).
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { TID } from "@weft/contracts";
import { ASSIST_TID, CONVERSATION_TID, type ClosingChip } from "../../../packages/contracts/src/ext/assist";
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
    // The run has not reported yet, so it works: Send waits, and the Stop its tooltip names is there.
    expect(html).toContain(`title="${C.sendWait}"`);
    expect(html).toContain(`data-testid="${CONVERSATION_TID.stopTurn}"`);
    expect(html).toContain(`data-testid="${TID.agentSend}"`);
  });

  it("a task row is titled with its question, and a woken task says so on its own line, not as its title", async () => {
    const html = await render([
      { id: "1", kind: "user", text: "Pay the contractors for October", source: "cursor", threadId: "thr_0123456789abcdef0123" },
      { id: "2", kind: "run", runId: "run_0002", task: true, label: "Pay the contractors for October", source: "cursor", threadId: "thr_0123456789abcdef0123" },
      { id: "3", kind: "run", runId: "run_0003", task: true, label: "Pay the contractors for October", woken: true, threadId: "thr_0123456789abcdef0123" },
    ]);
    expect(html).toContain("Weft task: Pay the contractors for October");
    expect(html).not.toContain(`Weft task: ${C.taskWoken}`);
    expect(html).toContain(`data-testid="${CONVERSATION_TID.woken}"`);
    expect(html).toContain(C.taskWoken);
    // Before its first frame a task reads as working; a woken one as continuing.
    expect(html).toContain("Continuing...");
    // A task has its own Stop task: no second Stop beside Send.
    expect(html).not.toContain(`data-testid="${CONVERSATION_TID.stopTurn}"`);
  });
});
