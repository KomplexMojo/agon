// #953: an author change adds to the committed level; `replaces` starts over or redoes one change.
import assert from "node:assert/strict";
import { test } from "vitest";

import { createInProcessAuthorHost, createRecordedHarnessProvider, defaultHarnessTools } from "../../packages/adapters-cli/src/adapters/harness/index.js";
import { harnessTools } from "../../packages/adapters-cli/src/mcp/tools/harness.mjs";
import { runHarnessAgent } from "../../packages/runtime/src/commands/harness-host.js";
import { validateHarnessChange } from "../../packages/runtime/src/contracts/harness.js";
import { layerHarnessChange } from "../../packages/runtime/src/personas/orchestrator/controller.js";
import { createHarnessSession } from "../../packages/runtime/src/runner/harness-session.js";

const CREATED_AT = "2026-12-21T00:00:00.000Z";
const FIRST = { room: [{ size: "medium", count: 2 }], delver: [{ count: 1, id: "hero", motivation: "user_controlled" }], budgetTokens: 3000 };
const MORE = { room: [{ size: "small", count: 1 }], warden: [{ count: 1, id: "guard", affinity: "fire", motivation: "defending" }] };

function open(options = {}) {
  const levels = [];
  const author = createInProcessAuthorHost({ seed: 7, onBuilt: (built) => { levels.push(built); } });
  return { levels, author, session: createHarnessSession({ author, runId: "layer", createdAt: CREATED_AT, ...options }) };
}
async function build(session, args, options) {
  const { change } = session.propose(args, options);
  const { verdict } = await session.validate(change);
  return { change, verdict, ...(await session.commit(change, verdict)) };
}
const roles = (built) => Object.values(built.initialState.presentation).map((entry) => entry.category);
const count = (built, role) => roles(built).filter((entry) => entry === role).length;
const rooms = (built) => built.simConfig.layout.data.rooms.length;

test("a second commit keeps the first one's content, and the budget is the total", async () => {
  const { session, levels } = open();
  const first = await build(session, FIRST);
  const second = await build(session, MORE);
  assert.deepEqual(second.verdict.errors, []);
  assert.equal(rooms(levels[1]), 3);
  assert.equal(count(levels[1], "delver"), 1);
  assert.equal(count(levels[1], "warden"), 1);
  assert.ok(second.receipt.price > first.receipt.price);
  const { budget } = session.observe().level;
  assert.deepEqual(budget, { granted: 3000, spent: second.receipt.price, remaining: 3000 - second.receipt.price });
});

test("replacing the level leaves only the new change", async () => {
  const { session, levels } = open();
  await build(session, FIRST);
  await build(session, { ...MORE, budgetTokens: 3000 }, { replaces: "level" });
  assert.equal(rooms(levels[1]), 1);
  assert.equal(count(levels[1], "delver"), 0);
});

test("a change that cannot be added is refused, and the level stands", async () => {
  const { session } = open();
  const first = await build(session, FIRST);
  const { change } = session.propose({ room: [{ size: "gigantic", count: 1 }] });
  assert.equal((await session.validate(change)).verdict.valid, false);
  const stray = session.propose(MORE, { replaces: "sha256:nothing" }).change;
  assert.match((await session.validate(stray)).verdict.errors[0], /not a change this level was built from/);
  assert.equal(session.observe().stateId, first.receipt.stateId);
});

test("layers survive a save, are never observed, and a save from before them must replace", async () => {
  const { session, author } = open();
  await build(session, FIRST);
  assert.ok(!JSON.stringify(session.observe()).includes("user_controlled"));
  const saved = session.save();
  const resumed = createHarnessSession({ author, from: saved });
  assert.equal((await build(resumed, MORE)).verdict.valid, true);

  const { layers, ...old } = saved;
  assert.equal(layers.length, 1);
  const before = createHarnessSession({ author, from: old });
  assert.match((await before.validate(before.propose(MORE).change)).verdict.errors[0], /replace the whole level/);
  assert.ok((await build(before, FIRST, { replaces: "level" })).receipt);
});

test("a run's correction takes the place of its own build, on the level the run began with", async () => {
  const { session, levels } = open();
  await build(session, FIRST);
  const call = (args) => ({ message: { content: "", toolCalls: [{ id: "c", name: "agon_create", arguments: JSON.stringify(args) }] }, usage: { totalTokens: 1 } });
  const provider = createRecordedHarnessProvider({ replies: [call({ room: ["size=small;count=3"] }), call(MORE)], model: "m" });
  let clock = 0;
  const result = await runHarnessAgent({ provider, session, tools: defaultHarnessTools(), request: "Add a guarded room.", policy: { finalCheck: true }, now: () => (clock += 1) });
  assert.equal(result.turns.length, 2);
  assert.equal(rooms(levels[1]), 5);
  assert.equal(rooms(levels[2]), 3);
  assert.equal(count(levels[2], "warden"), 1);
  assert.match(provider.requests[0].messages[0].content, /already built/);
});

test("lists run on, single values take the latest, and a new grade drops earlier token caps", () => {
  const layers = [{ changeId: "a", args: { room: "size=small", budgetTokens: 100, seed: 4 } }];
  const { args } = layerHarnessChange({ layers, change: { changeId: "b", args: { room: ["size=large"], grade: "S" } } });
  assert.deepEqual(args, { room: ["size=small", "size=large"], seed: 4, grade: "S" });
});

test("replaces is part of the change's id, only for author changes, and reachable from MCP", () => {
  const { session } = open();
  const add = session.propose(FIRST).change;
  const replace = session.propose(FIRST, { replaces: "level" }).change;
  assert.notEqual(add.changeId, replace.changeId);
  assert.deepEqual(validateHarnessChange(replace).errors, []);
  assert.equal(validateHarnessChange({ ...replace, kind: "lore" }).ok, false);
  const tool = harnessTools.find((entry) => entry.name === "agon_harness_propose");
  assert.ok(tool.inputSchema.properties.replace);
});

// ## TODO: Test Permutations
