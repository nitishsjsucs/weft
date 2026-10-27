// The Agent page's conversation titles (UI revamp feature 4b; packages/contracts/src/ext/agent-threads.ts). After a
// conversation's first answer the runtime asks the model once for a short title (one small call, through the spend
// ledger, with no run of its own) and stores it on agent_threads. The call is claimed in the database first, so a
// thread is named at most once however many turns settle together, and a person's own title is never replaced. A
// provider that is not live (the scripted one, the instant resolver, templates) writes nothing: the list keeps the
// first question as the title. The brain never touches the database for this: the rows (who the run acted for, the
// claim, the stored title) sit behind a ThreadTitleStore that apps/api builds over the agent_threads table
// (apps/api/src/agent/thread-title-store.ts) and passes to the runtime.
import type { ModelProvider, ModelStepRequest, ModelStepResult, SpendLedger } from "@weft/contracts";
import { cleanThreadTitle, THREAD_TITLE_PROMPT, THREAD_TITLE_TOOL, threadTitleInput } from "../../contracts/src/ext/agent-threads";
import { reserveUsd, stepCostUsd, usdToMicros, type Prices } from "./cost";

/** The title call's output budget: room for a reasoning model's short think and one tool call. */
export const TITLE_OUTPUT_TOKENS = 600;
/** The title call's own time limit; a slow provider leaves the first question as the title. */
export const TITLE_TIMEOUT_MS = 20_000;

/** The title call's request: no run history, one tool, the question and the answer as data. */
export function titleRequest(input: { runId: string; model: string; companyId: string; question: string; answer: string; signal?: AbortSignal }): ModelStepRequest {
  return {
    runId: input.runId, agentKind: "main", model: input.model, frozenPrompt: THREAD_TITLE_PROMPT,
    tools: [{ name: THREAD_TITLE_TOOL.name, description: THREAD_TITLE_TOOL.description, parameters: THREAD_TITLE_TOOL.parameters as unknown as Record<string, unknown> }],
    toolChoice: { mode: "auto" }, history: [{ kind: "user", text: threadTitleInput(input.question, input.answer) }],
    effort: "low", maxOutputTokens: TITLE_OUTPUT_TOKENS, cacheKey: `weft:main:thread_title:${input.companyId}`,
    ...(input.signal ? { signal: input.signal } : {}),
  };
}

/** The title from the model's step: its set_title call, else its plain text; null when neither is usable. */
export function titleFromResult(res: ModelStepResult): string | null {
  if (res.stop !== "final" && res.stop !== "tool_calls") return null;
  const call = res.toolCalls.find((c) => c.name === THREAD_TITLE_TOOL.name);
  if (call) {
    try { return cleanThreadTitle((JSON.parse(call.argumentsJson) as { title?: unknown }).title); } catch { return null; }
  }
  return cleanThreadTitle(res.text);
}

/** The first "page:" line of a chat pack names the portal or a chat mention: those questions are not conversations. */
export function askedOffApp(pack: string): boolean {
  const head = pack.slice(0, pack.indexOf("\n<") >= 0 ? pack.indexOf("\n<") : pack.length);
  const page = /\npage: ([^\n]*)/.exec(head)?.[1] ?? "";
  return page.startsWith("employee portal") || page.startsWith("Tagged in a company chat thread");
}

/**
 * Where a conversation's title lives. The rows belong to the person a run acted for; the store is written by apps/api.
 * claim: true when this caller makes the thread's one title call (a thread that already has a title, the agent's or the
 * person's, or whose call was claimed, is left alone). save: stores the agent's title unless the person named the
 * thread meanwhile, and says whether it did.
 */
export interface ThreadTitleStore {
  /** The person a run acted for, or null when it has no row. */
  ownerOf(runId: string): Promise<string | null>;
  claim(input: { threadId: string; companyId: string; ownerId: string; now: string }): Promise<boolean>;
  save(input: { threadId: string; companyId: string; ownerId: string; title: string; now: string }): Promise<boolean>;
}

export interface ThreadTitleDeps { store: ThreadTitleStore; ledger: SpendLedger; now: () => string }

/**
 * Names a conversation after an answer: one call to `provider` (live only), its cost reserved and settled on the spend
 * ledger with no run id (the turn's own run cost is unchanged), and the cleaned title stored. Resolves to the stored
 * title, or null when nothing was written (not live, already named or claimed, a refused budget, an unusable reply).
 * Never throws: a title is never worth failing anything for.
 */
export async function nameThread(deps: ThreadTitleDeps & { provider: ModelProvider; prices: Prices }, input: { runId: string; companyId: string; threadId: string; question: string; answer: string }): Promise<string | null> {
  try {
    if (!deps.provider.live || !input.question.trim() || !input.answer.trim()) return null;
    const owner = await deps.store.ownerOf(input.runId);
    if (!owner) return null;
    if (!(await deps.store.claim({ threadId: input.threadId, companyId: input.companyId, ownerId: owner, now: deps.now() }))) return null;
    const req = titleRequest({ runId: input.runId, model: deps.provider.model, companyId: input.companyId, question: input.question, answer: input.answer, signal: AbortSignal.timeout(TITLE_TIMEOUT_MS) });
    const estInput = Math.ceil((req.frozenPrompt.length + JSON.stringify(req.history).length + JSON.stringify(req.tools).length) / 4);
    const sentOut = deps.provider.outputTokensFor?.(TITLE_OUTPUT_TOKENS) ?? TITLE_OUTPUT_TOKENS;
    const rsv = await deps.ledger.reserve({ runId: null, usdMicros: usdToMicros(reserveUsd(estInput, sentOut, deps.prices)), model: deps.provider.model, live: true });
    if (!rsv.ok) return null;
    let res: ModelStepResult;
    try {
      res = await deps.provider.step(req);
    } catch {
      await deps.ledger.settle(rsv.reservationId, 0);
      return null;
    }
    await deps.ledger.settle(rsv.reservationId, usdToMicros(stepCostUsd(res.usage, deps.prices)));
    const title = titleFromResult(res);
    if (!title) return null;
    return (await deps.store.save({ threadId: input.threadId, companyId: input.companyId, ownerId: owner, title, now: deps.now() })) ? title : null;
  } catch {
    return null;
  }
}
