/**
 * #1129: the first-strike rule is bound to core resolution. The runner reads the facts (stamina,
 * whether the target could see its attacker) and applies the Moderator's order.
 */
const assert = require("node:assert/strict");
const { buildUnifiedLevel, viableVitals } = require("../fixtures/ui-ascii/unified-level.mjs");

const CAST = (targetId) => ({ kind: "cast_affinity", params: { targetId } });
const CORRODE = Object.freeze({ kind: "corrode", expression: "push", stacks: 2, intensity: 1 });

async function start(actors, seed = 0) {
  const [{ createRuntime }, { createCore }] = await Promise.all([
    import("../../packages/runtime/src/runner/runtime.js"),
    import("../../packages/core-ts/src/index.ts"),
  ]);
  const runtime = createRuntime({ core: createCore(), adapters: {}, clock: () => "2026-12-24T00:00:00.000Z" });
  await runtime.init({ seed, ...buildUnifiedLevel({
    id: "first_strike", tiles: ["##########", "S........E", "##########"],
    actors: actors.map(({ id, category, x, stamina = 60, motivation = "attacking", affinities = [CORRODE] }) => ({
      category, id, position: { x, y: 1 }, motivations: [motivation],
      affinities, activeAffinityKey: "corrode:push",
      ...(affinities.length > 1 ? { affinitySlots: affinities.length,
        equippedAffinityKeys: affinities.map((entry) => `${entry.kind}:${entry.expression}`) } : {}),
      vitals: { ...viableVitals({ health: 30, mana: 400, durability: 500 }), stamina: { current: stamina, max: 60, regen: 0 } },
    })),
  }) });
  return runtime;
}
const casts = (runtime) => runtime.getTickFrames().filter((frame) => frame.phaseDetail === "apply").at(-1)
  .acceptedActions.filter((action) => action.kind === "cast_affinity").map((action) => action.actorId);

for (const [delver, warden] of [["aaa", "zzz"], ["zzz", "aaa"]]) {
  test(`the fresher attacker casts first, whichever is called what (${delver}, ${warden})`, async () => {
    const pair = (tired) => [{ id: delver, category: "delver", x: 3, stamina: tired === delver ? 20 : 40 },
      { id: warden, category: "warden", x: 4, stamina: tired === warden ? 20 : 40 }];
    for (const [tired, fresh] of [[delver, warden], [warden, delver]]) {
      const runtime = await start(pair(tired));
      await runtime.step();
      assert.deepEqual(casts(runtime), [fresh, tired]);
    }
  });

  test(`an attacker hidden in its own dark casts first, though tired (${delver}, ${warden})`, async () => {
    const hidden = [CORRODE, { kind: "dark", expression: "emit", stacks: 1, intensity: 3 }];
    const pair = (affinities) => [{ id: delver, category: "delver", x: 3, stamina: 20, motivation: "user_controlled", affinities },
      { id: warden, category: "warden", x: 4, stamina: 40, motivation: "ai_controlled" }];
    const step = async (affinities) => {
      const runtime = await start(pair(affinities));
      await runtime.step({ actorCommands: { [delver]: CAST(warden), [warden]: CAST(delver) } });
      return casts(runtime);
    };
    assert.deepEqual(await step([CORRODE]), [warden, delver], "in plain sight the fresher one goes first");
    assert.deepEqual(await step(hidden), [delver, warden]);
  });
}

test("between equal attackers the run's seed decides, and the same seed decides the same way", async () => {
  const firsts = async () => {
    const out = [];
    for (let seed = 0; seed < 12; seed += 1) {
      const runtime = await start([{ id: "aaa", category: "delver", x: 3 }, { id: "zzz", category: "warden", x: 4 }], seed);
      await runtime.step();
      out.push(casts(runtime)[0]);
    }
    return out;
  };
  const once = await firsts();
  assert.deepEqual(await firsts(), once);
  assert.deepEqual(new Set(once), new Set(["aaa", "zzz"]));
});

test("the coin is drawn anew each turn of one run", async () => {
  const runtime = await start([{ id: "aaa", category: "delver", x: 2, motivation: "user_controlled" },
    { id: "zzz", category: "warden", x: 7, motivation: "ai_controlled" }]);
  const firsts = new Set();
  for (let i = 0; i < 16; i += 1) {
    await runtime.step({ actorCommands: { aaa: { kind: "wait" }, zzz: { kind: "wait" } } });
    firsts.add(runtime.getTickFrames().filter((frame) => frame.phaseDetail === "apply").at(-1).acceptedActions[0].actorId);
  }
  assert.deepEqual(firsts, new Set(["aaa", "zzz"]));
});

// ## TODO: Test Permutations
// - three attackers around one target, for every listing of the roster
