// CSP script-src hardening (2026-12-31): the only inline executable
// scripts left in the built HTML are the GA / GSC / Bing loaders in
// index.html, whose bodies contain build-time %REACT_APP_*% values --
// their hashes therefore cannot be committed to the static _headers
// file. This postbuild step hashes the exact inline script bodies in
// the BUILD output and rewrites build/_headers, replacing
// script-src 'unsafe-inline' with those 'sha256-...' hashes. Any
// other inline script injected later (XSS) stays blocked.
// Fails the build rather than silently shipping 'unsafe-inline' if
// the expected CSP shape is not found. style-src keeps
// 'unsafe-inline' (React style props + runtime-injected <style>
// from sonner/maplibre/model-viewer); see docs note in _headers.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const buildDir = process.argv[2]
  || join(dirname(fileURLToPath(import.meta.url)), '..', 'build');

const hashes = new Set();
for (const page of ['index.html', 'voice-call.html']) {
  const path = join(buildDir, page);
  if (!existsSync(path)) continue;
  const html = readFileSync(path, 'utf8');
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const attrs = m[1] || '';
    if (/\bsrc\s*=/.test(attrs)) continue;
    if (/type\s*=\s*["']application\/ld\+json["']/.test(attrs)) continue;
    const body = m[2];
    if (!body.trim()) continue;
    const digest = createHash('sha256').update(body, 'utf8')
      .digest('base64');
    hashes.add(`'sha256-${digest}'`);
  }
}

const headersPath = join(buildDir, '_headers');
if (!existsSync(headersPath)) {
  console.error('csp-inline-hashes: build/_headers missing');
  process.exit(1);
}
const headers = readFileSync(headersPath, 'utf8');
const needle = "script-src 'self' 'unsafe-inline'";
if (!headers.includes(needle)) {
  console.error(
    'csp-inline-hashes: expected script-src with unsafe-inline '
    + 'not found in build/_headers; refusing to guess');
  process.exit(1);
}
const replacement = hashes.size
  ? `script-src 'self' ${[...hashes].sort().join(' ')}`
  : "script-src 'self'";
writeFileSync(headersPath, headers.replace(needle, replacement));
console.log(
  `csp-inline-hashes: ${hashes.size} inline script hash(es) pinned, `
  + "script-src 'unsafe-inline' removed from build/_headers");
