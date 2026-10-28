// The Agent page's conversations, stored (UI revamp feature 4b; packages/contracts/src/ext/agent-threads.ts): a
// thread's title and archive mark from agent_threads, the person's own rename and archive, and how many changes each
// listed run filed that still wait for a decision. A thread with no agent_threads row has neither: the list titles it
// by its first question and shows it. The title the agent writes after the first answer comes from the runtime
// (packages/agent/src/thread-title.ts); a person's title is never replaced by it.
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { agentThreads, proposals, withWriteLock, type Db } from "@weft/db";
import { auditScopeFor, proposalVisible } from "@weft/core";
import { NotFound } from "@weft/contracts";
import type { AgentThreadMeta, AgentThreadUpdate } from "../../../../packages/contracts/src/ext/agent-threads";
import { cleanPersonTitle } from "../../../../packages/contracts/src/ext/agent-threads";

type Row = typeof agentThreads.$inferSelect;
const metaOf = (r: Row): AgentThreadMeta => ({
  id: r.id, title: r.title, titleSource: r.titleSource === "ai" || r.titleSource === "person" ? r.titleSource : null, archivedAt: r.archivedAt,
  ...(r.deletedAt ? { deletedAt: r.deletedAt } : {}),
});

/** The stored facts of the person's threads among `ids` (threads with no row are absent). */
export async function threadMetaFor(db: Db, companyId: string, ownerId: string, ids: readonly string[]): Promise<Map<string, AgentThreadMeta>> {
  const out = new Map<string, AgentThreadMeta>();
  const want = [...new Set(ids)];
  if (!want.length) return out;
  const rows = await db.select().from(agentThreads).where(and(eq(agentThreads.companyId, companyId), eq(agentThreads.ownerId, ownerId), inArray(agentThreads.id, want)));
  for (const r of rows) out.set(r.id, metaOf(r));
  return out;
}

/** The ids of the person's archived threads (a deleted one is not among them: it is in `deleted`). */
export async function archivedThreads(db: Db, companyId: string, ownerId: string): Promise<Set<string>> {
  const rows = await db.select({ id: agentThreads.id }).from(agentThreads)
    .where(and(eq(agentThreads.companyId, companyId), eq(agentThreads.ownerId, ownerId), isNotNull(agentThreads.archivedAt), isNull(agentThreads.deletedAt)));
  return new Set(rows.map((r) => r.id));
}

/** The ids of the person's deleted threads: in no list, and their runs do not open as a conversation. */
export async function deletedThreads(db: Db, companyId: string, ownerId: string): Promise<Set<string>> {
  const rows = await db.select({ id: agentThreads.id }).from(agentThreads)
    .where(and(eq(agentThreads.companyId, companyId), eq(agentThreads.ownerId, ownerId), isNotNull(agentThreads.deletedAt)));
  return new Set(rows.map((r) => r.id));
}

/**
 * A person renames, archives or deletes their own thread (the caller has checked it is theirs). A title of null goes back to the
 * first question (the agent writes its title once, so it never comes back). Archive hides the thread from the list;
 * its runs stay in the audit log, and archived false brings it back. Thread ids are the client's and global, so a row
 * of the same id that belongs to another company or person is never read back: that thread is not found.
 */
export async function updateThread(db: Db, input: { companyId: string; ownerId: string; threadId: string; now: string; update: AgentThreadUpdate }): Promise<AgentThreadMeta> {
  const { companyId, ownerId, threadId, now, update } = input;
  const set: Partial<typeof agentThreads.$inferInsert> = { updatedAt: now };
  if (update.title !== undefined) {
    const title = update.title === null ? null : cleanPersonTitle(update.title);
    set.title = title;
    set.titleSource = title ? "person" : null;
  }
  if (update.archived !== undefined) set.archivedAt = update.archived ? now : null;
  // Delete is for good: the mark is set once and kept (the runs stay in the audit log; nothing here removes them).
  if (update.deleted === true) set.deletedAt = now;
  await withWriteLock(async () => {
    await db.insert(agentThreads).values({ id: threadId, companyId, ownerId, createdAt: now, updatedAt: now })
      .onConflictDoNothing({ target: agentThreads.id });
    // A cleared title also marks the one title call as made, so the agent never names a thread the person un-named.
    await db.update(agentThreads).set({ ...set, ...(update.title !== undefined ? { titleTriedAt: now } : {}) })
      .where(and(eq(agentThreads.id, threadId), eq(agentThreads.companyId, companyId), eq(agentThreads.ownerId, ownerId)));
  });
  const [row] = await db.select().from(agentThreads)
    .where(and(eq(agentThreads.id, threadId), eq(agentThreads.companyId, companyId), eq(agentThreads.ownerId, ownerId))).limit(1);
  if (!row) throw new NotFound(`No conversation ${threadId}`);
  return metaOf(row);
}

/** How many changes each run filed that still wait for a decision `viewerId` can see (their Inbox's own rule). */
export async function pendingByRun(db: Db, companyId: string, viewerId: string | null, runIds: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const ids = [...new Set(runIds)];
  if (!ids.length) return out;
  const rows = await db.select().from(proposals).where(and(eq(proposals.companyId, companyId), eq(proposals.status, "pending"), inArray(proposals.proposerRunId, ids)));
  if (!rows.length) return out;
  const scope = await auditScopeFor(db, companyId, viewerId);
  for (const p of rows) {
    if (!p.proposerRunId || !proposalVisible(scope, p)) continue;
    out.set(p.proposerRunId, (out.get(p.proposerRunId) ?? 0) + 1);
  }
  return out;
}
