/**
 * #1069 — pricing a built level again (`agon run` overrides) reads each actor's temperament and
 * category from beside the roster, where a built level keeps them.
 */
const assert = require("node:assert/strict");

const P = "../../../packages/runtime/src/personas/";
const CLOCK = () => "2026-12-24T00:00:00.000Z";
const vital = (max) => ({ current: max, max, regen: 0 });

async function reprice(initialState) {
  const { createAllocatorPersona } = await import(`${P}allocator/persona.js`);
  const { createConfiguratorPersona } = await import(`${P}configurator/persona.js`);
  const { normalizeMotivations } = createConfiguratorPersona({ clock: CLOCK });
  return createAllocatorPersona({ clock: CLOCK }).priceLevelOverrides({ simConfig: { layout: { data: { budgetScaffold: true } } }, initialState, normalizeMotivations }).receipt;
}

const LEVEL = {
  actors: [
    { id: "hero", alignment: "external", vitals: { health: vital(10) }, motivations: [], affinities: [] },
    { id: "trap", alignment: "dungeon", vitals: { durability: vital(4) }, motivations: [], affinities: [{ kind: "fire", expression: "emit", stacks: 1 }] },
    { id: "loot", alignment: "dungeon", vitals: { durability: vital(1) }, motivations: [], affinities: [] },
  ],
  presentation: { hero: { category: "delver" }, trap: { category: "hazard" }, loot: { category: "resource" } },
  temperaments: { hero: 3 },
};

test("temperament beside the roster is charged, once, to the actor that has it", async () => {
  const lines = (await reprice(LEVEL)).lineItems.filter(({ id }) => id === "actor_temperament");
  assert.deepEqual(lines.map(({ subjectRef, quantity, totalCost }) => [subjectRef.id, quantity, totalCost]), [["hero", 3, 45]]);
});

test("each actor is charged to its own category's share", async () => {
  const { lineItems } = await reprice(LEVEL);
  const shares = Object.fromEntries(lineItems.map(({ subjectRef, category }) => [subjectRef.id, category]));
  assert.deepEqual(shares, { hero: "delvers", trap: "hazards", loot: "resources" });
});

test("a hand-written level with neither map is priced from the records alone", async () => {
  const { lineItems } = await reprice({ actors: LEVEL.actors });
  assert.ok(lineItems.some(({ subjectRef }) => subjectRef.id === "hero"));
  assert.ok(!lineItems.some(({ id }) => id === "actor_temperament"));
});

// ## TODO: Test Permutations
// - a temperament of 0 beside the roster charges nothing
// - an actor added by --actor, with no temperament entry
