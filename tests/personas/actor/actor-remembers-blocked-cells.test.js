"use strict";

/**
 * #1104 (Darren, 2026-12-24): an actor plans its route with the blockers it can see. What cannot move and
 * it has seen (a barrier, a chest) it remembers, or it would walk in and out of that thing's sight for
 * ever. In blinding dark, a step refused twice running teaches it that someone holds the cell.
 */
const assert = require("node:assert/strict");

const { createRuntime } = require("../../../packages/runtime/src/runner/runtime.js");
const { buildAffinityEffectsFromInitialState, createCommandRuntimeCore } = require("../../../packages/runtime/src/commands/kernel/helpers.js");
const { buildUnifiedLevel } = require("../../fixtures/ui-ascii/unified-level.mjs");

const pool = (current, regen = 1) => ({ current, max: current, regen });
const walker = { category: "delver", id: "pal", position: { x: 1, y: 2 }, motivations: ["exploring"], affinities: [],
  vitals: { health: pool(30), mana: pool(10), stamina: pool(12, 3), durability: pool(5) } };
const barrier = (x, y) => ({ category: "barrier", id: `wall_${x}_${y}`, position: { x, y }, vitals: { durability: pool(40) } });

async function play(tiles, actors, ticks) {
  const level = buildUnifiedLevel({ id: "blocked", tiles, actors });
  const runtime = createRuntime({ core: createCommandRuntimeCore(), adapters: {}, runId: "test", clock: () => "fixed" });
  await runtime.init({ seed: 1, ...level, affinityEffects: buildAffinityEffectsFromInitialState(level.initialState) });
  for (let tick = 0; tick < ticks; tick += 1) await runtime.step();
  const frames = runtime.getTickFrames();
  const applied = frames.filter((frame) => frame.phaseDetail === "apply");
  const self = (frame) => frame.emittedSnapshot.view.registry.actors.find((actor) => actor.id === "pal");
  return { cells: applied.filter((frame) => self(frame).lifecycle === "alive").map((frame) => `${self(frame).position.x},${self(frame).position.y}`), end: self(applied.at(-1)).lifecycle,
    known: frames.map((frame) => frame.personaViews?.actor?.context?.blockers?.pal).filter(Boolean),
    refused: applied.filter((frame) => !frame.acceptedActions.some((action) => action.actorId === "pal")).length };
}
const FORK = ["###########", "#.........#", "S.........E", "#.........#", "#.........#", "###########"];

test("it walks up to barriers it had not seen, then round them, without pacing", async () => {
  const wall = [barrier(5, 1), barrier(5, 2), barrier(5, 3)];
  const { cells, end, known } = await play(FORK, [walker, ...wall], 40);
  assert.equal(end, "exited", cells.join(" "));
  assert.ok(cells.includes("4,2"), "it did not know of them from afar");
  assert.ok(Math.max(...cells.map((cell) => cells.filter((other) => other === cell).length)) <= 2, cells.join(" "));
  assert.ok(known.some((entry) => entry["5,2"]?.id === "wall_5_2"), "it remembers what it saw");
});

test("in blinding dark a step refused twice running teaches it to go round whoever it cannot see", async () => {
  const shadow = { category: "warden", id: "shadow", position: { x: 5, y: 4 }, motivations: ["stationary"], activeAffinityKey: "dark:emit",
    affinities: [{ kind: "dark", expression: "emit", stacks: 8, intensity: 2 }], vitals: { health: pool(30), mana: pool(900, 400), stamina: pool(12), durability: pool(5) } };
  const holder = { ...walker, id: "holder", category: "warden", position: { x: 5, y: 1 }, motivations: ["stationary"] };
  const { end, cells } = await play(FORK, [walker, holder, shadow], 30);
  assert.equal(cells.filter((cell) => cell === "4,1").length >= 3, true, `it met the holder: ${cells.join(" ")}`);
  assert.equal(end, "exited", cells.join(" "));
  assert.ok(cells.length <= 16, `${cells.length} turns: ${cells.join(" ")}`);
});

test("a cell it was refused is tried again once the lesson lapses, so two actors in a dead end get out", async () => {
  // The first walks into a pocket and turns back; the second stands in its way until it learns that too.
  const tiles = ["##########", "#...#....#", "S........E", "#...#....#", "#........#", "##########"];
  const pair = [walker, { ...walker, id: "mate", position: { x: 2, y: 2 } }];
  const { end, cells } = await play(tiles, [...pair, barrier(5, 1), barrier(5, 2), barrier(5, 3)], 60);
  assert.equal(end, "exited", cells.join(" "));
});

// ## TODO: Test Permutations
// - a barrier it remembers is broken by someone else while out of its sight: it finds the gap when it comes back
// - the memory survives saving and restoring the Actor
