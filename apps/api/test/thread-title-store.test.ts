// The database side of the conversation titles (src/agent/thread-title-store.ts): one claim per thread, a person's title
// never replaced, and rows of another company or person never written.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { agentRuns, agentThreads, closeDb, migrate, openDb, type Db } from "@weft/db";
import { createThreadTitleStore } from "../src/agent/thread-title-store";

const NOW = "2026-10-26T16:00:00.000Z";
const T = "thr_title00001";
let dir: string;
let db: Db;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "weft-title-"));
  db = openDb({ dataDir: dir });
  await migrate(db);
  await db.insert(agentRuns).values({
    id: "run_0001", companyId: "cmp_larkspur", kind: "main", threadId: T, onBehalfOf: "usr_dana", trigger: "chat", attended: true, provider: "openai", model: "m",
    effort: "low", cacheKey: "weft:main:chat:cmp_larkspur", status: "done", budgetJson: "{}", tokensJson: "{}", createdAt: NOW,
  });
});
afterEach(async () => { await closeDb(db); rmSync(dir, { recursive: true, force: true }); });

const row = async () => (await db.select().from(agentThreads).where(eq(agentThreads.id, T)).limit(1))[0];
const at = { threadId: T, companyId: "cmp_larkspur", ownerId: "usr_dana", now: NOW };

describe("the thread title store", () => {
  it("finds the person a run acted for, and none for an unknown run", async () => {
    const store = createThreadTitleStore(db);
    expect(await store.ownerOf("run_0001")).toBe("usr_dana");
    expect(await store.ownerOf("run_missing")).toBeNull();
  });

  it("claims once, then saves the agent's title on the person's own row", async () => {
    const store = createThreadTitleStore(db);
    expect(await store.claim(at)).toBe(true);
    expect(await store.claim(at)).toBe(false);
    expect(await store.save({ ...at, title: "Payroll cost by month" })).toBe(true);
    expect(await row()).toMatchObject({ title: "Payroll cost by month", titleSource: "ai", ownerId: "usr_dana", titleTriedAt: NOW });
  });

  it("never replaces a title the person gave the thread meanwhile", async () => {
    const store = createThreadTitleStore(db);
    expect(await store.claim(at)).toBe(true);
    await db.update(agentThreads).set({ title: "Mine", titleSource: "person" }).where(eq(agentThreads.id, T));
    expect(await store.save({ ...at, title: "Theirs" })).toBe(false);
    expect(await row()).toMatchObject({ title: "Mine", titleSource: "person" });
    expect(await store.claim(at)).toBe(false);
  });

  it("never writes a title on a row of the same thread id that is another company's or person's", async () => {
    const store = createThreadTitleStore(db);
    await db.insert(agentThreads).values({ id: T, companyId: "cmp_other", ownerId: "usr_other", createdAt: NOW, updatedAt: NOW });
    expect(await store.save({ ...at, title: "Theirs" })).toBe(false);
    expect(await store.save({ ...at, companyId: "cmp_other", title: "Theirs" })).toBe(false);
    expect(await store.claim(at)).toBe(false);
    expect(await row()).toMatchObject({ companyId: "cmp_other", ownerId: "usr_other", title: null, titleSource: null });
  });
});
