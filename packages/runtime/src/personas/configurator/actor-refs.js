/**
 * #1187 — every field that names an actor takes the id its spec authored (`id=guard`) or the id
 * that spec is built under (`guard-1`). The Configurator resolves them as the specs are read, so
 * the build only ever sees built ids. An authored id that stands for several actors (count above
 * 1) is refused, naming them; any other name is left for the check that owns its field.
 */
import { TARGET_SELECTORS } from "../actor/persona.js";

const ACTOR_SUBJECTS = Object.freeze(["delver", "warden"]);

/** The actor ids a strategy names: goal targets, `when.defeated` and a tactic's cast target. */
export function strategyTargets(strategy) {
  return [
    ...(strategy?.goals || []).map((goal) => goal?.target),
    ...(strategy?.tactics || []).flatMap((tactic) => [tactic?.when?.defeated, tactic?.do?.params?.targetId]),
  ].filter((id) => typeof id === "string" && !TARGET_SELECTORS.includes(id));
}

/**
 * A built level's strategies may name only its own actors: a goal naming nobody would only stall
 * in play, so `agon create` refuses it. (A level loaded for play is not checked: it stalls.)
 */
export function requireKnownStrategyTargets(initialState) {
  const ids = new Set((initialState?.actors ?? []).map((actor) => actor?.id));
  for (const [id, strategy] of Object.entries(initialState?.strategies ?? {})) {
    const unknown = strategyTargets(strategy).find((target) => !ids.has(target));
    if (unknown !== undefined) {
      throw new Error(`actor ${id}: strategy names "${unknown}", which is not in this level (${[...ids].join(", ")})`);
    }
  }
}

function mapStrategy(strategy, resolve) {
  if (!strategy || typeof strategy !== "object") return strategy;
  const goals = Array.isArray(strategy.goals) ? strategy.goals.map((goal) => (
    typeof goal?.target === "string" ? { ...goal, target: resolve(goal.target.trim(), "strategy target") } : goal)) : strategy.goals;
  const tactics = Array.isArray(strategy.tactics) ? strategy.tactics.map((tactic) => {
    let next = tactic;
    if (typeof tactic?.when?.defeated === "string") {
      next = { ...next, when: { ...next.when, defeated: resolve(tactic.when.defeated.trim(), "strategy when.defeated") } };
    }
    const target = tactic?.do?.params?.targetId;
    if (typeof target === "string") {
      next = { ...next, do: { ...next.do, params: { ...next.do.params, targetId: resolve(target.trim(), "strategy cast target") } } };
    }
    return next;
  }) : strategy.tactics;
  return { ...strategy, ...(goals !== undefined ? { goals } : {}), ...(tactics !== undefined ? { tactics } : {}) };
}

/**
 * `delvers` and `wardens` are the parsed specs (`{ id, count, leader?, escort?, strategy? }`),
 * built as `<id>-1` .. `<id>-<count>`. Returns copies of everything given with its names resolved.
 */
export function resolveActorRefs({ delvers = [], wardens = [], tactics = [], placement = [], objectives = [] } = {}) {
  const authored = new Map();
  const roles = [["delver", delvers], ["warden", wardens]];
  for (const [role, specs] of roles) {
    for (const spec of specs) {
      const ids = Array.from({ length: Number(spec.count) || 1 }, (_, index) => `${spec.id}-${index + 1}`);
      authored.set(spec.id, { role, ids: [...(authored.get(spec.id)?.ids ?? []), ...ids] });
    }
  }
  const built = new Set([...authored.values()].flatMap((entry) => entry.ids));
  const resolve = (ref, field, role = null) => {
    const name = String(ref);
    const entry = authored.get(name);
    if (built.has(name) || !entry || (role && entry.role !== role)) return ref;
    if (entry.ids.length > 1) throw new Error(`${field} "${name}" stands for ${entry.ids.length} actors; name one of ${entry.ids.join(", ")}.`);
    return entry.ids[0];
  };

  const spec = (value) => ({
    ...value,
    ...(value.leader !== undefined ? { leader: resolve(value.leader, "leader=") } : {}),
    ...(value.escort?.target !== undefined ? { escort: { ...value.escort, target: resolve(value.escort.target, "escort=") } } : {}),
    ...(value.strategy !== undefined ? { strategy: mapStrategy(value.strategy, resolve) } : {}),
  });
  const ref = (entry) => (ACTOR_SUBJECTS.includes(entry?.kind) ? { ...entry, ref: resolve(entry.ref, "--place", entry.kind) } : entry);
  const target = (clause) => (clause ? { ...clause, target: ref(clause.target) } : clause);

  return {
    delvers: delvers.map(spec),
    wardens: wardens.map(spec),
    tactics: tactics.map((entry) => (entry.params?.leader === undefined ? entry
      : { ...entry, params: { ...entry.params, leader: resolve(entry.params.leader, `tactic ${entry.tactic}: leader=`) } })),
    placement: placement.map((constraint) => ({
      ...constraint,
      subject: ref(constraint.subject),
      ...(constraint.near ? { near: target(constraint.near) } : {}),
      ...(constraint.far ? { far: target(constraint.far) } : {}),
    })),
    objectives: objectives.map((objective) => ({
      ...objective,
      params: {
        ...objective.params,
        ...(objective.params.actorId !== undefined ? { actorId: resolve(objective.params.actorId, "--objective actorId=") } : {}),
        ...(objective.params.actorIds ? { actorIds: objective.params.actorIds.map((id) => resolve(id, "--objective actorIds=")) } : {}),
      },
    })),
  };
}
