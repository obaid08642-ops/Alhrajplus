#!/usr/bin/env python3
"""Static Maestro coverage guard (no device): appId, runner parity,
guest+auth flow testIDs exist in mobile source, login-subflow
cold-start contract, full-suite env completeness in both runners.
Run from anywhere: python3 mobile/scripts/check-maestro-static.py
Every flows/*.yaml must be wired: guest-listed in both runners,
auth (login subflow, full suite), or the two documented full-only
guest-tagged flows (11/14, need E2E_SELLER_ID). A flow outside
flows/ (the retired groupb/ spec dir) is a FAILURE, not a warning:
unwired spec flows rot silently (S27 retired all four: three were
duplicates of 154/157/161+168, video-call was promoted to 170). Android-only Back
(pressKey: Back / - back) in a guest flow is a FAILURE unless it sits
inside a runFlow gated `platform: Android` (iOS has no Back key; the
iOS branch must use edge-swipe / backdrop tap / hideKeyboard)."""
import glob, os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
fail, warn = [], []

# Source = mobile/src + mobile/App.js only. The old mobile/**/*.js
# glob walked node_modules after yarn install (minutes, and foreign
# testIDs could mask a missing app testID).
SRC_FILES = sorted(glob.glob(os.path.join(ROOT, "mobile/src/**/*.js"), recursive=True)) \
    + [os.path.join(ROOT, "mobile/App.js")]
src = ""
for p in SRC_FILES:
    src += open(p, errors="ignore").read()
static = set(re.findall(r'testID\s*=\s*["\']([\w\-]+)["\']', src))
static |= set(re.findall(r'testID:\s*["\']([\w\-]+)["\']', src))
for m in re.finditer(r'testID\s*=\s*\{([^}]{0,120})\}', src):
    static |= set(re.findall(r'["\']([\w\-]{3,})["\']', m.group(1)))
prefixes = set(re.findall(r'testID\s*=\s*\{`([\w\-]+)\$\{', src))
# Option-object testIDs (shared picker): testID: `lang-opt-${code}`
prefixes |= set(re.findall(r'testID:\s*`([\w\-]+)\$\{', src))
# Sheet close ids passed as a named prop: closeTestID="..."
static |= set(re.findall(r'closeTestID\s*=\s*["\']([\w\-]+)["\']', src))
# Variable-prefix testIDs: testID={`${testPrefix}-${tab.name}`} where
# testPrefix is assigned ONLY string literals (ternary) in source.
# Expand each literal + the literal text after the interpolation;
# a variable with any non-literal assignment is not recognised.
_var_lits = {}
for _m in re.finditer(r'\bconst\s+(\w+)\s*=\s*([^;]+);', src):
    _rhs = _m.group(2)
    # Ternary: only the branches after the first ? must be literals;
    # the condition may reference variables. Plain assignment: the
    # whole RHS must be one literal.
    _branches = _rhs.split('?', 1)[1] if '?' in _rhs else _rhs
    _lits = re.findall(r'["\']([\w\-]+)["\']', _branches)
    _rest = re.sub(r'["\'][\w\-]+["\']', '', _branches)
    if _lits and not re.search(r'[\w$]', _rest):
        _var_lits.setdefault(_m.group(1), set()).update(_lits)
for _m in re.finditer(r'testID\s*=\s*\{`\$\{(\w+)\}([\w\-]*)\$\{', src):
    for _lit in _var_lits.get(_m.group(1), ()):
        prefixes.add(_lit + _m.group(2))
# `${testID}-suffix` components (GuestGate/StateBlock/SectionShell):
# instantiated ids are <base>-<suffix> where base is a static testID.
suffixes = set(re.findall(r'testID=\{`\$\{testID\}-([\w\-]+)`\}', src))

# Helper-parameter testIDs: `const socialBtn = (..., testID, ...) => (
# <TouchableOpacity testID={testID} ... />)` called as
# socialBtn(..., "mobile-google-btn", ...). The literal never sits next
# to `testID=`, so the regexes above miss it (false FAILs for the social
# buttons in flows 04/48). Recognise ONLY a plain string literal passed
# at the exact parameter position that feeds testID={param} inside that
# helper's own body, in the same file. No name whitelist: an id that
# appears nowhere as such an argument (or only at another position, or
# as a variable) still fails.
def _mask(t):
    # Blank string/comment contents, preserving length and newlines, so
    # structure scans never match inside a literal. Template literals
    # are blanked whole; that can only miss a recognition (fail-closed).
    out, i = list(t), 0
    while i < len(t):
        c = t[i]
        if c in "\"'`":
            j = i + 1
            while j < len(t) and t[j] != c:
                j += 2 if t[j] == "\\" else 1
            for k in range(i + 1, min(j, len(t))):
                if out[k] != "\n":
                    out[k] = " "
            i = j + 1
        elif t.startswith("//", i) or t.startswith("/*", i):
            end = t.find("\n", i) if t.startswith("//", i) else t.find("*/", i)
            end = len(t) if end < 0 else end
            for k in range(i, end):
                if out[k] != "\n":
                    out[k] = " "
            i = end
        else:
            i += 1
    return "".join(out)

def _span(t, i):
    # t[i] is ( { or [ in masked text; index just past its matching close.
    pairs, stack = {"(": ")", "{": "}", "[": "]"}, []
    while i < len(t):
        if t[i] in pairs:
            stack.append(pairs[t[i]])
        elif stack and t[i] == stack[-1]:
            stack.pop()
            if not stack:
                return i + 1
        i += 1
    return len(t)

def _split_top(masked):
    # (start, end) spans of top-level comma-separated parts.
    parts, depth, start = [], 0, 0
    for i, c in enumerate(masked):
        if c in "([{":
            depth += 1
        elif c in ")]}":
            depth -= 1
        elif c == "," and depth == 0:
            parts.append((start, i))
            start = i + 1
    parts.append((start, len(masked)))
    return parts

for _p in SRC_FILES:
    _text = open(_p, errors="ignore").read()
    _masked = _mask(_text)
    _defs = []  # (helper name, definition start, params, body span)
    for _m in re.finditer(r'\b(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s*)?\(', _masked):
        _close = _span(_masked, _m.end() - 1)
        _arrow = re.match(r'\s*=>\s*', _masked[_close:_close + 40])
        if not _arrow:
            continue
        _body = _close + _arrow.end()
        _end = _span(_masked, _body) if _masked[_body:_body + 1] in ("(", "{") \
            else _masked.find(";", _body)
        _defs.append((_m.group(1), _m.start(),
                      _masked[_m.end():_close - 1], _body,
                      len(_masked) if _end < 0 else _end))
    for _m in re.finditer(r'\bfunction\s+(\w+)\s*\(', _masked):
        _close = _span(_masked, _m.end() - 1)
        _brace = re.match(r'\s*\{', _masked[_close:_close + 40])
        if not _brace:
            continue
        _body = _close + _brace.end() - 1
        _defs.append((_m.group(1), _m.start(),
                      _masked[_m.end():_close - 1], _body,
                      _span(_masked, _body)))
    for _name, _def_at, _params, _body, _end in _defs:
        _plain = []
        for _s, _e in _split_top(_params):
            _pm = re.fullmatch(r'\s*(\w+)\s*(?:=.*)?', _params[_s:_e], re.S)
            _plain.append(_pm.group(1) if _pm else None)
        _body_masked = _masked[_body:_end]
        _positions = {_plain.index(_g) for _g in
                      re.findall(r'testID\s*=\s*\{\s*(\w+)\s*\}', _body_masked) +
                      re.findall(r'testID\s*:\s*(\w+)\b', _body_masked)
                      if _g in _plain}
        for _pos in _positions:
            for _call in re.finditer(r'\b' + re.escape(_name) + r'\s*\(', _masked):
                if _call.start() == _def_at or \
                        _masked[max(0, _call.start() - 9):_call.start()].endswith("function ") or \
                        _masked[_call.start() - 1:_call.start()] == ".":
                    continue
                _open = _call.end() - 1
                _args = _split_top(_masked[_open + 1:_span(_masked, _open) - 1])
                if _pos >= len(_args):
                    continue
                _s, _e = _args[_pos]
                _lit = re.fullmatch(r'\s*["\'`]([\w\-]+)["\'`]\s*',
                                    _text[_open + 1 + _s:_open + 1 + _e])
                if _lit:
                    static.add(_lit.group(1))

def known(i):
    if i in static or any(i.startswith(p) for p in prefixes):
        return True
    return any(i.endswith("-" + s) and i[: -len(s) - 1] in static for s in suffixes)

def negative_only_ids(t):
    # Ids asserted ONLY via assertNotVisible (e.g. flow 150 proving
    # admin rows are absent on mobile -- admin is web-only) must NOT
    # exist in source; requiring them would force dead testIDs back
    # in. Exempt an id only when every occurrence is negative.
    neg = re.findall(r'assertNotVisible:\s*\n\s*id:\s*["\']([\w\-]+)["\']', t)
    all_ids = re.findall(r'id:\s*["\']([\w\-]+)["\']', t)
    return {i for i in set(neg) if all_ids.count(i) == neg.count(i)}

def guest_list(script):
    t = open(os.path.join(ROOT, script)).read()
    # GUEST_FLOWS entries only; subflows/preflight-home.yaml is separate
    return [f for f in re.findall(r'flows/([\w\-]+\.yaml)', t) if f != 'preflight-home.yaml']

android = guest_list("mobile/scripts/run-maestro-android.sh")
ios = guest_list("mobile/scripts/run-maestro-ios.sh")
if android != ios:
    fail.append(f"runner parity: android {len(android)} vs ios {len(ios)} flows, order/content differ")

for name in android:
    p = os.path.join(ROOT, "mobile/.maestro/flows", name)
    if not os.path.exists(p):
        fail.append(f"guest runner lists missing flow {name}")
        continue
    t = open(p).read()
    if "appId: com.harajplus.app" not in t:
        fail.append(f"{name}: appId is not com.harajplus.app")
    neg_only = negative_only_ids(t)
    for i in sorted(set(re.findall(r'id:\s*["\']([\w\-]+)["\']', t))):
        if i not in neg_only and not known(i):
            fail.append(f"{name}: testID {i} not found in mobile source")
    lines = t.splitlines()
    for n, ln in enumerate(lines):
        if ln.strip() in ("- pressKey: Back", "- back"):
            window = "\n".join(lines[max(0, n - 6):n])
            if "platform: Android" not in window:
                fail.append(f"{name}:{n + 1}: ungated Android-only Back key in iOS guest list")

# --- Auth flows + login subflow (previously unchecked: testID rot and
# env gaps in the auth suite were invisible to this guard) ---
auth = []
for p in sorted(glob.glob(os.path.join(ROOT, "mobile/.maestro/flows/*.yaml"))):
    t = open(p).read()
    if "subflows/login.yaml" in t:
        auth.append(os.path.basename(p))
        if "appId: com.harajplus.app" not in t:
            fail.append(f"{os.path.basename(p)}: appId is not com.harajplus.app")
        neg_only = negative_only_ids(t)
        for i in sorted(set(re.findall(r'id:\s*["\']([\w\-]+)["\']', t))):
            if i not in neg_only and not known(i):
                fail.append(f"{os.path.basename(p)}: testID {i} not found in mobile source")
# Login subflow cold-start contract: launchApp clearState + home wait
# must precede openLink (flow 04 / run 49416215425 deep-link loss).
login_p = os.path.join(ROOT, "mobile/.maestro/subflows/login.yaml")
lt = "\n".join(l for l in open(login_p).read().splitlines()
               if not l.lstrip().startswith("#"))  # commands only, not comments
seq = [lt.find(x) for x in ("launchApp", "clearState: true",
                            "home-search-box", "openLink: shaary://login",
                            "mobile-login-email", "mobile-login-submit",
                            "tab-HomeTab")]
if any(x < 0 for x in seq) or seq != sorted(seq):
    fail.append("subflows/login.yaml: cold-start sequence launchApp/clearState -> home-search-box -> openLink login -> email/submit -> tab-HomeTab broken")
for i in sorted(set(re.findall(r'id:\s*["\']([\w\-]+)["\']', lt))):
    if not known(i):
        fail.append(f"subflows/login.yaml: testID {i} not found in mobile source")
# Every E2E_* var an auth flow actually interpolates (${...}, not a
# comment mention) must be required AND passed by both runners;
# SUITE=full must fail closed, never fall back to guest silently.
needed = set()
for name in auth:
    needed |= set(re.findall(r"\$\{(E2E_[A-Z_]+)\}",
                             open(os.path.join(ROOT, "mobile/.maestro/flows", name)).read()))
needed |= set(re.findall(r"\$\{(E2E_[A-Z_]+)\}", lt))
for script in ("mobile/scripts/run-maestro-android.sh",
               "mobile/scripts/run-maestro-ios.sh"):
    st = open(os.path.join(ROOT, script)).read()
    for v in sorted(needed):
        if f"-e {v}=" not in st:
            fail.append(f"{script}: auth flows need {v} but runner never passes it to Maestro")
    if "SUITE=full but missing staging env" not in st:
        fail.append(f"{script}: SUITE=full is not fail-closed on missing staging env")

for p in sorted(glob.glob(os.path.join(ROOT, "mobile/.maestro/groupb/*.yaml"))):
    fail.append(f"groupb/{os.path.basename(p)}: unwired spec flow outside flows/ (promote it numbered + wired, or delete it as a duplicate)")
FULL_ONLY = {"11-seller-company-jobs.yaml", "14-kyc-seller-profile.yaml"}
for p in sorted(glob.glob(os.path.join(ROOT, "mobile/.maestro/flows/*.yaml"))):
    _name = os.path.basename(p)
    if _name in android or _name in FULL_ONLY or _name in auth:
        continue
    fail.append(f"{_name}: flow is in no runner (not guest-listed, not auth, not full-only 11/14)")

for w in warn:
    print("WARN", w)
for f in fail:
    print("FAIL", f)
print(f"guest flows: {len(android)} android / {len(ios)} ios; auth flows: {len(auth)}; env vars: {sorted(needed)}; warnings: {len(warn)}; failures: {len(fail)}")
sys.exit(1 if fail else 0)
