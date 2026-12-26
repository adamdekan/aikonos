-- 067_llm_usage_session_index.sql
--
-- A chat shows its own usage and asks for it after every answer. That query
-- (UsageEventRepo.SessionTotals) filters on session_id, which no index covered,
-- so each one read all of the tenant's usage events.

CREATE INDEX IF NOT EXISTS llm_usage_events_tenant_session
    ON llm_usage_events(tenant_id, session_id);

INSERT INTO schema_migrations (version, description)
VALUES ('067', 'llm_usage_events: index for the usage of one chat')
ON CONFLICT (version) DO NOTHING;
