"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const data = require("../static/catalog-data.json");
const catalog = require("../static/catalog.js");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

test("catalogue browser loader is lightweight and does not embed the vocabulary source", () => {
  const loader = read("static/catalog.js");
  assert.ok(loader.length < 5000, "browser loader should stay small");
  assert.doesNotMatch(loader, /const rawWords\s*=\s*\[/);
  assert.match(loader, /fetch\(DATA_URL/);
  assert.match(loader, /cache:\s*"force-cache"/);
  assert.match(loader, /response\.ok/);
  assert.ok(read("index.html").includes('/static/catalog.js?v=3'));
});

test("external catalogue JSON preserves every original record and stage", () => {
  assert.equal(data.words.length, 1400);
  assert.equal(data.stages.length, 18);
  assert.deepEqual(data.words.map(word => word.sourceOrder), Array.from({ length: 1400 }, (_, index) => index + 1));
  assert.equal(data.words[0].id, "yael-0001");
  assert.equal(data.words.at(-1).id, "yael-1400");
  assert.equal(new Set(data.words.map(word => word.id)).size, 1400);
});

test("browser loader fetches once, validates, normalizes, and publishes the catalogue", async () => {
  const calls = [];
  const context = {
    console: { error() {} },
    fetch: async (url, options) => {
      calls.push({ url, options });
      return { ok: true, status: 200, json: async () => structuredClone(data) };
    }
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(read("static/catalog.js"), context, { filename: "static/catalog.js" });
  const loaded = await context.MilaCatalogReady;
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/static/catalog-data.json?v=1");
  assert.equal(calls[0].options.cache, "force-cache");
  assert.equal(loaded, context.YaelCatalog);
  assert.equal(loaded.officialWords().length, 1400);
  assert.equal(loaded.stages.length, 18);
  assert.equal(loaded.officialWords()[0].category, "أدوات الربط وحروف الجر");
  assert.equal(Object.isFrozen(loaded.officialWords()[0]), true);
});

test("catalogue loader fails closed when the data endpoint returns an error", async () => {
  const context = {
    console: { error() {} },
    fetch: async () => ({ ok: false, status: 503 })
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(read("static/catalog.js"), context, { filename: "static/catalog.js" });
  await assert.rejects(context.MilaCatalogReady, /HTTP 503/);
  assert.equal(context.YaelCatalog, undefined);
  assert.ok(context.MilaCatalogError);
});

test("Node tests retain the synchronous catalogue API", () => {
  assert.equal(catalog.officialWords().length, 1400);
  assert.equal(catalog.stages.length, 18);
});
