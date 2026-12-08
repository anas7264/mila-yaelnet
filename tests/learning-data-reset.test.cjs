"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const scriptStart = html.indexOf("<script>") + "<script>".length;
const scriptEnd = html.indexOf("</script>", scriptStart);
assert.ok(scriptStart >= "<script>".length && scriptEnd > scriptStart, "the reset script must be inline and run before the app modules");
const resetScript = html.slice(scriptStart, scriptEnd);

test("v4 page load purges old v2/v3 learner state and sync backups while preserving authentication", () => {
  const values = new Map([
    ["__mila_learning_reset_v3", "1"],
    ["mila-yaelnet-studio-v3", JSON.stringify({ extras: [{ id: "word-added-after-v3" }], progress: { old: { attempts: 8 } } })],
    ["mila-yaelnet-adaptive-v1", JSON.stringify({ session: { queue: ["old"] } })],
    ["mila-yaelnet-academic-v1", JSON.stringify({ progress: { old: true } })],
    ["__mila_sync_meta_v1", "old-meta"],
    ["__mila_sync_pending_v1", "old-pending"],
    ["__mila_sync_account_backup_v1_user", "old-backup"],
    ["supabase.auth.token", "preserve-auth"],
    ["unrelated-preference", "preserve-preference"]
  ]);
  const localStorage = {
    get length() { return values.size; },
    key(index) { return [...values.keys()][index] ?? null; },
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); }
  };
  const context = { localStorage, console, window: {} };
  vm.createContext(context);
  vm.runInContext(resetScript, context);

  assert.equal(values.get("__mila_learning_reset_v4"), "1");
  assert.equal(values.get("__mila_learning_reset_v3"), undefined);
  assert.equal(values.get("supabase.auth.token"), "preserve-auth");
  assert.equal(values.get("unrelated-preference"), "preserve-preference");
  assert.equal([...values.keys()].some(key => key.startsWith("mila-yaelnet-")), false);
  assert.equal([...values.keys()].some(key => key.startsWith("__mila_sync_")), false);
  assert.equal(context.window.__MILA_LEARNING_RESET_FAILED__, undefined);
});

test("v4 purge runs once and does not delete words created after the v4 marker", () => {
  const values = new Map([["__mila_learning_reset_v4", "1"]]);
  const localStorage = {
    get length() { return values.size; },
    key(index) { return [...values.keys()][index] ?? null; },
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); }
  };
  const context = { localStorage, console, window: {} };
  vm.createContext(context);
  vm.runInContext(resetScript, context);
  values.set("mila-yaelnet-studio-v3", JSON.stringify({ extras: [{ id: "new-word" }] }));
  vm.runInContext(resetScript, context);
  assert.ok(values.has("mila-yaelnet-studio-v3"));
});

test("schema v4 rejects writes from all three previous browser sync protocols", () => {
  const sync = fs.readFileSync(path.join(root, "sync.js"), "utf8");
  const migration = fs.readFileSync(path.join(root, "supabase/migrations/20261208131000_require_learning_sync_schema_v4.sql"), "utf8");
  assert.ok(sync.includes("p_schema_version:4"));
  for (const version of [1, 2, 3]) assert.equal(sync.includes("p_schema_version:" + version), false);
  assert.ok(migration.includes("drop constraint if exists learning_state_reset_schema_v3_ck"));
  assert.ok(migration.includes("alter column schema_version set default 4"));
  assert.ok(migration.includes("check (schema_version = 4)"));
  assert.ok(migration.includes("'format', 'mila-localstorage-snapshot'"));
  assert.ok(migration.includes("'entries', '[]'::jsonb"));
  assert.ok(migration.includes("delete from private.learning_mutations"));
});
