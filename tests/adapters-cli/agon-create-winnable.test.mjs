import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { makeOutDir, runAkAsync } from "../helpers/agon-cli.mjs";
import { authoringSpec, authoringProperties } from "../../packages/adapters-cli/src/mcp/tools/authoring.mjs";

/**
 * #304 — `agon create --check-winnable` reports whether the level can be won and refuses nothing;
 * `--require-winnable` is the caller asking for a guarantee, so a level without one is not built.
 */

const DELVER = ["--delver", "count=1;id=hero;motivation=user_controlled;affinity=fortify;affinities=fortify:push:1:1;vitals=health:20:1,mana:1:1,stamina:10:2,durability:5:0"];
const LEVEL = ["--room", "size=small;count=2", ...DELVER];
const OPEN = [...LEVEL, "--seed", "3"];
// A lasting decay field on a cell every route crosses, reaching farther than a sprint can jump.
const deadly = (seed) => [...LEVEL, "--seed", seed, "--hazard", "affinity=decay;expression=emit;proximityRadius=3;stacks=3;intensity=6;mana=regen:2600:2600:2600;durability=one-time:500", "--place", "hazard:1;onRoute", "--budget-tokens", "100000"];
const WARDEN = [...OPEN, "--warden", "count=1;motivation=defending;affinity=dark"];

async function create(args, extra = []) {
  const outDir = makeOutDir("agon-winnable-");
  const run = await runAkAsync("create", [...args, ...extra, "--run-id", "win", "--created-at", "2026-12-23T00:00:00.000Z", "--out-dir", outDir]);
  return { ...run, built: existsSync(join(outDir, "sim-config.json")) };
}

test("--check-winnable reports a winnable level with its plan, and without the flag nothing is said", async () => {
  const checked = await create(OPEN, ["--check-winnable"]);
  assert.equal(checked.json.ok, true, checked.stderr);
  assert.equal(checked.json.winnable.status, "winnable");
  assert.equal(checked.json.winnable.plan.length, checked.json.winnable.turns);
  assert.equal(Object.hasOwn((await create(OPEN)).json, "winnable"), false);
});

// At seed 3 the field wears two barriers down, so the plain search runs out (#1066).
test("--check-winnable builds an unwinnable level and names what binds", async () => {
  const { json, built, stderr } = await create(deadly("3"), ["--check-winnable"]);
  assert.equal(json.ok, true, stderr);
  assert.equal(built, true);
  assert.equal(json.winnable.status, "not_winnable");
  assert.ok(json.winnable.binding.includes("health"));
  assert.match(stderr, /warning: .*health/);
});

test("--require-winnable refuses an unwinnable level, naming what binds, and writes nothing", async () => {
  const { status, json, built, stderr } = await create(deadly("7"), ["--require-winnable"]);
  assert.notEqual(status, 0);
  assert.equal(built, false);
  assert.match(`${JSON.stringify(json)}${stderr}`, /not winnable within \d+ turns.*health/);
});

test("--require-winnable refuses what cannot be judged, since that is no guarantee, and builds what can be won", async () => {
  const unjudged = await create(WARDEN, ["--require-winnable"]);
  assert.notEqual(unjudged.status, 0);
  assert.match(`${JSON.stringify(unjudged.json)}${unjudged.stderr}`, /cannot be shown winnable.*would act too/);
  const won = await create(OPEN, ["--require-winnable"]);
  assert.equal(won.built, true, won.stderr);
  assert.equal(won.json.winnable.status, "winnable");
});

test("a dry run answers the same", async () => {
  assert.equal((await create(OPEN, ["--check-winnable", "--dry-run"])).json.winnable.status, "winnable");
  const refused = (await create(WARDEN, ["--require-winnable", "--dry-run"])).json;
  assert.equal(refused.valid, false);
  assert.match(JSON.stringify(refused.errors), /cannot be shown winnable/);
});

test("the MCP tool offers both", () => {
  for (const [key, flag] of [["checkWinnable", "check-winnable"], ["requireWinnable", "require-winnable"]]) {
    assert.equal(authoringProperties[key].type, "boolean");
    assert.deepEqual(authoringSpec.find((entry) => entry.key === key), { key, flag, boolean: true });
  }
});

// ## TODO: Test Permutations
// - agon configure takes both flags
// - a level with an objective other than the exit is reported as deferred
