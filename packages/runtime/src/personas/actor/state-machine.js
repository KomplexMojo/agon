// Deterministic state machine for the Actor persona.
// Handles observation -> decision -> proposing loop without IO.

import { requireClock } from "../_shared/require-clock.js";
import { restorePersonaView } from "../_shared/restore-view.js";

export const ActorStates = Object.freeze({
  IDLE: "idle",
  OBSERVING: "observing",
  DECIDING: "deciding",
  PROPOSING: "proposing",
  COOLDOWN: "cooldown",
});

const transitions = [
  { from: ActorStates.IDLE, event: "observe", to: ActorStates.OBSERVING },
  { from: ActorStates.OBSERVING, event: "decide", to: ActorStates.DECIDING },
  {
    from: ActorStates.DECIDING,
    event: "propose",
    to: ActorStates.PROPOSING,
    guard: hasProposals,
  },
  { from: ActorStates.DECIDING, event: "cooldown", to: ActorStates.COOLDOWN },
  { from: ActorStates.PROPOSING, event: "cooldown", to: ActorStates.COOLDOWN },
  { from: ActorStates.COOLDOWN, event: "observe", to: ActorStates.OBSERVING },
];

function hasProposals(payload = {}) {
  const proposals = payload.proposals;
  return Array.isArray(proposals) && proposals.length > 0;
}

function findTransition(fromState, event) {
  return transitions.find((entry) => entry.from === fromState && entry.event === event);
}

export function createActorStateMachine({ initialState = ActorStates.IDLE, clock, from } = {}) {
  requireClock(clock, "actor");
  const restored = restorePersonaView(from, {
    persona: "actor",
    states: Object.values(ActorStates),
  });
  let state = restored?.state ?? initialState;
  let context = restored?.context ?? {
    lastEvent: null,
    updatedAt: clock(),
    lastProposalCount: 0,
  };

  function view() {
    const copy = { ...context };
    if (context.strategies) copy.strategies = structuredClone(context.strategies);
    if (context.cognition) copy.cognition = structuredClone(context.cognition);
    if (context.escorts) copy.escorts = structuredClone(context.escorts);
    if (context.moves) copy.moves = structuredClone(context.moves);
    if (context.contacts) copy.contacts = structuredClone(context.contacts);
    if (context.fields) copy.fields = structuredClone(context.fields);
    if (context.retreats) copy.retreats = structuredClone(context.retreats);
    if (context.blockers) copy.blockers = structuredClone(context.blockers);
    if (context.allies) copy.allies = structuredClone(context.allies);
    if (context.patrols) copy.patrols = structuredClone(context.patrols);
    if (context.spentCasts) copy.spentCasts = structuredClone(context.spentCasts);
    if (context.stalemates) copy.stalemates = structuredClone(context.stalemates);
    if (context.heldBack) copy.heldBack = structuredClone(context.heldBack);
    if (context.flinches) copy.flinches = structuredClone(context.flinches);
    return { state, context: copy };
  }

  function advance(event, payload = {}) {
    const transition = findTransition(state, event);
    if (!transition) {
      const allowed = transitions.filter((t) => t.from === state).map((t) => t.event);
      throw new Error(`No transition for state=${state} event=${event}; allowed events: ${allowed.join(",") || "none"}`);
    }
    if (transition.guard && !transition.guard(payload, { state, context })) {
      throw new Error(`Guard blocked transition for state=${state} event=${event}`);
    }

    const nextState = transition.to;
    const nextContext = {
      ...context,
      lastEvent: event,
      updatedAt: clock(),
      lastProposalCount: Array.isArray(payload.proposals) ? payload.proposals.length : context.lastProposalCount,
    };
    // Strategy progress, per actor (Phase 2b): which goal each is on and how it is going.
    // Plain data, so the whole Actor stays serializable; absent until an actor has a strategy.
    const strategyEntry = payload.strategyEntry;
    if (strategyEntry && typeof strategyEntry.actorId === "string" && strategyEntry.actorId) {
      nextContext.strategies = { ...(context.strategies || {}), [strategyEntry.actorId]: structuredClone(strategyEntry.entry) };
    }
    // #308 — the goal a thinking actor adopted on its own (no order or strategy, or one it has finished).
    // Kept apart from `strategies`, which hold only what someone ordered or authored.
    const cognitionEntry = payload.cognitionEntry;
    if (cognitionEntry && typeof cognitionEntry.actorId === "string" && cognitionEntry.actorId) {
      nextContext.cognition = { ...(context.cognition || {}), [cognitionEntry.actorId]: structuredClone(cognitionEntry.entry) };
    }
    // #251 — an escort's follow progress (where it last saw its ally), per actor.
    const escortEntry = payload.escortEntry;
    if (escortEntry && typeof escortEntry.actorId === "string" && escortEntry.actorId) {
      nextContext.escorts = { ...(context.escorts || {}), [escortEntry.actorId]: structuredClone(escortEntry.entry) };
    }

    // #457 — per actor, where its last proposed move was proposed from (null: it proposed none).
    const moveEntry = payload.moveEntry;
    if (moveEntry && typeof moveEntry.actorId === "string" && moveEntry.actorId) {
      const moves = { ...(context.moves || {}) };
      if (moveEntry.entry) moves[moveEntry.actorId] = structuredClone(moveEntry.entry);
      else delete moves[moveEntry.actorId];
      if (Object.keys(moves).length > 0) nextContext.moves = moves;
      else delete nextContext.moves;
    }

    // #1119: what an actor remembers of the retreat it is in: whom it flees, where it has stood, whether it stands.
    const retreatEntry = payload.retreatEntry;
    if (retreatEntry && typeof retreatEntry.actorId === "string" && retreatEntry.actorId) {
      const retreats = { ...(context.retreats || {}) };
      if (retreatEntry.entry) retreats[retreatEntry.actorId] = structuredClone(retreatEntry.entry);
      else delete retreats[retreatEntry.actorId];
      if (Object.keys(retreats).length > 0) nextContext.retreats = retreats;
      else delete nextContext.retreats;
    }
    // #516 — per actor, where it last saw a hostile (null: it has none to pursue).
    const contactEntry = payload.contactEntry;
    if (contactEntry && typeof contactEntry.actorId === "string" && contactEntry.actorId) {
      const contacts = { ...(context.contacts || {}) };
      if (contactEntry.entry) contacts[contactEntry.actorId] = structuredClone(contactEntry.entry);
      else delete contacts[contactEntry.actorId];
      if (Object.keys(contacts).length > 0) nextContext.contacts = contacts;
      else delete nextContext.contacts;
    }

    // #1104 — per actor, the cells it knows are blocked though it does not see them now.
    const blockerEntry = payload.blockerEntry;
    if (blockerEntry && typeof blockerEntry.actorId === "string" && blockerEntry.actorId) {
      const blockers = { ...(context.blockers || {}) };
      if (Object.keys(blockerEntry.entry ?? {}).length > 0) blockers[blockerEntry.actorId] = structuredClone(blockerEntry.entry);
      else delete blockers[blockerEntry.actorId];
      if (Object.keys(blockers).length > 0) nextContext.blockers = blockers;
      else delete nextContext.blockers;
    }

    // #1109 — per actor walking out: harmful cells it remembers, and its rest after a lethal field.
    const fieldEntry = payload.fieldEntry;
    if (fieldEntry && typeof fieldEntry.actorId === "string" && fieldEntry.actorId) {
      const fields = { ...(context.fields || {}) };
      if (Object.keys(fieldEntry.entry ?? {}).length > 0) fields[fieldEntry.actorId] = structuredClone(fieldEntry.entry);
      else delete fields[fieldEntry.actorId];
      if (Object.keys(fields).length > 0) nextContext.fields = fields;
      else delete nextContext.fields;
    }

    // #1099 — per friendly actor, where it last saw its ally (null: it knows of none).
    const allyEntry = payload.allyEntry;
    if (allyEntry && typeof allyEntry.actorId === "string" && allyEntry.actorId) {
      const allies = { ...(context.allies || {}) };
      if (allyEntry.entry) allies[allyEntry.actorId] = structuredClone(allyEntry.entry);
      else delete allies[allyEntry.actorId];
      if (Object.keys(allies).length > 0) nextContext.allies = allies;
      else delete nextContext.allies;
    }

    // #1105 — per actor, the ring cell its patrol is heading for (null: it can reach none).
    const patrolEntry = payload.patrolEntry;
    if (patrolEntry && typeof patrolEntry.actorId === "string" && patrolEntry.actorId) {
      const patrols = { ...(context.patrols || {}) };
      if (patrolEntry.entry) patrols[patrolEntry.actorId] = structuredClone(patrolEntry.entry);
      else delete patrols[patrolEntry.actorId];
      if (Object.keys(patrols).length > 0) nextContext.patrols = patrols;
      else delete nextContext.patrols;
    }

    // #830 — per actor, the casts it saw take nothing from a target, and when.
    const spentEntry = payload.spentEntry;
    if (spentEntry && typeof spentEntry.actorId === "string" && spentEntry.actorId) {
      const spentCasts = { ...(context.spentCasts || {}) };
      if (Object.keys(spentEntry.entry ?? {}).length > 0) spentCasts[spentEntry.actorId] = structuredClone(spentEntry.entry);
      else delete spentCasts[spentEntry.actorId];
      if (Object.keys(spentCasts).length > 0) nextContext.spentCasts = spentCasts;
      else delete nextContext.spentCasts;
    }

    // #1168 — per attacker, how little each target it has struck had left, and its casts since without getting there.
    const stalemateEntry = payload.stalemateEntry;
    if (stalemateEntry && typeof stalemateEntry.actorId === "string" && stalemateEntry.actorId) {
      const stalemates = { ...(context.stalemates || {}) };
      if (Object.keys(stalemateEntry.entry ?? {}).length > 0) stalemates[stalemateEntry.actorId] = structuredClone(stalemateEntry.entry);
      else delete stalemates[stalemateEntry.actorId];
      if (Object.keys(stalemates).length > 0) nextContext.stalemates = stalemates;
      else delete nextContext.stalemates;
    }

    // #1180 — per fighter, whom it holds back from and why, and when they last struck it.
    const heldBackEntry = payload.heldBackEntry;
    if (heldBackEntry && typeof heldBackEntry.actorId === "string" && heldBackEntry.actorId) {
      const heldBack = { ...(context.heldBack || {}) };
      if (Object.keys(heldBackEntry.entry ?? {}).length > 0) heldBack[heldBackEntry.actorId] = structuredClone(heldBackEntry.entry);
      else delete heldBack[heldBackEntry.actorId];
      if (Object.keys(heldBack).length > 0) nextContext.heldBack = heldBack;
      else delete nextContext.heldBack;
    }

    // #1120 — per reflexive actor, the field sources it flinched from, and when.
    const flinchEntry = payload.flinchEntry;
    if (flinchEntry && typeof flinchEntry.actorId === "string" && flinchEntry.actorId) {
      const flinches = { ...(context.flinches || {}) };
      if (Object.keys(flinchEntry.entry ?? {}).length > 0) flinches[flinchEntry.actorId] = { ...flinchEntry.entry };
      else delete flinches[flinchEntry.actorId];
      if (Object.keys(flinches).length > 0) nextContext.flinches = flinches;
      else delete nextContext.flinches;
    }

    state = nextState;
    context = nextContext;

    return {
      state,
      context: view().context,
    };
  }

  return {
    advance,
    view,
  };
}

export const actorTransitions = transitions.slice();
