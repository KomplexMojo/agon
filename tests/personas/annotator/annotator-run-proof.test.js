// #925: the Annotator derives the RunProof at the end of a run.
import assert from "node:assert/strict";
import { test } from "vitest";
import { readFixture } from "../../helpers/fixtures.js";
import { createCore } from "../../../packages/core-ts/src/index.ts";
import { contentIdOf } from "../../../packages/runtime/src/contracts/content-id.js";
import { ENGINE_VERSION } from "../../../packages/runtime/src/contracts/engine-version.js";
import { validateRunProof } from "../../../packages/runtime/src/contracts/run-proof.js";
import { createAnnotatorPersona } from "../../../packages/runtime/src/personas/annotator/persona.js";
import { createRuntime } from "../../../packages/runtime/src/runner/runtime.js";

const META = { id: "artifact_r1_runproof", runId: "r1", createdAt: "2026-01-01T00:00:00.000Z", producedBy: "cli-run" };
const wait = (actorId, tick) => ({ schema: "agon/Action", schemaVersion: 1, actorId, tick, kind: "wait", params: {} });
const worldState = () => ({ schema: "agon/WorldStateArtifact", schemaVersion: 2, meta: { ...META, id: "world" }, tick: 2, dimensions: { width: 3, height: 3 }, actors: [], presentation: {} });

const inputs = () => ({
  meta: META,
  seed: 7,
  simConfig: readFixture("sim-config-artifact-v1-basic.json"),
  initialState: readFixture("initial-state-artifact-v1-basic.json"),
  ticks: 2,
  tickFrames: [{ tick: 0 }, { tick: 1, acceptedActions: [wait("a", 1), wait("b", 1)] }, { tick: 2, acceptedActions: [wait("a", 2)] }],
  worldState: worldState(),
  outcome: { status: "playing", tick: 2 },
});
const prove = (changes = {}) => createAnnotatorPersona({ clock: () => META.createdAt }).proveRun({ ...inputs(), ...changes });

test("a proof names the engine, seed, level and ticks, and is stamped by the Annotator", () => {
  const proof = prove();
  assert.deepEqual(validateRunProof(proof).errors, []);
  assert.equal(proof.meta.producedBy, "annotator");
  assert.equal(proof.engineVersion, ENGINE_VERSION);
  assert.equal(proof.seed, 7);
  assert.equal(proof.ticks, 2);
  assert.equal(proof.simConfig.contentId, contentIdOf(inputs().simConfig));
  assert.equal(proof.initialState.contentId, contentIdOf(inputs().initialState));
  assert.equal(proof.simConfig.meta.producedBy, "annotator");
  for (const key of ["priceList", "budgetReceipt", "executionPolicy"]) assert.equal(key in proof, false);
});

test("the action log hash covers every accepted action, in order", () => {
  const { tickFrames } = inputs();
  const flat = tickFrames.flatMap((frame) => frame.acceptedActions ?? []);
  assert.equal(prove().actionLogHash, contentIdOf(flat));
  const swapped = structuredClone(tickFrames);
  swapped[1].acceptedActions.reverse();
  assert.notEqual(prove({ tickFrames: swapped }).actionLogHash, prove().actionLogHash);
});

test("the state hash is of the world, not of the snapshot's meta", () => {
  const renamed = { ...worldState(), meta: { ...META, id: "other", runId: "r2" } };
  assert.equal(prove({ worldState: renamed }).finalStateHash, prove().finalStateHash);
  assert.notEqual(prove({ worldState: { ...worldState(), tick: 3 } }).finalStateHash, prove().finalStateHash);
});

for (const outcome of [{ status: "won", tick: 1 }, { status: "lost", tick: 2 }, { status: "playing", tick: 2 }]) {
  test(`a ${outcome.status} run is proved as ${outcome.status}`, () => {
    assert.deepEqual(prove({ outcome }).outcome, outcome);
  });
}

test("the receipt, price list and an execution policy (which has no meta) are referenced when the run had them", () => {
  const priceList = readFixture("price-list-artifact-v1-basic.json");
  const executionPolicy = { schema: "agon/ExecutionPolicy", schemaVersion: 1, strategy: "simultaneous" };
  const proof = prove({ priceList, executionPolicy });
  assert.equal(proof.priceList.contentId, contentIdOf(priceList));
  assert.equal(proof.executionPolicy.contentId, contentIdOf(executionPolicy));
});

test("a level with an incomplete meta, which a run accepts, is still proved", () => {
  const { simConfig, initialState } = inputs();
  delete simConfig.meta;
  delete initialState.meta.createdAt;
  const proof = prove({ simConfig, initialState });
  assert.equal(proof.simConfig.contentId, contentIdOf(simConfig));
  assert.equal(proof.initialState.meta.createdAt, META.createdAt);
});

test("proving a run changes nothing it reads", () => {
  const args = inputs();
  const before = structuredClone(args);
  createAnnotatorPersona({ clock: () => META.createdAt }).proveRun(args);
  assert.deepEqual(args, before);
});

test("an outcome that is not the Moderator's is refused", () => {
  assert.throws(() => prove({ outcome: { status: "success", tick: 2 } }), /outcome\.status/);
  assert.throws(() => prove({ outcome: undefined }), /outcome/);
});

test("an Annotator that never observed the run cannot prove it", async () => {
  const idle = { subscribePhases: [], advance: () => ({ state: "idle", context: {} }), view: () => ({ state: "idle", context: {} }),
    captureWorldState: worldState, proveRun: () => ({ schema: "agon/RunProof", fabricated: true }) };
  const runtime = createRuntime({ core: createCore(), adapters: {}, personas: { annotator: idle } });
  await runtime.init({ seed: 0 });
  await runtime.step();
  assert.throws(() => runtime.proveRun({ meta: META, outcome: { status: "playing", tick: 1 } }),
    (error) => error.code === "annotator_did_not_observe");
});

// ## TODO: Test Permutations
// - a run of zero ticks is proved with ticks 0 and the hash of an empty action list
// - an action with an undefined param hashes as its JSON form
