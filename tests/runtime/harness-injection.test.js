// #933 (H3): a harness injects an element into a live game. Validate runs the authoring path for
// that element alone (Director drafts, Configurator judges it against the live level, Allocator
// prices it against the injection budget the player's difficulty grade grants); commit queues it
// and the Moderator applies it at the next tick boundary. Fairness is the engine's, never the prompt's.
import assert from "node:assert/strict";
import { beforeAll, test } from "vitest";

import { authorLevel } from "../../packages/runtime/src/commands/author-level.js";
import { createHarnessSession } from "../../packages/runtime/src/runner/harness-session.js";
import { createPlaySession } from "../../packages/runtime/src/runner/play-session.js";
import { validateHarnessChange, validateHarnessReceipt, validateHarnessVerdict } from "../../packages/runtime/src/contracts/harness.js";
import { personaStampViolations } from "../../packages/runtime/src/contracts/persona-stamps.js";

const CREATED_AT = "2026-12-21T00:00:00.000Z";
const WARDEN = "count=1;id=imp;affinity=decay;motivation=stationary;affinities=decay:push:2:1";

// The real `agon create` build, in process, for the arguments these tests use.
async function author(args, { runId, createdAt }) {
  const argv = [];
  for (const key of ["room", "delver", "warden", "hazard", "resource"]) for (const spec of args[key] || []) argv.push(`--${key}`, typeof spec === "string" ? spec : JSON.stringify(spec));
  if (args.budgetTokens !== undefined) argv.push("--budget-tokens", String(args.budgetTokens));
  if (args.seed !== undefined) argv.push("--seed", String(args.seed));
  try {
    const { buildResult } = await authorLevel([...argv, "--run-id", runId, "--created-at", createdAt]);
    return { ok: true, budgetReceipt: buildResult.budgetReceipt, level: { simConfig: buildResult.simConfig, initialState: buildResult.initialState } };
  } catch (error) {
    return { ok: false, errors: [error.message] };
  }
}

let level;
let far;
let near;
beforeAll(async () => {
  const { buildResult } = await authorLevel([
    "--room", "size=medium;count=3",
    "--delver", "count=1;id=hero;motivation=user_controlled",
    "--budget-tokens", "8000", "--seed", "1", "--run-id", "h3", "--created-at", CREATED_AT,
  ]);
  level = { simConfig: buildResult.simConfig, initialState: buildResult.initialState };
  const game = await createPlaySession({ ...level, fog: true });
  const hero = game.view().player.position;
  const sight = game.view().sight;
  const { width, terrain } = level.simConfig.layout.data;
  const taken = new Set(level.initialState.actors.map((actor) => `${actor.position.x},${actor.position.y}`));
  const floor = terrain.map((kind, index) => ({ kind, x: index % width, y: Math.floor(index / width) }))
    .filter((cell) => cell.kind === "floor" && !taken.has(`${cell.x},${cell.y}`));
  const distance = (cell) => Math.max(Math.abs(cell.x - hero.x), Math.abs(cell.y - hero.y));
  const unseen = floor.filter((cell) => sight[cell.y][cell.x] !== "v");
  far = unseen.sort((a, b) => distance(b) - distance(a))[0];
  // In the player's sight (a dark level: one step around it), and next to it.
  near = floor.filter((cell) => distance(cell) === 1 && sight[cell.y][cell.x] === "v")[0];
});

async function open({ injection = { grade: "C" }, knowledgeLevel = "director" } = {}) {
  const game = await createPlaySession({ ...level, fog: true });
  const session = createHarnessSession({ author, runId: "h3", createdAt: CREATED_AT, play: game, knowledgeLevel, injection });
  return { game, session };
}
const add = (at, extra = {}) => ({ op: "add", element: "warden", spec: WARDEN, at: { x: at.x, y: at.y }, why: "the run is too easy", ...extra });

test("validate prices the element alone against the injection budget; commit queues it for the next tick", async () => {
  const { game, session } = await open();
  const { change } = session.propose(add(far), { kind: "inject" });
  assert.deepEqual(validateHarnessChange(change).errors, []);
  const { verdict } = await session.validate(change);
  assert.deepEqual(validateHarnessVerdict(verdict).errors, []);
  assert.deepEqual(verdict.errors, []);
  assert.equal(verdict.valid, true);
  assert.ok(verdict.price > 0 && verdict.price < 200, "the warden's own lines, not the stub room's");
  assert.ok(verdict.budget.granted > 0);
  assert.equal(verdict.budget.remainingAfter, verdict.budget.granted - verdict.price);
  assert.ok(verdict.fairness.length > 0, "the fairness checks it passed are named");
  // Validating plays and queues nothing.
  assert.deepEqual(game.injections(), []);

  const { receipt } = await session.commit(change, verdict);
  assert.deepEqual(validateHarnessReceipt(receipt).errors, []);
  assert.equal(receipt.price, verdict.price);
  assert.equal(receipt.appliedAtTick, 1);
  assert.deepEqual(personaStampViolations([change, verdict, receipt, receipt.budgetReceipt]), []);

  await game.act({ kind: "wait" });
  const arrived = game.debugView().actors.find((actor) => actor.role === "warden");
  assert.ok(arrived, "the warden arrived at the tick boundary");
  assert.deepEqual(arrived.position, { x: far.x, y: far.y });
  assert.equal(game.injections()[0].tokenCost, verdict.price, "it brings what it cost (#976)");
  const observation = session.observe();
  assert.deepEqual(observation.budget.injection.spent, verdict.price);
  assert.ok(observation.events.some((event) => event.kind === "injection_applied" && event.actorId === arrived.id));
});

test("in the player's sight only when marked revealOk, and never within reach of the party on arrival", async () => {
  const { session } = await open();
  // A resource reaches nobody, so only its being seen is in question.
  const resource = { element: "resource", spec: "permanenceMode=permanent;vital=mana;delta=3" };
  const seen = await session.validate(session.propose(add(near, resource), { kind: "inject" }).change);
  assert.equal(seen.verdict.valid, false);
  assert.match(seen.verdict.errors.join("\n"), /sight/);
  const marked = await session.validate(session.propose(add(near, { ...resource, revealOk: true }), { kind: "inject" }).change);
  assert.deepEqual(marked.verdict.errors, []);
  // A warden whose push reaches two cells may not arrive one step from the player, seen or not.
  const close = await session.validate(session.propose(add(near, { revealOk: true }), { kind: "inject" }).change);
  assert.equal(close.verdict.valid, false);
  assert.match(close.verdict.errors.join("\n"), /reach/);
});

test("the injection budget is the grade's and cannot be overspent; no grade, no injections", async () => {
  const easy = await open({ injection: { grade: "H" } });
  const heavy = "count=1;id=brute;affinity=decay;motivation=stationary;affinities=decay:push:6:4;vitals=health:200:5";
  const { verdict } = await easy.session.validate(easy.session.propose(add(far, { spec: heavy }), { kind: "inject" }).change);
  assert.equal(verdict.valid, false);
  assert.match(verdict.errors.join("\n"), /injection budget/);
  assert.equal(verdict.ask.length, 1, "a question for the person: spend less or raise the difficulty");

  const none = await open({ injection: null });
  const refused = await none.session.validate(none.session.propose(add(far), { kind: "inject" }).change);
  assert.equal(refused.verdict.valid, false);
  assert.match(refused.verdict.errors.join("\n"), /difficulty grade/);
});

test("a rate limit between injections and a cap on injected elements alive at once", async () => {
  const { game, session } = await open({ injection: { grade: "S", minTicksBetween: 3, maxLive: 1 } });
  const first = session.propose(add(far), { kind: "inject" }).change;
  await session.commit(first, (await session.validate(first)).verdict);
  await game.act({ kind: "wait" });
  const second = session.propose(add(far, { spec: WARDEN.replace("id=imp", "id=imp2"), at: { x: far.x, y: far.y } }), { kind: "inject" }).change;
  const early = (await session.validate(second)).verdict;
  assert.match(early.errors.join("\n"), /every 3 ticks/);
  for (let i = 0; i < 3; i += 1) await game.act({ kind: "wait" });
  const capped = (await session.validate(session.propose(add(far, { spec: WARDEN.replace("id=imp", "id=imp2") }), { kind: "inject" }).change)).verdict;
  assert.match(capped.errors.join("\n"), /alive at once/);
});

test("only an element the harness added can be removed, free, at the next tick boundary", async () => {
  const { game, session } = await open();
  const change = session.propose(add(far), { kind: "inject" }).change;
  await session.commit(change, (await session.validate(change)).verdict);
  await game.act({ kind: "wait" });
  const injectedId = game.injections()[0].actorId;
  const own = (await session.validate(session.propose({ op: "remove", actorId: "hero-1" }, { kind: "inject" }).change)).verdict;
  assert.equal(own.valid, false);
  assert.match(own.errors.join("\n"), /only an element this harness added/);
  const removal = session.propose({ op: "remove", actorId: injectedId, why: "too hard" }, { kind: "inject" }).change;
  const verdict = (await session.validate(removal)).verdict;
  assert.equal(verdict.valid, true);
  assert.equal(verdict.price, 0);
  const { receipt } = await session.commit(removal, verdict);
  assert.deepEqual(validateHarnessReceipt(receipt).errors, []);
  await game.act({ kind: "wait" });
  assert.equal(game.debugView().actors.find((actor) => actor.id === injectedId).exited, true);
});

test("a verdict for an earlier tick is stale", async () => {
  const { game, session } = await open();
  const change = session.propose(add(far), { kind: "inject" }).change;
  const { verdict } = await session.validate(change);
  await game.act({ kind: "wait" });
  const { refused } = await session.commit(change, verdict);
  assert.equal(refused.code, "stale");
});

test("an injection core refuses at the tick boundary is refunded and reported", async () => {
  const { game, session } = await open();
  const change = session.propose(add(far), { kind: "inject" }).change;
  const { verdict } = await session.validate(change);
  // Something else claims the cell first: queued before the commit, so applied before it.
  const blocker = structuredClone(level.initialState.actors.find((actor) => actor.id === "hero-1"));
  game.inject({ op: "add", category: "delver", actor: { ...blocker, id: "squatter", motivations: ["stationary"], position: { x: far.x, y: far.y } }, movementStamina: 1 });
  const { receipt } = await session.commit(change, verdict);
  assert.ok(receipt, "the commit itself is accepted: the cell was free when it was judged");
  await game.act({ kind: "wait" });
  assert.equal(game.injections().find((entry) => entry.injectionId === receipt.meta.id)?.status, "refused");
  const observation = session.observe();
  assert.equal(observation.budget.injection.spent, 0, "refunded");
  assert.ok(observation.events.some((event) => event.kind === "injection_refused"));
});

test("without a live game there is nothing to inject into", async () => {
  const session = createHarnessSession({ author, runId: "h3", createdAt: CREATED_AT });
  const { verdict } = await session.validate(session.propose(add(far), { kind: "inject" }).change);
  assert.equal(verdict.valid, false);
  assert.match(verdict.errors.join("\n"), /live game/);
});

test("the injection budget and what was injected are kept in the save", async () => {
  const { game, session } = await open();
  const change = session.propose(add(far), { kind: "inject" }).change;
  await session.commit(change, (await session.validate(change)).verdict);
  const saved = session.save();
  assert.equal(saved.injection.grade, "C");
  assert.equal(saved.injection.injected.length, 1);
  const resumed = createHarnessSession({ author, from: saved, play: game });
  assert.equal(resumed.observe().budget.injection.spent, saved.injection.spent);
});
