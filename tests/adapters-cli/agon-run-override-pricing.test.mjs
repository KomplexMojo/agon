// #278: `agon run --actor/--vital/--tile-*` change a built level after the Allocator priced it.
// The Allocator re-prices the changed level against the level's own budget and issues a new
// receipt; a level the change takes over budget still runs, and the overspend is reported.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, test } from "vitest";

const ROOT = resolve(import.meta.dirname, "../..");
const CLI = resolve(ROOT, "packages/adapters-cli/src/cli/agon.mjs");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const agon = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: "utf8" });
const lastJson = (stdout) => JSON.parse(stdout.trim().split("\n").at(-1));

let dir;
let level;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "agon-run-override-pricing-"));
  level = join(dir, "level");
  const created = agon(["create", "--room", "size=small;count=1",
    "--delver", "count=1;affinity=wind;motivation=exploring+user_controlled",
    "--run-id", "override_pricing", "--created-at", "2026-10-17T00:00:00.000Z", "--out-dir", level]);
  assert.equal(created.status, 0, created.stderr);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(name, overrides) {
  const outDir = join(dir, name);
  const result = agon(["run", "--sim-config", join(level, "sim-config.json"),
    "--initial-state", join(level, "initial-state.json"), "--ticks", "0", ...overrides, "--out-dir", outDir]);
  return { result, outDir };
}

test("an added actor is priced by the Allocator against the level's own budget", () => {
  const original = readJson(join(level, "budget-receipt.json"));
  const { result, outDir } = run("added", ["--actor", "extra_1,2,2,delver"]);
  assert.equal(result.status, 0, result.stderr);

  const receipt = readJson(join(outDir, "budget-receipt.json"));
  const spawns = receipt.lineItems.filter((item) => item.id === "actor_spawn").map((item) => item.subjectRef.id);
  assert.deepEqual(spawns.sort(), ["card_delver_1-1", "extra_1"]);
  assert.equal(receipt.totalCost + receipt.remaining, original.totalCost + original.remaining);
  assert.ok(receipt.totalCost > original.totalCost);
  assert.equal(readJson(join(outDir, "resolved-sim-config.json")).budgetReceiptRef.id, receipt.meta.id);
  assert.equal(lastJson(result.stdout).artifactPaths.budget_receipt, join(outDir, "budget-receipt.json"));
});

test("an override that overspends the budget still runs, and the overspend is reported", () => {
  const { result, outDir } = run("overspent", ["--vital", "card_delver_1-1,health,5000,5000,1"]);
  assert.equal(result.status, 0, result.stderr);
  assert.notEqual(readJson(join(outDir, "budget-receipt.json")).status, "approved");
  const payload = lastJson(result.stdout);
  assert.equal(payload.ok, true);
  assert.equal(payload.pricingReport[0].code, "overrides_over_budget");
});

// #976: what each element cost follows the new receipt, for the added actor and the level's own.
test("an overridden level's token costs come from its new receipt", () => {
  for (const [name, overrides] of [["cost-added", ["--actor", "extra_1,2,2,delver"]],
    ["cost-vital", ["--vital", "card_delver_1-1,health,40,40,1"]]]) {
    const { result, outDir } = run(name, overrides);
    assert.equal(result.status, 0, result.stderr);
    const { lineItems } = readJson(join(outDir, "budget-receipt.json"));
    const total = (id) => lineItems.filter((line) => line.subjectRef?.id === id).reduce((sum, line) => sum + line.totalCost, 0);
    const { presentation } = readJson(join(outDir, "resolved-initial-state.json"));
    for (const [id, entry] of Object.entries(presentation).filter(([, { category }]) => category === "delver")) {
      assert.ok(total(id) > 0, id);
      assert.equal(entry.tokenCost, total(id), `${name}: ${id}`);
    }
  }
  const before = readJson(join(level, "initial-state.json")).presentation["card_delver_1-1"].tokenCost;
  const after = readJson(join(dir, "cost-vital", "resolved-initial-state.json")).presentation["card_delver_1-1"].tokenCost;
  assert.notEqual(after, before, "a changed vital changed the price");
});

// #1069: a built level keeps temperament and category beside the roster; pricing it again must read them.
test("an override that changes nothing charges each element what the build did, from the same share", () => {
  const cast = join(dir, "cast");
  const created = agon(["create", "--room", "size=medium;count=1", "--seed", "3", "--budget-tokens", "20000",
    "--delver", "count=1;id=hero;affinity=fire;motivation=user_controlled;temperament=3",
    "--warden", "count=1;id=guard;affinity=dark;motivation=defending;temperament=1",
    "--hazard", "id=trap;affinity=fire;expression=emit;proximityRadius=1;stacks=1",
    "--resource", "id=loot;affinity=water;expression=emit;stacks=2;mana=50", "--out-dir", cast]);
  assert.equal(created.status, 0, created.stderr);
  const { health } = readJson(join(cast, "initial-state.json")).actors.find(({ id }) => id === "hero-1").vitals;
  const again = agon(["run", "--sim-config", join(cast, "sim-config.json"), "--initial-state", join(cast, "initial-state.json"),
    "--ticks", "0", "--vital", `hero-1,health,${health.current},${health.max},${health.regen}`, "--out-dir", join(cast, "again")]);
  assert.equal(again.status, 0, again.stderr);

  const spend = (path) => {
    const byElement = {};
    for (const { subjectRef, category, totalCost } of readJson(path).lineItems) {
      const key = `${subjectRef?.id} from ${category}`;
      byElement[key] = (byElement[key] ?? 0) + totalCost;
    }
    return byElement;
  };
  const built = spend(join(cast, "budget-receipt.json"));
  assert.deepEqual(spend(join(cast, "again", "budget-receipt.json")), built);
  const walls = Object.values(readJson(join(cast, "initial-state.json")).presentation).filter(({ category }) => category === "barrier");
  assert.ok(walls.length > 0, "the build put walls in, and they stay free (#1078)");
  assert.deepEqual(lastJson(again.stdout).pricingReport, [], "so the level is not reported over budget");
  assert.ok(["hero-1 from delvers", "loot from resources"].every((key) => built[key] > 0), Object.keys(built).join(", "));
  const temperament = readJson(join(cast, "again", "budget-receipt.json")).lineItems.filter(({ id }) => id === "actor_temperament");
  assert.deepEqual(temperament.map(({ totalCost }) => totalCost).sort((a, b) => a - b), [5, 45]);
});

// #1078, Darren: an override pays for the walls it adds, never for the ones the level already had.
test("--tile-barrier charges the wall it adds and no other", () => {
  const { layout } = readJson(join(level, "sim-config.json"));
  const { actors, presentation } = readJson(join(level, "initial-state.json"));
  const taken = new Set(actors.map(({ position }) => `${position.x},${position.y}`));
  const { width, terrain } = layout.data;
  const free = terrain.flatMap((kind, at) => (kind === "floor" ? [`${at % width},${Math.floor(at / width)}`] : [])).find((cell) => !taken.has(cell));
  const { result, outDir } = run("wall", ["--tile-barrier", free]);
  assert.equal(result.status, 0, result.stderr);
  const added = `barrier_${free.replace(",", "_")}`;
  assert.equal(presentation[added], undefined);
  const receipt = readJson(join(outDir, "budget-receipt.json"));
  const charged = new Set(receipt.lineItems.map(({ subjectRef }) => subjectRef?.id).filter((id) => id?.startsWith("barrier_")));
  assert.deepEqual([...charged], [added]);
  const wall = receipt.lineItems.filter(({ subjectRef }) => subjectRef?.id === added).reduce((sum, line) => sum + line.totalCost, 0);
  assert.ok(wall > 0);
  assert.equal(receipt.totalCost, readJson(join(level, "budget-receipt.json")).totalCost + wall);
});

test("a run with no overrides writes no new receipt", () => {
  const { result, outDir } = run("plain", []);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(lastJson(result.stdout).artifactPaths.budget_receipt, undefined);
  assert.equal(lastJson(result.stdout).pricingReport, undefined);
  void outDir;
});

// ## TODO: Test Permutations
// - a hand-written level (no receipt beside it) with overrides is priced against the reference budget.
// - --tile-wall / --tile-floor change the receipt's floor-tile count.
// - an override run with --out-dir equal to the level directory replaces the level's receipt.
