// #983: `--tactic boss_room` through the real build: the room is shaped before carving, priced by the
// Allocator, seated by the solver, and reported. A level that does not ask for it is untouched.

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const ROOT = resolve(__dirname, "../..");
const AGON_CLI = join(ROOT, "packages/adapters-cli/src/cli/agon.mjs");
const VITALS = (health, mana) => `vitals=health:${health}:1,mana:${mana}:3,stamina:12:2,durability:12:1`;
const LEVEL = [
  "--room", "size=medium;count=6", "--delver", "count=1;id=hero;motivation=user_controlled",
  "--warden", "count=2;id=a_weak;affinity=decay;motivation=stationary;affinities=decay:push:1:1",
  "--warden", `count=1;id=z_boss;affinity=water;motivation=stationary;affinities=water:push:4:2;${VITALS(60, 120)}`,
  "--resource", "permanenceMode=consumable;vital=health;delta=10", "--budget-tokens", "60000",
];

function create(args) {
  const outDir = mkdtempSync(join(tmpdir(), "agon-boss-"));
  try {
    const result = spawnSync(process.execPath, [AGON_CLI, "create", ...args, "--run-id", "boss_probe",
      "--created-at", "2026-12-22T00:00:00.000Z", "--out-dir", outDir], { cwd: ROOT, encoding: "utf8" });
    assert.equal(result.status, 0, `${result.stderr}${result.stdout}`);
    const read = (name) => JSON.parse(readFileSync(join(outDir, name), "utf8"));
    const summary = JSON.parse(result.stdout.trim().split("\n").pop());
    return { summary, layout: read("sim-config.json").layout.data, state: read("initial-state.json"), receipt: read("budget-receipt.json"),
      row: (summary.placementReport || []).find((entry) => entry.tactic === "boss_room") };
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

const within = (room, { x, y }) => x >= room.x && y >= room.y && x < room.x + room.width && y < room.y + room.height;

test("the strongest warden, its minions, hazards and loot stand in the level's largest room", () => {
  const { layout, state, row, receipt } = create([...LEVEL, "--seed", "7", "--tactic", "boss_room;minions=2;hazards=2;resources=1;bypass=true"]);
  assert.equal(row.applied, true, row.note);
  assert.equal(row.leader, "z_boss-1", "the dearest warden, not the first by name");
  assert.equal(row.avoidable, true, row.note);
  const room = layout.rooms.find((entry) => entry.id === row.room);
  assert.ok(layout.rooms.every((entry) => entry === room || entry.width * entry.height < room.width * room.height));
  const at = new Map(state.actors.map((actor) => [actor.id, actor.position]));
  for (const id of [row.leader, ...row.minions.map((entry) => entry.id), ...row.hazards.map((entry) => entry.id), ...row.resources]) {
    assert.ok(at.has(id) && within(room, at.get(id)), `${id} is in ${row.room}`);
  }
  assert.equal(receipt.status, "approved");
  assert.ok(state.presentation[row.minions[0].id].minionRole, "a client can draw its minions by role");
});

test("the Allocator charges for the larger room and the way past it", () => {
  const floor = ({ receipt }) => receipt.lineItems.filter((item) => item.category === "floor_tiles").reduce((sum, item) => sum + item.totalCost, 0);
  const plain = create([...LEVEL, "--seed", "7"]);
  const boss = create([...LEVEL, "--seed", "7", "--tactic", "boss_room;size=2;bypass=true"]);
  assert.equal(plain.row, undefined);
  assert.ok(floor(boss) > floor(plain), `${floor(boss)} > ${floor(plain)}`);
});

test("--tactic llm: the model is told who the wardens are, and its boss_room builds from a recorded reply", () => {
  const dir = mkdtempSync(join(tmpdir(), "agon-boss-llm-"));
  try {
    const fixture = join(dir, "reply.json");
    writeFileSync(fixture, JSON.stringify({ response: JSON.stringify({ tactics: [
      { tactic: "boss_room", params: { leader: "z_boss-1", room: "centre", bypass: true } }] }) }));
    const { row, summary } = create([...LEVEL, "--seed", "7", "--tactic", "llm", "--fixture", fixture]);
    assert.equal(summary.tacticPlan.decidedBy, "llm", JSON.stringify(summary.tacticPlan));
    assert.deepEqual([row.applied, row.leader, row.avoidable], [true, "z_boss-1", true], JSON.stringify(row));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a rooms share too small for the size asked for shrinks the room, says so, and still builds", () => {
  const tight = ["--room", "size=medium;count=6", "--delver", "count=1;id=hero;motivation=user_controlled", "--warden", "count=1;id=guard;affinity=decay;motivation=stationary"];
  const { receipt: plain } = create([...tight, "--budget-tokens", "60000", "--seed", "7"]);
  const rooms = plain.poolStatuses.find((pool) => pool.id === "rooms");
  const budget = Math.ceil((rooms.spentTokens + 60) / ((rooms.spentTokens + rooms.remainingTokens) / 60000));
  const { row, receipt } = create([...tight, "--budget-tokens", String(budget), "--seed", "7", "--tactic", "boss_room;size=4"]);
  assert.equal(receipt.status, "approved");
  assert.match(row.note, /the rooms share affords size [0-3] of 4/);
});

// ## TODO: Test Permutations
// - --tactic auto with a boss room; a boss room with an ambush, a minefield and a shrine in one level; a blocking hazard and bypass.
