// Disposable local load smoke (no Cloudflare, no network beyond loopback).
// Spins a throwaway HTTP server mimicking search/listing/home shapes, drives
// concurrent fetches, asserts error rate + p95, then closes. This proves the
// harness shape only — the real gate is k6 against staging at 2x peak.
import http from "node:http";
const server = http.createServer((req, res) => {
  const delay = req.url.startsWith("/api/search") ? 5 : 2;
  setTimeout(() => { res.writeHead(200, { "content-type": "application/json", "cache-control": "public, s-maxage=30" });
    res.end(JSON.stringify({ ok: true, path: req.url })); }, delay);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const paths = ["/api/search?country=EG&q=x", "/api/listing/42?country=SA", "/api/home?country=EG"];
const N = 600, CONC = 50, times = []; let errors = 0, next = 0;
const t0 = Date.now();
await Promise.all(Array.from({ length: CONC }, async () => {
  while (next < N) { const i = next++; const s = performance.now();
    try { const r = await fetch(base + paths[i % paths.length]); if (!r.ok) errors++; await r.text(); }
    catch { errors++; }
    times.push(performance.now() - s); }
}));
server.close();
times.sort((a, b) => a - b);
const p95 = times[Math.floor(times.length * 0.95)], secs = (Date.now() - t0) / 1000;
console.log(JSON.stringify({ requests: N, concurrency: CONC, errors, rps: +(N / secs).toFixed(1), p95ms: +p95.toFixed(1) }));
if (errors > 0 || p95 > 500) { console.error("SMOKE FAIL"); process.exit(1); }
console.log("SMOKE PASS (local disposable only — not staging proof)");
