/**
 * #932 (H2) — what a harness may read at its knowledge level, shaped from views the engine already
 * built. The Annotator observes and summarises; it decides nothing and builds no view of its own:
 *
 *   designer         the analysis console's whole level (#500, `debugView`)
 *   director         the player's own play view (fog, reveal levels, the party's memory), without
 *                    the dungeon side the play view hands out for seating and orders, plus signals
 *   seat:<actor>     that actor's play view, its own sight only: nothing the player's side keeps
 *
 * Each projection is an ALLOWLIST of play-view fields, so a field added to the play view later
 * reaches no harness until someone decides which levels may read it (#497).
 *
 * Pure: no IO, no clock.
 */
import { actorConditionBand } from "../../../../core-ts/src/rules/actor-condition.ts";

/** What a seat reads: its own sight and what is in it. */
const SEAT_FIELDS = Object.freeze([
  "tick", "rows", "sight", "legend", "field", "drawField",
  "player", "actors", "hazards", "loot", "lootBodies", "lastSeen", "casts", "vitalChanges", "inspections",
]);

/** What the director reads: the player's screen, the party's memory and the log the player reads. */
const DIRECTOR_FIELDS = Object.freeze([
  ...SEAT_FIELDS,
  "status", "party", "rooms", "departures", "defeatMarks", "orders", "orderable", "battleLog",
]);

const pick = (view, fields) => Object.fromEntries(fields.filter((key) => view?.[key] !== undefined)
  .map((key) => [key, structuredClone(view[key])]));

/** One actor's fogged view, its own sight only. */
export function projectSeatView(view) {
  return pick(view, SEAT_FIELDS);
}

/**
 * The player's view as the director may read it. Orders and the orderable list keep the party's
 * rows only: the play view lists the dungeon side's `ai_controlled` actors there (and in
 * `aiControlled`) for a seat that commands them, which the player has not seen.
 */
export function projectDirectorView(view) {
  const projected = pick(view, DIRECTOR_FIELDS);
  const party = new Set((view?.party ?? []).map((member) => member.id));
  for (const key of ["orders", "orderable"]) {
    if (Array.isArray(projected[key])) projected[key] = projected[key].filter((row) => party.has(row.id));
  }
  return projected;
}

/** The whole level, as the analysis console shows it (#500). */
export function projectDesignerView(debugView) {
  return structuredClone(debugView ?? null);
}

/**
 * The director's running tally, folded from the turn events the player may read (already filtered
 * to the player's seat): hostiles it saw defeated, party members lost, and the tick of the
 * player's last step. Serializable, so a session keeps it in its save.
 */
export function foldDirectorSignals(previous, { events = [], playerId, partyIds = [] } = {}) {
  const state = { lastStepTick: 0, kills: 0, losses: 0, ...(previous ?? {}) };
  const party = new Set(partyIds);
  for (const event of events) {
    if (event?.event === "move" && event.sourceId === playerId) state.lastStepTick = Math.max(state.lastStepTick, event.tick);
    if (event?.event === "defeat") {
      if (party.has(event.targetId)) state.losses += 1;
      else state.kills += 1;
    }
  }
  return state;
}

/**
 * The director's signals for the player's view now: turns played, each of the player's vitals as a
 * condition band (words, as #692 reads a hit; never a number), kills, losses, and ticks since the
 * player last stepped.
 */
export function directorSignals(tally, view) {
  const turns = Number.isInteger(view?.tick) ? view.tick : 0;
  const vitals = Object.fromEntries((view?.player?.vitals ?? [])
    .map((vital) => [vital.key, actorConditionBand(vital.current, vital.max)])
    .filter(([key, band]) => typeof key === "string" && band));
  const { lastStepTick = 0, kills = 0, losses = 0 } = tally ?? {};
  return { turns, vitals, kills, losses, stuckTicks: Math.max(0, turns - lastStepTick) };
}
