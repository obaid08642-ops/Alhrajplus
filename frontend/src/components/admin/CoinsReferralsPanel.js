import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "../../components/ui";
import api from "@/lib/api";
import AdminLoadError from "@/components/admin/AdminLoadError";
import { tr } from "@/contexts/I18nContext";
import {
  fill, normalizeAdminReferrals, normalizeEconomyConfig,
} from "@/lib/earnedCoins";

// Admin REVIEW only for earned-only coins + referrals: lists
// referral records and the server-defined reward/packages so abuse
// can be audited, and approve/reject a pending referral via
// POST /api/admin/referrals/{id}/review (Workers contract: reason
// required for both decisions; approve only unblocks the gated
// qualification path, reject credits 0). There is deliberately no
// grant and no balance edit here — coins are earned by referral
// only, never granted. The admin economy config (referral reward)
// and a per-user balance/ledger lookup are read/write below; the
// legacy meetup-stake queue is refund-only settlement.
const STATUS_KEYS = {
  pending: "معلق", // i18n-data: tr() key
  qualified: "مؤهل", // i18n-data: tr() key
  rewarded: "مكافأ", // i18n-data: tr() key
  rejected: "مرفوض", // i18n-data: tr() key
};
const REVIEW_KEYS = {
  flagged: "قيد المراجعة", // i18n-data: tr() key
  approved: "معتمد", // i18n-data: tr() key
  rejected: "مرفوض", // i18n-data: tr() key
};

// normalizeAdminReferrals drops review fields; read them from the
// raw rows (Workers + Python both send review_status) by id.
function reviewById(raw) {
  const list = Array.isArray(raw) ? raw
    : ["items", "referrals", "results"]
      .map((k) => raw?.[k]).find((v) => Array.isArray(v)) || [];
  const out = {};
  for (const row of list) {
    if (row && typeof row === "object" && row.id != null) {
      out[String(row.id)] = {
        reviewStatus: String(row.review_status || "").toLowerCase(),
        riskScore: Number(row.risk_score) || 0,
      };
    }
  }
  return out;
}

export default function CoinsReferralsPanel() {
  const [rows, setRows] = useState(null);
  const [config, setConfig] = useState(null);
  const [status, setStatus] = useState("");
  const [reviewStatus, setReviewStatus] = useState("");
  const [reasons, setReasons] = useState({});
  const [busyId, setBusyId] = useState("");
  const [errorId, setErrorId] = useState("");
  const [loadError, setLoadError] = useState("");
  const [rewardInput, setRewardInput] = useState("");
  const [configBusy, setConfigBusy] = useState(false);
  const [lookupId, setLookupId] = useState("");
  const [lookup, setLookup] = useState(null);
  const [lookupError, setLookupError] = useState("");
  const [meetups, setMeetups] = useState(null);
  const [meetupReasons, setMeetupReasons] = useState({});
  const seqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++seqRef.current;
    const [rowsRes, cfgRes] = await Promise.allSettled([
      api.get("/admin/referrals", {
        params: { ...(status ? { status } : {}),
          ...(reviewStatus ? { review_status: reviewStatus } : {}),
          limit: 300 },
      }),
      api.get("/admin/economy/config"),
    ]);
    if (seq !== seqRef.current) return;
    if (rowsRes.status === "fulfilled") {
      const review = reviewById(rowsRes.value?.data);
      setRows(normalizeAdminReferrals(rowsRes.value?.data)
        .map((r) => ({ ...r, ...(review[r.id] || {}) })));
    } else {
      setRows(null);
    }
    setLoadError(rowsRes.status === "rejected" || cfgRes.status === "rejected"
      ? tr("تعذر تحميل بيانات العملات والدعوات. حاول مرة أخرى.") : "");
    setConfig(cfgRes.status === "fulfilled"
      ? normalizeEconomyConfig(cfgRes.value?.data) : null);
  }, [status, reviewStatus]);

  useEffect(() => { load(); }, [load]);

  const loadMeetups = useCallback(async () => {
    try {
      const { data } = await api.get("/admin/meetup-stake-disputes", { params: { limit: 100 } });
      const items = Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : [];
      setMeetups(items.filter((r) => r && typeof r === "object" && r.viewing_id).slice(0, 100));
    } catch { setMeetups([]); }
  }, []);
  useEffect(() => { loadMeetups(); }, [loadMeetups]);

  const saveReward = async () => {
    const value = Number(rewardInput);
    if (!Number.isSafeInteger(value) || value < 0 || value > 10000 || configBusy) return;
    setConfigBusy(true);
    try {
      const { data } = await api.put("/admin/economy/config", { referral_coins: value });
      setConfig(normalizeEconomyConfig(data));
      setRewardInput("");
    } catch { setLoadError(tr("تعذر حفظ الإعداد")); }
    finally { setConfigBusy(false); }
  };

  const lookupUser = async () => {
    const id = lookupId.trim();
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) { setLookupError(tr("تعذر التحميل")); return; }
    setLookupError("");
    try {
      const { data } = await api.get(`/admin/coins/users/${encodeURIComponent(id)}`);
      setLookup(data && typeof data === "object" ? data : null);
    } catch { setLookup(null); setLookupError(tr("تعذر التحميل")); }
  };

  const refundMeetup = async (row) => {
    const reason = String(meetupReasons[row.viewing_id] || "").trim();
    if (!reason || busyId) return;
    setBusyId(row.viewing_id);
    try {
      await api.put(`/admin/meetup-stake-disputes/${encodeURIComponent(row.viewing_id)}`,
        { decision: "refund", role: row.role, reason });
      await loadMeetups();
    } catch { setErrorId(row.viewing_id); }
    finally { setBusyId(""); }
  };

  // Approve/reject only — never a coin grant. Reason is mandatory
  // (the Workers contract requires it for both decisions).
  const review = async (row, decision) => {
    const reason = String(reasons[row.id] || "").trim();
    if (!reason || busyId) return;
    setBusyId(row.id);
    setErrorId("");
    try {
      await api.post(
        `/admin/referrals/${encodeURIComponent(row.id)}/review`,
        { decision, reason });
      setReasons((prev) => ({ ...prev, [row.id]: "" }));
      await load();
    } catch {
      setErrorId(row.id);
    } finally {
      setBusyId("");
    }
  };

  const qualified = (rows || []).filter(
    (r) => r.status === "qualified" || r.status === "rewarded").length;
  const coinsShown = (rows || []).reduce((n, r) => n + r.rewardCoins, 0);
  const formatDate = (iso) => (iso ? new Date(iso).toLocaleDateString() : "—");

  return (
    <div className="space-y-4" data-testid="admin-coins-referrals-panel">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-arabic font-black text-xl text-[var(--text)]">{tr("مراجعة الإحالات والعملات المكتسبة")}</h2>
          <p className="text-xs text-[var(--text-muted)] font-arabic-body">{tr("مراجعة فقط — لا منح ولا تعديل من هنا")}</p>
          <p className="text-xs text-[var(--text-muted)] font-arabic-body">{tr("عملات مكتسبة فقط بالإحالة والدعوة — لا شراء ولا شحن ولا محفظة نقدية.")}</p>
        </div>
        <button type="button" onClick={load} className="min-h-[48px] min-w-[48px] p-2 rounded-xl border border-[var(--border)] bg-[var(--surface)]" aria-label={tr("تحديث")}>
          <Icon name="refresh" className="w-4 h-4" />
        </button>
      </div>

      {loadError && <AdminLoadError message={loadError} onRetry={load} testId="coins-referrals-load-error" />}

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          [tr("السجلات"), rows ? rows.length : "—"],
          [tr("إحالات مؤهلة"), rows ? qualified : "—"],
          [tr("العملات في العرض"), rows ? coinsShown : "—"],
          [tr("مكافأة العملات"),
            config?.rewardCoins != null
              ? fill(tr("مكافأة الدعوة المؤهلة: {n} عملة لك"), { n: config.rewardCoins })
              : "—"],
        ].map(([label, value]) => (
          <div key={label} className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5">
            <div className="font-arabic font-black text-base text-[var(--primary-text)]">{value}</div>
            <div className="text-xs text-[var(--text-muted)] font-arabic-body mt-0.5">{label}</div>
          </div>
        ))}
      </div>

      {config?.packages?.length > 0 && (
        <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4" data-testid="admin-coins-packages">
          <h3 className="font-arabic font-bold text-sm text-[var(--text)] mb-2">{tr("اختر باقة التمييز")}</h3>
          <ul className="space-y-1 text-sm font-arabic-body text-[var(--text)]">
            {config.packages.map((p) => (
              <li key={p.id} className="flex justify-between gap-3">
                <span className="font-mono text-xs">{p.id}</span>
                <span>{fill(tr("{n} ساعة"), { n: p.duration_hours })} · {fill(tr("تكلفة الباقة: {n} عملة"), { n: p.cost })}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid sm:grid-cols-2 gap-3">
        <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4" data-testid="admin-economy-config">
          <h3 className="font-arabic font-bold text-sm text-[var(--text)] mb-2">{tr("مكافأة العملات")}</h3>
          <div className="flex gap-2">
            <input type="number" inputMode="numeric" min="0" max="10000" value={rewardInput}
              onChange={(e) => setRewardInput(e.target.value.slice(0, 6))}
              placeholder={config?.rewardCoins != null ? String(config.rewardCoins) : ""}
              aria-label={tr("مكافأة العملات")}
              className="min-h-[48px] flex-1 bg-[var(--surface)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm" />
            <button type="button" disabled={configBusy || rewardInput === ""} onClick={saveReward}
              className="min-h-[48px] px-3 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] disabled:opacity-50">{tr("حفظ")}</button>
          </div>
        </div>
        <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4" data-testid="admin-coins-user-lookup">
          <h3 className="font-arabic font-bold text-sm text-[var(--text)] mb-2">{tr("رصيد العملات")}</h3>
          <div className="flex gap-2">
            <input type="text" value={lookupId} onChange={(e) => setLookupId(e.target.value.slice(0, 128))}
              placeholder="user_id" aria-label="user_id" dir="ltr"
              className="min-h-[48px] flex-1 bg-[var(--surface)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm" />
            <button type="button" onClick={lookupUser}
              className="min-h-[48px] px-3 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)]">{tr("بحث")}</button>
          </div>
          {lookup && <p className="text-sm font-arabic-body text-[var(--text)] mt-2">{tr("رصيد العملات")}: {Number(lookup.balance) || 0} · {tr("إحالات مؤهلة")}: {Number(lookup.qualified_referrals) || 0}</p>}
          {lookupError && <p className="text-xs text-[var(--text-muted)] mt-2">{lookupError}</p>}
        </div>
      </div>

      {meetups !== null && meetups.length > 0 && (
        <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4" data-testid="admin-meetup-stake-disputes">
          <h3 className="font-arabic font-bold text-sm text-[var(--text)] mb-2">{tr("استرداد ضمانات المقابلة القديمة")}</h3>
          <ul className="space-y-2">
            {meetups.map((row) => (
              <li key={`${row.viewing_id}-${row.role}`} className="flex flex-wrap items-center gap-2 text-sm font-arabic-body text-[var(--text)]">
                <span className="font-mono text-xs">{String(row.viewing_id).slice(0, 8)} · {row.role} · {Number(row.amount) || 0}</span>
                <input type="text" value={meetupReasons[row.viewing_id] || ""}
                  onChange={(e) => setMeetupReasons((prev) => ({ ...prev, [row.viewing_id]: e.target.value }))}
                  placeholder={tr("السبب")} aria-label={tr("السبب")}
                  className="min-h-[48px] flex-1 min-w-40 bg-[var(--surface)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm" />
                <button type="button" disabled={!String(meetupReasons[row.viewing_id] || "").trim() || busyId === row.viewing_id}
                  onClick={() => refundMeetup(row)}
                  className="min-h-[48px] px-3 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] disabled:opacity-50">{tr("استرداد")}</button>
                {errorId === row.viewing_id && <span className="text-xs text-[var(--text-muted)]">{tr("حدث خطأ")}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex gap-2">
        <select aria-label={tr("الحالة")} value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="min-h-[48px] bg-[var(--surface)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm">
          <option value="">{tr("كل الحالات")}</option>
          {Object.entries(STATUS_KEYS).map(([value, key]) => (
            <option key={value} value={value}>{tr(key)}</option>
          ))}
        </select>
        <select aria-label={tr("قيد المراجعة")} value={reviewStatus}
          onChange={(e) => setReviewStatus(e.target.value)}
          className="min-h-[48px] bg-[var(--surface)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm">
          <option value="">{tr("كل الحالات")}</option>
          {Object.entries(REVIEW_KEYS).map(([value, key]) => (
            <option key={value} value={value}>{tr(key)}</option>
          ))}
        </select>
      </div>

      <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-[var(--text-muted)] border-b border-[var(--border)]">
                <th className="p-3 text-start">ID</th>
                <th className="p-3 text-start">{tr("كود الداعي")}</th>
                <th className="p-3 text-start">{tr("المدعو")}</th>
                <th className="p-3 text-start">{tr("الحالة")}</th>
                <th className="p-3 text-start">{tr("مكافأة العملات")}</th>
                <th className="p-3 text-start">{tr("قيد المراجعة")}</th>
                <th className="p-3 text-start">{tr("التاريخ")}</th>
                <th className="p-3 text-start">{tr("إجراءات")}</th>
              </tr>
            </thead>
            <tbody>
              {(rows || []).map((r) => (
                <tr key={r.id} className="border-b border-[var(--border)]/50">
                  <td className="p-3 font-mono">{r.id.slice(0, 8)}</td>
                  <td className="p-3 font-mono">{r.inviterCode}</td>
                  <td className="p-3 font-mono">{r.inviteeId.slice(0, 8)}</td>
                  <td className="p-3">{r.status ? tr(STATUS_KEYS[r.status]) : "—"}</td>
                  <td className="p-3 font-latin">{r.rewardCoins}</td>
                  <td className="p-3">{REVIEW_KEYS[r.reviewStatus] ? tr(REVIEW_KEYS[r.reviewStatus]) : "—"}</td>
                  <td className="p-3 font-latin">{formatDate(r.createdAt)}</td>
                  <td className="p-3">
                    {r.status === "pending" ? (
                      <div className="flex flex-col gap-2 min-w-[180px]">
                        <input type="text" value={reasons[r.id] || ""}
                          onChange={(e) => setReasons((prev) => ({ ...prev, [r.id]: e.target.value }))}
                          placeholder={tr("السبب")} aria-label={tr("سبب الرفض")}
                          className="min-h-[48px] bg-[var(--surface)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm" />
                        <div className="flex gap-2">
                          <button type="button" disabled={!String(reasons[r.id] || "").trim() || busyId === r.id}
                            onClick={() => review(r, "approve")}
                            className="min-h-[48px] px-3 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] disabled:opacity-50">
                            {tr("قبول")}
                          </button>
                          <button type="button" disabled={!String(reasons[r.id] || "").trim() || busyId === r.id}
                            onClick={() => review(r, "reject")}
                            className="min-h-[48px] px-3 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] disabled:opacity-50">
                            {tr("رفض")}
                          </button>
                        </div>
                        {errorId === r.id && (
                          <span className="text-xs text-[var(--text-muted)]">{tr("حدث خطأ")}</span>
                        )}
                      </div>
                    ) : "—"}
                  </td>
                </tr>
              ))}
              {rows !== null && rows.length === 0 && (
                <tr><td colSpan="8" className="p-8 text-center text-[var(--text-muted)]">{tr("لا توجد إحالات بعد")}</td></tr>
              )}
              {rows === null && (
                <tr><td colSpan="8" className="p-8 text-center text-[var(--text-muted)]">{tr("تعذر تحميل بيانات العملات والدعوات. حاول مرة أخرى.")}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
