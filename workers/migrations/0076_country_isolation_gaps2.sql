-- Alhrajplus D1 migration 0076: country-isolation trigger gaps II
-- (backend country-isolation audit 2026-12-31, seven markets
-- SA/AE/KW/QA/BH/OM/EG).
--
-- Proven on real SQLite with 0001..0075 applied: the user-owned
-- tables below (added after migration 0030's sweep) had a
-- country_code column and foreign keys to country-scoped parents
-- but NO isolation trigger, so a direct-DB write or a future app
-- bug could store e.g. an EG watch/price-alert/recent-view on an
-- SA listing, an SA user as member of an EG seller entity, or a
-- giveaway claim crossing markets. App code always writes the
-- actor's own country after checking the parent in that country
-- (gap-routes, s15-engagement, s32b-free-routes, groupc-routes,
-- phase7-seo), so enforcing it in the database cannot break a
-- legitimate write; it only closes the direct-DB / future-bug
-- path, same as migrations 0002 and 0030.
-- Staff cross-country columns are deliberately NOT constrained
-- (admin_appeals.decided_by, seriousness_appeals.decided_by,
-- licence_declarations.verified_by): an admin may decide/review
-- another supported country explicitly. Staff tables (audit_log,
-- ads, admin_controls, economy_config, notification templates/
-- schedules/broadcasts) stay unconstrained per 0030.


CREATE TRIGGER trg_admin_appeals_user_id_country_insert
BEFORE INSERT ON admin_appeals
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: admin_appeals country must match users country');
END;

CREATE TRIGGER trg_admin_appeals_user_id_country_update
BEFORE UPDATE OF user_id, country_code ON admin_appeals
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: admin_appeals country must match users country');
END;

CREATE TRIGGER trg_admin_appeals_listing_id_country_insert
BEFORE INSERT ON admin_appeals
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings r WHERE r.id = NEW.listing_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: admin_appeals country must match listings country');
END;

CREATE TRIGGER trg_admin_appeals_listing_id_country_update
BEFORE UPDATE OF listing_id, country_code ON admin_appeals
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings r WHERE r.id = NEW.listing_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: admin_appeals country must match listings country');
END;

CREATE TRIGGER trg_chat_block_allowlist_user_id_country_insert
BEFORE INSERT ON chat_block_allowlist
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: chat_block_allowlist country must match users country');
END;

CREATE TRIGGER trg_chat_block_allowlist_user_id_country_update
BEFORE UPDATE OF user_id, country_code ON chat_block_allowlist
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: chat_block_allowlist country must match users country');
END;

CREATE TRIGGER trg_chat_block_allowlist_block_event_id_country_insert
BEFORE INSERT ON chat_block_allowlist
WHEN NEW.block_event_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM chat_block_events r WHERE r.id = NEW.block_event_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: chat_block_allowlist country must match chat_block_events country');
END;

CREATE TRIGGER trg_chat_block_allowlist_block_event_id_country_update
BEFORE UPDATE OF block_event_id, country_code ON chat_block_allowlist
WHEN NEW.block_event_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM chat_block_events r WHERE r.id = NEW.block_event_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: chat_block_allowlist country must match chat_block_events country');
END;

CREATE TRIGGER trg_compare_sets_user_id_country_insert
BEFORE INSERT ON compare_sets
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: compare_sets country must match users country');
END;

CREATE TRIGGER trg_compare_sets_user_id_country_update
BEFORE UPDATE OF user_id, country_code ON compare_sets
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: compare_sets country must match users country');
END;

CREATE TRIGGER trg_demand_signal_sent_user_id_country_insert
BEFORE INSERT ON demand_signal_sent
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: demand_signal_sent country must match users country');
END;

CREATE TRIGGER trg_demand_signal_sent_user_id_country_update
BEFORE UPDATE OF user_id, country_code ON demand_signal_sent
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: demand_signal_sent country must match users country');
END;

CREATE TRIGGER trg_favorite_folder_items_folder_id_country_insert
BEFORE INSERT ON favorite_folder_items
WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM favorite_folders r WHERE r.id = NEW.folder_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: favorite_folder_items country must match favorite_folders country');
END;

CREATE TRIGGER trg_favorite_folder_items_folder_id_country_update
BEFORE UPDATE OF folder_id, country_code ON favorite_folder_items
WHEN NEW.folder_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM favorite_folders r WHERE r.id = NEW.folder_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: favorite_folder_items country must match favorite_folders country');
END;

CREATE TRIGGER trg_favorite_folder_items_listing_id_country_insert
BEFORE INSERT ON favorite_folder_items
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings r WHERE r.id = NEW.listing_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: favorite_folder_items country must match listings country');
END;

CREATE TRIGGER trg_favorite_folder_items_listing_id_country_update
BEFORE UPDATE OF listing_id, country_code ON favorite_folder_items
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings r WHERE r.id = NEW.listing_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: favorite_folder_items country must match listings country');
END;

CREATE TRIGGER trg_favorite_folders_user_id_country_insert
BEFORE INSERT ON favorite_folders
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: favorite_folders country must match users country');
END;

CREATE TRIGGER trg_favorite_folders_user_id_country_update
BEFORE UPDATE OF user_id, country_code ON favorite_folders
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: favorite_folders country must match users country');
END;

CREATE TRIGGER trg_giveaway_claims_listing_id_country_insert
BEFORE INSERT ON giveaway_claims
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings r WHERE r.id = NEW.listing_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: giveaway_claims country must match listings country');
END;

CREATE TRIGGER trg_giveaway_claims_listing_id_country_update
BEFORE UPDATE OF listing_id, country_code ON giveaway_claims
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings r WHERE r.id = NEW.listing_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: giveaway_claims country must match listings country');
END;

CREATE TRIGGER trg_giveaway_claims_giver_id_country_insert
BEFORE INSERT ON giveaway_claims
WHEN NEW.giver_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.giver_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: giveaway_claims country must match users country');
END;

CREATE TRIGGER trg_giveaway_claims_giver_id_country_update
BEFORE UPDATE OF giver_id, country_code ON giveaway_claims
WHEN NEW.giver_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.giver_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: giveaway_claims country must match users country');
END;

CREATE TRIGGER trg_giveaway_claims_claimer_id_country_insert
BEFORE INSERT ON giveaway_claims
WHEN NEW.claimer_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.claimer_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: giveaway_claims country must match users country');
END;

CREATE TRIGGER trg_giveaway_claims_claimer_id_country_update
BEFORE UPDATE OF claimer_id, country_code ON giveaway_claims
WHEN NEW.claimer_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.claimer_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: giveaway_claims country must match users country');
END;

CREATE TRIGGER trg_inbox_intents_user_id_country_insert
BEFORE INSERT ON inbox_intents
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: inbox_intents country must match users country');
END;

CREATE TRIGGER trg_inbox_intents_user_id_country_update
BEFORE UPDATE OF user_id, country_code ON inbox_intents
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: inbox_intents country must match users country');
END;

CREATE TRIGGER trg_licence_declarations_user_id_country_insert
BEFORE INSERT ON licence_declarations
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: licence_declarations country must match users country');
END;

CREATE TRIGGER trg_licence_declarations_user_id_country_update
BEFORE UPDATE OF user_id, country_code ON licence_declarations
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: licence_declarations country must match users country');
END;

CREATE TRIGGER trg_phone_verifications_user_id_country_insert
BEFORE INSERT ON phone_verifications
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: phone_verifications country must match users country');
END;

CREATE TRIGGER trg_phone_verifications_user_id_country_update
BEFORE UPDATE OF user_id, country_code ON phone_verifications
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: phone_verifications country must match users country');
END;

CREATE TRIGGER trg_price_alerts_user_id_country_insert
BEFORE INSERT ON price_alerts
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: price_alerts country must match users country');
END;

CREATE TRIGGER trg_price_alerts_user_id_country_update
BEFORE UPDATE OF user_id, country_code ON price_alerts
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: price_alerts country must match users country');
END;

CREATE TRIGGER trg_price_alerts_listing_id_country_insert
BEFORE INSERT ON price_alerts
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings r WHERE r.id = NEW.listing_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: price_alerts country must match listings country');
END;

CREATE TRIGGER trg_price_alerts_listing_id_country_update
BEFORE UPDATE OF listing_id, country_code ON price_alerts
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings r WHERE r.id = NEW.listing_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: price_alerts country must match listings country');
END;

CREATE TRIGGER trg_recent_view_prefs_user_id_country_insert
BEFORE INSERT ON recent_view_prefs
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: recent_view_prefs country must match users country');
END;

CREATE TRIGGER trg_recent_view_prefs_user_id_country_update
BEFORE UPDATE OF user_id, country_code ON recent_view_prefs
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: recent_view_prefs country must match users country');
END;

CREATE TRIGGER trg_recent_views_user_id_country_insert
BEFORE INSERT ON recent_views
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: recent_views country must match users country');
END;

CREATE TRIGGER trg_recent_views_user_id_country_update
BEFORE UPDATE OF user_id, country_code ON recent_views
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: recent_views country must match users country');
END;

CREATE TRIGGER trg_recent_views_listing_id_country_insert
BEFORE INSERT ON recent_views
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings r WHERE r.id = NEW.listing_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: recent_views country must match listings country');
END;

CREATE TRIGGER trg_recent_views_listing_id_country_update
BEFORE UPDATE OF listing_id, country_code ON recent_views
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings r WHERE r.id = NEW.listing_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: recent_views country must match listings country');
END;

CREATE TRIGGER trg_reel_views_listing_id_country_insert
BEFORE INSERT ON reel_views
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings r WHERE r.id = NEW.listing_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: reel_views country must match listings country');
END;

CREATE TRIGGER trg_reel_views_listing_id_country_update
BEFORE UPDATE OF listing_id, country_code ON reel_views
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings r WHERE r.id = NEW.listing_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: reel_views country must match listings country');
END;

CREATE TRIGGER trg_safe_meeting_checklists_user_id_country_insert
BEFORE INSERT ON safe_meeting_checklists
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: safe_meeting_checklists country must match users country');
END;

CREATE TRIGGER trg_safe_meeting_checklists_user_id_country_update
BEFORE UPDATE OF user_id, country_code ON safe_meeting_checklists
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: safe_meeting_checklists country must match users country');
END;

CREATE TRIGGER trg_safe_meeting_checklists_listing_id_country_insert
BEFORE INSERT ON safe_meeting_checklists
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings r WHERE r.id = NEW.listing_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: safe_meeting_checklists country must match listings country');
END;

CREATE TRIGGER trg_safe_meeting_checklists_listing_id_country_update
BEFORE UPDATE OF listing_id, country_code ON safe_meeting_checklists
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings r WHERE r.id = NEW.listing_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: safe_meeting_checklists country must match listings country');
END;

CREATE TRIGGER trg_seller_entities_owner_id_country_insert
BEFORE INSERT ON seller_entities
WHEN NEW.owner_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.owner_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: seller_entities country must match users country');
END;

CREATE TRIGGER trg_seller_entities_owner_id_country_update
BEFORE UPDATE OF owner_id, country_code ON seller_entities
WHEN NEW.owner_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.owner_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: seller_entities country must match users country');
END;

CREATE TRIGGER trg_seller_entity_members_entity_id_country_insert
BEFORE INSERT ON seller_entity_members
WHEN NEW.entity_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM seller_entities r WHERE r.id = NEW.entity_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: seller_entity_members country must match seller_entities country');
END;

CREATE TRIGGER trg_seller_entity_members_entity_id_country_update
BEFORE UPDATE OF entity_id, country_code ON seller_entity_members
WHEN NEW.entity_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM seller_entities r WHERE r.id = NEW.entity_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: seller_entity_members country must match seller_entities country');
END;

CREATE TRIGGER trg_seller_entity_members_user_id_country_insert
BEFORE INSERT ON seller_entity_members
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: seller_entity_members country must match users country');
END;

CREATE TRIGGER trg_seller_entity_members_user_id_country_update
BEFORE UPDATE OF user_id, country_code ON seller_entity_members
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: seller_entity_members country must match users country');
END;

CREATE TRIGGER trg_seller_entity_members_invited_by_country_insert
BEFORE INSERT ON seller_entity_members
WHEN NEW.invited_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.invited_by AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: seller_entity_members country must match users country');
END;

CREATE TRIGGER trg_seller_entity_members_invited_by_country_update
BEFORE UPDATE OF invited_by, country_code ON seller_entity_members
WHEN NEW.invited_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.invited_by AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: seller_entity_members country must match users country');
END;

CREATE TRIGGER trg_seller_import_runs_seller_id_country_insert
BEFORE INSERT ON seller_import_runs
WHEN NEW.seller_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.seller_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: seller_import_runs country must match users country');
END;

CREATE TRIGGER trg_seller_import_runs_seller_id_country_update
BEFORE UPDATE OF seller_id, country_code ON seller_import_runs
WHEN NEW.seller_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.seller_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: seller_import_runs country must match users country');
END;

CREATE TRIGGER trg_seller_lead_states_seller_id_country_insert
BEFORE INSERT ON seller_lead_states
WHEN NEW.seller_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.seller_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: seller_lead_states country must match users country');
END;

CREATE TRIGGER trg_seller_lead_states_seller_id_country_update
BEFORE UPDATE OF seller_id, country_code ON seller_lead_states
WHEN NEW.seller_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.seller_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: seller_lead_states country must match users country');
END;

CREATE TRIGGER trg_seller_lead_states_listing_id_country_insert
BEFORE INSERT ON seller_lead_states
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings r WHERE r.id = NEW.listing_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: seller_lead_states country must match listings country');
END;

CREATE TRIGGER trg_seller_lead_states_listing_id_country_update
BEFORE UPDATE OF listing_id, country_code ON seller_lead_states
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings r WHERE r.id = NEW.listing_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: seller_lead_states country must match listings country');
END;

CREATE TRIGGER trg_seller_team_audit_owner_id_country_insert
BEFORE INSERT ON seller_team_audit
WHEN NEW.owner_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.owner_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: seller_team_audit country must match users country');
END;

CREATE TRIGGER trg_seller_team_audit_owner_id_country_update
BEFORE UPDATE OF owner_id, country_code ON seller_team_audit
WHEN NEW.owner_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.owner_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: seller_team_audit country must match users country');
END;

CREATE TRIGGER trg_seller_team_audit_actor_id_country_insert
BEFORE INSERT ON seller_team_audit
WHEN NEW.actor_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.actor_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: seller_team_audit country must match users country');
END;

CREATE TRIGGER trg_seller_team_audit_actor_id_country_update
BEFORE UPDATE OF actor_id, country_code ON seller_team_audit
WHEN NEW.actor_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.actor_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: seller_team_audit country must match users country');
END;

CREATE TRIGGER trg_seriousness_appeals_user_id_country_insert
BEFORE INSERT ON seriousness_appeals
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: seriousness_appeals country must match users country');
END;

CREATE TRIGGER trg_seriousness_appeals_user_id_country_update
BEFORE UPDATE OF user_id, country_code ON seriousness_appeals
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: seriousness_appeals country must match users country');
END;

CREATE TRIGGER trg_share_opens_share_id_country_insert
BEFORE INSERT ON share_opens
WHEN NEW.share_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listing_shares r WHERE r.id = NEW.share_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: share_opens country must match listing_shares country');
END;

CREATE TRIGGER trg_share_opens_share_id_country_update
BEFORE UPDATE OF share_id, country_code ON share_opens
WHEN NEW.share_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listing_shares r WHERE r.id = NEW.share_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: share_opens country must match listing_shares country');
END;

CREATE TRIGGER trg_store_slug_history_user_id_country_insert
BEFORE INSERT ON store_slug_history
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: store_slug_history country must match users country');
END;

CREATE TRIGGER trg_store_slug_history_user_id_country_update
BEFORE UPDATE OF user_id, country_code ON store_slug_history
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: store_slug_history country must match users country');
END;

CREATE TRIGGER trg_watches_user_id_country_insert
BEFORE INSERT ON watches
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: watches country must match users country');
END;

CREATE TRIGGER trg_watches_user_id_country_update
BEFORE UPDATE OF user_id, country_code ON watches
WHEN NEW.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users r WHERE r.id = NEW.user_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: watches country must match users country');
END;

CREATE TRIGGER trg_watches_listing_id_country_insert
BEFORE INSERT ON watches
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings r WHERE r.id = NEW.listing_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: watches country must match listings country');
END;

CREATE TRIGGER trg_watches_listing_id_country_update
BEFORE UPDATE OF listing_id, country_code ON watches
WHEN NEW.listing_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM listings r WHERE r.id = NEW.listing_id AND r.country_code = NEW.country_code)
BEGIN
  SELECT RAISE(ABORT, 'country_isolation: watches country must match listings country');
END;
