-- Narrated tasks (packages/contracts/src/ext/present.ts): agent_runs.mode is 'task' for a chat run that waits for the
-- cards it filed and continues once a person decides them, and NULL for every other run. Additive only. NULL on every
-- seeded row, so the world digest leaves the column out while it is NULL (packages/seed/src/digest.ts) and the base
-- digest and every pinned eval digest stay the same.
ALTER TABLE `agent_runs` ADD `mode` text;
