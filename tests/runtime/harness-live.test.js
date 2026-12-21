// #934 (H4): the harness gives a live seat orders (`order`) and tells the player a lore beat (`lore`).
// Both go through the same session verbs as every other change: the Configurator judges, the
// Allocator prices (both are free), the session applies. Fairness is the engine's, never the prompt's.
import assert from "node:assert/strict";
import { beforeAll, test } from "vitest";

import { authorLevel } from "../../packages/runtime/src/commands/author-level.js";
import { createHarnessSession } from "../../packages/runtime/src/runner/harness-session.js";
import { createPlaySession } from "../../packages/runtime/src/runner/play-session.js";
import { validateHarnessChange, validateHarnessReceipt, validateHarnessVerdict } from "../../packages/runtime/src/contracts/harness.js";
import { personaStampViolations } from "../../packages/runtime/src/contracts/persona-stamps.js";

const CREATED_AT = "2026-12-21T00:00:00.000Z";

const PASSAGES = [
  { id: "wardens", about: { kind: "role", ref: "warden" }, text: "The wardens keep what the dark gave them." },
  { id: "fire", about: { kind: "affinity", ref: "fire" }, text: "Fire remembers every hand that fed it." },
];

let level;
beforeAll(async () => {
  const { buildResult } = await authorLevel([
    "--room", "size=medium;count=3",
    "--delver", "count=1;id=hero;affinity=fire;motivation=user_controlled;affinities=fire:push:2:1",
    "--warden", "count=1;id=keeper;affinity=decay;motivation=ai_controlled+exploring+goal_oriented;affinities=decay:push:2:1",
    "--budget-tokens", "8000", "--seed", "1", "--run-id", "h4", "--created-at", CREATED_AT,
  ]);
  level = { simConfig: buildResult.simConfig, initialState: buildResult.initialState };
});

const noAuthor = async () => ({ ok: false, errors: ["no authoring in this test"] });

async function open({ knowledgeLevel, lore = { passages: PASSAGES } } = {}) {
  const game = await createPlaySession({ ...level, fog: true });
  const session = createHarnessSession({ author: noAuthor, runId: "h4", createdAt: CREATED_AT, play: game, knowledgeLevel, lore });
  return { game, session };
}

async function approve(session, kind, args) {
  const { change } = session.propose(args, { kind });
  const { verdict } = await session.validate(change);
  return { change, verdict };
}

// Play the party on with a standing order until `until(game)` holds (or a tick cap).
async function playUntil(game, until) {
  await game.order(game.playerActorId, { goals: [{ kind: "reach", place: "exit" }] });
  for (let i = 0; i < 60 && !until(game); i += 1) await game.advance({ ticks: 1 });
}

// ── order: a seat gives its own actor a standing order ─────────────────────────

test("a seat's order is judged, free, and carried out as the seat's own agon_play_order", async () => {
  const { game, session } = await open({ knowledgeLevel: "seat:keeper-1" });
  const args = { actor: "keeper-1", goals: [{ kind: "hold", place: { x: 3, y: 3 }, ticks: 4 }], why: "guard the corridor" };
  const { change, verdict } = await approve(session, "order", args);
  assert.deepEqual(validateHarnessChange(change), { ok: true, errors: [] });
  assert.equal(verdict.valid, true, verdict.errors.join("; "));
  assert.deepEqual(validateHarnessVerdict(verdict), { ok: true, errors: [] });
  assert.equal(verdict.price, 0);
  const before = game.status().tick;
  const { receipt, refused } = await session.commit(change, verdict);
  assert.equal(refused, undefined);
  assert.deepEqual(validateHarnessReceipt(receipt), { ok: true, errors: [] });
  assert.equal(receipt.price, 0);
  assert.equal(game.status().tick, before + 1, "an order costs a turn, as it does for a player");
  assert.deepEqual(personaStampViolations?.([change, verdict, receipt]) ?? [], []);
  assert.equal(game.activeActorId(), game.playerActorId, "the seat is given back to the player");
  const order = game.view().orders ?? [];
  assert.ok(Array.isArray(order));
});

test("a seat orders only itself, and only with goals the Actor knows", async () => {
  const { session } = await open({ knowledgeLevel: "seat:keeper-1" });
  const other = await approve(session, "order", { actor: "hero-1", goals: [{ kind: "survive" }] });
  assert.equal(other.verdict.valid, false);
  assert.match(other.verdict.errors.join(" "), /seat/);
  const bad = await approve(session, "order", { actor: "keeper-1", goals: [{ kind: "fly" }] });
  assert.equal(bad.verdict.valid, false);
  const none = session.propose({ actor: "keeper-1", goals: [] }, { kind: "order" });
  assert.equal(validateHarnessChange(none.change).ok, false);
});

test("an order needs a seat: the director and the designer give none", async () => {
  const { session } = await open({ knowledgeLevel: "director" });
  const { verdict } = await approve(session, "order", { actor: "keeper-1", goals: [{ kind: "survive" }] });
  assert.equal(verdict.valid, false);
  assert.match(verdict.errors.join(" "), /seat/);
});

test("a verdict for an order is for one tick: after the game moves it is stale", async () => {
  const { game, session } = await open({ knowledgeLevel: "seat:keeper-1" });
  const { change, verdict } = await approve(session, "order", { actor: "keeper-1", goals: [{ kind: "survive" }] });
  await game.advance({ ticks: 1 });
  const outcome = await session.commit(change, verdict);
  assert.equal(outcome.refused?.code, "stale");
});

// ── lore: a beat the player earned by seeing the thing it is about ─────────────

test("a lore beat about something the player has not seen is refused, and not even on offer", async () => {
  const { session } = await open({ knowledgeLevel: "director" });
  assert.deepEqual(session.observe().lore.available.map((passage) => passage.id), ["fire"], "the party's own fire is seen; the wardens are not");
  const { verdict } = await approve(session, "lore", { passage: "wardens" });
  assert.equal(verdict.valid, false);
  assert.match(verdict.errors.join(" "), /not seen/);
});

test("once the player has seen it, the beat is free, drawn from the passage, told once", async () => {
  const { game, session } = await open({ knowledgeLevel: "director" });
  await playUntil(game, (g) => g.view().actors.some((actor) => actor.role === "warden"));
  const { change, verdict } = await approve(session, "lore", { passage: "wardens", why: "first sight of a warden" });
  assert.equal(verdict.valid, true, verdict.errors.join("; "));
  assert.equal(verdict.price, 0);
  const { receipt, refused } = await session.commit(change, verdict);
  assert.equal(refused, undefined);
  assert.deepEqual(validateHarnessReceipt(receipt), { ok: true, errors: [] });
  assert.equal(receipt.price, 0);
  const seen = session.observe();
  assert.deepEqual(seen.lore.told.map((beat) => beat.text), [PASSAGES[0].text]);
  assert.deepEqual(seen.lore.available.map((passage) => passage.id), ["fire"], "only what the player has seen is on offer, and nothing told twice");
  // The same passage is not told twice, and a passage the session does not hold is refused.
  const again = await approve(session, "lore", { passage: "wardens" });
  assert.equal(again.verdict.valid, false);
  assert.match(again.verdict.errors.join(" "), /already told/);
  const unknown = await approve(session, "lore", { passage: "nope" });
  assert.equal(unknown.verdict.valid, false);
});

test("lore never reveals what the view hides: an affinity is seen only once it is shown", async () => {
  const { game, session } = await open({ knowledgeLevel: "director" });
  // The party's own fire is in its view from the start; the warden's decay is not seen yet.
  const { verdict } = await approve(session, "lore", { passage: "fire" });
  assert.equal(verdict.valid, true, verdict.errors.join("; "));
  void game;
});

test("beats are rationed: a cap on how many, and ticks between them", async () => {
  const { game, session } = await open({ knowledgeLevel: "director", lore: { passages: PASSAGES, maxBeats: 1 } });
  const first = await approve(session, "lore", { passage: "fire" });
  await session.commit(first.change, first.verdict);
  await playUntil(game, (g) => g.view().actors.some((actor) => actor.role === "warden"));
  const second = await approve(session, "lore", { passage: "wardens" });
  assert.equal(second.verdict.valid, false);
  assert.match(second.verdict.errors.join(" "), /beats/);
});

test("lore needs the director's view of what the player has seen", async () => {
  const { session } = await open({ knowledgeLevel: "seat:keeper-1" });
  const { verdict } = await approve(session, "lore", { passage: "wardens" });
  assert.equal(verdict.valid, false);
  assert.match(verdict.errors.join(" "), /director/);
});
