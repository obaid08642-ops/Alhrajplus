-- Alhrajplus D1 migration 0008: Phase 2 jobs slice (employers/entities
-- CRUD-lite, job applications apply/list/withdraw/status, screening
-- questions, saved resume, «وظيفة بلا رسوم» support data).
-- Numbering: after 0006 (discovery; search_synonyms already exists
-- there and is wired by src/search-expand.mjs — no new synonyms table)
-- and the parallel 0007 slice; statements here are independent of both.
--
-- 1. job_applications: country stamped from the applicant account,
--    UNIQUE(listing_id, applicant_id) makes duplicate apply idempotent
--    at the DB layer (route returns the existing row, never a second
--    application, never a fee). Triggers refuse any row whose country
--    differs from its listing, applicant or owner (DB-enforced
--    isolation, not app-only). Status includes 'withdrawn' (applicant
--    withdraw; legacy employer states submitted/viewed/shortlisted/
--    rejected/hired unchanged).
-- 2. employer_profiles: one CRUD-lite company card per user, country
--    must match the account country (trigger). The public employer
--    page still derives active job offers from listings; no invented
--    verification badge is stored.
-- 3. user_resumes: saved CV link reused on apply (legacy users.resume),
--    country must match the account country (trigger). URLs are
--    revalidated in the app layer on every read.
-- 4. listings.screening_questions_json: at most 2 employer questions
--    (app-enforced), contact-masked before storage.

CREATE TABLE job_applications (
  id                       TEXT PRIMARY KEY,
  country_code             TEXT NOT NULL REFERENCES countries(code),
  listing_id               TEXT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  applicant_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  owner_id                 TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  resume_url               TEXT,
  resume_file_name         TEXT NOT NULL DEFAULT '',
  cover_note               TEXT NOT NULL DEFAULT '',
  screening_questions_json TEXT NOT NULL DEFAULT '[]'
                           CHECK (json_valid(screening_questions_json)),
  screening_answers_json   TEXT NOT NULL DEFAULT '[]'
                           CHECK (json_valid(screening_answers_json)),
  status                   TEXT NOT NULL DEFAULT 'submitted'
                           CHECK (status IN ('submitted', 'viewed',
                                             'shortlisted', 'rejected',
                                             'hired', 'withdrawn')),
  status_history_json      TEXT NOT NULL DEFAULT '[]'
                           CHECK (json_valid(status_history_json)),
  created_at               INTEGER NOT NULL,
  updated_at               INTEGER NOT NULL,
  UNIQUE (listing_id, applicant_id),
  UNIQUE (id, country_code)
);
CREATE INDEX idx_job_applications_applicant
  ON job_applications(country_code, applicant_id, created_at DESC, id DESC);
CREATE INDEX idx_job_applications_owner
  ON job_applications(country_code, owner_id, created_at DESC, id DESC);
CREATE INDEX idx_job_applications_listing
  ON job_applications(country_code, listing_id, created_at DESC, id DESC);

CREATE TRIGGER trg_job_applications_country_insert
BEFORE INSERT ON job_applications
WHEN NOT EXISTS (
  SELECT 1 FROM listings l
   WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
     AND l.seller_id = NEW.owner_id
) OR NOT EXISTS (
  SELECT 1 FROM users u
   WHERE u.id = NEW.applicant_id AND u.country_code = NEW.country_code
) OR NOT EXISTS (
  SELECT 1 FROM users u
   WHERE u.id = NEW.owner_id AND u.country_code = NEW.country_code
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: job application country must match listing, applicant and owner');
END;

CREATE TRIGGER trg_job_applications_country_update
BEFORE UPDATE OF listing_id, applicant_id, owner_id, country_code
ON job_applications
WHEN NOT EXISTS (
  SELECT 1 FROM listings l
   WHERE l.id = NEW.listing_id AND l.country_code = NEW.country_code
     AND l.seller_id = NEW.owner_id
) OR NOT EXISTS (
  SELECT 1 FROM users u
   WHERE u.id = NEW.applicant_id AND u.country_code = NEW.country_code
) OR NOT EXISTS (
  SELECT 1 FROM users u
   WHERE u.id = NEW.owner_id AND u.country_code = NEW.country_code
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: job application country must match listing, applicant and owner');
END;

CREATE TABLE employer_profiles (
  user_id      TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL REFERENCES countries(code),
  company_name TEXT NOT NULL CHECK (length(trim(company_name)) BETWEEN 2 AND 120),
  about        TEXT NOT NULL DEFAULT '',
  employer_type TEXT,
  company_size TEXT,
  sector       TEXT,
  logo_url     TEXT,
  city_id      TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  UNIQUE (user_id, country_code)
);
CREATE INDEX idx_employer_profiles_country
  ON employer_profiles(country_code, updated_at DESC);

CREATE TRIGGER trg_employer_profiles_country_insert
BEFORE INSERT ON employer_profiles
WHEN NOT EXISTS (
  SELECT 1 FROM users u
   WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: employer profile country must match account country');
END;

CREATE TRIGGER trg_employer_profiles_country_update
BEFORE UPDATE OF user_id, country_code ON employer_profiles
WHEN NOT EXISTS (
  SELECT 1 FROM users u
   WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: employer profile country must match account country');
END;

CREATE TABLE user_resumes (
  user_id      TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL REFERENCES countries(code),
  url          TEXT NOT NULL,
  file_name    TEXT NOT NULL DEFAULT 'resume',
  mime_type    TEXT NOT NULL DEFAULT 'application/pdf',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  UNIQUE (user_id, country_code)
);

CREATE TRIGGER trg_user_resumes_country_insert
BEFORE INSERT ON user_resumes
WHEN NOT EXISTS (
  SELECT 1 FROM users u
   WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: resume country must match account country');
END;

CREATE TRIGGER trg_user_resumes_country_update
BEFORE UPDATE OF user_id, country_code ON user_resumes
WHEN NOT EXISTS (
  SELECT 1 FROM users u
   WHERE u.id = NEW.user_id AND u.country_code = NEW.country_code
)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: resume country must match account country');
END;

ALTER TABLE listings ADD COLUMN screening_questions_json TEXT NOT NULL
  DEFAULT '[]' CHECK (json_valid(screening_questions_json));
