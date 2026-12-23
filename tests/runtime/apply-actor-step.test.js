// #1025: one step on a level nobody is playing, judged and charged by core.
import assert from "node:assert/strict";
import { test } from "vitest";
import { applyActorStep } from "../../packages/runtime/src/runner/core-facade.js";
import { buildUnifiedLevel, viableVitals } from "../fixtures/ui-ascii/unified-level.mjs";

const actor = (category, id, position, extra = {}) => ({ category, id, position, vitals: viableVitals(), motivations: [], ...extra });
const level = () => buildUnifiedLevel({ id: "step_room", tiles: ["#######", "S.....#", "#.....E", "#######"], actors: [
  actor("delver", "mover", { x: 2, y: 1 }, { motivations: ["user_controlled"] }),
  actor("warden", "guard", { x: 3, y: 1 }, { motivations: ["stationary"] }),
  actor("barrier", "block", { x: 3, y: 2 }),
] });

test("a step is refused with core's reason and changes nothing it was given", () => {
  const { simConfig, initialState } = level();
  const before = JSON.stringify(initialState);
  const step = (x, y) => applyActorStep({ simConfig, initialState, actorId: "mover", target: { x, y } });
  for (const [x, y, reason] of [[3, 1, "ActorCollision"], [3, 2, "ActorCollision"], [2, 0, "BlockedByWall"], [4, 1, "NotAdjacent"]]) {
    const refused = step(x, y);
    assert.deepEqual([refused.accepted, refused.reason, refused.position], [false, reason, { x: 2, y: 1 }], `${x},${y}`);
  }
  const taken = step(2, 2);
  assert.deepEqual([taken.accepted, taken.position], [true, { x: 2, y: 2 }]);
  assert.equal("reason" in taken, false);
  assert.equal(JSON.stringify(initialState), before);
});

test("the actor first regains a tick's stamina, up to its max, then pays for the step", () => {
  const { simConfig, initialState } = level();
  const mover = initialState.actors.find((entry) => entry.id === "mover");
  const cardinal = simConfig.actionCosts.movementStamina.mover;
  const staminaAfter = (stamina, target) => {
    mover.vitals.stamina = stamina;
    return applyActorStep({ simConfig, initialState, actorId: "mover", target });
  };
  const paid = staminaAfter({ current: 0, max: 20, regen: 8 }, { x: 2, y: 2 });
  assert.deepEqual([paid.accepted, paid.cost, paid.stamina], [true, cardinal, 8 - cardinal]);
  assert.equal(staminaAfter({ current: 20, max: 20, regen: 8 }, { x: 2, y: 2 }).stamina, 20 - cardinal);
  const diagonal = staminaAfter({ current: 0, max: 20, regen: cardinal }, { x: 1, y: 2 });
  assert.deepEqual([diagonal.accepted, diagonal.reason, diagonal.stamina], [false, "InsufficientStamina", cardinal]);
  assert.ok(diagonal.cost > cardinal);
});

// ## TODO: Test Permutations
// - a soaked actor pays more for the step
