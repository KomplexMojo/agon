// #1185: a catalogue trap of a harmful kind costs a default delver something. Each trap's own spec is
// stood beside the delver for 20 turns. `fields` is left out: it shows rooms filled by fields, and
// its traps are tuned to that.
import { loadPlaytestScenarios, scenarioArgs } from "../../packages/adapters-cli/src/cli/playtest-scenarios.mjs";
import { createPlaySession } from "../../packages/runtime/src/runner/play-session.js";
import { affinityRole } from "../../packages/runtime/src/render/affinity-role.js";
import { AFFINITY_KINDS } from "../../packages/runtime/src/contracts/domain-constants.js";
import { buildUnifiedLevel, viableVitals } from "../fixtures/ui-ascii/unified-level.mjs";

const HARMFUL = AFFINITY_KINDS.filter((kind) => affinityRole(kind, "emit") === "attack");

// The catalogue's trap specs with the seed's kind taken out, so every harmful kind is tried on each.
const traps = loadPlaytestScenarios().scenarios.filter((scenario) => scenario.id !== "fields").flatMap((scenario) => {
  const args = scenarioArgs(scenario, 0);
  const specs = args.filter((_, index) => args[index - 1] === "--hazard").map((spec) => spec.replace(/affinity=[^;]*;/, ""));
  return [...new Set(specs)].map((spec) => [scenario.id, spec]);
});

async function cost(spec, kind) {
  const fields = Object.fromEntries(spec.split(";").map((part) => part.split("=")));
  const [, current, max, regen] = fields.mana.split(":").map(Number);
  const delver = { category: "delver", id: "hero", position: { x: 2, y: 1 }, vitals: viableVitals(), motivations: ["user_controlled"] };
  const trap = {
    category: "hazard", id: "t", position: { x: 3, y: 1 },
    vitals: { durability: { current: 10, max: 10, regen: 0 }, mana: { current, max, regen } },
    affinities: [{ kind, expression: fields.expression, stacks: Number(fields.stacks), intensity: Number(fields.intensity) }],
    activeAffinityKey: `${kind}:${fields.expression}`,
  };
  const session = await createPlaySession(buildUnifiedLevel({ id: "trap", tiles: ["#########", "S.......E", "#########"], actors: [delver, trap] }));
  const read = () => session.view().player.vitals.reduce((sum, vital) => sum + vital.current, 0);
  const before = read();
  for (let turn = 0; turn < 20; turn += 1) await session.act({ kind: "wait" });
  return before - read();
}

test("the catalogue has traps to check, and some kinds are harmful", () => {
  expect(traps.length).toBeGreaterThan(0);
  expect(HARMFUL.length).toBeGreaterThan(0);
});

test.each(traps)("%s: trap `%s` of every harmful kind costs a delver something", async (_id, spec) => {
  const free = [];
  for (const kind of HARMFUL) {
    if (await cost(spec, kind) <= 0) free.push(kind);
  }
  expect(free).toEqual([]);
});
