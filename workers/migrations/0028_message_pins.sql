-- Message pins (group B chat client togglePinned, cap 5 per
-- conversation, newest first). Shared per-conversation state; the
-- conversation-level pinned_at on conversation_participants is a
-- different feature (pinning a conversation in the list).
CREATE TABLE message_pins (
  message_id      TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  country_code    TEXT NOT NULL,
  pinned_by       TEXT NOT NULL REFERENCES users(id),
  created_at      INTEGER NOT NULL,
  PRIMARY KEY (conversation_id, message_id)
);
CREATE INDEX idx_message_pins_convo
  ON message_pins(conversation_id, country_code, created_at DESC);

CREATE TRIGGER trg_message_pins_country_insert
BEFORE INSERT ON message_pins
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = NEW.message_id
                 AND m.conversation_id = NEW.conversation_id
                 AND m.country_code = NEW.country_code)
  OR NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = NEW.conversation_id
                 AND c.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: message_pins'); END;

CREATE TRIGGER trg_message_pins_country_update
BEFORE UPDATE OF message_id, conversation_id, country_code ON message_pins
WHEN NOT EXISTS (SELECT 1 FROM countries c WHERE c.code = NEW.country_code AND c.is_active = 1)
  OR NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = NEW.message_id
                 AND m.conversation_id = NEW.conversation_id
                 AND m.country_code = NEW.country_code)
  OR NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = NEW.conversation_id
                 AND c.country_code = NEW.country_code)
BEGIN SELECT RAISE(ABORT, 'country_isolation: message_pins'); END;
