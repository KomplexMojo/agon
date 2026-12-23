// #925: `agon run` writes run-proof.json, and `agon replay` proves the same run equal.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, test } from "vitest";
import { contentIdOf } from "../../packages/runtime/src/contracts/content-id.js";
import { validateRunProof } from "../../packages/runtime/src/contracts/run-proof.js";

const CLI = resolve(import.meta.dirname, "../../packages/adapters-cli/src/cli/agon.mjs");
const TICKS = 25;
let dir;
const at = (...parts) => join(dir, ...parts);
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const agon = (...args) => execFileSync(process.execPath, [CLI, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const play = (command, level, outDir, ...rest) => JSON.parse(
  agon(command, "--sim-config", level[0], "--initial-state", level[1], "--out-dir", outDir, ...rest).trim() || "null",
);
/** A proof with every timestamp taken out, which is all a replay may differ in. */
const timeless = (proof) => JSON.parse(JSON.stringify(proof, (key, value) => (key === "createdAt" ? undefined : value)));

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "agon-run-proof-"));
  agon("create", "--text", "guarded exit", "--run-id", "proof", "--budget-tokens", "4000", "--created-at", "2026-01-01T00:00:00.000Z",
    "--room", "size=small;count=1",
    "--delver", "count=1;id=ex;affinity=fire;affinities=fire:push:2:2;equip=fire:push;motivation=exploring+attacking;vitals=health:30:2,mana:60:6,stamina:10:2,durability:10:1",
    "--warden", "count=1;id=st;affinity=water;motivation=stationary;vitals=health:10:1,mana:5:1,stamina:5:1,durability:5:1",
    "--out-dir", at("level"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("a run writes a proof of its own files, lists it, and a replay proves it equal", () => {
  const level = [at("level", "sim-config.json"), at("level", "initial-state.json")];
  const output = play("run", level, at("run"), "--ticks", String(TICKS), "--seed", "3");
  assert.equal(output.artifactPaths.run_proof, at("run", "run-proof.json"));
  const proof = readJson(at("run", "run-proof.json"));
  assert.deepEqual(validateRunProof(proof).errors, []);
  assert.equal(proof.meta.producedBy, "annotator");
  assert.equal(proof.ticks, TICKS);
  assert.equal(proof.seed, 3);
  assert.equal(proof.outcome.status, "won");

  // An attester who holds the files computes the same ids.
  for (const [key, file] of Object.entries({ simConfig: "sim-config", initialState: "initial-state", priceList: "price-list", budgetReceipt: "budget-receipt" })) {
    assert.equal(proof[key].contentId, contentIdOf(readJson(at("level", `${file}.json`))), key);
  }
  const actions = readJson(at("run", "tick-frames.json")).flatMap((frame) => frame.acceptedActions);
  assert.ok(actions.length > 0);
  assert.equal(proof.actionLogHash, contentIdOf(actions));
  const { meta, ...world } = readJson(at("run", "world-state.json"));
  assert.equal(proof.finalStateHash, contentIdOf(world));

  play("replay", level, at("replay"), "--tick-frames", at("run", "tick-frames.json"), "--seed", "3");
  assert.deepEqual(timeless(readJson(at("replay", "run-proof.json"))), timeless(proof));

  // The seed is read from the run's own proof when it is not given, and a wrong one is reported.
  play("replay", level, at("seedless"), "--tick-frames", at("run", "tick-frames.json"));
  assert.deepEqual(readJson(at("seedless", "replay-summary.json")).runProof, { match: true, differences: [] });
  play("replay", level, at("wrong-seed"), "--tick-frames", at("run", "tick-frames.json"), "--seed", "4");
  const { runProof } = readJson(at("wrong-seed", "replay-summary.json"));
  assert.equal(runProof.match, false);
  assert.ok(runProof.differences.includes("seed"));
});

test("a run with overrides is proved from its resolved level, and that is what replays equal", () => {
  const level = [at("level", "sim-config.json"), at("level", "initial-state.json")];
  const { actors, presentation } = readJson(level[1]);
  const delver = actors.find((actor) => presentation[actor.id].category === "delver").id;
  play("run", level, at("over"), "--ticks", "6", "--vital", `${delver},health,20,20,1`);
  const proof = readJson(at("over", "run-proof.json"));
  assert.equal(proof.initialState.contentId, contentIdOf(readJson(at("over", "resolved-initial-state.json"))));
  assert.equal(proof.budgetReceipt.contentId, contentIdOf(readJson(at("over", "budget-receipt.json"))));
  const frames = ["--tick-frames", at("over", "tick-frames.json")];
  play("replay", [at("over", "resolved-sim-config.json"), at("over", "resolved-initial-state.json")], at("over-replay"), ...frames);
  assert.deepEqual(timeless(readJson(at("over-replay", "run-proof.json"))), timeless(proof));

  // Replaying the level as authored is not the run that was proved.
  play("replay", level, at("wrong-replay"), ...frames);
  const wrong = readJson(at("wrong-replay", "run-proof.json"));
  assert.notEqual(wrong.initialState.contentId, proof.initialState.contentId);
  assert.notEqual(wrong.finalStateHash, proof.finalStateHash);
  const { differences } = readJson(at("wrong-replay", "replay-summary.json")).runProof;
  for (const key of ["initialState", "finalStateHash", "budgetReceipt"]) assert.ok(differences.includes(key), key);
});

test("a level with an incomplete meta still runs, and writes every file", () => {
  const level = [at("bare", "sim-config.json"), at("bare", "initial-state.json")];
  mkdirSync(at("bare"));
  const initialState = readJson(at("level", "initial-state.json"));
  delete initialState.meta.createdAt;
  writeFileSync(level[1], JSON.stringify(initialState));
  writeFileSync(level[0], readFileSync(at("level", "sim-config.json")));
  play("run", level, at("bare-run"), "--ticks", "1");
  for (const file of ["tick-frames", "run-summary", "world-state"]) readJson(at("bare-run", `${file}.json`));
  const proof = readJson(at("bare-run", "run-proof.json"));
  assert.deepEqual(validateRunProof(proof).errors, []);
  assert.equal("budgetReceipt" in proof, false);
});

// ## TODO: Test Permutations
// - `--execution-policy` is referenced by the run's proof and the replay's
// - a level directory with another level's budget-receipt.json is proved without one
// - `--ticks 0` proves an undecided run with an empty action log
