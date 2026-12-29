// Call-start failure copy (2026-12-29 per-user busy guard), mobile
// mirror of frontend/src/lib/callStartError.js. The backend answers
// 409 call_peer_busy / call_self_busy / call_already_ringing and 403
// messaging_unavailable; every other failure keeps the generic
// message. Arabic source strings are the i18n keys (src/i18n carries
// en/ur/hi/bn/fr); the caller passes them through t(). Peer-busy copy
// never reveals who the peer is talking to, and
// messaging_unavailable never reveals a block.
const COPY = {
  call_peer_busy:
    "هذا المستخدم في مكالمة أخرى الآن. حاول مرة أخرى بعد قليل.", // i18n-data: Arabic source key, caller translates via tr()/t(), all locales carry it
  call_self_busy:
    "أنت في مكالمة أخرى الآن. أنهِها أولًا ثم حاول مرة أخرى.", // i18n-data: Arabic source key, caller translates via tr()/t(), all locales carry it
  call_already_ringing: "توجد مكالمة جارية بالفعل في هذه المحادثة.", // i18n-data: Arabic source key, caller translates via tr()/t(), all locales carry it
  messaging_unavailable: "لا يمكن بدء مكالمة مع هذا المستخدم الآن.", // i18n-data: Arabic source key, caller translates via tr()/t(), all locales carry it
};

export function callStartErrorCode(err) {
  try {
    const data = err?.response?.data ?? err?.data ?? null;
    const code = data?.code ?? data?.detail ?? null;
    return typeof code === "string"
      && Object.prototype.hasOwnProperty.call(COPY, code) ? code : null;
  } catch {
    return null;
  }
}

/** Arabic source string for t(), or null for the generic message. */
export function callStartErrorText(err) {
  const code = callStartErrorCode(err);
  return code ? COPY[code] : null;
}
