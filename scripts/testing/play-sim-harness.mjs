/**
 * #934 (H4): the harness prototypes, on the harness session (#931-#933). One driver, three modes,
 * local runs only, never a merge gate. A model (or a stand-in) is given the harness verbs at a
 * knowledge level, and the engine decides everything: validity, price, fairness.
 *
 *   director    reads the player's play signals (`director` level) and injects a warden, hazard or
 *               resource when the game stalls or runs too easy; priced from the player's grade.
 *   narrative   tells the player a lore beat (free) drawn from passages, once they have seen what it
 *               is about (`director` level); the harness never writes the words.
 *   strategist  gives a dungeon-side actor standing orders (`seat:<actor>` level): the #681
 *               dungeon-master seat, now on the session. There is no second seat driver.
 *
 * The player is the party, run by a standing order to reach the exit (a level with a
 * `user_controlled` delver), or autonomous when the level has none (the delver is then the Actor's).
 * The score is the delver's, `scoreRun` (#674), reported per run and never collapsed: token value
 * acquired, non-renewable use, per-vital time under 50% and 25% and whether it reacted, kills,
 * turns (recorded only), plus what the harness did (rounds, changes, refusals, tokens spent, beats).
 * The harness reads true state only to score; a brain never sees it.
 *
 *   node scripts/testing/play-sim-harness.mjs --level <agon create out-dir> --mode director|narrative|strategist
 *     [--provider ollama|claude|claude-code|fake] [--model id] [--grade C] [--lore passages.json] [--cadence 5]
 *     [--rounds 12] [--ticks 60] [--seed 1] [--out file.json]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPlaySession, playableActorIds, AI_MOTIVATION } from "../../packages/runtime/src/runner/play-session.js";
import { createHarnessSession } from "../../packages/runtime/src/runner/harness-session.js";
import { runHarnessAgent } from "../../packages/runtime/src/commands/harness-host.js";
import { buildHarnessLivePrompt } from "../../packages/runtime/src/personas/orchestrator/controller.js";
import { createSolverAdapter } from "../../packages/adapters-cli/src/cli/commands/shared.mjs";
import { createHarnessProvider, createInProcessAuthorHost, liveHarnessTools, LIVE_HARNESS_MODES } from "../../packages/adapters-cli/src/adapters/harness/index.js";
import { createHoldingPricer, scoreRun } from "./logic-tactic-benefit.mjs";
import { resolveModelEnv } from "./play-sim-model-env.mjs";

export const HARNESS_SIM_DEFAULTS = Object.freeze({ cadence: 5, rounds: 12, maxTicks: 60, grade: "C" });
const CREATED_AT = "2026-12-21T00:00:00.000Z";
const IMP = "count=1;id=imp;affinity=decay;motivation=stationary;affinities=decay:push:2:1";

// ── brains: the deterministic stand-ins the tests and dry runs use (no model) ─────────────────────

const label = (actor) => actor.label ?? actor.id;

/** The farthest floor cell the party's sight does not cover now, from the director's view. */
function unseenFloor(view) {
  const from = view.player?.position ?? { x: 0, y: 0 };
  let best = null;
  (view.rows ?? []).forEach((row, y) => [...row].forEach((glyph, x) => {
    if (glyph === "?" || view.sight?.[y]?.[x] === "v") return;
    const known = view.legend?.floor ?? ".";
    if (glyph !== known && glyph !== (view.legend?.fog ?? "?")) return;
    const reach = Math.max(Math.abs(x - from.x), Math.abs(y - from.y));
    if (!best || reach > best.reach) best = { x, y, reach };
  }));
  return best;
}

/**
 * Stand-ins, each `async ({ session, tick }) => { changes: [{ kind, args, result }] }`. They use only
 * the verbs, at their own knowledge level: observe, propose, validate, commit.
 */
export const FAKE_BRAINS = Object.freeze({
  /** Adds one warden out of the party's sight once the player has played `after` turns without a kill. */
  director: ({ after = 6 } = {}) => async ({ session }) => {
    const seen = session.observe();
    const signals = seen.game?.signals;
    if (!signals || signals.turns < after || signals.kills > 0) return { changes: [] };
    const at = unseenFloor(seen.game.view);
    if (!at) return { changes: [] };
    return { changes: [await tryChange(session, "inject", { op: "add", element: "warden", spec: IMP, at: { x: at.x, y: at.y }, why: "the run is easy" })] };
  },
  /** Tells the first passage on offer: the engine offers only what the player has seen. */
  narrative: () => async ({ session }) => {
    const [passage] = session.observe().lore?.available ?? [];
    return { changes: passage ? [await tryChange(session, "lore", { passage: passage.id, why: "first sight" })] : [] };
  },
  /** Orders its actor to defeat the delver when it sees one and is not already after it. */
  strategist: ({ delverRole = "delver" } = {}) => async ({ session }) => {
    const seen = session.observe().game;
    const quarry = (seen?.view?.actors ?? []).find((actor) => actor.role === delverRole);
    const own = seen?.view?.player;
    if (!quarry || !own) return { changes: [] };
    const doing = (seen.view.orders ?? []).find((entry) => entry.id === own.id)?.doing;
    if (doing?.kind === "defeat") return { changes: [] };
    return { changes: [await tryChange(session, "order", { actor: own.id, goals: [{ kind: "defeat", target: label(quarry) }], why: "it is in sight" })] };
  },
});

async function tryChange(session, kind, args) {
  const { change } = session.propose(args, { kind });
  const { verdict } = await session.validate(change);
  if (!verdict.valid) return { kind, args, outcome: "refused", errors: verdict.errors };
  const done = await session.commit(change, verdict);
  if (done.refused) return { kind, args, outcome: "refused", errors: [done.refused.message] };
  return { kind, args, outcome: "committed", price: done.receipt.price, summary: done.receipt.summary };
}

/**
 * A model as a brain: one harness agent loop per round, at most one change, free to pass. Only what
 * the session shows at its knowledge level reaches the model (the seat prompt rule).
 */
export function modelBrain({ provider, mode, policy = {} }) {
  const tools = liveHarnessTools(mode);
  return async ({ session, tick, history = [] }) => {
    const recent = history.slice(-3).flatMap((round) => round.changes ?? []).map((change) => `${change.kind}: ${change.outcome}${change.summary ? ` (${change.summary})` : ""}`);
    const request = [`Tick ${tick}.`, ...(recent.length ? ["Your latest changes (oldest first):", ...recent.map((line) => `- ${line}`)] : [])].join("\n");
    const result = await runHarnessAgent({
      provider, session, tools, request, system: buildHarnessLivePrompt({ mode, tools }),
      policy: { finalCheck: false, requireTool: false, maxTurns: 2, maxRounds: 6, invalidCommitUsesTurn: false, ...policy },
      now: () => Date.now(),
    });
    const changes = result.turns.map((turn) => ({
      kind: tools[0].changeKind, outcome: turn.outcome, ...(turn.receipt ? { price: turn.receipt.price, summary: turn.receipt.summary } : {}),
      ...(turn.error ? { errors: [turn.error] } : {}),
    }));
    return { changes, agent: { stopReason: result.stopReason, rounds: result.rounds, tokens: result.tokens, llmMs: result.llmMs, log: result.log } };
  };
}

// ── the run ────────────────────────────────────────────────────────────────────────────────────

const vitalsOf = (actor) => Object.fromEntries(Object.entries(actor?.vitals ?? {}).map(([key, record]) => [key, { ...record }]));

function stepSignature(before, after) {
  if (!before || !after) return "none";
  const dx = Math.sign(after.x - before.x);
  const dy = Math.sign(after.y - before.y);
  return dx === 0 && dy === 0 ? "stay" : `move:${dx},${dy}`;
}

/**
 * One run. `level` is `{ simConfig, initialState }`; `brain` is `async ({ session, tick, history,
 * seat }) => { changes, agent? }`; `mode` is director, narrative or strategist. `brain: null` plays
 * the level with no harness (the baseline to compare a run against).
 */
export async function runHarnessSim({ level, mode, brain, author, cadence = HARNESS_SIM_DEFAULTS.cadence, rounds = HARNESS_SIM_DEFAULTS.rounds,
  maxTicks = HARNESS_SIM_DEFAULTS.maxTicks, grade = HARNESS_SIM_DEFAULTS.grade, lore, injection, tokenValueOf, seed = 1 } = {}) {
  if (!LIVE_HARNESS_MODES.includes(mode)) throw new Error(`harness sim: mode must be one of ${LIVE_HARNESS_MODES.join(", ")}`);
  const { simConfig, initialState } = level;
  const roles = Object.fromEntries(Object.entries(initialState.presentation ?? {}).map(([id, entry]) => [id, entry.category]));
  const delverId = initialState.actors.find((actor) => roles[actor.id] === "delver")?.id;
  if (!delverId) throw new Error("harness sim: the level has no delver");
  const aiIds = initialState.actors.filter((actor) => actor.motivations?.includes(AI_MOTIVATION)).map((actor) => actor.id);
  const playerRun = initialState.actors.find((actor) => actor.id === delverId)?.motivations?.includes("user_controlled");
  if (mode === "strategist" && aiIds.length === 0) {
    // #969: say what is needed and what there is, so the level can be rebuilt right the first time.
    const has = initialState.actors.filter((actor) => actor.motivations?.length > 0).map((actor) => `${actor.id} ${actor.motivations.join("+")}`);
    throw new Error(`harness sim: the level has no actor with motivation ${AI_MOTIVATION}, the only kind a strategist can order. `
      + `Its actors have: ${has.join(", ") || "no motivations"}. Rebuild it with, for example, --warden "...;motivation=${AI_MOTIVATION}+defending".`);
  }
  const game = await createPlaySession({ simConfig, initialState, ...(mode === "strategist" ? { playerActorId: aiIds[0] } : {}), fog: true, seed });
  const authorHost = author ?? createInProcessAuthorHost({ adapter: await createSolverAdapter({}), seed });
  const open = (knowledgeLevel) => createHarnessSession({ author: authorHost, runId: `h4-${mode}`, createdAt: CREATED_AT, play: game, knowledgeLevel,
    ...(mode === "director" ? { injection: { grade, ...injection } } : {}), ...(mode === "narrative" ? { lore } : {}) });
  // Director and narrative read the player's view; the strategist has one seat per ai actor.
  const sessions = new Map();
  const sessionFor = (id) => {
    const key = mode === "strategist" ? id : "director";
    if (!sessions.has(key)) sessions.set(key, open(mode === "strategist" ? `seat:${id}` : "director"));
    return sessions.get(key);
  };

  const truth = () => game.debugView().actors;
  const delver = () => truth().find((actor) => actor.id === delverId);
  const alive = (id) => { const entry = truth().find((actor) => actor.id === id); return entry?.lifecycle === "alive" && !entry.exited; };
  const living = () => aiIds.filter(alive);
  // Who may take over the seat: a strategist only an ai actor, the other modes a player's actor first.
  const seatable = mode === "strategist" ? aiIds : [...playableActorIds(initialState), ...aiIds];
  const frames = [];
  const log = [];

  // Every tick the world runs, the delver's vitals before and after and the step it took. A brain
  // round that ran the world (an order costs a turn) is recorded as one frame per tick it ran.
  async function span(run) {
    const startTick = game.debugView().tick;
    const before = delver();
    await run();
    const after = delver();
    const ran = Math.max(0, game.debugView().tick - startTick);
    for (let i = 0; i < ran; i += 1) {
      const last = i === ran - 1;
      frames.push({ signature: last ? stepSignature(before.position, after.position) : "stay", before: vitalsOf(last ? before : after), after: vitalsOf(after) });
    }
  }
  const over = () => {
    const state = delver();
    if (state.lifecycle === "defeated") return "delver_defeated";
    if (state.exited || state.lifecycle === "exited") return "delver_exited";
    // #893: a level won in place runs no more ticks, so the loop has to end with it.
    if (game.status().endedBy === "won") return "level_won";
    if (mode === "strategist" && living().length === 0) return "harness_has_no_actors";
    return null;
  };

  if (playerRun) await span(() => game.order(game.playerActorId, { goals: [{ kind: "reach", place: "exit" }] }));
  let nextRound = 0;
  let roundsUsed = 0;
  let stalled = false;
  while (frames.length < maxTicks && !over()) {
    if (brain && roundsUsed < rounds && game.debugView().tick >= nextRound) {
      nextRound = game.debugView().tick + cadence;
      roundsUsed += 1;
      for (const id of mode === "strategist" ? living() : [null]) {
        if (over()) break;
        const session = sessionFor(id);
        const entry = { tick: game.debugView().tick, ...(id ? { actor: id } : {}) };
        try {
          let outcome;
          await span(async () => { outcome = await brain({ session, tick: entry.tick, history: log, seat: id }); });
          Object.assign(entry, outcome);
        } catch (error) {
          entry.error = String(error?.message ?? error);
        }
        log.push(entry);
      }
      continue;
    }
    // #1050: time stands still once the seated actor is gone, so the next living one takes the seat.
    // An autonomous delver is never seated: a seated actor waits for orders instead of acting.
    const next = alive(game.activeActorId()) ? undefined : seatable.find(alive);
    if (next) game.switchTo(next);
    const ran = frames.length;
    await span(() => game.advance({ ticks: 1 }));
    // Whatever the reason, a world that no longer moves ends the run rather than looping forever.
    if (frames.length === ran) { stalled = true; break; }
  }
  const stoppedBy = over() ?? (stalled ? "seat_gone" : "ticks");
  const final = { actors: truth().map((actor) => ({ ...actor, lifecycle: actor.exited ? "exited" : actor.lifecycle })) };
  const score = scoreRun({ frames, final, roles }, { tokenValueOf, delverId });

  const changes = log.flatMap((entry) => entry.changes ?? []);
  const injected = [...sessions.values()].flatMap((session) => session.save().injection?.injected ?? []);
  const harness = {
    mode,
    rounds: roundsUsed,
    changes: changes.length,
    committed: changes.filter((change) => change.outcome === "committed").length,
    refused: changes.filter((change) => change.outcome !== "committed").length,
    ...(mode === "director" ? { injectionSpent: injected.reduce((sum, entry) => sum + entry.price, 0), injected: injected.map(({ actorId, at, price, appliedAtTick }) => ({ actorId, at, price, appliedAtTick })) } : {}),
    ...(mode === "narrative" ? { beats: [...sessions.values()].flatMap((session) => session.save().lore?.told ?? []).map(({ passageId, tick }) => ({ passageId, tick })) } : {}),
    tokens: log.reduce((sum, entry) => sum + (entry.agent?.tokens ?? 0), 0),
    log,
  };
  return { mode, stoppedBy, ticks: game.debugView().tick, delverId, harness, score };
}

/** `{ simConfig, initialState }` from an `agon create` out-dir. */
export function loadLevel(dir) {
  const read = (file) => JSON.parse(readFileSync(join(dir, file), "utf8"));
  return { simConfig: read("sim-config.json"), initialState: read("initial-state.json") };
}

function parseArgs(argv) {
  const options = { ...HARNESS_SIM_DEFAULTS, seed: 1 };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--level") options.level = argv[++i];
    else if (arg === "--mode") options.mode = argv[++i];
    else if (arg === "--provider") options.provider = argv[++i];
    else if (arg === "--model") options.model = argv[++i];
    else if (arg === "--ollama-url") options.ollamaUrl = argv[++i];
    else if (arg === "--grade") options.grade = argv[++i];
    else if (arg === "--lore") options.lore = argv[++i];
    else if (arg === "--cadence") options.cadence = Number(argv[++i]);
    else if (arg === "--rounds") options.rounds = Number(argv[++i]);
    else if (arg === "--ticks") options.maxTicks = Number(argv[++i]);
    else if (arg === "--seed") options.seed = Number(argv[++i]);
    else if (arg === "--out") options.out = argv[++i];
    else if (arg === "--baseline") options.baseline = true;
    else throw new Error(`unknown argument ${arg}`);
  }
  if (!options.level) throw new Error("--level <agon create out-dir> is required");
  if (!LIVE_HARNESS_MODES.includes(options.mode)) throw new Error(`--mode must be one of ${LIVE_HARNESS_MODES.join(", ")}`);
  return options;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArgs(process.argv.slice(2));
    let brain = null;
    if (!options.baseline) {
      if (options.provider === "fake" || !options.provider) brain = FAKE_BRAINS[options.mode]();
      else {
        const { model, baseUrl } = resolveModelEnv(options);
        const provider = createHarnessProvider({ provider: options.provider, ...(model ? { model } : {}), ...(baseUrl && options.provider === "ollama" ? { baseUrl } : {}) });
        brain = modelBrain({ provider, mode: options.mode });
      }
    }
    const lore = options.lore ? { passages: JSON.parse(readFileSync(resolve(options.lore), "utf8")) } : undefined;
    const report = await runHarnessSim({ level: loadLevel(resolve(options.level)), mode: options.mode, brain, cadence: options.cadence, rounds: options.rounds,
      maxTicks: options.maxTicks, grade: options.grade, lore, seed: options.seed, tokenValueOf: await createHoldingPricer() });
    const text = JSON.stringify(report, null, 2);
    if (options.out) writeFileSync(options.out, `${text}\n`);
    console.log(text);
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
}
