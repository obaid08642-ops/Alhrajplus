#!/usr/bin/env python3
"""Exact AST route-coverage recount: backend routes vs tools/smoke_local.py.

Method (round-8 map, ~/workspace/alhraj-audit/route-coverage-map.md):
- Routes: AST walk of backend/server.py + backend/locations.py for
  @app/@api/@admin_router/@router decorators. Prefixes: app='', api='/api',
  admin_router='/api/admin', locations router='/api/locations' (verify mount).
  api_route(methods=[...]) expanded per method; websocket shown as WS.
  Primary denominator excludes HEAD duplicates: every "N/N = 100%"
  claim from this tool is a NON-HEAD route claim (Round16-D
  qualifier). The incl-HEAD denominator is printed alongside and
  is larger; HEAD handlers are duplicates of their GET routes and
  are not separately smoke-called.
- Smoke calls: AST walk for c.<method>(...) / client.<method>(...);
  f-string interpolations normalized to {}; query strings stripped;
  variable-path calls resolved from simple loop tuples when possible.
- Matching segment-wise: route {param} segment matches any single smoke
  segment, literals exact, literal-over-parameter preference.
"Covered" = called at least once by smoke; not branch coverage.
"""
import ast, json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PREFIX = {"app": "", "api": "/api", "admin_router": "/api/admin", "router": "/api/locations"}
METHODS = {"get", "post", "put", "patch", "delete", "head", "options"}

def routes_from(path):
    tree = ast.parse(path.read_text())
    out = []
    for node in ast.walk(tree):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        for dec in node.decorator_list:
            if not isinstance(dec, ast.Call) or not isinstance(dec.func, ast.Attribute):
                continue
            obj = dec.func.value
            if not isinstance(obj, ast.Name) or obj.id not in PREFIX:
                continue
            attr = dec.func.attr
            if not dec.args or not isinstance(dec.args[0], ast.Constant):
                continue
            p = PREFIX[obj.id] + str(dec.args[0].value)
            if attr in METHODS:
                out.append((attr.upper(), p, node.name))
            elif attr == "websocket":
                out.append(("WS", p, node.name))
            elif attr == "api_route":
                ms = ["GET"]
                for kw in dec.keywords:
                    if kw.arg == "methods" and isinstance(kw.value, (ast.List, ast.Tuple)):
                        ms = [e.value.upper() for e in kw.value.elts if isinstance(e, ast.Constant)]
                for m in ms:
                    out.append((m, p, node.name))
    return out

def norm_path(node):
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        s = node.value
    elif isinstance(node, ast.JoinedStr):
        s = "".join(v.value if isinstance(v, ast.Constant) else "{}" for v in node.values)
    elif isinstance(node, ast.BinOp):  # string concat / % formatting: keep literal parts
        if isinstance(node.left, ast.Constant) and isinstance(node.left.value, str) \
                and "?" in node.left.value:
            return node.left.value.split("?")[0]
        left = norm_path(node.left)
        if left is None:
            return None
        right = norm_path(node.right)
        s = left + (right if right is not None else "{}")
    else:
        return None
    return s.split("?")[0]

def smoke_calls(path):
    tree = ast.parse(path.read_text())
    calls, unresolved = [], []
    # resolve simple `for x in ("a", "b")` loop variables
    loop_vals = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.For) and isinstance(node.target, ast.Name) \
                and isinstance(node.iter, (ast.Tuple, ast.List)):
            vals = [norm_path(e) for e in node.iter.elts]
            if vals and all(v and v.startswith("/") for v in vals):
                loop_vals[node.target.id] = vals
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call) or not isinstance(node.func, ast.Attribute):
            continue
        m = node.func.attr
        # Smoke16-C: websocket_connect honestly covers WS routes.
        if m == "websocket_connect":
            m = "ws"
        if m not in METHODS and m != "ws" or not node.args:
            continue
        recv = node.func.value
        if not isinstance(recv, ast.Name) or recv.id not in ("c", "client"):
            continue
        p = norm_path(node.args[0])
        if p is None and isinstance(node.args[0], ast.Name) and node.args[0].id in loop_vals:
            for v in loop_vals[node.args[0].id]:
                calls.append((m.upper(), v))
            continue
        if p is None or not p.startswith("/"):
            unresolved.append((m.upper(), ast.dump(node.args[0])[:80]))
            continue
        calls.append((m.upper(), p))
    return calls, unresolved

def seg_match(route_path, call_path):
    r = [s for s in route_path.split("/") if s != ""]
    c = [s for s in call_path.split("/") if s != ""]
    if len(r) != len(c):
        return None
    score = 0
    for rs, cs in zip(r, c):
        if "{" in rs:
            # param segment, possibly with suffix like {page}.xml
            pat = re.escape(rs)
            pat = re.sub(r"\\\{[^}]*\\\}", r".+", pat)
            if not re.fullmatch(pat, cs):
                return None
        elif rs == cs:
            score += 1
        else:
            return None
    return score

def main():
    server = routes_from(ROOT / "backend/server.py")
    loc = routes_from(ROOT / "backend/locations.py")
    calls, unresolved = smoke_calls(ROOT / "tools/smoke_local.py")
    uniq_calls = sorted(set(calls))
    def covered(routes):
        hit, matched_calls = set(), set()
        for cm, cp in uniq_calls:
            best, best_score = None, -1
            for i, (rm, rp, _) in enumerate(routes):
                if rm != cm:
                    continue
                s = seg_match(rp, cp)
                if s is not None and s > best_score:
                    best, best_score = i, s
            if best is not None:
                hit.add(best); matched_calls.add((cm, cp))
        return hit, matched_calls
    report = {}
    for name, routes in [("server", server), ("locations", loc), ("app", server + loc)]:
        nonhead = [r for r in routes if r[0] != "HEAD"]
        hit, matched = covered(nonhead)
        report[name] = {"routes_nonhead": len(nonhead), "covered": len(hit),
                        "pct": round(100 * len(hit) / len(nonhead), 1) if nonhead else 0,
                        "routes_incl_head": len(routes),
                        "uncovered": [f"{m} {p}" for i, (m, p, _) in enumerate(nonhead) if i not in hit]}
    report["smoke_calls_total"] = len(calls)
    report["smoke_calls_unique"] = len(uniq_calls)
    _, matched_app = covered([r for r in server + loc if r[0] != "HEAD"])
    report["unmatched_calls"] = [f"{m} {p}" for m, p in uniq_calls
                                 if (m, p) not in matched_app]
    report["unresolved_calls"] = unresolved
    if "--json" in sys.argv:
        print(json.dumps(report, ensure_ascii=False, indent=1))
    else:
        for name in ("server", "locations", "app"):
            r = report[name]
            print(f"{name}: {r['covered']}/{r['routes_nonhead']} non-HEAD routes"
                  f" = {r['pct']}% (incl HEAD denominator "
                  f"{r['routes_incl_head']})")
        print(f"smoke calls: {report['smoke_calls_total']} total, "
              f"{report['smoke_calls_unique']} unique, unmatched {report['unmatched_calls']}, "
              f"unresolved {len(unresolved)}")
        if "--uncovered" in sys.argv:
            print("\nUncovered (whole app):")
            for u in report["app"]["uncovered"]:
                print(" ", u)

if __name__ == "__main__":
    main()
