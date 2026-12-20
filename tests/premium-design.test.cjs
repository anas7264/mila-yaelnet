"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("premium visual layer loads after the existing application styles", () => {
  const html = read("index.html");
  const base = html.indexOf('/static/style.css');
  const adaptive = html.indexOf('/static/adaptive.css?v=2');
  const premium = html.indexOf('/static/premium-design.css?v=2');
  assert.ok(base >= 0, "base stylesheet is linked");
  assert.ok(adaptive > base, "adaptive stylesheet remains after base stylesheet");
  assert.ok(premium > adaptive, "premium visual layer is last so it can safely theme existing components");
});

test("premium design is self-contained, responsive, and accessible", () => {
  const css = read("static/premium-design.css");
  assert.match(css, /--bg:\s*#f4f5f7/);
  assert.match(css, /:root\[data-theme="dark"\]/);
  assert.match(css, /@media\s*\(max-width:920px\)/);
  assert.match(css, /@media\s*\(max-width:680px\)/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:reduce\)/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /@keyframes\s+mila-orb-float/);
  assert.match(css, /transform-style|perspective/);
  assert.match(css, /\.main-area::before, \.main-area::after/);
  assert.match(css, /content-visibility:\s*auto/);
  assert.match(css, /contain-intrinsic-size/);
  assert.match(css, /backdrop-filter:\s*none/);
  assert.match(css, /will-change:\s*auto/);
  assert.doesNotMatch(css, /@keyframes mila-ambient-orbit/);
  assert.doesNotMatch(css, /will-change:\s*transform/);
  assert.doesNotMatch(css, /@import\s+url/i, "the visual layer must not introduce another network dependency");
});

test("service worker precaches the versioned premium stylesheet in a fresh shell cache", () => {
  const sw = read("static/sw.js");
  assert.match(sw, /const CACHE_NAME = "mila-yaelnet-v88"/);
  assert.match(sw, /"\/static\/premium-design\.css\?v=2"/);
});

test("premium stylesheet has balanced CSS blocks", () => {
  const css = read("static/premium-design.css").replace(/\/\*[\s\S]*?\*\//g, "");
  let depth = 0;
  for (const character of css) {
    if (character === "{") depth += 1;
    if (character === "}") depth -= 1;
    assert.ok(depth >= 0, "a closing brace must not precede its opening block");
  }
  assert.equal(depth, 0, "all CSS blocks must be closed");
});

test("offline browser verification follows the active service-worker cache", () => {
  const offlineCheck = read("scripts/verify-pwa-offline.mjs");
  assert.match(offlineCheck, /caches\.open\("mila-yaelnet-v88"\)/);
});
