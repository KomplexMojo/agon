// #956: what the catalogue quotes for a themed tactic is what the build's receipt charges.
import assert from "node:assert/strict";
import { test } from "vitest";

import { createInProcessAuthorHost } from "../../packages/adapters-cli/src/adapters/harness/index.js";
import { createSolverAdapter } from "../../packages/adapters-cli/src/cli/commands/shared.mjs";
import { createRecipeCatalogue } from "../../packages/runtime/src/commands/recipe-catalogue.js";
import { PLAN_TACTIC_IDS } from "../../packages/runtime/src/personas/director/persona.js";

test("the quoted price of a themed tactic is the built one, and its spec builds as listed", async () => {
  const catalogue = createRecipeCatalogue();
  const rows = catalogue.list({ kind: "tactic" });
  // #1188: every tactic `agon create` accepts is listed, so the next one cannot be missed.
  assert.deepEqual(rows.map((row) => row.name).sort(), [...PLAN_TACTIC_IDS].sort());
  assert.deepEqual(rows.map((row) => row.name), ["ambush", "retinue", "minefield", "shrine", "torch", "boss_room", "maze"]);
  assert.deepEqual(Object.keys(rows[4].cost), ["light"]);
  assert.ok(rows[4].cost.light > 0);
  assert.match(rows[5].note, /adds floor/, "a boss room's floor is priced with the level (#983)");
  assert.ok(Object.values(rows[0].cost).every((cost) => cost === 0));
  assert.ok(!("fire" in rows[3].cost), "a shrine cannot be of a kind that restores nothing");
  let built;
  const author = createInProcessAuthorHost({ seed: 5, adapter: await createSolverAdapter({}), onBuilt: (result) => { built = result; } });
  for (const [name, kind] of [["retinue", "water"], ["minefield", "water"], ["shrine", "growth"], ["torch", "light"]]) {
    const recipe = catalogue.show(name, { kind });
    const outcome = await author({ room: ["size=large;count=3"], warden: [`count=1;id=boss;affinity=${kind};motivation=defending`],
      tactics: [recipe.spec], budgetTokens: 50000 }, { dryRun: false, runId: "t956", createdAt: "2026-12-21T00:00:00.000Z" });
    assert.equal(outcome.ok, true, String(outcome.errors));
    const row = built.tacticReport[0];
    const ids = new Set((row.minions ?? row.hazards).map((entry) => entry.id));
    assert.equal(ids.size, recipe.count);
    const charged = outcome.budgetReceipt.lineItems.filter((line) => ids.has(line.subjectRef?.id)).reduce((sum, line) => sum + line.totalCost, 0);
    assert.equal(charged, recipe.cost[kind], name);
  }
  assert.throws(() => catalogue.show("shrine", { kind: "fire" }), /cannot be of kind/);
});

// ## TODO: Test Permutations
