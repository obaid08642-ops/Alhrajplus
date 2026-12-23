#!/usr/bin/env python3
"""Static Maestro coverage guard (no device): appId, runner parity,
guest-flow testIDs exist in mobile source.
Run from repo root: python3 mobile/scripts/check-maestro-static.py
Known-broken, NOT checked here: mobile/.maestro/groupb/*.yaml
(wrong appId com.alhrajplus.app + 17 testIDs absent from source,
auth/seed assumptions) — reported as warnings. Android-only Back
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

for p in sorted(glob.glob(os.path.join(ROOT, "mobile/.maestro/groupb/*.yaml"))):
    warn.append(f"groupb/{os.path.basename(p)}: known-broken spec (appId/testIDs), not in any runner")

for w in warn:
    print("WARN", w)
for f in fail:
    print("FAIL", f)
print(f"guest flows: {len(android)} android / {len(ios)} ios; warnings: {len(warn)}; failures: {len(fail)}")
sys.exit(1 if fail else 0)
