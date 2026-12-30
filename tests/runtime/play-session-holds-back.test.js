"use strict";

/**
 * #1180: `view().actors` says why a fighter in sight does not cast (`holdsBack`), so a game can show it,
 * and the notices and the terminal word it. Only what the seat sees: never someone out of sight, on
 * either end.
 */
const assert = require("node:assert/strict");

const { buildUnifiedLevel, viableVitals } = require("../fixtures/ui-ascii/unified-level.mjs");

const HALL = ["###########", "S.........#", "#.........#", "#.........#", "#.........E", "###########"];
const push = (kind, stacks = 1) => ({ kind, expression: "push", stacks, intensity: 1 });
const LIGHT = { kind: "light", expression: "emit", stacks: 6, intensity: 1 };

function actor(category, id, position, motivations, slots) {
  const keys = slots.map((slot) => `${slot.kind}:${slot.expression}`);
  return { category, id, position, motivations, affinities: slots, activeAffinityKey: keys[0],
    ...(keys.length > 1 ? { affinitySlots: keys.length, equippedAffinityKeys: keys } : {}),
    vitals: viableVitals({ health: 200, mana: 200, stamina: 60 }) };
}

/** A delver that wears the warden's own push and strikes with another, `turns` turns in. */
async function played({ warden = ["defending"], extra = [], hero = [], turns = 3, fog = true, command } = {}) {
  const { createPlaySession } = await import("../../packages/runtime/src/runner/play-session.js");
  const level = buildUnifiedLevel({ id: "holds_back", tiles: HALL, approaches: { rooms: [{ id: "R1", x: 1, y: 1, width: 9, height: 4 }] },
    actors: [actor("delver", "hero", { x: 4, y: 2 }, ["user_controlled"], [push("earth"), push("fire"), ...hero]),
      actor("warden", "guard", { x: 5, y: 2 }, warden, [push("fire"), ...extra])] });
  const session = await createPlaySession({ simConfig: level.simConfig, initialState: level.initialState, playerActorId: "hero", fog });
  for (let turn = 0; turn < turns; turn += 1) await session.act(command ?? { kind: "wait" });
  return session;
}
const guardIn = (view) => view.actors.find((entry) => entry.id === "guard");

for (const warden of [["defending"], ["stationary", "defending"]]) {
  test(`the view says why a ${warden.join("+")} warden does not cast`, async () => {
    const view = (await played({ warden })).view();
    assert.deepEqual(guardIn(view)?.holdsBack, { reason: "casts_take_nothing", targetId: "hero", targetLabel: view.player.label });
  });
}

test("a warden that steps out of reach says why too", async () => {
  const session = await played({ hero: [LIGHT], turns: 2, command: { kind: "cast_affinity", params: { targetId: "guard", affinityKey: "earth:push" } } });
  const guard = guardIn(session.view());
  assert.notDeepEqual(guard.position, { x: 5, y: 2 });
  assert.equal(guard.holdsBack?.reason, "casts_take_nothing");
});

test("a warden with a weapon left says nothing, nor does one before it has tried", async () => {
  assert.equal(guardIn((await played({ extra: [push("water")] })).view()).holdsBack, undefined);
  assert.equal(guardIn((await played({ turns: 0 })).view()).holdsBack, undefined);
});

test("it is gone once the warden casts again", async () => {
  const session = await played({ warden: ["stationary", "defending"], turns: 3 });
  const seen = [];
  for (let turn = 0; turn < 10; turn += 1) {
    await session.act({ kind: "wait" });
    const view = session.view();
    seen.push({ cast: view.casts.some((cast) => cast.sourceId === "guard"), says: Boolean(guardIn(view).holdsBack) });
  }
  assert.ok(seen.some((row) => row.cast), JSON.stringify(seen));
  assert.ok(seen.every((row) => row.cast !== row.says), JSON.stringify(seen));
});

test("the notice carries it, and the default words say it", async () => {
  const { buildNotices } = await import("../../packages/runtime/src/controls/notices.js");
  const { formatMessage } = await import("../../packages/runtime/src/controls/message-catalogue.js");
  const view = (await played()).view();
  const notice = buildNotices(view).find((entry) => entry.id === "notice.inSight" && entry.params.actor.id === "guard");
  assert.deepEqual(notice.params.holdsBack, { ...guardIn(view).holdsBack, self: true });
  assert.match(formatMessage(notice), /its casts do nothing to you/);
  assert.match(formatMessage({ ...notice, params: { ...notice.params, holdsBack: { reason: "casts_take_nothing", targetId: "pal", targetLabel: "D2" } } }),
    /its casts do nothing to D2/);
});

// ## TODO: Test Permutations
// - under fog, a warden holding back from a party member the seat does not see
