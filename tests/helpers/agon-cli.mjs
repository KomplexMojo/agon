// Shared helpers for driving the agon CLI (`agon.mjs`) from tests.
// Keeps the per-element matrix and complexity-ladder suites DRY.
import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const CLI = resolve(ROOT, "packages/adapters-cli/src/cli/agon.mjs");

/**
 * Run `agon <subcmd> <args>` and parse the trailing JSON line from stdout.
 * Successful commands and most validation failures emit one JSON object line.
 */
export function runAk(subcmd, args, { cwd = ROOT } = {}) {
  return readRun(spawnSync(process.execPath, [CLI, subcmd, ...args], { cwd, encoding: "utf8" }));
}

/**
 * The same without blocking, for a file whose runs are slow: a worker frozen by `spawnSync` cannot answer Vitest,
 * which fails the whole run after 60 seconds of that (#1127).
 */
export function runAkAsync(subcmd, args, { cwd = ROOT } = {}) {
  return new Promise((done) => {
    execFile(process.execPath, [CLI, subcmd, ...args], { cwd, encoding: "utf8", maxBuffer: 1 << 26 },
      (error, stdout, stderr) => done(readRun({ status: error ? error.code ?? 1 : 0, stdout, stderr })));
  });
}

function readRun(result) {
  const stdout = (result.stdout || "").trim();
  let json;
  try {
    json = JSON.parse(stdout.split("\n").filter(Boolean).pop() || "{}");
  } catch {
    json = { ok: false, parseError: true, stdout, stderr: result.stderr };
  }
  return { status: result.status, json, stdout, stderr: result.stderr };
}

/** Make a throwaway temp output directory under the OS tmp dir. */
export function makeOutDir(prefix) {
  return mkdtempSync(join(os.tmpdir(), prefix));
}

/** Read a JSON file, or null if it does not exist. */
export function readJsonIfExists(filePath) {
  return existsSync(filePath) ? JSON.parse(readFileSync(filePath, "utf8")) : null;
}
