/**
 * #1097: the ambush tactic works in play. The other ambush scenarios never have a delver enter the loot
 * room; in `ambush-sprung` one goes for the loot. If the level generator changes this layout, move the
 * scenario's first `reach:` goal to a free cell inside the loot room.
 */
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "vitest";

import { loadScenarios, runScenario } from "../../scripts/testing/simulation-lib.mjs";

test("hidden guards strike the delver that comes for the loot, and leave the loot alone", async () => {
  const scenario = loadScenarios("core").find(({ id }) => id === "ambush-sprung");
  const { outRoot } = await runScenario(scenario, { keep: true });
  try {
    const initialState = JSON.parse(readFileSync(join(outRoot, "create/initial-state.json"), "utf8"));
    assert.deepEqual(initialState.baits, { "guard-1": ["loot"], "guard-2": ["loot"] });
    const accepted = JSON.parse(readFileSync(join(outRoot, "run/tick-frames.json"), "utf8"))
      .filter((frame) => frame.phaseDetail === "apply").flatMap((frame) => frame.acceptedActions ?? []);
    for (const guard of ["guard-1", "guard-2"]) {
      const own = accepted.filter((action) => action.actorId === guard);
      assert.ok(own.some((action) => action.kind === "cast_affinity" && action.params.targetId === "ex-1"), `${guard} strikes`);
      assert.ok(!own.some((action) => action.kind === "take" && action.params.targetId === "loot"), `${guard} leaves the loot`);
    }
  } finally {
    rmSync(outRoot, { recursive: true, force: true });
  }
}, 60_000);
