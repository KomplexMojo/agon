/**
 * #1186 — a creature a tactic seats stays off the ring of cells round every pickup, so the pickup's cage closes.
 * Guards were seated first and the cage then skipped their cells, leaving loot that could be walked up to.
 * It is a preference, never a refusal: with too little room the level still builds and the tactic's row says so.
 */
"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const CREATED_AT = "2026-12-30T00:00:00.000Z";
const CLI = resolve(__dirname, "../../../packages/adapters-cli/src/cli/agon.mjs");
const key = ({ x, y }) => `${x},${y}`;
const chebyshev = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

// The level of the issue's report.
const ISSUE_LEVEL = ["--room", "size=large;count=4",
  "--delver", "count=1;id=hero;affinity=fire;affinities=fire:emit:2:1,fire:push:3:1,fire:pull:2:1;equip=fire:emit,fire:push;motivation=user_controlled;vitals=health:30:1,mana:48:4,stamina:12:2,durability:12:1",
  "--warden", "count=2;id=keeper;affinity=water;affinities=water:push:2:2;equip=water:push;motivation=defending;vitals=health:20:1,mana:36:2,stamina:10:1,durability:10:1",
  "--warden", "count=1;id=hunter;affinity=earth;affinities=earth:push:2:2;equip=earth:push;motivation=attacking;vitals=health:22:1,mana:30:3,stamina:10:1,durability:10:1",
  "--hazard", "affinity=wind;expression=emit;stacks=2;intensity=1;proximityRadius=1;mana=regen:40:40:5",
  "--resource", "permanenceMode=consumable;vital=health;delta=10",
  "--resource", "permanenceMode=permanent;vital=mana;delta=5;regen=1",
  "--budget-tokens", "8000"];

async function create(args) {
  const out = mkdtempSync(join(tmpdir(), "agon-ring-"));
  try {
    const { code, stderr } = await new Promise((done) => {
      const child = spawn("node", [CLI, "create", ...args, "--out-dir", out]);
      let text = "";
      child.stderr.on("data", (chunk) => { text += chunk; });
      child.stdout.resume();
      child.on("close", (status) => done({ code: status, stderr: text }));
    });
    assert.equal(code, 0, stderr);
    const { actors } = JSON.parse(readFileSync(join(out, "initial-state.json"), "utf8"));
    const { layout } = JSON.parse(readFileSync(join(out, "sim-config.json"), "utf8"));
    return { actors, data: layout.data };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

/** Each pickup's ring: the cells a barrier fills, and the floor cells one does not, with who stands there. */
function rings({ actors, data }) {
  const at = new Map(actors.map((actor) => [key(actor.position), actor.id]));
  const approaches = new Set([data.spawnApproach, data.exitApproach].filter(Boolean).map(key));
  return actors.filter(({ id }) => id.startsWith("resource")).map(({ id, position }) => {
    const ring = { id, barriers: 0, open: [] };
    for (let y = position.y - 1; y <= position.y + 1; y += 1) for (let x = position.x - 1; x <= position.x + 1; x += 1) {
      const cell = key({ x, y });
      if (cell === key(position) || data.terrain[y * data.width + x] !== "floor") continue;
      if (at.get(cell)?.startsWith("barrier")) ring.barriers += 1;
      else if (!approaches.has(cell)) ring.open.push(`${at.get(cell) ?? "floor"}@${cell}`);
    }
    return ring;
  });
}

for (const seeds of [[0, 1, 2, 3], [4, 5, 6], [7, 13, 17]]) {
  test(`--tactic auto closes every pickup's cage or drops it whole for the route: seeds ${seeds.join(", ")}`, async () => {
    const levels = await Promise.all(seeds.map((seed) => create([...ISSUE_LEVEL, "--tactic", "auto", "--seed", String(seed)])));
    levels.forEach((level, index) => rings(level).forEach((ring) => {
      const standing = ring.open.filter((entry) => !entry.startsWith("floor"));
      assert.deepEqual(standing, [], `seed ${seeds[index]}: ${ring.id} has someone on its ring`);
      if (ring.barriers > 0) assert.deepEqual(ring.open, [], `seed ${seeds[index]}: ${ring.id}'s cage has a gap`);
    }));
  }, 60_000);
}

const vitals = () => ({ health: { current: 10, max: 10, regen: 1 } });
const warden = (id) => ({ id, category: "warden", motivations: ["defending"], vitals: vitals(),
  affinities: [{ kind: "water", expression: "push", stacks: 2, intensity: 1 }], activeAffinityKey: "water:push" });

async function build({ tactics, placement, guards = 1, shape, size = 40 }) {
  const { orchestrateBuild } = await import("../../../packages/runtime/src/build/orchestrate-build.js");
  const { createConfiguratorPersona } = await import("../../../packages/runtime/src/personas/configurator/persona.js");
  const { createHostedObjectPlacer } = await import("../../../packages/runtime/src/commands/solver-host.js");
  const { createHybridConstraintSolverAdapter } = await import("../../../packages/adapters-cli/src/adapters/z3/index.js");
  const configurator = createConfiguratorPersona({ clock: () => CREATED_AT });
  const placeObjects = createHostedObjectPlacer({ prepare: configurator.prepareObjectPlacement,
    complete: configurator.completeObjectPlacement, adapter: createHybridConstraintSolverAdapter(), clock: () => CREATED_AT });
  const result = await orchestrateBuild({ producedBy: "runtime-test", placeObjects, spec: {
    schema: "agon/BuildSpec", schemaVersion: 1,
    meta: { id: "ring", runId: "ring", createdAt: CREATED_AT, source: "runtime-test" },
    intent: { goal: "a guarded pickup" },
    plan: { hints: { tactics } },
    configurator: { inputs: {
      levelGen: { width: size, height: size, seed: 5, connectivity: { requirePath: true },
        shape: shape ?? { roomCount: 5, roomMinSize: 5, roomMaxSize: 7, corridorWidth: 1 } },
      delverCount: 1,
      resources: [{ id: "loot", vitals: { durability: { current: 1, max: 1, regen: 0 } }, holdings: [] }],
      actors: [{ id: "hero", category: "delver", motivations: ["exploring"], vitals: vitals() },
        ...Array.from({ length: guards }, (_, index) => warden(`guard_${index + 1}`))],
      ...(placement ? { placement } : {}),
      movementStamina: {},
    } },
  } });
  return { result, seats: Object.fromEntries(result.initialState.actors.map((actor) => [actor.id, actor.position])) };
}

for (const [name, tactics] of [
  ["a visible ambush", [{ tactic: "ambush", params: { guards: 2, visible: "true" } }]],
  ["a hidden ambush", [{ tactic: "ambush", params: { guards: 2 } }]],
  ["a retinue", [{ tactic: "retinue", params: { size: 3 } }]],
  ["a boss room", [{ tactic: "boss_room", params: { minions: 3, resources: 1 } }]],
]) {
  test(`${name} seats nobody next to the pickup, and says nothing about it`, async () => {
    const { result, seats } = await build({ tactics, guards: 2 });
    const beside = Object.keys(seats).filter((id) => id.startsWith("guard") && chebyshev(seats[id], seats.loot) < 2);
    assert.deepEqual(beside, []);
    assert.doesNotMatch(JSON.stringify(result.tacticReport), /ring/);
  });
}

test("a room too small to keep its guards off the ring still builds, and the tactic's row says who stands there", async () => {
  const { result, seats } = await build({ tactics: [{ tactic: "ambush", params: { guards: 7, visible: "true" } }], guards: 7,
    shape: { roomCount: 3, roomMinSize: 3, roomMaxSize: 3, corridorWidth: 1, interiorBarriers: false }, size: 16 });
  const row = result.tacticReport.find((entry) => entry.tactic === "ambush");
  const beside = row.guards.filter((id) => chebyshev(seats[id], seats.loot) < 2);
  assert.ok(beside.length > 0 && beside.length < 7, `some fit, some do not: ${beside.join(", ")}`);
  assert.match(row.note, new RegExp(`too little room to keep ${beside.join(", ")} off the ring round loot`));
});

test("a creature the author places beside the pickup stays there, and the row does not call it a lack of room", async () => {
  const { result, seats } = await build({ tactics: [{ tactic: "retinue", params: { leader: "guard_1", size: 2 } }],
    placement: ["warden:guard_1;near=resource:loot:1"] });
  assert.equal(chebyshev(seats.guard_1, seats.loot), 1);
  const row = result.tacticReport.find((entry) => entry.tactic === "retinue");
  row.minions.forEach(({ id }) => assert.ok(chebyshev(seats[id], seats.loot) > 1, `${id} is the tactic's to seat, so it keeps off`));
  assert.doesNotMatch(row.note ?? "", /ring/);
});

test("a level with no tactic poses the same placement question as before", async () => {
  const { buildObjectPlacementProblem } = await import("../../../packages/runtime/src/personas/configurator/object-placement.js");
  const width = 9;
  const terrain = Array.from({ length: 81 }, (_, index) => (index % width > 0 && index % width < 8 && index > 8 && index < 72 ? "floor" : "wall"));
  const args = { layout: { width, height: width, terrain, spawnApproach: { x: 1, y: 1 }, exitApproach: { x: 7, y: 7 }, rooms: [], hazards: [] },
    resources: [{ id: "loot" }], actors: [warden("guard_1")], placement: ["warden:guard_1;near=resource:loot:2"] };
  const plain = buildObjectPlacementProblem(args);
  assert.ok(!plain.problem.objective.priorities.some(({ id }) => id === "off_pickup_rings"));
  const seated = buildObjectPlacementProblem({ ...args, offRings: ["guard_1"] });
  assert.equal(seated.problem.objective.priorities[0].id, "off_pickup_rings");
});

// ## TODO: Test Permutations
// - every delver-led retinue: its minions are seated with the delver, after the cages stand
// - a pickup authored with coordinates, with a tactic's guards round it
