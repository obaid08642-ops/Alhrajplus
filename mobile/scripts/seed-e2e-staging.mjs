// S27 auth-flow seed: create/refresh the disposable staging accounts
// and peer chat message the Maestro full suite needs, then print the
// exact E2E_* values to plant as GitHub secrets (owner plants them;
// this script never writes secrets anywhere).
//
// Usage (staging only, never production):
//   E2E_BACKEND_URL=https://<staging>/api \
//   E2E_SEED_PASSWORD='<disposable staging password>' \
//   node mobile/scripts/seed-e2e-staging.mjs
//
// Idempotent: existing accounts log in instead of re-registering;
// the seed message is sent only if the thread does not already
// contain it. Fails closed on production-looking hosts, missing
// env, MFA challenges, or any non-2xx step (named, no values).
import { pathToFileURL } from "node:url";

export const SEED_MSG_TEXT = "رسالة بذرة E2E شاري";
export const BUYER_EMAIL = "e2e-buyer@staging.shaary.invalid";
export const PEER_EMAIL = "e2e-peer@staging.shaary.invalid";

const PROD_HOSTS = [
  "shaary.net", "api.shaary.net", "media.shaary.net",
  "alhrajplus.onrender.com",
];

export function assertStagingUrl(raw) {
  if (!raw) throw new Error("E2E_BACKEND_URL is required (staging API base, e.g. https://<staging>/api)");
  let url;
  try { url = new URL(raw); } catch { throw new Error("E2E_BACKEND_URL is not a valid URL"); }
  if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
    throw new Error("E2E_BACKEND_URL must be https (localhost excepted for local staging)");
  }
  if (PROD_HOSTS.includes(url.hostname) || url.hostname.endsWith(".shaary.net")) {
    throw new Error(`refusing to seed production host ${url.hostname}; staging only`);
  }
  return url.toString().replace(/\/$/, "");
}

async function call(fetchFn, base, method, path, { token, body } = {}) {
  const res = await fetchFn(`${base}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch { /* named below */ }
  return { status: res.status, data };
}

function tokenOf(data) {
  const t = data?.access_token || data?.token;
  return typeof t === "string" && t.length >= 10 ? t : null;
}

async function ensureAccount(fetchFn, base, email, password, name) {
  const reg = await call(fetchFn, base, "POST", "/auth/register", {
    body: { email, password, name, country: "EG", language: "ar" },
  });
  if (reg.status >= 200 && reg.status < 300 && tokenOf(reg.data)) {
    return tokenOf(reg.data);
  }
  if (reg.status !== 409) {
    throw new Error(`register ${email} failed: HTTP ${reg.status} ${reg.data?.error || reg.data?.detail || ""}`.trim());
  }
  const login = await call(fetchFn, base, "POST", "/auth/login", {
    body: { email, password },
  });
  if (login.data?.mfa_challenge || login.data?.challenge_id) {
    throw new Error(`login ${email} returned an MFA challenge; seed accounts must have MFA off`);
  }
  const token = tokenOf(login.data);
  if (!token) throw new Error(`login ${email} failed: HTTP ${login.status} (wrong E2E_SEED_PASSWORD for existing account?)`);
  return token;
}

async function meId(fetchFn, base, token, label) {
  const me = await call(fetchFn, base, "GET", "/auth/me", { token });
  const id = me.data?.id || me.data?.user?.id;
  if (me.status !== 200 || typeof id !== "string" || !id) {
    throw new Error(`/auth/me for ${label} failed: HTTP ${me.status}`);
  }
  return id;
}

export async function seed(fetchFn, base, password) {
  if (!password || password.length < 8) {
    throw new Error("E2E_SEED_PASSWORD is required (>=8 chars, disposable staging only)");
  }
  const buyerToken = await ensureAccount(fetchFn, base, BUYER_EMAIL, password, "E2E Buyer");
  const peerToken = await ensureAccount(fetchFn, base, PEER_EMAIL, password, "E2E Peer");
  const peerId = await meId(fetchFn, base, peerToken, "peer");
  await meId(fetchFn, base, buyerToken, "buyer");
  // Peer opens the thread with the buyer and seeds the exact message
  // flows 158/161 assert/pin, unless it is already there.
  const buyerId = await meId(fetchFn, base, buyerToken, "buyer");
  const open = await call(fetchFn, base, "POST", "/chat/conversations", {
    token: peerToken, body: { receiver_id: buyerId },
  });
  if (open.status < 200 || open.status >= 300) {
    throw new Error(`open conversation failed: HTTP ${open.status}`);
  }
  const list = await call(fetchFn, base, "GET", "/chat/conversations?limit=50", { token: peerToken });
  const rows = list.data?.conversations || list.data?.items || [];
  const already = Array.isArray(rows) && rows.some(
    (r) => typeof r?.last_body === "string" && r.last_body.includes(SEED_MSG_TEXT));
  if (!already) {
    const send = await call(fetchFn, base, "POST", "/chat/send", {
      token: peerToken,
      body: {
        receiver_id: buyerId,
        text: SEED_MSG_TEXT,
        client_message_id: `e2e-seed-${peerId}`,
      },
    });
    if (send.status < 200 || send.status >= 300) {
      throw new Error(`seed message send failed: HTTP ${send.status}`);
    }
  }
  return {
    E2E_EMAIL: BUYER_EMAIL,
    E2E_SELLER_ID: peerId,
    E2E_SEED_MSG_TEXT: SEED_MSG_TEXT,
    seeded_message: already ? "already-present" : "sent",
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const base = assertStagingUrl(process.env.E2E_BACKEND_URL);
    const out = await seed(fetch, base, process.env.E2E_SEED_PASSWORD);
    console.log("Seed complete. Plant these as GitHub Actions secrets (owner step):");
    console.log(`E2E_EMAIL=${out.E2E_EMAIL}`);
    console.log("E2E_PASSWORD=<the E2E_SEED_PASSWORD you just used>");
    console.log(`E2E_SELLER_ID=${out.E2E_SELLER_ID}`);
    console.log(`E2E_SEED_MSG_TEXT=${out.E2E_SEED_MSG_TEXT}`);
    console.log(`seed message: ${out.seeded_message}`);
    console.log("Also required: at least one live staging listing with a visible phone (flow 156) and one feed listing (flow 03).");
  } catch (e) {
    console.error(`seed-e2e-staging: ${e.message}`);
    process.exit(1);
  }
}
