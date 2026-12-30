/**
 * #1199 — a run has no player, so a `user_controlled` actor takes no action of its own unless a
 * motivation beside that one moves it. `agon run --autoplay` asks the Configurator to hand each
 * such seat to the computer; the Allocator prices the motivations it gains, like any override.
 */
import { MOTIVATION_FAMILIES } from "../../contracts/domain-constants.js";

const PLAYER = "user_controlled";

function autoplayMotivations(motivations, strategy) {
  const kinds = motivations.filter((kind) => kind !== PLAYER);
  const has = (family) => kinds.some((kind) => MOTIVATION_FAMILIES[family].includes(kind));
  // Only full thinking follows a strategy's tactics, which the player's seat did.
  if (strategy?.tactics?.length) {
    const rest = kinds.filter((kind) => !MOTIVATION_FAMILIES.cognition.includes(kind));
    kinds.splice(0, kinds.length, ...rest, "strategy_focused");
  } else if (!has("cognition")) {
    kinds.push("goal_oriented");
  }
  if (!has("mobility") && !kinds.includes("attacking")) kinds.push("exploring");
  return kinds;
}

/**
 * The level with every player's seat played by the computer: `{ initialState, seats }`, `seats`
 * listing `{ actorId, motivations }`. The input is not mutated.
 */
export function autoplaySeats(initialState) {
  const seats = [];
  const actors = (initialState?.actors ?? []).map((actor) => {
    if (!actor?.motivations?.includes(PLAYER)) return actor;
    const motivations = autoplayMotivations(actor.motivations, initialState.strategies?.[actor.id]);
    seats.push({ actorId: actor.id, motivations });
    return { ...actor, motivations };
  });
  // An escort with no named ally keeps to the player's seat; name it before the seat is gone.
  const escorts = initialState?.escorts && Object.fromEntries(Object.entries(initialState.escorts).map(([id, escort]) => {
    const ally = actors.find((actor) => actor.id === id)?.escortOf;
    return [id, escort.target === undefined && ally !== undefined ? { ...escort, target: ally } : escort];
  }));
  return { initialState: { ...initialState, actors, ...(escorts ? { escorts } : {}) }, seats };
}

/** The players' seats that did nothing but wait in a run: a warning names them. */
export function idleSeats({ initialState, tickFrames = [] } = {}) {
  const acted = new Set(tickFrames.flatMap((frame) => frame.acceptedActions ?? [])
    .filter((action) => action.kind !== "wait").map((action) => action.actorId));
  return (initialState?.actors ?? [])
    .filter((actor) => actor?.motivations?.includes(PLAYER) && !acted.has(actor.id))
    .map((actor) => actor.id);
}
