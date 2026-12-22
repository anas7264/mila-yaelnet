"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { prepareDatabaseEnvironment } = require("../scripts/prepare-db-backup-env.cjs");

test("backup connection preparation writes connection components without printing credentials", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mila-backup-env-"));
  const envFile = path.join(directory, "github-env");
  try {
    const result = prepareDatabaseEnvironment(
      "postgresql://postgres%40pooler:super%40secret@aws-0-ap-southeast-2.pooler.supabase.com:5432/postgres",
      envFile
    );
    const output = fs.readFileSync(envFile, "utf8");
    assert.equal(result.port, "5432");
    assert.match(output, /PGHOST=aws-0-ap-southeast-2\.pooler\.supabase\.com/);
    assert.match(output, /PGUSER=postgres@pooler/);
    assert.match(output, /PGPASSWORD=super@secret/);
    assert.match(output, /PGSSLMODE=require/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("backup connection preparation rejects missing credentials and newline injection", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mila-backup-env-invalid-"));
  const envFile = path.join(directory, "github-env");
  try {
    assert.throws(() => prepareDatabaseEnvironment("", envFile), /SUPABASE_DB_URL/);
    assert.throws(() => prepareDatabaseEnvironment("postgresql://user:pass%0Aevil@db.example.com:5432/postgres", envFile), /line breaks/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
