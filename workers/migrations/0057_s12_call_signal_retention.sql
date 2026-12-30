-- S12: indexes for the periodic SDP/ICE retention sweep in
-- workers/src/index.ts cleanupDb (hourly/daily cron). call_signals
-- payloads contain SDP/ICE (IP addresses); the sweep deletes signals
-- of terminal calls 1h after end and any signal older than 24h.
-- Without these, each sweep is a table scan on both tables.
CREATE INDEX IF NOT EXISTS idx_call_signals_created
  ON call_signals(created_at);
CREATE INDEX IF NOT EXISTS idx_calls_state_ended
  ON calls(state, ended_at);
