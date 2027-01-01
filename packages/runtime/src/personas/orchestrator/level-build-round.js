/**
 * #1246 — the Orchestrator's model round for building a level from recipes (tracker #1242), as a state
 * machine that performs NO IO.
 *
 * It hosts the exchange and nothing else. The model looks recipes up (`info` tools) and commits one list
 * of choices. Every step comes back as a REQUEST the host performs (`complete` a model call through
 * `ports/effects.js`, `info` a look-up answered from the recipe catalogue, `validate` the choices against
 * the catalogue) and is fed back with `fulfill()`: the same shape as the harness loop this wraps, so the
 * loop's caps, schema checks and transport retries are used, not copied.
 *
 * What it does not do: it never reads a recipe itself (the host answers look-ups from the Configurator's
 * catalogue, so the seam is a request, not a persona call), never prices, and never asks the model to
 * repair what a build refuses. Only a refusal of the CHOICES (an unknown identity, a missing layer) goes
 * back to the model, at no cost to its turns; a level that cannot be placed or afforded is the
 * Configurator's and the Allocator's to back off from, deterministically, with no further model call.
 *
 * The round ends at the first valid commit. Every ending, valid or not, leaves a LevelBuildUsage: what
 * the attempt cost in model calls and tokens.
 */
import { LEVEL_BUILD_USAGE_SCHEMA } from "../../contracts/artifacts.ts";
import { buildHarnessChange } from "./harness-change.js";
import { createHarnessLoop } from "./harness-loop.js";
import { stampPersona, PERSONA_IDS } from "../_shared/persona-stamp.js";

/** A round's caps: a level needs a few look-ups and one commit, not a long conversation. */
export const DEFAULT_LEVEL_BUILD_POLICY = Object.freeze({
  maxTurns: 3,
  maxRounds: 14,
  maxTokens: 120000,
  maxValidateOnlyRounds: null,
  // Looking a recipe up is the round's work; a model may pass on the last word, and that is "no plan".
  temperature: 0,
});

const sumOrNull = (values) => (values.some((value) => Number.isFinite(value)) ? values.reduce((sum, value) => sum + (Number.isFinite(value) ? value : 0), 0) : null);

/**
 * The usage artifact: `tokens.input` and `tokens.output` are null when the provider gave only a total,
 * so an unknown split is never read as zero.
 */
export function buildLevelBuildUsage({ provider = {}, loop, input = null, output = null, outcome, error = null, meta } = {}) {
  return {
    schema: LEVEL_BUILD_USAGE_SCHEMA,
    schemaVersion: 1,
    meta: stampPersona({ ...meta }, PERSONA_IDS.orchestrator),
    provider: provider.id ?? null,
    model: provider.model ?? null,
    rounds: loop?.rounds ?? 0,
    infoCalls: loop?.infoCalls ?? 0,
    turns: loop?.turnsUsed ?? 0,
    tokens: { total: loop?.tokens ?? 0, input, output },
    llmMs: loop?.llmMs ?? 0,
    llmRetries: loop?.llmRetries ?? 0,
    stopReason: loop?.stopReason ?? null,
    outcome,
    error,
  };
}

/**
 * @param {object} options
 * @param {{ system: string, user: string }} options.prompt  the Director's prompt for the round
 * @param {object[]} options.tools  the Director's tools (`levelBuildTools()`)
 * @param {{ id?: string, model?: string }} [options.provider]  who answers, for the usage artifact
 * @param {object} [options.policy]  overrides of DEFAULT_LEVEL_BUILD_POLICY
 * @param {object} [options.capability]  the model's capability profile
 * @param {() => number} options.now  milliseconds; the round's only clock
 * @param {object} options.meta  `{ id, runId, createdAt }` for the artifacts the round stamps
 */
export function createLevelBuildRound({ prompt, tools, provider = {}, policy = {}, capability, now, meta } = {}) {
  if (!meta?.runId || !meta?.createdAt) throw new Error("A level-build round needs meta with a runId and createdAt.");
  const loop = createHarnessLoop({ prompt, tools, policy: { ...DEFAULT_LEVEL_BUILD_POLICY, ...policy }, capability, now });
  let input = [];
  let output = [];
  let chosen = null;
  let pendingChange = null;
  let finished = null;
  let began = false;

  function settle(step) {
    if (step.request && step.request.type === "propose") {
      // Request intake is this persona's own: the model's arguments become an auditable change, no IO.
      const change = buildHarnessChange({ kind: step.request.kind, args: step.request.args, basisStateId: "level-build", meta: { ...meta, id: `${meta.id ?? meta.runId}-change-${(pendingChange ? 2 : 1)}` } });
      pendingChange = change;
      return settle(loop.fulfill({ change }));
    }
    if (step.request && step.request.type === "validate") return { request: { type: "validate", args: step.request.change.args }, done: false };
    if (step.request && step.request.type === "commit") {
      chosen = step.request.change.args;
      return settle(loop.fulfill({ receipt: { summary: `${(chosen.choices ?? []).length} recipe choices` } }));
    }
    if (step.request) return { request: step.request, done: false };
    const result = step.result;
    const ok = chosen !== null && result.firstSuccessTurn !== null;
    const error = ok ? null : (result.llmError || (result.stopReason === "turn_cap" ? "the model's choices were refused until its turns ran out"
      : result.stopReason === "no_tool_call" ? "the model made no choice" : `the round stopped: ${result.stopReason}`));
    finished = {
      done: true,
      request: null,
      args: ok ? chosen : null,
      usage: buildLevelBuildUsage({ provider, loop: result, input: sumOrNull(input), output: sumOrNull(output), outcome: ok ? "chosen" : "no_plan", error, meta }),
      // The conversation a host may keep to replay the round with a recorded provider.
      loop: result,
    };
    return finished;
  }

  return {
    policy: loop.policy,
    capability: loop.capability,
    begin() {
      if (began) throw new Error("A level-build round begins once.");
      began = true;
      return settle(loop.begin());
    },
    /**
     * Answers to the request outstanding: `complete` → the provider's reply (or `{ error }`), `info` →
     * `{ text }`, `validate` → `{ valid, errors }`.
     */
    fulfill(answer, requestType) {
      if (finished) throw new Error("The level-build round has completed.");
      if (requestType === "complete") {
        input.push(answer?.usage?.inputTokens);
        output.push(answer?.usage?.outputTokens);
        return settle(loop.fulfill(answer));
      }
      if (requestType === "validate") {
        return settle(loop.fulfill({ verdict: { valid: answer?.valid === true, errors: answer?.errors ?? [], changeId: pendingChange?.changeId }, detail: answer?.detail }));
      }
      return settle(loop.fulfill(answer));
    },
  };
}
