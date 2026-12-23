import assert from "node:assert/strict";
import { AFFINITY_TABLE } from "../../../packages/core-ts/src/state/affinity-table.ts";
import { projectActorFieldsFromSnapshot } from "../../../packages/core-ts/src/rules/actor-fields.ts";
import { createActorRegistry } from "../../../packages/core-ts/src/state/actor-registry.ts";
import { createConfiguratorPersona } from "../../../packages/runtime/src/personas/configurator/persona.js";
import { createAllocatorPersona } from "../../../packages/runtime/src/personas/allocator/persona.js";
import { UNUSED_CLOCK } from "../../../packages/runtime/src/personas/_shared/require-clock.js";

/**
 * #302 — the inverse affinity question: the cheapest emitters that make every cell of a region favour a
 * kind by at least k. Core says what each emitter reaches and what survives; the Allocator says what each costs.
 */

const configurator = createConfiguratorPersona({ clock: UNUSED_CLOCK });
const allocator = createAllocatorPersona({ clock: UNUSED_CLOCK, normalizeMotivations: configurator.normalizeMotivations });
const KINDS = AFFINITY_TABLE.map(({ kind }) => kind);
const OPPOSITE = { fire: "water", water: "fire", earth: "wind", wind: "earth", growth: "decay", decay: "growth",
  corrode: "fortify", fortify: "corrode", light: "dark", dark: "light" };
const quote = (hazard) => allocator.pricing.quoteActor({ type: "warden", vitals: hazard.vitals, affinities: hazard.affinityStacks,
  affinitySlots: 1, motivations: [] }).cost;

function level(rows, actors = []) {
  const terrain = rows.flatMap((row) => [...row].map((glyph) => (glyph === "#" ? "wall" : "floor")));
  return { layout: { width: rows[0].length, height: rows.length, terrain }, actors };
}
const emitter = (id, { x, y }, kind, range, intensity) => ({ id, position: { x, y }, alignment: "dungeon", lifecycle: "alive",
  defeatVital: "durability", vitals: { durability: { current: 9, max: 9, regen: 0 }, mana: { current: 999, max: 999, regen: 999 } },
  capabilities: { canMove: false, canCast: true, canEquip: false, canTake: false, canExit: false, blocksMovement: false, blocksSight: false },
  motivations: [], affinities: [{ kind, expression: "emit", stacks: range, intensity }], activeAffinityKey: `${kind}:emit`, holdings: [] });
const floorOf = ({ layout }) => layout.terrain.flatMap((tile, index) => (tile === "wall" ? [] : [{ x: index % layout.width, y: Math.floor(index / layout.width) }]));
const plan = (room, condition) => configurator.planFieldCondition({ ...room, condition, quote });

/** What core leaves of `kind` on a cell once the plan's emitters stand. */
function survives(room, emitters, kind) {
  const actors = [...room.actors, ...emitters.map((entry, index) => emitter(`new_${index}`, entry, entry.kind, entry.range, entry.intensity))];
  const { fields } = projectActorFieldsFromSnapshot(createActorRegistry({ dimensions: { width: room.layout.width, height: room.layout.height },
    terrain: room.layout.terrain, actors }).snapshot());
  return ({ x, y }) => Math.max(0, ...fields.filter((field) => field.kind === kind && field.expression === "emit"
    && field.position.x === x && field.position.y === y).map((field) => field.intensity));
}

test.each(KINDS)("a room favours %s by k on every cell, by core's own fields, against its opposite too", (kind) => {
  const room = level(["######", "#....#", "#.##.#", "#....#", "######"], [emitter("foe", { x: 1, y: 1 }, OPPOSITE[kind], 2, 1)]);
  const cells = floorOf(room);
  const result = plan(room, { kind, by: 2, cells });
  assert.equal(result.status, "planned");
  const left = survives(room, result.emitters, kind);
  for (const cell of cells) assert.ok(left(cell) >= 2, `${kind} at ${cell.x},${cell.y}: ${left(cell)}`);
  assert.equal(result.tokens, result.emitters.reduce((sum, entry) => sum + entry.tokens, 0));
  assert.ok(result.emitters.every((entry) => !(entry.x === 1 && entry.y === 1)), "nothing is seated on the hazard already there");
});

test("a condition that already holds needs nothing", () => {
  const room = level(["#####", "#...#", "#####"], [emitter("lamp", { x: 2, y: 1 }, "light", 2, 2)]);
  assert.deepEqual(plan(room, { kind: "light", by: 2, cells: floorOf(room) }), { status: "met", emitters: [], tokens: 0, exact: true });
});

test("a cell nothing can reach is named, not silently skipped", () => {
  // The only floor there is taken, and walls hide it from the rest.
  const room = level(["#####", "#.#.#", "#####"], [emitter("foe", { x: 1, y: 1 }, "dark", 1, 1)]);
  const result = plan(room, { kind: "light", by: 1, cells: [{ x: 1, y: 1 }] });
  assert.equal(result.status, "impossible");
  assert.deepEqual(result.unreachable, [{ x: 1, y: 1 }]);
});

test("the plan is the cheapest there is on small rooms, checked by trying every set", () => {
  for (const rows of [["#####", "#...#", "#.#.#", "#####"], ["######", "#....#", "######"], ["####", "#..#", "#..#", "#.##", "####"]]) {
    for (const by of [1, 2]) {
      const room = level(rows);
      const cells = floorOf(room);
      const { options, needed } = configurator.fieldConditionOptions({ ...room, condition: { kind: "fire", by, cells }, quote });
      let best = Infinity;
      const walk = (index, covered, tokens, used) => {
        if (tokens >= best) return;
        if (covered.size === needed.length) { best = tokens; return; }
        if (index === options.length) return;
        const option = options[index];
        const at = `${option.x},${option.y}`;
        if (!used.has(at)) walk(index + 1, new Set([...covered, ...option.covers]), tokens + option.tokens, new Set([...used, at]));
        walk(index + 1, covered, tokens, used);
      };
      walk(0, new Set(), 0, new Set());
      const result = plan(room, { kind: "fire", by, cells });
      assert.equal(result.tokens, best);
      assert.equal(result.exact, true);
    }
  }
});

test("the same question gets the same answer, stopped early it still holds, and bad input is refused", () => {
  const room = level(["#######", "#.....#", "#..#..#", "#.....#", "#######"]);
  const condition = { kind: "decay", by: 1, cells: floorOf(room) };
  assert.deepEqual(plan(room, condition), plan(room, condition));
  const early = configurator.planFieldCondition({ ...room, condition, quote, maxSteps: 1 });
  assert.equal(early.status, "planned");
  assert.equal(early.exact, false);
  const left = survives(room, early.emitters, "decay");
  assert.ok(condition.cells.every((cell) => left(cell) >= 1));
  assert.throws(() => plan(room, { ...condition, kind: "plasma" }), /unknown affinity kind/);
  assert.throws(() => plan(room, { ...condition, by: 0 }), /by must be a whole number of at least 1/);
});

test("only a field that will last counts for the region, and one that may come counts against it", () => {
  const strip = (actors) => { const room = level(["#####", "#...#", "#####"], actors); return plan(room, { kind: "light", by: 1, cells: floorOf(room) }); };
  const lamp = emitter("lamp", { x: 2, y: 1 }, "light", 2, 1);
  assert.equal(strip([lamp]).status, "met");
  const dying = { ...lamp, vitals: { ...lamp.vitals, mana: { current: 1, max: 1, regen: 0 } } };
  assert.equal(strip([dying]).status, "planned", "a lamp that cannot pay its upkeep goes out");
  const walking = { ...lamp, capabilities: { ...lamp.capabilities, canMove: true } };
  assert.equal(strip([walking]).status, "planned", "a lamp that walks may leave");
  const shade = emitter("shade", { x: 1, y: 1 }, "dark", 3, 2);
  const lit = strip([shade]);
  assert.ok(lit.emitters.every(({ intensity }) => intensity >= 3));
  assert.deepEqual(strip([{ ...shade, dormant: { mode: "proximity", radius: 1 } }]), lit, "a sleeping opposite is planned for");
  assert.deepEqual(strip([{ ...shade, affinityExhausted: true }]), lit, "so is one that is only out for now");
});

test("a barrier that blocks sight splits a room, and a layout may hold its grid as data", () => {
  const wall = { ...emitter("wall", { x: 3, y: 1 }, "earth", 1, 1), affinities: [], activeAffinityKey: null,
    capabilities: { canMove: false, canCast: true, canEquip: false, canTake: false, canExit: false, blocksMovement: true, blocksSight: true } };
  const room = level(["#######", "#.....#", "#######"], [wall]);
  const cells = floorOf(room).filter(({ x }) => x !== 3);
  const result = plan(room, { kind: "fire", by: 1, cells });
  assert.equal(result.emitters.length, 2);
  assert.deepEqual(plan({ ...room, layout: { data: room.layout } }, { kind: "fire", by: 1, cells }), result);
});

test("a search stopped before it found any cover says so, and never calls the condition impossible", () => {
  let stopped = 0;
  for (let seed = 0; seed < 400; seed += 1) {
    const at = (index) => ((seed * 2_654_435_761 + index * 40_503) >>> 7) % 100;
    const rows = ["#####", ...[0, 1, 2].map((y) => `#${[0, 1, 2].map((x) => (at(y * 3 + x) < 30 ? "#" : ".")).join("")}#`), "#####"];
    const room = level(rows);
    const open = floorOf(room);
    if (open.length < 3) continue;
    const foes = [0, 1].map((index) => emitter(`foe_${index}`, open[index], "water", 1 + (at(index + 20) % 2), 1 + (at(index + 30) % 3)));
    const args = { ...room, actors: foes, condition: { kind: "fire", by: 1, cells: open }, quote };
    const full = configurator.planFieldCondition(args);
    const early = configurator.planFieldCondition({ ...args, maxSteps: 0 });
    if (full.status === "planned") assert.notEqual(early.status, "impossible", rows.join("/"));
    if (early.status === "stopped") stopped += 1;
  }
  assert.ok(stopped > 0, "the cases include one where greedy finds no cover");
});

test("a level that came already priced gains nothing, and the report says so and whether it holds anyway", () => {
  const room = level(["#####", "#...#", "#####"], [emitter("lamp", { x: 2, y: 1 }, "light", 2, 1)]);
  const layout = { ...room.layout, rooms: [{ id: "R1", x: 1, y: 1, width: 3, height: 1 }] };
  const finish = (kind) => configurator.finishFieldConditions({ conditions: [{ room: "R1", kind, by: 1 }], layout, actors: room.actors })[0];
  const dark = finish("dark");
  assert.equal(dark.applied, false);
  assert.equal(dark.holds, false);
  assert.match(configurator.describeFieldCondition(dark), /room R1 favouring dark by 1 does not hold: the level came already priced/);
  assert.equal(finish("light").holds, true);
});

// ## TODO: Test Permutations
// - a region smaller than the room is served from outside it
// - an existing emitter of the same kind that is too weak is not counted
// - a draw of either kind changes nothing
