// #949: rooms named by their part in the level. #956: a tactic themed to one affinity kind.
const assert = require("node:assert/strict");

const CREATED_AT = "2026-12-21T00:00:00.000Z";
const load = async () => {
  const { createConfiguratorPersona } = await import("../../../packages/runtime/src/personas/configurator/controller.js");
  return createConfiguratorPersona({ clock: () => CREATED_AT });
};

// Four 5x5 rooms in a row, joined by one-cell doorways; the ids say nothing about the order.
function layout(count = 4, ids = ["R3", "R1", "R4", "R2"]) {
  const width = count * 6 + 1;
  const height = 7;
  const terrain = Array.from({ length: width * height }, () => "wall");
  const rooms = Array.from({ length: count }, (_, index) => ({ id: ids[index], x: 1 + index * 6, y: 1, width: 5, height: 5 }));
  for (const room of rooms) for (let y = 1; y <= 5; y += 1) for (let x = room.x; x < room.x + 5; x += 1) terrain[y * width + x] = "floor";
  for (let index = 1; index < count; index += 1) terrain[3 * width + index * 6] = "floor";
  return { width, height, terrain, rooms, entryRoomId: ids[0], exitRoomId: ids[count - 1],
    spawnApproach: { x: 1, y: 3 }, exitApproach: { x: width - 2, y: 3 } };
}
const warden = (id, kind) => ({ id, category: "warden", motivations: ["defending"], vitals: { health: { current: 10, max: 10, regen: 1 } },
  affinities: kind ? [{ kind, expression: "push", stacks: 1 }] : [], ...(kind ? { activeAffinityKey: `${kind}:push` } : {}) });
const compile = async (tactic, params, extra = {}) => (await load())
  .compileTactics({ tactics: [{ tactic, params }], layout: layout(), actors: [warden("a", "fire"), warden("b", "water")], seed: 0, ...extra });

test("every room= takes entry, exit or between, and between is the middle of the way", async () => {
  for (const [role, id] of [["entry", "R3"], ["exit", "R2"], ["between", "R1"]]) {
    for (const tactic of ["shrine", "ambush", "torch"]) {
      assert.equal((await compile(tactic, { room: role })).report[0].room, id, `${tactic} ${role}`);
    }
  }
  assert.equal((await compile("minefield", { room: "between" })).report[0].room, "R1");
  await assert.rejects(compile("shrine", { room: "between" }, { layout: layout(2) }), /no room lies between/);
  await assert.rejects(compile("shrine", { room: "R9" }), /no room "R9".*entry, exit, between/);
});

test("a room whose id is a role name is still found by its id", async () => {
  const named = layout(3, ["A", "exit", "C"]);
  assert.equal((await compile("shrine", { room: "exit" }, { layout: named })).report[0].room, "exit");
  assert.equal(named.exitRoomId, "C");
});

test("a placement constraint takes the same roles", async () => {
  const { resolvePlacementConstraints, normalizePlacementConstraints } = await import("../../../packages/runtime/src/personas/configurator/placement-constraints.js");
  const { resolveRoomRef } = await import("../../../packages/runtime/src/personas/configurator/tactic-params.js");
  const [resolved] = resolvePlacementConstraints(normalizePlacementConstraints(["hazard:1;near=room:between:0"]),
    { entities: [{ key: "obj:0", id: "h", kind: "hazard" }], roomFor: (ref) => resolveRoomRef(layout(), ref) });
  assert.equal(resolved.near.target.room.id, "R1");
});

test("kind= holds everything a tactic adds to that kind", async () => {
  for (const [tactic, kind] of [["minefield", "decay"], ["shrine", "growth"]]) {
    const { hazards } = await compile(tactic, { kind, room: "between" });
    assert.ok(hazards.length > 0);
    assert.ok(hazards.every((hazard) => hazard.affinity === kind));
  }
  const { actors, report } = await compile("retinue", { kind: "water", size: 3 });
  assert.equal(report[0].leader, "b", "an unnamed leader is a warden of that kind");
  assert.ok(actors.every((minion) => minion.affinities[0].kind === "water"));
  assert.deepEqual(report[0].minions.map((minion) => minion.role), ["shield", "striker", "shield"]);
  const named = await compile("retinue", { kind: "water", leader: "a" });
  assert.match(named.report[0].note, /a is fire; only its minions are water/);
  const healer = await compile("retinue", { kind: "growth", size: 3 });
  assert.ok(healer.report[0].minions.some((minion) => minion.role === "support"));
});

test("an ambush of a kind picks only wardens of it", async () => {
  const { report } = await compile("ambush", { kind: "water", guards: 2 });
  assert.deepEqual(report[0].guards, ["b"]);
  assert.match(report[0].note, /no more free water wardens/);
});

test("a kind that is no affinity, or kind= beside kinds=, is refused", async () => {
  for (const tactic of ["ambush", "retinue", "minefield", "shrine"]) {
    await assert.rejects(compile(tactic, { kind: "ice" }), /kind must be one of fire, water/);
  }
  await assert.rejects(compile("minefield", { kind: "fire", kinds: "fire+decay" }), /not both/);
  await assert.rejects(compile("shrine", { kind: "fire" }), /does not restore/);
});

// ## TODO: Test Permutations
