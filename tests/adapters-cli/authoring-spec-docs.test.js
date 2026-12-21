// #950/#954/#952: tool docs name the fields and ranges the engine actually accepts.
const assert = require("node:assert/strict");

const load = async () => ({
  specs: await import("../../packages/runtime/src/commands/authoring-specs.js"),
  tools: await import("../../packages/adapters-cli/src/mcp/tools/authoring.mjs"),
});

test("each spec tool doc lists every field its parser accepts", async () => {
  const { specs, tools } = await load();
  for (const name of ["room", "floorTile", "hazard", "resource", "delver", "warden"]) {
    const description = tools.authoringProperties[name].description;
    for (const field of specs.AUTHORING_SPEC_FIELDS[name]) {
      assert.ok(description.includes(field), `${name} doc misses ${field}`);
    }
  }
  assert.match(tools.authoringProperties.resource.description, /health, mana, stamina only/);
});

test("documented slot ranges match what the Configurator enforces", async () => {
  const { tools } = await load();
  const { authorActorEquipment } = await import("../../packages/runtime/src/personas/configurator/actor-authoring.js");
  for (const [role, most] of [["delver", 3], ["warden", 2]]) {
    assert.ok(tools.authoringProperties[role].description.includes(`(1-${most};`));
    authorActorEquipment({ role, index: 1, slots: most });
    assert.throws(() => authorActorEquipment({ role, index: 1, slots: most + 1 }), /slots must be/);
  }
});

// ## TODO: Test Permutations
