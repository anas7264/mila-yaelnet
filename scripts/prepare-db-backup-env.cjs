"use strict";

const fs = require("node:fs");
const { URL } = require("node:url");

function prepareDatabaseEnvironment(databaseUrl, githubEnvPath) {
  if (typeof databaseUrl !== "string" || !databaseUrl.trim()) {
    throw new Error("Missing GitHub secret SUPABASE_DB_URL. Daily database backups are not configured.");
  }
  if (!githubEnvPath) throw new Error("GITHUB_ENV is not available.");
  const url = new URL(databaseUrl);
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || !url.username || !url.pathname || url.pathname === "/") {
    throw new Error("SUPABASE_DB_URL must be a PostgreSQL connection URL with host, user and database.");
  }
  const values = {
    PGHOST: url.hostname,
    PGPORT: url.port || "5432",
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGSSLMODE: "require"
  };
  for (const [name, value] of Object.entries(values)) {
    if (/[\r\n]/.test(value)) throw new Error("Invalid newline in database connection setting.");
    const escaped = value.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
    fs.appendFileSync(githubEnvPath, name + "=" + escaped + "\n", { encoding: "utf8", mode: 0o600 });
  }
  return { hostConfigured: true, port: values.PGPORT, databaseConfigured: true, userConfigured: true };
}

if (require.main === module) {
  try {
    const result = prepareDatabaseEnvironment(process.env.SUPABASE_DB_URL, process.env.GITHUB_ENV);
    process.stdout.write("Prepared PostgreSQL client environment. Credentials were not printed. " + JSON.stringify(result) + "\n");
  } catch (error) {
    process.stderr.write(String(error?.message || "Unable to prepare database backup connection.") + "\n");
    process.exitCode = 1;
  }
}

module.exports = { prepareDatabaseEnvironment };
