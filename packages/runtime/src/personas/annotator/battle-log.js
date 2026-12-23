/**
 * #554 — the battle log: what happened this tick, as the Annotator records it.
 *
 * Pure derivation from what the tick applied (casts, takes, lifecycle changes), the same way
 * `buildTelemetry` derives records from observations. A lasting field that starts hurting someone
 * is logged once, when it starts (`field`). Entries are data; the words for them live
 * in runtime render (`render/battle-log-lines.js`). Observation only: nothing reads these back
 * into a decision. No vitals: a cast shows its affinity and whether it struck (#497). A take names
 * what it gave (a vital grant, an affinity, a slot): that is the loot, not anyone's vitals.
 * #692: a cast that struck another also says, in words only, how hurt the target looks after the
 * tick (`condition`, a band on its defeat vital), how hard that hit was (`hit`, scaled to the
 * struck vital's max) and whether its slots amplified or resisted it (`reception`).
 * #864: two more entries feed turn events. `move` is who stepped where (from, to, sprint). `vital`
 * is one actor's vital change this tick in numbers (`delta`, of which `regen` came back by regeneration), straight from
 * core's turn record. These carry numbers, so the play session shows a `vital` entry only to the
 * actor's own side (Darren, 2026-11-15) and keeps both out of the worded battle log.
 */

import { BATTLE_LOG_ENTRY_SCHEMA } from "../../contracts/artifacts.ts";
import { requireClock } from "../_shared/require-clock.js";
import { affinityTableRow } from "../../../../core-ts/src/state/affinity-table.ts";
import { actorConditionBand, actorHitWord } from "../../../../core-ts/src/rules/actor-condition.ts";

const PERSONA = "annotator";

/**
 * #692: the words for one struck actor, from core's rules; never a number. When the hit landed
 * hardest on a vital other than the defeat vital (armour before health: Darren, 2026-11-02), that
 * vital gets its own band too (`struckVital`, `struckCondition`), so wearing armour down shows.
 */
function struckWords(cast, reading) {
  const out = {};
  if (cast.reception) out.reception = cast.reception;
  if (!reading) return out;
  const band = (vital) => {
    const pool = reading.vitals?.[vital];
    return pool ? actorConditionBand(pool.current, pool.max) : null;
  };
  const condition = band(reading.defeatVital);
  if (condition) out.condition = condition;
  let strongest = 0;
  let struckVital = null;
  for (const change of cast.changes ?? []) {
    const max = reading.vitals?.[change.vital]?.max;
    if (change.actorId !== cast.targetId || change.delta >= 0 || !(max > 0)) continue;
    if (-change.delta / max > strongest) { strongest = -change.delta / max; struckVital = change.vital; }
  }
  const hit = strongest > 0 ? actorHitWord(strongest, 1) : null;
  if (hit) out.hit = hit;
  const struckCondition = struckVital && struckVital !== reading.defeatVital ? band(struckVital) : null;
  if (struckCondition) Object.assign(out, { struckVital, struckCondition });
  return out;
}

/** A field that harms what stands in it: any draw (it drains), or an emit of a damaging kind (core's table). */
function harmfulField(field) {
  return field.expression === "draw" || (field.expression === "emit" && affinityTableRow(field.kind)?.outward === "damage");
}

/** The key of one field contact, so a field that keeps hitting is logged when it starts, not every tick. */
export function fieldHitKey(hit) {
  return `${hit.sourceId}>${hit.targetId}:${hit.kind}:${hit.expression}`;
}

/** This tick's harmful field contacts (`battle.fieldHits`), one per source, target, kind and form. */
export function fieldHitsOf(battle) {
  const hits = [];
  for (const reading of Array.isArray(battle?.fieldHits) ? battle.fieldHits : []) {
    for (const field of reading.fields ?? []) {
      const hit = { sourceId: field.sourceId, targetId: reading.targetId, kind: field.kind, expression: field.expression };
      if (harmfulField(field) && !hits.some((other) => fieldHitKey(other) === fieldHitKey(hit))) hits.push(hit);
    }
  }
  return hits;
}

/**
 * @param {object} args
 * @param {object} args.battle         `{ tick, casts, takes, lifecycles, exitedActorIds, defeated, struck? }` from the observation;
 *   `defeated` is `{ [actorId]: { defeatVital, fields: [{ sourceId, kind }] } }`;
 *   `struck` is `{ [actorId]: { defeatVital, vitals: { [key]: { current, max } } } }` for each actor a cast struck (#692)
 * @param {object} [args.previous]     the lifecycles the Annotator saw last tick, `{ [actorId]: lifecycle }`
 * @param {string[]} [args.previousFieldHits]  last tick's field contacts (`fieldHitKey`), so an ongoing one is not repeated
 */
export function buildBattleLogEntries({ battle, previous = {}, previousFieldHits = [], runId = "run", clock } = {}) {
  if (!battle || typeof battle !== "object") return [];
  const tick = Number.isInteger(battle.tick) ? battle.tick : 0;
  const casts = Array.isArray(battle.casts) ? battle.casts : [];
  const drafts = [];
  // #933: what a harness injected landed at this tick's boundary, before anyone acted: logged first.
  for (const injection of Array.isArray(battle.injections) ? battle.injections : []) {
    if (injection?.status !== "applied" || typeof injection.actorId !== "string") continue;
    if (injection.op === "remove") drafts.push({ event: "withdraw", targetId: injection.actorId });
    if (injection.op === "add") {
      drafts.push({ event: "arrive", targetId: injection.actorId,
        ...(injection.category ? { category: injection.category } : {}),
        ...(injection.position ? { at: { x: injection.position.x, y: injection.position.y } } : {}) });
    }
  }
  for (const move of Array.isArray(battle.moves) ? battle.moves : []) {
    drafts.push({ event: "move", sourceId: move.actorId, from: { ...move.from }, to: { ...move.to }, sprint: Boolean(move.sprint) });
  }
  for (const cast of casts) {
    drafts.push({
      event: "cast",
      sourceId: cast.sourceId,
      ...(cast.targetId ? { targetId: cast.targetId } : {}),
      kind: cast.kind,
      expression: cast.expression,
      struck: Boolean(cast.targetId && cast.targetId !== cast.sourceId),
      ...(cast.targetId && cast.targetId !== cast.sourceId ? struckWords(cast, battle.struck?.[cast.targetId]) : {}),
    });
  }
  // Playtest 2026-10-30: a lasting field (emit, draw) hurting someone is logged when it starts.
  for (const hit of fieldHitsOf(battle)) {
    if (!previousFieldHits.includes(fieldHitKey(hit))) drafts.push({ event: "field", ...hit });
  }
  for (const change of Array.isArray(battle.vitalChanges) ? battle.vitalChanges : []) {
    const hit = change.hit ?? 0;
    const regen = change.regen ?? 0;
    if (hit === 0 && regen === 0) continue;
    drafts.push({ event: "vital", targetId: change.actorId, vital: change.vital, delta: hit + regen, regen });
  }
  for (const take of Array.isArray(battle.takes) ? battle.takes : []) {
    drafts.push({ event: "take", sourceId: take.actorId, targetId: take.targetId, ...(take.taken ? { taken: take.taken } : {}) });
  }
  const lifecycles = battle.lifecycles && typeof battle.lifecycles === "object" ? battle.lifecycles : {};
  for (const [id, lifecycle] of Object.entries(lifecycles)) {
    if ((previous[id] ?? "alive") === "alive" && lifecycle === "defeated") {
      const hit = casts.filter((cast) => cast.targetId === id && cast.sourceId !== id).at(-1);
      // No cast landed: the field it stood in did it (another actor's emit).
      const reading = battle.defeated?.[id];
      const field = hit ? null : reading?.fields?.[0];
      drafts.push({
        event: "defeat",
        targetId: id,
        ...(reading?.defeatVital ? { defeatVital: reading.defeatVital } : {}),
        ...(hit ? { sourceId: hit.sourceId, kind: hit.kind, expression: hit.expression } : {}),
        ...(field ? { sourceId: field.sourceId, kind: field.kind, expression: "emit" } : {}),
      });
    }
  }
  for (const id of Array.isArray(battle.exitedActorIds) ? battle.exitedActorIds : []) {
    drafts.push({ event: "exit", targetId: id });
  }
  const createdAt = drafts.length > 0 ? requireClock(clock, PERSONA)() : null;
  return drafts.map((draft, index) => ({
    schema: BATTLE_LOG_ENTRY_SCHEMA,
    schemaVersion: 1,
    meta: { id: `battlelog_${tick}_${index}`, runId, createdAt, producedBy: PERSONA },
    tick,
    ...draft,
  }));
}

/**
 * What each actor lost to others, from a run's battle-log entries (#1012): for every vital and tick,
 * the net loss to casts and fields before regeneration. An actor's own costs are not in the log's
 * vital changes, so they are not damage.
 * @returns {{ total: number, byActorId: Map<string, number> }}
 */
export function damageFromBattleLog(entries) {
  const byActorId = new Map();
  for (const entry of entries) {
    const lost = entry.event === "vital" ? (entry.regen ?? 0) - entry.delta : 0;
    if (lost > 0) byActorId.set(entry.targetId, (byActorId.get(entry.targetId) ?? 0) + lost);
  }
  return { total: [...byActorId.values()].reduce((sum, value) => sum + value, 0), byActorId };
}
