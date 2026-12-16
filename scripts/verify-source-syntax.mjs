import { readdirSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = process.cwd();
const EXTENSIONS = new Set([".js", ".mjs", ".cjs"]);
const EXCLUDED_DIRECTORIES = new Set([".git", "node_modules", "vendor"]);
const files = [];

function collect(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!EXCLUDED_DIRECTORIES.has(entry.name)) collect(join(directory, entry.name));
      continue;
    }
    if (entry.isFile() && EXTENSIONS.has(extname(entry.name))) {
      files.push(join(directory, entry.name));
    }
  }
}

collect(ROOT);
files.sort();

if (files.length === 0) {
  throw new Error("Source syntax verification found no JavaScript files.");
}

const failures = [];
for (const file of files) {
  const result = spawnSync(process.execPath, ["--check", file], {
    cwd: ROOT,
    encoding: "utf8",
    windowsHide: true
  });
  if (result.status !== 0) {
    failures.push({
      file: relative(ROOT, file),
      output: (result.stderr || result.stdout || "node --check failed").trim()
    });
  }
}

if (failures.length) {
  for (const failure of failures) {
    process.stderr.write("\n[SYNTAX ERROR] " + failure.file + "\n" + failure.output + "\n");
  }
  process.stderr.write("\nSyntax verification failed: " + failures.length + " of " + files.length + " files.\n");
  process.exitCode = 1;
} else {
  process.stdout.write("JavaScript syntax verification passed: " + files.length + " files (.js, .mjs, .cjs; vendor and dependencies excluded).\n");
}
