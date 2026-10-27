// The panel's Recent answers (UI revamp feature 4b: archive hides a conversation): it reads the conversation filter
// (trigger=chat, which the server already leaves archived threads out of) and drops any row whose thread is archived,
// so an answer from a conversation archived on the Agent page is never listed and opening one cannot make it active.
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const asked: { path: string; opts: unknown }[] = [];
const rows = [
  { id: "run_live", trigger: "chat", summary: "Payroll for Nov 1 is a draft.", createdAt: "2026-10-26T10:00:00.000Z", threadId: "thr_live", thread: { archivedAt: null } },
  { id: "run_archived", trigger: "chat", summary: "Caleb's sick leave is approved.", createdAt: "2026-10-26T11:00:00.000Z", threadId: "thr_gone", thread: { archivedAt: "2026-10-26T12:00:00.000Z" } },
  { id: "run_routine", trigger: "routine", summary: "The weekly report went out.", createdAt: "2026-10-26T09:00:00.000Z", threadId: null, thread: null },
];
vi.mock("@/lib/api/hooks", () => ({
  useGet: (path: string, opts: unknown) => { asked.push({ path, opts }); return { data: { data: rows } }; },
}));

const { PanelStart } = await import("../src/components/app/agent/panel-start");

describe("the panel's Recent answers", () => {
  it("read trigger=chat and never list an archived conversation's answer", () => {
    const html = renderToStaticMarkup(<PanelStart pathname="/app" onAsk={() => {}} onOpen={() => {}} />);
    expect(asked.at(-1)).toEqual({ path: "/v1/agent/runs", opts: { query: { trigger: "chat", limit: 100 }, enabled: true } });
    expect(html).toContain("Payroll for Nov 1 is a draft");
    expect(html, "an archived conversation's answer is not listed").not.toContain("sick leave");
    expect(html, "a routine run is not a conversation answer").not.toContain("weekly report");
    expect(html.match(/data-testid="agent-recent-run"/g)?.length).toBe(1);
  });
});
