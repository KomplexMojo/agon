// #985: `--tactic maze` through the real build: halls are carved, priced by the Allocator, kept clear of
// barriers and reported. A level that does not ask for it is untouched.

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const ROOT = resolve(__dirname, "../..");
const AGON_CLI = join(ROOT, "packages/adapters-cli/src/cli/agon.mjs");
const LEVEL = [
  "--room", "size=medium;count=6", "--delver", "count=1;id=hero;motivation=user_controlled",
  "--warden", "count=2;id=a_weak;affinity=decay;motivation=stationary;affinities=decay:push:1:1",
  "--warden", "count=1;id=z_boss;affinity=water;motivation=stationary;affinities=water:push:4:2;vitals=health:60:1,mana:120:3,stamina:12:2,durability:12:1",
  "--resource", "permanenceMode=consumable;vital=health;delta=10", "--resource", "permanenceMode=permanent;vital=mana;delta=3",
];

// Seeds whose loot would put a cage on a way around if nothing kept it open.
const CAGE_SEEDS = ["1", "2", "3"];

function create(args, budget = 60000) {
  const outDir = mkdtempSync(join(tmpdir(), "agon-maze-"));
  try {
    const result = spawnSync(process.execPath, [AGON_CLI, "create", ...args, "--budget-tokens", String(budget), "--run-id", "maze_probe",
      "--created-at", "2026-12-22T00:00:00.000Z", "--out-dir", outDir], { cwd: ROOT, encoding: "utf8" });
    assert.equal(result.status, 0, `${result.stderr}${result.stdout}`);
    const read = (name) => JSON.parse(readFileSync(join(outDir, name), "utf8"));
    const summary = JSON.parse(result.stdout.trim().split("\n").pop());
    return { summary, layout: read("sim-config.json").layout.data, state: read("initial-state.json"), receipt: read("budget-receipt.json"),
      row: (summary.placementReport || []).find((entry) => entry.tactic === "maze") };
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

const inside = (room, x, y) => x >= room.x && y >= room.y && x < room.x + room.width && y < room.y + room.height;

// King moves over floor, as a delver walks, with every barrier whole and `room` closed.
function escapes({ layout, state }, room) {
  const { width, terrain, spawnApproach: from, exitApproach: to } = layout;
  const seen = new Set(state.actors.filter((actor) => actor.id.startsWith("barrier_")).map(({ position }) => `${position.x},${position.y}`));
  const queue = [from];
  for (const at of queue) {
    if (at.x === to.x && at.y === to.y) return true;
    for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const [x, y] = [at.x + dx, at.y + dy];
      if (seen.has(`${x},${y}`) || terrain[y * width + x] !== "floor" || inside(room, x, y)) continue;
      seen.add(`${x},${y}`);
      queue.push({ x, y });
    }
  }
  return false;
}

const floorCost = ({ receipt }) => receipt.lineItems.filter((item) => item.category === "floor_tiles").reduce((sum, item) => sum + item.totalCost, 0);

test("the row names the halls and the rooms a delver can avoid, and the built level bears it out", () => {
  const built = create([...LEVEL, "--seed", "7", "--tactic", "maze;loops=3"]);
  const { row, layout, receipt } = built;
  assert.equal(row.applied, true, row.note);
  assert.ok(row.halls.length >= 1);
  const inner = layout.rooms.filter((room) => room.id !== layout.entryRoomId && room.id !== layout.exitRoomId).map((room) => room.id);
  assert.deepEqual([...row.avoidable, ...row.mustPass].sort(), inner.sort());
  assert.ok(row.avoidable.length > 0);
  for (const id of row.avoidable) assert.ok(escapes(built, layout.rooms.find((room) => room.id === id)), id);
  assert.equal(receipt.status, "approved");
  assert.equal(JSON.stringify(layout).includes("halls"), false, "the level itself carries no tactic data");
});

test("no cage or divider stands on a way around, even with loot in it", async () => {
  const { createConfiguratorPersona } = await import("../../packages/runtime/src/personas/configurator/controller.js");
  const configurator = createConfiguratorPersona({ clock: () => "2026-12-22T00:00:00.000Z" });
  for (const seed of CAGE_SEEDS) {
    const { layout, state } = create(["--room", "size=small;count=5", "--delver", "count=1;id=hero;motivation=user_controlled",
      "--warden", "count=1;id=g;affinity=decay;motivation=stationary", ...[5, 6, 7, 8].flatMap((delta) => ["--resource", `permanenceMode=consumable;vital=health;delta=${delta}`]),
      "--seed", seed, "--tactic", "maze;loops=2", "--place", "resource:*;near=room:between:1"]);
    const ways = new Set(configurator.mazeOpenCells(layout, {}).map(({ x, y }) => `${x},${y}`));
    assert.ok(ways.size > 0);
    assert.deepEqual(state.actors.filter(({ id, position }) => id.startsWith("barrier_") && ways.has(`${position.x},${position.y}`)).map(({ id }) => id), [], `seed ${seed}`);
  }
});

test("the Allocator charges for the halls, and a rooms share that can't pay for them all drops some", () => {
  const plain = create([...LEVEL, "--seed", "7"]);
  const maze = create([...LEVEL, "--seed", "7", "--tactic", "maze;loops=4;dead_ends=3"]);
  assert.equal(plain.row, undefined);
  assert.ok(floorCost(maze) > floorCost(plain));
  const small = ["--room", "size=medium;count=6", "--delver", "count=1;id=hero;motivation=user_controlled", "--warden", "count=1;id=guard;affinity=decay;motivation=stationary", "--seed", "7"];
  const rooms = create(small).receipt.poolStatuses.find((pool) => pool.id === "rooms");
  const budget = Math.ceil((rooms.spentTokens + 10) / ((rooms.spentTokens + rooms.remainingTokens) / 60000));
  const tight = create([...small, "--tactic", "maze;loops=6;dead_ends=6"], budget);
  assert.equal(tight.receipt.status, "approved");
  assert.match(tight.row.note, /the rooms share affords \d of 6 loops and \d of 6 dead ends/);
});

test("--tactic llm: a recorded reply can combine a maze with a boss room, and the boss can be avoided", () => {
  const dir = mkdtempSync(join(tmpdir(), "agon-maze-llm-"));
  try {
    const fixture = join(dir, "reply.json");
    writeFileSync(fixture, JSON.stringify({ response: JSON.stringify({ tactics: [
      { tactic: "maze", params: { loops: 3, dead_ends: 1 } }, { tactic: "boss_room", params: { minions: 1, bypass: true } }] }) }));
    const built = create([...LEVEL, "--seed", "7", "--tactic", "llm", "--fixture", fixture]);
    assert.equal(built.summary.tacticPlan.decidedBy, "llm", JSON.stringify(built.summary.tacticPlan));
    const boss = built.summary.placementReport.find((entry) => entry.tactic === "boss_room");
    assert.deepEqual([built.row.applied, boss.applied, boss.avoidable], [true, true, true], JSON.stringify([built.row, boss]));
    assert.ok(built.row.avoidable.includes(boss.room));
    assert.ok(escapes(built, built.layout.rooms.find((room) => room.id === boss.room)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a small level with a maze, a boss room and a minefield never seats a mine on the spawn or exit", () => {
  for (const seed of ["7", "9", "13", "19"]) {
    const { state, layout, summary } = create(["--room", "size=medium;count=4", ...LEVEL.slice(2), "--hazard", "id=h1;affinity=fire;expression=emit;proximityRadius=1;stacks=1",
      "--resource", "permanenceMode=level;vital=health;delta=5", "--seed", seed,
      "--tactic", "maze;loops=3", "--tactic", "boss_room;minions=1;bypass=true", "--tactic", "minefield;hazards=3"]);
    const mines = summary.placementReport.find((row) => row.tactic === "minefield");
    assert.equal(mines.applied, true, mines.note);
    const portals = [layout.spawnApproach, layout.exitApproach].map(({ x, y }) => `${x},${y}`);
    for (const { id } of mines.hazards) {
      const { position } = state.actors.find((actor) => actor.id === id);
      assert.ok(!portals.includes(`${position.x},${position.y}`), `seed ${seed} ${id}`);
    }
  }
});

// ## TODO: Test Permutations
// - a maze with a minefield, a shrine and an ambush; a floor-tile budget (note, no halls); agon_create over MCP.
