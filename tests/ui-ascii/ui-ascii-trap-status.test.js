// The status line warns about traps, and a hazard that only restores is not one (#989).
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { buildPlayView, createPlaySession } = require("../../packages/runtime/src/runner/play-session.js");
const { loadLevelFromRunDir } = require("../../packages/ui-ascii/src/levels.js");
const { renderScreen } = require("../../packages/ui-ascii/src/screen.js");

const CLI = resolve(__dirname, "../../packages/adapters-cli/src/cli/agon.mjs");
const SHRINE = "id=shrine;affinity=growth;expression=emit;proximityRadius=1;stacks=1";
const TRAP = "id=trap;affinity=fire;expression=emit;proximityRadius=1;stacks=1";

let work;
beforeAll(() => { work = mkdtempSync(join(tmpdir(), "agon-traps-")); });
afterAll(() => { rmSync(work, { recursive: true, force: true }); });

/** The view, without fog, of a level `agon create` built with these hazards. */
async function viewOf(name, hazards) {
  const dir = join(work, name);
  const result = spawnSync(process.execPath, [CLI, "create", "--room", "size=medium;count=1",
    "--delver", "count=1;id=hero;motivation=user_controlled", ...hazards.flatMap((hazard) => ["--hazard", hazard]),
    "--budget-tokens", "20000", "--seed", "1", "--out-dir", dir], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return (await createPlaySession({ ...loadLevelFromRunDir(dir), fog: false })).view();
}
const statuses = (view) => [renderScreen({ view, levelName: "t", parts: true }).status, renderScreen({ view, levelName: "t" })];

for (const [name, hazards, warned] of [
  ["a shrine alone", [SHRINE], false],
  ["a trap alone", [TRAP], true],
  ["a shrine beside a trap", [SHRINE, TRAP], true],
  ["a growth hazard that draws", ["id=leech;affinity=growth;expression=draw;proximityRadius=1;stacks=1"], true],
]) {
  test(`${name}: the status line ${warned ? "warns of" : "does not mention"} traps`, async () => {
    const view = await viewOf(name.replace(/ /g, "-"), hazards);
    assert.equal(view.hazards.length, hazards.length, "the level's hazards are in sight");
    assert.equal(view.hazards.some(({ restores }) => !restores), warned);
    for (const text of statuses(view)) {
      assert.match(text, /Find the exit/);
      assert.equal(/Mind the traps/.test(text), warned, text);
    }
  });
}

/** One hazard's view record, holding and running these affinities. */
function hazardRecord(keys, { active = keys[0], reveal, ...more } = {}) {
  const affinities = keys.map((key) => { const [kind, expression] = key.split(":"); return { kind, expression, stacks: 1 }; });
  const hazard = { id: "h", lifecycle: "alive", position: { x: 1, y: 0 }, vitals: {}, motivations: [], affinities,
    activeAffinityKey: active, equippedAffinityKeys: keys, ...more };
  return buildPlayView({ snapshot: { dimensions: { width: 2, height: 1 }, terrain: ["floor", "floor"], actors: [hazard] },
    presentation: { h: { category: "hazard" } }, legend: { floor: "·", wall: "#", barrier: "B", actor: "@", exit: "E", spawn: "S" },
    playerId: "hero", tick: 0, status: {}, ...(reveal === undefined ? {} : { reveal: { h: reveal } }) }).hazards[0];
}

test("a shrine out of mana is still not a trap", () => {
  assert.equal(hazardRecord(["growth:emit"], { affinityExhausted: true }).restores, true);
});

test("a hidden harmful slot is not given away before the hazard is revealed", () => {
  const keys = ["growth:emit", "fire:push"];
  assert.equal(hazardRecord(keys, { reveal: 0 }).restores, true);
  assert.equal(hazardRecord(keys, { reveal: 1 }).restores, false);
  assert.equal(hazardRecord(keys).restores, false);
});

// ## TODO: Test Permutations
// - a hazard with no affinity equipped is still counted as a trap
// - a torch lit and unlit
