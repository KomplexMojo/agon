/**
 * #1168: an attacker gives up a fight that goes nowhere. Once six of its casts in a row have worn the target
 * down no further than before, it leaves by the exit; it fights on where it cannot leave, or was ordered to.
 */
const assert = require("node:assert/strict");

const ROOM = ["########", "#......#", "#......E", "#......#", "########"];
const EXIT = { x: 6, y: 2 };
const pool = (current, max = current) => ({ current, max, regen: 0 });
const fighter = (id, alignment, position, more = {}) => ({ id, alignment, lifecycle: "alive", position, motivations: ["attacking"], defeatVital: "health",
  holdings: [], affinities: [{ kind: "fire", expression: "push", stacks: 2, intensity: 1 }], activeAffinityKey: "fire:push",
  capabilities: { canMove: true, canCast: true, canEquip: true, canTake: true, canExit: true, blocksMovement: true, blocksSight: false },
  vitals: { health: pool(30), mana: pool(40), stamina: pool(20), durability: pool(10) }, ...more });
const foe = (id = "foe", position = { x: 2, y: 2 }) => fighter(id, "dungeon", position, { motivations: ["defending"] });

async function load() {
  const [{ createActorPersona }, { TickPhases }] = await Promise.all([
    import("../../../packages/runtime/src/personas/actor/persona.js"),
    import("../../../packages/runtime/src/personas/_shared/tick-state-machine.mts"),
  ]);
  const persona = createActorPersona({ clock: () => "fixed" });
  let tick = 0;
  /** One turn: what `self` does, given what it sees and what its last cast did. */
  const turn = (self, others, { dealt = [], tiles = ROOM, strategies } = {}) => {
    tick += 1;
    const kinds = tiles.map((row, y) => [...row].map((cell, x) => (cell === "#"
      || others.some(({ position, capabilities }) => capabilities.blocksMovement && position.x === x && position.y === y) ? 1 : 0)));
    const actors = [self, ...others];
    const payload = { actorId: self.id, observation: { tick, actors, tiles: { kinds, baseTiles: tiles } }, baseTiles: tiles, exitApproach: EXIT,
      initialState: { actors, ...(strategies ? { strategies } : {}) }, dealtCasts: dealt.map((cast) => ({ tick: tick - 1, targetId: "foe", kind: "fire", expression: "push", harmed: true, took: true, ...cast })),
      simConfig: { actionCosts: { castManaBase: { "fire:push": 2 } } } };
    if (persona.view().state === "proposing") persona.advance({ phase: TickPhases.DECIDE, event: "cooldown", payload, tick });
    persona.advance({ phase: TickPhases.OBSERVE, event: "observe", payload, tick });
    persona.advance({ phase: TickPhases.DECIDE, event: "decide", payload, tick });
    const [action] = persona.advance({ phase: TickPhases.DECIDE, event: "propose", payload, tick }).actions;
    return action.params?.targetId ? `${action.kind}:${action.params.targetId}` : action.kind;
  };
  return { turn, persona };
}
const self = (more) => fighter("atk", "external", { x: 3, y: 2 }, more);
const left = (health, durability = 10) => { const target = foe(); target.vitals = { ...target.vitals, health: pool(health, 30), durability: pool(durability, 10) }; return target; };
/** A turn with no cast behind it, then `count` turns that each follow a cast; what it does on each. */
const exchanges = (turn, me, target, count, options) => [turn(me, [target], options),
  ...Array.from({ length: count }, () => turn(me, [target], { ...options, dealt: [{}] }))];

for (const motivations of [["attacking"], ["exploring", "attacking"], ["attacking", "goal_oriented"], ["exploring", "attacking", "goal_oriented"], ["attacking", "strategy_focused"]]) {
  test(`${motivations.join("+")}: after six casts that got it nowhere it walks out`, async () => {
    const { turn } = await load();
    // The first cast sets how little the target has left; the six after it take it no lower.
    const done = exchanges(turn, self({ motivations }), left(20), 7);
    assert.deepEqual(done.slice(0, 7), Array(7).fill("cast_affinity:foe"));
    assert.equal(done[7], "move");
    assert.equal(turn(self({ motivations, position: { x: 4, y: 2 } }), [left(20)]), "move", "and does not turn back");
  });
}

test("a fight that wears the target down goes on, however slowly", async () => {
  const { turn } = await load();
  for (let health = 30; health > 10; health -= 1) assert.equal(turn(self(), [left(health)], { dealt: [{}] }), "cast_affinity:foe", `at ${health}`);
});

test("it takes the fight up again when it sees the target weaker than ever", async () => {
  const { turn } = await load();
  assert.equal(exchanges(turn, self(), left(20), 7).at(-1), "move");
  assert.equal(turn(self(), [left(15)]), "cast_affinity:foe");
});

test("someone else it can still wear down is attacked meanwhile", async () => {
  const { turn } = await load();
  assert.equal(exchanges(turn, self(), left(20), 7).at(-1), "move");
  assert.equal(turn(self(), [left(20), foe("other", { x: 4, y: 3 })]), "cast_affinity:other");
});

test("a cast that only drains another vital does not count: it spills into health later", async () => {
  const { turn } = await load();
  turn(self(), [left(20)]);
  for (let cast = 0; cast < 12; cast += 1) assert.equal(turn(self(), [left(20)], { dealt: [{ harmed: false }] }), "cast_affinity:foe");
});

test("who cannot leave, or only defends, or was ordered to, fights on", async () => {
  const cases = { warden: [self({ capabilities: { ...self().capabilities, canExit: false } })], defender: [self({ motivations: ["defending"] })],
    ordered: [self({ motivations: ["attacking", "goal_oriented"] }), { strategies: { atk: { goals: [{ kind: "defeat", target: "foe" }] } } }] };
  for (const [name, [me, options]] of Object.entries(cases)) {
    const { turn } = await load();
    assert.equal(exchanges(turn, me, left(20), 10, options).at(-1), "cast_affinity:foe", name);
  }
});

test("with no step to take towards the exit it fights on rather than stand there", async () => {
  const { turn } = await load();
  const tiles = ["########", "####...#", "#..#...E", "####...#", "########"];
  const me = self({ position: { x: 1, y: 2 } });
  assert.equal(exchanges(turn, me, left(20), 10, { tiles }).at(-1), "cast_affinity:foe");
});

test("a target that falls is forgotten", async () => {
  const { turn, persona } = await load();
  exchanges(turn, self(), left(20), 3);
  assert.equal(persona.view().context.stalemates.atk.foe.casts, 2, "the first set how little it had left");
  turn(self(), [{ ...left(0, 0), lifecycle: "defeated" }], { dealt: [{ defeated: true }] });
  assert.equal(persona.view().context.stalemates, undefined);
});

test("knocked off a cell on its way out, it keeps off that cell and goes another way", async () => {
  const { turn, persona } = await load();
  exchanges(turn, self(), left(20), 7);
  // It stepped from (3,2) and was knocked to (3,3).
  turn(self({ position: { x: 3, y: 3 } }), [left(20)]);
  assert.ok(persona.view().context.blockers.atk["3,2"].until > 20, JSON.stringify(persona.view().context.blockers));
});

// ## TODO: Test Permutations
// - two stalemates at once: it leaves past both
// - the memory survives saving and restoring the Actor
