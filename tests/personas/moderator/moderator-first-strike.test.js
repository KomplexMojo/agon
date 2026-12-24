/**
 * #1129: who resolves first among actors doing the same kind of thing in one turn. An ambush, then
 * the higher stamina, then a seeded coin; never the actor's id or its place in the list.
 */
const assert = require("node:assert/strict");

let moderator;
let intention;
beforeAll(async () => {
  moderator = await import("../../../packages/runtime/src/personas/moderator/persona.js");
  const { buildActorIntention } = await import("../../../packages/runtime/src/contracts/actor-intention.js");
  intention = (actorId, targetId, intentClass = 500) =>
    buildActorIntention({ actorId, intentClass, intentTag: "in_range_combat", targetId, tick: 1 });
});

const permutations = (items) => (items.length < 2 ? [items]
  : items.flatMap((item, i) => permutations(items.filter((_, j) => j !== i)).map((rest) => [item, ...rest])));
const duel = () => [intention("a", "b"), intention("b", "a")];
const order = (input) => moderator.orderActorsForResolution({ seed: 7, tick: 1, ...input });

test("a caster its target could not see goes first, whatever the stamina", () => {
  const facts = { a: { stamina: 50, seenByTarget: true }, b: { stamina: 1, seenByTarget: false } };
  assert.deepEqual(order({ actorIds: ["a", "b"], intentions: duel(), facts }), ["b", "a"]);
});

test("casting at something that takes no turn is not an ambush", () => {
  const facts = { a: { stamina: 9, seenByTarget: true }, b: { stamina: 1, seenByTarget: false } };
  const intentions = [intention("a", "b"), intention("b", "barrier")];
  assert.deepEqual(order({ actorIds: ["a", "b", "barrier"], intentions, facts }), ["a", "b", "barrier"]);
});

test("two ambushers fall through to stamina", () => {
  const facts = { a: { stamina: 3, seenByTarget: false }, b: { stamina: 4, seenByTarget: false } };
  assert.deepEqual(order({ actorIds: ["a", "b"], intentions: duel(), facts }), ["b", "a"]);
});

test("the higher stamina goes first, and an actor without the vital has none", () => {
  const facts = { a: { stamina: 5 }, b: { stamina: 6 }, c: {} };
  const intentions = [...duel(), intention("c", "a")];
  assert.deepEqual(order({ actorIds: ["a", "b", "c"], intentions, facts }), ["b", "a", "c"]);
});

test("neither an ambush nor stamina lifts an actor over a higher class", () => {
  const facts = { a: { stamina: 99, seenByTarget: false }, b: { stamina: 0, seenByTarget: true } };
  assert.deepEqual(order({ actorIds: ["a", "b"], intentions: [intention("a", "b", 400), intention("b", "a", 500)], facts }), ["b", "a"]);
});

test("the coin is fair: over many turns and seeds neither name is favoured, in any place", () => {
  const ids = ["aaa", "mmm", "zzz"];
  const intentions = ids.map((id) => intention(id));
  const first = { aaa: 0, mmm: 0, zzz: 0 };
  const last = { aaa: 0, mmm: 0, zzz: 0 };
  for (let seed = 0; seed < 60; seed += 1) for (let tick = 1; tick <= 50; tick += 1) {
    const result = order({ actorIds: ids, intentions, seed, tick });
    first[result[0]] += 1;
    last[result[2]] += 1;
  }
  for (const count of [...Object.values(first), ...Object.values(last)]) assert.ok(count > 850 && count < 1150, `${count} of 3000`);
});

test("the coin changes with the turn and with the seed", () => {
  const intentions = duel();
  const over = (inputs) => new Set(inputs.map((input) => order({ actorIds: ["a", "b"], intentions, ...input }).join()));
  assert.equal(over(Array.from({ length: 20 }, (_, tick) => ({ tick }))).size, 2);
  assert.equal(over(Array.from({ length: 20 }, (_, seed) => ({ seed }))).size, 2);
});

test("any number of tied actors come back once each, in one order for every listing of them", () => {
  const ids = ["e", "b", "d", "a", "c"];
  const intentions = ids.map((id) => intention(id));
  const facts = { a: { stamina: 2 }, b: { stamina: 2 }, c: { stamina: 2 }, d: { stamina: 9 }, e: { stamina: 2 } };
  const expected = order({ actorIds: ids, intentions, facts });
  assert.equal(expected[0], "d");
  assert.deepEqual([...expected].sort(), [...ids].sort());
  for (const actorIds of permutations(ids)) {
    assert.deepEqual(order({ actorIds, intentions: actorIds.map((id) => intention(id)), facts }), expected);
  }
});

test("the diagnostic view gives the order and what decided it", () => {
  const facts = { a: { stamina: 5, seenByTarget: true }, b: { stamina: 1, seenByTarget: false } };
  const rows = moderator.describeActorOrdering({ actorIds: ["a", "b", "c"], intentions: duel(), facts, seed: 7, tick: 1 });
  assert.deepEqual(rows.map(({ coin, ...row }) => row), [
    { actorId: "b", position: 0, intentClass: 500, intentTag: "in_range_combat", ambush: true, stamina: 1 },
    { actorId: "a", position: 1, intentClass: 500, intentTag: "in_range_combat", ambush: false, stamina: 5 },
    { actorId: "c", position: 2, intentClass: 0, intentTag: "unreported", ambush: false, stamina: 0 },
  ]);
});

test("the proposing order still breaks ties on id (#164)", () => {
  assert.deepEqual(moderator.orderActorsForDecision({ actorIds: ["c", "a", "b"],
    previousIntentions: ["c", "a", "b"].map((id) => intention(id)) }), ["a", "b", "c"]);
});

// ## TODO: Test Permutations
// - an ambusher among four tied casters
// - a seed that is negative or larger than 32 bits
