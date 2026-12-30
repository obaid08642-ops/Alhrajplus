-- U-018/U-038 (2026-12-30): server-computed dHash provenance and
-- privacy-region counts. The Worker now decodes PNG/JPEG bytes it
-- already reads back from R2 (pure-JS decoder, no paid service)
-- and computes the perceptual hash itself, overriding any
-- client-supplied value; dhash_source records which. 'server'
-- hashes are unforgeable by the uploader; 'client' hashes (WebP
-- or undecodable bytes, old rows) stay a weaker observation and
-- never alone prove a cross-seller duplicate. privacy_faces /
-- privacy_plates are classical-heuristic region COUNTS detected
-- on the decoded pixels at upload-complete (warning/review
-- signal only, never a block, never auto-ban); NULL = not
-- observed (undecodable). Counts only: no regions, no biometrics,
-- no face templates are stored. Apply before deploying code that
-- reads them; read/write paths fail open on a pre-0071 D1.
ALTER TABLE media_assets ADD COLUMN dhash_source TEXT
  CHECK (dhash_source IS NULL OR dhash_source IN ('server', 'client'));
ALTER TABLE media_assets ADD COLUMN privacy_faces INTEGER
  CHECK (privacy_faces IS NULL OR privacy_faces >= 0);
ALTER TABLE media_assets ADD COLUMN privacy_plates INTEGER
  CHECK (privacy_plates IS NULL OR privacy_plates >= 0);
