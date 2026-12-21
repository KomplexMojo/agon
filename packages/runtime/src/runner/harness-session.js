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
 * never from raw state. Live injection (H3) arrives on the same four verbs.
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
import { buildHarnessVerdict } from "../personas/configurator/controller.js";
import { buildHarnessReceipt } from "../personas/allocator/controller.js";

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

export function createHarnessSession({ author, runId, createdAt, from, knowledgeLevel, play } = {}) {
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
    const events = state.events;
    state.events = [];
    const budget = state.level?.budget ?? { granted: null, spent: null, remaining: null };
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

  function save() {
    return asPersisted(state);
  }

  return { observe, propose, validate, commit, save, knowledgeLevel: state.knowledgeLevel };
}
