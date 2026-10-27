-- The Agent page's Delete (Nitish 2026-10-27, contracts ext/agent-threads.ts): a conversation the person deleted leaves
-- every list, Archived included, and no longer opens. Its runs stay in the audit log, as an archived conversation's do
-- (the action log is append-only). Additive only; agent_threads is empty on every seeded world, so no digest changes.
ALTER TABLE `agent_threads` ADD `deleted_at` text;
