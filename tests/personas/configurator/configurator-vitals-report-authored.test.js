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

// ## TODO: Test Permutations
