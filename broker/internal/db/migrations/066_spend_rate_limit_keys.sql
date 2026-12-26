-- 066_spend_rate_limit_keys.sql
-- One key per subject for spend and rate limits. Before this release three
-- mismatches let calls past their limits; the code now agrees on the keys, and
-- this brings stored rows in line with it:
--   * chat usage was booked under 'agent:<uuid>' while caps and policies use the
--     bare agent uuid;
--   * provider rate limits were checked against the endpoint hostname while
--     usage is booked under the provider id;
--   * models priced only through the legacy USD-per-token fields (every provider
--     created from the seed file) were metered at $0.
-- Every statement matches only old-form rows, so a second run changes nothing.

-- Counters: fold the prefixed rows into the bare ones.
WITH moved AS (
    DELETE FROM llm_spend_counters
    WHERE agent_id LIKE 'agent:%'
    RETURNING *
)
INSERT INTO llm_spend_counters AS c
    (tenant_id, user_id, agent_id, period_start, cost_micros, tokens_in, tokens_out, updated_at)
SELECT tenant_id, user_id, substr(agent_id, 7), period_start, cost_micros, tokens_in, tokens_out, updated_at
FROM moved
ON CONFLICT (tenant_id, user_id, agent_id, period_start) DO UPDATE SET
    cost_micros = c.cost_micros + EXCLUDED.cost_micros,
    tokens_in   = c.tokens_in + EXCLUDED.tokens_in,
    tokens_out  = c.tokens_out + EXCLUDED.tokens_out,
    updated_at  = GREATEST(c.updated_at, EXCLUDED.updated_at);

UPDATE llm_usage_events SET agent_id = substr(agent_id, 7) WHERE agent_id LIKE 'agent:%';

-- Caps: where both forms exist, the lower cap wins.
WITH moved AS (
    DELETE FROM spend_caps
    WHERE scope = 'agent' AND subject_id LIKE 'agent:%'
    RETURNING *
)
INSERT INTO spend_caps AS c (tenant_id, scope, subject_id, cap_micros, created_by, created_at, updated_at)
SELECT tenant_id, scope, substr(subject_id, 7), cap_micros, created_by, created_at, updated_at
FROM moved
ON CONFLICT (tenant_id, scope, subject_id) DO UPDATE SET
    cap_micros = LEAST(c.cap_micros, EXCLUDED.cap_micros);

-- Provider policies written with a hostname (the only form that had any effect):
-- one policy per provider on that host. A policy already set for the id wins.
WITH hosts AS (
    SELECT tenant_id, id, lower(substring(endpoint FROM '^[a-zA-Z]+://([^/:?#]+)')) AS host
    FROM llm_providers
)
INSERT INTO rate_limit_policies (tenant_id, agent_id, provider, rpm_limit, tpm_limit, created_by, created_at, updated_at)
SELECT p.tenant_id, p.agent_id, h.id, p.rpm_limit, p.tpm_limit, p.created_by, p.created_at, p.updated_at
FROM rate_limit_policies p
JOIN hosts h ON h.tenant_id = p.tenant_id AND h.host = lower(p.provider)
WHERE NOT EXISTS (
    SELECT 1 FROM llm_providers lp WHERE lp.tenant_id = p.tenant_id AND lp.id = p.provider
)
ON CONFLICT DO NOTHING;

DELETE FROM rate_limit_policies p
USING llm_providers h
WHERE h.tenant_id = p.tenant_id
  AND lower(substring(h.endpoint FROM '^[a-zA-Z]+://([^/:?#]+)')) = lower(p.provider)
  AND NOT EXISTS (
    SELECT 1 FROM llm_providers lp WHERE lp.tenant_id = p.tenant_id AND lp.id = p.provider
  );

-- Pricing: carry the legacy per-token price into the per-model record costing
-- reads. Skips models that have one and providers with a flat price, which an
-- admin set on purpose.
UPDATE llm_providers p
SET models = (
    SELECT jsonb_agg(
        CASE WHEN COALESCE(m -> 'pricing', 'null'::jsonb) = 'null'::jsonb
              AND (COALESCE((m ->> 'priceIn')::numeric, 0) > 0 OR COALESCE((m ->> 'priceOut')::numeric, 0) > 0)
        THEN m || jsonb_build_object('pricing', jsonb_build_object(
            'unit', 'per_mtok',
            'in_micros', round(COALESCE((m ->> 'priceIn')::numeric, 0) * 1e12)::bigint,
            'out_micros', round(COALESCE((m ->> 'priceOut')::numeric, 0) * 1e12)::bigint,
            'cache_read_micros', round(COALESCE((m ->> 'priceCacheRead')::numeric, 0) * 1e12)::bigint,
            'cache_write_micros', round(COALESCE((m ->> 'priceCacheWrite')::numeric, 0) * 1e12)::bigint))
        ELSE m END ORDER BY ord)
    FROM jsonb_array_elements(p.models) WITH ORDINALITY AS e(m, ord)
)
WHERE p.price_in_micros_per_mtok = 0
  AND p.price_out_micros_per_mtok = 0
  AND jsonb_typeof(p.models) = 'array'
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(p.models) AS m
    WHERE COALESCE(m -> 'pricing', 'null'::jsonb) = 'null'::jsonb
      AND (COALESCE((m ->> 'priceIn')::numeric, 0) > 0 OR COALESCE((m ->> 'priceOut')::numeric, 0) > 0)
  );

INSERT INTO schema_migrations (version, description)
VALUES ('066', 'spend and rate limits: one key per agent and provider, seeded model prices')
ON CONFLICT (version) DO NOTHING;
