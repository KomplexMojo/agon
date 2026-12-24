// #396: `agon create --tactic` / `agon_create { tactics }` carry a tactic list into the plan and the
// BuildSpec. The create result reports what was done with each tactic (#398 ambush, #400 retinue,
// #418 minefield, #486 shrine) and names the build seed so the level can be rebuilt exactly.

const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const ROOT = resolve(__dirname, "../..");
const AGON_CLI = join(ROOT, "packages/adapters-cli/src/cli/agon.mjs");

// Not spawnSync: that freezes the worker, and vitest fails the whole run when one goes 60 seconds without
// answering, which two slow builds in a row can take on a busy machine.
function runCreate(args) {
  return new Promise((done) => {
    execFile(process.execPath, [AGON_CLI, "create", ...args], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26 },
      (error, stdout, stderr) => done({ status: error ? error.code ?? 1 : 0, stdout, stderr }));
  });
}

async function create(payload) {
  const { buildArgv } = await import("../../packages/adapters-cli/src/mcp/tools/shared.mjs");
  const { authoringSpec } = await import("../../packages/adapters-cli/src/mcp/tools/authoring.mjs");
  const outDir = mkdtempSync(join(tmpdir(), "agon-tactic-"));
  try {
    const result = await runCreate(
      buildArgv({ ...payload, outDir, runId: "tactic_probe", createdAt: "2026-10-18T00:00:00.000Z" }, authoringSpec));
    const read = (name) => JSON.parse(readFileSync(join(outDir, name), "utf8"));
    return {
      status: result.status,
      output: `${result.stderr || ""}${result.stdout || ""}`,
      summary: result.status === 0 ? JSON.parse(result.stdout.trim().split("\n").pop()) : null,
      spec: result.status === 0 ? read("spec.json") : null,
      initialState: result.status === 0 ? read("initial-state.json") : null,
      receipt: result.status === 0 ? read("budget-receipt.json") : null,
    };
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

const level = { room: ["size=medium;count=2"], warden: ["count=2;motivation=defending"] };

test("agon_create tactics reach the BuildSpec and each one is reported", async () => {
  const result = await create({ ...level, tactics: ["ambush;guards=1", "retinue;size=1"], seed: 7 });
  assert.equal(result.status, 0, result.output);
  const tactics = [{ tactic: "ambush", params: { guards: 1 } }, { tactic: "retinue", params: { size: 1 } }];
  assert.deepEqual(result.spec.plan.hints.tactics, tactics);
  assert.deepEqual(result.summary.tactics, tactics);
  assert.equal(result.summary.seed, 7);
  assert.equal(result.spec.configurator.inputs.levelGen.seed, 7);
  // #398 compiles ambush with the first warden; #400 gives the other a one-minion retinue.
  const tacticRows = result.summary.placementReport.filter((row) => row.tactic);
  assert.deepEqual(tacticRows.map(({ tactic, applied }) => [tactic, applied]), [["ambush", true], ["retinue", true]]);
  assert.equal(tacticRows[1].minions.length, 1);
  assert.ok(result.initialState.actors.some((actor) => actor.id === tacticRows[1].minions[0].id), "the minion is in the level");
});

test("no barrier is built on a minefield's safe line (#1027)", async () => {
  // Seed 910170 caged a pickup across the line's first two cells; its neighbours are the control.
  // Seeds 4 and 13 of the small level put a divider on it.
  let barriers = 0;
  const caged = { room: ["size=medium;count=3"], budgetTokens: 20000, tactics: ["minefield;hazards=6;range=2"],
    delver: ["count=1;id=hero;affinity=fire;motivation=user_controlled"],
    warden: ["count=2;id=foe;affinity=water;motivation=stationary"],
    resource: ["id=l1;permanenceMode=consumable;vital=health;delta=5", "id=l2;permanenceMode=consumable;vital=mana;delta=5"] };
  const divided = { room: ["size=small;count=4"], budgetTokens: 20000, tactics: ["minefield;hazards=3"],
    delver: ["count=1;id=hero;affinity=fire;motivation=user_controlled"] };
  const levels = [...[910170, 910171, 910172].map((seed) => ({ ...caged, seed })), ...[4, 5, 13].map((seed) => ({ ...divided, seed }))];
  for (const { seed, ...rest } of levels) {
    const result = await create({ ...rest, seed });
    assert.equal(result.status, 0, result.output);
    const row = result.summary.placementReport.find((entry) => entry.tactic === "minefield");
    assert.equal(row.applied, true, row.note);
    const line = new Set(row.safeLine.cells.map(({ x, y }) => `${x},${y}`));
    const built = result.initialState.actors.filter((actor) => actor.id.startsWith("barrier_"));
    barriers += built.length;
    assert.deepEqual(built.filter(({ position }) => line.has(`${position.x},${position.y}`)).map(({ id }) => id), [], `seed ${seed}`);
  }
  assert.ok(barriers > 0, "the levels have barriers to keep off the line");
});

test("a minefield needs no authored hazard: the tactic brings its own hazard share (#418)", async () => {
  const result = await create({ room: ["size=medium;count=3"], resource: ["permanenceMode=consumable;vital=health;delta=5"],
    delver: ["count=1;affinity=wind;motivation=exploring"], tactics: ["minefield;hazards=3"], seed: 4 });
  assert.equal(result.status, 0, result.output);
  const row = result.summary.placementReport.find((entry) => entry.tactic === "minefield");
  assert.equal(row.applied, true, row.note);
  assert.equal(row.hazards.length, 3);
  assert.ok(row.safeLine.length >= 2 && typeof row.room === "string", JSON.stringify(row.safeLine));
  for (const { id } of row.hazards) {
    assert.ok(result.initialState.actors.some((actor) => actor.id === id), `${id} is in the level`);
  }
});

test("a shrine is a restoring hazard in the level, priced by the Allocator from the hazard share (#486)", async () => {
  const result = await create({ room: ["size=medium;count=3"], delver: ["count=1;affinity=wind;motivation=exploring"],
    tactics: ["shrine"], seed: 4 });
  assert.equal(result.status, 0, result.output);
  const row = result.summary.placementReport.find((entry) => entry.tactic === "shrine");
  assert.equal(row.applied, true, row.note);
  const [shrine] = row.shrines;
  assert.ok(["growth", "fortify", "light"].includes(shrine.kind), shrine.kind);
  const hazard = result.initialState.actors.find((actor) => actor.id === shrine.id);
  assert.ok(hazard, `${shrine.id} is in the level`);
  assert.ok(hazard.affinities.some((pair) => pair.kind === shrine.kind && pair.expression === "emit"), JSON.stringify(hazard.affinities));
  const lines = result.receipt.lineItems.filter((line) => line.subjectRef?.id === shrine.id);
  assert.ok(lines.length > 0 && lines.every((line) => line.status === "approved" && line.category === "hazards"), JSON.stringify(lines));
});

test("a torch is a cheap light hazard in the level, priced from the hazard share (#906)", async () => {
  const result = await create({ room: ["size=medium;count=3"], delver: ["count=1;affinity=wind;motivation=exploring"],
    tactics: ["torch;wall=2;standing=1"], seed: 4 });
  assert.equal(result.status, 0, result.output);
  const row = result.summary.placementReport.find((entry) => entry.tactic === "torch");
  assert.equal(row.applied, true, row.note);
  assert.equal(row.hazards.length, 3);
  for (const { id } of row.hazards) {
    const hazard = result.initialState.actors.find((actor) => actor.id === id);
    assert.ok(hazard, `${id} is in the level`);
    assert.ok(hazard.affinities.some((pair) => pair.kind === "light" && pair.expression === "emit"));
    assert.ok(["wall", "standing"].includes(hazard.fixture), "the fixture role reaches the level");
    const lines = result.receipt.lineItems.filter((line) => line.subjectRef?.id === id);
    assert.ok(lines.length > 0 && lines.every((line) => line.status === "approved" && line.category === "hazards"), JSON.stringify(lines));
  }
});

test("the same tactics and seed rebuild the same level", async () => {
  const first = await create({ ...level, tactics: ["ambush"], seed: 11 });
  const second = await create({ ...level, tactics: ["ambush"], seed: 11 });
  assert.equal(first.status, 0, first.output);
  assert.deepEqual(second.initialState, first.initialState);
});

// #977: the roles the report names are the ones the level carries for a client to draw.
test("a warden's retinue carries its roles in the level", async () => {
  const result = await create({ ...level, tactics: ["retinue;size=3"], seed: 7 });
  assert.equal(result.status, 0, result.output);
  const { minions } = result.summary.placementReport.find((row) => row.tactic === "retinue");
  assert.ok(minions.length > 0);
  const roles = Object.fromEntries(Object.entries(result.initialState.presentation)
    .filter(([, entry]) => entry.minionRole !== undefined).map(([id, entry]) => [id, entry.minionRole]));
  assert.deepEqual(roles, Object.fromEntries(minions.map(({ id, role }) => [id, role])));
});

test("a tactic without a seed draws one and reports it", async () => {
  const result = await create({ ...level, tactics: ["retinue"] });
  assert.equal(result.status, 0, result.output);
  assert.ok(Number.isSafeInteger(result.summary.seed) && result.summary.seed >= 0, String(result.summary.seed));
  assert.equal(result.spec.configurator.inputs.levelGen.seed, result.summary.seed);
});

test("a build without tactics or a seed reports neither", async () => {
  const result = await create(level);
  assert.equal(result.status, 0, result.output);
  assert.equal("tactics" in result.summary, false);
  assert.equal("seed" in result.summary, false);
  assert.equal("tactics" in result.spec.plan.hints, false);
});

test("an unknown tactic or a bad seed is refused with a reason", async () => {
  const unknown = await create({ ...level, tactics: ["flank"] });
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.output, /unknown tactic "flank".*ambush, retinue, minefield/);
  const cli = await runCreate(["--room", "size=small;count=1", "--seed", "-3"]);
  assert.notEqual(cli.status, 0);
  assert.match(`${cli.stderr}${cli.stdout}`, /--seed/);
});

// #1002: these were refused on every seed, because a torch or shrine asked for the exit approach.
test("torch, two shrines and auto build in a level of one small room", async () => {
  const small = { room: ["size=small;count=1"], delver: ["count=1;affinity=fire;motivation=user_controlled"], budgetTokens: 60000 };
  for (const tactic of ["torch", "shrine;count=2", "auto"]) {
    for (const seed of [0, 1, 2]) {
      const result = await create({ ...small, tactics: [tactic], seed });
      assert.equal(result.status, 0, `${tactic}, seed ${seed}: ${result.output}`);
      const rows = result.summary.placementReport.filter((row) => ["torch", "shrine"].includes(row.tactic));
      assert.ok(rows.length > 0 && rows.every((row) => row.applied && row.hazards.length > 0), `${tactic}, seed ${seed}`);
    }
  }
});

// ## TODO: Test Permutations
// - `agon configure --tactic` carries the same list
// - --dry-run with a tactic still validates the tactic list
// - a tactic param that is a word stays a string in the plan

// #651: with a budget, the Director grows the seeded sizes toward the pools; the mix is the seed's.
function assertSeededMix(actual, picked) {
  assert.deepEqual(actual.map((entry) => entry.tactic), picked.map((entry) => entry.tactic));
  actual.forEach((entry, index) => Object.entries(picked[index].params || {}).forEach(([name, size]) =>
    assert.ok(entry.params[name] >= size, `${entry.tactic} ${name} ${entry.params[name]} grew from ${size}`)));
}

test("auto shares the tiles of a small level instead of refusing it, and says what it left out (#1041)", async () => {
  const full = { room: ["size=small;count=1"], delver: ["count=1;affinity=fire;motivation=user_controlled"],
    warden: ["count=2;affinity=water;motivation=defending"], budgetTokens: 60000, tactics: ["auto"],
    resource: ["id=r1;affinity=growth;expression=emit;stacks=2;mana=40", "id=r2;affinity=growth;expression=emit;stacks=2;mana=40"] };
  let shortened = 0;
  // The last two leave wardens no tactic names to seat, one of them beside a pickup the build would cage.
  const crowd = { ...full, warden: ["count=5;affinity=water;motivation=defending"], seed: 0 };
  const levels = [...[0, 1, 2, 3, 4].map((seed) => ({ ...full, seed })), { ...crowd, resource: [] }, { ...crowd, resource: full.resource.slice(0, 1) }];
  for (const { seed, ...level } of levels) {
    const result = await create({ ...level, seed });
    assert.equal(result.status, 0, `seed ${seed}: ${result.output}`);
    const short = result.summary.placementReport.filter((row) => /the level has tiles for \d+ of \d+/.test(row.note ?? ""));
    shortened += short.length;
    const inLevel = new Set(result.initialState.actors.map(({ id }) => id));
    const claimed = result.summary.placementReport.flatMap((row) => [...(row.minions ?? []), ...(row.hazards ?? [])]);
    assert.deepEqual(claimed.filter(({ id }) => !inLevel.has(id)), [], "a row names only what was built");
  }
  assert.ok(shortened > 0, "some seed asks for more than the level holds");
});

test("tactics [\"auto\"]: the Director picks the mix from the seed, recorded and rebuilt by --seed (#401)", async () => {
  const payload = { room: ["size=medium;count=3"], resource: ["permanenceMode=consumable;vital=health;delta=5"],
    warden: ["count=3;motivation=defending"], tactics: ["auto"], seed: 11 };
  const first = await create(payload);
  assert.equal(first.status, 0, first.output);
  const { createDirectorPersona } = await import("../../packages/runtime/src/personas/director/controller.js");
  const picked = createDirectorPersona({ clock: () => "2026-10-18T00:00:00.000Z" }).pickSeededTactics(11, { wardens: 3, resources: 1 });
  assertSeededMix(first.summary.tactics, picked);
  assert.deepEqual(first.spec.plan.hints.tactics, first.summary.tactics);
  assert.equal(first.summary.seed, 11);
  // The recorded list, given back with the same seed, builds the same level.
  const again = await create({ ...payload, tactics: first.summary.tactics.map(({ tactic, params }) =>
    [tactic, ...Object.entries(params || {}).map(([k, v]) => `${k}=${v}`)].join(";")) });
  assert.equal(again.status, 0, again.output);
  assert.deepEqual(again.initialState, first.initialState);
});

test("tactics [\"auto\", ...]: auto stands alone (#401)", async () => {
  const result = await create({ ...level, tactics: ["auto", "retinue"], seed: 1 });
  assert.notEqual(result.status, 0);
  assert.match(result.output, /auto.*can't be combined/);
});

// #402: `--tactic llm` — the model's plan, checked; any failure falls back to the seeded plan.
const llmLevel = { room: ["size=medium;count=3"], resource: ["permanenceMode=consumable;vital=health;delta=5"],
  warden: ["count=2;motivation=defending"], seed: 5 };

test("tactics [\"llm\"] with a recorded reply: the model's plan decides and is recorded (#402)", async () => {
  const result = await create({ ...llmLevel, tactics: ["llm"], tacticFixture: join(ROOT, "tests/fixtures/llm/tactic-plan-valid.json") });
  assert.equal(result.status, 0, result.output);
  const plan = [{ tactic: "retinue", params: { size: 2 } }, { tactic: "minefield", params: { hazards: 3 } }];
  assert.deepEqual(result.summary.tactics, plan);
  assert.equal(result.summary.tacticPlan.decidedBy, "llm");
  assert.deepEqual(result.summary.tacticPlan.response, plan);
  // Replay needs no model: the recorded list and seed rebuild the level.
  const replay = await create({ ...llmLevel, tactics: ["retinue;size=2", "minefield;hazards=3"] });
  assert.equal(replay.status, 0, replay.output);
  assert.deepEqual(replay.initialState, result.initialState);
});

test("tactics [\"llm\"] with an invalid reply or no model falls back to the seeded plan (#402)", async () => {
  const { createDirectorPersona } = await import("../../packages/runtime/src/personas/director/controller.js");
  const seeded = createDirectorPersona({ clock: () => "2026-10-18T00:00:00.000Z" }).pickSeededTactics(5, { wardens: 2, resources: 1 });
  const invalid = await create({ ...llmLevel, tactics: ["llm"], tacticFixture: join(ROOT, "tests/fixtures/llm/tactic-plan-invalid.json") });
  assert.equal(invalid.status, 0, invalid.output);
  assertSeededMix(invalid.summary.tactics, seeded);
  assert.equal(invalid.summary.tacticPlan.decidedBy, "seeded");
  assert.match(invalid.summary.tacticPlan.reasons.join(";"), /unknown tactic "flank"/);
  assert.deepEqual(invalid.summary.tacticPlan.response, [{ tactic: "flank" }]);
  const offline = await create({ ...llmLevel, tactics: ["llm"] });
  assert.equal(offline.status, 0, offline.output);
  assertSeededMix(offline.summary.tactics, seeded);
  assert.match(offline.summary.tacticPlan.reasons[0], /no model/);
});

// #473: objects the tactics seat (minions, guards) with a lasting field keep it off the level's
// resources and hazards, as #403 does between objects; the playtest long-haul level with
// `--tactic auto` destroyed a resource on turn 1 for seeds 1 and 6.
// `auto` stands alone, so the scenario's own `--tactic <name>` pairs are dropped.
function withoutTactics(args) {
  return args.filter((arg, i) => arg !== "--tactic" && args[i - 1] !== "--tactic");
}

test("tactic-seated emitters keep their fields off resources and hazards (#473)", async () => {
  const { loadPlaytestScenarios, scenarioArgs } = await import("../../packages/adapters-cli/src/cli/playtest-scenarios.mjs");
  const scenario = loadPlaytestScenarios().scenarios.find((entry) => entry.id === "long-haul");
  for (const seed of [1, 6]) {
    const outDir = mkdtempSync(join(tmpdir(), "agon-tactic-reach-"));
    try {
      const result = await runCreate(["--out-dir", outDir, "--run-id", "reach",
        "--created-at", "2026-10-24T00:00:00.000Z", ...withoutTactics(scenarioArgs(scenario, seed)), "--tactic", "auto", "--seed", String(seed)]);
      assert.equal(result.status, 0, `${result.stderr}${result.stdout}`);
      const { actors, presentation = {} } = JSON.parse(readFileSync(join(outDir, "initial-state.json"), "utf8"));
      // Resources and hazards only: barriers are actors too now, but a field reaching a
      // barrier is play (a destroyable wall), not the #473 turn-1 resource loss.
      const objects = actors.filter((actor) => actor.capabilities?.canMove === false && (actor.motivations ?? []).length === 0
        && ["resource", "hazard"].includes(presentation[actor.id]?.category));
      assert.ok(objects.length > 0, `seed ${seed}: the level has resources or hazards to check`);
      for (const source of actors.filter((actor) => !objects.includes(actor))) {
        const reach = Math.max(0, ...(source.affinities || [])
          .filter((entry) => entry.expression === "emit" || entry.expression === "draw").map((entry) => entry.stacks));
        if (reach === 0) continue;
        for (const object of objects) {
          const gap = Math.max(Math.abs(object.position.x - source.position.x), Math.abs(object.position.y - source.position.y));
          assert.ok(gap > reach, `seed ${seed}: ${source.id} (reach ${reach}) at ${JSON.stringify(source.position)} reaches ${object.id} at ${JSON.stringify(object.position)}`);
        }
      }
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }
}, 480_000); // two long-haul `agon create` runs: ~30s alone, over 60s under the full suite's load
