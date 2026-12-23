import assert from "node:assert/strict";
import { join } from "node:path";
import { makeOutDir, readJsonIfExists, runAk } from "../helpers/agon-cli.mjs";
import { createInProcessAuthorHost } from "../../packages/adapters-cli/src/adapters/harness/index.js";
import { authoringSpec } from "../../packages/adapters-cli/src/mcp/tools/authoring.mjs";
import { projectActorFieldsFromSnapshot } from "../../packages/core-ts/src/rules/actor-fields.ts";

/**
 * #302 — `agon create --favour "room=<id>;kind=<kind>;by=<k>"` seats the cheapest emitters that make every cell of
 * a room favour a kind by k, paid from the hazard share, and reports whether the finished level holds it.
 */

const BASE = ["--room", "size=small;count=2", "--delver", "count=1;id=hero;motivation=user_controlled;affinity=fortify",
  "--seed", "3", "--budget-tokens", "30000"];

function create(extra) {
  const outDir = makeOutDir("agon-favour-");
  const run = runAk("create", [...BASE, ...extra, "--run-id", "fav", "--created-at", "2026-12-23T00:00:00.000Z", "--out-dir", outDir]);
  return { ...run, outDir, read: (name) => readJsonIfExists(join(outDir, name)) };
}

/** How much of `kind` core leaves on each open cell of a room when the level starts. */
function weakest({ read }, roomId, kind) {
  const { data } = read("sim-config.json").layout;
  const { fields } = projectActorFieldsFromSnapshot({ dimensions: { width: data.width, height: data.height }, terrain: data.terrain,
    actors: read("initial-state.json").actors });
  const room = data.rooms.find(({ id }) => id === roomId);
  const shut = new Set(read("initial-state.json").actors.filter(({ capabilities }) => capabilities.blocksSight).map(({ position }) => `${position.x},${position.y}`));
  const cells = data.terrain.flatMap((tile, index) => {
    const x = index % data.width; const y = Math.floor(index / data.width);
    return tile === "floor" && !shut.has(`${x},${y}`) && x >= room.x && y >= room.y && x < room.x + room.width && y < room.y + room.height ? [{ x, y }] : [];
  });
  return Math.min(...cells.map(({ x, y }) => Math.max(0, ...fields.filter((field) => field.kind === kind && field.expression === "emit"
    && field.position.x === x && field.position.y === y).map(({ intensity }) => intensity))));
}

test.each([["dark", "light"], ["light", "dark"], ["fire", "water"]])("a room favours %s by 2 in the built level, with a %s trap about", (kind, opposite) => {
  const level = create(["--hazard", `affinity=${opposite};expression=emit;proximityRadius=2`, "--favour", `room=exit;kind=${kind};by=2`]);
  assert.equal(level.json.ok, true, level.stderr);
  const [row] = level.json.fieldReport;
  assert.equal(row.applied, true, JSON.stringify(row));
  assert.equal(row.holds, true, JSON.stringify(row));
  assert.ok(weakest(level, row.room, kind) >= 2);
  const { presentation } = level.read("initial-state.json");
  assert.equal(row.tokens, row.emitters.reduce((sum, id) => sum + presentation[id].tokenCost, 0), "the plan was priced as the receipt prices it");
});

test("a condition the hazard share cannot pay for is reported, and the level still builds without it", () => {
  const level = create(["--favour", "room=exit;kind=dark;by=9", "--budget-tokens", "3000"]);
  assert.equal(level.json.ok, true, level.stderr);
  const [row] = level.json.fieldReport;
  assert.equal(row.applied, false);
  assert.equal(row.holds, false);
  assert.match(row.note, /hazard share cannot pay \d+ tokens/);
  assert.match(level.stderr, /warning: .*dark/);
});

test("a malformed condition or a room the level lacks is refused, naming it", () => {
  assert.match(create(["--favour", "room=exit;kind=plasma;by=1"]).json.error, /favour\[1\].*kind/);
  assert.match(create(["--favour", "room=exit;kind=dark;by=0"]).json.error, /favour\[1\].*by/);
  assert.match(create(["--favour", "room=R99;kind=dark;by=1"]).json.error, /no room "R99"/);
});

test.each([["dark", 3], ["water", 5], ["wind", 9]])("a caged pickup and a placed warden keep their cells while the exit favours %s (seed %i)", (kind, seed) => {
  const level = create(["--seed", String(seed), "--resource", "vital=health;delta=5;permanenceMode=level", "--warden", "count=1;id=guard;motivation=defending;affinity=fortify",
    "--place", "warden:*;near=room:exit:0", "--favour", `room=exit;kind=${kind};by=2`]);
  assert.equal(level.json.ok, true, level.stderr);
  const [row] = level.json.fieldReport;
  assert.equal(row.applied, true, JSON.stringify(row));
  assert.equal(row.holds, true, JSON.stringify(row));
  const cells = level.read("initial-state.json").actors.map(({ position }) => `${position.x},${position.y}`);
  assert.equal(new Set(cells).size, cells.length, "nothing shares a cell");
});

test("a dry run and a rebuild from the spec report it too", () => {
  const favour = ["--favour", "room=exit;kind=dark;by=9", "--budget-tokens", "3000"];
  const dry = create([...favour, "--dry-run"]);
  assert.equal(dry.json.fieldReport[0].holds, false);
  assert.match(dry.stderr, /warning: .*dark/);
  const built = create(favour);
  const rebuilt = runAk("build", ["--spec", join(built.outDir, "spec.json"), "--out-dir", makeOutDir("agon-favour-rebuild-")]);
  assert.deepEqual(rebuilt.json.fieldReport, built.json.fieldReport);
});

test("the harness tells the model when a favoured room does not hold", async () => {
  const author = createInProcessAuthorHost({ seed: 3 });
  const result = await author({ room: ["size=small;count=2"], delver: ["count=1;id=hero;motivation=user_controlled;affinity=fortify"],
    favour: ["room=exit;kind=dark;by=9"], budgetTokens: 3000 }, { dryRun: true, runId: "fav", createdAt: "2026-12-23T00:00:00.000Z" });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.ok(result.warnings.some((line) => /favouring dark by 9 does not hold/.test(line)), JSON.stringify(result.warnings));
});

test("the MCP tool offers it", () => {
  assert.deepEqual(authoringSpec.find(({ key }) => key === "favour"), { key: "favour", repeatable: true });
});

// ## TODO: Test Permutations
// - two conditions on two rooms, and two on one room
// - a retinue or ambush in the favoured room
