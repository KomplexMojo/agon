/**
 * #935 — a failed or denied harness run, taken in as a regression scenario.
 *
 * The Orchestrator owns request intake and the loop's record, so the scenario is built here and
 * stamped `orchestrator`. It decides nothing about the engine: it records what the model said and
 * what the run did, so a replay can put the same replies through the current engine and compare.
 *
 * Pure: no IO, no clock (meta, with its createdAt, is the caller's).
 */
import { HARNESS_SCENARIO_SCHEMA, harnessScenarioId } from "../../contracts/harness.js";
import { ENGINE_VERSION } from "../../contracts/engine-version.js";
import { stampPersona, PERSONA_IDS } from "../_shared/persona-stamp.js";

const copy = (value) => JSON.parse(JSON.stringify(value));

/** The model's answers, in order, in the recorded provider's shape. Null when there is nothing to replay. */
export function repliesFromRun(result) {
  const assistant = (result?.messages || []).filter((message) => message.role === "assistant");
  let next = 0;
  const replies = [];
  for (const round of result?.roundLog || []) {
    const usage = { totalTokens: round.tokens || 0 };
    if (round.tool === null || round.tool === undefined) {
      replies.push({ message: { content: "", toolCalls: [] }, usage });
      continue;
    }
    const said = assistant[next++];
    if (!said) return null;
    replies.push({ message: { content: said.content || "", toolCalls: copy(said.toolCalls || []) }, usage });
  }
  return replies;
}

/** Why a run is worth keeping as a scenario; empty when it simply passed on the first attempt. */
export function scenarioReasons(result) {
  const reasons = [];
  if (result.stopReason !== "success") reasons.push(`stop:${result.stopReason}`);
  for (const outcome of new Set((result.turns || []).map((turn) => turn.outcome))) {
    if (outcome && outcome !== "committed") reasons.push(outcome);
  }
  if (result.firstSuccessTurn !== null && result.firstSuccessTurn > 1) reasons.push("late_success");
  return reasons;
}

/**
 * @param {object} input
 * @param {object} input.result    what `runHarnessAgent` resolved to (turns, roundLog, messages, log)
 * @param {string} input.request   what the run was asked for
 * @param {object[]} input.tools   the tools it was offered
 * @param {string|null} [input.system]  the system prompt, when the run did not use the default
 * @param {number|null} [input.authorSeed]
 * @param {object} input.meta      `{ id, runId, createdAt }`
 * @returns {{ scenario: object }|{ skipped: string }}
 */
export function buildHarnessScenario({ result, request, tools, system = null, authorSeed = null, meta } = {}) {
  if (!result || !Array.isArray(result.turns)) throw new Error("buildHarnessScenario needs the harness run's result.");
  if (result.llmError) return { skipped: "the run ended on a model error: there is no model output to replay" };
  const reasons = scenarioReasons(result);
  if (reasons.length === 0) return { skipped: "the run passed on its first attempt" };
  const replies = repliesFromRun(result);
  if (!replies || replies.length === 0) return { skipped: "the run recorded no model replies" };

  const policy = copy(result.log?.policy ?? {});
  const capability = copy(result.log?.capability ?? {});
  const body = { request, system, tools: copy(tools), policy, capability, replies, authorSeed };
  return {
    scenario: {
      schema: HARNESS_SCENARIO_SCHEMA,
      schemaVersion: 1,
      meta: stampPersona({ ...meta }, PERSONA_IDS.orchestrator),
      scenarioId: harnessScenarioId(body),
      ...body,
      reasons,
      expect: {
        stopReason: result.stopReason,
        outcomes: result.turns.map((turn) => turn.outcome),
        firstSuccessTurn: result.firstSuccessTurn,
        errors: result.turns.filter((turn) => turn.error).map((turn) => turn.error),
      },
      source: {
        engineVersion: ENGINE_VERSION,
        provider: result.log?.provider ?? null,
        model: result.log?.model ?? null,
        transport: result.log?.transport ?? null,
        policyId: result.log?.policyId ?? null,
        rounds: result.rounds,
        tokens: result.tokens,
      },
    },
  };
}
