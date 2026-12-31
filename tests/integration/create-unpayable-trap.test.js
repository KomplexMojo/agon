// #1185: `agon create` says when a trap can never pay its upkeep, on stderr and in the JSON.

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const ROOT = resolve(__dirname, "../..");
const AGON_CLI = join(ROOT, "packages/adapters-cli/src/cli/agon.mjs");

function create(args) {
  const outDir = mkdtempSync(join(tmpdir(), "agon-trap-"));
  try {
    const result = spawnSync(process.execPath, [
      AGON_CLI, "create", "--room", "size=small;count=1", "--delver", "count=1;id=a;affinity=fire;motivation=user_controlled", ...args,
      "--out-dir", outDir, "--run-id", "trap_probe", "--created-at", "2026-12-30T00:00:00.000Z",
    ], { cwd: ROOT, encoding: "utf8" });
    assert.equal(result.status, 0, `${result.stderr}${result.stdout}`);
    return { summary: JSON.parse(result.stdout.trim().split("\n").pop()), stderr: result.stderr };
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

const trap = (mana) => ["--hazard", `affinity=fire;expression=emit;stacks=2;intensity=2;proximityRadius=1;mana=regen:${mana}:${mana}:5`];

test("a trap whose upkeep is above its mana pool is warned about and listed", () => {
  const { summary, stderr } = create(trap(40));
  assert.deepEqual(summary.unpayableTraps,
    [{ actorId: "hazard_1", affinity: "fire:emit", range: 2, intensity: 2, upkeep: 48, manaMax: 40 }]);
  assert.match(stderr, /warning: hazard_1 .*48 mana a turn.*mana max is 40/);
});

test("a trap that can pay its upkeep is not listed", () => {
  const { summary, stderr } = create(trap(48));
  assert.equal(summary.unpayableTraps, undefined);
  assert.doesNotMatch(stderr, /a turn/);
});
