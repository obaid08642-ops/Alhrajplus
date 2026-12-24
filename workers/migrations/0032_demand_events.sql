-- 0032: seller-demand signal store (workers/D1 parity with backend
-- demand_signal.py + demand_dispatch.py). Zero-result searches with a
-- validated category land in demand_events (searcher = salted hash
-- only, never a user id); the hourly cron sweep aggregates them
-- (>=5 distinct searchers, 7-day window, country-isolated) and
-- notifies category followers, honouring the per-(seller, signal)
-- cooldown in demand_signal_sent.
-- Retention: D1/SQLite has no TTL index, so expiry is the cron
-- retention delete in workers/src/index.ts (cleanupDb), served by
-- idx_demand_events_created / idx_demand_signal_sent_created below:
-- events older than 14 days (2x the 7-day aggregation window) and
-- cooldown rows older than 30 days (10x the 3-day cooldown) are
-- deleted in bounded batches. Apply BEFORE deploying code that
-- writes these tables; the writers/sweep fail soft (logged) on a
-- partial deploy where the tables are absent.
CREATE TABLE demand_events (
  id            TEXT PRIMARY KEY,
  country_code  TEXT NOT NULL,
  category      TEXT NOT NULL,  -- categories.slug in country_code
  city          TEXT,
  term          TEXT NOT NULL,
  searcher_hash TEXT NOT NULL,  -- salted SHA-256 prefix, never a user id
  created_at    INTEGER NOT NULL  -- epoch ms
);
-- Sweep read: last-7-days window per country/category.
CREATE INDEX idx_demand_events_sweep
  ON demand_events(country_code, category, created_at DESC);
-- Retention delete scan (oldest first).
CREATE INDEX idx_demand_events_created
  ON demand_events(created_at);

CREATE TABLE demand_signal_sent (
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  signal_key   TEXT NOT NULL,
  country_code TEXT NOT NULL,
  created_at   INTEGER NOT NULL,  -- epoch ms of last send
  PRIMARY KEY (user_id, signal_key)
);
CREATE INDEX idx_demand_signal_sent_created
  ON demand_signal_sent(created_at);
