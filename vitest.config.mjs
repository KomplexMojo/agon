import { readdirSync, statSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

function collectDuplicateJsWrappers(dir = "tests", results = []) {
  for (const entry of readdirSync(dir)) {
    const absolutePath = join(dir, entry);
    const stats = statSync(absolutePath);
    if (stats.isDirectory()) {
      collectDuplicateJsWrappers(absolutePath, results);
      continue;
    }
    if (!absolutePath.endsWith(".test.js")) {
      continue;
    }
    const pairedMjs = absolutePath.replace(/\.test\.js$/, ".test.mjs");
    try {
      if (statSync(pairedMjs).isFile()) {
        results.push(absolutePath);
      }
    } catch {}
  }
  return results;
}

const duplicateJsWrappers = collectDuplicateJsWrappers();

/**
 * How many forks a machine with `cores` cores runs. Six at most: several test files spawn real
 * subprocesses (pnpm install, git, agon.mjs builds), and single workers have been seen at ~3GB
 * RSS; uncapped on a 12-core/36GB machine that ran the whole box out of memory. One core is left
 * for Vitest's main process (#1046): with six forks on 4 cores, workers timed out reporting to it
 * and the run exited 1 with every test passing.
 */
export function forkCap(cores) {
  return Math.max(1, Math.min(6, cores - 1));
}

export default defineConfig({
  test: {
    include: [
      "tests/**/*.test.js",
      "tests/**/*.test.mjs",
      "tests/**/*.test.ts",
      "tests/**/*.test.mts",
    ],
    exclude: [
      ...duplicateJsWrappers,
    ],
    environment: "node",
    globals: true,
    setupFiles: ["./tests/helpers/yield-between-tests.mjs"],
    hookTimeout: 60_000,
    testTimeout: 60_000,
    reporters: "default",
    pool: "forks",
    poolOptions: {
      forks: {
        maxForks: forkCap(availableParallelism()),
      },
    },
    coverage: {
      provider: "v8",
      include: ["packages/core-ts/src/**/*.ts"],
      exclude: ["packages/core-ts/src/**/*.test.ts"],
      reporter: ["text", "json", "json-summary", "html"],
      reportsDirectory: "coverage/core-ts",
      thresholds: {
        statements: 85,
        branches: 80,
        functions: 90,
        lines: 85,
      },
    },
  },
});
