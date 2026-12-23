/**
 * ui-ascii is terminal IO over the runtime play session. Keys map to intents,
 * the controller turns intents into session calls, and the screen lays out what
 * the session returns. Everything here runs without a terminal.
 */
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, mkdirSync, copyFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const { intentForKey, splitKeys, INTENT } = require("../../packages/ui-ascii/src/keymap.js");
const {
  BUNDLED_LEVELS_DIR,
  listBundledLevels,
  loadBundledLevel,
  loadBundledLevels,
  loadLevelFromRunDir,
} = require("../../packages/ui-ascii/src/levels.js");
const { battleLines, createGame, vitalChangeLine } = require("../../packages/ui-ascii/src/game.js");
const { affinityLines, exhaustedAffinityNote, hudLine, overlayActors, paintBoardRow, renderScreen, xterm256Index } = require("../../packages/ui-ascii/src/screen.js");
const { GAME_COLOR_PALETTE } = require("../../packages/runtime/src/contracts/game-elements.js");
const { ASCII_ENTITY_GLYPHS } = require("../../packages/runtime/src/render/visualization-snapshot.js");
const { parseArgs, resolveLevels, runScripted } = require("../../packages/ui-ascii/src/cli.mjs");
const { colorDepth, resolveColor, shouldUseColor } = require("../../packages/ui-ascii/src/terminal.js");
const { createPlaySession } = require("../../packages/runtime/src/runner/play-session.js");
const { buildUnifiedLevel, viableVitals } = require("../fixtures/ui-ascii/unified-level.mjs");

const ROOT = resolve(__dirname, "../..");
const CLI = resolve(ROOT, "packages/ui-ascii/src/cli.mjs");
const GENERATE_LEVELS = resolve(ROOT, "scripts/ui-ascii/generate-levels.mjs");
// Hand-written levels with a known shape, for tests that assert exact rows.
// The bundled levels are `agon create` output, so their shape is the Configurator's.
const FIXTURE_LEVELS_DIR = resolve(ROOT, "tests/fixtures/ui-ascii/levels");
const fixtureLevel = (name) => loadBundledLevel(name, FIXTURE_LEVELS_DIR);
const fixtureLevels = () => loadBundledLevels(FIXTURE_LEVELS_DIR);
// first-steps fixture: from the spawn approach (1,1) onto the exit (8,7), then wait out the dwell.
// The rests in it date from #273 (stamina only on a turn without a move); since #407 stamina
// regenerates every tick, so they are just waits.
const FIRST_STEPS_SOLUTION = "dd.ss.dd.ss.ss.dd.d.";

/** Move along `path`, resting a turn first whenever the player cannot pay for the step. */
async function walk(session, path, onMove = () => {}) {
  for (const direction of path) {
    for (let waits = 0; (session.view().player.vitals.find((vital) => vital.key === "stamina")?.current ?? 0) < 1; waits += 1) {
      // A defeated player never recovers stamina, nor does one a field drains faster than it
      // regenerates: fail rather than wait forever.
      assert.equal((await session.act({ kind: "wait" })).status.defeated, false, "the player was defeated");
      assert.ok(waits < 50, `the player's stamina never came back at ${JSON.stringify(session.view().player.position)}`);
    }
    onMove(await session.act({ kind: "move", params: { direction } }), direction);
  }
}

/** The actor the play session seats as the player: its `user_controlled` delver. */
function playerOf(level) {
  return level.initialState.actors.find((actor) => actor.motivations.includes("user_controlled"))
    ?? level.initialState.actors.find((actor) => level.initialState.presentation[actor.id].category === "delver");
}

function solve(level, { othersAreWalls = true, target } = {}) {
  // Breadth-first over the level's terrain, then replayed through the real
  // session: this proves each bundled level is winnable under core's rules, not
  // under the search's. The goal is the exit terrain unless a target is given.
  const { width, height, terrain } = level.simConfig.layout.data;
  const at = (p) => (p.x < 0 || p.y < 0 || p.x >= width || p.y >= height ? "wall" : terrain[p.y * width + p.x]);
  const player = playerOf(level);
  const start = player.position;
  let goal = target;
  if (!goal) {
    const index = terrain.indexOf("exit");
    goal = { x: index % width, y: Math.trunc(index / width) };
  }
  // Traps are passable (a destroyable trap does not block a route), but a sensible
  // player walks round them rather than through them, so the search does too. Where the
  // level allows it the search also keeps out of each trap's reach (#370: traps are seated
  // apart now, so their fields no longer cancel or destroy each other on tick 1, and one
  // that drains stamina faster than it comes back pins a player who stops beside it).
  const isTrap = (actor) => level.initialState.presentation?.[actor.id]?.category === "hazard";
  const others = othersAreWalls
    ? level.initialState.actors.filter((actor) => actor.id !== player.id && (actor.capabilities.blocksMovement || isTrap(actor)))
    : [];
  const occupied = new Set(others.map((actor) => `${actor.position.x},${actor.position.y}`));
  occupied.delete(`${goal.x},${goal.y}`); // a trap that is the goal is walked onto
  const reach = (actor) => Math.max(0, ...(actor.affinities || []).map((entry) => entry.stacks ?? 1));
  const inReach = (p) => others.some((actor) => isTrap(actor)
    && !(actor.position.x === goal.x && actor.position.y === goal.y)
    && Math.max(Math.abs(actor.position.x - p.x), Math.abs(actor.position.y - p.y)) <= reach(actor));
  const steps = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
  const key = (p) => `${p.x},${p.y}`;
  // Fewest steps inside a trap's reach first, then fewest steps (a two-cost breadth-first search).
  const prev = new Map([[key(start), null]]);
  const cost = new Map([[key(start), [0, 0]]]);
  const better = (left, right) => !right || left[0] < right[0] || (left[0] === right[0] && left[1] < right[1]);
  const queue = [start];
  while (queue.length) {
    queue.sort((left, right) => (better(cost.get(key(left)), cost.get(key(right))) ? -1 : 1));
    const here = queue.shift();
    if (here.x === goal.x && here.y === goal.y) break;
    const [exposed, length] = cost.get(key(here));
    for (const [direction, [dx, dy]] of Object.entries(steps)) {
      const next = { x: here.x + dx, y: here.y + dy };
      if (!["floor", "exit"].includes(at(next)) || occupied.has(key(next))) continue;
      const nextCost = [exposed + (inReach(next) ? 1 : 0), length + 1];
      if (!better(nextCost, cost.get(key(next)))) continue;
      if (!cost.has(key(next))) queue.push(next);
      cost.set(key(next), nextCost);
      prev.set(key(next), { at: here, direction });
    }
  }
  const path = [];
  for (let link = prev.get(key(goal)); link; link = prev.get(key(link.at))) path.unshift(link.direction);
  return { level, path };
}

test("keys map to intents: arrows, WASD, vi keys, diagonals, wait, quit", () => {
  assert.deepEqual(intentForKey("\u001b[A"), { type: INTENT.MOVE, direction: "north" });
  assert.deepEqual(intentForKey("a"), { type: INTENT.MOVE, direction: "west" });
  assert.deepEqual(intentForKey("j"), { type: INTENT.MOVE, direction: "south" });
  assert.deepEqual(intentForKey("n"), { type: INTENT.MOVE, direction: "southeast" });
  assert.deepEqual(intentForKey("."), { type: INTENT.WAIT });
  assert.deepEqual(intentForKey("\u0003"), { type: INTENT.QUIT });
  assert.deepEqual(intentForKey("\r"), { type: INTENT.NEXT_LEVEL });
  assert.deepEqual(intentForKey("z"), { type: INTENT.RAISE }); // #460
  assert.deepEqual(intentForKey("v"), { type: INTENT.INSPECT }); // #497
  assert.deepEqual(intentForKey("e"), { type: INTENT.WATCH }); // #519
  assert.equal(intentForKey("t"), null);
  assert.equal(intentForKey(""), null);
});

test("a chunk of input splits into keys with escape sequences kept whole", () => {
  assert.deepEqual(splitKeys("d\u001b[Bq"), ["d", "\u001b[B", "q"]);
  assert.deepEqual(splitKeys("\u001b"), ["\u001b"]);
});

test("bundled levels list in play order and every one loads and is winnable", async () => {
  assert.deepEqual(listBundledLevels(), ["first-steps", "long-way-round", "trap-rooms", "warden-hall"]);
  for (const name of listBundledLevels()) {
    const level = loadBundledLevel(name);
    // With other actors taking turns the replay is no longer a fixed script,
    // so only levels where nothing else moves are replayed move for move. The
    // Configurator posts the first warden on the exit approach; the level is
    // winnable once it moves off, so the search ignores other actors here.
    if (level.initialState.actors.some((actor) => actor.id !== playerOf(level).id && actor.capabilities.canMove)) {
      assert.ok(solve(level, { othersAreWalls: false }).path.length > 0, `${name} has a path to its exit`);
      assert.match((await createPlaySession(level)).playerActorId, /delver/, `${name} plays the delver`);
      continue;
    }
    const { path } = solve(level);
    assert.ok(path.length > 0, `${name} has a path to its exit`);
    const session = await createPlaySession(level);
    await walk(session, path, (result, direction) => assert.equal(result.accepted.length, 1, `${name}: ${direction} ${JSON.stringify(result.rejected)} ${JSON.stringify(result.status)}`));
    assert.equal((await session.act({ kind: "wait" })).status.exited, true, `${name} exits`);
  }
});

test("bundled levels are exactly what `agon create` makes from their recipes", () => {
  const result = spawnSync(process.execPath, [GENERATE_LEVELS, "--check"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});

test("bundled and fixture levels are versioned artifacts", () => {
  for (const { simConfig, initialState } of [...loadBundledLevels(), ...fixtureLevels()]) {
    assert.equal(simConfig.schema, "agon/SimConfigArtifact");
    assert.equal(initialState.schema, "agon/InitialStateArtifact");
    assert.equal(simConfig.schemaVersion, 1);
    assert.equal(initialState.simConfigRef.id, simConfig.meta.id);
  }
});

// The Configurator floors every authored actor to ACTOR_VIABILITY_FLOOR
// (applyActorViabilityFloor). Fixture levels are hand-written artifacts that
// never pass through it, so they must already sit at or above the floor too.
// The floor is for the characters that walk the level (delvers, wardens);
// traps and other fixed actors carry only the vitals their preset gives them.
test("every actor in a bundled or fixture level meets the actor viability floor", () => {
  const { ACTOR_VIABILITY_FLOOR } = require("../../packages/runtime/src/contracts/domain-constants.js");
  for (const { name, initialState } of [...loadBundledLevels(), ...fixtureLevels()]) {
    for (const actor of initialState.actors.filter((entry) => entry.capabilities.canMove)) {
      for (const [key, floor] of Object.entries(ACTOR_VIABILITY_FLOOR)) {
        const vital = actor.vitals[key];
        assert.ok(vital.max >= floor.max, `${name}/${actor.id} ${key}.max ${vital.max} < ${floor.max}`);
        assert.ok(vital.current >= floor.max, `${name}/${actor.id} ${key}.current ${vital.current} < ${floor.max}`);
        assert.ok(vital.regen >= floor.regen, `${name}/${actor.id} ${key}.regen ${vital.regen} < ${floor.regen}`);
      }
    }
  }
});

test("an unknown bundled level is refused with the list of real ones", () => {
  assert.throws(() => loadBundledLevel("nope"), /Unknown level "nope".*first-steps/);
});

test("a level loads from an agon run directory's build artifacts", () => {
  const runDir = mkdtempSync(join(tmpdir(), "ui-ascii-run-"));
  try {
    mkdirSync(join(runDir, "create"));
    copyFileSync(join(FIXTURE_LEVELS_DIR, "first-steps.sim-config.json"), join(runDir, "create", "sim-config.json"));
    copyFileSync(join(FIXTURE_LEVELS_DIR, "first-steps.initial-state.json"), join(runDir, "create", "initial-state.json"));
    const level = loadLevelFromRunDir(runDir);
    assert.equal(level.simConfig.meta.id, "sim_config_first-steps");
    assert.throws(() => loadLevelFromRunDir(join(runDir, "missing")), /No sim-config.json/);
    // `agon create --out-dir` writes the pair at the top level.
    // `agon create --out-dir` output, as the bundled levels are.
    copyFileSync(join(BUNDLED_LEVELS_DIR, "long-way-round.sim-config.json"), join(runDir, "sim-config.json"));
    copyFileSync(join(BUNDLED_LEVELS_DIR, "long-way-round.initial-state.json"), join(runDir, "initial-state.json"));
    assert.equal(loadLevelFromRunDir(runDir).simConfig.layout.kind, loadBundledLevel("long-way-round").simConfig.layout.kind);
    assert.equal(loadLevelFromRunDir(runDir).simConfig.meta.runId, "long-way-round");
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

test("playing first-steps through the controller escapes, then Enter loads the next level", async () => {
  const game = await createGame({ levels: fixtureLevels() });
  await runScripted(game, FIRST_STEPS_SOLUTION);
  assert.equal(game.state().status.exited, true);
  assert.equal(game.state().turns, FIRST_STEPS_SOLUTION.length);
  await game.handle({ type: INTENT.NEXT_LEVEL });
  assert.equal(game.state().levelName, "long-way-round");
  assert.equal(game.state().turns, 0);
});

test("Enter does nothing before the exit, and after the last level says so", async () => {
  const levels = [fixtureLevel("first-steps")];
  const game = await createGame({ levels });
  await game.handle({ type: INTENT.NEXT_LEVEL });
  assert.equal(game.state().levelName, "first-steps");
  await runScripted(game, `${FIRST_STEPS_SOLUTION}\r`);
  assert.equal(game.state().finished, true);
  assert.match(game.screen(), /last level/);
});

test("a wall bump shows a message and costs a turn; restart resets the level", async () => {
  const game = await createGame({ levels: fixtureLevels(), fog: false });
  await game.handle(intentForKey("k"));
  assert.equal(game.state().turns, 1);
  assert.match(game.screen(), /A wall blocks the way\./);
  await runScripted(game, "dd");
  assert.equal(game.state().turns, 3);
  await game.handle({ type: INTENT.RESTART });
  assert.equal(game.state().turns, 0);
  assert.match(game.screen(), /S@\.\.│/);
});

test("each vital shows its regen after current/max, on the screen and the hud line", async () => {
  const { simConfig, initialState } = fixtureLevel("first-steps");
  const player = initialState.actors.find((actor) => actor.motivations?.includes("user_controlled")) ?? initialState.actors[0];
  player.vitals.health = { current: 7, max: 10, regen: 3 };
  const view = (await createPlaySession({ simConfig, initialState })).view();
  assert.match(renderScreen({ view, levelName: "first-steps" }), /HP █+░+ 7\/10 \(\+3\)/);
  assert.match(hudLine(view), /HP 7\/10 \(\+3\)/);
  for (const vital of view.player.vitals.filter((entry) => entry.max > 0)) {
    assert.match(hudLine(view), new RegExp(`${vital.label} ${vital.current}/${vital.max} \\(\\+${vital.regen}\\)`));
  }
});

test("quit is reported to the caller, not acted on", async () => {
  const game = await createGame({ levels: loadBundledLevels() });
  assert.deepEqual(await game.handle({ type: INTENT.QUIT }), { quit: true });
  assert.deepEqual(await game.handle(null), { quit: false });
});

test("the screen shows the board, present vitals only, tick, turns and the status hint", async () => {
  const session = await createPlaySession(fixtureLevel("first-steps"));
  const screen = renderScreen({ view: session.view(), levelName: "first-steps", levelCount: 2 });
  assert.match(screen, /first-steps \(1\/2\)/);
  assert.match(renderScreen({ view: session.view(), levelName: "first-steps", grade: "C" }), /^Agon — first-steps \(grade C\) \(1\/1\)$/m,
    "a graded level names its grade in the header (#422)");
  assert.match(screen, /^ {2}S@\.\.│\.\.\.│$/m);
  assert.match(screen, /HP █+ 10\/10/);
  assert.match(screen, /MP █+ 10\/10/);
  assert.match(screen, /Tick 0 {3}Turns 0/);
  assert.match(screen, /Find the exit/);
  assert.doesNotMatch(screen, /\u001b\[/, "no ANSI unless colour is asked for");
  const colored = renderScreen({ view: session.view(), levelName: "x", color: true });
  assert.match(colored, /\u001b\[38;2;/);
});

test("cli arguments parse, and bad ones are errors", () => {
  assert.deepEqual(parseArgs(["--level", "long-way-round", "--no-color"]), { color: false, fog: true, level: "long-way-round" });
  assert.deepEqual(parseArgs(["--", "--level", "warden-hall"]), { color: true, fog: true, level: "warden-hall" }, "pnpm's -- separator is ignored");
  assert.equal(parseArgs(["--no-fog"]).fog, false);
  assert.throws(() => parseArgs(["--level"]), /needs a value/);
  assert.throws(() => parseArgs(["--bogus"]), /Unknown option/);
  assert.equal(resolveLevels({ level: "long-way-round" }).startIndex, 1);
  assert.equal(resolveLevels({ level: "warden-hall" }).startIndex, 3);
  assert.equal(parseArgs(["--keys", "", "--json"]).json, true);
  assert.throws(() => resolveLevels({ simConfigPath: "x.json" }), /required together/);
});

// #204: `--record` saves a played game; `--replay` re-runs it and play continues from there.
test("the cli records a game into a directory that does not exist yet", () => {
  const files = [
    "--sim-config", join(FIXTURE_LEVELS_DIR, "first-steps.sim-config.json"),
    "--initial-state", join(FIXTURE_LEVELS_DIR, "first-steps.initial-state.json"),
  ];
  const dir = mkdtempSync(join(tmpdir(), "agon-maze-record-nested-"));
  try {
    const capturePath = join(dir, "games", "saves", "capture.json");
    const recorded = spawnSync(process.execPath, [CLI, ...files, "--json", "--keys", "d", "--record", capturePath], { encoding: "utf8" });
    assert.equal(recorded.status, 0, recorded.stderr);
    const capture = JSON.parse(require("node:fs").readFileSync(capturePath, "utf8"));
    assert.equal(capture.schema, "agon/CapturedInputArtifact");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the cli records a game and replays it to the same place", () => {
  const files = [
    "--sim-config", join(FIXTURE_LEVELS_DIR, "first-steps.sim-config.json"),
    "--initial-state", join(FIXTURE_LEVELS_DIR, "first-steps.initial-state.json"),
  ];
  const dir = mkdtempSync(join(tmpdir(), "agon-maze-record-"));
  try {
    const half = FIRST_STEPS_SOLUTION.slice(0, 6);
    const capturePath = join(dir, "capture.json");
    const recorded = spawnSync(process.execPath, [CLI, ...files, "--json", "--keys", half, "--record", capturePath], { encoding: "utf8" });
    assert.equal(recorded.status, 0, recorded.stderr);
    const capture = JSON.parse(require("node:fs").readFileSync(capturePath, "utf8"));
    assert.equal(capture.schema, "agon/CapturedInputArtifact");
    assert.equal(capture.source.adapter, "player");
    assert.equal(capture.payload.commands.length, half.length);

    const replayed = spawnSync(process.execPath, [CLI, ...files, "--json", "--replay", capturePath], { encoding: "utf8" });
    assert.equal(replayed.status, 0, replayed.stderr);
    assert.deepEqual(JSON.parse(replayed.stdout), JSON.parse(recorded.stdout), "the replay ends where the recording did");

    const finished = spawnSync(process.execPath, [CLI, ...files, "--json", "--replay", capturePath,
      "--keys", FIRST_STEPS_SOLUTION.slice(6)], { encoding: "utf8" });
    assert.equal(finished.status, 0, finished.stderr);
    const payload = JSON.parse(finished.stdout);
    assert.equal(payload.status.exited, true);
    assert.equal(payload.turns, FIRST_STEPS_SOLUTION.length);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the cli plays a scripted game end to end, as text or JSON", () => {
  const files = [
    "--sim-config", join(FIXTURE_LEVELS_DIR, "first-steps.sim-config.json"),
    "--initial-state", join(FIXTURE_LEVELS_DIR, "first-steps.initial-state.json"),
  ];
  const result = spawnSync(process.execPath, [CLI, ...files, "--no-color", "--keys", FIRST_STEPS_SOLUTION], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /You escaped!/);
  const json = spawnSync(process.execPath, [CLI, ...files, "--json", "--keys", FIRST_STEPS_SOLUTION], { encoding: "utf8" });
  assert.equal(json.status, 0, json.stderr);
  const payload = JSON.parse(json.stdout);
  assert.equal(payload.ok, true);
  assert.equal(payload.turns, FIRST_STEPS_SOLUTION.length);
  assert.equal(payload.status.exited, true);
  assert.match(payload.screen, /You escaped!/);
  assert.doesNotMatch(payload.screen, /\u001b\[/, "JSON screens are plain unless --color forces it");
  const noKeys = spawnSync(process.execPath, [CLI, "--json"], { encoding: "utf8", input: "" });
  assert.equal(noKeys.status, 2);
  const noTty = spawnSync(process.execPath, [CLI], { encoding: "utf8", input: "" });
  assert.equal(noTty.status, 1);
  assert.match(noTty.stderr, /interactive terminal/);
});

test("the cli plays a level below the viability floor as written and warns about it", () => {
  const dir = mkdtempSync(join(tmpdir(), "agon-maze-floor-"));
  try {
    const vitals = viableVitals({ mana: 4 });
    const level = buildUnifiedLevel({ id: "weak_floor", tiles: ["#####", "#S.E#", "#####"],
      actors: [{ category: "delver", id: "delver_1", position: { x: 1, y: 1 }, motivations: ["user_controlled"], vitals }] });
    const { writeFileSync } = require("node:fs");
    writeFileSync(join(dir, "sim-config.json"), JSON.stringify(level.simConfig));
    writeFileSync(join(dir, "initial-state.json"), JSON.stringify(level.initialState));
    const files = ["--sim-config", join(dir, "sim-config.json"), "--initial-state", join(dir, "initial-state.json")];
    const json = spawnSync(process.execPath, [CLI, ...files, "--json", "--keys", ""], { encoding: "utf8" });
    assert.equal(json.status, 0, json.stderr);
    const message = "delver_1 mana max is 4, below the viability floor of 10.";
    // A hand-written level was never priced by the Allocator either, and says so (#279).
    const unpriced = "This level has no budget receipt, so it was not priced by the Allocator; build it with agon create to price it.";
    assert.deepEqual(JSON.parse(json.stdout).warnings, [unpriced, message]);
    assert.match(json.stderr, new RegExp(`warning: ${message.replace(/\./g, "\\.")}`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("other actors are drawn over the board rows with the snapshot's letters, never over the player", () => {
  const rows = ["#####", "#@..#", "#####"];
  const actors = [
    { id: "warden-1", role: "warden", position: { x: 3, y: 1 } },
    { id: "delver-2", role: "delver", position: { x: 2, y: 1 } },
    { id: "ghost", role: "warden", position: { x: 1, y: 1 } },
    { id: "lost", role: "warden", position: { x: 9, y: 9 } },
  ];
  assert.deepEqual(overlayActors(rows, actors, { x: 1, y: 1 }), ["#####", `#@${ASCII_ENTITY_GLYPHS.delver}${ASCII_ENTITY_GLYPHS.warden}#`, "#####"]);
  assert.equal(overlayActors(rows, undefined, null), rows, "no actors: the rows as-is");
});

test("the screen draws view.actors when the session reports them", async () => {
  const session = await createPlaySession(fixtureLevel("first-steps"));
  const view = { ...session.view(), actors: [{ id: "warden-1", role: "warden", position: { x: 3, y: 1 } }] };
  assert.match(renderScreen({ view, levelName: "first-steps" }), /^ {2}S@\.▴│\.\.\.│$/m);
});

const ansi = (hex, layer) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `\u001b[${layer};2;${r};${g};${b}m`;
};

test("in colour, board cells take the palette's tile fills and role colours", async () => {
  const session = await createPlaySession(fixtureLevel("first-steps"));
  const screen = renderScreen({ view: session.view(), levelName: "first-steps", color: true });
  assert.ok(screen.includes(ansi(GAME_COLOR_PALETTE.tiles.wall, 48)), "wall fill");
  assert.ok(screen.includes(ansi(GAME_COLOR_PALETTE.tiles.floor, 48)), "floor fill");
  assert.ok(screen.includes(`${ansi(GAME_COLOR_PALETTE.motivations.user_controlled, 38)}@`), "player colour");
  // Stripping the escapes leaves exactly the plain screen.
  const plain = renderScreen({ view: session.view(), levelName: "first-steps" });
  assert.equal(screen.replace(/\u001b\[[0-9;]*m/g, ""), plain);
});

test("a row is painted in runs and unstyled characters stay plain", () => {
  const styles = { "#": { fg: "#cccccc", bg: "#3b3237" } };
  assert.equal(paintBoardRow("##?", styles), `${ansi("#3b3237", 48)}${ansi("#cccccc", 38)}##\u001b[0m?`);
  assert.equal(paintBoardRow("??", styles), "??");
});

test("colour: on for a terminal, off for pipes, NO_COLOR and --no-color; --color forces it", () => {
  assert.equal(shouldUseColor({ color: true }, { isTTY: true, env: {} }), true);
  assert.equal(shouldUseColor({ color: true }, { isTTY: false, env: {} }), false);
  assert.equal(shouldUseColor({ color: true }, { isTTY: true, env: { NO_COLOR: "1" } }), false);
  assert.equal(shouldUseColor({ color: true }, { isTTY: true, env: { NO_COLOR: "" } }), true);
  assert.equal(shouldUseColor({ color: false }, { isTTY: true, env: {} }), false);
  assert.equal(shouldUseColor({ color: "always" }, { isTTY: false, env: { NO_COLOR: "1" } }), true);
  assert.equal(parseArgs(["--color"]).color, "always");
});

test("colour depth (#286): 24-bit only when the terminal says so or the output is captured", () => {
  assert.equal(colorDepth({ isTTY: true, env: { COLORTERM: "truecolor" } }), "truecolor");
  assert.equal(colorDepth({ isTTY: true, env: { COLORTERM: "24bit" } }), "truecolor");
  // macOS Terminal sets no COLORTERM and misreads 24-bit codes.
  assert.equal(colorDepth({ isTTY: true, env: { TERM_PROGRAM: "Apple_Terminal" } }), "256");
  assert.equal(colorDepth({ isTTY: false, env: {} }), "truecolor");
  assert.equal(resolveColor({ color: true }, { isTTY: true, env: {} }), "256");
  assert.equal(resolveColor({ color: true }, { isTTY: true, env: { NO_COLOR: "1" } }), false);
  assert.equal(resolveColor({ color: "always" }, { isTTY: false, env: {} }), "truecolor");
});

test("xterm-256 picks the nearest cube colour or grey", () => {
  assert.equal(xterm256Index(0, 0, 0), 16);
  assert.equal(xterm256Index(255, 255, 255), 231);
  assert.equal(xterm256Index(255, 0, 0), 196);
  assert.equal(xterm256Index(128, 128, 128), 244);
  assert.equal(xterm256Index(0x3b, 0x32, 0x37), 237);
});

test("a 256-colour screen has the same text and no 24-bit codes", async () => {
  const session = await createPlaySession(fixtureLevel("first-steps"));
  const screen = renderScreen({ view: session.view(), levelName: "first-steps", color: "256" });
  assert.match(screen, /\u001b\[48;5;\d+m/);
  assert.doesNotMatch(screen, /\u001b\[[34]8;2;/);
  const plain = renderScreen({ view: session.view(), levelName: "first-steps" });
  assert.equal(screen.replace(/\u001b\[[0-9;]*m/g, ""), plain);
});

test("warden-hall's wardens wander once the play session runs their turns", async (context) => {
  const session = await createPlaySession(loadBundledLevel("warden-hall"));
  const start = session.view().actors;
  // Other actors only act (and are only reported) with the persona-routed play
  // session from the enemy-turns PR; until it lands this level is solo.
  if (!Array.isArray(start)) return context.skip();
  const startById = new Map(start.map((actor) => [actor.id, actor.position]));
  // A wandering warden can step back onto its start, so any turn off it counts.
  const moved = new Set();
  for (let turn = 0; turn < 6; turn += 1) {
    await session.act({ kind: "wait" });
    for (const actor of session.view().actors) {
      const from = startById.get(actor.id);
      if (from && (from.x !== actor.position.x || from.y !== actor.position.y)) moved.add(actor.id);
    }
  }
  assert.ok(moved.size > 0, "at least one warden left its starting cell");
});

test("in colour, actors with an equipped affinity are filled with it; others keep their role colour", async () => {
  const { GAME_AFFINITY_COLOR_HEX } = require("../../packages/runtime/src/contracts/game-elements.js");
  const session = await createPlaySession(loadBundledLevel("warden-hall"));
  const view = {
    ...session.view(),
    actors: [
      { id: "warden-1", role: "warden", position: { x: 6, y: 5 }, affinities: [{ kind: "fire" }] },
      { id: "warden-3", role: "warden", position: { x: 9, y: 3 } },
    ],
  };
  assert.equal(view.player.affinity, "wind", "the authored equipped affinity reaches the view");
  const screen = renderScreen({ view, levelName: "warden-hall", color: true });
  assert.ok(screen.includes(`${ansi(GAME_AFFINITY_COLOR_HEX.wind, 48)}`), "player cell is the wind fill");
  assert.ok(screen.includes(`${ansi(GAME_AFFINITY_COLOR_HEX.fire, 48)}`), "fire warden cell");
  assert.ok(screen.includes(`${ansi(GAME_COLOR_PALETTE.actors.warden, 38)}▴`), "unaffiliated warden keeps its role colour");
  assert.equal(screen.replace(/\u001b\[[0-9;]*m/g, ""), renderScreen({ view, levelName: "warden-hall" }));
});

test("generated actors read as wardens from their id when role is unset", () => {
  const rows = ["#####", "#@..#", "#####"];
  const actors = [{ id: "card_warden_1-1", role: null, position: { x: 3, y: 1 } }];
  assert.deepEqual(overlayActors(rows, actors, { x: 1, y: 1 }), ["#####", `#@.${ASCII_ENTITY_GLYPHS.warden}#`, "#####"]);
});

test("trap-rooms draws each trap as H in its own affinity's fill, and a trap costs a vital", async () => {
  const { GAME_AFFINITY_COLOR_HEX } = require("../../packages/runtime/src/contracts/game-elements.js");
  const level = loadBundledLevel("trap-rooms");
  const session = await createPlaySession(level);
  const view = session.view();
  assert.ok(view.hazards.length > 0, "the level's hazards reach the view");
  const plain = renderScreen({ view, levelName: "trap-rooms" });
  const boardRows = plain.split("\n").slice(2, 2 + view.rows.length).map((row) => row.slice(2));
  for (const { position } of view.hazards) {
    assert.equal(boardRows[position.y][position.x], view.legend.glyphs.hazard, `trap at ${position.x},${position.y}`);
  }
  assert.match(plain, /Mind the traps \(☼\)/);
  const colored = renderScreen({ view, levelName: "trap-rooms", color: true });
  // The traps are of different kinds on purpose: no one affinity is the trap affinity.
  const kinds = new Set(view.hazards.map((hazard) => hazard.affinities[0].kind));
  assert.ok(kinds.size > 1, "the bundled traps are not all one kind");
  for (const kind of kinds) {
    assert.ok(colored.includes(`${ansi(GAME_AFFINITY_COLOR_HEX[kind], 48)}`), `a ${kind} trap takes the ${kind} fill`);
  }
  assert.equal(colored.replace(/\u001b\[[0-9;]*m/g, ""), plain);

  // Walk onto the first trap along a breadth-first path and let core apply it.
  const trap = view.hazards[0].position;
  const { path } = solve(level, { target: trap });
  // #353: a trap hits its own kind's vital first and spills into health, so watch every vital.
  const vitals = () => Object.fromEntries(session.view().player.vitals.map((vital) => [vital.key, vital.current]));
  const before = vitals();
  // Track the lowest of each vital on the way: regen heals between traps, and opposed
  // traps side by side cancel on each other's tiles, so the end tile alone can read full.
  const lowest = { ...before };
  await walk(session, path, () => { for (const [key, current] of Object.entries(vitals())) lowest[key] = Math.min(lowest[key], current); });
  assert.deepEqual(session.view().player.position, trap);
  assert.ok(Object.keys(before).some((key) => lowest[key] < before[key]), "the trap hurt");
});

test("the game plays under fog of war by default; --no-fog shows the whole map", async () => {
  const { PLAY_SIGHT } = require("../../packages/runtime/src/runner/play-session.js");
  const fogged = await createGame({ levels: [loadBundledLevel("trap-rooms")] });
  const screen = fogged.screen();
  const board = screen.split("\n").filter((line) => /^ {2}[#?.@SEH]/.test(line));
  assert.ok(board.some((line) => line.includes("?")), "unseen cells are ?");
  assert.ok(board.every((line) => !line.includes("☼")), "traps out of sight are hidden");
  assert.ok(board.some((line) => line.includes("@")));

  const clear = await createGame({ levels: [loadBundledLevel("trap-rooms")], fog: false });
  assert.doesNotMatch(clear.screen(), /\?{3}/);
  assert.match(clear.screen(), /H/);

  const seen = [];
  await createGame({
    levels: [fixtureLevel("first-steps")],
    createSession: async (args) => { seen.push(args.fog); return createPlaySession(args); },
  });
  assert.deepEqual(seen, [true], "the controller asks the play session for fog");
  assert.ok(Object.values(PLAY_SIGHT).includes("r"));
});

test("in colour, remembered cells are dimmed and unseen cells take the fog fill", async () => {
  const { asciiRememberedCellStyle, buildAsciiCellStyles } = require("../../packages/runtime/src/render/ascii-cell-style.js");
  const game = await createGame({ levels: [fixtureLevel("first-steps")] });
  await runScripted(game, "dd");
  const screen = game.screen({ color: true });
  const styles = buildAsciiCellStyles({ floor: ".", fog: "?" });
  const dim = asciiRememberedCellStyle(styles["."]);
  assert.ok(screen.includes(`${ansi(dim.bg, 48)}${ansi(dim.fg, 38)}`), "a remembered floor cell is dimmed");
  assert.ok(screen.includes(`${ansi(GAME_COLOR_PALETTE.tiles.fog, 48)}`), "unseen cells sit on the fog fill");
  const plain = game.screen();
  // Without colour there is no dimming, so remembered floor is drawn blank instead (#284).
  const stripped = screen.replace(/\u001b\[[0-9;]*m/g, "");
  assert.equal(stripped.length, plain.length, "colour adds escapes, and the plain screen keeps every cell");
  assert.ok([...plain].every((char, i) => char === stripped[i] || (char === " " && stripped[i] === ".")),
    "the only plain-text difference is remembered floor drawn blank");
  assert.ok([...plain].some((char, i) => char !== stripped[i]), "some remembered floor is blank without colour");
  assert.equal(paintBoardRow("..", styles, null, "rv"), `${ansi(dim.bg, 48)}${ansi(dim.fg, 38)}.\u001b[0m${ansi(styles["."].bg, 48)}${ansi(styles["."].fg, 38)}.\u001b[0m`);
});

// #202: affinities from the keyboard. `i` lists them, a digit equips, `f` aims and casts, `g` takes.
const WALLED_DUEL = ["#####", "#..##", "#...E", "#####"];
function duelLevels({ wardenAt = { x: 2, y: 1 }, pushKind = "water", tiles = ["######", "#....#", "#....E", "######"] } = {}) {
  const level = buildUnifiedLevel({
    id: "duel",
    tiles,
    actors: [
      { category: "delver", id: "delver_1", position: { x: 1, y: 1 }, motivations: ["user_controlled"],
        vitals: viableVitals({ mana: 200 }), affinities: [
          { kind: pushKind, expression: "push", stacks: 3, intensity: 2 }, { kind: "light", expression: "emit", stacks: 1 }] },
      ...(wardenAt ? [{ category: "warden", id: "warden_1", position: wardenAt, motivations: ["stationary"],
        vitals: viableVitals(), affinities: [{ kind: "fire", expression: "push", stacks: 1 }] }] : []),
    ],
  });
  return [{ name: "duel", ...level }];
}
const press = async (game, keys) => { for (const key of splitKeys(keys)) await game.handle(intentForKey(key)); };

test("affinity keys map to intents: i, f, g, Tab and the digits", () => {
  assert.deepEqual(intentForKey("i"), { type: INTENT.AFFINITIES });
  assert.deepEqual(intentForKey("f"), { type: INTENT.CAST });
  assert.deepEqual(intentForKey("g"), { type: INTENT.TAKE });
  assert.deepEqual(intentForKey("\t"), { type: INTENT.NEXT_TARGET });
  assert.deepEqual(intentForKey("1"), { type: INTENT.SELECT, index: 0 });
  assert.deepEqual(intentForKey("9"), { type: INTENT.SELECT, index: 8 });
});

test("i lists the known affinities for free; a digit equips one and costs the turn", async () => {
  const game = await createGame({ levels: duelLevels(), fog: false });
  await press(game, "i");
  assert.equal(game.state().turns, 0);
  assert.match(game.screen(), /1\) water push r3 ×2/);
  assert.match(game.screen(), /2\) light emit r1 ×1/);
  await press(game, "1");
  assert.equal(game.state().turns, 1);
  assert.doesNotMatch(game.screen(), /1\) water push/, "the panel closes after a choice");
  assert.match(game.screen(), /Slot 1: water push r3 ×2/);
  assert.match(game.screen(), /Slot 2: empty/);
});

test("the HUD shows a row per slot; in the panel a digit equips into a free slot or unequips", async () => {
  const game = await createGame({ levels: duelLevels(), fog: false });
  assert.match(game.screen(), /Slots: all 3 empty \(press i to equip\)/);
  await press(game, "i1i2");
  assert.match(game.screen(), /Slot 1: water push r3 ×2 · \d+ MP\n.*Slot 2: light emit r1 ×1\n.*Slot 3: empty/);
  await press(game, "i");
  assert.match(game.screen(), /1\) water push r3 ×2  \[slot 1\]/);
  await press(game, "1");
  assert.equal(game.state().turns, 3);
  assert.match(game.screen(), /Unequipped water push\./);
  assert.match(game.screen(), /Slot 1: light emit r1 ×1/);
});

test("outside a panel, a slot's digit aims that slot; Enter casts it", async () => {
  const game = await createGame({ levels: duelLevels(), fog: false });
  await press(game, "i2i1");
  await press(game, "1");
  assert.match(game.screen(), /light emit works on its own while equipped\./);
  assert.equal(game.state().turns, 2);
  await press(game, "3");
  assert.match(game.screen(), /Slot 3 is empty\./);
  await press(game, "2");
  assert.match(game.screen(), /Target: warden_1/);
  await press(game, "\r");
  assert.equal(game.state().turns, 3);
  assert.match(game.screen(), /You hit W1 with water push: ST −\d+/);
});

test("a slot's digit while aiming at a tile does not crash (playtest duel seed 52)", async () => {
  const game = await createGame({ levels: duelLevels({ wardenAt: null }), fog: false });
  await press(game, "f");
  assert.equal(game.state().panel, "aim");
  await press(game, "2");
  assert.equal(game.state().turns, 0);
});

test("Esc closes a panel instead of quitting", async () => {
  const game = await createGame({ levels: duelLevels(), fog: false });
  await press(game, "i");
  assert.deepEqual(await game.handle(intentForKey("\u001b")), { quit: false });
  assert.doesNotMatch(game.screen(), /1\) water push/);
  assert.equal(game.state().turns, 0);
});

test("f aims at the nearest actor in sight and Enter casts at it", async () => {
  const game = await createGame({ levels: duelLevels(), fog: false });
  await press(game, "i1f");
  assert.match(game.screen(), /Target: warden_1/);
  assert.equal(game.state().turns, 1, "aiming is free");
  await press(game, "\r");
  assert.equal(game.state().turns, 2);
  assert.match(game.screen(), /You hit W1 with water push: ST −\d+/);
});

// #463: show the battle. A cast's floor cells show arrows for its turn; the next turn redraws
// floor. The message line names what a hit did. AK-19: no cast-path how-to in the HUD / battle log.
test("a cast shows its path as arrows for one turn and names its hit", async () => {
  const game = await createGame({ levels: duelLevels({ wardenAt: { x: 4, y: 1 } }), fog: false });
  await press(game, "i1f\r");
  assert.match(game.screen(), /  │@>>▴╵/);
  const parts = game.screen({ parts: true });
  assert.ok(Array.isArray(parts.info));
  assert.ok(parts.info.every((line) => !/Cast path:|mark where the last cast went/.test(line)),
    "phone #msg info band must not teach cast-path glyphs (AK-19)");
  assert.doesNotMatch(game.screen(), /Cast path:/, "cast-path tutorial stays out of the battle log (AK-19)");
  assert.doesNotMatch(game.screen(), /mark where the last cast went/);
  assert.match(game.screen(), /You hit W1 with water push: ST −\d+/);
  assert.equal(game.view().casts[0].path.at(-1).x, 4);
  await press(game, ".");
  assert.match(game.screen(), /  │@\.\.▴╵/);
  assert.doesNotMatch(game.screen(), /Cast path:/);
});

test("battle lines name the player's hit and every hit on the player, by label, with HUD vitals", () => {
  const view = { player: { id: "delver_1" }, casts: [
    { sourceId: "delver_1", kind: "decay", expression: "push", targetId: "warden_1", targetLabel: "W1",
      changes: [{ actorId: "warden_1", vital: "health", delta: -8 }, { actorId: "delver_1", vital: "mana", delta: -6 }] },
    { sourceId: "warden_1", sourceLabel: "W1", kind: "growth", expression: "push", targetId: "delver_1",
      changes: [{ actorId: "delver_1", vital: "health", delta: 3 }] },
    { sourceId: "warden_2", sourceLabel: "W2", kind: "fire", expression: "push", targetId: "warden_1", changes: [] },
    { sourceId: "delver_1", kind: "light", expression: "push", changes: [] },
  ] };
  assert.deepEqual(battleLines(view), { own: "You hit W1 with decay push: HP −8", others: ["W1 hits you with growth push: HP +3"] });
});

// #410 (Darren chose A): intensity 1 lands 1 and regen 1 cancels it; the message line shows both.
test("a corrode emit ×1 on a fortify warden with regen 1 shows the hit and the regen that cancels it", async () => {
  const level = buildUnifiedLevel({
    id: "corrode-fortify",
    tiles: ["######", "#....#", "#....E", "######"],
    actors: [
      { category: "delver", id: "delver_1", position: { x: 1, y: 1 }, motivations: ["user_controlled"],
        vitals: viableVitals({ mana: 80 }), affinities: [{ kind: "corrode", expression: "emit", stacks: 2 }] },
      { category: "warden", id: "warden_1", position: { x: 2, y: 1 }, motivations: ["stationary"],
        vitals: viableVitals(), affinities: [{ kind: "fortify", expression: "push", stacks: 2 }] },
    ],
  });
  const game = await createGame({ levels: [{ name: "corrode-fortify", ...level }], fog: false });
  await press(game, "i1");
  const change = game.view().vitalChanges.find((entry) => entry.actorId === "warden_1" && entry.vital === "durability");
  assert.deepEqual([change.hit, change.regen], [-1, 1]);
  // #497: a hit on someone else shows what it did, not their state.
  assert.match(game.screen(), /W1 DU \(\u22121 \+1\)/);
  assert.doesNotMatch(game.screen(), new RegExp(`W1 DU ${change.current}/${change.max}`));
});

test("the vital line puts the player first, names only hit vitals and keeps to three", () => {
  const view = { player: { id: "delver_1" }, vitalChanges: [
    { actorId: "warden_1", label: "W1", vital: "durability", hit: -1, regen: 1, current: 10, max: 10 },
    { actorId: "warden_1", label: "W1", vital: "mana", hit: 0, regen: 2, current: 20, max: 20 },
    { actorId: "delver_1", vital: "health", hit: -3, regen: 0, current: 7, max: 10 },
    { actorId: "warden_2", label: "W2", vital: "health", hit: 2, regen: 1, current: 9, max: 10 },
    { actorId: "warden_3", label: "W3", vital: "health", hit: -1, regen: 0, current: 9, max: 10 },
  ] };
  assert.equal(vitalChangeLine(view), "You HP 7/10 (\u22123)  W1 DU (\u22121 +1)  W2 HP (+2 +1)");
  assert.equal(vitalChangeLine({ player: { id: "delver_1" }, vitalChanges: [] }), "");
});

// Playtest 2026-10-30: "You hit W1 with corrode push: DU −8  W1 DU (−8)" said the hit twice.
test("the vital line leaves out a hit the cast line already names, and keeps what it adds", () => {
  const cast = { sourceId: "delver_1", targetId: "warden_1", kind: "corrode", expression: "push",
    changes: [{ actorId: "warden_1", vital: "durability", delta: -8 }, { actorId: "delver_1", vital: "mana", delta: -24 }] };
  const view = { player: { id: "delver_1" }, casts: [cast], vitalChanges: [
    { actorId: "warden_1", label: "W1", vital: "durability", hit: -8, regen: 0, current: 2, max: 10 },
    { actorId: "warden_1", label: "W1", vital: "stamina", hit: -1, regen: 0, current: 9, max: 10 },
  ] };
  assert.equal(vitalChangeLine(view), "W1 ST (\u22121)", "the field's stamina hit stays; the cast's durability hit is not repeated");
  view.vitalChanges[0].regen = 1;
  assert.match(vitalChangeLine(view), /W1 DU \(\u22128 \+1\)/, "regen it cancels is new, so the line stays");
});

test("a cast core refuses says why and costs the turn", async () => {
  const game = await createGame({ levels: duelLevels(), fog: false });
  await press(game, "f\r");
  assert.equal(game.state().turns, 1);
  assert.match(game.screen(), /Nothing is equipped\. Press i to equip an affinity\./);
});

test("f with nobody in sight aims at a tile, and g with nothing to take says so, without spending a turn", async () => {
  const game = await createGame({ levels: duelLevels({ wardenAt: null }), fog: false });
  await press(game, "f");
  assert.equal(game.state().panel, "aim");
  assert.match(game.screen(), /Aim: the tile under you/);
  await press(game, "\u001b");
  await press(game, "g");
  assert.match(game.screen(), /Nothing here to take\./);
  assert.equal(game.state().turns, 0);
});

// #413/#460: aiming at a tile. A move key moves the cursor. Raising is its own key, z: Enter
// raises a barrier line there. A cast (f) at an empty tile is refused until free aim lands.
test("z aims a push at an empty tile and Enter raises a barrier there for one turn", async () => {
  const game = await createGame({ levels: duelLevels({ wardenAt: null }), fog: false });
  await press(game, "i1");
  const turns = game.state().turns;
  await press(game, "zll");
  assert.match(game.screen(), /Raise: the tile 2 east of you with water push \(2 tiles away, reaches 3 tiles\)/);
  assert.match(game.screen(), /Enter raises a barrier line there/);
  assert.match(game.screen(), /  │@\.\+\.╵/);
  assert.equal(game.state().turns, turns);
  await press(game, "\r");
  assert.equal(game.state().turns, turns + 1);
  assert.match(game.screen(), /You raise water push 2 east of you: 2 barriers\./);
  assert.equal(game.view().rows[1][3], game.view().legend.barrier);
});

test("f at an empty tile casts along the line and raises no barrier (#460, #461)", async () => {
  const game = await createGame({ levels: duelLevels({ wardenAt: null }), fog: false });
  await press(game, "i1fll");
  assert.match(game.screen(), /Enter casts along the line: it hits the first actor or wall/);
  await press(game, "\r");
  assert.match(game.screen(), /You cast water push 2 east of you\./);
  assert.notEqual(game.view().rows[1][3], game.view().legend.barrier);
});

test("z with no push equipped says so and costs no turn (#460)", async () => {
  const game = await createGame({ levels: duelLevels({ wardenAt: null }), fog: false });
  await press(game, "z");
  assert.equal(game.state().panel, null);
  assert.match(game.screen(), /Equip a push to raise a barrier\./);
  assert.equal(game.state().turns, 0);
});

test("in the target list a move key switches to aiming at a tile, and Tab goes back", async () => {
  const game = await createGame({ levels: duelLevels(), fog: false });
  await press(game, "i1");
  await press(game, "f");
  assert.equal(game.state().panel, "target");
  await press(game, "j");
  assert.equal(game.state().panel, "aim");
  assert.match(game.screen(), /Aim: the tile 1 south of you/);
  await press(game, "\t");
  assert.equal(game.state().panel, "target");
});

test("g takes the loot of a defeated neighbour", async () => {
  // #353: decay hits the defeat vital (health) directly; water would empty stamina first.
  const game = await createGame({ levels: duelLevels({ pushKind: "decay", tiles: WALLED_DUEL }) /* #482: a hit knocks its target back; a wall behind it keeps it in reach */, fog: false });
  await press(game, "i1");
  for (let i = 0; i < 6 && /Target: warden_1/.test((await press(game, "f"), game.screen())); i += 1) await press(game, "\r");
  await press(game, "\u001b");
  await press(game, "g");
  assert.match(game.screen(), /You take fire push from warden_1\./);
  await press(game, "i");
  assert.match(game.screen(), /fire push r1 ×1/);
});

// #487: taking from a resource names every vital it changed, and says it stays on the floor.
test("g on a resource names the vitals it changed and says the resource stays (#487)", async () => {
  const level = buildUnifiedLevel({
    id: "chest",
    tiles: ["######", "#....#", "#....E", "######"],
    actors: [
      { category: "delver", id: "delver_1", position: { x: 1, y: 1 }, motivations: ["user_controlled"], vitals: viableVitals() },
      { category: "resource", id: "resource_2", position: { x: 2, y: 1 }, vitals: { durability: { current: 1, max: 1, regen: 0 } },
        holdings: [{ id: "boost", kind: "vital", permanenceMode: "permanent", claimedBy: null,
          vitals: [{ key: "mana", delta: 5, regen: 1 }] }] },
    ],
  });
  const game = await createGame({ levels: [{ name: "chest", ...level }], fog: false });
  await press(game, "g");
  assert.match(game.screen(), /You take resource_2: MP max \+5, regen \+1\. It stays on the floor, spent\./);
});

test("g on a consumable resource names the vital without 'max' (#487)", async () => {
  const level = buildUnifiedLevel({
    id: "potion",
    tiles: ["######", "#....#", "#....E", "######"],
    actors: [
      { category: "delver", id: "delver_1", position: { x: 1, y: 1 }, motivations: ["user_controlled"],
        vitals: viableVitals({ health: 4 }) },
      { category: "resource", id: "resource_1", position: { x: 2, y: 1 }, vitals: { durability: { current: 1, max: 1, regen: 0 } },
        holdings: [{ id: "heal", kind: "vital", permanenceMode: "consumable", claimedBy: null, vitals: [{ key: "health", delta: 5 }] }] },
    ],
  });
  const game = await createGame({ levels: [{ name: "potion", ...level }], fog: false });
  await press(game, "g");
  assert.match(game.screen(), /You take resource_1: HP \+5\./);
});

// #479: a refused take says why.
test("g next to a standing warden or a spent resource says why nothing can be taken (#479)", async () => {
  const standing = await createGame({ levels: duelLevels(), fog: false });
  await press(standing, "g");
  assert.match(standing.screen(), /warden_1 is still standing: defeat it first|W1 is still standing: defeat it first/);
  const level = buildUnifiedLevel({
    id: "spent",
    tiles: ["######", "#....#", "#....E", "######"],
    actors: [
      { category: "delver", id: "delver_1", position: { x: 1, y: 1 }, motivations: ["user_controlled"], vitals: viableVitals() },
      { category: "resource", id: "resource_2", position: { x: 2, y: 1 }, vitals: { durability: { current: 1, max: 1, regen: 0 } },
        holdings: [{ id: "boost", kind: "vital", permanenceMode: "permanent", claimedBy: null, vitals: [{ key: "mana", delta: 5 }] }] },
    ],
  });
  const game = await createGame({ levels: [{ name: "spent", ...level }], fog: false });
  await press(game, "gg");
  // Emptied, it leaves the board (Darren, 2026-10-30): a `*` marks where it stood, and g finds nothing.
  assert.match(game.screen(), /│@\*/);
  assert.match(game.screen(), /Nothing here to take\./);
});

// AK-7: a fallen ally's affinity rewards are not party loot — g names the commitment, not "nothing here".
test("g next to a defeated ally says their gear stays with them (AK-7)", async () => {
  const level = buildUnifiedLevel({
    id: "ally-corpse",
    tiles: ["######", "#....#", "#....E", "######"],
    actors: [
      { category: "delver", id: "delver_1", position: { x: 1, y: 1 }, motivations: ["user_controlled"], vitals: viableVitals() },
      { category: "delver", id: "ally_1", position: { x: 2, y: 1 }, lifecycle: "defeated",
        motivations: ["friendly"],
        vitals: { ...viableVitals(), health: { current: 0, max: 10, regen: 1 } },
        affinities: [{ kind: "growth", expression: "push", stacks: 2 }], holdings: [] },
    ],
  });
  const game = await createGame({ levels: [{ name: "ally-corpse", ...level }], fog: false });
  assert.deepEqual(game.view().loot, []);
  assert.equal(game.view().lootBodies.find((body) => body.id === "ally_1")?.claimable, false);
  await press(game, "g");
  assert.match(game.screen(), /gear stays with them — allies do not strip fallen allies\./);
});

// #230, #345: in the affinity list, Tab picks a row, + / - run it at less or more range and
// ] / [ at more or less intensity.
test("+ and - re-level the highlighted equipped affinity's range, a turn each; the HUD shows running/held", async () => {
  const game = await createGame({ levels: duelLevels(), fog: false });
  assert.deepEqual(intentForKey("-"), { type: INTENT.LEVEL_DOWN });
  assert.deepEqual(intentForKey("+"), { type: INTENT.LEVEL_UP });
  await press(game, "i1i");
  assert.match(game.screen(), /> 1\) water push r3 ×2  \[slot 1\]/);
  await press(game, "--");
  assert.equal(game.state().turns, 3);
  assert.match(game.screen(), /water push now runs at range 1 of 3\./);
  assert.match(game.screen(), /> 1\) water push r3 ×2  \[slot 1, running r1 ×2\]/, "the panel stays open");
  await press(game, "-");
  assert.match(game.screen(), /already runs at its lowest range, 1\./);
  assert.equal(game.state().turns, 3, "a refused step is free");
  await press(game, "\u001b");
  assert.match(game.screen(), /Slot 1: water push r1\/3 ×2/);
  await press(game, "i+");
  assert.match(game.screen(), /Slot 1: water push r2\/3 ×2/);
  await press(game, "\t+");
  assert.match(game.screen(), /> 2\) light emit r1 ×1/);
  assert.match(game.screen(), /Equip it first \(press its number\)\./);
});

test("] and [ re-level intensity on its own, keeping the running range", async () => {
  const game = await createGame({ levels: duelLevels(), fog: false });
  assert.deepEqual(intentForKey("]"), { type: INTENT.INTENSITY_UP });
  assert.deepEqual(intentForKey("["), { type: INTENT.INTENSITY_DOWN });
  await press(game, "i1i-[");
  assert.equal(game.state().turns, 3);
  assert.match(game.screen(), /water push now runs at intensity 1 of 2\./);
  assert.match(game.screen(), /\[slot 1, running r2 ×1\]/);
  await press(game, "[");
  assert.match(game.screen(), /already runs at its lowest intensity, 1\./);
  await press(game, "]]");
  assert.match(game.screen(), /already runs at all the intensity you hold, 2\./);
  assert.equal(game.state().turns, 4);
  await press(game, "\u001b");
  assert.match(game.screen(), /Slot 1: water push r2\/3 ×2/);
});

test("a cast at a lowered level reaches only that far", async () => {
  const game = await createGame({ levels: duelLevels({ wardenAt: { x: 3, y: 1 } }), fog: false });
  await press(game, "i1i--\u001b");
  await press(game, "f\r");
  assert.match(game.screen(), /Out of range\./);
});

// #201: the game can be lost; the defeat screen says how to try again, and r restarts.
test("a defeated player sees the defeat line; moves do nothing and r restarts the level", async () => {
  const level = buildUnifiedLevel({
    id: "ambush",
    tiles: ["######", "#....#", "#....E", "######"],
    actors: [
      { category: "delver", id: "delver_1", position: { x: 1, y: 1 }, motivations: ["user_controlled"],
        vitals: viableVitals(), affinities: [] },
      { category: "warden", id: "warden_1", position: { x: 2, y: 1 }, motivations: ["attacking"],
        vitals: viableVitals({ mana: 200 }), affinities: [{ kind: "fire", expression: "push", stacks: 3, intensity: 2 }],
        activeAffinityKey: "fire:push" },
    ],
  });
  const game = await createGame({ levels: [{ name: "ambush", ...level }], fog: false });
  for (let i = 0; i < 30 && !/defeated/.test(game.screen()); i += 1) await press(game, ".");
  assert.match(game.screen(), /You were defeated\. Press r to try the level again, q to quit\./);
  // #488: a skull and attempt summary replace the board; the cause is named.
  assert.match(game.screen(), /☠/);
  assert.match(game.screen(), /Better luck next time/);
  assert.match(game.screen(), /Attempt: \d+ turns?\./);
  assert.doesNotMatch(game.screen(), /###/);
  assert.match(game.screen(), /You were defeated by .*warden_1's fire push\. Your \w+ ran out\./, "the Annotator's defeat entry, worded by the runtime (#618)");
  const turns = game.state().turns;
  await press(game, "d");
  assert.equal(game.state().turns, turns, "a move after defeat is ignored");
  await press(game, "r");
  assert.doesNotMatch(game.screen(), /You were defeated/);
});

test("the defeat cause names the casting actor, else the field the player stood in", async () => {
  const { defeatCause } = await import("../../packages/ui-ascii/src/screen.js");
  const player = { id: "hero", position: { x: 1, y: 0 } };
  assert.equal(defeatCause({ player, casts: [{ sourceId: "w1", sourceLabel: "W1", targetId: "hero", kind: "fire", expression: "push" }] }), "W1 w1's fire push");
  assert.equal(defeatCause({ player, casts: [], field: [[[], [{ sources: ["trap_1"] }]]] }), "trap_1's field");
  assert.equal(defeatCause({ player, casts: [], field: [[[], []]] }), null);
});

// #497: `v` picks a target and spends a turn looking; the reading stays on screen with its age,
// and a cast picker shows nothing of the target's state.
test("v spends a turn to read a target, and the reading stays with its age", async () => {
  const game = await createGame({ levels: duelLevels(), fog: false });
  await press(game, "f");
  assert.doesNotMatch(game.screen(), /Target: warden_1.*HP/);
  await press(game, "\u001b");
  const turns = game.state().turns;
  await press(game, "v");
  assert.match(game.screen(), /Inspect: warden_1/);
  await press(game, "\r");
  assert.equal(game.state().turns, turns + 1, "looking costs the turn");
  assert.match(game.screen(), /Inspected W1 warden_1 \(now\): HP 10\/10.*fire push r1/);
  await press(game, ".");
  assert.match(game.screen(), /Inspected W1 warden_1 \(1 turn ago\)/);
});

test("v with nothing in sight says so and costs nothing", async () => {
  const game = await createGame({ levels: duelLevels({ wardenAt: null }), fog: false });
  const turns = game.state().turns;
  await press(game, "v");
  assert.match(game.screen(), /Nothing in sight to inspect\./);
  assert.equal(game.state().turns, turns);
});

// #519: `e` begins a watch (a turn, a mana upkeep); the same again stops it.
test("e watches a target live and a second e stops the watch", async () => {
  const game = await createGame({ levels: duelLevels(), fog: false });
  const turns = game.state().turns;
  await press(game, "e");
  assert.match(game.screen(), /Watch: warden_1/);
  await press(game, "\r");
  assert.equal(game.state().turns, turns + 1);
  assert.match(game.screen(), /Watching W1 warden_1 \(now\): HP 10\/10/);
  await press(game, ".");
  assert.match(game.screen(), /Watching W1 warden_1 \(now\)/, "live while watched");
  await press(game, "e");
  assert.match(game.screen(), /Stop watching: warden_1/);
  await press(game, "\r");
  assert.match(game.screen(), /Inspected W1 warden_1/, "the last reading stays, with its age");
});

test("e with nothing in sight says so and costs nothing", async () => {
  const game = await createGame({ levels: duelLevels({ wardenAt: null }), fog: false });
  const turns = game.state().turns;
  await press(game, "e");
  assert.match(game.screen(), /Nothing in sight to watch\./);
  assert.equal(game.state().turns, turns);
});

// AK-11: exhausted lasting slots name the full-mana restart gate with current/max,
// and call out when another emit/draw is still draining that pool.
test("an exhausted slot's HUD row names now/max mana and a sibling lasting drain", () => {
  const player = {
    affinities: [
      { kind: "light", expression: "draw", stacks: 4, intensity: 4 },
      { kind: "dark", expression: "emit", stacks: 4, intensity: 4 },
      { kind: "fire", expression: "push", stacks: 1, intensity: 3 },
    ],
    affinitySlots: 3,
    equippedAffinityKeys: ["light:draw", "dark:emit", "fire:push"],
    exhaustedAffinityKeys: ["dark:emit"],
    affinityExhausted: true,
    vitals: { mana: { current: 28, max: 30, regen: 20 } },
  };
  assert.equal(
    exhaustedAffinityNote(player, "dark:emit"),
    "  (off until mana is full — now 28/30; other lasting slot still drains)",
  );
  const rows = affinityLines(player, { hints: false });
  assert.match(rows[1], /dark emit r4 ×4 {2}\(off until mana is full — now 28\/30; other lasting slot still drains\)/);
  assert.equal(rows[0], "Slot 1: light draw r4 ×4");
});

test("an exhausted slot with no sibling lasting drain only names the mana pool", () => {
  const player = {
    affinities: [{ kind: "dark", expression: "emit", stacks: 4, intensity: 4 }],
    affinitySlots: 1,
    equippedAffinityKeys: ["dark:emit"],
    exhaustedAffinityKeys: ["dark:emit"],
    affinityExhausted: true,
    vitals: { mana: { current: 12, max: 30, regen: 20 } },
  };
  assert.equal(exhaustedAffinityNote(player, "dark:emit"), "  (off until mana is full — now 12/30)");
});

// ## TODO: Test Permutations
// - every key in the keymap, upper and lower case
// - --run with each of the build/create/configurator subdirectories
// - --sim-config/--initial-state with one path missing
// - NEXT_LEVEL from each bundled level in turn
// - help toggle hides and restores the help lines
// - Tab cycles through every actor in sight, nearest first, and wraps
// - with two loot items g opens a numbered list
// - casting an emit says it works while equipped
// - equipping into full slots names the affinity it replaced
// - Tab in the affinity list wraps from the last row to the first
// - + at full stacks says it already runs at all held stacks

// #291: turn-based by default; real time is an opt-in wait turn on a timer.
const { DEFAULT_REALTIME_MS, REALTIME_TOGGLE_KEY, parseRealtimeMs, realtimeBeat, realtimeLine } = require("../../packages/ui-ascii/src/realtime.js");

test("--realtime takes whole milliseconds of at least 50; play is turn-based without it", () => {
  assert.equal(parseArgs([]).realtimeMs, undefined);
  assert.equal(parseArgs(["--realtime", "250"]).realtimeMs, 250);
  assert.throws(() => parseArgs(["--realtime", "10"]), /at least 50/);
  assert.throws(() => parseArgs(["--realtime", "fast"]), /whole milliseconds/);
  assert.equal(parseRealtimeMs("50"), 50);
  assert.equal(DEFAULT_REALTIME_MS, 500);
  assert.equal(REALTIME_TOGGLE_KEY, "t");
  assert.equal(intentForKey("t"), null, "t is free for the toggle");
});

test("a real-time beat is a wait turn, and pauses while a panel is open or the level is over", async () => {
  const game = await createGame({ levels: duelLevels(), fog: false });
  assert.equal(await realtimeBeat(game), true);
  assert.equal(game.state().turns, 1, "a beat costs one turn, exactly like pressing .");
  await press(game, "i");
  assert.equal(await realtimeBeat(game), false);
  assert.equal(game.state().turns, 1, "no beat while the affinity list is open");

  const finished = await createGame({ levels: fixtureLevels() });
  await runScripted(finished, FIRST_STEPS_SOLUTION);
  const turns = finished.state().turns;
  assert.equal(await realtimeBeat(finished), false);
  assert.equal(finished.state().turns, turns, "no beat after the exit");
});

test("the real-time line names the mode and the toggle key", () => {
  assert.match(realtimeLine({ on: true, intervalMs: 250 }), /every 250 ms.*t pauses/);
  assert.match(realtimeLine({ on: false, intervalMs: 500 }), /Turn-based.*t for real time/);
});

test("an ally hurt by your own field is warned of with the amount (#573)", async () => {
  const { allyWarningLines } = await import("../../packages/ui-ascii/src/game.js");
  const view = { tick: 3, battleLog: [
    { tick: 3, event: "field", ally: true, targetId: "pal", text: "Your fire emit is hurting D2 pal." },
    { tick: 3, event: "field", text: "W1's fire emit is hurting you." },
    { tick: 2, event: "field", ally: true, targetId: "pal", text: "Old." },
  ], vitalChanges: [{ actorId: "pal", vital: "health", hit: -4 }] };
  assert.deepEqual(allyWarningLines(view), ["Your fire emit is hurting D2 pal (HP −4)."]);
  assert.deepEqual(allyWarningLines({ tick: 1, battleLog: [] }), []);
});

test("m shows the explored layout as a map panel, and m closes it (mini map prototype)", async () => {
  const game = await createGame({ levels: duelLevels({ wardenAt: null }), fog: true });
  await press(game, "m");
  assert.match(game.screen(), /Notebook \(what you remember; m or Esc closes\)/);
  assert.match(game.screen(), /@/);
  assert.equal(game.state().panel, "map");
  await press(game, "m");
  assert.equal(game.state().panel, null);
});

test("the play surface is an odd window that follows the player (two-contexts model)", async () => {
  const game = await createGame({ levels: [loadBundledLevel("long-way-round")], fog: false, showHelp: false });
  const board = game.screen({ parts: true }).board;
  assert.equal(board.length, 11);
  assert.ok(board.every((row) => [...row].length === 11));
  game.setWindow(7);
  assert.equal(game.screen({ parts: true }).board.length, 7);
  assert.ok(board.some((row) => row.includes("@")));
  const whole = await createGame({ levels: [loadBundledLevel("long-way-round")], fog: false, showHelp: false, window: null });
  assert.equal(whole.screen({ parts: true }).board.length, 30);
});

test("while aiming, the window follows the cursor and returns to you after (Darren, 2026-11-01)", async () => {
  const game = await createGame({ levels: [loadBundledLevel("long-way-round")], fog: false, showHelp: false, window: 7 });
  const has = (text, char) => game.screen({ parts: true }).board.some((row) => row.includes(char));
  await press(game, "i1");
  assert.ok(has(game.screen(), "@"));
  await press(game, "f" + "l".repeat(5));
  assert.equal(game.state().panel, "aim");
  assert.ok(game.screen({ parts: true }).board.every((row) => row.length === 7), "the window keeps its size while following the cursor");
  assert.ok(!has(game.screen(), "@"), "the player scrolled out of the window while the cursor is 5 tiles away");
  await press(game, "\u001b");
  assert.ok(has(game.screen(), "@"));
});

test("#593: the notebook shows S beside the start room's pie, coloured like the board's S", async () => {
  const game = await createGame({ levels: [loadBundledLevel("trap-rooms")], fog: true, showHelp: false });
  await press(game, "m");
  const plain = game.screen({ parts: true }).panel.join("\n");
  assert.match(plain, /S/);
  assert.doesNotMatch(plain, /\bE\b.*\bE\b/);
  const colored = game.screen({ color: "truecolor", parts: true }).panel.join("\n");
  assert.match(colored, /\u001b\[48;2;\d+;\d+;\d+m\u001b\[38;2;\d+;\d+;\d+mS\u001b\[0m/);
});

test("a cast one mana short names the price and what you have; the slot shows the price (#588)", async () => {
  const game = await createGame({ levels: duelLevels(), fog: false });
  await press(game, "i1");
  const slot = game.slots().slots[0];
  assert.ok(slot.mana > 0);
  assert.equal(slot.overMana, false);
  assert.match(game.screen(), new RegExp(`Slot 1: water push r3 ×2 · ${slot.mana} MP`));
  // Burn mana down with casts until one is refused; the refusal names both numbers.
  let refused = "";
  for (let i = 0; i < 40 && !refused; i += 1) {
    await press(game, "f");
    await press(game, "\r");
    const m = game.state().message || "";
    if (/Not enough mana/.test(m)) refused = m;
  }
  assert.match(refused, new RegExp(`Not enough mana: water push costs ${slot.mana}, you have \\d+\\.`));
});

test("a cast leaves no slot armed; aiming a slot arms it (#589)", async () => {
  const game = await createGame({ levels: duelLevels(), fog: false });
  await press(game, "i1");
  await press(game, "1");
  assert.equal(game.slots().slots[0].armed, true);
  await press(game, "\r");
  assert.ok(game.slots().slots.every((slot) => !slot.armed), "no slot is armed once the cast resolves");
});

test("a move the stamina cannot pay names the cost and what you have; the HUD lists move costs (#617)", async () => {
  const hall = buildUnifiedLevel({ id: "hall", tiles: ["############", "S..........E", "############"],
    actors: [{ category: "delver", id: "hero", position: { x: 1, y: 1 }, vitals: viableVitals({ stamina: 6 }), motivations: ["user_controlled"] }] });
  const game = await createGame({ levels: [{ name: "hall", ...hall }], fog: false });
  assert.match(game.screen(), /Move costs: step \d+ · diagonal \d+ · sprint \d+ · diagonal sprint \d+ stamina/);
  let refused = "";
  for (let i = 0; i < 12 && !refused; i += 1) {
    await press(game, "L");
    const m = game.state().message || "";
    if (/Too tired/.test(m)) refused = m;
  }
  assert.match(refused, /Too tired to sprint: it costs \d+ stamina, you have \d+\./);
});
