/**
 * #931 — the harness agent loop, as an Orchestrator state machine that performs NO IO.
 *
 * Moved from agon-ops' content-gen agent mode (PR 18) so the benchmark and a game run the same
 * loop. The loop gives a model a set of tools, each bound to a session VERB, and the engine's own
 * answers. It never calls the model and never calls the engine: each step hands back a REQUEST and
 * stops, the host performs it (a model call through `ports/effects.js`, a verb on the harness
 * session) and feeds the answer back with `fulfill()`. The same shape as the LLM round (CR.4).
 *
 *     begin ─▶ awaiting_model ─▶ awaiting_propose ─▶ awaiting_validate ─▶ awaiting_commit
 *                 ▲    │                 (commit and validate tools)              │
 *                 │    └──▶ awaiting_info / awaiting_observe                      │
 *                 └──────────────────────────────────────────────────────────────┘
 *                                       ─▶ completed
 *
 * The rules:
 *   - A commit tool call is one TURN. Turns are capped, except that one the engine's dry run refuses
 *     is feedback that uses none of the cap (#940): it stays on the record marked `free`, so
 *     `firstSuccessTurn` (pass@k) still says whether the first call built.
 *   - Every call is checked against its tool's schema BEFORE the engine is spent on it (policy
 *     `schemaCheck`: enforce, record, off). An invalid commit call is a model error and uses a turn.
 *   - Commit only what a verdict approved: a commit tool call is validated first, then committed.
 *   - A build ends the loop. With `finalCheck` on, the model first gets one look at what was built
 *     beside what was asked, and may answer in words.
 *   - Caps stop one loop from consuming a run: turns, model rounds, tokens, wall-clock time.
 *   - A transport error with a status is a bad sample worth one more roll; no response at all is
 *     the provider being down and is not retried.
 *
 * After `maxValidateOnlyRounds` validate-only rounds in a row the next round must commit, where the
 * provider can be forced. Every model round is logged with its time, tokens and tool (#940).
 *
 * States gate real behaviour: `fulfill()` before `begin()` throws, `begin()` twice throws, and an
 * answer of the wrong kind for the request outstanding throws. Context is plain data; the injected
 * `now` (milliseconds) is the only clock.
 */
import { HARNESS_CHANGE_KINDS, HARNESS_COMPLETION_EFFECT_KIND, HARNESS_TOOL_VERBS, resolveCapabilityProfile } from "../../contracts/harness.js";
import { formatToolArgumentErrors, validateToolArguments } from "../../contracts/tool-arguments.js";

export const HarnessLoopStates = Object.freeze({
  IDLE: "idle",
  AWAITING_MODEL: "awaiting_model",
  AWAITING_PROPOSE: "awaiting_propose",
  AWAITING_VALIDATE: "awaiting_validate",
  AWAITING_COMMIT: "awaiting_commit",
  AWAITING_INFO: "awaiting_info",
  AWAITING_OBSERVE: "awaiting_observe",
  COMPLETED: "completed",
});

const S = HarnessLoopStates;

const FINAL_CHECK_TEMPLATE = "Build succeeded. What was built: {built}.\n\nThe request was:\n{request}\n\n"
  + "Compare the two. If the build matches the request, reply with the single word DONE. "
  + "If something is missing or wrong, call {commitTool} again with corrected arguments.";

export const DEFAULT_HARNESS_POLICY = Object.freeze({
  // Commit tool calls allowed, schema-rejected ones included.
  maxTurns: 3,
  // Model calls in total, validate, info and observe calls included.
  maxRounds: 10,
  // Sum of the providers' total tokens over the loop (each round re-reads the whole prompt).
  maxTokens: 100000,
  // Wall-clock limit for the loop; checked before each model call.
  loopTimeoutMs: 1200000,
  // Off since #940: it changed no result in 33 of 34 measured attempts and costs a round.
  finalCheck: false,
  finalCheckTemplate: FINAL_CHECK_TEMPLATE,
  // enforce: an invalid call never reaches the engine. record: noted, the engine decides. off.
  schemaCheck: "enforce",
  // false (#940): a commit the engine refuses is feedback and uses no turn. true restores the old count.
  invalidCommitUsesTurn: false,
  // #940: after that many validate-only rounds in a row, the next round must commit. null: no cap.
  maxValidateOnlyRounds: 2,
  // Retries of a model call that failed with a transport status.
  transportRetries: 1,
  // false (#934): a live round may pass: the model is asked for a tool by choice, not by force, and
  // an answer in words is a round that did nothing ("passed"), not an error.
  requireTool: true,
  temperature: 0.1,
  maxOutputTokens: 8192,
});

const POSITIVE_KEYS = ["maxTurns", "maxRounds", "maxTokens", "loopTimeoutMs", "maxOutputTokens"];

export function resolveHarnessPolicy(overrides = {}) {
  const policy = { ...DEFAULT_HARNESS_POLICY };
  for (const key of Object.keys(DEFAULT_HARNESS_POLICY)) {
    if (overrides?.[key] !== undefined) policy[key] = overrides[key];
  }
  for (const key of POSITIVE_KEYS) {
    if (!Number.isInteger(policy[key]) || policy[key] < 1) throw new Error(`harness policy ${key} must be a positive integer`);
  }
  if (!["enforce", "record", "off"].includes(policy.schemaCheck)) throw new Error("harness policy schemaCheck must be enforce, record or off");
  if (policy.maxValidateOnlyRounds !== null && (!Number.isInteger(policy.maxValidateOnlyRounds) || policy.maxValidateOnlyRounds < 1)) {
    throw new Error("harness policy maxValidateOnlyRounds must be a positive integer or null");
  }
  if (!Number.isInteger(policy.transportRetries) || policy.transportRetries < 0) throw new Error("harness policy transportRetries must be 0 or more");
  for (const key of ["finalCheck", "invalidCommitUsesTurn", "requireTool"]) {
    if (typeof policy[key] !== "boolean") throw new Error(`harness policy ${key} must be a boolean`);
  }
  return policy;
}

function checkTools(tools) {
  if (!Array.isArray(tools) || tools.length === 0) throw new Error("A harness loop needs tools.");
  const names = new Set();
  for (const tool of tools) {
    if (!tool?.name || typeof tool.name !== "string") throw new Error("Every harness tool needs a name.");
    if (!HARNESS_TOOL_VERBS.includes(tool.verb)) throw new Error(`Harness tool ${tool.name} has no known verb (${HARNESS_TOOL_VERBS.join(", ")}).`);
    if (names.has(tool.name)) throw new Error(`Harness tool ${tool.name} is listed twice.`);
    names.add(tool.name);
    if (tool.changeKind !== undefined && !HARNESS_CHANGE_KINDS.includes(tool.changeKind)) {
      throw new Error(`Harness tool ${tool.name} has no known changeKind (${HARNESS_CHANGE_KINDS.join(", ")}).`);
    }
  }
  const commits = tools.filter((tool) => tool.verb === "commit");
  if (commits.length !== 1) throw new Error("A harness loop needs exactly one commit tool.");
  return tools.map((tool) => ({ name: tool.name, description: tool.description || "", parameters: tool.parameters || { type: "object" }, verb: tool.verb, changeKind: tool.changeKind || "author" }));
}

// Without native tool calls the tools are described in the prompt and the reply is one JSON object.
function jsonFallbackAddendum(tools) {
  const lines = tools.map((tool) => `- ${tool.name}: ${tool.description} Arguments (JSON Schema): ${JSON.stringify(tool.parameters)}`);
  return "\n\nYou can use these tools:\n" + lines.join("\n")
    + '\n\nTo use a tool, reply with one JSON object and nothing else: {"name": "<tool>", "arguments": {...}}.';
}

// First tool call of a reply: the structured field, or JSON in the content (the fallback some
// models use even with native tools). `{ id, name, rawArguments }` or null.
function firstToolCall(message, round) {
  const call = message?.toolCalls?.[0];
  if (call?.name) return { id: call.id || `call_${round}`, name: call.name, rawArguments: call.arguments };
  const content = (message?.content || "").trim();
  if (content.startsWith("{")) {
    try {
      const parsed = JSON.parse(content);
      if (parsed?.name && parsed?.arguments) return { id: `call_${round}`, name: parsed.name, rawArguments: parsed.arguments };
    } catch { /* not a tool call */ }
  }
  return null;
}

function parseArguments(raw) {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return { args: raw };
  try {
    const args = JSON.parse(raw);
    if (args && typeof args === "object" && !Array.isArray(args)) return { args };
    return { error: "arguments must be a JSON object" };
  } catch (error) {
    return { error: `arguments were not valid JSON (${error.message})` };
  }
}

const bullet = (lines) => lines.map((line) => `- ${line}`).join("\n");

/**
 * @param {object} options
 * @param {{ system: string, user: string }} options.prompt
 * @param {object[]} options.tools  `{ name, description, parameters, verb }`, verb one of HARNESS_TOOL_VERBS
 * @param {object} [options.policy] overrides of DEFAULT_HARNESS_POLICY
 * @param {object} [options.capability] the model's capability profile (contracts/harness.js)
 * @param {() => number} options.now  milliseconds; the loop's only clock
 */
export function createHarnessLoop({ prompt, tools, policy: overrides = {}, capability: capabilityInput = {}, now } = {}) {
  if (typeof now !== "function") throw new Error("A harness loop needs an injected now() clock.");
  if (!prompt || typeof prompt.system !== "string" || typeof prompt.user !== "string") {
    throw new Error("A harness loop needs prompt.system and prompt.user.");
  }
  const toolList = checkTools(tools);
  const capability = resolveCapabilityProfile(capabilityInput);
  const policy = resolveHarnessPolicy(overrides);
  const maxTurns = capability.maxTurns === null ? policy.maxTurns : Math.min(policy.maxTurns, capability.maxTurns);
  const commitTool = toolList.find((tool) => tool.verb === "commit");
  const toolByName = new Map(toolList.map((tool) => [tool.name, tool]));

  const system = prompt.system + (capability.nativeTools ? "" : jsonFallbackAddendum(toolList));
  const ctx = {
    state: S.IDLE,
    messages: [{ role: "system", content: system }, { role: "user", content: prompt.user }],
    startedAt: null,
    roundStartedAt: null,
    attempt: 0,
    rounds: 0,
    tokens: 0,
    llmMs: 0,
    llmRetries: 0,
    llmError: null,
    llmErrorStatus: null,
    validateCalls: 0,
    infoCalls: 0,
    observeCalls: 0,
    schemaRejections: 0,
    validateOnlyStreak: 0,
    turns: [],
    best: null,
    finalChecking: false,
    finalChecked: false,
    stopReason: null,
    roundLog: [],
    // The tool call being worked on: { id, name, verb, args, change, schemaErrors, turnIndex }.
    pending: null,
  };

  const commitTurns = () => ctx.turns.filter((turn) => !turn.revision && !turn.free).length;

  function stop(reason) {
    ctx.stopReason = reason;
    ctx.state = S.COMPLETED;
    ctx.pending = null;
    return { request: null, done: true, result: summarize() };
  }

  function summarize() {
    const used = ctx.turns.filter((turn) => !turn.revision);
    const succeededAt = used.findIndex((turn) => turn.outcome === "committed");
    return {
      stopReason: ctx.stopReason,
      maxTurns,
      turnsUsed: commitTurns(),
      revisions: ctx.turns.length - used.length,
      firstSuccessTurn: succeededAt === -1 ? null : succeededAt + 1,
      best: ctx.best,
      rounds: ctx.rounds,
      tokens: ctx.tokens,
      llmMs: ctx.llmMs,
      llmRetries: ctx.llmRetries,
      llmError: ctx.llmError,
      llmErrorStatus: ctx.llmErrorStatus,
      validateCalls: ctx.validateCalls,
      infoCalls: ctx.infoCalls,
      observeCalls: ctx.observeCalls,
      schemaRejections: ctx.schemaRejections,
      turns: ctx.turns,
      roundLog: ctx.roundLog,
      messages: ctx.messages,
    };
  }

  function toolChoice() {
    // A provider that refuses forced tool use gets "auto"; the prompt still asks for a tool call.
    if (ctx.finalChecking || !capability.forcedToolChoice || !policy.requireTool) return "auto";
    if (policy.maxValidateOnlyRounds !== null && ctx.validateOnlyStreak >= policy.maxValidateOnlyRounds) return { name: commitTool.name };
    return "required";
  }

  function requestModel() {
    if (ctx.rounds >= policy.maxRounds) return stop("round_cap");
    if (ctx.tokens >= policy.maxTokens) return stop("token_cap");
    if (now() - ctx.startedAt >= policy.loopTimeoutMs) return stop("timeout");
    ctx.state = S.AWAITING_MODEL;
    ctx.pending = null;
    ctx.roundStartedAt = now();
    return completionRequest();
  }

  // The same request again on a transport retry: the round, and its timing, continue.
  function completionRequest() {
    return {
      request: {
        type: "complete",
        effect: {
          kind: HARNESS_COMPLETION_EFFECT_KIND,
          request: {
            messages: ctx.messages.map((message) => ({ ...message })),
            tools: capability.nativeTools ? toolList.map(({ name, description, parameters }) => ({ name, description, parameters })) : [],
            toolChoice: toolChoice(),
            temperature: policy.temperature,
            maxOutputTokens: policy.maxOutputTokens,
            contextTokens: capability.contextTokens,
          },
        },
      },
      done: false,
    };
  }

  const reply = (content) => ctx.messages.push({ role: "tool", toolCallId: ctx.pending.id, content });

  function pushTurn(fields) {
    const turn = {
      n: ctx.turns.length + 1,
      revision: ctx.finalChecked,
      outcome: null,
      toolArgs: ctx.pending?.args ?? null,
      changeId: null,
      verdict: null,
      receipt: null,
      schemaErrors: null,
      error: null,
      detail: null,
      ...fields,
    };
    ctx.turns.push(turn);
    return turn;
  }

  // After a commit turn that built nothing: stop, or ask the model again.
  function afterFailedTurn() {
    if (ctx.finalChecked) return stop(ctx.best === null ? "turn_cap" : "success");
    if (commitTurns() >= maxTurns) return stop("turn_cap");
    return requestModel();
  }

  function onModel(answer) {
    if (answer?.error) {
      const status = answer.error.status ?? null;
      if (status !== null && ctx.attempt < policy.transportRetries) {
        ctx.attempt += 1;
        ctx.llmRetries += 1;
        return completionRequest();
      }
      ctx.llmMs += now() - ctx.roundStartedAt;
      ctx.rounds += 1;
      ctx.attempt = 0;
      ctx.llmError = answer.error.message || "model call failed";
      ctx.llmErrorStatus = status;
      return stop("llm_error");
    }
    const ms = now() - ctx.roundStartedAt;
    const tokens = answer?.usage?.totalTokens || 0;
    ctx.llmMs += ms;
    ctx.tokens += tokens;
    ctx.rounds += 1;
    ctx.attempt = 0;
    const message = answer?.message || {};
    const call = firstToolCall(message, ctx.rounds);
    ctx.roundLog.push({ n: ctx.rounds, ms, tokens, tool: call?.name ?? null });

    if (!call) {
      // Words instead of a tool call. Only the final check may do that (DONE).
      return stop(ctx.finalChecking || ctx.best !== null ? "success" : policy.requireTool ? "no_tool_call" : "passed");
    }
    const rawArguments = typeof call.rawArguments === "string" ? call.rawArguments : JSON.stringify(call.rawArguments ?? {});
    // `raw` is the provider's own form of the turn (a provider that must replay it verbatim, for
    // example with its reasoning blocks, sets it); other providers ignore it.
    ctx.messages.push({
      role: "assistant",
      content: message.content || "",
      toolCalls: [{ id: call.id, name: call.name, arguments: rawArguments }],
      ...(message.raw === undefined ? {} : { raw: message.raw }),
    });
    const tool = toolByName.get(call.name);
    ctx.pending = { id: call.id, name: call.name, verb: tool?.verb ?? null, kind: tool?.changeKind ?? "author", args: null, change: null, schemaErrors: null };

    if (!tool) {
      reply(`Unknown tool ${call.name}. Available: ${toolList.map((entry) => entry.name).join(", ")}.`);
      return requestModel();
    }
    const parsed = parseArguments(call.rawArguments);

    if (tool.verb === "info") {
      ctx.infoCalls += 1;
      ctx.state = S.AWAITING_INFO;
      return { request: { type: "info", tool: tool.name, args: parsed.args ?? {} }, done: false };
    }
    if (tool.verb === "observe") {
      ctx.observeCalls += 1;
      ctx.state = S.AWAITING_OBSERVE;
      return { request: { type: "observe" }, done: false };
    }
    if (tool.verb === "validate") {
      ctx.validateCalls += 1;
      ctx.validateOnlyStreak += 1;
      if (parsed.error) { reply(`Invalid: ${parsed.error}`); return requestModel(); }
      ctx.pending.args = parsed.args;
      ctx.state = S.AWAITING_PROPOSE;
      return { request: { type: "propose", tool: tool.name, kind: tool.changeKind, args: parsed.args }, done: false };
    }

    // The commit tool.
    ctx.validateOnlyStreak = 0;
    if (ctx.finalChecked && commitTurns() >= maxTurns) return stop("success");
    if (parsed.error) {
      ctx.schemaRejections += 1;
      pushTurn({ outcome: "schema_invalid", schemaErrors: [parsed.error], toolArgs: null });
      reply(`Not built: ${parsed.error}`);
      return afterFailedTurn();
    }
    ctx.pending.args = parsed.args;
    ctx.state = S.AWAITING_PROPOSE;
    return { request: { type: "propose", tool: tool.name, kind: tool.changeKind, args: parsed.args }, done: false };
  }

  function onProposed(answer) {
    const change = answer?.change;
    if (!change?.changeId) throw new Error("A propose answer must carry the change.");
    ctx.pending.change = change;
    const tool = toolByName.get(ctx.pending.name);
    const schemaErrors = policy.schemaCheck === "off" ? [] : formatToolArgumentErrors(validateToolArguments(tool.parameters, change.args));
    ctx.pending.schemaErrors = schemaErrors.length > 0 ? schemaErrors : null;
    if (schemaErrors.length > 0 && policy.schemaCheck === "enforce") {
      if (tool.verb === "validate") {
        reply(`Invalid (schema errors):\n${bullet(schemaErrors)}`);
        return requestModel();
      }
      // A model error caught before the engine: no engine call, but the attempt is used.
      ctx.schemaRejections += 1;
      pushTurn({ outcome: "schema_invalid", schemaErrors, changeId: change.changeId });
      reply(`Not built (schema errors):\n${bullet(schemaErrors)}`);
      return afterFailedTurn();
    }
    ctx.state = S.AWAITING_VALIDATE;
    return { request: { type: "validate", change }, done: false };
  }

  function onValidated(answer) {
    const verdict = answer?.verdict;
    if (!verdict || typeof verdict.valid !== "boolean") throw new Error("A validate answer must carry the verdict.");
    const tool = toolByName.get(ctx.pending.name);
    const errors = verdict.errors?.length ? verdict.errors : ["refused"];
    if (tool.verb === "validate") {
      reply(verdict.valid
        ? "Valid: the engine would accept these arguments."
        : `Invalid (engine errors):\n${bullet(errors)}`);
      return requestModel();
    }
    if (!verdict.valid) {
      const free = !policy.invalidCommitUsesTurn;
      pushTurn({ outcome: "refused", changeId: ctx.pending.change.changeId, verdict, schemaErrors: ctx.pending.schemaErrors, error: errors.join("\n"), detail: answer.detail ?? null, ...(free ? { free } : {}) });
      reply(`${free ? "Not built (this did not use one of your attempts)" : "Build failed"}:\n${errors.join("\n")}`);
      return afterFailedTurn();
    }
    ctx.pending.verdict = verdict;
    ctx.state = S.AWAITING_COMMIT;
    return { request: { type: "commit", change: ctx.pending.change, verdict }, done: false };
  }

  function onCommitted(answer) {
    const { change, verdict, schemaErrors } = ctx.pending;
    if (answer?.refused || !answer?.receipt) {
      const message = answer?.refused?.message || "the commit was refused";
      pushTurn({ outcome: "refused", changeId: change.changeId, verdict, schemaErrors, error: message, detail: answer?.detail ?? null });
      reply(`Build failed:\n${message}`);
      return afterFailedTurn();
    }
    const turn = pushTurn({ outcome: "committed", changeId: change.changeId, verdict, receipt: answer.receipt, schemaErrors, detail: answer.detail ?? null });
    const wasRevision = ctx.finalChecked;
    ctx.best = turn.n - 1;
    if (wasRevision || !policy.finalCheck) return stop("success");
    ctx.finalChecked = true;
    ctx.finalChecking = true;
    reply(policy.finalCheckTemplate
      .replace("{built}", answer.receipt.summary || "nothing recorded")
      .replace("{request}", prompt.user)
      .replace("{commitTool}", commitTool.name));
    return requestModel();
  }

  function begin() {
    if (ctx.state !== S.IDLE) throw new Error("A harness loop begins once.");
    ctx.startedAt = now();
    return requestModel();
  }

  function fulfill(answer) {
    switch (ctx.state) {
      case S.IDLE: throw new Error("fulfill() before begin().");
      case S.COMPLETED: throw new Error("The harness loop has completed.");
      case S.AWAITING_MODEL: return onModel(answer);
      case S.AWAITING_PROPOSE: return onProposed(answer);
      case S.AWAITING_VALIDATE: return onValidated(answer);
      case S.AWAITING_COMMIT: return onCommitted(answer);
      case S.AWAITING_INFO:
        reply(String(answer?.text ?? ""));
        return requestModel();
      case S.AWAITING_OBSERVE:
        reply(JSON.stringify(answer?.observation ?? {}));
        return requestModel();
      default:
        throw new Error(`Unknown harness loop state ${ctx.state}.`);
    }
  }

  function view() {
    return JSON.parse(JSON.stringify({ state: ctx.state, policy, capability, maxTurns, context: ctx }));
  }

  return { begin, fulfill, view, policy, capability };
}
