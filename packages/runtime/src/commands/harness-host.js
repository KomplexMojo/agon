/**
 * #931 — the host that runs the harness agent loop: it performs what the Orchestrator's loop asks.
 *
 * The loop (`personas/orchestrator/harness-loop.js`) returns requests and never performs one. This
 * glue performs them and decides nothing:
 *
 *     loop ─▶ complete ─▶ dispatchEffect ─▶ provider.complete (adapter IO) ─▶ fulfill
 *          ─▶ propose / validate / commit / observe ─▶ harness session ─────▶ fulfill
 *          ─▶ info ─▶ the caller's info(tool, args) ───────────────────────▶ fulfill
 *
 * The model call goes through `ports/effects.js`, so the provider adapter stays the only place model
 * IO happens and a missing provider is reported, never laundered into a bad answer.
 *
 * A provider is `{ id, model, capability?, complete(request) }`: `complete` takes the loop's
 * request (messages, tools, toolChoice, temperature, maxOutputTokens, contextTokens) and resolves to
 * `{ message: { content, toolCalls: [{ id, name, arguments }], raw? }, usage: { totalTokens } }`, or
 * throws an error carrying `status` when the server answered with one.
 */
import { dispatchEffect } from "../ports/effects.js";
import { contentIdOf } from "../contracts/content-id.js";
import { buildHarnessDesignPrompt, createHarnessLoop } from "../personas/orchestrator/controller.js";

/** One model call through `ports/effects.js`: the provider's answer, or `{ error }`. Shared by every host that runs a model round (#1246). */
export async function complete(provider, effect) {
  const dispatched = dispatchEffect({ harness: provider }, effect);
  if (dispatched.status !== "fulfilled") {
    return { error: { message: `No model was called: ${dispatched.reason}.`, status: null } };
  }
  try {
    return await dispatched.result;
  } catch (error) {
    return { error: { message: error?.message || String(error), status: error?.status ?? error?.statusCode ?? null } };
  }
}

/**
 * Run one harness agent to completion.
 * @param {object} options
 * @param {object} options.provider  the model (an adapter); its id, model and capability are logged
 * @param {object} options.session   a harness session (runner/harness-session.js)
 * @param {object[]} options.tools   `{ name, description, parameters, verb }`
 * @param {string} options.request   what the person asked for
 * @param {string} [options.system]  the system prompt; default: the Orchestrator's design prompt
 * @param {object} [options.policy]  loop policy overrides
 * @param {() => number} options.now milliseconds, injected
 * @param {(tool: string, args: object) => string} [options.info] answers `info` tools
 */
export async function runHarnessAgent({ provider, session, tools, request, system, policy = {}, capability, now, info } = {}) {
  if (!provider || typeof provider.complete !== "function") throw new Error("runHarnessAgent needs a provider with complete().");
  if (!session) throw new Error("runHarnessAgent needs a harness session.");
  const profile = capability ?? provider.capability ?? {};
  const loop = createHarnessLoop({
    prompt: { system: system ?? buildHarnessDesignPrompt({ tools, maxTurns: policy.maxTurns ?? 3, addsToLevel: session.hasLevel?.() === true }), user: request },
    tools,
    policy,
    capability: profile,
    now,
  });

  // #953: a second build in one run is the model correcting its own first one (the final check), so
  // it takes that build's place on whatever level the run started from.
  let built;
  let step = loop.begin();
  while (step.request) {
    const pending = step.request;
    switch (pending.type) {
      case "complete":
        step = loop.fulfill(await complete(provider, pending.effect));
        break;
      case "propose":
        step = loop.fulfill(session.propose(pending.args, { kind: pending.kind, ...(pending.kind === "author" && built ? { replaces: built } : {}) }));
        break;
      case "validate":
        step = loop.fulfill(await session.validate(pending.change));
        break;
      case "commit": {
        const outcome = await session.commit(pending.change, pending.verdict);
        if (outcome.receipt && pending.change.kind === "author") built = pending.change.changeId;
        step = loop.fulfill(outcome);
        break;
      }
      case "observe":
        step = loop.fulfill({ observation: session.observe() });
        break;
      case "info":
        step = loop.fulfill({ text: info ? await info(pending.tool, pending.args) : "No information is available for this tool." });
        break;
      default:
        throw new Error(`Unknown harness loop request ${pending.type}.`);
    }
  }

  const { policy: resolvedPolicy, capability: resolvedCapability } = loop;
  return {
    ...step.result,
    // Who answered, under which rules: a run is attributable and comparable only with its own kind.
    log: {
      provider: provider.id ?? null,
      model: provider.model ?? null,
      transport: provider.transport ?? null,
      // #932: what the harness could see, chosen when its session opened.
      knowledgeLevel: session.knowledgeLevel ?? null,
      capability: resolvedCapability,
      policy: resolvedPolicy,
      policyId: contentIdOf({ policy: resolvedPolicy, tools, system: system ?? null }),
    },
  };
}
