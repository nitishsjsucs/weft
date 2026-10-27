// The Agent page's conversation titles, stored (packages/agent/src/thread-title.ts is the brain's side and never
// touches the database). The rows belong to the person a run acted for: the executor's run row for a live run, else
// the agent run row. A title is claimed first, so a thread is named at most once however many turns settle together,
// and a person's own title is never replaced.
import { and, eq, isNull } from "drizzle-orm";
import { agentRuns, agentThreads, execRuns, type Db } from "@weft/db";
import { lockedWrite, type ThreadTitleStore } from "@weft/agent";

export function createThreadTitleStore(db: Db): ThreadTitleStore {
  return {
    async ownerOf(runId) {
      const [er] = await db.select({ onBehalfOf: execRuns.onBehalfOf }).from(execRuns).where(eq(execRuns.id, runId)).limit(1);
      if (er?.onBehalfOf) return er.onBehalfOf;
      const [ar] = await db.select({ onBehalfOf: agentRuns.onBehalfOf }).from(agentRuns).where(eq(agentRuns.id, runId)).limit(1);
      return ar?.onBehalfOf ?? null;
    },
    claim: (input) => lockedWrite(async () => {
      await db.insert(agentThreads).values({ id: input.threadId, companyId: input.companyId, ownerId: input.ownerId, createdAt: input.now, updatedAt: input.now })
        .onConflictDoNothing({ target: agentThreads.id });
      const res = await db.update(agentThreads).set({ titleTriedAt: input.now })
        .where(and(eq(agentThreads.id, input.threadId), eq(agentThreads.companyId, input.companyId), eq(agentThreads.ownerId, input.ownerId), isNull(agentThreads.titleTriedAt), isNull(agentThreads.titleSource)));
      return (res as { rowsAffected?: number }).rowsAffected === 1;
    }),
    save: (input) => lockedWrite(async () => {
      const res = await db.update(agentThreads).set({ title: input.title, titleSource: "ai", updatedAt: input.now })
        .where(and(eq(agentThreads.id, input.threadId), eq(agentThreads.companyId, input.companyId), eq(agentThreads.ownerId, input.ownerId), isNull(agentThreads.titleSource)));
      return (res as { rowsAffected?: number }).rowsAffected === 1;
    }),
  };
}
