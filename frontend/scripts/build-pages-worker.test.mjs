// Generator guard: build/_worker.js must be exactly the current
// functions/_middleware.js plus the advanced-mode adapter, and the
// generator must refuse shapes that would break every request.
// Run: node --test scripts/build-pages-worker.test.mjs (from frontend/)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ADAPTER, renderPagesWorker } from "./build-pages-worker.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const middleware = readFileSync(
  join(here, "..", "functions", "_middleware.js"), "utf8");

test("rendered worker is middleware verbatim + adapter", () => {
  const out = renderPagesWorker(middleware);
  assert.ok(out.startsWith(middleware.endsWith("\n")
    ? middleware : middleware + "\n"));
  assert.ok(out.endsWith(ADAPTER));
  assert.match(out, /env\.ASSETS\.fetch\(request\)/);
  assert.match(out, /waitUntil/);
});

test("refuses middleware without onRequest or with a default export", () => {
  assert.throws(() => renderPagesWorker("export const x = 1;\n"));
  assert.throws(() => renderPagesWorker(
    "export async function onRequest() {}\nexport default {};\n"));
  assert.throws(() => renderPagesWorker(null));
});
