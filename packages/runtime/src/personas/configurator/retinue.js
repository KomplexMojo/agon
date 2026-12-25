/**
 * #400 — the `retinue` tactic, Configurator policy: a leader warden and `size` minions
 * seated within 2 of it.
 *
 * A minion's loadout is derived from core's affinity table, never picked per kind. Roles
 * fill in order, then repeat:
 * - shield: emits the leader's own kind, the same kind its opposite meets near the leader;
 * - support: pushes the restoring kind that acts on the leader's defeat vital (healing
 *   reaches anyone, so it reaches the leader);
 * - striker: the leader's kind in the first harmful expression the leader lacks (inward
 *   expressions steal for every kind; outward ones harm only for a damaging kind).
 * A leader with no affinity has no kind to shield or strike with, so it gets supports only.
 *
 * `kind=` (#956) themes the minions: every one is of that kind, whatever its leader holds. The
 * leader is the author's and is never changed; an unnamed one is a free warden of that kind when
 * the level has one. A kind that does not restore the leader's defeat vital has no support.
 *
 * Minions are ordinary wardens: the leader's motivations, the actor viability floor for
 * vitals but no health or durability regen (#1173: the weakest enemies do not heal), and one
 * affinity slot. The Allocator prices them like any warden; a retinue the
 * warden share cannot afford is shrunk by `fitRetinues` against the Allocator's receipt.
 *
 * A delver may lead one too (the player's own minions, 2026-10-29): its minions are delvers
 * that escort it and take its orders (`escorting` + `friendly` + `goal_oriented`, never
 * `user_controlled`), with the same loadouts and slot, and the whole floor, healing included, priced from the delver share.
 * `goal_oriented` is required so Actor `strategyDepth` reaches goals — without it, mid-game
 * orders land as status `ignored` ("ignores its orders" on the play screen; seed-12 playtest
 * 2026-11-01). They start with it, seated as delvers are, so they pose no placement question
 * (and the phone app, which has no solver, builds the same level). A striker thinks with
 * `strategy_focused` instead and starts with the Actor's `guard-the-leader` strategy (#1117, Darren,
 * 2026-12-24): it strikes a hostile that comes within two tiles, and still takes orders. Without it
 * nothing in its motivations fights, so it never used its weapon. `roles` names the roles
 * in order (`shield+support`) instead of filling them by count.
 */
import { AFFINITY_TABLE } from "../../../../core-ts/src/state/affinity-table.ts";
import { readTacticKind } from "./tactic-params.js";
import { MINION_ROLES } from "../../contracts/artifacts.ts";
import { ACTOR_VIABILITY_FLOOR } from "../../contracts/domain-constants.js";
import { actorStrategyRecipe } from "../actor/persona.js";

export const RETINUE_ROLES = Object.freeze([...MINION_ROLES]);
const RETINUE_PARAMS = Object.freeze(["leader", "size", "roles", "kind"]);
// Keep near the leader; friendly so the seat may order them; goal_oriented so orders are followed.
const DELVER_MINION_MOTIVATIONS = Object.freeze(["escorting", "friendly", "goal_oriented"]);
// Tactics are followed by strategy_focused only; it follows orders as goal_oriented does.
const DELVER_STRIKER_MOTIVATIONS = Object.freeze(["escorting", "friendly", "strategy_focused"]);
const DELVER_STRIKER_STRATEGY = "guard-the-leader";
const DEFAULT_SIZE = RETINUE_ROLES.length;
export const RETINUE_DISTANCE = 2;
// A delver's minion keeps beside it: bare sight is one tile, so one any further loses its
// leader in the dark (seed-11 playtest, 2026-10-29).
const DELVER_MINION_ESCORT_DISTANCE = 1;
// Reach 2 covers the leader from any seat within RETINUE_DISTANCE; intensity 1 is the base.
const MINION_RANGE = RETINUE_DISTANCE;
const MINION_INTENSITY = 1;
const EXPRESSION_ORDER = Object.freeze(["push", "pull", "emit", "draw"]);
const OUTWARD = new Set(["push", "emit"]);

export function readRetinueParams(params = {}) {
  const unknown = Object.keys(params).filter((name) => !RETINUE_PARAMS.includes(name));
  if (unknown.length > 0) throw new Error(`tactic retinue: unknown param ${unknown.join(", ")} (${RETINUE_PARAMS.join(", ")}).`);
  const roles = params.roles === undefined ? null : String(params.roles).split("+").map((role) => role.trim()).filter(Boolean);
  const unknownRole = (roles ?? []).find((role) => !RETINUE_ROLES.includes(role));
  if (unknownRole) throw new Error(`tactic retinue: unknown role ${unknownRole} (${RETINUE_ROLES.join(", ")}, joined with +).`);
  const size = params.size === undefined ? (roles ? roles.length : DEFAULT_SIZE) : Number(params.size);
  if (!Number.isSafeInteger(size) || size < 0) throw new Error("tactic retinue: size must be a whole number >= 0.");
  if (roles && size !== roles.length) throw new Error(`tactic retinue: size ${size} does not match the ${roles.length} roles named.`);
  return { leader: params.leader === undefined ? null : String(params.leader), size, roles, kind: readTacticKind("retinue", params) };
}

/** The kind an actor is of: its active affinity, else its first; null when it holds none. */
export function leaderKind(leader) {
  const active = typeof leader?.activeAffinityKey === "string" ? leader.activeAffinityKey.split(":")[0] : null;
  const first = Array.isArray(leader?.affinities) ? leader.affinities.find((entry) => entry?.kind)?.kind : null;
  return active || first || null;
}

function roleLoadout(role, leader, theme) {
  const kind = theme ?? leaderKind(leader);
  if (role === "support") {
    const defeatVital = leader?.defeatVital || "health";
    const restorer = AFFINITY_TABLE.find((row) => row.outward === "restore" && row.primaryVital === defeatVital && (!theme || row.kind === theme));
    return restorer ? { kind: restorer.kind, expression: "push" } : null;
  }
  if (!kind) return null;
  if (role === "shield") return { kind, expression: "emit" };
  const row = AFFINITY_TABLE.find((entry) => entry.kind === kind);
  const harmful = EXPRESSION_ORDER.filter((expression) => !OUTWARD.has(expression) || row?.outward === "damage");
  const held = new Set((leader.affinities || []).filter((entry) => entry?.kind === kind).map((entry) => entry.expression));
  return { kind, expression: harmful.find((expression) => !held.has(expression)) ?? harmful[0] };
}

function floorVitals({ heals }) {
  const vital = ({ max, regen }) => ({ current: max, max, regen });
  const healing = ({ max, regen }) => vital({ max, regen: heals ? regen : 0 });
  return {
    health: healing(ACTOR_VIABILITY_FLOOR.health),
    mana: vital(ACTOR_VIABILITY_FLOOR.mana),
    // The floor names no stamina; a minion gets the same pool, and moving motivations are
    // raised further by the build's vital floors like any authored actor.
    stamina: vital(ACTOR_VIABILITY_FLOOR.health),
    durability: healing(ACTOR_VIABILITY_FLOOR.durability),
  };
}

/**
 * Compose `size` minions for `leader`. Returns `{ minions, roles, placement, notes }`: the new
 * warden actors, `{ id, role }` per minion (never on the actor: it stays in the report, and
 * `minionRolesOf` reads it from there for the level's presentation, #977),
 * a near-the-leader constraint per minion, and any notes for the report row.
 */
export function composeRetinue({ leader, size, roles: named = null, kind: theme = null, category = "warden", takenIds = new Set() }) {
  const usable = RETINUE_ROLES.filter((role) => roleLoadout(role, leader, theme));
  const notes = usable.length < RETINUE_ROLES.length
    ? [theme ? `${theme} does not restore ${leader.id}'s ${leader.defeatVital || "health"}, so its retinue is ${usable.join(" and ")} only`
      : `${leader.id} has no affinity kind, so its retinue is ${usable.join(" and ")} only`] : [];
  const own = leaderKind(leader);
  if (theme && own && own !== theme) notes.push(`${leader.id} is ${own}; only its minions are ${theme}`);
  // Named roles keep their order; one the leader cannot fill (no kind to shield or strike with) is left out.
  const order = named ? named.filter((role) => usable.includes(role)) : null;
  if (named && order.length < named.length) notes.push(`${named.length - order.length} of ${named.length} named roles need ${theme ? `a kind other than ${theme}` : `an affinity kind ${leader.id} lacks`}`);
  const count = order ? order.length : size;
  const minions = [];
  const roles = [];
  const placement = [];
  let ordinal = 0;
  for (let index = 0; index < count && usable.length > 0; index += 1) {
    const role = order ? order[index] : usable[index % usable.length];
    let id;
    do { ordinal += 1; id = `${leader.id}_minion_${ordinal}`; } while (takenIds.has(id));
    takenIds.add(id);
    const { kind, expression } = roleLoadout(role, leader, theme);
    const delver = category === "delver";
    const guards = delver && role === "striker";
    minions.push({
      id,
      category,
      motivations: delver ? [...(guards ? DELVER_STRIKER_MOTIVATIONS : DELVER_MINION_MOTIVATIONS)] : Array.isArray(leader.motivations) ? [...leader.motivations] : [],
      vitals: floorVitals({ heals: delver }),
      affinities: [{ kind, expression, stacks: MINION_RANGE, intensity: MINION_INTENSITY }],
      activeAffinityKey: `${kind}:${expression}`,
      // #408: bound to its leader, who pays its mana upkeep each turn.
      leader: leader.id,
      ...(delver ? { escort: { target: leader.id, distance: DELVER_MINION_ESCORT_DISTANCE } } : {}),
      ...(guards ? { strategy: actorStrategyRecipe(DELVER_STRIKER_STRATEGY).strategy } : {}),
    });
    roles.push({ id, role });
    // A delver's minions start with it, seated as delvers are; a warden's are posed to the solver.
    if (!delver) placement.push({ label: `retinue ${leader.id}: ${category}:${id} (${role}) within ${RETINUE_DISTANCE} of ${category}:${leader.id}`,
      subject: { kind: category, ref: id },
      near: { target: { kind: category, ref: leader.id }, distance: RETINUE_DISTANCE } });
  }
  return { minions, roles, placement, notes };
}

const leadsMinions = (row) => ["retinue", "boss_room"].includes(row?.tactic) && Array.isArray(row.minions);

/** #977: `{ [minionId]: role }` over every tactic row that seats minions (a retinue, or a boss room's own, #983). */
export function minionRolesOf(report) {
  return Object.fromEntries((Array.isArray(report) ? report : [])
    .filter(leadsMinions)
    .flatMap((row) => row.minions.map(({ id, role }) => [id, role])));
}

/**
 * Shrink each retinue until the Allocator approves the warden share. `affordable(dropped)`
 * prices the level without the dropped minion ids and says whether the warden pool is
 * approved; minions go from the end of the last retinue first. Returns the dropped ids and
 * the report rows with their kept minions and a note per shrunk retinue.
 */
export function fitRetinues({ report = [], affordable }) {
  const order = report.filter(leadsMinions)
    .flatMap((row) => row.minions.map((minion) => minion.id));
  const dropped = new Set();
  while (order.length > dropped.size && !affordable(dropped)) dropped.add(order[order.length - 1 - dropped.size]);
  if (dropped.size === 0) return { dropped, report };
  return {
    dropped,
    report: report.map((row) => {
      if (!leadsMinions(row)) return row;
      const kept = row.minions.filter((minion) => !dropped.has(minion.id));
      if (kept.length === row.minions.length) return row;
      const note = `the warden share affords ${kept.length} of ${row.minions.length} minions`;
      return { ...row, minions: kept, note: row.note ? `${row.note}; ${note}` : note };
    }),
  };
}
