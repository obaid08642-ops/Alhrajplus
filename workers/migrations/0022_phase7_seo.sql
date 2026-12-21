-- Phase 7 SEO/snapshots/cache. Country is partition key on every row;
-- snapshots/indexnow rows can never carry another country's URL.
CREATE TABLE seo_settings (
  country_code TEXT PRIMARY KEY REFERENCES countries(code),
  settings_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(settings_json)),
  updated_by TEXT REFERENCES users(id),
  updated_at INTEGER NOT NULL
);
CREATE TABLE seo_static_pages (
  country_code TEXT NOT NULL REFERENCES countries(code),
  slug TEXT NOT NULL CHECK (length(slug) BETWEEN 2 AND 80),
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (country_code, slug)
);
CREATE TABLE seo_guides (
  country_code TEXT NOT NULL REFERENCES countries(code),
  slug TEXT NOT NULL CHECK (length(slug) BETWEEN 2 AND 120),
  category_key TEXT,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (country_code, slug)
);
CREATE TABLE seo_snapshots (
  country_code TEXT NOT NULL REFERENCES countries(code),
  path TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  etag TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  generated_at INTEGER NOT NULL,
  PRIMARY KEY (country_code, path)
);
CREATE INDEX idx_seo_snapshots_country ON seo_snapshots(country_code, generated_at DESC);
CREATE TABLE indexnow_submissions (
  id TEXT PRIMARY KEY,
  country_code TEXT NOT NULL REFERENCES countries(code),
  url TEXT NOT NULL,
  url_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','submitted','failed','unconfigured')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error TEXT,
  created_at INTEGER NOT NULL,
  submitted_at INTEGER,
  UNIQUE (country_code, url_hash)
);
CREATE INDEX idx_indexnow_country_status ON indexnow_submissions(country_code, status, created_at);
CREATE TABLE share_opens (
  id TEXT PRIMARY KEY,
  country_code TEXT NOT NULL REFERENCES countries(code),
  share_id TEXT NOT NULL REFERENCES listing_shares(id) ON DELETE CASCADE,
  opened_at INTEGER NOT NULL
);
CREATE INDEX idx_share_opens_share ON share_opens(country_code, share_id, opened_at DESC);
