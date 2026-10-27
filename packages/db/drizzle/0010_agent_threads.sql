-- The Agent page's conversations (UI revamp feature 4b, packages/contracts/src/ext/agent-threads.ts): one row per
-- conversation thread that has a stored title or was archived. A thread still lives on agent_runs.thread_id; this row
-- only adds what the person or the agent gave it: the short title written once after its first answer (title_source
-- 'ai') or the person's own name for it ('person'), when the one title call was claimed, and when it was archived
-- (hidden from the list, every run kept for the audit log). Additive only. Empty on every seeded world, so the world
-- digest skips the table while it is empty (packages/seed/src/digest.ts) and the base digest and every pinned eval
-- digest stay the same.
CREATE TABLE `agent_threads` (
	`id` text PRIMARY KEY NOT NULL,
	`company_id` text NOT NULL,
	`owner_id` text NOT NULL,
	`title` text,
	`title_source` text,
	`title_tried_at` text,
	`archived_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `agent_threads_owner` ON `agent_threads` (`company_id`,`owner_id`);
