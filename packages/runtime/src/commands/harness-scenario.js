/**
 * #935 — export a harness run as a regression scenario, and replay one. Glue: it sequences the
 * harness host and decides nothing. The scenario itself is the Orchestrator's artifact
 * (`personas/orchestrator/harness-scenario.js`); validity and prices still come from the personas
 * the replayed session runs through.
 *
 * A replay calls no model: the recorded replies go through the CURRENT engine, so the verdict is
 * about the engine, not the model. When the engine now asks for a reply the recording does not have
 * (a fixed build earns a final check), the answer is the words "DONE", and the report says so.
 */
import { buildHarnessScenario } from "../personas/orchestrator/controller.js";
import { validateHarnessScenario } from "../contracts/harness.js";
import { runHarnessAgent } from "./harness-host.js";

/**
 * Turn a finished run into a scenario, or say why it is not one.
 * @returns {{ scenario: object }|{ skipped: string }}
 */
export function exportHarnessScenario({ result, request, tools, system = null, authorSeed = null, runId, createdAt } = {}) {
  if (!runId || !createdAt) throw new Error("exportHarnessScenario needs runId and createdAt (injected, never read from a clock).");
  return buildHarnessScenario({ result, request, tools, system, authorSeed, meta: { id: `${runId}-scenario`, runId, createdAt } });
}

function replayProvider(scenario) {
  const queue = scenario.replies.map((reply) => JSON.parse(JSON.stringify(reply)));
  const state = { exhausted: false };
  return {
    state,
    provider: {
      id: "recorded",
      transport: "scenario",
      model: scenario.source?.model ?? "recorded",
      capability: scenario.capability,
      async complete() {
        if (queue.length > 0) return queue.shift();
        state.exhausted = true;
        return { message: { content: "DONE", toolCalls: [] }, usage: { totalTokens: 0 } };
      },
    },
  };
}

/** How a replay compares with what the run originally did. */
export function compareReplay(expect, result) {
  const outcomes = result.turns.map((turn) => turn.outcome);
  const same = result.stopReason === expect.stopReason
    && outcomes.length === expect.outcomes.length
    && outcomes.every((outcome, index) => outcome === expect.outcomes[index]);
  if (same) return "reproduced";
  const passes = result.firstSuccessTurn !== null;
  const passedBefore = expect.firstSuccessTurn !== null;
  if (passes && (!passedBefore || result.firstSuccessTurn < expect.firstSuccessTurn)) return "fixed";
  return "diverged";
}

/**
 * Replay a scenario through a harness session (its author host is the caller's choice).
 * `status`: reproduced (the same failure, so it is still open), fixed (the engine now does better),
 * diverged (something else changed, so look).
 */
export async function replayHarnessScenario({ scenario, session, tools, now } = {}) {
  const check = validateHarnessScenario(scenario);
  if (!check.ok) throw new Error(`Not a valid harness scenario: ${check.errors.join("; ")}`);
  const { provider, state } = replayProvider(scenario);
  const result = await runHarnessAgent({
    provider,
    session,
    tools: tools ?? scenario.tools,
    request: scenario.request,
    ...(scenario.system === null ? {} : { system: scenario.system }),
    policy: scenario.policy,
    capability: scenario.capability,
    now: now ?? (() => 0),
  });
  return {
    scenarioId: scenario.scenarioId,
    status: compareReplay(scenario.expect, result),
    expected: scenario.expect,
    actual: {
      stopReason: result.stopReason,
      outcomes: result.turns.map((turn) => turn.outcome),
      firstSuccessTurn: result.firstSuccessTurn,
      errors: result.turns.filter((turn) => turn.error).map((turn) => turn.error),
    },
    repliesExhausted: state.exhausted,
    source: scenario.source,
    engineVersion: scenario.source.engineVersion,
    result,
  };
}
