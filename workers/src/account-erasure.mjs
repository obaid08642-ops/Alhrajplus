// Account hard-delete finalization (2026-12-29 lane B).
//
// Gap this closes: POST /auth/request-account-deletion only
// soft-deletes (status='deleted', deleted_at, sessions revoked) and
// the web+mobile clients promise "reviewed by administration within
// 48 hours" -- but there was no admin queue, no finalization
// endpoint and no purge job, so email/phone/name/profile,
// identities, listings, chat bodies, media rows and the R2 objects
// behind them were retained forever. Store account-deletion rules
// and basic erasure compliance need the second half to exist.
//
// Model: erasure is eligible 48h after the deletion request (the
// exact window the clients already promise), or immediately when an
// admin finalizes it from the deletion queue. The hourly cron sweep
// erases due accounts in bounded batches; the admin endpoint erases
// one account on demand. Both call eraseAccount().
//
// What erasure does, in order:
//   1. Collect the user's R2 object keys (media_assets main+thumb,
//      KYC document keys) and delete the bytes FIRST. If keys exist
//      but no bucket is bound, or a delete fails, erasure aborts
//      before touching the database -- never claim erased while the
//      photos/documents still exist. R2 delete is idempotent, so a
//      retry after a later DB failure is safe.
//   2. One D1 batch (transaction): delete purely personal rows
//      (identities, sessions, tokens, MFA, push, preferences,
//      favorites, searches, follows/blocks, drafts, KYC, resumes,
//      storefront, referrals, notifications, presence, ...), scrub
//      shared rows in place so the counterpart keeps a coherent
//      thread (listings, messages, comments, questions, support,
//      deal/trade/offer free text), scrub audit/report details, and
//      tombstone the users row (display_name='', email/phone/avatar/
//      profile/ban/verification fields cleared, erased_at stamped).
//      The tombstone keeps only id + country + status so coins
//      ledger, audit history and counterpart conversations keep
//      referential integrity with zero personal data.
//   3. The same batch inserts an audit_log row (actor admin/cron,
//      counts only, never personal data).
//
// Country isolation: when a country is supplied (admin path) a user
// from another country is indistinguishable from a missing user.
// The cron sweep runs per-database like every other sweep and only
// touches role='user' accounts; staff accounts need the explicit
// admin endpoint. Direct classifieds only; no payments anywhere.
export const ERASURE_GRACE_MS = 48 * 3_600_000;
export const ERASURE_SWEEP_LIMIT = 20;
const MEDIA_KEY_LIMIT = 5000;

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function cleanId(v) {
  return typeof v === 'string' && v.trim() && v.length <= 200 &&
    !/[\s\u0000-\u001f\u007f]/.test(v) ? v : null;
}
function cleanCountry(v) {
  return typeof v === 'string' && /^[A-Z]{2}$/.test(v) ? v : null;
}
function rowsOf(res) {
  return isObj(res) && Array.isArray(res.results)
    ? res.results.filter(isObj) : [];
}
function changesOf(res) {
  const n = isObj(res) && isObj(res.meta) ? res.meta.changes : null;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : 0;
}
function isReadyError(err) {
  const msg = err && typeof err.message === 'string' ? err.message : '';
  return /erased_at|no such column/i.test(msg);
}

/** Eligibility for one soft-deleted user row. Pure. */
export function erasureEligibility(user, nowMs, force = false) {
  if (!isObj(user)) return { ok: false, code: 'not_found' };
  if (user.erased_at != null) return { ok: false, code: 'already_erased' };
  if (user.status !== 'deleted' || typeof user.deleted_at !== 'number') {
    return { ok: false, code: 'not_deleted' };
  }
  const eligibleAt = user.deleted_at + ERASURE_GRACE_MS;
  if (!force && nowMs < eligibleAt) {
    return { ok: false, code: 'not_eligible', eligible_at: eligibleAt };
  }
  return { ok: true, eligible_at: eligibleAt };
}

// [sql, binds(userId, nowMs)] -- every statement is scoped to the one
// user id; country was verified on the users row before the batch.
const DELETE_STATEMENTS = [
  'DELETE FROM identities WHERE user_id = ?',
  'DELETE FROM sessions WHERE user_id = ?',
  'DELETE FROM auth_tokens WHERE user_id = ?',
  'DELETE FROM user_mfa WHERE user_id = ?',
  'DELETE FROM mfa_challenges WHERE user_id = ?',
  'DELETE FROM mfa_recovery_codes WHERE user_id = ?',
  'DELETE FROM push_subscriptions WHERE user_id = ?',
  'DELETE FROM notification_preferences WHERE user_id = ?',
  'DELETE FROM notification_mutes WHERE user_id = ?',
  'DELETE FROM notifications WHERE user_id = ?',
  'DELETE FROM notification_deliveries WHERE user_id = ?',
  'DELETE FROM inbox_intents WHERE user_id = ?',
  'DELETE FROM favorites WHERE user_id = ?',
  'DELETE FROM favorite_folder_items WHERE folder_id IN (SELECT id FROM favorite_folders WHERE user_id = ?)',
  'DELETE FROM favorite_folders WHERE user_id = ?',
  'DELETE FROM recent_views WHERE user_id = ?',
  'DELETE FROM recent_view_prefs WHERE user_id = ?',
  'DELETE FROM compare_sets WHERE user_id = ?',
  'DELETE FROM location_follows WHERE follower_id = ?',
  'DELETE FROM user_interests WHERE user_id = ?',
  'DELETE FROM s15_alert_queue WHERE recipient_id = ?',
  'DELETE FROM hidden_listings WHERE user_id = ?',
  'DELETE FROM saved_searches WHERE user_id = ?',
  'DELETE FROM search_history WHERE user_id = ?',
  'DELETE FROM user_last_search WHERE user_id = ?',
  'DELETE FROM price_alerts WHERE user_id = ?',
  'DELETE FROM price_drop_schedules WHERE user_id = ?',
  'DELETE FROM watches WHERE user_id = ?',
  'DELETE FROM scheduled_renews WHERE user_id = ?',
  'DELETE FROM follows WHERE follower_id = ?',
  "DELETE FROM follows WHERE target_type = 'seller' AND target_id = ?",
  'DELETE FROM blocks WHERE blocker_id = ? OR blocked_id = ?',
  'DELETE FROM user_presence WHERE user_id = ?',
  'DELETE FROM user_vacation_modes WHERE user_id = ?',
  'DELETE FROM seller_auto_replies WHERE user_id = ?',
  'DELETE FROM listing_drafts WHERE user_id = ?',
  'DELETE FROM user_cars WHERE user_id = ?',
  'DELETE FROM user_car_records WHERE user_id = ?',
  'DELETE FROM user_resumes WHERE user_id = ?',
  'DELETE FROM employer_profiles WHERE user_id = ?',
  'DELETE FROM user_storefronts WHERE user_id = ?',
  'DELETE FROM kyc_submissions WHERE user_id = ?',
  'DELETE FROM trust_identity_verifications WHERE user_id = ?',
  'DELETE FROM verification_reviews WHERE user_id = ?',
  'DELETE FROM licence_declarations WHERE user_id = ?',
  'DELETE FROM phone_verifications WHERE user_id = ?',
  'DELETE FROM referral_profiles WHERE user_id = ?',
  'DELETE FROM referral_events WHERE referrer_id = ? OR invitee_id = ?',
  'DELETE FROM referral_opens WHERE referrer_id = ? OR user_id = ?',
  'DELETE FROM mission_claims WHERE user_id = ?',
  'DELETE FROM demand_signal_sent WHERE user_id = ?',
  'DELETE FROM ai_assistant_messages WHERE user_id = ?',
  'DELETE FROM analytics_events WHERE user_id = ?',
  'DELETE FROM ad_events WHERE user_id = ?',
  'DELETE FROM collection_members WHERE user_id = ?',
  'DELETE FROM collection_items WHERE added_by = ?',
  'DELETE FROM shared_collections WHERE owner_id = ?',
  'DELETE FROM bundle_presets WHERE user_id = ?',
  'DELETE FROM buy_request_matches WHERE owner_id = ?',
  'DELETE FROM buy_requests WHERE user_id = ?',
  'DELETE FROM buy_request_responses WHERE responder_id = ?',
  'DELETE FROM haggle_rules WHERE seller_id = ?',
  'DELETE FROM listing_contact_reveals WHERE viewer_id = ?',
  'DELETE FROM listing_shares WHERE sharer_id = ?',
  'DELETE FROM price_votes WHERE user_id = ?',
  'DELETE FROM seller_events WHERE seller_id = ?',
  'DELETE FROM listing_impressions WHERE seller_id = ?',
  'DELETE FROM seller_lead_states WHERE seller_id = ?',
  'DELETE FROM seller_team_members WHERE owner_id = ?',
  'DELETE FROM seller_team_members WHERE member_id = ?',
  'DELETE FROM seller_team_audit WHERE owner_id = ?',
  'DELETE FROM seller_import_runs WHERE seller_id = ?',
  'DELETE FROM store_slug_history WHERE user_id = ?',
  'DELETE FROM follower_offers WHERE seller_id = ?',
  'DELETE FROM car_timelines WHERE seller_id = ?',
  'DELETE FROM moving_modes WHERE seller_id = ?',
  'DELETE FROM listing_possession WHERE seller_id = ?',
  'DELETE FROM possession_challenges WHERE user_id = ?',
  'DELETE FROM contact_messages WHERE user_id = ?',
  'DELETE FROM waitlist_entries WHERE user_id = ?',
  'DELETE FROM fraud_alerts WHERE user_id = ?',
  'DELETE FROM fraud_link_reviews WHERE user_id = ? OR linked_user_id = ?',
  'DELETE FROM seriousness_appeals WHERE user_id = ?',
  'DELETE FROM listing_appeals WHERE user_id = ?',
  'DELETE FROM admin_appeals WHERE user_id = ?',
  'DELETE FROM job_applications WHERE applicant_id = ?',
  'DELETE FROM message_hidden WHERE user_id = ?',
  'DELETE FROM message_reactions WHERE user_id = ?',
  'DELETE FROM message_stars WHERE user_id = ?',
  'DELETE FROM message_pins WHERE pinned_by = ?',
  'DELETE FROM auction_room_presence WHERE user_id = ?',
  'DELETE FROM call_signals WHERE from_user_id = ?',
  'DELETE FROM location_shares WHERE sender_id = ?',
  'DELETE FROM chat_block_events WHERE sender_id = ? OR receiver_id = ?',
  'DELETE FROM conversation_participants WHERE user_id = ?',
  'DELETE FROM seller_ratings WHERE seller_id = ? OR buyer_id = ?',
  'DELETE FROM deal_ratings WHERE author_id = ? OR subject_id = ?',
  'DELETE FROM bids WHERE bidder_id = ?',
  'DELETE FROM support_ticket_messages WHERE author_id = ?',
];

// Scrub-in-place: [sql, binds] where ?1 = userId, ?2 = nowMs in the
// order written per statement (see buildStatements).
const SCRUB_STATEMENTS = [
  // Listings: content gone, row stays so counterpart offers/deals/
  // conversations keep their foreign keys. FTS syncs via trigger.
  `UPDATE listings SET status = 'deleted', deleted_at = COALESCE(deleted_at, ?2),
     title = '...', slug = NULL, description = '', title_norm = '', desc_norm = '',
     search_blob = '', attrs_json = '{}', lat = NULL, lng = NULL,
     identifiers_json = NULL, screening_questions_json = '[]',
     bulk_external_id = NULL, client_id = NULL, moderation_reason = NULL,
     ai_moderation_reason = NULL, risk_reasons_json = NULL,
     risk_signals_json = NULL, moderation_flags_json = NULL,
     price_percentile_json = NULL, show_phone = 0, contact_hidden = 1,
     updated_at = ?2 WHERE seller_id = ?1`,
  `UPDATE messages SET body = '', media_id = NULL, payload_json = '{}',
     safety_warnings_json = '[]', deleted_for_all_at = COALESCE(deleted_for_all_at, ?2)
     WHERE sender_id = ?1`,
  "UPDATE auction_room_messages SET body = '' WHERE sender_id = ?1",
  `UPDATE listing_comments SET body = '', deleted_at = COALESCE(deleted_at, ?2),
     moderation_reason = NULL WHERE author_id = ?1`,
  "UPDATE listing_questions SET question = '', answer = NULL, moderation_reason = NULL WHERE asker_id = ?1",
  "UPDATE support_tickets SET subject = '...' WHERE user_id = ?1",
  'UPDATE reports SET details = NULL WHERE reporter_id = ?1',
  "UPDATE reports SET details = NULL WHERE target_type = 'user' AND target_id = ?1",
  // U-017 context snapshot holds a frozen copy of reported content;
  // erasure must scrub it wherever the erased user authored it,
  // filed the report, or was its user target.
  `UPDATE reports SET context_snapshot_json = NULL
     WHERE reporter_id = ?1
        OR (target_type = 'user' AND target_id = ?1)
        OR json_extract(context_snapshot_json, '$.author_id') = ?1`,
  "UPDATE audit_log SET details_json = '{}', ip_hash = NULL WHERE actor_id = ?1",
  `UPDATE listing_offers SET message = NULL, decision_message = NULL,
     history_json = '[]', client_offer_id = NULL, client_action_id = NULL
     WHERE seller_id = ?1 OR buyer_id = ?1`,
  `UPDATE seller_offers SET message = NULL, history_json = '[]',
     client_request_id = NULL, listing_title = '...'
     WHERE seller_id = ?1 OR buyer_id = ?1`,
  `UPDATE listing_reservations SET message = NULL, history_json = '[]',
     listing_title = '...' WHERE seller_id = ?1 OR buyer_id = ?1`,
  `UPDATE trade_ins SET message = NULL, trade_in_title = '...'
     WHERE seller_id = ?1 OR buyer_id = ?1`,
  `UPDATE bundle_offers SET message = NULL, history_json = '[]',
     items_json = '[]', listing_ids_json = '[]'
     WHERE seller_id = ?1 OR buyer_id = ?1`,
  `UPDATE inspection_checklists SET notes = NULL, answers_json = '{}',
     signatures_json = '{}', history_json = '[]', listing_title = '...',
     client_inspection_id = NULL WHERE seller_id = ?1 OR buyer_id = ?1`,
  `UPDATE viewing_appointments SET note = NULL, place_name = NULL,
     history_json = '[]', no_show_json = NULL, listing_title = '...'
     WHERE seller_id = ?1 OR buyer_id = ?1`,
  `UPDATE rental_requests SET message = NULL, terms_json = '{}',
     history_json = '[]', listing_title = '...'
     WHERE owner_id = ?1 OR renter_id = ?1`,
  `UPDATE deal_receipts SET history_json = '[]', consent_json = '{}',
     confirmations_json = '{}', listing_title = '...'
     WHERE seller_id = ?1 OR buyer_id = ?1`,
  `UPDATE deal_confirmations SET history_json = '[]', consent_json = '{}',
     listing_title = '...', delivery_pin_hash = NULL, delivery_pin_salt = NULL
     WHERE seller_id = ?1 OR buyer_id = ?1`,
  `UPDATE deal_stories SET note = NULL WHERE listing_id IN
     (SELECT id FROM listings WHERE seller_id = ?1)`,
  'UPDATE auctions SET current_winner_id = NULL WHERE current_winner_id = ?1',
];

function bindCount(sql) {
  const numbered = sql.match(/\?\d+/g);
  if (numbered) return Math.max(...numbered.map((s) => Number(s.slice(1))));
  return (sql.match(/\?/g) || []).length;
}

async function collectMediaKeys(db, userId) {
  const keys = new Set();
  const media = rowsOf(await db.prepare(
    'SELECT r2_key, thumb_r2_key FROM media_assets WHERE owner_id = ? LIMIT ?',
  ).bind(userId, MEDIA_KEY_LIMIT).all());
  for (const row of media) {
    for (const k of [row.r2_key, row.thumb_r2_key]) {
      if (typeof k === 'string' && k && k.length <= 1024) keys.add(k);
    }
  }
  const kyc = rowsOf(await db.prepare(
    'SELECT front_key, back_key, selfie_key FROM kyc_submissions WHERE user_id = ? LIMIT 100',
  ).bind(userId).all());
  for (const row of kyc) {
    for (const k of [row.front_key, row.back_key, row.selfie_key]) {
      if (typeof k === 'string' && k && k.length <= 1024) keys.add(k);
    }
  }
  return [...keys];
}

/**
 * Erase one soft-deleted account. Returns a result object, never
 * throws for expected states:
 *   { ok:true, erased:true, user_id, country_code, media_keys,
 *     deleted_rows, scrubbed_rows }
 *   { ok:false, code: 'not_found'|'not_deleted'|'already_erased'|
 *     'not_eligible'|'media_bucket_missing'|'media_delete_failed'|
 *     'erasure_not_ready'|'invalid_input', eligible_at? }
 */
export async function eraseAccount(db, bucket, input = {}) {
  const userId = cleanId(input.userId);
  const country = input.country == null ? null : cleanCountry(input.country);
  const nowMs = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs)
    ? Math.floor(input.nowMs) : Date.now();
  const force = input.force === true;
  if (!db || typeof db.prepare !== 'function' || !userId ||
      (input.country != null && !country)) {
    return { ok: false, code: 'invalid_input' };
  }
  let user;
  try {
    user = await db.prepare(
      'SELECT id, country_code, email, phone_e164, role, status, deleted_at, erased_at ' +
      'FROM users WHERE id = ?',
    ).bind(userId).first();
  } catch (err) {
    if (isReadyError(err)) return { ok: false, code: 'erasure_not_ready' };
    throw err;
  }
  if (!isObj(user) || (country && user.country_code !== country)) {
    return { ok: false, code: 'not_found' };
  }
  const eligibility = erasureEligibility(user, nowMs, force);
  if (!eligibility.ok) return { ok: false, ...eligibility };

  // 1) Bytes first, fail closed.
  const mediaKeys = await collectMediaKeys(db, userId);
  if (mediaKeys.length > 0) {
    if (!bucket || typeof bucket.delete !== 'function') {
      return { ok: false, code: 'media_bucket_missing', media_keys: mediaKeys.length };
    }
    try {
      for (let i = 0; i < mediaKeys.length; i += 1000) {
        await bucket.delete(mediaKeys.slice(i, i + 1000));
      }
    } catch {
      return { ok: false, code: 'media_delete_failed', media_keys: mediaKeys.length };
    }
  }

  // 2) One transactional batch.
  const stmts = [];
  const kinds = [];
  const push = (sql, binds, kind) => {
    stmts.push(db.prepare(sql).bind(...binds));
    kinds.push(kind);
  };
  // Order matters under FK enforcement: scrub shared rows first
  // (messages.media_id, listings content), tombstone the user
  // (avatar_media_id), then delete personal rows -- children before
  // parents where another user's row can reference the victim's.
  for (const sql of SCRUB_STATEMENTS) {
    push(sql, [userId, nowMs].slice(0, bindCount(sql)), 'scrubbed');
  }
  // Tombstone: only id + country + status survive.
  push(
    `UPDATE users SET display_name = '', email = NULL, phone_e164 = NULL,
       avatar_media_id = NULL, email_verified_at = NULL,
       phone_verified_at = NULL, last_seen_at = NULL,
       profile_json = '{}', banned_reason = NULL, banned_at = NULL,
       banned_by = NULL, identity_verified_at = NULL,
       licence_verified_at = NULL, erased_at = ?, updated_at = ?
     WHERE id = ? AND status = 'deleted' AND erased_at IS NULL`,
    [nowMs, nowMs, userId], 'tombstone',
  );
  push('DELETE FROM media_dhash_bands WHERE media_id IN ' +
    '(SELECT id FROM media_assets WHERE owner_id = ?)', [userId], 'deleted');
  push('DELETE FROM listing_media_url_hashes WHERE listing_id IN ' +
    '(SELECT id FROM listings WHERE seller_id = ?)', [userId], 'deleted');
  push('DELETE FROM collection_items WHERE collection_id IN ' +
    '(SELECT id FROM shared_collections WHERE owner_id = ?)', [userId], 'deleted');
  push('DELETE FROM buy_request_responses WHERE request_id IN ' +
    '(SELECT id FROM buy_requests WHERE user_id = ?)', [userId], 'deleted');
  push('DELETE FROM buy_request_matches WHERE request_id IN ' +
    '(SELECT id FROM buy_requests WHERE user_id = ?)', [userId], 'deleted');
  push('DELETE FROM notification_deliveries WHERE notification_id IN ' +
    '(SELECT id FROM notifications WHERE user_id = ?)', [userId], 'deleted');
  push('DELETE FROM media_assets WHERE owner_id = ?', [userId], 'deleted');
  for (const sql of DELETE_STATEMENTS) {
    push(sql, Array(bindCount(sql)).fill(userId), 'deleted');
  }
  // OTP challenges are keyed by destination (email/phone), not user.
  for (const dest of [user.email, user.phone_e164]) {
    if (typeof dest === 'string' && dest) {
      push('DELETE FROM otp_challenges WHERE destination = ?', [dest], 'deleted');
    }
  }
  const actorId = cleanId(input.actorId);
  const actorKind = input.actorKind === 'admin' ? 'admin' : 'cron';
  push(
    'INSERT INTO audit_log (id, country_code, actor_id, actor_kind, action, ' +
    'target_type, target_id, details_json, ip_hash, created_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)',
    [crypto.randomUUID(), user.country_code, actorId, actorKind,
     'account.erased', 'user', userId,
     JSON.stringify({ media_keys: mediaKeys.length, force }), nowMs],
    'audit',
  );

  let results;
  if (typeof db.batch === 'function') {
    results = await db.batch(stmts);
  } else {
    results = [];
    for (const stmt of stmts) results.push(await stmt.run());
  }
  let deletedRows = 0;
  let scrubbedRows = 0;
  let tombstoned = 0;
  results.forEach((res, i) => {
    if (kinds[i] === 'deleted') deletedRows += changesOf(res);
    else if (kinds[i] === 'scrubbed') scrubbedRows += changesOf(res);
    else if (kinds[i] === 'tombstone') tombstoned = changesOf(res);
  });
  if (tombstoned !== 1) {
    // A concurrent erasure won the race; its batch already did the
    // work and this batch's deletes/scrubs were idempotent no-ops
    // on already-erased data. Report honestly, not as a fresh erase.
    return { ok: false, code: 'already_erased', user_id: userId };
  }
  return {
    ok: true, erased: true, user_id: userId,
    country_code: user.country_code, media_keys: mediaKeys.length,
    deleted_rows: deletedRows, scrubbed_rows: scrubbedRows,
  };
}

/** Pending deletion queue for one country (admin review list).
 *  Deliberately returns no name/email/phone: the admin finalizes by
 *  id + request age, personal data is not needed to erase it. */
export async function listPendingErasures(db, country, nowMs, limit = 100) {
  const cc = cleanCountry(country);
  if (!db || typeof db.prepare !== 'function' || !cc) return [];
  const now = typeof nowMs === 'number' && Number.isFinite(nowMs)
    ? Math.floor(nowMs) : Date.now();
  const cap = Math.min(200, Math.max(1, Math.floor(limit) || 100));
  const rows = rowsOf(await db.prepare(
    'SELECT id, country_code, role, deleted_at FROM users ' +
    "WHERE country_code = ? AND status = 'deleted' AND erased_at IS NULL " +
    'ORDER BY deleted_at ASC LIMIT ?',
  ).bind(cc, cap).all());
  return rows
    .filter((r) => cleanId(r.id) && typeof r.deleted_at === 'number')
    .map((r) => ({
      id: r.id, country_code: r.country_code, role: r.role,
      deleted_at: r.deleted_at,
      eligible_at: r.deleted_at + ERASURE_GRACE_MS,
      eligible: now >= r.deleted_at + ERASURE_GRACE_MS,
    }));
}

/** Hourly cron sweep: erase due role='user' accounts, bounded. */
export async function runAccountErasureSweep(db, bucket, nowMs, limit = ERASURE_SWEEP_LIMIT) {
  const summary = { due: 0, erased: 0, failed: 0, skipped: 0 };
  if (!db || typeof db.prepare !== 'function') {
    return { ...summary, error: 'db_missing' };
  }
  const now = typeof nowMs === 'number' && Number.isFinite(nowMs)
    ? Math.floor(nowMs) : Date.now();
  const cap = Math.min(100, Math.max(1, Math.floor(limit) || ERASURE_SWEEP_LIMIT));
  let due;
  try {
    due = rowsOf(await db.prepare(
      'SELECT id FROM users WHERE status = ? AND role = ? ' +
      'AND erased_at IS NULL AND deleted_at IS NOT NULL AND deleted_at <= ? ' +
      'ORDER BY deleted_at ASC LIMIT ?',
    ).bind('deleted', 'user', now - ERASURE_GRACE_MS, cap).all());
  } catch (err) {
    if (isReadyError(err)) return { ...summary, error: 'erasure_not_ready' };
    return { ...summary, error: 'sweep_failed' };
  }
  summary.due = due.length;
  for (const row of due) {
    try {
      const res = await eraseAccount(db, bucket, {
        userId: row.id, nowMs: now, actorKind: 'cron',
      });
      if (res.ok) summary.erased += 1;
      else if (res.code === 'already_erased' || res.code === 'not_eligible') {
        summary.skipped += 1;
      } else summary.failed += 1;
    } catch {
      summary.failed += 1;
    }
  }
  return summary;
}
