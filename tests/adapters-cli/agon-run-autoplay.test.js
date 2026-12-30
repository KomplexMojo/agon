// #1199: a run has no player. A plain run says which player's seat did nothing; `--autoplay` has the
// computer play it, through the Configurator, with the motivations it adds priced by the Allocator.
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const ROOT = resolve(__dirname, "../..");
const CLI = resolve(ROOT, "packages/adapters-cli/src/cli/agon.mjs");
let dir;

function agon(args) {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: "utf8" });
  const json = result.stdout.trim() ? JSON.parse(result.stdout.trim().split("\n").at(-1)) : null;
  return { result, json };
}
const read = (...path) => JSON.parse(readFileSync(join(dir, ...path), "utf8"));
const run = (out, ...extra) => agon(["run", "--sim-config", join(dir, "c", "sim-config.json"),
  "--initial-state", join(dir, "c", "initial-state.json"), "--ticks", "20", "--out-dir", join(dir, out), ...extra]);
const actions = (out) => read(out, "tick-frames.json").flatMap((frame) => frame.acceptedActions ?? [])
  .filter((action) => action.actorId === "hero-1" && action.kind !== "wait");

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "agon-autoplay-"));
  const { result } = agon(["create", "--room", "size=medium;count=1", "--delver", "count=1;id=hero;affinity=fire;motivation=user_controlled",
    "--budget-tokens", "5000", "--created-at", "2026-12-30T00:00:00.000Z", "--out-dir", join(dir, "c")]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("a plain run leaves the seat idle and warns about it, changing nothing", () => {
  const { result, json } = run("plain");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(json.warnings, [{ code: "idle_seat", actorIds: ["hero-1"],
    message: "hero-1 did nothing: a run has no player. Pass --autoplay to have the computer play the seat." }]);
  assert.match(result.stderr, /pass --autoplay/i);
  assert.equal(json.autoplay, undefined);
  assert.deepEqual(actions("plain"), []);
});

test("--autoplay plays the seat and prices what it adds", () => {
  const { result, json } = run("auto", "--autoplay");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(json.autoplay, [{ actorId: "hero-1", motivations: ["goal_oriented", "exploring"] }]);
  assert.equal(json.warnings, undefined);
  assert.ok(actions("auto").length > 0);
  assert.deepEqual(read("auto", "resolved-initial-state.json").actors.find((actor) => actor.id === "hero-1").motivations,
    ["goal_oriented", "exploring"]);
  // The receipt is the Allocator's for the seat as played: what it gained is charged, the player's seat no longer.
  const charged = read("auto", "budget-receipt.json").lineItems.filter((line) => line.id.startsWith("motivation_")).map((line) => line.id).sort();
  assert.deepEqual(charged, ["motivation_exploring", "motivation_goal_oriented"]);
  assert.deepEqual(json.pricingReport, []);
});

test("--autoplay takes no value", () => {
  const { result } = run("bad", "--autoplay", "yes");
  assert.notEqual(result.status, 0);
  assert.match(result.stdout + result.stderr, /--autoplay takes no value/);
});

// ## TODO: Test Permutations
// - a user_controlled actor with a strategy that has tactics gets strategy_focused
// - a user_controlled+attacking actor gains no exploring
