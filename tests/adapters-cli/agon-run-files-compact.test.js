// #1016: a run's two big files, and the bundle beside the level, are written without indentation.
// The values are the same, so readers do not notice; the files people read by eye keep theirs.

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const ROOT = resolve(__dirname, "../..");
const CLI = join(ROOT, "packages/adapters-cli/src/cli/agon.mjs");

test("tick-frames.json and bundle.json carry no indentation, and the other files keep theirs", () => {
  const dir = mkdtempSync(join(tmpdir(), "agon-compact-"));
  const agon = (...args) => {
    const result = spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr + result.stdout);
  };
  const text = (path) => readFileSync(join(dir, path), "utf8");
  const spaced = (path, indent) => `${JSON.stringify(JSON.parse(text(path)), null, indent)}\n`;
  try {
    agon("create", "--room", "size=small;count=1", "--delver", "count=1;affinity=fire", "--seed", "1", "--out-dir", join(dir, "level"));
    assert.equal(text("level/bundle.json"), spaced("level/bundle.json", 0), "the level's bundle, before a run");
    agon("run", "--sim-config", join(dir, "level/sim-config.json"), "--initial-state", join(dir, "level/initial-state.json"),
      "--ticks", "3", "--out-dir", join(dir, "run"));
    for (const path of ["run/tick-frames.json", "run/bundle.json", "level/bundle.json"]) assert.equal(text(path), spaced(path, 0), path);
    for (const path of ["run/run-summary.json", "run/run-proof.json", "level/sim-config.json"]) assert.equal(text(path), spaced(path, 2), path);
    agon("replay", "--sim-config", join(dir, "level/sim-config.json"), "--initial-state", join(dir, "level/initial-state.json"),
      "--tick-frames", join(dir, "run/tick-frames.json"), "--out-dir", join(dir, "replay"));
    assert.equal(JSON.parse(text("replay/replay-summary.json")).match, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ## TODO: Test Permutations
// - `agon build` and `agon llm-plan` write bundle.json the same way
