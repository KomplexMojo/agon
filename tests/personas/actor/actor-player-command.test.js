/**
 * Player command — an actor the caller COMMANDS proposes exactly that action.
 *
 * The Actor README promises that "actors driven by humans, scripts, heuristics, or AI
 * models" are replayed "on equal footing". Before this seam the only way to steer one
 * actor was `payload.proposals`, which runtime decisioning demotes to the second-to-last
 * member of the rank tuple: a solver could overrule the player. A `command` is the
 * player's decision, so the Actor turns it into the actor's sole proposal and does not
 * pose that actor to the solver. Legality is still core's call; nothing here checks walls.
 */
const assert = require("node:assert/strict");

let modulesPromise;
function loadModules() {
  modulesPromise ??= Promise.all([
    import("../../../packages/runtime/src/personas/actor/persona.js"),
    import("../../../packages/runtime/src/personas/_shared/tick-state-machine.mts"),
  ]);
  return modulesPromise;
}

const BASE_TILES = ["#######", "#.....#", "#.....#", "#.....#", "#######"];

async function proposeOnce({ actor, command, payload = {}, tick = 0 } = {}) {
  const [{ createActorPersona }, { TickPhases }] = await loadModules();
  const persona = createActorPersona({ clock: () => "fixed" });
  const observation = { tick, actors: [{ kind: 2, ...actor }] };
  const fullPayload = { actorId: actor.id, observation, baseTiles: BASE_TILES, command, ...payload };
  persona.advance({ phase: TickPhases.OBSERVE, event: "observe", payload: fullPayload, tick });
  persona.advance({ phase: TickPhases.DECIDE, event: "decide", payload: fullPayload, tick });
  return persona.advance({ phase: TickPhases.DECIDE, event: "propose", payload: fullPayload, tick });
}

const DELVER = { id: "delver_1", role: "delver", position: { x: 2, y: 2 }, motivation: { kind: "random" } };

test("a move command becomes the actor's only gameplay action, targeting the cell next to its observed position", async () => {
  const result = await proposeOnce({ actor: DELVER, command: { kind: "move", params: { direction: "east" } } });
  const gameplay = result.actions.filter((a) => a.kind !== "emit_log" && a.kind !== "emit_telemetry");
  assert.equal(gameplay.length, 1);
  assert.equal(gameplay[0].kind, "move");
  assert.equal(gameplay[0].actorId, "delver_1");
  assert.deepEqual(gameplay[0].params, { target: { x: 3, y: 2 } });
});

test("a commanded actor is not posed to the solver even when runtime decisioning is enabled", async () => {
  const result = await proposeOnce({
    actor: DELVER,
    command: { kind: "move", params: { direction: "north" } },
    payload: { runtimeDecisioning: true },
  });
  assert.deepEqual(result.effects, [], "no solver_request may be emitted for a commanded actor");
  const move = result.actions.find((a) => a.kind === "move");
  assert.deepEqual(move?.params?.target, { x: 2, y: 1 });
});

test("control check: the same actor without a command IS posed to the solver", async () => {
  const result = await proposeOnce({ actor: DELVER, payload: { runtimeDecisioning: true } });
  assert.ok(result.effects.length > 0, "without a command runtime decisioning must still emit its request");
});

test("a wait command proposes wait", async () => {
  const result = await proposeOnce({ actor: DELVER, command: { kind: "wait" } });
  const gameplay = result.actions.filter((a) => a.kind !== "emit_log" && a.kind !== "emit_telemetry");
  assert.deepEqual(gameplay.map((a) => a.kind), ["wait"]);
  assert.equal(gameplay[0].params, undefined, "a unified wait carries no params");
});

test("a move into a wall is still proposed: legality belongs to core, not the Actor", async () => {
  const actor = { ...DELVER, position: { x: 1, y: 1 } };
  const result = await proposeOnce({ actor, command: { kind: "move", params: { direction: "west" } } });
  const move = result.actions.find((a) => a.kind === "move");
  assert.deepEqual(move?.params?.target, { x: 0, y: 1 });
});

test("the commanded actor still surfaces an intention so the Moderator can order it", async () => {
  const result = await proposeOnce({ actor: DELVER, command: { kind: "move", params: { direction: "east" } } });
  assert.deepEqual(result.intentions.map((i) => i.actorId), ["delver_1"]);
});

test("malformed commands throw instead of silently falling back to autonomous play", async () => {
  await assert.rejects(
    proposeOnce({ actor: DELVER, command: { kind: "move", params: { direction: "up" } } }),
    /direction/,
  );
  await assert.rejects(proposeOnce({ actor: DELVER, command: { kind: "teleport" } }), /kind/);
});

test("an equip command proposes equipping that affinity (#202)", async () => {
  const result = await proposeOnce({ actor: DELVER, command: { kind: "equip_affinity", params: { affinityKey: "light:emit" } } });
  const gameplay = result.actions.filter((a) => a.kind !== "emit_log" && a.kind !== "emit_telemetry");
  assert.deepEqual(gameplay.map((a) => [a.kind, a.params]), [["equip_affinity", { affinityKey: "light:emit" }]]);
});

test("a cast command proposes casting at that target; range and mana are core's to judge", async () => {
  const result = await proposeOnce({ actor: DELVER, command: { kind: "cast_affinity", params: { targetId: "warden_far_away" } } });
  const gameplay = result.actions.filter((a) => a.kind !== "emit_log" && a.kind !== "emit_telemetry");
  assert.deepEqual(gameplay.map((a) => [a.kind, a.params]), [["cast_affinity", { targetId: "warden_far_away" }]]);
});

test("a take command proposes taking that holding", async () => {
  const command = { kind: "take", params: { targetId: "warden_1", holdingId: "affinity:fire:push" } };
  const result = await proposeOnce({ actor: DELVER, command });
  const gameplay = result.actions.filter((a) => a.kind !== "emit_log" && a.kind !== "emit_telemetry");
  assert.deepEqual(gameplay.map((a) => [a.kind, a.params]), [["take", command.params]]);
});

test("affinity commands with malformed params throw", async () => {
  await assert.rejects(proposeOnce({ actor: DELVER, command: { kind: "equip_affinity", params: { affinityKey: "fire" } } }), /affinityKey/);
  await assert.rejects(proposeOnce({ actor: DELVER, command: { kind: "cast_affinity", params: {} } }), /targetId/);
  await assert.rejects(proposeOnce({ actor: DELVER, command: { kind: "take", params: { targetId: "w" } } }), /holdingId/);
});

// #1128: a commanded action is classed by what it does, never by the motivation, which has no say in it.
for (const control of ["user_controlled", "ai_controlled", "stealthy", "attacking", "defending"]) {
  const fighter = { ...DELVER, motivation: { kind: control }, motivations: [control], alignment: "delver",
    affinities: [{ kind: "fire", expression: "push", stacks: 2, intensity: 1 }], activeAffinityKey: "fire:push" };
  const warden = { kind: 2, id: "warden_1", role: "warden", alignment: "warden", position: { x: 4, y: 2 } };
  const ally = { kind: 2, id: "delver_2", role: "delver", alignment: "delver", position: { x: 2, y: 1 } };
  const intent = async (command, others = [warden], exit) => {
    const result = await proposeOnce({ actor: fighter, command, payload: {
      ...(exit ? { exit } : {}),
      observation: { tick: 0, actors: [{ kind: 2, ...fighter }, ...others] } } });
    return result.intentions.map((entry) => [entry.actorId, entry.intentClass, entry.intentTag]);
  };
  const cast = (params) => ({ kind: "cast_affinity", params });
  const move = (direction) => ({ kind: "move", params: { direction } });

  test(`${control}: a commanded cast at a hostile in reach is combat, by name or at its tile`, async () => {
    assert.deepEqual(await intent(cast({ targetId: "warden_1" })), [["delver_1", 500, "in_range_combat"]]);
    assert.deepEqual(await intent(cast({ target: { x: 4, y: 2 } })), [["delver_1", 500, "in_range_combat"]]);
  });

  test(`${control}: a commanded cast at a tile is judged by the first actor on its line`, async () => {
    const near = { ...warden, position: { x: 3, y: 2 } };
    const between = { ...ally, position: { x: 3, y: 2 } };
    assert.deepEqual(await intent(cast({ target: { x: 4, y: 2 } }), [near]), [["delver_1", 500, "in_range_combat"]]);
    assert.deepEqual(await intent(cast({ target: { x: 4, y: 2 } }), [between, warden]), [["delver_1", 100, "cast_affinity"]]);
    assert.deepEqual(await intent(cast({ target: { x: 5, y: 2 } }), [near]), [["delver_1", 100, "cast_affinity"]]);
  });

  test(`${control}: a commanded equip that brings a hostile into reach is pursuit`, async () => {
    const equip = { kind: "equip_affinity", params: { affinityKey: "fire:push" } };
    assert.deepEqual(await intent(equip), [["delver_1", 400, "readies_cast"]]);
    assert.deepEqual(await intent(equip, []), [["delver_1", 100, "equip_affinity"]]);
  });

  test(`${control}: a commanded cast at an actor it cannot see itself is taken as combat, a cast at itself is not`, async () => {
    assert.deepEqual(await intent(cast({ targetId: "warden_1" }), []), [["delver_1", 500, "in_range_combat"]]);
    assert.deepEqual(await intent(cast({ targetId: "delver_1" }), []), [["delver_1", 100, "cast_affinity"]]);
  });

  test(`${control}: a commanded cast that is not combat ranks with waiting, not below it`, async () => {
    const far = { ...warden, position: { x: 5, y: 2 } };
    assert.deepEqual(await intent(cast({ targetId: "warden_1" }), [far]), [["delver_1", 100, "cast_affinity"]]);
    assert.deepEqual(await intent(cast({ targetId: "delver_2" }), [ally]), [["delver_1", 100, "cast_affinity"]]);
    assert.deepEqual(await intent(cast({ target: { x: 3, y: 2 } })), [["delver_1", 100, "cast_affinity"]]);
  });

  test(`${control}: a commanded move is pursuit, exit progress, a sidestep or a retreat`, async () => {
    const exit = { x: 5, y: 2 };
    assert.deepEqual(await intent(move("east")), [["delver_1", 400, "hostile_progress"]]);
    assert.deepEqual(await intent(move("east"), [], exit), [["delver_1", 300, "exit_progress"]]);
    assert.deepEqual(await intent(move("north"), [], exit), [["delver_1", 200, "mobile_lateral"]]);
    assert.deepEqual(await intent(move("west"), [], exit), [["delver_1", 150, "mobile_retreat"]]);
  });

  test(`${control}: every other command ranks with waiting`, async () => {
    for (const command of [{ kind: "wait" }, { kind: "equip_affinity", params: { affinityKey: "light:emit" } },
      { kind: "unequip_affinity", params: { affinityKey: "fire:push" } },
      { kind: "raise_barrier", params: { target: { x: 3, y: 2 } } },
      { kind: "take", params: { targetId: "warden_1", holdingId: "affinity:fire:push" } },
      { kind: "watch", params: { targetId: "warden_1" } }]) {
      assert.deepEqual(await intent(command), [["delver_1", 100, command.kind]]);
    }
  });
}

test("an intention names the hostile its cast is aimed at, and nothing for any other action (#1129)", async () => {
  const caster = { ...DELVER, alignment: "delver", lifecycle: "alive", motivation: { kind: "attacking" }, motivations: ["attacking"],
    affinities: [{ kind: "fire", expression: "push", stacks: 2, intensity: 1 }], activeAffinityKey: "fire:push",
    vitals: { mana: { current: 50, max: 50, regen: 1 }, stamina: { current: 10, max: 10, regen: 1 } } };
  const warden = { kind: 2, id: "warden_1", role: "warden", alignment: "warden", lifecycle: "alive", position: { x: 4, y: 2 } };
  const targets = async (command) => (await proposeOnce({ actor: caster, command,
    payload: { observation: { tick: 0, actors: [{ kind: 2, ...caster }, warden] } } })).intentions.map((entry) => entry.targetId);
  assert.deepEqual(await targets(undefined), ["warden_1"], "its own choice of cast");
  assert.deepEqual(await targets({ kind: "cast_affinity", params: { targetId: "warden_1" } }), ["warden_1"]);
  assert.deepEqual(await targets({ kind: "cast_affinity", params: { target: { x: 4, y: 2 } } }), ["warden_1"]);
  assert.deepEqual(await targets({ kind: "move", params: { direction: "east" } }), [undefined]);
});

test("a command to an actor whose motivation has no profile is still classed", async () => {
  const actor = { ...DELVER, motivation: { kind: "none_of_ours" } };
  const result = await proposeOnce({ actor, command: { kind: "equip_affinity", params: { affinityKey: "light:emit" } } });
  assert.deepEqual(result.intentions.map((entry) => [entry.intentClass, entry.intentTag]), [[100, "equip_affinity"]]);
});

// ## TODO: Test Permutations
// - every one of the eight directions maps to the matching target cell
// - a command for a stationary-kind actor proposes nothing
// - a command with a budget still goes through the Allocator's admissibility judge
// - command on an actor whose position is absent from the observation
// - an equip command for a key the actor does not hold is still proposed (core refuses it)
// - extra params on any affinity command throw
