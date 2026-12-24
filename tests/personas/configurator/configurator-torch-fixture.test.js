/**
 * #906 — the torch fixture: a small light emit below the viability floor, priced by the
 * Allocator through the ordinary hazard path and far cheaper than a floored field hazard.
 */
"use strict";

const assert = require("node:assert/strict");

test("a torch holds a small mana pool and regen below its own upkeep, so it can go dark", async () => {
  const { composeTorchFixture } = await import("../../../packages/runtime/src/personas/configurator/torch.js");
  const { ACTOR_VIABILITY_FLOOR } = await import("../../../packages/runtime/src/contracts/domain-constants.js");
  const torch = composeTorchFixture("t1", "wall", 1);
  assert.equal(torch.affinity, "light");
  assert.equal(torch.expression, "emit");
  assert.equal(torch.fixture, "wall");
  assert.ok(torch.vitals.mana.max < ACTOR_VIABILITY_FLOOR.mana.max, "below the actor floor by design");
  assert.ok(torch.vitals.mana.regen < torch.vitals.mana.max, "regen cannot sustain the field");
  assert.ok(torch.vitals.mana.max > 0 && torch.vitals.mana.regen > 0, "non-zero: everything costs something");
});

test("a torch carries fewer vital points than a floored field hazard of the same range", async () => {
  const { composeTorchFixture } = await import("../../../packages/runtime/src/personas/configurator/torch.js");
  const { composeFieldHazard } = await import("../../../packages/runtime/src/personas/configurator/minefield.js");
  const points = (hazard) => Object.values(hazard.vitals).reduce((sum, vital) => sum + vital.max + vital.regen, 0);
  assert.ok(points(composeTorchFixture("t", "standing", 1)) < points(composeFieldHazard("h", "light", 1)));
});

test("a torch rejects an unknown role", async () => {
  const { composeTorchFixture } = await import("../../../packages/runtime/src/personas/configurator/torch.js");
  assert.throws(() => composeTorchFixture("t", "ceiling"), /role must be one of/);
});

function roomLayout() {
  const width = 12;
  const height = 10;
  const rooms = [{ id: "R1", x: 2, y: 2, width: 7, height: 6 }];
  const terrain = Array.from({ length: width * height }, () => "wall");
  for (let y = 2; y < 8; y += 1) for (let x = 2; x < 9; x += 1) terrain[y * width + x] = "floor";
  return { width, height, terrain, rooms, entryRoomId: "R1", exitRoomId: "R1" };
}

test("the torch tactic seats wall torches on the room edge and standing torches inside it", async () => {
  const { createConfiguratorPersona } = await import("../../../packages/runtime/src/personas/configurator/controller.js");
  const persona = createConfiguratorPersona({ clock: () => "2026-11-21T00:00:00.000Z" });
  const { hazards, placement, report } = persona.compileTactics({
    tactics: [{ tactic: "torch", params: { wall: 2, standing: 1, room: "R1" } }], layout: roomLayout(), actors: [], resources: [], seed: 0 });
  assert.equal(report[0].applied, true, report[0].note);
  assert.equal(hazards.length, 3);
  const room = roomLayout().rooms[0];
  for (const hazard of hazards) {
    const cell = placement.find((constraint) => constraint.subject.ref === hazard.id).near.target.cells[0];
    const edge = cell.x === room.x || cell.y === room.y || cell.x === room.x + room.width - 1 || cell.y === room.y + room.height - 1;
    assert.equal(edge, hazard.fixture === "wall", `${hazard.id} (${hazard.fixture}) at ${cell.x},${cell.y}`);
  }
});

test("a room too small for the torch count says so", async () => {
  const { createConfiguratorPersona } = await import("../../../packages/runtime/src/personas/configurator/controller.js");
  const persona = createConfiguratorPersona({ clock: () => "2026-11-21T00:00:00.000Z" });
  const { report } = persona.compileTactics({
    tactics: [{ tactic: "torch", params: { wall: 40, room: "R1" } }], layout: roomLayout(), actors: [], resources: [], seed: 0 });
  assert.equal(report[0].applied, true);
  assert.match(report[0].note, /holds \d+ of 40 wall torches/);
});

// #1002: every cell a tactic asks for by name is one the placement search will give it.
test("torch, shrine and minefield never ask for a cell that is already held", async () => {
  const { createConfiguratorPersona } = await import("../../../packages/runtime/src/personas/configurator/controller.js");
  const { heldPlacementCells } = await import("../../../packages/runtime/src/personas/configurator/object-placement.js");
  const persona = createConfiguratorPersona({ clock: () => "2026-11-21T00:00:00.000Z" });
  const asked = ({ placement }) => placement.map((constraint) => constraint.near.target.cells[0]).map(({ x, y }) => `${x},${y}`);
  for (const [tactic, params] of [["torch", { wall: 3, standing: 2 }], ["shrine", { count: 3 }], ["minefield", { hazards: 3, range: 1 }]]) {
    for (let seed = 0; seed < 6; seed += 1) {
      const layout = { ...roomLayout(), doors: [] };
      // Two openings, so a minefield has a line through.
      layout.terrain[5 * layout.width + 1] = "floor";
      layout.terrain[5 * layout.width + 9] = "floor";
      const compile = (extra = {}, others = {}) => persona.compileTactics({ tactics: [{ tactic, params: { ...params, room: "R1" } }],
        layout: { ...layout, ...extra }, actors: [], resources: [], hazards: [], ...others, seed });
      const free = asked(compile());
      assert.ok(free.length > 0, `precondition: ${tactic} seats something`);
      // Hold exactly the cells it would have chosen: two approaches, then an actor, a pickup and a trap.
      const [first, second = first] = free.map((cell) => cell.split(",").map(Number)).map(([x, y]) => ({ x, y }));
      const approaches = { spawnApproach: first, exitApproach: second };
      const standing = free.slice(2).map((cell, index) => ({ id: `s${index}`, position: { x: Number(cell.split(",")[0]), y: Number(cell.split(",")[1]) } }));
      const [actors, resources, hazards] = [0, 1, 2].map((kind) => standing.filter((_, index) => index % 3 === kind));
      const held = heldPlacementCells({ ...layout, ...approaches }, { actors, hazards, resources });
      const moved = compile(approaches, { actors, resources, hazards });
      assert.deepEqual(asked(moved).filter((cell) => held.has(cell)), [], `${tactic}, seed ${seed}`);
    }
  }
});

test("a room whose every cell is held seats nothing and says so", async () => {
  const { createConfiguratorPersona } = await import("../../../packages/runtime/src/personas/configurator/controller.js");
  const persona = createConfiguratorPersona({ clock: () => "2026-11-21T00:00:00.000Z" });
  const actors = [];
  for (let y = 2; y < 8; y += 1) for (let x = 2; x < 9; x += 1) actors.push({ id: `a${x}_${y}`, position: { x, y } });
  for (const tactic of ["torch", "shrine"]) {
    const { report, placement, hazards } = persona.compileTactics({ tactics: [{ tactic, params: { room: "R1" } }], layout: roomLayout(), actors, resources: [], seed: 0 });
    assert.deepEqual([report[0].applied, placement, hazards], [false, [], []]);
    assert.match(report[0].note, /no free cell/);
  }
});

test("the torch tactic rejects an unknown param", async () => {
  const { readTorchParams } = await import("../../../packages/runtime/src/personas/configurator/torch.js");
  assert.throws(() => readTorchParams({ bogus: 1 }), /unknown param/);
});

test("applyTorchActivation gives fixtures a dormancy and leaves other actors and an absent mode alone", async () => {
  const { applyTorchActivation } = await import("../../../packages/runtime/src/personas/configurator/torch.js");
  const layout = { data: { rooms: [{ id: "R1", x: 2, y: 2, width: 5, height: 4 }] } };
  const initialState = { actors: [
    { id: "t", position: { x: 3, y: 3 }, fixture: "wall" },
    { id: "out", position: { x: 9, y: 9 }, fixture: "standing" },
    { id: "h", position: { x: 4, y: 4 } },
  ] };
  assert.equal(applyTorchActivation({ initialState, layout }), initialState, "no mode: unchanged");
  const room = applyTorchActivation({ initialState, layout, mode: "room_enter" }).actors;
  assert.deepEqual(room[0].dormant, { mode: "room_enter", area: { x: 2, y: 2, width: 5, height: 4 } });
  assert.equal(room[1].dormant, undefined, "a torch outside every room stays always on");
  assert.equal(room[2].dormant, undefined);
  assert.deepEqual(applyTorchActivation({ initialState, layout, mode: "proximity", radius: 4 }).actors[0].dormant, { mode: "proximity", radius: 4 });
  assert.throws(() => applyTorchActivation({ initialState, layout, mode: "x" }), /must be one of/);
});

// #917: a torch can burn longer (`burn`) or stay lit while a delver is near (`sustain`).
test("burn lengthens a torch's pool and sustain raises its regen to its upkeep", async () => {
  const { composeTorchFixture, readTorchParams } = await import("../../../packages/runtime/src/personas/configurator/torch.js");
  const base = composeTorchFixture("t", "wall", 1);
  const longer = composeTorchFixture("t", "wall", 1, { burn: 6 });
  assert.equal(longer.vitals.mana.max, base.vitals.mana.max * 3);
  assert.equal(longer.vitals.mana.regen, base.vitals.mana.regen, "burn leaves regen alone");
  const steady = composeTorchFixture("t", "wall", 1, { sustain: true });
  const upkeep = base.vitals.mana.max / 2;
  assert.equal(steady.vitals.mana.regen, upkeep, "regen pays one turn of upkeep, so it stays lit");
  assert.deepEqual(
    [readTorchParams({}).burn, readTorchParams({}).sustain, readTorchParams({ burn: "5", sustain: "1" }).burn, readTorchParams({ sustain: "1" }).sustain],
    [2, false, 5, true],
  );
  assert.throws(() => readTorchParams({ burn: 0 }), /burn must be a whole number >= 1/);
});
