// #923: local content ids for a level, a receipt and a character.
import assert from "node:assert/strict";
import { test } from "vitest";
import { readFixture } from "../helpers/fixtures.js";
import { contentIdOf } from "../../packages/runtime/src/contracts/content-id.js";
import { characterContentIdOf, contentIdentityOf, contentRefOf, levelRefsOf, validateContentRef } from "../../packages/runtime/src/contracts/content-refs.js";

const simConfig = () => readFixture("sim-config-artifact-v1-basic.json");
const delver = () => ({
  id: "ex", position: { x: 1, y: 1 }, lifecycle: "alive", motivations: ["exploring"], activeAffinityKey: "fire:push",
  vitals: { health: { current: 30, max: 30, regen: 2 } }, affinities: [{ kind: "fire", expression: "push", stacks: 2 }], holdings: [],
});
const initialState = () => ({ ...readFixture("initial-state-artifact-v1-basic.json"), actors: [delver(), { ...delver(), id: "st" }],
  presentation: { ex: { category: "delver" }, st: { category: "warden" } } });
const reversed = (value) => (Array.isArray(value) ? value.map(reversed)
  : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).reverse().map(([key, entry]) => [key, reversed(entry)])) : value);

test("a ref names its target by content id, schema and version, and follows its meta", () => {
  const target = simConfig();
  const ref = contentRefOf(target);
  assert.equal(validateContentRef(ref).ok, true);
  assert.equal(ref.contentId, contentIdOf(target));
  assert.equal(ref.targetSchema, target.schema);
  assert.equal(ref.meta.runId, target.meta.runId);
  assert.deepEqual(contentRefOf(simConfig()), ref);
  assert.equal(contentRefOf(target, { producedBy: "annotator" }).meta.producedBy, "annotator");
});

test("meta is part of the id: another createdAt is another artifact", () => {
  const later = simConfig();
  later.meta.createdAt = "2030-01-01T00:00:00.000Z";
  assert.notEqual(contentRefOf(later).contentId, contentRefOf(simConfig()).contentId);
});

test("what is not a whole artifact has no ref or identity", () => {
  assert.throws(() => contentRefOf({ ...simConfig(), meta: undefined }), /meta/);
  assert.throws(() => contentRefOf({ ...simConfig(), meta: { ...simConfig().meta, id: undefined } }), /meta\.id/);
  for (const value of [null, [], {}, { schema: "agon/X" }, { schema: "other", schemaVersion: 1 }]) assert.throws(() => contentIdentityOf(value), /Only an artifact/);
});

test("changing one actor vital changes the initial state's id and not the sim config's", () => {
  const before = levelRefsOf({ simConfig: simConfig(), initialState: initialState() });
  const changed = initialState();
  changed.actors[0].vitals.health.max += 1;
  const after = levelRefsOf({ simConfig: simConfig(), initialState: changed });
  assert.notEqual(after.initialState.contentId, before.initialState.contentId);
  assert.equal(after.simConfig.contentId, before.simConfig.contentId);
});

test("a character's id survives key reordering and moving it, and changes with what it is", () => {
  const id = characterContentIdOf(initialState(), "ex");
  assert.equal(characterContentIdOf(reversed(initialState()), "ex"), id);
  const moved = initialState();
  moved.actors[0].position = { x: 5, y: 2 };
  assert.equal(characterContentIdOf(moved, "ex"), id);
  for (const change of [{ motivations: ["attacking"] }, { activeAffinityKey: null }, { affinities: [] }, { affinitySlots: 2 }, { defeatVital: "durability" }]) {
    const other = initialState();
    Object.assign(other.actors[0], change);
    assert.notEqual(characterContentIdOf(other, "ex"), id, Object.keys(change)[0]);
  }
});

test("only a delver in the level is a character", () => {
  assert.throws(() => characterContentIdOf(initialState(), "st"), /not a delver/);
  assert.throws(() => characterContentIdOf(initialState(), "nobody"), /not a delver/);
});

// ## TODO: Test Permutations
// - each of a delver's equippedAffinityKeys, equippedAffinityStacks and equippedAffinityIntensity changes its id
// - a level with no presentation has no characters
