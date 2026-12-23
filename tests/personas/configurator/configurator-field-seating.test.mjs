import assert from "node:assert/strict";
import { createConfiguratorPersona } from "../../../packages/runtime/src/personas/configurator/persona.js";
import { UNUSED_CLOCK } from "../../../packages/runtime/src/personas/_shared/require-clock.js";

/**
 * #302 — seating the emitters a favoured room needs in a level being built: round the cells held for placed actors
 * and the barriers still to come, and reported rather than refused when a condition cannot be met or paid for.
 */

const configurator = createConfiguratorPersona({ clock: UNUSED_CLOCK });
const at = ({ x, y }) => `${x},${y}`;
const affinityOf = ({ affinities }) => affinities.find(({ expression }) => expression === "emit");
const quoteHazard = (actor) => 10 * affinityOf(actor).stacks * affinityOf(actor).intensity + 5;

/** One open room, `width` by `height`, spawn in its top left corner and exit in its bottom right. */
function openRoom(width, height) {
  const inside = (x, y) => x > 0 && y > 0 && x <= width && y <= height;
  const terrain = Array.from({ length: (width + 2) * (height + 2) }, (_, index) => (
    inside(index % (width + 2), Math.floor(index / (width + 2))) ? "floor" : "wall"));
  return { width: width + 2, height: height + 2, terrain, entryRoomId: "R1", exitRoomId: "R1",
    spawnApproach: { x: 1, y: 1 }, exitApproach: { x: width, y: height }, rooms: [{ id: "R1", x: 1, y: 1, width, height }] };
}
const pickup = (id, position) => ({ id, category: "resource", position, alignment: "dungeon", lifecycle: "alive", defeatVital: "durability",
  vitals: { durability: { current: 1, max: 1, regen: 0 } }, motivations: [], affinities: [], activeAffinityKey: null, holdings: [],
  capabilities: { canMove: false, canCast: false, canEquip: false, canTake: false, canExit: false, blocksMovement: false, blocksSight: false } });
const seat = (args) => configurator.seatFieldConditions({ layout: openRoom(5, 5), actors: [], quoteHazard, affordable: () => true, ...args });

test("no emitter takes a cell held for a placed delver or warden", () => {
  const condition = { room: "R1", kind: "fire", by: 1 };
  const free = seat({ conditions: [condition] });
  const reserved = free.actors.map(({ position }) => position);
  assert.ok(reserved.length > 0);
  const held = seat({ conditions: [condition], reserved });
  assert.equal(held.report[0].applied, true);
  const cells = new Set(reserved.map(at));
  assert.ok(held.actors.every(({ position }) => !cells.has(at(position))), "every held cell is left free");
});

test("a pickup's cage is planned for: no emitter on its ring, and the shut-in cell is not asked for", () => {
  const { actors, report } = seat({ conditions: [{ room: "R1", kind: "dark", by: 2 }], actors: [pickup("gem", { x: 3, y: 3 })] });
  assert.equal(report[0].applied, true, JSON.stringify(report[0]));
  assert.ok(actors.every(({ position }) => Math.max(Math.abs(position.x - 3), Math.abs(position.y - 3)) > 1), "the ring is left to the cage");
});

test("the ring of a pickup too near the exit to be caged is left clear, so its cage is not then built with a gap", () => {
  // Across a one-wide corner: caged, this pickup would shut the exit in.
  const { actors, report } = seat({ conditions: [{ room: "R1", kind: "dark", by: 1 }], actors: [pickup("gem", { x: 5, y: 4 })] });
  assert.equal(report[0].applied, true, JSON.stringify(report[0]));
  assert.ok(actors.every(({ position }) => Math.max(Math.abs(position.x - 5), Math.abs(position.y - 4)) > 1), JSON.stringify(actors.map(({ position }) => position)));
});

test.each([["fire", "water"], ["earth", "wind"], ["growth", "decay"], ["corrode", "fortify"], ["light", "dark"]])(
  "a room made to favour %s is not then paid to favour %s", (kind, opposite) => {
    const { actors, report } = seat({ conditions: [{ room: "R1", kind, by: 1 }, { room: "exit", kind: opposite, by: 1 }] });
    assert.deepEqual(report.map(({ applied }) => applied), [true, false]);
    assert.match(report[1].note, new RegExp(`already made to favour ${kind}`));
    assert.ok(actors.every((actor) => affinityOf(actor).kind === kind));
  });

test("a role this layout has no room for is reported; a room id it lacks is refused", () => {
  const { actors, report } = seat({ conditions: [{ room: "between", kind: "fire", by: 1 }] });
  assert.equal(actors.length, 0);
  assert.equal(report[0].applied, false);
  assert.match(report[0].note, /no "between" room/);
  const [row] = configurator.finishFieldConditions({ conditions: [], report, layout: openRoom(5, 5), actors: [] });
  assert.equal(row.holds, false);
  assert.match(configurator.describeFieldCondition(row), /room between favouring fire by 1 does not hold: this level has no/);
  assert.throws(() => seat({ conditions: [{ room: "R9", kind: "fire", by: 1 }] }), /no room "R9"/);
});

test("a condition the share cannot pay for adds nothing, and the next is still tried", () => {
  const { actors, report } = seat({ conditions: [{ room: "R1", kind: "fire", by: 9 }, { room: "R1", kind: "fire", by: 1 }],
    affordable: (added) => added.every((actor) => affinityOf(actor).intensity < 9) });
  assert.deepEqual(report.map(({ applied }) => applied), [false, true]);
  assert.match(report[0].note, /hazard share cannot pay \d+ tokens/);
  assert.deepEqual(actors.map(({ id }) => id).sort(), [...report[1].emitters].sort());
});

test("by has a top, so a quote is always a whole number of tokens", () => {
  assert.equal(configurator.parseFieldConditionSpec("room=exit;kind=fire;by=1000").by, 1000);
  assert.throws(() => configurator.parseFieldConditionSpec("room=exit;kind=fire;by=1000000000"), /by must be a whole number from 1 to 1000/);
});

// ## TODO: Test Permutations
// - two pickups whose cages overlap, and a pickup in a doorway that gets no cage
// - an interior divider in the room
