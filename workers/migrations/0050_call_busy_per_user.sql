-- Per-user call busy guard (2026-12-29).
--
-- Busy was enforced only per conversation (uq_calls_ringing_convo), so
-- a call started from another conversation rang on top of a live call,
-- and a caller already talking could start a second call. The engine
-- (chat-engine.ts activeCallForUsers) now answers a clean 409
-- call_peer_busy / call_self_busy in the normal path; these triggers
-- are the atomic backstop for two starts racing in different
-- conversation Durable Objects, where neither pre-check can see the
-- other insert yet. The engine catches the abort, re-checks, and
-- answers the same busy 409 -- never a 500.
--
-- Staleness mirrors the engine exactly, so a crashed client can never
-- lock anyone out: ringing older than the 45s ring timeout and
-- accepted older than 12h do not count as busy (the engine sweeps
-- them to missed/ended on next touch).
--
-- Apply before or with the workers code that contains the busy guard:
-- the code is correct without this migration (pre-check only), and
-- this migration without the code would abort a busy insert with a
-- raw error instead of ringing -- still no double-ring.

CREATE INDEX IF NOT EXISTS idx_calls_active_caller
  ON calls(country_code, caller_id)
  WHERE state IN ('ringing', 'accepted');
CREATE INDEX IF NOT EXISTS idx_calls_active_callee
  ON calls(country_code, callee_id)
  WHERE state IN ('ringing', 'accepted');

CREATE TRIGGER IF NOT EXISTS trg_calls_busy_insert
BEFORE INSERT ON calls
WHEN NEW.state = 'ringing' AND EXISTS (
  SELECT 1 FROM calls c
  WHERE c.country_code = NEW.country_code
    AND c.id <> NEW.id
    AND (c.caller_id IN (NEW.caller_id, NEW.callee_id)
      OR c.callee_id IN (NEW.caller_id, NEW.callee_id))
    AND (
      (c.state = 'ringing'
        AND c.created_at > CAST(strftime('%s', 'now') AS INTEGER) * 1000 - 45000)
      OR (c.state = 'accepted'
        AND COALESCE(c.answered_at, c.created_at)
          > CAST(strftime('%s', 'now') AS INTEGER) * 1000 - 43200000)
    )
)
BEGIN
  SELECT RAISE(ABORT, 'call_busy');
END;

CREATE TRIGGER IF NOT EXISTS trg_calls_busy_accept
BEFORE UPDATE OF state ON calls
WHEN NEW.state = 'accepted' AND OLD.state = 'ringing' AND EXISTS (
  SELECT 1 FROM calls c
  WHERE c.country_code = NEW.country_code
    AND c.id <> NEW.id
    AND c.state = 'accepted'
    AND (c.caller_id IN (NEW.caller_id, NEW.callee_id)
      OR c.callee_id IN (NEW.caller_id, NEW.callee_id))
    AND COALESCE(c.answered_at, c.created_at)
      > CAST(strftime('%s', 'now') AS INTEGER) * 1000 - 43200000
)
BEGIN
  SELECT RAISE(ABORT, 'call_busy');
END;
