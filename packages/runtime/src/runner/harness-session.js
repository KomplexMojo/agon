/**
 * #931 — the harness session: four verbs a harness (an agent on any model) uses on a level.
 *
 *   observe()                 what the harness may see, at its knowledge level, and what changed
 *   propose(args)             the Orchestrator takes the request in as a HarnessChange; applies nothing
 *   validate(change)          the authoring build as a dry run; the Configurator's verdict, priced by
 *                             the Allocator. Free, and never mutates
 *   commit(change, verdict)   the build for real, only for a change its verdict approved on the
 *                             current state; the Allocator's receipt
 *
 * This is GLUE: it sequences the personas and decides nothing. Rules, prices and validity come from
 * the authoring path the host's `author` runs (`agon create`: Director, Configurator, Allocator, no
 * persona skipped), and each artifact is built and stamped by its persona through its controller.
 *
 * A change authors a whole level (H1). The knowledge level (#932, H2) is chosen when the session
 * opens and never changes: `designer` (the default), `director` or `seat:<actor>`. Below the
 * designer's, a level needs a live, fogged game (`play`, a play session) to read, and `observe`
 * builds what it returns from that game's own views for the level's seat, shaped by the Annotator,
 * never from raw state.
 *
 * An `inject` change (#933, H3) adds one element to the live game, or takes one this session added
 * off it. Validate runs the authoring path for the element alone (the Director drafts it, the
 * Configurator judges it against the live level and its fairness, the Allocator prices it against
 * the injection pool the player's difficulty grade grants, `injection: { grade }`); commit queues it
 * on the game, and the Moderator applies it at the next tick boundary. A verdict is for one tick of
 * the game: after a tick it is stale. An injection core refuses at the boundary is refunded.
 *
 * The `author` host runs the build: `author(args, { dryRun, runId, createdAt })` resolves to
 *   { ok: true, budgetReceipt?, estimate?, level?, levelId?, summary?, warnings?, detail? }
 *   { ok: false, errors, detail? }
 * `level` is `{ simConfig, initialState }` (its content id becomes the state id) unless the host
 * gives `levelId` itself. `detail` is the host's own record, passed back untouched. A host that
 * throws is reported as a refusal with its message.
 *
 * No clock, no IO: ids come from `runId` and a counter, times from `createdAt`, both injected.
 */
import { contentIdOf } from "../contracts/content-id.js";
import { HARNESS_EMPTY_STATE_ID, parseHarnessKnowledgeLevel, validateHarnessChange } from "../contracts/harness.js";
import {
  directorSignals,
  foldDirectorSignals,
  projectDesignerView,
  projectDirectorView,
  projectSeatView,
} from "../personas/annotator/controller.js";
import { buildHarnessChange } from "../personas/orchestrator/controller.js";
import { draftInjectionRequest } from "../personas/director/controller.js";
import {
  DEFAULT_INJECTION_FAIRNESS,
  buildHarnessVerdict,
  buildInjectionVerdict,
  extractInjectedElement,
  judgeInjection,
} from "../personas/configurator/controller.js";
import {
  buildHarnessReceipt,
  checkInjectionSpend,
  injectionBudgetForGrade,
  injectionDraftBudgetTokens,
  priceInjectedElement,
} from "../personas/allocator/controller.js";

const asPersisted = (value) => JSON.parse(JSON.stringify(value));

function refusal(code, message, detail = null) {
  return { refused: { code, message }, detail };
}

/** The game seat a level reads from, checked against the live game when the session opens. */
function openKnowledgeLevel(knowledgeLevel, play) {
  const { level, actorId } = parseHarnessKnowledgeLevel(knowledgeLevel);
  if (level === "designer") return { level, written: level };
  if (!play) throw new Error(`The ${level} knowledge level reads a live game: open the session with play (a play session).`);
  if (play.fogged !== true) throw new Error(`The ${level} knowledge level needs a game played with fog: without it the view shows everything.`);
  if (level === "director") return { level, seatId: play.playerActorId, written: level };
  const seatId = play.resolveActorRef(actorId);
  if (seatId === undefined) throw new Error(`seat:${actorId} is not an actor in this game.`);
  // The game's own rule for who may be seated (the party and the dungeon side's ai_controlled actors).
  withSeat(play, seatId, () => {}, `seat:${actorId} cannot be seated: only the party and ai_controlled actors have a seat.`);
  return { level, seatId, written: `seat:${seatId}` };
}

/** Run `read` from `seatId`'s seat, then give the seat back to whoever had it. Plays nothing. */
function withSeat(play, seatId, read, refusal = `${seatId} cannot be seated.`) {
  const previous = play.activeActorId();
  if (previous !== seatId) {
    const switched = play.switchTo(seatId);
    if (!switched?.ok) throw new Error(refusal);
  }
  try {
    return read();
  } finally {
    if (previous !== seatId && previous !== undefined) play.switchTo(previous);
  }
}

/** #933: the injection pool a session opens with: the player's difficulty grade grants it (Allocator). */
function openInjectionPool(injection) {
  const { minTicksBetween = DEFAULT_INJECTION_FAIRNESS.minTicksBetween, maxLive = DEFAULT_INJECTION_FAIRNESS.maxLive } = injection ?? {};
  for (const [key, value] of Object.entries({ minTicksBetween, maxLive })) {
    if (!Number.isInteger(value) || value < 1) throw new Error(`injection.${key} must be a whole number of at least 1.`);
  }
  const granted = injection?.grade === undefined ? null : injectionBudgetForGrade(injection.grade);
  return { grade: granted?.grade ?? null, granted: granted?.granted ?? null, spent: 0, minTicksBetween, maxLive,
    lastAppliedAtTick: null, injected: [], removals: [] };
}

export function createHarnessSession({ author, runId, createdAt, from, knowledgeLevel, play, injection } = {}) {
  if (typeof author !== "function") throw new Error("A harness session needs an author host (author(args, { dryRun, runId, createdAt })).");
  const state = from
    ? asPersisted(from)
    : { runId, createdAt, seq: 0, stateId: HARNESS_EMPTY_STATE_ID, knowledgeLevel: knowledgeLevel ?? "designer", level: null, events: [] };
  if (typeof state.runId !== "string" || !state.runId) throw new Error("A harness session needs a runId.");
  if (typeof state.createdAt !== "string" || !state.createdAt) throw new Error("A harness session needs createdAt.");
  // The level is chosen once, when the session opens, and written into its save (#932).
  state.knowledgeLevel ??= "designer";
  if (from && knowledgeLevel !== undefined && knowledgeLevel !== state.knowledgeLevel) {
    throw new Error(`The knowledge level is chosen when the session opened (${state.knowledgeLevel}); it cannot become ${knowledgeLevel}.`);
  }
  const reading = openKnowledgeLevel(state.knowledgeLevel, play);
  state.knowledgeLevel = reading.written;
  // Where the last look at the game ended (turn-event seq, tick), and the director's tally.
  state.game ??= { seq: 0, tick: -1, signals: null };
  // #933: the injection pool, fixed when the session opens.
  state.injection ??= openInjectionPool(injection);

  const nextMeta = (kind) => {
    state.seq += 1;
    return { id: `${state.runId}-${kind}-${state.seq}`, runId: state.runId, createdAt: state.createdAt };
  };

  async function runAuthor(args, dryRun) {
    const levelRunId = `${state.runId}-level-${state.seq + 1}`;
    try {
      const outcome = await author(asPersisted(args), { dryRun, runId: levelRunId, createdAt: state.createdAt });
      return outcome && typeof outcome === "object" ? outcome : { ok: false, errors: ["the author host returned nothing"] };
    } catch (error) {
      return { ok: false, errors: [error?.message || String(error)] };
    }
  }

  // The live game at this level: its view, the events since the last look, and (director) signals.
  function observeGame() {
    if (!play) return null;
    if (reading.level === "designer") {
      const view = projectDesignerView(play.debugView());
      const events = (view.events ?? []).filter((event) => event.tick > state.game.tick);
      state.game.tick = view.tick;
      return { tick: view.tick, view, events };
    }
    return withSeat(play, reading.seatId, () => {
      const seen = play.view();
      const events = play.eventsSince(state.game.seq);
      state.game.seq = Math.max(state.game.seq, ...events.map((event) => event.seq));
      if (reading.level === "seat") return { tick: seen.tick, view: projectSeatView(seen), events };
      const view = projectDirectorView(seen);
      state.game.signals = foldDirectorSignals(state.game.signals, {
        events, playerId: reading.seatId, partyIds: (view.party ?? []).map((member) => member.id),
      });
      return { tick: seen.tick, view, events, signals: directorSignals(state.game.signals, view) };
    });
  }

  function observe() {
    reconcileInjections();
    const events = state.events;
    state.events = [];
    const pool = state.injection;
    const budget = {
      ...(state.level?.budget ?? { granted: null, spent: null, remaining: null }),
      ...(pool.grade ? { injection: { grade: pool.grade, granted: pool.granted, spent: pool.spent, remaining: pool.granted - pool.spent } } : {}),
    };
    const game = observeGame();
    return asPersisted({
      knowledgeLevel: state.knowledgeLevel, stateId: state.stateId, level: state.level, budget, events, ...(game ? { game } : {}),
    });
  }

  function propose(args, { kind = "author" } = {}) {
    const change = buildHarnessChange({ kind, args, basisStateId: state.stateId, meta: nextMeta("change") });
    return { change };
  }

  async function validate(change) {
    const meta = nextMeta("verdict");
    const shape = validateHarnessChange(change);
    if (!shape.ok) {
      const verdict = buildHarnessVerdict({ change, stateId: state.stateId, outcome: { ok: false, errors: shape.errors }, meta });
      return { verdict, detail: null };
    }
    if (change.kind === "inject") {
      const judged = await judgeInject(change);
      return { verdict: buildInjectionVerdict({ change, meta, ...judged.verdict }), detail: judged.detail };
    }
    const outcome = await runAuthor(change.args, true);
    const verdict = buildHarnessVerdict({ change, stateId: state.stateId, outcome, meta });
    return { verdict, detail: outcome.detail ?? null };
  }

  async function commit(change, verdict) {
    const shape = validateHarnessChange(change);
    if (!shape.ok) return refusal("invalid_change", shape.errors.join("; "));
    if (!verdict?.valid || verdict.changeId !== change.changeId) {
      return refusal("not_approved", "Only a change its verdict approved can be committed: validate this change first.");
    }
    if (change.kind === "inject") return commitInject(change, verdict);
    if (verdict.stateId !== state.stateId) {
      return refusal("stale", "The level changed since this change was validated: validate it again.");
    }
    const outcome = await runAuthor(change.args, false);
    if (!outcome.ok) return refusal("build_failed", (outcome.errors || ["the build failed"]).join("\n"), outcome.detail ?? null);
    const levelId = outcome.levelId || (outcome.level ? contentIdOf(asPersisted(outcome.level)) : null);
    if (!levelId) return refusal("build_failed", "The author host returned no level to commit.", outcome.detail ?? null);
    const budgetReceipt = outcome.budgetReceipt;
    let receipt;
    try {
      receipt = buildHarnessReceipt({
        change,
        verdict,
        budgetReceipt,
        stateId: levelId,
        summary: outcome.summary || `total cost ${budgetReceipt?.totalCost} tokens`,
        meta: nextMeta("receipt"),
      });
    } catch (error) {
      return refusal("receipt_refused", error.message, outcome.detail ?? null);
    }
    state.stateId = levelId;
    state.level = {
      changeId: change.changeId,
      receiptId: receipt.meta.id,
      summary: receipt.summary,
      budget: {
        granted: verdict.budget.granted,
        spent: budgetReceipt.totalCost,
        remaining: Number.isFinite(budgetReceipt.remaining) ? budgetReceipt.remaining : null,
      },
    };
    state.events.push({ kind: "committed", changeId: change.changeId, stateId: levelId });
    return { receipt, detail: outcome.detail ?? null };
  }

  // ── #933: injections ────────────────────────────────────────────────────────

  // The live game's state for verdicts: a verdict is for this tick and these commits only.
  function liveStateId() {
    return contentIdOf({ level: state.stateId, game: play.stateDigest(), committed: state.injection.injected.length + state.injection.removals.length });
  }

  // What the Configurator judges an injection against, read from the game's own views.
  function readLive() {
    const debug = play.debugView();
    const partyIds = withSeat(play, play.playerActorId, () => (play.view().party ?? []).map((member) => member.id));
    const partySight = [];
    for (const id of partyIds) {
      const member = debug.actors.find((actor) => actor.id === id);
      if (member?.lifecycle !== "alive" || member.exited) continue;
      const sight = withSeat(play, id, () => play.view().sight ?? []);
      sight.forEach((row, y) => [...row].forEach((cell, x) => { if (cell === "v") partySight.push(`${x},${y}`); }));
    }
    return {
      tick: debug.tick,
      width: debug.terrain?.width,
      height: debug.terrain?.height,
      terrain: debug.terrain?.cells,
      actors: debug.actors.map((actor) => ({ id: actor.id, position: actor.position, lifecycle: actor.exited ? "exited" : actor.lifecycle })),
      partyIds,
      partySight,
    };
  }

  // Outcomes the Moderator reported since the last look: applied, or refused (and refunded).
  function reconcileInjections() {
    if (!play) return;
    const outcomes = play.injections();
    const pool = state.injection;
    for (const entry of [...pool.injected, ...pool.removals]) {
      if (entry.status !== "queued") continue;
      const outcome = outcomes.find((candidate) => candidate.injectionId === entry.injectionId);
      if (!outcome) continue;
      entry.status = outcome.status;
      if (outcome.status === "refused") {
        if (pool.injected.includes(entry)) pool.spent -= entry.price;
        state.events.push({ kind: "injection_refused", changeId: entry.changeId, actorId: entry.actorId, reason: outcome.reason ?? null });
      } else {
        state.events.push({ kind: pool.injected.includes(entry) ? "injection_applied" : "injection_removed",
          changeId: entry.changeId, actorId: entry.actorId, appliedAtTick: outcome.appliedAtTick });
      }
    }
  }

  // Director drafts, Configurator judges against the live level, Allocator prices against the pool.
  async function judgeInject(change) {
    const args = change.args;
    const pool = state.injection;
    const refused = (errors, ask = []) => ({ verdict: { stateId: play ? liveStateId() : state.stateId, errors, ask,
      price: null, granted: pool.granted, remainingAfter: pool.granted === null ? null : pool.granted - pool.spent }, detail: null });
    if (!play) return refused(["an injection changes a live game: open the session with play (a play session)"]);
    reconcileInjections();
    const stateId = liveStateId();
    const live = readLive();
    if (args.op === "remove") {
      const judged = judgeInjection({ args, live, pool });
      return { verdict: { stateId, errors: judged.errors, fairness: judged.fairness, price: 0,
        granted: pool.granted, remainingAfter: pool.granted === null ? null : pool.granted - pool.spent }, detail: null };
    }
    if (pool.granted === null) {
      return refused(["no injection budget: open the session with the player's difficulty grade (injection: { grade })"],
        ["Which difficulty grade is the player on? It sets how much the harness may change the game."]);
    }
    const outcome = await runAuthor(draftInjectionRequest({ element: args.element, spec: args.spec, budgetTokens: injectionDraftBudgetTokens() }), true);
    const element = extractInjectedElement({ outcome, element: args.element });
    let price = null;
    const errors = [];
    if (element.ok) {
      try {
        price = priceInjectedElement({ budgetReceipt: outcome.budgetReceipt, actorIds: [element.draftId] }).price;
      } catch (error) {
        errors.push(error.message);
      }
    }
    const judged = judgeInjection({ args, live, pool, element });
    errors.unshift(...judged.errors);
    const ask = [];
    let remainingAfter = pool.granted - pool.spent;
    if (price !== null) {
      const spend = checkInjectionSpend({ price, granted: pool.granted, spent: pool.spent });
      if (spend.ok) remainingAfter = spend.remainingAfter;
      else {
        errors.push(spend.error);
        ask.push(`This ${args.element} costs ${price} tokens and ${remainingAfter} of the injection budget are left. Make it smaller, or raise the difficulty grade?`);
      }
    }
    return {
      verdict: { stateId, errors, fairness: judged.fairness, ask, price, granted: pool.granted, remainingAfter },
      detail: { outcome, element, actor: judged.actor ?? null },
    };
  }

  async function commitInject(change, verdict) {
    if (!play) return refusal("no_game", "An injection changes a live game: open the session with play.");
    reconcileInjections();
    if (verdict.stateId !== liveStateId()) {
      return refusal("stale", "The game moved on since this change was validated: validate it again.");
    }
    const judged = await judgeInject(change);
    if (judged.verdict.errors.length > 0 || judged.verdict.price !== verdict.price) {
      return refusal("not_approved", `The change no longer passes: ${judged.verdict.errors.join("; ") || "its price changed"}.`);
    }
    const args = change.args;
    const appliedAtTick = play.debugView().tick + 1;
    const meta = nextMeta("receipt");
    const removal = args.op === "remove";
    let receipt;
    try {
      receipt = buildHarnessReceipt({
        change,
        verdict,
        budgetReceipt: removal ? null : judged.detail.outcome.budgetReceipt,
        price: removal ? 0 : verdict.price,
        stateId: contentIdOf({ basis: verdict.stateId, injection: meta.id }),
        summary: removal ? `remove ${args.actorId} at tick ${appliedAtTick}`
          : `${args.element} ${judged.detail.actor.id} at (${args.at.x}, ${args.at.y}) on tick ${appliedAtTick}, ${verdict.price} tokens`,
        appliedAtTick,
        meta,
      });
    } catch (error) {
      return refusal("receipt_refused", error.message);
    }
    const pool = state.injection;
    const injectionId = meta.id;
    if (removal) {
      play.inject({ op: "remove", actorId: args.actorId, injectionId });
      pool.removals.push({ injectionId, changeId: change.changeId, actorId: args.actorId, status: "queued", appliedAtTick });
    } else {
      const { actor } = judged.detail;
      const { category, movementStamina } = judged.detail.element;
      play.inject({ op: "add", injectionId, actor, category, ...(movementStamina !== undefined ? { movementStamina } : {}) });
      pool.injected.push({ injectionId, changeId: change.changeId, actorId: actor.id, at: { ...args.at }, price: verdict.price,
        status: "queued", appliedAtTick });
      pool.spent += verdict.price;
      pool.lastAppliedAtTick = appliedAtTick;
    }
    state.events.push({ kind: "injected", changeId: change.changeId, op: args.op, actorId: removal ? args.actorId : judged.detail.actor.id, appliedAtTick });
    return { receipt, detail: null };
  }

  function save() {
    return asPersisted(state);
  }

  return { observe, propose, validate, commit, save, knowledgeLevel: state.knowledgeLevel };
}
