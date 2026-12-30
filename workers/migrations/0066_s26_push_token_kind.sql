-- S26: separate push transports. Expo tokens, iOS VoIP PushKit tokens
-- and Android FCM tokens are different transports with different
-- server credentials; storing them in one undifferentiated column
-- would send VoIP/FCM tokens to exp.host (which rejects/revokes
-- them). Existing rows are Expo (mobile) or web endpoints.
ALTER TABLE push_subscriptions
  ADD COLUMN token_kind TEXT NOT NULL DEFAULT 'expo'
  CHECK (token_kind IN ('expo', 'voip', 'fcm', 'web'));
UPDATE push_subscriptions SET token_kind = 'web' WHERE platform = 'web';
CREATE INDEX idx_push_sub_user_kind
  ON push_subscriptions(user_id, token_kind, revoked_at);
