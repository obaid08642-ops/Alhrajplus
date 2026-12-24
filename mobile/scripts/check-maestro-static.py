#!/usr/bin/env python3
"""Static Maestro coverage guard (no device): appId, runner parity,
guest+auth flow testIDs exist in mobile source, login-subflow
cold-start contract, full-suite env completeness in both runners.
Run from repo root: python3 mobile/scripts/check-maestro-static.py
groupb/*.yaml: appId checked (it is com.harajplus.app on main; the
old "wrong appId" note was stale), testIDs warning-only (spec flows,
not in any runner). Android-only Back
(pressKey: Back / - back) in a guest flow is a FAILURE unless it sits
inside a runFlow gated `platform: Android` (iOS has no Back key; the
iOS branch must use edge-swipe / backdrop tap / hideKeyboard)."""
import glob, os, re, sys

ROOT = os.getcwd()
fail, warn = [], []

src = ""
for p in glob.glob(os.path.join(ROOT, "mobile/**/*.js"), recursive=True):
    src += open(p, errors="ignore").read()
static = set(re.findall(r'testID\s*=\s*["\']([\w\-]+)["\']', src))
static |= set(re.findall(r'testID:\s*["\']([\w\-]+)["\']', src))
for m in re.finditer(r'testID\s*=\s*\{([^}]{0,120})\}', src):
    static |= set(re.findall(r'["\']([\w\-]{3,})["\']', m.group(1)))
prefixes = set(re.findall(r'testID\s*=\s*\{`([\w\-]+)\$\{', src))
# `${testID}-suffix` components (GuestGate/StateBlock/SectionShell):
# instantiated ids are <base>-<suffix> where base is a static testID.
suffixes = set(re.findall(r'testID=\{`\$\{testID\}-([\w\-]+)`\}', src))

def known(i):
    if i in static or any(i.startswith(p) for p in prefixes):
        return True
    return any(i.endswith("-" + s) and i[: -len(s) - 1] in static for s in suffixes)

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
    for i in sorted(set(re.findall(r'id:\s*["\']([\w\-]+)["\']', t))):
        if not known(i):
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
        for i in sorted(set(re.findall(r'id:\s*["\']([\w\-]+)["\']', t))):
            if not known(i):
                fail.append(f"{os.path.basename(p)}: testID {i} not found in mobile source")
# Login subflow cold-start contract: launchApp clearState + home wait
# must precede openLink (flow 04 / run 49416215425 deep-link loss).
login_p = os.path.join(ROOT, "mobile/.maestro/subflows/login.yaml")
lt = "\n".join(l for l in open(login_p).read().splitlines()
               if not l.lstrip().startswith("#"))  # commands only, not comments
seq = [lt.find(x) for x in ("launchApp", "clearState: true",
                            "home-search-box", "openLink: harajplus://login",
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
    if "appId: com.harajplus.app" not in open(p).read():
        fail.append(f"groupb/{os.path.basename(p)}: appId is not com.harajplus.app")
    warn.append(f"groupb/{os.path.basename(p)}: spec flow (testIDs unchecked), not in any runner")

for w in warn:
    print("WARN", w)
for f in fail:
    print("FAIL", f)
print(f"guest flows: {len(android)} android / {len(ios)} ios; auth flows: {len(auth)}; env vars: {sorted(needed)}; warnings: {len(warn)}; failures: {len(fail)}")
sys.exit(1 if fail else 0)
