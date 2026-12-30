/**
 * #1185: a trap whose emit or draw costs more a turn than its mana pool holds goes off on the first
 * turn and never comes back (core recovers it only when full mana can pay). The Configurator says
 * so; the trap is kept as written.
 */
import assert from "node:assert/strict";
import { createConfiguratorPersona } from "../../../packages/runtime/src/personas/configurator/persona.js";

const { reportUnpayableUpkeep } = createConfiguratorPersona({ clock: () => "2026-12-30T00:00:00.000Z" }).authorCandidates;

const trap = (manaMax, affinities) => ({
  id: "hazard_1",
  affinities,
  vitals: { mana: { current: manaMax, max: manaMax, regen: 5 } },
});

test("an emit dearer a turn than the pool is reported with its upkeep and the pool", () => {
  assert.deepEqual(reportUnpayableUpkeep(trap(40, [{ kind: "fire", expression: "emit", stacks: 2, intensity: 2 }])),
    [{ actorId: "hazard_1", affinity: "fire:emit", range: 2, intensity: 2, upkeep: 48, manaMax: 40 }]);
});

test("an upkeep the pool holds, equal included, is not reported", () => {
  assert.deepEqual(reportUnpayableUpkeep(trap(48, [{ kind: "fire", expression: "emit", stacks: 2, intensity: 2 }])), []);
});

test("a trap with no mana pool is reported: it never lights", () => {
  const [row] = reportUnpayableUpkeep(trap(0, [{ kind: "water", expression: "emit", stacks: 1 }]));
  assert.equal(row.manaMax, 0);
  assert.ok(row.upkeep > 0, JSON.stringify(row));
});

test("a draw pays upkeep and is reported; a push or pull is a cast, not an upkeep", () => {
  const report = reportUnpayableUpkeep(trap(1, [
    { kind: "dark", expression: "draw", stacks: 3, intensity: 2 },
    { kind: "fire", expression: "push", stacks: 4, intensity: 2 },
  ]));
  assert.deepEqual(report.map((row) => row.affinity), ["dark:draw"]);
});

test("an actor with no affinities or no mana vital reports nothing", () => {
  assert.deepEqual(reportUnpayableUpkeep(trap(10, [])), []);
  assert.deepEqual(reportUnpayableUpkeep({ id: "x", affinities: [{ kind: "fire", expression: "emit", stacks: 1 }] }), []);
});

// ## TODO: Test Permutations
// - a kind written in upper case is priced as the lower-case kind
// - stacks above the last tier are priced by the range curve core uses
