/**
 * #304 — the winnable check as a linear integer problem, for the ledger only. Nothing in packages/ uses it:
 * docs/design/winnability-solver-ledger.md holds the rule that decides whether it is adopted.
 *
 * Scope: one delver holding at most one push, at most one hazard with a field it can keep up, at most one
 * blocker (no regeneration), no resources. Field harm (to the delver and to the blocker, #991), regeneration, cast effect and soak length are read off one
 * real core turn on a probe copy; step cost, cast price, the soak surcharge and the exit dwell come from core's
 * exports. The order of a turn (act, field, regenerate, leave) and the spill into health are written into the rows
 * below, and `tests/scripts/winnability-ledger.test.mjs` checks the result against core.
 */
import { createActorRegistry } from "../../packages/core-ts/src/state/actor-registry.ts";
import { createActorTurn } from "../../packages/core-ts/src/rules/actor-turn.ts";
import { computeActorMoveStaminaCost } from "../../packages/core-ts/src/rules/move.ts";
import { actorCastManaPrice, SOAK_MOVE_STAMINA } from "../../packages/core-ts/src/rules/actor-cast.ts";
import { EXIT_DWELL_TICKS } from "../../packages/core-ts/src/rules/actor-exit.ts";
import { affinityIntensity } from "../../packages/core-ts/src/state/actor-inventory.ts";
import { getActorAffinityEffect } from "../../packages/core-ts/src/rules/actor-affinity.ts";
import { buildConstraintProblem, CONSTRAINT_DOMAINS } from "../../packages/runtime/src/contracts/constraint-problem.js";
import { EIGHT_WAY_DELTAS } from "../../packages/runtime/src/personas/_shared/movement-directions.js";

const POOLS = ["health", "durability", "mana", "stamina"];
const HIGH = 1000; // probe pools: far from 0 and from max, so a probe reads the whole change
const flat = (amount) => ({ current: amount, max: 2 * amount, regen: 0 });

/** Build the problem and what is needed to read a plan back out of its model. */
export function buildWinnableProblem({ simConfig, initialState, withinTurns: T }) {
  if (EXIT_DWELL_TICKS !== 2) throw new Error("the rows below model leaving as two turns on the exit; core has changed");
  const { width, height, terrain } = simConfig.layout.data;
  const costs = simConfig.actionCosts;
  const roster = createActorRegistry({ dimensions: { width, height }, terrain, actors: initialState.actors }).snapshot().actors;
  const hero = roster.find((actor) => actor.capabilities.canExit);
  const gate = roster.find((actor) => actor.capabilities.blocksMovement && actor !== hero) ?? null;
  const trap = roster.find((actor) => actor !== hero && actor !== gate) ?? null;
  const pair = hero.affinities[0] ?? null;
  const key = pair && `${pair.kind}:${pair.expression}`;

  // One core turn with the hero at `cell`, pools far from their ends unless `vitals` says otherwise.
  const probe = ({ cell, open, dead, bare, action = { kind: "wait" }, moved = false, regen = true }) => {
    const actors = roster.filter((actor) => !(open && actor === gate) && !(dead && actor === trap)).map((actor) => {
      if (actor !== hero) return structuredClone(actor);
      const vitals = Object.fromEntries(POOLS.map((vital) => [vital, { ...flat(HIGH), regen: regen ? hero.vitals[vital]?.regen ?? 0 : 0 }]));
      return { ...structuredClone(hero), position: { ...cell }, vitals, activeAffinityKey: bare ? null : key };
    });
    const registry = createActorRegistry({ dimensions: { width, height }, terrain, actors });
    const turn = createActorTurn(registry, 1, costs, moved ? { tick: 1, acceptedActorIds: [hero.id], movedActorIds: [hero.id],
      closed: false, fieldsResolved: false, regenerated: false, exitsResolved: false } : undefined);
    if (!moved && !turn.apply({ ...action, actorId: hero.id, tick: 1 })) return null;
    const read = () => Object.fromEntries(registry.snapshot().actors.map((actor) => [actor.id,
      { soaked: actor.soaked ?? 0, alive: actor.lifecycle === "alive", ...Object.fromEntries(Object.entries(actor.vitals).map(([vital, { current }]) => [vital, current])) }]));
    const acted = read();
    turn.closeActions(); turn.resolveFields();
    const fielded = read();
    turn.regenerate();
    return { acted, fielded, rested: read() };
  };

  const cells = terrain.map((tile, index) => ({ x: index % width, y: Math.floor(index / width), index, tile })).filter(({ tile }) => tile !== "wall");
  const at = new Map(cells.map((cell) => [cell.index, cell]));
  const isGate = (cell) => gate && cell.x === gate.position.x && cell.y === gate.position.y;
  const states = [false, true].filter((open) => !open || gate).flatMap((open) => [false, true].filter((bare) => !bare || pair).map((bare) => ({ open, bare })));
  const primary = trap ? getActorAffinityEffect(trap.affinities[0].kind, "emit").vital : null;

  const variables = [];
  const constraints = [];
  const declare = (id, max = 1, min = 0) => { variables.push({ id, kind: "integer", min, max }); return id; };
  const row = (relation, rightHandSide, ...terms) => {
    const kept = terms.flat().filter(([, coefficient]) => coefficient !== 0);
    if (kept.length === 0) return;
    constraints.push({ id: `r${constraints.length}`, kind: "linear", relation, rightHandSide,
      terms: kept.map(([variableId, coefficient]) => ({ variableId, coefficient })) });
  };

  // Tables, per cell and per (gate open, slot emptied), read from core.
  const tables = states.map((state) => ({ state, byCell: new Map(cells.filter((cell) => state.open || !isGate(cell)).map((cell) => {
    const still = probe({ cell, ...state, regen: false });
    const harm = Object.fromEntries(POOLS.map((vital) => [vital, HIGH - still.fielded[hero.id][vital]]));
    const gain = (moved, dead) => { const run = probe({ cell, ...state, dead, moved }); return Object.fromEntries(POOLS.map((vital) => [vital, run.rested[hero.id][vital] - run.fielded[hero.id][vital]])); };
    return [cell.index, { harm: trap ? Math.max(...Object.values(harm)) : 0, soak: still.fielded[hero.id].soaked,
      regen: { live: { still: gain(false, false), moved: gain(true, false) }, dead: { still: gain(false, true), moved: gain(true, true) } } }];
  })) }));
  const castTable = (target, open) => new Map(!pair || !target ? [] : cells.filter((cell) => open || !isGate(cell)).flatMap((cell) => {
    const run = probe({ cell, open, regen: false, action: { kind: "cast_affinity", params: { targetId: target.id, affinityKey: key } } });
    const hit = run ? target.vitals[target.defeatVital].current - run.acted[target.id][target.defeatVital] : 0;
    return hit > 0 ? [[cell.index, hit]] : [];
  }));
  const selfRun = pair && probe({ cell: cells.find((cell) => !isGate(cell)), regen: false,
    action: { kind: "cast_affinity", params: { targetId: hero.id, affinityKey: key } } });
  const price = pair ? actorCastManaPrice(costs.castManaBase[key], pair.stacks, affinityIntensity(pair)) : 0;
  const selfGain = Object.fromEntries(POOLS.map((vital) => [vital, selfRun ? selfRun.acted[hero.id][vital] - HIGH + (vital === "mana" ? price : 0) : 0]));
  const selfHelps = POOLS.some((vital) => selfGain[vital] > 0);

  const M = 200;
  const maxOf = (vital) => hero.vitals[vital]?.max ?? 0;
  const start = at.get(hero.position.y * width + hero.position.x);
  // Two extra places: "out1" is the second turn on the exit (its field still lands), "out2" is gone.
  const arcs = cells.flatMap((from) => {
    const list = [{ from: from.index, to: from.index, stay: true, cost: 0, steps: 0 }];
    for (const { dx, dy, direction } of EIGHT_WAY_DELTAS) {
      const one = at.get((from.y + dy) * width + from.x + dx);
      if (!one || Math.abs(one.x - from.x) > 1) continue;
      list.push({ from: from.index, to: one.index, direction, steps: 1, cost: computeActorMoveStaminaCost(from, one, undefined, costs.movementStamina[hero.id], false) });
      const two = at.get((one.y + dy) * width + one.x + dx);
      if (two && Math.abs(two.x - one.x) <= 1) list.push({ from: from.index, to: two.index, via: one.index, direction, sprint: true, steps: 2,
        cost: computeActorMoveStaminaCost(from, two, one, costs.movementStamina[hero.id], false) });
    }
    return list;
  });
  const exits = cells.filter((cell) => cell.tile === "exit").map((cell) => cell.index);

  const pools0 = Object.fromEntries(POOLS.map((vital) => [vital, hero.vitals[vital]?.current ?? 0]));
  const v = (t, vital) => `${vital}_${t}`;
  POOLS.forEach((vital) => { declare(v(0, vital), pools0[vital], pools0[vital]); });
  const place = (t, index) => `at_${t}_${index}`;
  // The gate as the field of turn t meets it (`open`), and as the next turn's step and casts do (`pass`):
  // a gate the field itself fells still shelters whoever stands behind it that turn (#991).
  const openAt = (t) => `open_${t}`; const passAt = (t) => `pass_${t}`; const deadAt = (t) => `dead_${t}`; const bareAt = (t) => `bare_${t}`;
  cells.forEach((cell) => { const here = cell === start ? 1 : 0; declare(place(0, cell.index), here, here); });
  declare(place(0, "out1"), 0); declare(place(0, "out2"), 0);
  declare(openAt(0), 0); declare(passAt(0), 0); declare(deadAt(0), trap ? 0 : 1, trap ? 0 : 1); const bare0 = hero.activeAffinityKey ? 0 : 1; declare(bareAt(0), bare0, bare0);
  const casts = { gate: [], trap: [] };
  const castCells = { gate: [castTable(gate, false)], trap: [castTable(trap, false), castTable(trap, true)] };
  const worn = gate && trap ? gate.vitals[gate.defeatVital].current
    - probe({ cell: start, open: false, regen: false }).fielded[gate.id][gate.defeatVital] : 0;
  const damage = { gate: Math.max(0, ...castCells.gate[0].values()), trap: Math.max(0, ...castCells.trap.flatMap((table) => [...table.values()])) };

  for (let t = 1; t <= T; t += 1) {
    const go = arcs.map((arc, index) => ({ arc, id: declare(`go_${t}_${index}`) }));
    const leave = exits.map((index) => ({ from: index, id: declare(`leave_${t}_${index}`) }));
    const gone1 = declare(`gone1_${t}`); const gone2 = declare(`gone2_${t}`);
    [...cells.map(({ index }) => index), "out1", "out2"].forEach((index) => declare(place(t, index)));
    cells.forEach(({ index }) => {
      row("=", 0, [[place(t - 1, index), -1]], go.filter(({ arc }) => arc.from === index).map(({ id }) => [id, 1]), leave.filter(({ from }) => from === index).map(({ id }) => [id, 1]));
      row("=", 0, [[place(t, index), -1]], go.filter(({ arc }) => arc.to === index).map(({ id }) => [id, 1]));
    });
    // Leaving is the second turn in a row on the exit: the first turn spent there arrived the turn before.
    row("=", 0, [[place(t, "out1"), -1]], leave.map(({ id }) => [id, 1]));
    row("=", 0, [[place(t - 1, "out1"), -1], [gone1, 1]]); row("=", 0, [[place(t - 1, "out2"), -1], [gone2, 1]]);
    row("=", 0, [[place(t, "out2"), -1], [gone1, 1], [gone2, 1]]);
    declare(openAt(t), gate ? 1 : 0); declare(passAt(t), gate ? 1 : 0); declare(deadAt(t), 1, trap ? 0 : 1); declare(bareAt(t), 1, pair ? 0 : 1);
    const stay = go.filter(({ arc }) => arc.stay).map(({ id }) => id);
    const castGate = declare(`castgate_${t}`, damage.gate > 0 ? 1 : 0); const castTrap = declare(`casttrap_${t}`, damage.trap > 0 ? 1 : 0);
    const castSelf = declare(`castself_${t}`, selfHelps ? 1 : 0); const toggle = declare(`toggle_${t}`, pair ? 1 : 0);
    row("<=", 0, [[castGate, 1], [castTrap, 1], [castSelf, 1], [toggle, 1]], stay.map((id) => [id, -1]));
    // A cast needs the slot, the mana and a cell core allows it from.
    row("<=", 1, [[castGate, 1], [castTrap, 1], [castSelf, 1], [bareAt(t - 1), 1]]);
    row(">=", 0, [[v(t - 1, "mana"), 1], [castGate, -price], [castTrap, -price], [castSelf, -price]]);
    row("<=", 0, [[castGate, 1]], [...castCells.gate[0].keys()].map((index) => [place(t - 1, index), -1]));
    row("<=", 1, [[castGate, 1], [passAt(t - 1), 1]]);
    row("<=", 1, [[castTrap, 1], [deadAt(t - 1), 1]]);
    row("<=", 0, [[castTrap, 1], [passAt(t - 1), -1]], [...castCells.trap[0].keys()].map((index) => [place(t - 1, index), -1]));
    row("<=", 1, [[castTrap, 1], [passAt(t - 1), 1]], [...castCells.trap[1].keys()].map((index) => [place(t - 1, index), -1]));
    if (pair) {
      row("<=", 0, [[bareAt(t), 1], [bareAt(t - 1), -1], [toggle, -1]]); row("<=", 0, [[bareAt(t - 1), 1], [bareAt(t), -1], [toggle, -1]]);
      row("<=", 2, [[bareAt(t), 1], [bareAt(t - 1), 1], [toggle, 1]]); row(">=", 0, [[bareAt(t), 1], [bareAt(t - 1), 1], [toggle, -1]]);
    }
    casts.gate.push(castGate); casts.trap.push(castTrap);
    // The trap falls the turn its durability is spent: down is 1 exactly when enough casts landed.
    [[trap, deadAt(t), "trap"]].forEach(([target, down, name]) => {
      if (!target) return;
      const need = damage[name] > 0 ? Math.ceil(target.vitals[target.defeatVital].current / damage[name]) : T + 1;
      row("<=", 0, [[down, need]], casts[name].map((id) => [id, -1]));
      row("<=", need - 1, casts[name].map((id) => [id, 1]), [[down, -(T + 1)]]);
    });
    // The gate is worn by casts and, each turn the trap still stands, by its field: up to the turn before for
    // what this turn's field meets, up to and with this turn for what the next turn finds.
    if (gate) [[openAt(t), t - 1], [passAt(t), t]].forEach(([down, fieldTurns]) => {
      const spent = gate.vitals[gate.defeatVital].current;
      const most = damage.gate * t + worn * fieldTurns;
      const lived = Array.from({ length: fieldTurns }, (_, index) => deadAt(index + 1));
      const wear = [...casts.gate.map((id) => [id, damage.gate]), ...lived.map((id) => [id, -worn])];
      row(">=", -worn * fieldTurns, wear, [[down, -spent]]);
      row("<=", spent - 1 - worn * fieldTurns, wear, [[down, -(most + 1)]]);
    });
    if (gate) {
      const gateIndex = gate.position.y * width + gate.position.x;
      row("<=", 0, go.filter(({ arc }) => arc.to === gateIndex || arc.via === gateIndex).map(({ id }) => [id, 1]), [[passAt(t - 1), -2]]);
    }
    // Moving: core's price, one more a step while soaked by a recent field.
    const soaked = declare(`soaked_${t}`, 1); const extra = declare(`extra_${t}`, 2 * SOAK_MOVE_STAMINA);
    tables.forEach(({ state, byCell }) => {
      for (let back = 1; back < t; back += 1) {
        const wet = [...byCell].filter(([, entry]) => entry.soak >= back).map(([index]) => [place(t - back, index), 1]);
        if (wet.length > 0) row("<=", (state.open ? 1 : 0) + (state.bare ? 1 : 0), wet, [[soaked, -1], [deadAt(t - back), -1],
          [openAt(t - back), state.open ? 1 : -1], [bareAt(t - back), state.bare ? 1 : -1]]);
      }
    });
    row("<=", 2 * SOAK_MOVE_STAMINA, go.map(({ arc, id }) => [id, arc.steps * SOAK_MOVE_STAMINA]), [[soaked, 2 * SOAK_MOVE_STAMINA], [extra, -1]]);
    row(">=", 0, [[v(t - 1, "stamina"), 1], [extra, -1]], go.map(({ arc, id }) => [id, -arc.cost]));
    // Pools: act, then the field (its own vital first, the rest spills into health), then regeneration.
    const spent = { stamina: [[extra, 1], ...go.map(({ arc, id }) => [id, arc.cost])], mana: [[castGate, price], [castTrap, price], [castSelf, price]] };
    const hit = declare(`hit_${t}`, M); const taken = declare(`taken_${t}`, M); const short = declare(`short_${t}`);
    const inside = (table, read) => [...table.byCell].map(([index, entry]) => [place(t, index), read(entry)])
      .concat(exits.length === 1 && table.byCell.has(exits[0]) ? [[place(t, "out1"), read(table.byCell.get(exits[0]))]] : []);
    const mismatch = ({ open, bare }) => ({ terms: [[openAt(t), open ? -1 : 1], [bareAt(t), bare ? -1 : 1]], constant: (open ? 1 : 0) + (bare ? 1 : 0) });
    if (trap) tables.forEach((table) => {
      const off = mismatch(table.state);
      row("<=", M * off.constant, inside(table, (entry) => entry.harm), [[hit, -1], [deadAt(t), -M]], off.terms.map(([id, sign]) => [id, -M * sign]));
    });
    const acted = Object.fromEntries(POOLS.map((vital) => {
      const id = declare(`acted_${vital}_${t}`, maxOf(vital));
      row("<=", 0, [[id, 1], [v(t - 1, vital), -1], [castSelf, -selfGain[vital]]], spent[vital] ?? []);
      return [vital, id];
    }));
    if (primary && primary !== "health") {
      // taken = min(hit, pool): never less, or the model would trade health for the pool.
      row("<=", 0, [[taken, 1], [hit, -1]]); row("<=", 0, [[taken, 1], [acted[primary], -1]]);
      row("<=", 0, [[hit, 1], [taken, -1], [short, -M]]); row("<=", M, [[acted[primary], 1], [taken, -1], [short, M]]);
    } else row("=", 0, [[taken, 1]]);
    POOLS.forEach((vital) => {
      const mid = declare(`mid_${vital}_${t}`, maxOf(vital), vital === "health" ? 1 : 0);
      const loss = vital === "health" ? (primary ? [[hit, 1], [taken, -1]] : []) : vital === primary ? [[taken, 1]] : [];
      row("<=", 0, [[mid, 1], [acted[vital], -1]], loss);
      declare(v(t, vital), maxOf(vital));
      if (!hero.vitals[vital]) return;
      const moving = go.filter(({ arc }) => !arc.stay).map(({ id }) => id);
      tables.forEach((table) => [["live", 0], ["dead", 1]].forEach(([life, dead]) => [["still", 0], ["moved", 1]].forEach(([pace, moved]) => {
        const off = mismatch(table.state);
        const slack = off.constant + dead + moved;
        row("<=", M * slack, [[v(t, vital), 1], [mid, -1]], inside(table, (entry) => entry.regen[life][pace][vital]).map(([id, gain]) => [id, -gain]),
          [[place(t, "out2"), -M]], [...off.terms, [deadAt(t), dead ? -1 : 1], ...moving.map((id) => [id, moved ? -1 : 1])].map(([id, sign]) => [id, -M * sign]));
      })));
    });
  }
  row("=", 1, [[place(T, "out1"), 1], [place(T, "out2"), 1]]);

  const problem = buildConstraintProblem({
    domain: CONSTRAINT_DOMAINS.CONFIGURATOR_SATISFIABILITY, posedBy: "configurator",
    meta: { id: "winnable", runId: "winnable", createdAt: simConfig.meta.createdAt, producedBy: "configurator" },
    variables, constraints, context: { problemKind: "level_winnable" },
    objective: { kind: "lexicographic", priorities: [{ id: "any", sense: "minimize", expression: { kind: "linear", terms: [{ variableId: place(T, "out1"), coefficient: 0 }, { variableId: place(0, "out1"), coefficient: 1 }] } }] },
  });
  /** The play commands a model describes, up to the turn the delver leaves. */
  const planOf = (assignments) => {
    const plan = [];
    for (let t = 1; t <= T; t += 1) {
      const on = (id) => assignments[id] === 1;
      const cast = (targetId) => ({ kind: "cast_affinity", params: { targetId, affinityKey: key } });
      const step = arcs.findIndex((_arc, index) => on(`go_${t}_${index}`));
      if (on(`castgate_${t}`)) plan.push(cast(gate.id));
      else if (on(`casttrap_${t}`)) plan.push(cast(trap.id));
      else if (on(`castself_${t}`)) plan.push(cast(hero.id));
      else if (on(`toggle_${t}`)) plan.push({ kind: on(bareAt(t)) ? "unequip_affinity" : "equip_affinity", params: { affinityKey: key } });
      else if (step >= 0 && !arcs[step].stay) plan.push({ kind: "move", params: { direction: arcs[step].direction, ...(arcs[step].sprint ? { sprint: true } : {}) } });
      else plan.push({ kind: "wait" });
      if (on(place(t, "out1"))) break;
    }
    return plan;
  };
  return { problem, planOf };
}
