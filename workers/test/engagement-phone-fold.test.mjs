// Regression: phone/link moderation + search-history privacy must see
// numbers the way Arabic speakers type them. Before this fix,
// moderationStateForText only matched ASCII digits with space/dash/paren
// separators, so Arabic-Indic digits, dotted numbers and zero-width-split
// numbers were 'approved' instantly, and a searched Arabic-Indic phone
// number was recorded in the search-history/trending ledger.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  moderationStateForText,
  normalizeSearchQuery,
  validateCommentInput,
  validateQuestionInput,
} from '../src/engagement.mjs';

test('moderation: phone in any digit script or separator waits pending', () => {
  assert.equal(moderationStateForText('call 01001234567'), 'pending');
  // Arabic-Indic digits (U+0660..U+0669)
  assert.equal(moderationStateForText('كلمني على ٠١٠٠١٢٣٤٥٦٧'), 'pending');
  // Extended Arabic-Indic digits (U+06F0..U+06F9)
  assert.equal(moderationStateForText('كلمني على ۰۱۰۰۱۲۳۴۵۶۷'), 'pending');
  // Arabic-Indic with spaces
  assert.equal(moderationStateForText('كلمني على ٠١٠٠ ١٢٣ ٤٥٦٧'), 'pending');
  // Dotted / underscored / slashed separators
  assert.equal(moderationStateForText('call 010.0123.4567'), 'pending');
  assert.equal(moderationStateForText('call 0100_123_4567'), 'pending');
  assert.equal(moderationStateForText('call 0100/123/4567'), 'pending');
  // Zero-width split inside the number
  assert.equal(moderationStateForText('call 0100\u200b1234567'), 'pending');
  // Fullwidth digits fold via NFKC
  assert.equal(moderationStateForText('call ０１００１２３４５６７'), 'pending');
  // Link split with a zero-width char
  assert.equal(moderationStateForText('see www\u200b.example.com'), 'pending');
});

test('moderation: ordinary text and short numbers stay approved', () => {
  assert.equal(moderationStateForText('هل السعر قابل للتفاوض؟'), 'approved');
  assert.equal(moderationStateForText('السعر 5000 جنيه'), 'approved');
  assert.equal(moderationStateForText('موديل 2026 ماشي 50000 كم'), 'approved');
  assert.equal(moderationStateForText(''), 'approved');
  assert.equal(moderationStateForText(null), 'approved');
});

test('comment/question validation inherits the folded moderation', () => {
  const comment = validateCommentInput({
    body: 'كلمني على ٠١٠٠١٢٣٤٥٦٧',
    client_id: 'client-12345678',
  });
  assert.equal(comment.ok, true);
  assert.equal(comment.value.moderation_state, 'pending');
  const question = validateQuestionInput({
    question: 'رقمي 010.0123.4567 كلمني',
    client_id: 'client-12345678',
  });
  assert.equal(question.ok, true);
  assert.equal(question.value.moderation_state, 'pending');
});

test('search history: phone in any digit script is never recorded', () => {
  assert.equal(normalizeSearchQuery('01001234567'), null);
  assert.equal(normalizeSearchQuery('٠١٠٠١٢٣٤٥٦٧'), null);
  assert.equal(normalizeSearchQuery('۰۱۰۰۱۲۳۴۵۶۷'), null);
  assert.equal(normalizeSearchQuery('010.0123.4567'), null);
  assert.equal(normalizeSearchQuery('0100\u200b1234567'), null);
  // A real query still records, normalized as before.
  assert.equal(normalizeSearchQuery('شَقَّة').q_norm, 'شقه');
});
