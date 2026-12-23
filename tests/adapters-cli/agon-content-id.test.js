// #923: `agon content-id` prints the content ids of an artifact file or of a stored run.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, test } from "vitest";
import { contentIdOf } from "../../packages/runtime/src/contracts/content-id.js";
import { validateContentRef } from "../../packages/runtime/src/contracts/content-refs.js";

const CLI = resolve(import.meta.dirname, "../../packages/adapters-cli/src/cli/agon.mjs");
let cwd;
const agon = (...args) => {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
  return { status: result.status, json: JSON.parse(result.stdout.trim().split("\n").at(-1)), stderr: result.stderr };
};
const create = (...extra) => {
  const { status, json, stderr } = agon("create", "--room", "size=small;count=1", "--delver", "count=1;affinity=fire;motivation=exploring",
    "--budget-tokens", "2000", "--run-id", "ids", "--created-at", "2026-01-01T00:00:00.000Z", "--seed", "4", ...extra);
  assert.equal(status, 0, stderr);
  return json.outDir;
};
let level;

beforeAll(() => {
  cwd = mkdtempSync(join(tmpdir(), "agon-content-id-"));
  level = create();
});
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

test("a stored run's level and receipt refs are the ids of its files, and a second build gives the same", () => {
  const { json } = agon("content-id", "--run-id", "ids");
  const idOf = (dir, file) => contentIdOf(JSON.parse(readFileSync(join(dir, file), "utf8")));
  assert.equal(json.level.simConfig.contentId, idOf(level, "sim-config.json"));
  assert.equal(json.level.initialState.contentId, idOf(level, "initial-state.json"));
  assert.equal(json.receipt.contentId, idOf(level, "budget-receipt.json"));
  for (const ref of [json.level.simConfig, json.level.initialState, json.receipt]) assert.equal(validateContentRef(ref).ok, true);

  const first = join(cwd, "first");
  cpSync(level, first, { recursive: true });
  const again = create("--out-dir", join(cwd, "again"));
  for (const file of ["sim-config.json", "initial-state.json", "budget-receipt.json"]) assert.equal(idOf(again, file), idOf(first, file), file);
});

test("changing one actor vital changes the level's id and not the receipt's", () => {
  const before = agon("content-id", "--run-id", "ids").json;
  const path = join(level, "initial-state.json");
  const original = readFileSync(path, "utf8");
  const state = JSON.parse(original);
  state.actors[0].vitals[state.actors[0].defeatVital].max += 1;
  writeFileSync(path, JSON.stringify(state));
  const after = agon("content-id", "--run-id", "ids").json;
  writeFileSync(path, original);
  assert.notEqual(after.level.initialState.contentId, before.level.initialState.contentId);
  assert.equal(after.receipt.contentId, before.receipt.contentId);
});

test("a run played from another run's level gives that level's ids", () => {
  assert.equal(agon("run", "--from-run", "ids", "--run-id", "played", "--ticks", "1").status, 0);
  const source = agon("content-id", "--run-id", "ids").json;
  const played = agon("content-id", "--run-id", "played").json;
  assert.equal(played.level.initialState.contentId, source.level.initialState.contentId);
  assert.equal(played.level.simConfig.contentId, source.level.simConfig.contentId);
  assert.equal(played.receipt.contentId, source.receipt.contentId);
});

test("--file prints the id, schema and version", () => {
  const { json } = agon("content-id", "--file", join(level, "sim-config.json"));
  assert.deepEqual(Object.keys(json), ["ok", "command", "contentId", "schema", "schemaVersion"]);
  assert.equal(json.schema, "agon/SimConfigArtifact");
});

test("anything but one of the two is refused as structured JSON", () => {
  for (const args of [[], ["--file", "a.json", "--run-id", "ids"], ["--file", "a.json", "--nope", "1"], ["--file"], ["stray"]]) {
    const { status, json } = agon("content-id", ...args);
    assert.equal(status, 1);
    assert.match(json.error, /exactly one of/);
  }
  assert.match(agon("content-id", "--run-id", "missing").json.error, /^--run-id could not find/);
});

// ## TODO: Test Permutations
// - --file on a JSON list (tick-frames.json) is refused as not an artifact
// - a run whose level has no budget-receipt.json prints receipt null
