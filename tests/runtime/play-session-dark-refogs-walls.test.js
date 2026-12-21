/**
 * #937 — dark puts the fog back on what it covers, walls included, even with `fogMemory: "structure"`
 * where walls are all that is remembered.
 */
const assert = require("node:assert/strict");

const { createPlaySession } = require("../../packages/runtime/src/runner/play-session.js");
const { buildUnifiedLevel, viableVitals } = require("../fixtures/ui-ascii/unified-level.mjs");

const HALL = ["############", "S..........E", "############"];
const level = (extra) => buildUnifiedLevel({ id: "refog", tiles: HALL, actors: [
  { category: "delver", id: "hero", position: { x: 3, y: 1 }, vitals: viableVitals(), motivations: ["user_controlled"], affinities: [] },
  ...extra,
] });
const shade = { category: "hazard", id: "shade", position: { x: 2, y: 1 },
  vitals: { durability: { current: 10, max: 10, regen: 1 }, mana: { current: 40, max: 40, regen: 40 } },
  affinities: [{ kind: "dark", expression: "emit", stacks: 2 }], activeAffinityKey: "dark:emit" };

async function walkEast(extra) {
  const play = await createPlaySession({ ...level(extra), fog: true, fogMemory: "structure" });
  const start = play.view().sight.map((row) => [...row]);
  for (let step = 0; step < 3; step += 1) await play.act({ kind: "move", params: { direction: "east" } });
  return { start, end: play.view().sight.map((row) => [...row]), position: play.view().player?.position };
}

test("a wall seen before stays on the board out of sight; one that dark covers does not", async () => {
  const plain = await walkEast([]);
  const remembered = plain.end[0][3];
  const unknown = plain.end[1][11];
  assert.equal(plain.start[0][3], "v");
  assert.equal(plain.end[0][1], unknown, "x=1's wall was never beside the hero");
  assert.notEqual(remembered, unknown);
  const dark = await walkEast([shade]);
  assert.equal(dark.start[0][3], "v", "beside the hero, dark hides nothing");
  assert.equal(dark.end[0][3], unknown);
});
