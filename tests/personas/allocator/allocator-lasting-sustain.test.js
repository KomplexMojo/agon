/**
 * #650 M1 — characterization, no price edit: what the Allocator charges for the seed-9 "walk-kill"
 * kit, and what that buys in core. Two lasting emits whose upkeep is covered by mana regen stay on
 * every turn, for as long as the level lasts, at no further cost. The perturbation is the point:
 * one regen below the emits' combined upkeep and they do not stay on.
 *
 * Kit (playtest generate-random seed 9, commit 68b1225): dark:emit:3:3, wind:emit:4:3,
 * fire:draw:5:4, mana 60 with regen 34.
 */
const assert = require("node:assert/strict");

const P = "../../../packages/runtime/src/personas/";
const CORE = "../../../packages/core-ts/src/";
const CLOCK = () => "2026-11-08T00:00:00.000Z";

const KIT = Object.freeze([
  { kind: "dark", expression: "emit", stacks: 3, intensity: 3 },
  { kind: "wind", expression: "emit", stacks: 4, intensity: 3 },
  { kind: "fire", expression: "draw", stacks: 5, intensity: 4 },
]);

async function makeAllocator() {
  const { createAllocatorPersona } = await import(`${P}allocator/persona.js`);
  const { createConfiguratorPersona } = await import(`${P}configurator/persona.js`);
  const configurator = createConfiguratorPersona({ clock: CLOCK });
  return createAllocatorPersona({ clock: CLOCK, normalizeMotivations: configurator.normalizeMotivations });
}

/** The cast prices the runtime hands core; a lasting slot pays twice the matching cast (#901). */
async function castPrices() {
  const { createConfiguratorPersona } = await import(`${P}configurator/persona.js`);
  return { castManaBase: createConfiguratorPersona({ clock: CLOCK }).resolveActorTurnCosts({ movementStamina: {} }).castManaBase };
}

/** What each kit slot pays a turn, as core charges it. */
async function kitUpkeep() {
  const { affinityUpkeepMana } = await import(`${CORE}rules/actor-upkeep.ts`);
  const prices = await castPrices();
  return KIT.map((pair) => affinityUpkeepMana(prices, pair));
}

/** Run `ticks` turns of a lone actor wearing the kit; count the turns each slot was lit. */
async function litTurns({ manaRegen, ticks = 20 }) {
  const { createActorRegistry } = await import(`${CORE}state/actor-registry.ts`);
  const { createActorTurn } = await import(`${CORE}rules/actor-turn.ts`);
  const { litActorAffinities } = await import(`${CORE}rules/actor-upkeep.ts`);
  const prices = await castPrices();
  const upkeep = await kitUpkeep();
  // The pool covers one turn of all three slots with a little to spare (the kit's 60 against 29 + 23).
  const pool = upkeep.reduce((sum, cost) => sum + cost, 0) + 8;
  const registry = createActorRegistry({ dimensions: { width: 3, height: 3 }, terrain: Array(9).fill("floor"), actors: [{
    id: "hero", alignment: "external", lifecycle: "alive", position: { x: 1, y: 1 }, defeatVital: "health",
    vitals: { health: { current: 10, max: 10, regen: 0 }, mana: { current: pool, max: pool, regen: manaRegen(upkeep[0] + upkeep[1]) } },
    capabilities: { canMove: true, canCast: true, canEquip: true, canTake: false, canExit: false, blocksMovement: false, blocksSight: false },
    motivations: ["user_controlled"], affinities: KIT.map((pair) => ({ ...pair })), holdings: [],
    activeAffinityKey: "dark:emit", affinitySlots: 3, equippedAffinityKeys: ["dark:emit", "wind:emit", "fire:draw"],
  }] });
  const lit = { "dark:emit": 0, "wind:emit": 0, "fire:draw": 0 };
  for (let tick = 0; tick < ticks; tick += 1) {
    const turn = createActorTurn(registry, tick, { castManaBase: prices.castManaBase, movementStamina: { hero: 1 } });
    turn.apply({ actorId: "hero", tick, kind: "wait" });
    turn.closeActions();
    turn.resolveFields();
    turn.regenerate();
    turn.resolveExits();
    for (const pair of litActorAffinities(registry.getActor("hero"))) lit[`${pair.kind}:${pair.expression}`] += 1;
  }
  return lit;
}

test("the kit's quote: mana regen is 3 a point, and the k-th lasting slot costs k times", async () => {
  const allocator = await makeAllocator();
  const quote = allocator.pricing.quoteActor({
    vitals: { health: { max: 10, regen: 1 }, mana: { max: 60, regen: 34 }, stamina: { max: 10, regen: 1 }, durability: { max: 10, regen: 1 } },
    affinities: KIT, motivations: ["user_controlled"],
  });
  const byLabel = Object.fromEntries(quote.detail.lineItems.map((item) => [item.label, item.spendTokens]));
  assert.equal(byLabel["mana regen"], 34 * 3, "mana regen is 3 tokens a point (#834)");
  // #650: cheapest lasting slot first at 1x, then 2x, then 3x its own price (143, 157, 245 alone).
  assert.equal(byLabel["dark+3+emit"], 143);
  assert.equal(byLabel["wind+4+emit"], 157 * 2);
  assert.equal(byLabel["fire+5+draw"], 245 * 3);
  assert.equal(quote.cost, 1410);
});

test("upkeep is twice the matching cast a turn: 2 × base × intensity² × range(range + 1)/2 (#901)", async () => {
  // Plain kinds cast at base 2, so dark r3 i3 = 4 × 9 × 6 and wind r4 i3 = 4 × 9 × 10; fire pull r5 i4 = 4 × 16 × 15.
  assert.deepEqual(await kitUpkeep(), [216, 360, 960]);
});

test("regen covering both emits (plus 5) keeps them on; the draw cycles", async () => {
  const lit = await litTurns({ manaRegen: (emits) => emits + 5 });
  assert.equal(lit["dark:emit"], 20, "dark emit lit every turn");
  assert.equal(lit["wind:emit"], 20, "wind emit lit every turn");
  assert.ok(lit["fire:draw"] < 20, "the draw cannot also be sustained");
});

test("perturbation: one regen below the emits' combined upkeep and they no longer stay on", async () => {
  const lit = await litTurns({ manaRegen: (emits) => emits - 1 });
  assert.ok(lit["dark:emit"] + lit["wind:emit"] < 40, `emits lit ${lit["dark:emit"]} + ${lit["wind:emit"]} of 40 turns`);
});

// ## TODO: Test Permutations
