// #1007: the legal-command list agrees with core about where a seat may go and what a move costs.
// Every step and sprint is tried for real, on a fresh session, so core is the judge.
import { describe, expect, test } from "vitest";
import { createPlaySession, PLAY_DIRECTIONS } from "../../packages/runtime/src/runner/play-session.js";
import { listLegalPlayCommands } from "../../packages/runtime/src/runner/legal-commands.js";
import { rejectionMessageData } from "../../packages/runtime/src/controls/messages.js";
import { buildUnifiedLevel, viableVitals } from "../fixtures/ui-ascii/unified-level.mjs";

const TILES = ["#########", "#.......#", "#.......#", "#...S...#", "#.......#", "#.......E", "#########"];
const HERO = { x: 4, y: 3 };
const at = (dx, dy) => ({ x: HERO.x + dx, y: HERO.y + dy });
const thing = (category, id, position, extra = {}) => ({ category, id, position, vitals: viableVitals(), motivations: [], affinities: [], ...extra });
const TRAP = { affinities: [{ kind: "water", expression: "push", stacks: 1 }], activeAffinityKey: "water:push" };
const LOOT = { holdings: [{ id: "heal", kind: "vital", permanenceMode: "consumable", claimedBy: null, vitals: [{ key: "health", delta: 5 }] }] };

function level({ stamina = 40, soaked, things = [], tiles = TILES } = {}) {
  const built = buildUnifiedLevel({ id: "legal", tiles, actors: [
    { category: "delver", id: "hero", position: HERO, motivations: ["user_controlled"], vitals: viableVitals({ stamina }), affinities: [] }, ...things] });
  if (soaked) built.initialState.actors.find(({ id }) => id === "hero").soaked = soaked;
  return built;
}
const open = (args, options = {}) => createPlaySession({ ...level(args), playerActorId: "hero", fog: false, ...options });
const moves = (view) => listLegalPlayCommands(view).filter(({ command }) => command.kind === "move");
const named = (view, id) => moves(view).find((entry) => entry.id === id);

/** Every step and sprint core accepts from the start, each on its own session. */
async function coreAccepts(args) {
  const accepted = [];
  for (const direction of PLAY_DIRECTIONS) for (const sprint of [false, true]) {
    const session = await open(args);
    const result = await session.act({ kind: "move", params: { direction, ...(sprint ? { sprint } : {}) } });
    if (!result.rejected.some(({ actorId }) => actorId === "hero")) accepted.push(`${sprint ? "sprint" : "move"}:${direction}`);
  }
  return accepted.sort();
}

describe("legal moves", () => {
  const things = [
    thing("hazard", "trap", at(-1, 0), TRAP), thing("resource", "loot", at(1, 0), LOOT),
    thing("barrier", "wall", at(0, -1)), thing("warden", "guard", at(0, 1), { motivations: ["stationary"] }),
  ];

  test("the list is core's own answer beside a trap, a pickup, a barrier and an actor", async () => {
    const args = { things };
    const listed = moves((await open(args)).view()).map(({ id }) => id).sort();
    expect(listed).toEqual(await coreAccepts(args));
    expect(listed).toEqual(expect.arrayContaining(["move:west", "move:east", "sprint:west", "sprint:east"]));
    for (const id of ["move:north", "move:south", "sprint:north", "sprint:south"]) expect(listed).not.toContain(id);
  });

  test("a resource authored to block still blocks once it is emptied, and the list says so (#1057)", async () => {
    const built = level({ things: [thing("resource", "loot", at(1, 0), LOOT)] });
    built.initialState.actors.find(({ id }) => id === "loot").capabilities.blocksMovement = true;
    const session = await createPlaySession({ ...built, playerActorId: "hero", fog: true });
    expect(named(session.view(), "move:east")).toBeUndefined();
    expect(session.view().spentBlockers).toEqual([]);
    expect((await session.act({ kind: "take", params: { targetId: "loot", holdingId: "heal" } })).rejected).toEqual([]);
    expect(session.view().actors).toEqual([]);
    expect(session.view().spentBlockers).toEqual([at(1, 0)]);
    expect(named(session.view(), "move:east")).toBeUndefined();
    expect(named(session.view(), "sprint:east")).toBeUndefined();
    expect((await session.act({ kind: "move", params: { direction: "east" } })).rejected[0].reason).toBe("ActorCollision");
    expect(named(session.view(), "move:west")).toBeDefined();
  });

  test("a step onto a trap or a pickup says what is there, and a sprint names what it crosses", async () => {
    const view = (await open({ things })).view();
    expect(named(view, "move:west").label).toBe("step west onto H1 (hazard)");
    expect(named(view, "move:east").label).toBe("step east onto R1 (resource)");
    expect(named(view, "move:northwest").label).toBe("step northwest");
    expect(named(view, "sprint:west").label).toBe("sprint west across H1 (hazard)");
    expect(named(view, "sprint:northwest").label).toBe("sprint northwest");
  });

  test("whatever stamina is left, soaked or dry, a move is offered exactly when core would take it", async () => {
    const offered = new Set();
    for (let stamina = 1; stamina <= 9; stamina += 1) for (const soaked of [undefined, 3]) {
      const listed = moves((await open({ stamina, soaked })).view()).map(({ id }) => id).sort();
      expect(listed, `stamina ${stamina}, soaked ${soaked}`).toEqual(await coreAccepts({ stamina, soaked }));
      offered.add(`${listed.includes("sprint:north")}/${listed.includes("sprint:northeast")}`);
    }
    expect(offered).toContain("true/false"); // the case that went wrong: a straight sprint only
  });

  test("a sprint the seat cannot pay for says what that sprint costs", async () => {
    const { player } = (await open({ stamina: 4 })).view();
    const params = { target: at(2, -2), via: at(1, -1) };
    expect(player.moveStamina.sprintDiagonal).toBeGreaterThan(player.moveStamina.sprint);
    expect(rejectionMessageData("InsufficientStamina", player, params).params.cost).toBe(player.moveStamina.sprintDiagonal);
    expect(rejectionMessageData("InsufficientStamina", player, { target: at(2, 0), via: at(1, 0) }).params.cost).toBe(player.moveStamina.sprint);
  });

  test("a sprint through a cell out of sight is marked unseen, like a step (#672)", async () => {
    // An unlit seat sees one cell around it; the floor it walked over it only remembers.
    const walk = async (options) => {
      const session = await open({}, options);
      for (const direction of ["east", "east"]) await session.act({ kind: "move", params: { direction } });
      return session.view();
    };
    const dark = await walk({ fog: true });
    expect([...dark.sight[HERO.y]].slice(HERO.x, HERO.x + 2)).toEqual(["r", "v"]); // the far cell is remembered, the near one seen
    expect(named(dark, "sprint:west")).toMatchObject({ unseen: true, label: "sprint west (cell not in sight; something unseen may block it)" });
    expect(named(dark, "move:west").unseen).toBeUndefined();
    const lit = named(await walk({ fog: false }), "sprint:west");
    expect(lit.label).toBe("sprint west");
    expect(lit.unseen).toBeUndefined();
  });
});

describe("legal moves through what is yours (#1044)", () => {
  const EARTH = { affinities: [{ kind: "earth", expression: "push", stacks: 3, intensity: 1 }], activeAffinityKey: "earth:push", vitals: viableVitals({ mana: 90, stamina: 60 }) };
  const build = (actors) => buildUnifiedLevel({ id: "mine", tiles: ["########", "#......#", "########", "#......E", "########"], actors });
  const seat = (id, x, y, extra = {}) => ({ category: "delver", id, position: { x, y }, motivations: ["user_controlled"], vitals: viableVitals(), affinities: [], ...extra });

  test("a barrier you raised is offered as a step, and named; core takes it", async () => {
    const session = await createPlaySession({ ...build([seat("hero", 1, 1, EARTH)]), fog: true });
    const raised = await session.act({ kind: "raise_barrier", params: { target: { x: 2, y: 1 }, affinityKey: "earth:push" } });
    expect(raised.rejected).toEqual([]);
    expect(session.view().ownBarriers).toEqual([{ x: 2, y: 1 }]);
    expect(named(session.view(), "move:east").label).toBe("step east through your own barrier");
    expect((await session.act(named(session.view(), "move:east").command)).rejected).toEqual([]);
  });

  test("a sprint through your own barrier is offered, and core takes it", async () => {
    const session = await createPlaySession({ ...build([seat("hero", 1, 1, EARTH)]), fog: false });
    await session.act({ kind: "raise_barrier", params: { target: { x: 2, y: 1 }, affinityKey: "earth:push" } });
    const sprint = named(session.view(), "sprint:east");
    expect(sprint.label).toContain("through your own barrier");
    expect((await session.act(sprint.command)).rejected).toEqual([]);
    expect(session.view().player.position).toEqual({ x: 3, y: 1 });
  });

  test("a barrier somebody else raised is still a wall", async () => {
    const session = await createPlaySession({ ...build([seat("hero", 1, 1, EARTH), seat("pal", 5, 1)]), fog: false });
    await session.act({ kind: "raise_barrier", params: { target: { x: 4, y: 1 }, affinityKey: "earth:push" } });
    session.switchTo("pal");
    expect(session.view().ownBarriers).toEqual([]);
    expect(named(session.view(), "move:west")).toBeUndefined();
    expect((await session.act({ kind: "move", params: { direction: "west" } })).rejected[0].reason).toBe("ActorCollision");
  });

  test("a seat that cannot move is offered no move", async () => {
    const trap = { ...thing("hazard", "trap", { x: 3, y: 1 }, TRAP), motivations: ["ai_controlled"] };
    const session = await createPlaySession({ ...build([seat("hero", 1, 3), trap]), playerActorId: "hero", fog: false });
    expect(session.view().player.canMove).toBe(true);
    expect(session.switchTo("trap").ok).toBe(true);
    expect(session.view().player.canMove).toBe(false);
    expect(moves(session.view())).toEqual([]);
    expect(listLegalPlayCommands(session.view()).map(({ id }) => id)).toContain("wait");
  });
});

// ## TODO: Test Permutations
// - two passable things on one tile are both named
// - a hazard authored as blocking is not offered as a step
