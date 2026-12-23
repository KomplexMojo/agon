// `agon run --actor` and `--tile-barrier` rebuild the roster; a level with a retinue must keep its bonds (#979).
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const CLI = resolve(__dirname, "../../packages/adapters-cli/src/cli/agon.mjs");
const agon = (args) => {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
};
const readJson = (...path) => JSON.parse(readFileSync(join(...path), "utf8"));

let work;
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "agon-retinue-"));
  agon(["create", "--room", "size=medium;count=1",
    "--delver", "count=1;id=hero;motivation=user_controlled;affinity=fire;affinities=fire:push:2:1;minions=shield+support+striker",
    "--budget-tokens", "60000", "--seed", "1", "--out-dir", join(work, "level")]);
});
afterAll(() => { rmSync(work, { recursive: true, force: true }); });

/** What a level says about its followers: the maps beside the roster, and each minion's own record. */
function retinue({ actors, presentation, leaders, escorts }) {
  const minions = Object.fromEntries(actors.filter((actor) => actor.minionOf !== undefined).map((actor) => [actor.id,
    { minionOf: actor.minionOf, escortOf: actor.escortOf, role: presentation[actor.id].minionRole }]));
  return { leaders, escorts, minions };
}

/** A floor tile nothing stands on. */
function freeTile() {
  const { width, terrain } = readJson(work, "level", "sim-config.json").layout.data;
  const taken = new Set(readJson(work, "level", "initial-state.json").actors.map(({ position }) => position.y * width + position.x));
  const index = terrain.findIndex((kind, at) => kind === "floor" && !taken.has(at));
  return `${index % width},${Math.floor(index / width)}`;
}

for (const [flag, value, added] of [
  ["--actor", (tile) => `extra_1,${tile},delver`, () => "extra_1"],
  ["--tile-barrier", (tile) => tile, (tile) => `barrier_${tile.replace(",", "_")}`],
]) {
  test(`${flag} keeps every minion's leader, escort and role`, () => {
    const before = retinue(readJson(work, "level", "initial-state.json"));
    assert.deepEqual(Object.values(before.minions).map(({ role }) => role).sort(), ["shield", "striker", "support"]);
    const tile = freeTile();
    const out = join(work, flag.slice(2));
    agon(["run", "--sim-config", join(work, "level", "sim-config.json"), "--initial-state", join(work, "level", "initial-state.json"),
      "--ticks", "1", flag, value(tile), "--out-dir", out]);
    const resolved = readJson(out, "resolved-initial-state.json");
    assert.ok(resolved.actors.some((actor) => actor.id === added(tile)));
    assert.deepEqual(retinue(resolved), before);
  });
}

// ## TODO: Test Permutations
// - --actor naming an existing minion moves it and keeps its bond
// - --actor and --tile-barrier together
