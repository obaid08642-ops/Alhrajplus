-- S16 AI listing/assistant: durable per-actor daily quota, usage
-- accounting and idempotency on the existing ai_usage_events ledger
-- (0020). No sensitive content is stored: actor is a SHA-256 hash,
-- request_hash is a SHA-256 of the canonical request (never the
-- photo/text), and outcome/latency/model/feature are operational
-- metadata only. Free for users; this caps platform provider cost.
ALTER TABLE ai_usage_events ADD COLUMN actor_hash TEXT
  CHECK (actor_hash IS NULL OR length(actor_hash) = 64);
ALTER TABLE ai_usage_events ADD COLUMN outcome TEXT NOT NULL DEFAULT 'success'
  CHECK (outcome IN ('reserved', 'success', 'provider_error',
                     'provider_429', 'invalid_response', 'tool_only'));
ALTER TABLE ai_usage_events ADD COLUMN idempotency_key TEXT
  CHECK (idempotency_key IS NULL OR length(idempotency_key) BETWEEN 8 AND 128);
ALTER TABLE ai_usage_events ADD COLUMN request_hash TEXT
  CHECK (request_hash IS NULL OR length(request_hash) = 64);
ALTER TABLE ai_usage_events ADD COLUMN latency_ms INTEGER
  CHECK (latency_ms IS NULL OR latency_ms >= 0);

-- One provider call per (country, actor, feature, idempotency key):
-- a retried request can never double-spend provider quota.
CREATE UNIQUE INDEX uq_ai_usage_idempotency
  ON ai_usage_events(country_code, actor_hash, feature, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND actor_hash IS NOT NULL;
-- Daily quota count per actor/feature.
CREATE INDEX idx_ai_usage_actor_day
  ON ai_usage_events(country_code, actor_hash, feature, created_at DESC);
