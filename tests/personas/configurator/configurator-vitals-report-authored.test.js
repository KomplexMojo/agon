// #939: vitalsReport lists only values the author wrote, never one an earlier floor derived.
const assert = require("node:assert/strict");

async function floors(actor) {
  const { createConfiguratorPersona } = await import("../../../packages/runtime/src/personas/configurator/persona.js");
  return createConfiguratorPersona({ clock: () => "2026-12-21T00:00:00.000Z" })
    .authorCandidates.applyAuthoredActorVitalFloors(actor);
}

test("an actor with no authored vitals reports nothing", async () => {
  const actor = {
    id: "d1", archetype: "delver", motivations: ["attacking", "exploring"],
    affinities: [{ kind: "fire", expression: "push", stacks: 1 }],
  };
  assert.deepEqual(await floors(actor), []);
});

test("an authored value that gets raised is still reported", async () => {
  const actor = { id: "d1", archetype: "delver", motivations: [], vitals: { mana: { current: 2, max: 2, regen: 0 } } };
  const findings = await floors(actor);
  assert.ok(findings.some((f) => f.vital === "mana" && f.field === "max" && f.set === 2));
});

test("an authored regen of 0 that a floor raises is reported (#1018)", async () => {
  const vital = (max, regen) => ({ current: max, max, regen });
  const actor = {
    id: "d1", archetype: "delver", motivations: ["stationary"], affinities: [{ kind: "fire", expression: "push", stacks: 1 }],
    // Health, mana and durability were written; stamina was not, so it stands at the default.
    vitals: { health: vital(20, 0), mana: vital(30, 0), durability: vital(12, 0), stamina: vital(0, 0) },
  };
  const findings = await floors(actor);
  assert.deepEqual(findings.map(({ vital: key, field, set, built }) => [key, field, set, built]).sort(),
    [["durability", "regen", 0, 1], ["health", "regen", 0, 1], ["mana", "regen", 0, 1]]);
  assert.equal(actor.vitals.health.regen, 1, "it is still raised");
});

test("a value two floors raise gives one row, from what was written to what was built (#1018)", async () => {
  const actor = { id: "d1", archetype: "delver", motivations: ["attacking"], affinities: [{ kind: "fire", expression: "push", stacks: 1 }],
    vitals: { mana: { current: 0, max: 0, regen: 3 } } };
  const rows = (await floors(actor)).filter((row) => row.vital === "mana");
  assert.deepEqual(rows, [{ actorId: "d1", vital: "mana", field: "max", set: 0, built: 10, floor: "viability" }]);
});

test("a barrier the build makes is raised without a report: nobody wrote it (#1018)", async () => {
  const barrier = { id: "barrier_1_1", category: "hazard", vitals: { durability: { current: 80, max: 80, regen: 0 } } };
  assert.deepEqual(await floors(barrier), []);
});

// ## TODO: Test Permutations
