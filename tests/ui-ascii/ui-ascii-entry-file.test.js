// The terminal programs run when started through a symlink, as npm installs a command (#988).
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync, symlinkSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = resolve(__dirname, "../..");
const PROGRAMS = {
  "agon": "packages/adapters-cli/src/cli/agon-impl.mjs",
  "agon-maze": "packages/ui-ascii/src/cli.mjs",
  "character": "packages/ui-ascii/src/character-cli.mjs",
};

let bin;
beforeAll(() => { bin = mkdtempSync(join(tmpdir(), "agon-bin-")); });
afterAll(() => { rmSync(bin, { recursive: true, force: true }); });

for (const [name, source] of Object.entries(PROGRAMS)) {
  test(`${name} prints its help when started through a symlink`, () => {
    const link = join(bin, name);
    symlinkSync(join(ROOT, source), link);
    const result = spawnSync(process.execPath, [link, "--help"], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^Usage:/);
  });
}

test("importing a program does not start it, whatever argv[1] holds", () => {
  for (const source of Object.values(PROGRAMS)) {
    const code = `await import(${JSON.stringify(join(ROOT, source))})`;
    for (const args of [[], ["no-such-file"]]) {
      const result = spawnSync(process.execPath, ["--input-type=module", "-e", code, ...args], { encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, "");
    }
  }
});

// ## TODO: Test Permutations
// - a symlink to a symlink
// - a program started by a relative path from another directory
