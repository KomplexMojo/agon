// #1173: enemies heal by their power, so a warden's written health or durability regen of 0 stands.
// Left out, it is still filled; a delver's is still raised.
import assert from "node:assert/strict";
import { createConfiguratorPersona } from "../../../packages/runtime/src/personas/configurator/persona.js";
import { composeRetinue } from "../../../packages/runtime/src/personas/configurator/retinue.js";
import { normalizeSummaryPick } from "../../../packages/runtime/src/personas/director/summary-selections.js";
import { specObjectToString } from "../../../packages/adapters-cli/src/mcp/tools/shared.mjs";

const authoring = createConfiguratorPersona({ clock: () => "2026-01-01T00:00:00.000Z" }).authorCandidates;
const pool = (max, regen) => ({ current: max, max, regen });
const actor = (category, over = {}) => ({
  id: "a", category, motivations: ["stationary"],
  vitals: { health: pool(20, 0), mana: pool(30, 0), stamina: pool(9, 0), durability: pool(12, 0), ...over },
});
const regens = ({ vitals }) => [vitals.health.regen, vitals.mana.regen, vitals.durability.regen];

test("a warden keeps a written health and durability regen of 0, and nothing is reported as raised", () => {
  const warden = actor("warden", { mana: pool(30, 2) });
  assert.deepEqual(authoring.applyAuthoredActorVitalFloors(warden), []);
  assert.deepEqual(regens(warden), [0, 2, 0]);
});

test("each vital stands alone: a strong warden can heal health and not durability", () => {
  const warden = actor("warden", { health: pool(20, 1) });
  authoring.applyAuthoredActorVitalFloors(warden);
  assert.deepEqual(regens(warden), [1, 1, 0], "mana is not healing, so its 0 is still raised");
});

test("a pool below the floor is raised without giving the warden healing", () => {
  const warden = actor("warden", { health: pool(5, 0) });
  authoring.applyAuthoredActorVitalFloors(warden);
  assert.deepEqual(warden.vitals.health, pool(10, 0));
});

test("applying the floors again changes nothing", () => {
  const warden = actor("warden");
  authoring.applyAuthoredActorVitalFloors(warden);
  const once = structuredClone(warden);
  authoring.applyAuthoredActorVitalFloors(warden);
  assert.deepEqual(warden, once);
});

test("a delver's written 0 is still raised, in the open", () => {
  const delver = actor("delver");
  const raised = authoring.applyAuthoredActorVitalFloors(delver);
  assert.deepEqual(regens(delver), [1, 1, 1]);
  assert.deepEqual(raised.map(({ vital, field }) => `${vital}.${field}`).sort(), ["durability.regen", "health.regen", "mana.regen"]);
});

test("a warden whose vitals nobody wrote still heals", () => {
  const warden = { id: "a", category: "warden", motivations: ["stationary"] };
  authoring.applyAuthoredActorVitalFloors(warden);
  assert.deepEqual(regens(warden), [1, 1, 1]);
});

test("a loaded level's warden without healing is not reported; a delver is", () => {
  const state = (category) => ({ actors: [actor(category, { mana: pool(30, 1) })], presentation: { a: { category } } });
  assert.deepEqual(authoring.reportActorViabilityFloor(state("warden")), []);
  assert.deepEqual(authoring.reportActorViabilityFloor(state("delver")).map(({ vital }) => vital), ["health", "durability"]);
});

test("a warden's minions do not heal; a delver's do", () => {
  for (const [category, regen] of [["warden", 0], ["delver", 1]]) {
    const leader = { id: "l", category, motivations: ["attacking"], affinities: [{ kind: "fire", expression: "push" }] };
    const { minions } = composeRetinue({ leader, size: 3, category });
    assert.equal(minions.length, 3);
    for (const minion of minions) {
      authoring.applyAuthoredActorVitalFloors(minion);
      assert.deepEqual(regens(minion), [regen, 1, regen], `${category} ${minion.id}`);
    }
  }
});

test("a regen left out is not a written 0: the tool spec says so, and the Director fills it", () => {
  assert.equal(specObjectToString({ vitals: { health: { max: 20 }, durability: { max: 12, regen: 0 } } }), "vitals=health:20:,durability:12:0");
  assert.equal(specObjectToString({ vitals: { health: { current: 5, max: 20 } } }), "vitals=health:5:20:");
  const pick = normalizeSummaryPick({ affinity: "fire", motivation: "defending", count: 1,
    vitals: { health: { current: 20, max: 20 }, durability: { current: 12, max: 12, regen: 0 } } }, { source: "actor" });
  assert.deepEqual(pick.vitals.health, pool(20, 1));
  assert.deepEqual(pick.vitals.durability, pool(12, 0));
});

// ## TODO: Test Permutations
// - a warden named only by its leftover motivations (no category) keeps a written 0
// - a boss room's minions do not heal
