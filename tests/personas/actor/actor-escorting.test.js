/**
 * #251 — `escorting`: a mobility motivation that keeps an actor near one ally and follows
 * it as it moves (Darren, 2026-10-17). The ally is authored per actor (`escorts` beside the
 * roster, `escort=<id>` in `agon create`); with none, it is the playable delver. The escort
 * keeps within 2 tiles unless another distance is authored. It runs the Actor's `follow`
 * goal, so out of sight it walks to where it last saw the ally, and with the ally gone it
 * plays its other motivations. It must behave the same whatever its affinity, or none.
 */
"use strict";

const assert = require("node:assert/strict");

const FIXED = "2026-01-01T00:00:00.000Z";
const KINDS = ["fire", "water", "earth", "wind", "growth", "decay", "corrode", "fortify", "light", "dark"];
const VITALS = {
  health: { current: 20, max: 20, regen: 1 },
  mana: { current: 20, max: 20, regen: 1 },
  stamina: { current: 20, max: 20, regen: 1 },
  durability: { current: 20, max: 20, regen: 1 },
};

// 11x5 room, exit at the east end: the ally walks east and the escort must keep up.
const WIDTH = 13;
const HEIGHT = 5;
function terrain(wall = () => false) {
  const cells = [];
  for (let y = 0; y < HEIGHT; y += 1) for (let x = 0; x < WIDTH; x += 1) {
    const edge = x === 0 || y === 0 || x === WIDTH - 1 || y === HEIGHT - 1;
    cells.push(x === WIDTH - 2 && y === 2 ? "exit" : edge || wall(x, y) ? "wall" : "floor");
  }
  return cells;
}

async function run({ actors, escorts, ticks, wall = () => false }) {
  const [{ createRuntime }, { createCore }, { createConfiguratorPersona }] = await Promise.all([
    import("../../../packages/runtime/src/runner/runtime.js"),
    import("../../../packages/core-ts/src/index.ts"),
    import("../../../packages/runtime/src/personas/configurator/controller.js"),
  ]);
  const configurator = createConfiguratorPersona({ clock: () => FIXED });
  const layout = { width: WIDTH, height: HEIGHT, terrain: terrain(wall),
    rooms: [{ id: "R1", x: 1, y: 1, width: WIDTH - 2, height: HEIGHT - 2 }] };
  const simConfig = configurator.buildSimConfigArtifact({
    meta: { id: "escort_sim", runId: "escort", createdAt: FIXED },
    planRef: { id: "plan", schema: "agon/PlanArtifact", schemaVersion: 1 },
    layout,
    movementStamina: Object.fromEntries(actors.map((actor) => [actor.id, 1])),
  });
  const initialState = configurator.buildInitialStateArtifact({
    meta: { id: "escort_state", runId: "escort", createdAt: FIXED },
    simConfigRef: { id: simConfig.meta.id, schema: simConfig.schema, schemaVersion: 1 },
    dimensions: { width: WIDTH, height: HEIGHT },
    terrain: layout.terrain,
    actors,
    ...(escorts ? { escorts } : {}),
  });
  const runtime = createRuntime({ core: createCore(), adapters: {} });
  await runtime.init({ seed: 0, simConfig, initialState });
  const trail = [];
  for (let i = 0; i < ticks; i += 1) {
    await runtime.step();
    trail.push(Object.fromEntries(runtime.getActorSnapshot().actors.map((a) => [a.id, { ...a.position, lifecycle: a.lifecycle }])));
  }
  return { trail, initialState };
}

const gap = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const delver = (id, position, motivations, extra = {}) => ({ id, category: "delver", position, motivations, vitals: VITALS, ...extra });
// Levels are unlit and bare sight is one tile, so the ally carries a light: lit cells are
// seen from afar. The kind is data (light is what lights); the escort's own kind varies.
const LIT = {
  vitals: { ...VITALS, mana: { current: 5000, max: 5000, regen: 500 } },
  affinities: [{ kind: "light", expression: "emit", stacks: 6 }],
  activeAffinityKey: "light:emit",
};

test("the Configurator carries an authored escort beside the roster, and refuses an unknown ally", async () => {
  const { createConfiguratorPersona } = await import("../../../packages/runtime/src/personas/configurator/controller.js");
  const configurator = createConfiguratorPersona({ clock: () => FIXED });
  const base = {
    meta: { id: "s", runId: "s", createdAt: FIXED },
    simConfigRef: { id: "c", schema: "agon/SimConfigArtifact", schemaVersion: 1 },
    dimensions: { width: WIDTH, height: HEIGHT },
    terrain: terrain(),
  };
  const actors = [delver("ally", { x: 2, y: 2 }, ["exploring"]),
    delver("pal", { x: 1, y: 2 }, ["escorting"], { escort: { target: "ally", distance: 3 } })];
  const state = configurator.buildInitialStateArtifact({ ...base, actors });
  assert.deepEqual(state.escorts, { pal: { target: "ally", distance: 3 } });
  // AK-6 — core exit dwell reads escortOf on the actor; the escorts map stays for Actor follow.
  assert.equal(state.actors.find((actor) => actor.id === "pal").escortOf, "ally");
  assert.equal(state.actors.find((actor) => actor.id === "ally").escortOf, undefined);
  assert.throws(() => configurator.buildInitialStateArtifact({ ...base, actors: [actors[1]] }), /escort.*ghost|ally/);
  assert.throws(() => configurator.buildInitialStateArtifact({ ...base, actors: [actors[0], delver("pal", { x: 1, y: 2 }, ["escorting"])],
    escorts: { pal: { target: "ally", distance: 0 } } }), /distance/);
});

test("an escort standing on the exit does not leave while its leader is still alive (AK-6)", async () => {
  // Minion already on the exit; hero held off it. Without the escortOf gate the minion
  // would dwell out in two ticks and be gone for the rest of the level for no value.
  const { trail } = await run({
    ticks: 4,
    actors: [
      delver("hero", { x: 3, y: 2 }, ["user_controlled"], { ...LIT, capabilities: { canMove: false } }),
      delver("pal", { x: WIDTH - 2, y: 2 }, ["escorting", "friendly"], { escort: { target: "hero", distance: 1 } }),
    ],
  });
  assert.ok(trail.every((cells) => cells.pal.lifecycle === "alive"),
    `escort must stay while hero lives: ${JSON.stringify(trail.map((c) => c.pal))}`);
  assert.ok(trail.every((cells) => cells.hero.lifecycle === "alive"));
});

test("an escort keeps up with its ally as the ally walks to the exit, whatever its affinity", async () => {
  for (const kind of [...KINDS, null]) {
    const affinity = kind ? { affinities: [{ kind, expression: "push", stacks: 1 }], activeAffinityKey: `${kind}:push` } : {};
    const { trail } = await run({
      ticks: 8,
      actors: [delver("ally", { x: 3, y: 2 }, ["exploring"], LIT), delver("pal", { x: 1, y: 2 }, ["escorting"], affinity)],
      escorts: { pal: { target: "ally" } },
    });
    const label = kind ?? "no affinity";
    assert.ok(trail[trail.length - 1].ally.x > 5, `${label}: the ally made progress east`);
    for (const [tick, cells] of trail.entries()) {
      if (cells.ally.lifecycle !== "alive") break;
      // Both move in the same tick, so a walking ally can open the gap by one before the
      // escort answers: within 2 when it decides, never more than 3 after.
      assert.ok(gap(cells.pal, cells.ally) <= 3, `${label} tick ${tick + 1}: pal ${JSON.stringify(cells.pal)} ally ${JSON.stringify(cells.ally)}`);
    }
  }
});

test("an escort stops at its authored distance, and with no ally named keeps to the playable delver", async () => {
  // The playable delver is held in place here, so the escort walks to it
  // from across the room and stops once within reach: 2 tiles by default, else as authored.
  for (const [escorts, distance] of [[undefined, 2], [{ pal: { distance: 1 } }, 1], [{ pal: { target: "hero", distance: 4 } }, 4]]) {
    const { trail } = await run({
      ticks: 10,
      actors: [delver("hero", { x: 9, y: 2 }, ["user_controlled"], { ...LIT, capabilities: { canMove: false } }),
        delver("pal", { x: 1, y: 2 }, ["escorting"])],
      escorts,
    });
    const end = trail.at(-1);
    assert.equal(gap(end.pal, end.hero), distance, `${JSON.stringify(escorts)}: ${JSON.stringify(end)}`);
    assert.deepEqual(trail.at(-2).pal, end.pal, `it holds there: ${JSON.stringify(trail.map((c) => [c.pal.x, c.pal.y]))}`);
  }
});

test("with its ally gone the escort plays its other motivations", async () => {
  // The ally leaves through the exit. `friendly` with no ally in sight walks to the exit too,
  // so the escort keeps moving rather than standing where the ally was last seen.
  const { trail } = await run({
    ticks: 16,
    actors: [delver("ally", { x: 8, y: 2 }, ["exploring"], LIT), delver("pal", { x: 1, y: 2 }, ["escorting", "friendly"])],
    escorts: { pal: { target: "ally", distance: 2 } },
  });
  const gone = trail.findIndex((cells) => cells.ally.lifecycle !== "alive");
  assert.ok(gone >= 0, "the ally left the level");
  assert.ok(trail.at(-1).pal.x > trail[gone].pal.x || trail.at(-1).pal.lifecycle !== "alive",
    `the escort kept going: ${JSON.stringify(trail.slice(gone).map((c) => c.pal))}`);
});

test("in the dark an escort walks to where it last saw its ally", async () => {
  // Unlit: the escort sees one tile. It sees its ally beside it on tick 1, the ally walks
  // off, and the escort goes to that last-seen cell rather than wandering or holding.
  const { trail } = await run({
    ticks: 3,
    actors: [delver("ally", { x: 2, y: 2 }, ["exploring"]), delver("pal", { x: 1, y: 2 }, ["escorting"])],
    escorts: { pal: { target: "ally", distance: 1 } },
  });
  assert.ok(trail.some((cells) => cells.pal.x === 2 && cells.pal.y === 2), JSON.stringify(trail));
});

test("lost in the dark, an escort holds where it last saw its ally instead of wandering off (seed 11)", async () => {
  // Unlit: the ally walks east out of the escort's one-tile sight. `friendly` with no ally in
  // sight would walk to the exit; the escort holds at the last-seen cell and never leaves.
  const { trail } = await run({
    ticks: 20,
    actors: [delver("ally", { x: 2, y: 2 }, ["exploring"]), delver("pal", { x: 1, y: 2 }, ["escorting", "friendly"])],
    escorts: { pal: { target: "ally", distance: 1 } },
  });
  assert.ok(trail.every((cells) => cells.pal.lifecycle === "alive"), `it never exits: ${JSON.stringify(trail.map((c) => c.pal))}`);
  assert.deepEqual(trail.at(-1).pal, trail.at(-2).pal, "it holds still once lost");
});

// #1108: a lit leader that turns a corner is out of sight however bright it is. The escort walked to
// where it last saw it and held there for good, one doorway behind.
test("an escort that loses its lit ally round a corner goes on the way it was heading and finds it", async () => {
  // Two walls across the room, their gaps at opposite ends, so the way to the exit is a zigzag.
  const wall = (x, y) => (x === 6 && y !== 3) || (x === 8 && y !== 1);
  const { trail } = await run({ ticks: 40, wall, escorts: { pal: { target: "lead", distance: 2 } },
    actors: [delver("lead", { x: 4, y: 1 }, ["exploring"], LIT), delver("pal", { x: 1, y: 1 }, ["escorting"])] });
  assert.equal(trail.at(-1).lead.lifecycle, "exited");
  assert.ok(trail.at(-1).pal.x > 8, `through both gaps behind it: ${JSON.stringify(trail.map((turn) => turn.pal))}`);
});

test("with no ally to find, an escort looks for a few turns and then holds", async () => {
  // Unlit, the ally is out of sight as soon as it is two tiles off.
  const { trail } = await run({ ticks: 40, escorts: { pal: { target: "lead", distance: 1 } },
    actors: [delver("lead", { x: 3, y: 2 }, ["exploring"]), delver("pal", { x: 2, y: 2 }, ["escorting"])] });
  const cells = trail.slice(-15).map((turn) => `${turn.pal.x},${turn.pal.y}`);
  assert.equal(new Set(cells).size, 1, cells.join(" "));
});

test("an escort in a doorway its leader is waiting to use gets out of it, and stays out while the leader stands", async () => {
  const wall = (x, y) => x === 6 && y !== 2;
  const { trail } = await run({ ticks: 10, wall, escorts: { pal: { target: "lead", distance: 2 } },
    actors: [delver("lead", { x: 5, y: 2 }, ["stationary"], LIT), delver("pal", { x: 6, y: 2 }, ["escorting"])] });
  const cells = trail.map((turn) => `${turn.pal.x},${turn.pal.y}`);
  assert.equal(new Set(cells).size, 1, cells.join(" "));
  assert.notEqual(cells[0], "6,2");
});

// #1107: a leader with three minions never moved: they filled the cells round it and held.
test("escorts that wall their leader into a corner step aside, and the leader gets out", async () => {
  const around = [{ x: 2, y: 1 }, { x: 1, y: 2 }, { x: 2, y: 2 }];
  const { trail } = await run({ ticks: 40, escorts: Object.fromEntries(around.map((_, index) => [`e${index}`, { target: "lead", distance: 2 }])),
    actors: [delver("lead", { x: 1, y: 1 }, ["exploring"], LIT), ...around.map((at, index) => delver(`e${index}`, at, ["escorting"]))] });
  assert.equal(trail.at(-1).lead.lifecycle, "exited", JSON.stringify(trail.map((turn) => turn.lead)));
});

test("in the dark, escorts that made way do not walk straight back and shut their leader in again", async () => {
  const around = [{ x: 2, y: 1 }, { x: 1, y: 2 }, { x: 2, y: 2 }];
  const { trail } = await run({ ticks: 8, escorts: Object.fromEntries(around.map((_, index) => [`e${index}`, { target: "lead", distance: 2 }])),
    actors: [delver("lead", { x: 1, y: 1 }, ["stationary"]), ...around.map((at, index) => delver(`e${index}`, at, ["escorting"]))] });
  const cells = trail.map((turn) => around.map((_, index) => `${turn[`e${index}`].x},${turn[`e${index}`].y}`).join(" "));
  assert.equal(new Set(cells.slice(1)).size, 1, cells.join(" | "));
  assert.notEqual(cells[0], around.map((at) => `${at.x},${at.y}`).join(" "), "they did make way");
});

test("an escort that made way still fights while its leader stands", async () => {
  const wall = (x, y) => y !== 2;
  const { trail } = await run({ ticks: 40, wall, escorts: { pal: { target: "lead", distance: 2 } }, actors: [
    delver("lead", { x: 8, y: 2 }, ["stationary"], LIT),
    delver("pal", { x: 7, y: 2 }, ["escorting", "attacking"], { vitals: { ...VITALS, mana: { current: 200, max: 200, regen: 20 } },
      affinities: [{ kind: "fire", expression: "push", stacks: 4 }], activeAffinityKey: "fire:push" }),
    { id: "foe", category: "warden", position: { x: 4, y: 2 }, motivations: ["stationary"],
      vitals: { ...VITALS, health: { current: 10, max: 10, regen: 1 }, durability: { current: 1, max: 1, regen: 0 } } }] });
  assert.notEqual(trail.at(-1).pal.x, 7, "it made way");
  assert.equal(trail.at(-1).foe.lifecycle, "defeated");
});

test("in the dark an escort that made way goes back to look once, not for ever", async () => {
  const wall = (x, y) => x === 6 && y !== 2;
  const { trail } = await run({ ticks: 50, wall, escorts: { pal: { target: "lead", distance: 2 } },
    actors: [delver("lead", { x: 5, y: 2 }, ["stationary"]), delver("pal", { x: 6, y: 2 }, ["escorting"])] });
  const cells = trail.map((turn) => `${turn.pal.x},${turn.pal.y}`);
  assert.ok(cells.slice(0, 15).includes("6,2"), "it went back to look");
  assert.equal(new Set(cells.slice(15)).size, 1, cells.join(" "));
});

test("an escort in a corridor's bend steps along it, since no cell is further from its leader", async () => {
  // Down the left side, along the top: the leader comes up from 1,3 and the bend is at 1,1.
  const wall = (x, y) => !(x === 1 || y === 1);
  const { trail } = await run({ ticks: 6, wall, escorts: { pal: { target: "lead", distance: 1 } },
    actors: [delver("lead", { x: 1, y: 2 }, ["stationary"], LIT), delver("pal", { x: 1, y: 1 }, ["escorting"])] });
  assert.deepEqual([trail.at(-1).pal.x, trail.at(-1).pal.y], [2, 1]);
});

test("an escort beside a leader with a way out holds where it is", async () => {
  const { trail } = await run({ ticks: 6, escorts: { e0: { target: "lead", distance: 2 } },
    actors: [delver("lead", { x: 1, y: 1 }, ["stationary"], LIT), delver("e0", { x: 2, y: 1 }, ["escorting"])] });
  assert.ok(trail.every((turn) => turn.e0.x === 2 && turn.e0.y === 1), JSON.stringify(trail.map((turn) => turn.e0)));
});

// ## TODO: Test Permutations
// - an escort of a warden (same behaviour on the other side)
// - two escorts of one ally do not block each other's steps
