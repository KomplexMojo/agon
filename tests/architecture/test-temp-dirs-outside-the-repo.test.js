/**
 * Test files run in parallel, and many guards here read every source file under `packages/`. A test
 * that builds into the repo is read as production source while it runs, and vanishes mid-scan (#967,
 * #996). So a test's temporary directory goes under the system's, named on the line that makes it.
 * This reads `mkdtemp` calls only: a plain `mkdirSync` or `writeFileSync` into the repo is not caught.
 */
const assert = require("node:assert/strict");
const { readdirSync, readFileSync } = require("node:fs");
const { join, resolve } = require("node:path");

const TESTS = resolve(__dirname, "..");
const SOURCE = /\.(js|mjs|cjs|ts|mts)$/;
const SELF = "architecture/test-temp-dirs-outside-the-repo.test.js";

test("every temporary directory a test makes is under os.tmpdir()", () => {
  const files = readdirSync(TESTS, { recursive: true }).map(String).filter((file) => SOURCE.test(file) && file !== SELF);
  let calls = 0;
  const inRepo = files.flatMap((file) => [...readFileSync(join(TESTS, file), "utf8").matchAll(/\bmkdtemp(?:Sync)?\((.*)/g)]
    .filter(([, argument]) => { calls += 1; return !/\btmpdir\(\)/.test(argument); })
    .map(([call]) => `${file}: ${call}`));
  assert.ok(calls > 50, "the scan finds the suite's temporary directories");
  assert.deepEqual(inRepo, []);
});

// ## TODO: Test Permutations
// - a call split over several lines
// - a helper under tests/helpers that makes its directory in packages/
