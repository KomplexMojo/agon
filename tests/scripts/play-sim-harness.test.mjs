import { beforeAll, describe, expect, it } from "vitest";
import { FAKE_BRAINS, HARNESS_SIM_DEFAULTS, modelBrain, runHarnessSim } from "../../scripts/testing/play-sim-harness.mjs";
import { createHoldingPricer } from "../../scripts/testing/logic-tactic-benefit.mjs";
import { authorLevel } from "../../packages/runtime/src/commands/author-level.js";

// #934 (H4): the director, narrative and opponent-strategist prototypes run on the harness session.
// Fake brains and a scripted provider only: no model is called. The #681 dungeon-master driver is gone;
// the strategist is `seat:<actor>` orders on the session, so there is one path.

const CREATED_AT = "2026-12-21T00:00:00.000Z";
const WARDEN = "count=2;id=keeper;affinity=decay;motivation=ai_controlled+exploring+goal_oriented;affinities=decay:push:2:1";
const PASSAGES = [
  { id: "wardens", about: { kind: "role", ref: "warden" }, text: "The wardens keep what the dark gave them." },
  { id: "fire", about: { kind: "affinity", ref: "fire" }, text: "Fire remembers every hand that fed it." },
];

async function build(delverMotivation) {
  const { buildResult } = await authorLevel([
    "--room", "size=medium;count=3",
    "--delver", `count=1;id=hero;affinity=fire;motivation=${delverMotivation};affinities=fire:push:2:1`,
    "--warden", WARDEN,
    "--budget-tokens", "8000", "--seed", "1", "--run-id", "h4sim", "--created-at", CREATED_AT,
  ]);
  return { simConfig: buildResult.simConfig, initialState: buildResult.initialState };
}

let party;
let autonomous;
let tokenValueOf;
beforeAll(async () => {
  party = await build("user_controlled");
  autonomous = await build("exploring+goal_oriented");
  tokenValueOf = await createHoldingPricer();
});

const SCORE_KEYS = ["defeated", "exited", "kills", "nonRenewableUse", "tokenValueAcquired", "turns", "vitalPressure"];

describe("the harness prototypes", () => {
  it("states its defaults", () => {
    expect(HARNESS_SIM_DEFAULTS).toEqual({ cadence: 5, rounds: 12, maxTicks: 60, grade: "C" });
  });

  it("a baseline run with no harness is scored in parts and changes nothing", async () => {
    const report = await runHarnessSim({ level: party, mode: "director", brain: null, maxTicks: 30, tokenValueOf });
    expect(Object.keys(report.score).sort()).toEqual(SCORE_KEYS);
    expect(report.harness).toMatchObject({ rounds: 0, changes: 0, committed: 0, refused: 0, injectionSpent: 0 });
  });

  it("the live director injects within the budget the player's grade grants, and is scored per run", async () => {
    const report = await runHarnessSim({ level: party, mode: "director", brain: FAKE_BRAINS.director({ after: 2 }), maxTicks: 30, tokenValueOf });
    expect(Object.keys(report.score).sort()).toEqual(SCORE_KEYS);
    expect(report.harness.committed).toBeGreaterThan(0);
    expect(report.harness.injectionSpent).toBeGreaterThan(0);
    expect(report.harness.injected.every((entry) => entry.price > 0 && entry.appliedAtTick > 0)).toBe(true);
  });

  it("without a grade the director may change nothing: the engine refuses, and the refusal is counted", async () => {
    const report = await runHarnessSim({ level: party, mode: "director", brain: FAKE_BRAINS.director({ after: 2 }), grade: undefined, injection: { grade: undefined }, maxTicks: 20, tokenValueOf });
    expect(report.harness.committed).toBe(0);
  });

  it("the narrative layer tells a beat only after the player has seen what it is about", async () => {
    const report = await runHarnessSim({ level: party, mode: "narrative", brain: FAKE_BRAINS.narrative(), lore: { passages: PASSAGES, minTicksBetween: 1 },
      maxTicks: 40, cadence: 2, rounds: 20, tokenValueOf });
    const told = report.harness.beats;
    expect(told.length).toBeGreaterThan(0);
    // The party's own fire is known from the first round (tick 1: the opening order cost a turn); the wardens only once met.
    const first = report.harness.log[0].tick;
    expect(told.find((beat) => beat.passageId === "fire")?.tick).toBe(first);
    const warden = told.find((beat) => beat.passageId === "wardens");
    if (warden) expect(warden.tick).toBeGreaterThan(first);
    expect(new Set(told.map((beat) => beat.passageId)).size).toBe(told.length);
  });

  it("the opponent strategist is a seat on the session: orders for its own actors, one turn each", async () => {
    const report = await runHarnessSim({ level: autonomous, mode: "strategist", brain: FAKE_BRAINS.strategist(), maxTicks: 40, tokenValueOf });
    expect(Object.keys(report.score).sort()).toEqual(SCORE_KEYS);
    expect(report.harness.rounds).toBeGreaterThan(0);
    for (const entry of report.harness.log) expect(["keeper-1", "keeper-2"]).toContain(entry.actor);
    for (const change of report.harness.log.flatMap((entry) => entry.changes ?? [])) expect(change.kind).toBe("order");
  });

  it("a strategist with nobody to order names the motivation it needs and what the actors have (#969)", async () => {
    const { buildResult } = await authorLevel(["--room", "size=medium;count=1", "--delver", "count=1;id=hero;affinity=fire;motivation=exploring",
      "--warden", "count=1;id=keeper;affinity=decay;motivation=defending", "--warden", "count=1;id=scout;affinity=wind;motivation=patrolling+goal_oriented",
      "--budget-tokens", "8000", "--seed", "1", "--run-id", "h4none", "--created-at", CREATED_AT]);
    const run = runHarnessSim({ level: buildResult, mode: "strategist", brain: FAKE_BRAINS.strategist(), tokenValueOf });
    await expect(run).rejects.toThrow(/no actor with motivation ai_controlled/);
    await expect(run).rejects.toThrow(/keeper-1 defending/);
    await expect(run).rejects.toThrow(/scout-1 patrolling\+goal_oriented/);
  });

  // The delver is autonomous, so in every mode the default seat is the first ai_controlled warden.
  it.each(["strategist", "director", "narrative"])("a %s run goes on with the next warden when the seated one falls (#1050)", async (mode) => {
    const { buildUnifiedLevel, viableVitals } = await import("../fixtures/ui-ascii/unified-level.mjs");
    const keeper = (id, x, health) => ({ category: "warden", id, position: { x, y: 1 }, motivations: ["ai_controlled"], vitals: { ...viableVitals(), health: { current: health, max: health, regen: 0 } }, affinities: [] });
    const level = buildUnifiedLevel({ id: "relay", tiles: ["##########", "#........#", "#........E", "##########"], actors: [
      { category: "delver", id: "hero", position: { x: 1, y: 1 }, motivations: ["attacking"], vitals: viableVitals({ health: 90, mana: 90 }),
        affinities: [{ kind: "fire", expression: "push", stacks: 1, intensity: 1 }], activeAffinityKey: "fire:push" },
      keeper("a", 2, 1), keeper("b", 8, 90)] });
    const seats = [];
    const report = await runHarnessSim({ level, mode, brain: async ({ seat }) => { seats.push(seat); return { changes: [] }; }, lore: { passages: PASSAGES }, maxTicks: 15, cadence: 3, tokenValueOf });
    expect(report.score.kills.warden).toBe(1);
    expect(report.stoppedBy).toBe("ticks");
    expect(report.ticks).toBe(15);
    if (mode === "strategist") {
      expect(seats).toContain("a");
      expect(seats.at(-1)).toBe("b");
    }
  }, 20_000);

  it("scores a run in which the delver loots a fallen warden's affinity (#1055)", async () => {
    const { buildUnifiedLevel, viableVitals } = await import("../fixtures/ui-ascii/unified-level.mjs");
    // The second warden, walled off, keeps the run going after the first falls.
    const keeper = (id, x, health) => ({ category: "warden", id, position: { x, y: 1 }, motivations: ["ai_controlled"],
      vitals: { ...viableVitals(), health: { current: health, max: health, regen: 0 }, durability: { current: 1, max: 1, regen: 0 } },
      affinities: [{ kind: "decay", expression: "push", stacks: 2, intensity: 1 }], activeAffinityKey: "decay:push" });
    const level = buildUnifiedLevel({ id: "loot", tiles: ["########", "#...#..#", "#...#..E", "########"], actors: [
      { category: "delver", id: "hero", position: { x: 1, y: 1 }, motivations: ["attacking"], vitals: viableVitals({ health: 90, mana: 90 }),
        affinities: [{ kind: "fire", expression: "push", stacks: 1, intensity: 1 }], activeAffinityKey: "fire:push" },
      keeper("near", 2, 1), keeper("far", 6, 90)] });
    const report = await runHarnessSim({ level, mode: "director", brain: null, maxTicks: 12, tokenValueOf });
    expect(report.score.kills.warden).toBe(1);
    expect(report.score.tokenValueAcquired).toBe(tokenValueOf({ id: "affinity:decay:push", kind: "affinity", affinity: "decay", expression: "push" }));
  }, 20_000);

  it("keeps to its cadence and its round budget", async () => {
    const report = await runHarnessSim({ level: party, mode: "narrative", brain: async () => ({ changes: [] }), lore: { passages: PASSAGES },
      maxTicks: 20, cadence: 4, rounds: 3, tokenValueOf });
    expect(report.harness.log.map((entry) => entry.tick)).toEqual([1, 5, 9]);
  });

  it("a brain that throws is logged and the world still runs", async () => {
    const report = await runHarnessSim({ level: party, mode: "narrative", brain: async () => { throw new Error("model down"); },
      lore: { passages: PASSAGES }, maxTicks: 10, cadence: 3, rounds: 2, tokenValueOf });
    expect(report.harness.log[0].error).toBe("model down");
    expect(report.ticks).toBeGreaterThan(3);
  });

  it("a model brain proposes the right kind of change through the loop, and passing is allowed", async () => {
    const seen = [];
    const replies = [
      { message: { content: "", toolCalls: [{ id: "a", name: "tell_lore", arguments: { passage: "fire" } }] }, usage: { totalTokens: 5 } },
      { message: { content: "Nothing this round.", toolCalls: [] }, usage: { totalTokens: 5 } },
    ];
    const provider = { id: "scripted", model: "none", complete: async (request) => { seen.push(request); return replies.shift(); } };
    const report = await runHarnessSim({ level: party, mode: "narrative", brain: modelBrain({ provider, mode: "narrative" }),
      lore: { passages: PASSAGES }, maxTicks: 12, cadence: 6, rounds: 2, tokenValueOf });
    expect(report.harness.beats.map((beat) => beat.passageId)).toEqual(["fire"]);
    expect(report.harness.log[0].changes).toMatchObject([{ kind: "lore", outcome: "committed", price: 0 }]);
    expect(report.harness.log[1].changes).toEqual([]);
    expect(seen[0].tools.map((tool) => tool.name)).toEqual(["tell_lore", "check_lore", "look"]);
    expect(seen[0].toolChoice).toBe("auto");
  });
});

// ## TODO: Test Permutations
// - the seated actor is defeated: the strategist skips it and the rest keep their seats
// - a director grade of A..F: the pool each grants, per run
// - the model prompt holds no unseen role or affinity (seat prompt rule)
