// AI moderation law (2026-12-27): workers mirror of backend
// ai_moderate_listing (server.py 14235-14311). Gemini
// classifies title+description; risky = score >= 0.6 AND at
// least one KNOWN category. Fail-closed: anything malformed
// parses to null and nothing is written or flagged -- a
// missing provider key, a provider error, or an invented
// category can never accuse a listing. Categories are an
// allowlist (backend prompt law), never free text, so the
// ai:<category> moderation flags stay bounded tokens.
export const AI_MODERATION_CATEGORIES = [
  'scam', 'drugs', 'adult', 'fraud', 'weapons', 'hate',
  'fake', 'prohibited',
];
export const AI_RISKY_MIN_SCORE = 0.6;

const CATEGORY_SET = new Set(AI_MODERATION_CATEGORIES);

// Backend system prompt, verbatim (server.py 14255-14261).
export const AI_MODERATION_SYSTEM_PROMPT =
  'أنت نظام كشف محتوى لتطبيق إعلانات مبوّبة عربي يعمل في دول الخليج ومصر. ' +
  'صنّف الإعلان عبر إرجاع JSON فقط بهذا الشكل بدون أي شرح إضافي: ' +
  '{"score":0.0-1.0,"categories":[],"reason":"..."} ' +
  'categories ممكن أن تحتوي: scam, drugs, adult, fraud, weapons, hate, fake, prohibited. ' +
  'score = أعلى احتمال للمحتوى الضار (0=آمن، 1=مؤكد). reason ≤ 80 حرف عربي.';

// Backend blob law: title[:300] + description[:1500].
export function aiModerationBlob(title, description) {
  const t = typeof title === 'string' ? title.slice(0, 300) : '';
  const d = typeof description === 'string'
    ? description.slice(0, 1500) : '';
  return `${t}\n${d}`;
}

// Parse the provider reply text. Returns null on ANY doubt:
// no JSON object, non-finite/out-of-range score, categories
// not an array. Unknown categories are dropped (never
// stored, never flagged); duplicates collapse; cap 6
// (backend law). Reason is bounded plain text, cap 120.
export function parseAiModerationResult(text) {
  if (typeof text !== 'string' || text.length === 0 ||
      text.length > 8000) return null;
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  let result;
  try { result = JSON.parse(match[0]); } catch { return null; }
  if (!result || typeof result !== 'object' ||
      Array.isArray(result)) return null;
  const score = result.score;
  if (typeof score !== 'number' || !Number.isFinite(score) ||
      score < 0 || score > 1) return null;
  if (!Array.isArray(result.categories)) return null;
  const categories = [...new Set(result.categories
    .filter((c) => typeof c === 'string' && CATEGORY_SET.has(c)))]
    .slice(0, 6);
  const reason = typeof result.reason === 'string'
    ? result.reason.replace(/[\u0000-\u001f\u007f]/g, ' ')
      .trim().slice(0, 120)
    : '';
  return {
    score: Math.round(score * 1000) / 1000,
    categories,
    reason,
    risky: score >= AI_RISKY_MIN_SCORE && categories.length > 0,
  };
}
