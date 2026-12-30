const assert = require("node:assert/strict");

test("actor persona emits runtime-decision solver requests from live observation context", async () => {
  const { createActorPersona } = await import(
    "../../../packages/runtime/src/personas/actor/persona.js"
  );
  const { TickPhases } = await import(
    "../../../packages/runtime/src/personas/_shared/tick-state-machine.mts"
  );

  const persona = createActorPersona({ clock: () => "2026-03-15T00:00:00Z" });
  const actorId = "boss_1";
  const initialState = {
    actors: [
      {
        id: actorId,
        role: "boss",
        kind: "motivated",
        motivation: { kind: "attacking" },
        runtimeDecisioning: true,
        decisionMode: "solver",
      },
    ],
  };
  const observation = {
    tick: 2,
    actors: [
      {
        id: actorId,
        kind: 2,
        role: "boss",
        position: { x: 1, y: 1 },
        vitals: {
          health: { current: 9, max: 10, regen: 0 },
          mana: { current: 3, max: 5, regen: 0 },
          stamina: { current: 2, max: 4, regen: 0 },
        },
      },
      { id: "def_1", kind: 2, role: "defender", position: { x: 2, y: 1 } },
      { id: "def_2", kind: 2, role: "defender", position: { x: 1, y: 2 } },
      { id: "stationary_source", alignment: "dungeon", position: { x: 0, y: 1 },
        lifecycle: "alive", defeatVital: "durability", motivations: [], holdings: [],
        affinities: [{ kind: "fire", expression: "emit", stacks: 1 }], activeAffinityKey: "fire:emit" },
    ],
    tiles: {
      kinds: [
        [0, 0, 0],
        [0, 0, 0],
        [0, 0, 0],
      ],
    },
  };

  // CR.6 — observation, tiles and affinityEffects travel with every advance; the
  // Actor no longer carries them over from the OBSERVE call.
  const observeContext = {
    actorId,
    initialState,
    observation,
    baseTiles: [
      "...",
      "...",
      "..E",
    ],
    affinityEffects: {
      hazards: [{ id: "hazard_1", kind: "hazard", position: { x: 0, y: 1 }, affinity: "fire", expression: "emit", stacks: 1 }],
    },
  };
  persona.advance({ phase: TickPhases.OBSERVE, event: "observe", payload: observeContext, tick: 2 });
  persona.advance({ phase: TickPhases.DECIDE, event: "decide", payload: observeContext, tick: 2 });
  const result = persona.advance({
    phase: TickPhases.DECIDE,
    event: "propose",
    payload: {
      ...observeContext,
      runId: "run_actor_runtime_decision",
      hazards: [
        {
          id: "hazard_1_secondary",
          kind: "hazard",
          x: 2,
          y: 2,
          affinity: { kind: "water", expression: "emit", stacks: 2 },
        },
      ],
    },
    tick: 3,
  });

  assert.equal(result.actions.length, 0);
  assert.equal(result.effects.length, 1);
  assert.equal(result.effects[0].kind, "solver_request");
  assert.equal(result.context.lastSolverRequest.options.engine, "z3");
  const envelope = result.effects[0].request.problem.data;
  assert.equal(envelope.contract, "runtime-decision-v1");
  assert.equal(envelope.actor.id, actorId);
  assert.equal(envelope.providerPolicy.preferred, "solver");
  assert.equal(envelope.visibleActors.length, 3);
  assert.equal(Object.hasOwn(envelope, "hazards"), false);
  assert.deepEqual(envelope.visibleActors.find(entry => entry.id === "stationary_source"), {
    id: "stationary_source", alignment: "dungeon", position: { x: 0, y: 1 },
    lifecycle: "alive", defeatVital: "durability", motivations: [], holdings: [],
    affinities: [{ kind: "fire", expression: "emit", stacks: 1 }],
    activeAffinityKey: "fire:emit", hostile: true,
  });
  assert.ok(envelope.candidateActions.some((entry) => entry.id === "move_east"));
  assert.ok(envelope.candidateActions.some((entry) => entry.id === "move_northeast"));
  assert.ok(envelope.candidateActions.some((entry) => entry.id === "wait_here"));
  assert.equal(envelope.objectives.actorDecision.contract, "actor-decision-objective-v6");
  assert.deepEqual(
    envelope.objectives.actorDecision.candidates.map((entry) => entry.candidateActionId),
    envelope.candidateActions.map((entry) => entry.id),
  );
  assert.equal(result.context.lastRuntimeDecisionEnvelope.candidateActions.length, envelope.candidateActions.length);
});

test("actor persona keeps manual live LLM runtime requests on the same solver_request rail", async () => {
  const { createActorPersona } = await import(
    "../../../packages/runtime/src/personas/actor/persona.js"
  );
  const { TickPhases } = await import(
    "../../../packages/runtime/src/personas/_shared/tick-state-machine.mts"
  );

  const persona = createActorPersona({ clock: () => "2026-03-15T00:00:00Z" });
  const actorId = "boss_llm_1";
  const initialState = {
    actors: [
      {
        id: actorId,
        role: "boss",
        kind: "motivated",
        runtimeDecisioning: true,
        decisionMode: "llm",
        providerPolicy: {
          mode: "llm",
          preferred: "llm",
          liveLlmMode: "manual_nondeterministic",
          model: "phi4-mini",
        },
      },
    ],
  };
  const observation = {
    tick: 0,
    actors: [
      {
        id: actorId,
        kind: 2,
        role: "boss",
        position: { x: 1, y: 1 },
      },
      { id: "def_1", kind: 2, role: "defender", position: { x: 2, y: 1 } },
    ],
    tiles: {
      kinds: [
        [0, 0, 0],
        [0, 0, 0],
        [0, 0, 0],
      ],
    },
  };

  // CR.6 — observation and tiles travel with every advance.
  const observeContext = {
    actorId,
    initialState,
    observation,
    baseTiles: [
      "...",
      "...",
      "..E",
    ],
  };
  persona.advance({ phase: TickPhases.OBSERVE, event: "observe", payload: observeContext, tick: 0 });
  persona.advance({ phase: TickPhases.DECIDE, event: "decide", payload: observeContext, tick: 0 });
  const result = persona.advance({
    phase: TickPhases.DECIDE,
    event: "propose",
    payload: observeContext,
    tick: 1,
  });

  assert.equal(result.effects.length, 1);
  assert.equal(result.effects[0].kind, "solver_request");
  assert.equal(result.effects[0].targetAdapter, "ollama");
  assert.equal(result.effects[0].request.options.engine, "custom");
  assert.equal(result.effects[0].request.problem.data.providerPolicy.preferred, "llm");
  assert.equal(result.effects[0].request.problem.data.providerPolicy.liveLlmMode, "manual_nondeterministic");
  assert.equal(result.effects[0].request.problem.data.providerPolicy.model, "phi4-mini");
});

// #1125: with the way out held, the solver chooses among the plain path's own steps. It was offered every
// neighbouring step as well, and a step aside or back ranks above the wait, so it paced for ever.
const HALL = ["#########", "E.......#", "#########"];
const ROOM = ["#####E###", "#####.###", "#####.###", "#.......#", "#.......#", "#########"];
const pool = (current) => ({ current, max: 20, regen: 0 });
const mover = (id, [x, y], extra = {}) => ({ id, alignment: "external", lifecycle: "alive", position: { x, y }, defeatVital: "health",
  capabilities: { canMove: true, canCast: true, canEquip: true, canTake: true, canExit: true, blocksMovement: true },
  motivations: ["exploring"], affinities: [], activeAffinityKey: null, holdings: [],
  vitals: { health: pool(20), mana: pool(20), stamina: pool(20), durability: pool(20) }, ...extra });
const foe = (id, at, extra = {}) => mover(id, at, { alignment: "dungeon", motivations: ["stationary"], ...extra });
const slab = (id, at, extra = {}) => foe(id, at, { defeatVital: "durability", motivations: [], capabilities: { canMove: false, blocksMovement: true, blocksSight: true }, ...extra });

/** One turn of `self`: the ids offered to the solver, its top-ranked action, and the action with no solver. */
async function turnOf(self, others, tiles, exit, { seen = [], extra = {} } = {}) {
  const { createActorPersona } = await import("../../../packages/runtime/src/personas/actor/persona.js");
  const { TickPhases } = await import("../../../packages/runtime/src/personas/_shared/tick-state-machine.mts");
  const kinds = tiles.map((row, y) => [...row].map((cell, x) => {
    const on = [self, ...others, ...seen].find(({ position }) => position.x === x && position.y === y);
    return cell === "#" ? 1 : on ? (on.raisedBy ? 2 : 1) : 0;
  }));
  const run = (solver) => {
    const payload = { actorId: self.id, observation: { actors: [self, ...seen], tiles: { baseTiles: tiles, kinds } }, baseTiles: tiles, exitApproach: exit,
      initialState: { actors: [{ ...self, ...(solver ? { runtimeDecisioning: true, decisionMode: "solver" } : {}) }, ...others, ...seen] }, ...extra };
    const persona = createActorPersona({ clock: () => "fixed" });
    persona.advance({ phase: TickPhases.OBSERVE, event: "observe", payload, tick: 1 });
    persona.advance({ phase: TickPhases.DECIDE, event: "decide", payload, tick: 1 });
    return persona.advance({ phase: TickPhases.DECIDE, event: "propose", payload, tick: 1 });
  };
  const { candidateActions, objectives } = run(true).effects[0].request.problem.data;
  const before = (a, b) => { const at = a.rank.findIndex((value, index) => value !== b.rank[index]); return at < 0 ? 0 : b.rank[at] - a.rank[at]; };
  const [top] = [...objectives.actorDecision.candidates].sort(before);
  return { offered: candidateActions.map(({ id }) => id), chosen: candidateActions.find(({ id }) => id === top.candidateActionId).action, plain: run(false).actions[0] };
}
const act = ({ kind, params }) => [kind, params?.target];

for (const motivations of [["exploring"], ["stealthy"], ["friendly"], ["attacking"], ["exploring", "goal_oriented"]]) {
  test(`${motivations.join("+")}: a solver-decided character ends beside whoever holds its way, as without a solver (#1125)`, async () => {
    const cases = [["corridor", HALL, { x: 1, y: 1 }, [7, 1], [foe("w", [4, 1])]], ["approach", HALL, { x: 1, y: 1 }, [5, 1], [foe("w", [1, 1])]],
      ["room", ROOM, { x: 5, y: 1 }, [2, 4], [foe("w", [5, 2])]], ["barriers", ROOM, { x: 5, y: 1 }, [2, 4], [slab("b1", [5, 3]), slab("b2", [4, 3]), slab("b3", [6, 3])]],
      ["raised barrier", HALL, { x: 1, y: 1 }, [7, 1], [slab("r", [4, 1], { raisedBy: "w" })]]];
    for (const [name, tiles, exit, from, others] of cases) {
      let at = from;
      const trail = [];
      for (let turn = 0; turn < 14; turn += 1) {
        const { chosen, plain } = await turnOf(mover("d", at, { motivations }), others, tiles, exit);
        assert.deepEqual(act(chosen), act(plain), `${name}, at ${at}`);
        const to = chosen.params?.target;
        if (chosen.kind === "move" && !others.some(({ position }) => position.x === to.x && position.y === to.y)) at = [to.x, to.y];
        trail.push(at.join());
      }
      assert.equal(new Set(trail.slice(-4)).size, 1, `${name}: ${trail.join(" ")}`);
    }
  });
}

test("on the exit a solver-decided character waits to be let out, not steps back off it (#1125)", async () => {
  const { offered, chosen } = await turnOf(mover("d", [0, 1]), [], HALL, { x: 1, y: 1 });
  assert.deepEqual([offered, chosen.kind], [["wait_here"], "wait"]);
});

test("a retreating character's own step is the one a solver takes (#1125, #1119)", async () => {
  // Badly hurt beside a foe, with the way out open past two free cells: it was free to fight on instead.
  const hurt = { health: pool(2), mana: pool(20), stamina: pool(20), durability: pool(20) };
  const self = mover("d", [3, 4], { motivations: ["attacking"], vitals: hurt });
  const { offered, chosen, plain } = await turnOf(self, [], ROOM, { x: 5, y: 1 }, { seen: [foe("w", [2, 4])] });
  assert.deepEqual(act(chosen), act(plain));
  assert.deepEqual(offered.filter((id) => id.startsWith("move_")).length, 1, offered.join());
});

test("with a way open the solver still chooses among every neighbouring step (#1125)", async () => {
  const { offered } = await turnOf(mover("d", [3, 4]), [], ROOM, { x: 5, y: 1 });
  for (const id of ["move_north", "move_west", "move_east", "wait_here"]) assert.ok(offered.includes(id), offered.join());
});

test("a character that cannot leave has no way out to be held (#1125)", async () => {
  const self = foe("w", [3, 4], { motivations: ["defending"], capabilities: { ...mover("x", [0, 0]).capabilities, canExit: false } });
  const { offered } = await turnOf(self, [foe("h", [5, 2])], ROOM, { x: 5, y: 1 });
  assert.ok(offered.includes("move_west"), offered.join());
});
