// #275: every level artifact carries the persona that produced it. Each persona stamps its
// own output (`personas/_shared/persona-stamp.js`); a command that builds a level around the
// persona leaves another stamp, and this guard fails. Before #275 every artifact carried the
// command's name ("cli-create"), so a skipped persona was invisible in the data.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "vitest";

import { createRequire } from "node:module";
import * as ARTIFACTS from "../../packages/runtime/src/contracts/artifacts.ts";
import { personaStampViolations, REQUIRED_PERSONA_STAMPS } from "../../packages/runtime/src/contracts/persona-stamps.js";

const { collectSourceFiles, maskSource } = createRequire(import.meta.url)("./import-graph.js");
const ROOT = resolve(import.meta.dirname, "../..");
const CLI = resolve(ROOT, "packages/adapters-cli/src/cli/agon.mjs");
const CREATED_AT = "2026-10-17T00:00:00.000Z";
const agon = (args, env = {}) => spawnSync(process.execPath, [CLI, ...args],
  { cwd: ROOT, encoding: "utf8", env: { ...process.env, ...env } });
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

function judgedArtifacts(dir) {
  return readdirSync(dir).filter((file) => file.endsWith(".json"))
    .map((file) => readJson(join(dir, file)))
    .filter((artifact) => REQUIRED_PERSONA_STAMPS[artifact?.schema]);
}

function assertStamped(dir, label) {
  const artifacts = judgedArtifacts(dir);
  const schemas = new Set(artifacts.map((artifact) => artifact.schema));
  for (const schema of ["agon/SimConfigArtifact", "agon/InitialStateArtifact", "agon/BudgetReceiptArtifact"]) {
    assert.ok(schemas.has(schema), `${label} wrote no ${schema}`);
  }
  assert.deepEqual(personaStampViolations(artifacts), [], `${label}: artifacts not stamped by their persona`);
}

const LEVEL_COMMANDS = [
  ["create", "--room", "size=small;count=1", "--delver", "count=1;id=hero;motivation=user_controlled"],
  ["configure", "--room", "size=small;count=1"],
  ["room-plan", "--room", "size=small;count=1"],
  ["hazard-plan", "--hazard", "affinity=fire;expression=emit;proximityRadius=2"],
  ["resource-plan", "--resource", "permanenceMode=consumable;vital=health;delta=5"],
  ["delver-plan", "--delver", "count=1;motivation=exploring"],
  ["warden-plan", "--warden", "count=1;motivation=stationary"],
  ["configurator", "--level-gen", "tests/fixtures/configurator/level-gen-input-v1-hazard.json",
    "--actors", "tests/fixtures/configurator/actors-v1-affinity-base.json"],
];

test.each(LEVEL_COMMANDS.map((args) => [args[0], args]))("%s stamps each level artifact with its persona", (_name, args) => {
  const dir = mkdtempSync(join(tmpdir(), "persona-stamps-"));
  try {
    const result = agon([...args, "--created-at", CREATED_AT, "--out-dir", dir]);
    assert.equal(result.status, 0, result.stderr);
    assertStamped(dir, args[0]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("build --spec and llm-plan stamp their level artifacts and the Director's plan", () => {
  const dir = mkdtempSync(join(tmpdir(), "persona-stamps-build-"));
  try {
    assert.equal(agon([...LEVEL_COMMANDS[0], "--created-at", CREATED_AT, "--out-dir", join(dir, "create")]).status, 0);
    const spec = readJson(join(dir, "create", "spec.json"));
    writeFileSync(join(dir, "spec.json"), JSON.stringify(spec));
    const built = agon(["build", "--spec", join(dir, "spec.json"), "--out-dir", join(dir, "build")]);
    assert.equal(built.status, 0, built.stderr);
    assertStamped(join(dir, "build"), "build --spec");

    const planned = agon(["llm-plan", "--scenario", "tests/fixtures/e2e/e2e-scenario-v1-basic.json",
      "--model", "fixture", "--fixture", "tests/fixtures/adapters/llm-generate-summary-budget-loop.json",
      "--budget-loop", "--emit-intermediates", "--run-id", "run_stamps", "--created-at", CREATED_AT,
      "--out-dir", join(dir, "llm")], { AGON_LLM_LIVE: "1" });
    assert.equal(planned.status, 0, planned.stderr);
    assert.ok(existsSync(join(dir, "llm", "plan.json")));
    assertStamped(join(dir, "llm"), "llm-plan");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("receipts written outside a build are the Allocator's too (sandbox, run overrides)", () => {
  const dir = mkdtempSync(join(tmpdir(), "persona-stamps-receipts-"));
  try {
    const sandbox = agon(["sandbox-create", "--budget", "tests/fixtures/artifacts/budget-artifact-v1-basic.json",
      "--run-id", "sbx", "--created-at", CREATED_AT, "--out-dir", join(dir, "sandbox")]);
    assert.equal(sandbox.status, 0, sandbox.stderr);
    assert.deepEqual(personaStampViolations(judgedArtifacts(join(dir, "sandbox"))), []);

    assert.equal(agon([...LEVEL_COMMANDS[0], "--created-at", CREATED_AT, "--out-dir", join(dir, "level")]).status, 0);
    const run = agon(["run", "--sim-config", join(dir, "level", "sim-config.json"),
      "--initial-state", join(dir, "level", "initial-state.json"), "--ticks", "0",
      "--actor", "extra_1,2,2,delver", "--out-dir", join(dir, "run")]);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(readJson(join(dir, "run", "budget-receipt.json")).meta.producedBy, "allocator");
    // What a run leaves behind: its receipt, summary, proof and closing world.
    const written = judgedArtifacts(join(dir, "run"));
    const schemas = new Set(written.map((artifact) => artifact.schema));
    for (const schema of ["RuntimeBudgetReceiptArtifact", "RunSummary", "RunProof", "WorldStateArtifact"]) {
      assert.ok(schemas.has(`agon/${schema}`), `run wrote no ${schema}`);
    }
    assert.deepEqual(personaStampViolations(written), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an artifact stamped by glue instead of its persona is a violation", () => {
  const glueReceipt = { schema: "agon/BudgetReceiptArtifact", meta: { id: "r", producedBy: "cli-create" } };
  assert.deepEqual(personaStampViolations([glueReceipt]),
    [{ schema: "agon/BudgetReceiptArtifact", id: "r", expected: "allocator", found: "cli-create" }]);
});

/** Schemas a persona builds that no single persona owns, or that carry no `meta`: each says why. */
const NOT_ONE_PERSONAS = {
  "agon/Action": "a tick message: actors propose it and the Moderator resolves targets on it",
  "agon/SolverRequest": "any persona may ask the solver; it stamps the one that asked",
  "agon/LlmRequest": "a request inside a session, captured by CapturedInputArtifact",
  "agon/CapturedInputArtifact": "records what an outside source answered; stamped with who captured it",
  "agon/TelemetryRecord": "every persona and the build report telemetry under their own name",
  "agon/BudgetArtifact": "the caller's budget, passed on",
  "agon/BuildSpec": "the caller's spec, completed by the Director",
  "agon/IntentEnvelope": "the caller's intent",
  "agon/BudgetEnvelope": "a negotiation message with no meta (contracts/spend-protocol.js)",
  "agon/ConfigurationCandidate": "a negotiation message with no meta (contracts/spend-protocol.js)",
  "agon/AffinityRulesArtifact": "a default rule table, stamped runtime-defaults",
  "agon/MotivationRulesArtifact": "a default rule table, stamped runtime-defaults",
};
const PERSONAS = resolve(ROOT, "packages/runtime/src/personas");

test("a persona stamps only its own name", () => {
  const wrong = [];
  let stamps = 0;
  for (const persona of readdirSync(PERSONAS).filter((name) => name !== "_shared")) {
    for (const file of collectSourceFiles(join(PERSONAS, persona))) {
      const code = maskSource(readFileSync(file, "utf8"), { strings: false });
      const named = [...code.matchAll(/stampPersona\((?:[^()]|\([^()]*\))*PERSONA_IDS\.(\w+)\s*\)/g), ...code.matchAll(/producedBy:\s*"(\w+)"/g)].map((match) => match[1]);
      stamps += named.length;
      for (const name of named) if (name !== persona && Object.values(REQUIRED_PERSONA_STAMPS).includes(name)) wrong.push(`${file.slice(ROOT.length + 1)} stamps ${name}`);
    }
  }
  assert.ok(stamps >= 15, `only ${stamps} stamps read: the pattern no longer matches the code`);
  assert.deepEqual(wrong, []);
});

test("every artifact schema a persona builds has a required stamp, or a reason it has none", () => {
  const problems = [];
  const built = new Set();
  for (const persona of readdirSync(PERSONAS)) {
    for (const file of collectSourceFiles(join(PERSONAS, persona))) {
      for (const [, constant] of maskSource(readFileSync(file, "utf8"), { strings: false }).matchAll(/\bschema:\s*([A-Z_]+_SCHEMA)\b/g)) {
        const schema = ARTIFACTS[constant] ?? { TELEMETRY_SCHEMA: "agon/TelemetryRecord", INTENT_SCHEMA: "agon/IntentEnvelope" }[constant];
        built.add(schema);
        if (!REQUIRED_PERSONA_STAMPS[schema] && !NOT_ONE_PERSONAS[schema]) {
          problems.push(`${file.slice(ROOT.length + 1)} builds ${schema ?? constant}: add it to REQUIRED_PERSONA_STAMPS, or say here why it has no owner`);
        }
      }
    }
  }
  assert.deepEqual(problems, []);
  assert.deepEqual(Object.keys(NOT_ONE_PERSONAS).filter((schema) => !built.has(schema)), [], "no persona builds these any more");
});

// ## TODO: Test Permutations
// - agon scenario stamps its level artifacts and plan.
// - the sandbox bridge compile stamps its level artifacts.
// - a caller-supplied --price-list keeps the caller's stamp (input, not a persona output).
