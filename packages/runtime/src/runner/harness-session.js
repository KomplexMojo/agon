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
 * An `author` change adds to the committed level (#953): the Orchestrator lays its arguments over the
 * committed ones and the whole request is built and priced again, so the level and its budget are
 * always the total. `propose(args, { replaces: "level" })` starts the level over; `replaces: <changeId>`
 * redoes one committed change. The knowledge level (#932, H2) is chosen when the session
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
import { HARNESS_EMPTY_STATE_ID, HARNESS_REPLACES_LEVEL, parseHarnessKnowledgeLevel, validateHarnessChange } from "../contracts/harness.js";
import {
  directorSignals,
  foldDirectorSignals,
  projectDesignerView,
  projectDirectorView,
  projectSeatView,
} from "../personas/annotator/controller.js";
import { buildHarnessChange, layerHarnessChange } from "../personas/orchestrator/controller.js";
import { normalizeActorStrategy } from "../personas/actor/persona.js";
import { draftInjectionRequest } from "../personas/director/controller.js";
import {
  DEFAULT_INJECTION_FAIRNESS,
  DEFAULT_LORE_FAIRNESS,
  buildHarnessVerdict,
  buildInjectionVerdict,
  extractInjectedElement,
  judgeInjection,
  judgeLoreBeat,
  judgeOrder,
  seenSubjects,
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

/** #934: the story's passages a session may tell, and its rations; the passages are content, never saved. */
function openLore(lore) {
  const passages = Array.isArray(lore?.passages) ? lore.passages : [];
  const seen = new Set();
  for (const passage of passages) {
    if (typeof passage?.id !== "string" || !passage.id || seen.has(passage.id)) throw new Error("Every lore passage needs its own id.");
    seen.add(passage.id);
    if (typeof passage.text !== "string" || !passage.text.trim()) throw new Error(`Lore passage ${passage.id} needs text.`);
    if (typeof passage.about?.kind !== "string" || typeof passage.about?.ref !== "string") {
      throw new Error(`Lore passage ${passage.id} must say what it is about: { kind, ref }.`);
    }
  }
  const { maxBeats = DEFAULT_LORE_FAIRNESS.maxBeats, minTicksBetween = DEFAULT_LORE_FAIRNESS.minTicksBetween } = lore ?? {};
  for (const [key, value] of Object.entries({ maxBeats, minTicksBetween })) {
    if (!Number.isInteger(value) || value < 1) throw new Error(`lore.${key} must be a whole number of at least 1.`);
  }
  return { passages: structuredClone(passages), limits: { maxBeats, minTicksBetween } };
}

export function createHarnessSession({ author, runId, createdAt, from, knowledgeLevel, play, injection, lore } = {}) {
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
  // #934: the beats already told (the passages themselves are the game's content, given each time).
  state.lore ??= { told: [] };
  // #953: the committed author changes the level is built from, oldest first. Kept out of
  // `state.level`, which every knowledge level observes. A save from before #953 has a level and none.
  state.layers ??= state.level ? null : [];
  const story = openLore(lore);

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

  // #934: what the story may tell now. `available` holds only passages about something the player has
  // seen, so a model reading it learns nothing the player has not found (the seat prompt rule).
  function loreView(game) {
    const seen = reading.level === "director" && game?.view ? seenSubjects(game.view) : null;
    const available = story.passages.filter((passage) => !state.lore.told.some((beat) => beat.passageId === passage.id)
      && (passage.about.kind === "role" ? seen?.roles.has(passage.about.ref) : seen?.affinities.has(passage.about.ref)))
      .map(({ id, about, text }) => ({ id, about: { ...about }, text }));
    return { told: state.lore.told, available };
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
      ...(story.passages.length > 0 || state.lore.told.length > 0 ? { lore: loreView(game) } : {}),
    });
  }

  // The change on top of the committed level: what to build, and the layers it would leave.
  function layered(change) {
    if (state.layers === null && change.replaces !== HARNESS_REPLACES_LEVEL) {
      return { ok: false, error: "This session was saved before changes could be added to a level: replace the whole level (replaces: \"level\"), or start a new session." };
    }
    return layerHarnessChange({ layers: state.layers ?? [], change });
  }

  function propose(args, { kind = "author", replaces } = {}) {
    const change = buildHarnessChange({ kind, args, replaces, basisStateId: state.stateId, meta: nextMeta("change") });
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
    if (change.kind === "order" || change.kind === "lore") {
      const judged = change.kind === "order" ? judgeLiveOrder(change) : judgeLiveLore(change);
      return { verdict: buildInjectionVerdict({ change, meta, price: 0, ...judged.verdict }), detail: judged.detail };
    }
    const whole = layered(change);
    const outcome = whole.ok ? await runAuthor(whole.args, true) : { ok: false, errors: [whole.error] };
    const verdict = buildHarnessVerdict({ change, request: whole.args, stateId: state.stateId, outcome, meta });
    return { verdict, detail: outcome.detail ?? null };
  }

  async function commit(change, verdict) {
    const shape = validateHarnessChange(change);
    if (!shape.ok) return refusal("invalid_change", shape.errors.join("; "));
    if (!verdict?.valid || verdict.changeId !== change.changeId) {
      return refusal("not_approved", "Only a change its verdict approved can be committed: validate this change first.");
    }
    if (change.kind === "inject") return commitInject(change, verdict);
    if (change.kind === "order") return commitOrder(change, verdict);
    if (change.kind === "lore") return commitLore(change, verdict);
    if (verdict.stateId !== state.stateId) {
      return refusal("stale", "The level changed since this change was validated: validate it again.");
    }
    const whole = layered(change);
    if (!whole.ok) return refusal("not_approved", whole.error);
    const outcome = await runAuthor(whole.args, false);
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
    state.layers = asPersisted(whole.layers);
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
      play.inject({ op: "add", injectionId, actor, category, tokenCost: verdict.price, ...(movementStamina !== undefined ? { movementStamina } : {}) });
      pool.injected.push({ injectionId, changeId: change.changeId, actorId: actor.id, at: { ...args.at }, price: verdict.price,
        status: "queued", appliedAtTick });
      pool.spent += verdict.price;
      pool.lastAppliedAtTick = appliedAtTick;
    }
    state.events.push({ kind: "injected", changeId: change.changeId, op: args.op, actorId: removal ? args.actorId : judged.detail.actor.id, appliedAtTick });
    return { receipt, detail: null };
  }

  // ── #934: a seat's order, and a lore beat ───────────────────────────────────

  const noGame = (what) => ({ verdict: { stateId: state.stateId, errors: [`${what} changes a live game: open the session with play (a play session)`], fairness: [], ask: [], granted: null, remainingAfter: null }, detail: null });

  function judgeLiveOrder(change) {
    if (!play) return noGame("an order");
    const seatId = reading.level === "seat" ? reading.seatId : null;
    const debug = play.debugView();
    const record = seatId ? debug.actors.find((actor) => actor.id === seatId) : null;
    const seat = record ? { id: seatId, label: withSeat(play, seatId, () => play.view().player?.label ?? null),
      lifecycle: record.lifecycle, exited: Boolean(record.exited) } : null;
    // The Actor's own check of the strategy, the one `agon_play_order` runs.
    let strategyError = null;
    try { normalizeActorStrategy({ goals: change.args.goals }); } catch (error) { strategyError = error.message; }
    const judged = judgeOrder({ args: change.args, seat, strategyError });
    return { verdict: { stateId: liveStateId(), errors: judged.errors, fairness: judged.fairness, ask: [], granted: null, remainingAfter: null }, detail: null };
  }

  function judgeLiveLore(change) {
    if (!play) return noGame("a lore beat");
    const level = reading.level;
    const seen = level === "director" ? seenSubjects(withSeat(play, reading.seatId, () => play.view())) : null;
    const judged = judgeLoreBeat({ args: change.args, level, passages: story.passages, told: state.lore.told, seen,
      tick: play.debugView().tick, limits: story.limits });
    return { verdict: { stateId: liveStateId(), errors: judged.errors, fairness: judged.fairness, ask: [], granted: null, remainingAfter: null },
      detail: { passage: judged.passage } };
  }

  // A free change is committed only on the tick it was judged: the game moved on, it is judged again.
  function freeReceipt({ change, verdict, summary, appliedAtTick }) {
    return buildHarnessReceipt({ change, verdict, budgetReceipt: null, price: 0, summary, appliedAtTick,
      stateId: contentIdOf({ basis: verdict.stateId, change: change.changeId }), meta: nextMeta("receipt") });
  }

  async function commitOrder(change, verdict) {
    if (!play) return refusal("no_game", "An order changes a live game: open the session with play.");
    if (verdict.stateId !== liveStateId()) return refusal("stale", "The game moved on since this change was validated: validate it again.");
    const judged = judgeLiveOrder(change);
    if (judged.verdict.errors.length > 0) return refusal("not_approved", `The change no longer passes: ${judged.verdict.errors.join("; ")}.`);
    const seatId = reading.seatId;
    // The seat gives the order and its actor takes it: one turn, as for a player (`agon_play_order`).
    const result = await withSeat(play, seatId, () => play.order(seatId, { goals: change.args.goals }));
    if (!result?.ok) return refusal("order_refused", `The game refused the order: ${result?.reason ?? "refused"}${result?.error ? ` (${result.error})` : ""}.`);
    let receipt;
    try {
      receipt = freeReceipt({ change, verdict, appliedAtTick: result.tick,
        summary: `order ${seatId}: ${result.strategy.goals.map((goal) => goal.kind).join(", ")} on tick ${result.tick}` });
    } catch (error) {
      return refusal("receipt_refused", error.message);
    }
    state.events.push({ kind: "ordered", changeId: change.changeId, actorId: seatId, appliedAtTick: result.tick });
    return { receipt, detail: { strategy: result.strategy } };
  }

  async function commitLore(change, verdict) {
    if (!play) return refusal("no_game", "A lore beat changes a live game: open the session with play.");
    if (verdict.stateId !== liveStateId()) return refusal("stale", "The game moved on since this change was validated: validate it again.");
    const judged = judgeLiveLore(change);
    if (judged.verdict.errors.length > 0) return refusal("not_approved", `The change no longer passes: ${judged.verdict.errors.join("; ")}.`);
    const { passage } = judged.detail;
    const tick = play.debugView().tick;
    let receipt;
    try {
      receipt = freeReceipt({ change, verdict, appliedAtTick: tick, summary: `lore ${passage.id} on tick ${tick}` });
    } catch (error) {
      return refusal("receipt_refused", error.message);
    }
    state.lore.told.push({ passageId: passage.id, text: passage.text, about: { ...passage.about }, tick, changeId: change.changeId });
    state.events.push({ kind: "lore", changeId: change.changeId, passageId: passage.id, tick });
    return { receipt, detail: { passage: passage.id } };
  }

  function save() {
    return asPersisted(state);
  }

  /** Whether a level is committed, so an author change would add to it. */
  const hasLevel = () => state.level !== null;

  return { observe, propose, validate, commit, save, hasLevel, knowledgeLevel: state.knowledgeLevel };
}
