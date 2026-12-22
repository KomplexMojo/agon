const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, readFileSync } = require("node:fs");
const { resolve, join } = require("node:path");
const os = require("node:os");

const ROOT = resolve(__dirname, "../..");
const CLI = resolve(ROOT, "packages/adapters-cli/src/cli/agon.mjs");

const LEVEL_GEN = resolve(ROOT, "tests/fixtures/configurator/level-gen-input-v1-hazard.json");
const ACTORS = resolve(ROOT, "tests/fixtures/configurator/actors-v1-affinity-base.json");
const PRESETS = resolve(ROOT, "tests/fixtures/artifacts/affinity-presets-artifact-v1-basic.json");
const LOADOUTS = resolve(ROOT, "tests/fixtures/artifacts/actor-loadouts-artifact-v1-basic.json");
const PLAN = resolve(ROOT, "tests/fixtures/artifacts/plan-artifact-v1-basic.json");
const BUDGET = resolve(ROOT, "tests/fixtures/artifacts/budget-receipt-artifact-v1-basic.json");
const BUDGET_ARTIFACT = resolve(ROOT, "tests/fixtures/artifacts/budget-artifact-v1-basic.json");
const PRICE_LIST = resolve(ROOT, "tests/fixtures/artifacts/price-list-artifact-v1-basic.json");
const EXPECTED_SIM_CONFIG = resolve(ROOT, "tests/fixtures/artifacts/sim-config-artifact-v1-configurator-hazard.json");
const INVALID_LEVEL_GEN = resolve(
  ROOT,
  "tests/fixtures/artifacts/invalid/configurator-level-gen-v1-missing-width.json",
);

function runCli(args, options = {}) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    ...options,
  });
  if (result.status !== 0) {
    const output = [result.stdout, result.stderr].filter(Boolean).join("\n");
    throw new Error(`CLI failed (${result.status}): ${output}`);
  }
  return result;
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

test("cli configurator builds sim config and initial state artifacts", () => {
  const workDir = mkdtempSync(join(os.tmpdir(), "agon-cli-configurator-"));
  const outDir = join(workDir, "out");

  runCli([
    "configurator",
    "--level-gen",
    LEVEL_GEN,
    "--actors",
    ACTORS,
    "--affinity-presets",
    PRESETS,
    "--affinity-loadouts",
    LOADOUTS,
    "--plan",
    PLAN,
    "--budget-receipt",
    BUDGET,
    "--out-dir",
    outDir,
    "--run-id",
    "run_configurator_hazard",
  ]);

  const simConfig = readJson(join(outDir, "sim-config.json"));
  const initialState = readJson(join(outDir, "initial-state.json"));
  const expectedSim = readJson(EXPECTED_SIM_CONFIG);

  assert.equal(simConfig.schema, "agon/SimConfigArtifact");
  assert.equal(simConfig.schemaVersion, 1);
  assert.equal(simConfig.layout.kind, "grid");
  assert.equal(Object.hasOwn(simConfig.layout.data, "hazards"), false);
  assert.equal(Object.hasOwn(simConfig.layout.data, "tiles"), false);
  assert.equal(simConfig.layout.data.width, 5);
  assert.equal(simConfig.layout.data.height, 5);
  assert.equal(simConfig.layout.data.terrain[3 * 5 + 3], "floor");
  assert.equal(simConfig.seed, expectedSim.seed);
  assert.deepEqual(simConfig.planRef, expectedSim.planRef);

  assert.equal(initialState.schema, "agon/InitialStateArtifact");
  assert.equal(initialState.schemaVersion, 1);
  const hazard = initialState.actors.find((actor) => initialState.presentation?.[actor.id]?.category === "hazard");
  assert.ok(hazard, "mapped hazard must land in initial-state actors");
  assert.deepEqual(hazard.position, { x: 3, y: 3 });
  assert.equal(initialState.simConfigRef.schema, simConfig.schema);
  assert.equal(initialState.simConfigRef.schemaVersion, simConfig.schemaVersion);
  assert.equal(initialState.simConfigRef.id, simConfig.meta.id);
});

test("cli configurator emits a budget receipt from budget inputs", () => {
  const workDir = mkdtempSync(join(os.tmpdir(), "agon-cli-configurator-budget-"));
  const outDir = join(workDir, "out");
  const receiptOut = join(workDir, "receipt.json");

  runCli([
    "configurator",
    "--level-gen",
    LEVEL_GEN,
    "--actors",
    ACTORS,
    "--budget",
    BUDGET_ARTIFACT,
    "--price-list",
    PRICE_LIST,
    "--out-dir",
    outDir,
    "--receipt-out",
    receiptOut,
    "--run-id",
    "run_configurator_budget",
  ]);

  const simConfig = readJson(join(outDir, "sim-config.json"));
  const receipt = readJson(join(outDir, "budget-receipt.json"));
  const receiptOutData = readJson(receiptOut);

  assert.equal(receipt.schema, "agon/BudgetReceiptArtifact");
  assert.equal(receipt.schemaVersion, 1);
  assert.equal(receipt.status, "partial");
  assert.equal(receipt.totalCost, 20); // actor health(16) + actor mana(1) + hazard mana(3)
  assert.equal(receipt.remaining, 980);
  assert.equal(receipt.meta.runId, "run_configurator_budget");
  assert.deepEqual(simConfig.budgetReceiptRef, {
    id: receipt.meta.id,
    schema: receipt.schema,
    schemaVersion: receipt.schemaVersion,
  });
  assert.deepEqual(receiptOutData, receipt);

  const layoutLine = receipt.lineItems.find((item) => item.id === "tile_floor" && item.kind === "tile");
  assert.ok(layoutLine);
  // Terrain floor cells (not leftover width×height): 5×5 hazard grid bills 9 interior floors.
  assert.equal(layoutLine.quantity, 9);
  assert.equal(layoutLine.unitCost, 0);
  assert.equal(layoutLine.totalCost, 0);
  assert.equal(layoutLine.status, "denied");
  assert.equal(layoutLine.unitCost, 0);
  assert.equal(layoutLine.totalCost, 0);
  assert.equal(layoutLine.status, "denied");

  const healthLines = receipt.lineItems.filter((item) => item.id === "vital_health_point");
  assert.ok(healthLines.length > 0);
  assert.ok(healthLines.every((item) => item.unitCost === 1));
  assert.equal(healthLines.reduce((sum, item) => sum + item.totalCost, 0), 16);
  assert.ok(healthLines.every((item) => item.status === "approved"));

  const manaLines = receipt.lineItems.filter((item) => item.id === "vital_mana_point");
  assert.ok(manaLines.length > 0);
  assert.ok(manaLines.every((item) => item.unitCost === 1));
  assert.equal(manaLines.reduce((sum, item) => sum + item.totalCost, 0), 4); // actor mana(1) + hazard mana.max(3)
  assert.ok(manaLines.every((item) => item.status === "approved"));
});

test("cli configurator rejects invalid level-gen input", () => {
  const result = spawnSync(process.execPath, [
    CLI,
    "configurator",
    "--level-gen",
    INVALID_LEVEL_GEN,
    "--actors",
    ACTORS,
  ], {
    cwd: ROOT,
    encoding: "utf8",
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /level-gen/i);
});

// #976: the standalone configurator stamps what its own receipt charged for each element.
test("cli configurator stamps each element's token cost from the receipt it wrote", () => {
  const outDir = join(mkdtempSync(join(os.tmpdir(), "agon-cli-configurator-cost-")), "out");
  runCli(["configurator", "--level-gen", LEVEL_GEN, "--actors", ACTORS, "--out-dir", outDir]);
  const { lineItems } = readJson(join(outDir, "budget-receipt.json"));
  const { presentation } = readJson(join(outDir, "initial-state.json"));
  const priced = Object.entries(presentation).filter(([, entry]) => entry.tokenCost !== undefined);
  assert.ok(priced.length > 0);
  for (const [id, entry] of priced) {
    assert.equal(entry.tokenCost, lineItems.filter((line) => line.subjectRef?.id === id)
      .reduce((sum, line) => sum + line.totalCost, 0), id);
  }
});
