// #933 (H3): the Configurator judges an injection against the live level and holds it to the
// engine's fairness rules: placement, sight, never lethal on arrival, rate, a live cap, removals.
import assert from "node:assert/strict";
import { test } from "vitest";

import { arrivalReach, freeInjectionId, judgeInjection } from "../../../packages/runtime/src/personas/configurator/controller.js";

const warden = { id: "imp-1", capabilities: { canMove: true }, affinities: [{ kind: "decay", expression: "push", stacks: 2 }] };
const element = { ok: true, draftId: "imp-1", actor: warden, category: "warden" };
const live = {
  tick: 10, width: 10, height: 3,
  terrain: [...Array(10).fill("wall"), "wall", ...Array(8).fill("floor"), "wall", ...Array(10).fill("wall")],
  actors: [{ id: "hero-1", position: { x: 1, y: 1 }, lifecycle: "alive" }, { id: "imp-1", position: { x: 9, y: 0 }, lifecycle: "defeated" }],
  partyIds: ["hero-1"],
  partySight: ["1,1", "2,1"],
};
const pool = { injected: [], lastAppliedAtTick: null, minTicksBetween: 5, maxLive: 2 };
const add = (x, extra = {}) => ({ op: "add", element: "warden", at: { x, y: 1 }, ...extra });

test("a fair arrival: open floor, out of sight, out of reach; it gets an id nobody has", () => {
  const judged = judgeInjection({ args: add(8), live, pool, element });
  assert.deepEqual(judged.errors, []);
  assert.equal(judged.actor.id, "imp-1-2");
  assert.deepEqual(judged.actor.position, { x: 8, y: 1 });
  assert.ok(judged.fairness.some((line) => /out of the party's sight/.test(line)));
});

test("refused: a wall, a taken cell, the party's sight, and the element's reach", () => {
  assert.match(judgeInjection({ args: { ...add(0) }, live, pool, element }).errors.join(), /not floor/);
  assert.match(judgeInjection({ args: add(1), live, pool, element }).errors.join(), /taken/);
  assert.match(judgeInjection({ args: add(2), live, pool, element }).errors.join(), /sight/);
  assert.equal(arrivalReach(warden), 3);
  assert.match(judgeInjection({ args: add(4), live, pool, element }).errors.join(), /within its reach \(3\)/);
  assert.deepEqual(judgeInjection({ args: add(5), live, pool, element }).errors, []);
});

test("rate and live cap", () => {
  const recent = { ...pool, lastAppliedAtTick: 8 };
  assert.match(judgeInjection({ args: add(8), live, pool: recent, element }).errors.join(), /every 5 ticks: the next can land at tick 13/);
  const full = { ...pool, injected: [{ actorId: "a", status: "queued", at: { x: 7, y: 1 } }, { actorId: "b", status: "queued", at: { x: 6, y: 1 } }] };
  assert.match(judgeInjection({ args: add(8), live, pool: full, element }).errors.join(), /at most 2 injected elements alive at once/);
  assert.match(judgeInjection({ args: add(7), live, pool: { ...pool, injected: [full.injected[0]] }, element }).errors.join(), /taken/);
});

test("only this session's own, living elements can be removed", () => {
  assert.match(judgeInjection({ args: { op: "remove", actorId: "hero-1" }, live, pool }).errors.join(), /only an element this harness added/);
  const mine = { ...pool, injected: [{ actorId: "imp-1", status: "applied" }] };
  assert.match(judgeInjection({ args: { op: "remove", actorId: "imp-1" }, live, pool: mine }).errors.join(), /no longer in the game/);
});

test("free ids", () => {
  assert.equal(freeInjectionId("imp-1", []), "imp-1");
  assert.equal(freeInjectionId("imp-1", ["imp-1", "imp-1-2"]), "imp-1-3");
});
