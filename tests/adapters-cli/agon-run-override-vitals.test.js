// `agon run --actor` and `--tile-barrier` change the actors they name and leave the rest of the level as built (#1039).
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const CLI = resolve(__dirname, "../../packages/adapters-cli/src/cli/agon.mjs");
const agon = (args) => {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
};
const roster = (...path) => Object.fromEntries(JSON.parse(readFileSync(join(...path), "utf8")).actors.map((actor) => [actor.id, actor]));

let work;
let built;
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "agon-override-vitals-"));
  agon(["create", "--room", "size=small;count=1", "--delver", "count=1;id=hero;affinity=fire;motivation=exploring",
    "--hazard", "id=trap;affinity=fire;expression=emit;proximityRadius=1;mana=regen:20:20:2",
    "--resource", "id=loot;permanenceMode=consumable;vital=health;delta=5",
    "--budget-tokens", "20000", "--seed", "5", "--out-dir", join(work, "level")]);
  built = roster(work, "level", "initial-state.json");
});
afterAll(() => { rmSync(work, { recursive: true, force: true }); });

function overridden(name, args) {
  const out = join(work, name);
  agon(["run", "--sim-config", join(work, "level", "sim-config.json"), "--initial-state", join(work, "level", "initial-state.json"),
    "--ticks", "1", ...args, "--out-dir", out]);
  return roster(out, "resolved-initial-state.json");
}

function freeTile() {
  const { width, terrain } = JSON.parse(readFileSync(join(work, "level", "sim-config.json"), "utf8")).layout.data;
  const taken = new Set(Object.values(built).map(({ position }) => position.y * width + position.x));
  const index = terrain.findIndex((kind, at) => kind === "floor" && !taken.has(at));
  return { x: index % width, y: Math.floor(index / width) };
}

for (const [flag, category] of [["--tile-barrier", "barrier"], ["--actor", "warden"]]) {
  test(`${flag} adds its ${category} and changes no other actor`, () => {
    const { x, y } = freeTile();
    const id = category === "barrier" ? `barrier_${x}_${y}` : "extra";
    const { [id]: added, ...others } = overridden(category, [flag, category === "barrier" ? `${x},${y}` : `${id},${x},${y},${category}`]);
    assert.deepEqual(added.position, { x, y });
    assert.deepEqual(others, built);
  });
}

test.each([["trap", "hazard"], ["loot", "resource"], ["hero", "delver"]])("a %s moved with --actor keeps everything but its place", (name, category) => {
  const id = Object.keys(built).find((key) => key.startsWith(name));
  const position = freeTile();
  const after = overridden(`move-${name}`, ["--actor", `${id},${position.x},${position.y},${category}`]);
  assert.deepEqual(after, { ...built, [id]: { ...built[id], position } });
});

// ## TODO: Test Permutations
// - --actor moving one actor while --tile-barrier adds another
// - --vital on an actor a spec moved
