/**
 * #1069 — pricing a built level again (`agon run` overrides) reads each actor's temperament and
 * category from beside the roster, where a built level keeps them.
 */
const assert = require("node:assert/strict");

const P = "../../../packages/runtime/src/personas/";
const CLOCK = () => "2026-12-24T00:00:00.000Z";
const vital = (max) => ({ current: max, max, regen: 0 });

async function reprice(initialState, more = {}) {
  const { createAllocatorPersona } = await import(`${P}allocator/persona.js`);
  const { createConfiguratorPersona } = await import(`${P}configurator/persona.js`);
  const { normalizeMotivations } = createConfiguratorPersona({ clock: CLOCK });
  return createAllocatorPersona({ clock: CLOCK }).priceLevelOverrides({ simConfig: { layout: { data: { budgetScaffold: true } } }, initialState, normalizeMotivations, ...more }).receipt;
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

// #1078: the build puts furniture and cage walls in for free; pricing the level again must not bill them.
const wall = (id, durability = 80) => ({ id, alignment: "dungeon", vitals: { durability: vital(durability) }, motivations: [], affinities: [] });
const walled = (actors, built) => [
  { ...LEVEL, actors: [...LEVEL.actors, ...actors], presentation: { ...LEVEL.presentation, ...Object.fromEntries(actors.map(({ id }) => [id, { category: "barrier" }])) } },
  { builtPresentation: { ...LEVEL.presentation, ...built } },
];
const spentOn = ({ lineItems }, id) => lineItems.filter(({ subjectRef }) => subjectRef.id === id).reduce((sum, line) => sum + line.totalCost, 0);

test("a wall the build gave for free stays free, one it charged and one the override adds are charged", async () => {
  const receipt = await reprice(...walled(["free", "paid", "added"].map((id) => wall(id)),
    { free: { category: "barrier" }, paid: { category: "barrier", tokenCost: 85 } }));
  assert.deepEqual(["free", "paid", "added"].map((id) => spentOn(receipt, id)), [0, 85, 85]);
});

test("a free wall an override strengthens is still free: only walls it adds are charged", async () => {
  const receipt = await reprice(...walled([wall("free", 500)], { free: { category: "barrier" } }));
  assert.equal(spentOn(receipt, "free"), 0);
});

test("an actor the override turned into a wall is charged as one", async () => {
  const { lineItems } = await reprice({ ...LEVEL, presentation: { ...LEVEL.presentation, trap: { category: "barrier" } } }, { builtPresentation: LEVEL.presentation });
  assert.ok(lineItems.some(({ subjectRef }) => subjectRef.id === "trap"));
});

// ## TODO: Test Permutations
// - a temperament of 0 beside the roster charges nothing
// - an actor added by --actor, with no temperament entry
