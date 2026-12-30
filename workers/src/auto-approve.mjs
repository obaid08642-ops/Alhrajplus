// Listing auto-approve decision (2026-12-29 launch slice).
//
// Problem: every non-draft listing landed in pending_review and
// only a human moderator could activate it. With zero listings
// and no moderator queue staffed at launch, the first real
// seller's ad would sit invisible indefinitely -- the opposite
// of Haraj/Dubizzle instant publishing.
//
// Decision (post-moderation, fail-closed): a listing activates
// immediately ONLY when every signal that already exists is
// clean:
//   * LISTING_AUTO_APPROVE === 'on' (plain var; absent/other =
//     today's manual-review behaviour, byte for byte);
//   * current status is pending_review (drafts never publish
//     themselves, rejected/hidden never resurrect);
//   * derived risk level is exactly 'low' (unknown/medium/high
//     hold for a human);
//   * no moderation flags at all (risk_high, ai:<cat>,
//     banned_word:<word>, external_link, bank_request,
//     offsite_contact, or any other stored flag holds);
//   * the deterministic content scan (S08-A content-flags.mjs:
//     country banned_words + built-in seed + link/bank/offsite
//     patterns) actually ran to completion -- contentChecked
//     must be exactly true; a missing banned_words table, an
//     overflowed word list, or a caller that never scanned
//     holds for a human even when AI came back clean, so AI is
//     never the only line of defence;
//   * the AI moderation pass actually ran and came back clean
//     with score < 0.6 (skipped/unavailable/malformed = hold;
//     a missing provider can never auto-approve).
// Anything else stays pending_review for the existing moderator
// queue, and reports/hide/appeal post-moderation is unchanged.
export function autoApproveDecision(input) {
  const i = input && typeof input === 'object' ? input : {};
  if (i.envValue !== 'on') return { approve: false, reason: 'disabled' };
  if (i.status !== 'pending_review') {
    return { approve: false, reason: 'not_pending' };
  }
  if (i.riskLevel !== 'low') {
    return { approve: false, reason: 'risk_not_low' };
  }
  if (!Array.isArray(i.flags) || i.flags.length > 0) {
    return { approve: false, reason: 'flags_present' };
  }
  if (i.contentChecked !== true) {
    return { approve: false, reason: 'content_unchecked' };
  }
  if (i.aiStatus !== 'clean' || typeof i.aiScore !== 'number' ||
      !Number.isFinite(i.aiScore) || i.aiScore < 0 ||
      i.aiScore >= 0.6) {
    return { approve: false, reason: 'ai_not_clean' };
  }
  return { approve: true, reason: 'clean_low_risk' };
}
