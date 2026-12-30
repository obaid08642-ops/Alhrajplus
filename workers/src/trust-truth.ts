// S09 single source of truth for trust tiers and badges.
//
// One formula, used by gap-routes (own trust), discovery-routes
// (seller profile) and phase5-trust (seller trust payload). Before
// S09 three different formulas could show three different tiers for
// the same seller depending on the screen.
//
// Honesty rules baked in:
//  - phone counts ONLY when the number itself was proven
//    (phone_proof_method set: telegram_contact share or an OTP sent
//    to that exact number). A code sent to email/Telegram proves
//    that channel, never an arbitrary phone number.
//  - "sold" listings a seller marks alone never count. Only deals
//    confirmed by BOTH parties count, and only ratings tied to a
//    confirmed deal enter the rating aggregate.
//  - identity/licence badges require evidence reference + a second
//    reviewer + a future expiry (enforced at grant time and read
//    time). Official identity is legally BLOCKED: no document or
//    selfie collection, badge never activates from admin UI alone.
//  - every badge carries a written meaning and its limits. No badge
//    is a platform guarantee.

export interface TrustFacts {
  accountAgeDays: number;
  emailVerified: boolean;
  /** True only with a recorded proof method for the number itself. */
  phoneProven: boolean;
  phoneVerifiedAt: number | null;
  identityVerified: boolean;
  identityExpiresAt: number | null;
  licenceVerified: boolean;
  licenceExpiresAt: number | null;
  /** Deals confirmed by both parties (never self-marked sold). */
  confirmedDeals: number;
  /** Ratings tied to confirmed deals only. */
  dealRatingAvg: number | null;
  dealRatingCount: number;
  activeListings: number;
  vouchesReceived: number;
  openReports: number;
}

export interface BadgeMeaning {
  key: string;
  label_ar: string;
  meaning_ar: string;
  earned: boolean;
  expires_at: string | null;
}

export interface TrustResult {
  score: number;
  tier: 'new' | 'contact_verified' | 'established' | 'trusted';
  badge: boolean;
  criteria: Array<{ key: string; earned: boolean; points: number; max_points: number; value?: number }>;
  earned: string[];
  badges: BadgeMeaning[];
}

const iso = (ms: number | null): string | null =>
  ms !== null && Number.isFinite(ms) && ms > 0
    ? new Date(Math.min(4102444800000, ms)).toISOString() : null;

const nonNeg = (v: number): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0;

export const BADGE_MEANINGS_AR: Record<string, { label: string; meaning: string }> = {
  phone_verified: {
    label: 'هاتف مؤكد',
    meaning: 'أكّد صاحب الحساب التحكم في رقم الهاتف نفسه بمشاركة جهة اتصال رسمية أو رمز وصل إلى الرقم ذاته. لا يثبت الهوية ولا يضمن أي صفقة.',
  },
  email_verified: {
    label: 'بريد مؤكد',
    meaning: 'أكّد صاحب الحساب التحكم في البريد الإلكتروني. لا يثبت الهوية ولا يضمن أي صفقة.',
  },
  established: {
    label: 'عضو راسخ',
    meaning: 'حساب عمره 90 يومًا على الأقل مع نشاط حقيقي. وصف لمدة الحساب ونشاطه فقط، وليس ضمانًا.',
  },
  confirmed_deals: {
    label: 'صفقات مؤكدة',
    meaning: 'عدد صفقات أكّدها الطرفان داخل المنصة. التأكيد يثبت اتفاق حسابين، ولا تضمن شاري السلعة أو المال.',
  },
  deal_ratings: {
    label: 'تقييم بعد صفقة',
    meaning: 'متوسط تقييمات مربوطة بصفقات مؤكدة من الطرفين فقط، ويُعرض عددها بجانبه.',
  },
  identity_verified: {
    label: 'هوية متحقق منها',
    meaning: 'محجوبة قانونيًا حاليًا: لا تُجمع صورة هوية أو سيلفي ولا تُفعَّل الشارة حتى مزود رسمي معتمد ومراجعة قانونية. حتى عند تفعيلها مستقبلًا لا تثبت ملكية سلعة أو أمانة.',
  },
  licence_verified: {
    label: 'ترخيص مُراجَع',
    meaning: 'رُوجع مرجع إثبات الترخيص من مراجعين اثنين وله تاريخ انتهاء معروض. لا يعني ضمان المنصة للنشاط أو الصفقات.',
  },
};

export function computeTrust(facts: TrustFacts): TrustResult {
  const age = nonNeg(facts.accountAgeDays);
  const deals = nonNeg(facts.confirmedDeals);
  const ratingCount = nonNeg(facts.dealRatingCount);
  const ratingAvg = typeof facts.dealRatingAvg === 'number' &&
      Number.isFinite(facts.dealRatingAvg) && ratingCount > 0
    ? Math.min(5, Math.max(0, facts.dealRatingAvg)) : null;
  const openReports = nonNeg(facts.openReports);
  const agePoints = age >= 365 ? 15 : age >= 180 ? 12 : age >= 90 ? 9
    : age >= 30 ? 6 : age >= 7 ? 3 : 0;
  const criteria: TrustResult['criteria'] = [
    { key: 'phone_verified', earned: facts.phoneProven === true,
      points: facts.phoneProven ? 15 : 0, max_points: 15 },
    { key: 'email_verified', earned: facts.emailVerified === true,
      points: facts.emailVerified ? 10 : 0, max_points: 10 },
    { key: 'identity_verified', earned: facts.identityVerified === true,
      points: facts.identityVerified ? 15 : 0, max_points: 15 },
    { key: 'account_age', earned: agePoints > 0, points: agePoints,
      max_points: 15, value: age },
    { key: 'confirmed_deals', earned: deals > 0,
      points: Math.min(20, deals * 4), max_points: 20, value: deals },
    { key: 'deal_ratings', earned: ratingCount > 0,
      points: ratingAvg === null ? 0
        : Math.min(25, Math.round((ratingAvg / 5) * 15 +
            Math.min(ratingCount, 20) / 20 * 10)),
      max_points: 25, value: ratingCount },
  ];
  const penalty = Math.min(30, openReports * 10);
  if (openReports > 0) {
    criteria.push({ key: 'open_reports', earned: false,
      points: -penalty, max_points: 0, value: openReports });
  }
  const score = Math.max(0, Math.min(100,
    criteria.reduce((sum, c) => sum + c.points, 0)));
  const contactOk = facts.phoneProven === true;
  const tier: TrustResult['tier'] =
    score >= 75 && contactOk && ratingCount >= 3 && openReports === 0
      ? 'trusted'
      : score >= 50 && contactOk ? 'established'
      : score >= 25 && contactOk ? 'contact_verified' : 'new';
  const badgeState: Array<[string, boolean, number | null]> = [
    ['phone_verified', facts.phoneProven === true, null],
    ['email_verified', facts.emailVerified === true, null],
    ['established', age >= 90 && (nonNeg(facts.activeListings) > 0 || deals > 0), null],
    ['confirmed_deals', deals > 0, null],
    ['deal_ratings', ratingCount > 0, null],
    ['identity_verified', facts.identityVerified === true, facts.identityExpiresAt],
    ['licence_verified', facts.licenceVerified === true, facts.licenceExpiresAt],
  ];
  const badges: BadgeMeaning[] = badgeState.map(([key, earned, expires]) => ({
    key,
    label_ar: BADGE_MEANINGS_AR[key]!.label,
    meaning_ar: BADGE_MEANINGS_AR[key]!.meaning,
    earned,
    expires_at: iso(expires),
  }));
  return {
    score,
    tier,
    badge: tier !== 'new',
    criteria,
    earned: criteria.filter((c) => c.points > 0).map((c) => c.key),
    badges,
  };
}

/** Grant validity shared by every identity/licence read path: a row
 *  counts only with evidence, a second reviewer distinct from the
 *  first, and a future expiry within the one-year cap. Legacy rows
 *  granted without these never surface as verified. */
export function grantIsValid(row: {
  evidence_ref?: unknown;
  reviewer_id?: unknown;
  second_reviewer_id?: unknown;
  expires_at?: unknown;
} | null | undefined, now: number): boolean {
  if (!row || typeof row !== 'object') return false;
  const evidence = typeof row.evidence_ref === 'string'
    ? row.evidence_ref.trim() : '';
  const first = typeof row.reviewer_id === 'string' ? row.reviewer_id : '';
  const second = typeof row.second_reviewer_id === 'string'
    ? row.second_reviewer_id : '';
  const expires = typeof row.expires_at === 'number' ? row.expires_at : NaN;
  return evidence.length >= 4 && evidence.length <= 200 &&
    first.length > 0 && second.length > 0 && first !== second &&
    Number.isFinite(expires) && expires > now &&
    expires <= now + 366 * 86_400_000;
}

export const SAFE_MEETING_ITEMS = [
  'meet_public_place',
  'bring_companion',
  'inspect_before_paying',
  'no_advance_transfer',
  'keep_chat_in_app',
  'verify_documents',
  'share_meeting_details',
  'trust_your_instinct',
] as const;

export const SAFE_MEETING_MEANINGS_AR: Record<string, string> = {
  meet_public_place: 'قابل الطرف الآخر في مكان عام ومضاء، ويفضل نهارًا.',
  bring_companion: 'اصطحب شخصًا معك خاصة عند معاينة سيارة أو سلعة غالية.',
  inspect_before_paying: 'عاين السلعة وجرّبها جيدًا قبل دفع أي مبلغ.',
  no_advance_transfer: 'لا تحوّل أي مبلغ مقدمًا لشخص لا تعرفه، مهما كان السبب.',
  keep_chat_in_app: 'أبقِ التواصل داخل المنصة حتى تتم المعاينة.',
  verify_documents: 'تحقق من أوراق السلعة ومطابقتها للبائع.',
  share_meeting_details: 'أخبر شخصًا تثق به بمكان وموعد المقابلة.',
  trust_your_instinct: 'إذا شعرت بعدم الارتياح، ألغِ المقابلة وبلّغ من المنصة.',
};
