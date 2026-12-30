-- U-017: immutable server-captured report context snapshot.
-- JSON whitelist built in workers/src/report-context.mjs (kind,
-- target/listing/author ids, masked title/text/question/answer,
-- status/price at capture time, captured_at). Shown to the human
-- reviewer and to the reporter in "my reports"; never client-
-- supplied, never updated after insert, no auto-ban attached.
-- Pre-0071 rows stay NULL (honest "no snapshot", never backfilled
-- from possibly-edited current content).
ALTER TABLE reports ADD COLUMN context_snapshot_json TEXT
  CHECK (context_snapshot_json IS NULL OR (
    length(context_snapshot_json) <= 4000
    AND json_valid(context_snapshot_json)));
