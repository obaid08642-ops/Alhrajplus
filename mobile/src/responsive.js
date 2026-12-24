// Responsive layout helpers (pure, unit-tested). The app declares
// ios.supportsTablet=true and Android foldables/split-screen can resize
// the window at runtime, so grids must derive columns from the CURRENT
// width (useWindowDimensions), never a module-load Dimensions snapshot.

// --- watch-0542 hardening helpers (correct-data behaviour preserved) ---
const recOf = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const arrOf = (v) => (Array.isArray(v) ? v : []);
const fieldOf = (v, key) => { try { return recOf(v)[key]; } catch (_) { return undefined; } };
const textOf = (v, cap = 200) => (typeof v === "string" || typeof v === "number"
  ? String(v).replace(/[\u0000-\u001F\u007F]/g, " ").slice(0, cap) : "");
const finiteOf = (v, fb = 0) => (typeof v === "number" && Number.isFinite(v) ? v : fb);
const clampOf = (v, lo, hi, fb = lo) => Math.min(hi, Math.max(lo, finiteOf(v, fb)));
const countOf = (v) => Math.round(clampOf(v, 0, 1000000000));
const idOf = (v) => { const s = textOf(v, 128).trim(); return s && !/[\s/\\?#]/.test(s) ? s : ""; };
const rowsOf = (v, key = "id") => { // non-array/null-row/duplicate/missing-id sanitization
  const seen = new Set(); const out = [];
  for (const row of arrOf(v)) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const k = idOf(fieldOf(row, key));
    if (!k || seen.has(k)) continue; seen.add(k);
    out.push(row); if (out.length >= 500) break;
  }
  return out;
};
const tOf = (fn) => (typeof fn === "function"
  ? (s) => { try { const r = fn(s); return typeof r === "string" && r ? r.slice(0, 500) : textOf(s, 500); } catch (_) { return textOf(s, 500); } }
  : (s) => textOf(s, 500));
const fnOf = (fn) => (typeof fn === "function" ? fn : () => {});
const urlOf = (v) => { // scheme whitelist: unknown never opened raw
  const u = textOf(v, 2048).trim();
  return /^(https?:\/\/|tel:|mailto:)/i.test(u) ? u : "";
};
// double-tap guard: same action key inside the window is dropped
const lastTapAt = new Map();
const tapGuard = (key, ms = 600) => {
  const now = Date.now();
  if (now - (lastTapAt.get(key) || 0) < ms) return false;
  lastTapAt.set(key, now); return true;
};

export function columnsForWidth(width) {
  // Only a real finite number sizes the grid: bool/string/Infinity widths
  // (true, "900", a throwing valueOf) used to coerce into a column count.
  const w = clampOf(width, 0, 100000, 0);
  if (w >= 1200) return 5;
  if (w >= 900) return 4;
  if (w >= 600) return 3;
  return 2;
}
export function cardWidthFor(width, columns, options) {
  // Guarded options (throwing getters / non-object) and clamped finite
  // inputs: a NaN gap/padding/width used to yield a NaN card width, and
  // a fractional/huge column count broke the grid math.
  const gap = clampOf(fieldOf(options, "gap"), 0, 200, 10);
  const padding = clampOf(fieldOf(options, "padding"), 0, 200, 12);
  const w = clampOf(width, 0, 100000, 0);
  const cols = Math.round(clampOf(columns, 1, 12, columnsForWidth(w)));
  const fit = Math.floor((w - padding * 2 - gap * (cols - 1)) / cols);
  // The 120px floor overflowed narrow panes (split-screen/foldable
  // at ~240dp: 2 columns fit 103px each, but 120px cards totalled
  // 274px and clipped). Never return a card wider than its column.
  return fit >= 120 ? fit : Math.max(1, fit);
}
export function clampFabPosition(pos, options) {
  // Every dimension is a clamped finite number and pos/options getters
  // are guarded: NaN/Infinity/string dimensions used to pin the FAB at
  // NaN (invisible) instead of the documented default corner.
  const width = clampOf(fieldOf(options, "width"), 0, 100000, 0);
  const height = clampOf(fieldOf(options, "height"), 0, 100000, 0);
  const size = clampOf(fieldOf(options, "size"), 1, 512, 56);
  const margin = clampOf(fieldOf(options, "margin"), 0, 512, 16);
  const top = clampOf(fieldOf(options, "top"), 0, 10000, 80);
  const bottom = clampOf(fieldOf(options, "bottom"), 0, 10000, 160);
  // On a pane narrower/shorter than the FAB plus margins, the old
  // max(margin, ...) pinned it partly off-screen; clamp inside.
  const maxX = width - size - margin >= margin
    ? width - size - margin
    : Math.max(0, width - size);
  const maxY = height - size - bottom >= top
    ? height - size - bottom
    : Math.max(0, Math.min(top, height - size));
  const rawX = fieldOf(pos, "x");
  const rawY = fieldOf(pos, "y");
  return Object.freeze({
    x: Math.min(Math.max(Math.min(margin, maxX), finiteOf(rawX, maxX)), maxX),
    y: Math.min(Math.max(Math.min(top, maxY), finiteOf(rawY, maxY)), maxY),
  });
}

// Frozen one-shot layout summary for a window size (unknown/malformed
// dimensions degrade to the 2-column phone layout, never NaN).
export function responsiveLayoutOf(width, height) {
  const w = clampOf(width, 0, 100000, 0);
  const columns = columnsForWidth(w);
  return Object.freeze({
    width: w,
    height: clampOf(height, 0, 100000, 0),
    columns,
    cardWidth: cardWidthFor(w, columns),
    count: countOf(columns),
  });
}
