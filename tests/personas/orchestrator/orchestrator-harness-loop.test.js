// #931: the harness agent loop is an Orchestrator FSM. It returns requests (a model completion as a
// `harness_completion` effect, or a session verb) and never performs one itself. These tests drive it
// with a scripted model and a scripted session: no provider, no engine.
import assert from "node:assert/strict";
import { test } from "vitest";

import { buildHarnessDesignPrompt, createHarnessLoop, DEFAULT_HARNESS_POLICY } from "../../../packages/runtime/src/personas/orchestrator/controller.js";
import { HARNESS_COMPLETION_EFFECT_KIND } from "../../../packages/runtime/src/contracts/harness.js";

const PARAMS = { type: "object", properties: { room: { type: "array", items: { type: "string" } }, budgetTokens: { type: "integer", minimum: 1 } } };
const TOOLS = [
  { name: "agon_create", description: "build", parameters: PARAMS, verb: "commit" },
  { name: "agon_validate", description: "check", parameters: PARAMS, verb: "validate" },
  { name: "agon_info", description: "info", parameters: { type: "object" }, verb: "info" },
  { name: "agon_observe", description: "look", parameters: { type: "object" }, verb: "observe" },
];
const PROMPT = { system: "You build levels.", user: "Make one small room." };

const call = (name, args, id) => ({ message: { content: "", toolCalls: [{ id: id || `c_${name}`, name, arguments: args }] }, usage: { totalTokens: 100 } });
const words = (content) => ({ message: { content, toolCalls: [] }, usage: { totalTokens: 10 } });

/**
 * Runs the loop. `replies` are model replies in order; `engine(change)` says whether the engine
 * accepts it. Every request the loop made is recorded.
 */
function drive({ replies, engine = () => true, policy = {}, capability = {}, tools = TOOLS, commitRefusal = null }) {
  let clock = 0;
  const loop = createHarnessLoop({ prompt: PROMPT, tools, policy, capability, now: () => clock });
  const requests = [];
  const queue = [...replies];
  let step = loop.begin();
  let n = 0;
  while (step.request) {
    const request = step.request;
    requests.push(request);
    clock += 5;
    switch (request.type) {
      case "complete": {
        const reply = queue.shift();
        if (reply === undefined) throw new Error("model asked more times than scripted");
        step = loop.fulfill(reply);
        break;
      }
      case "propose":
        n += 1;
        step = loop.fulfill({ change: { changeId: `change-${n}`, kind: "author", args: request.args } });
        break;
      case "validate": {
        const ok = engine(request.change);
        step = loop.fulfill({ verdict: { meta: { id: `v-${request.change.changeId}` }, changeId: request.change.changeId, valid: ok, errors: ok ? [] : ["room size must be small, medium or large"], ask: [] }, detail: { dry: true } });
        break;
      }
      case "commit":
        step = commitRefusal
          ? loop.fulfill({ refused: commitRefusal })
          : loop.fulfill({ receipt: { changeId: request.change.changeId, summary: "1 room, total cost 32 tokens" }, detail: { built: true } });
        break;
      case "observe":
        step = loop.fulfill({ observation: { knowledgeLevel: "designer", stateId: "s0" } });
        break;
      case "info":
        step = loop.fulfill({ text: "rooms cost 32" });
        break;
      default:
        throw new Error(`unexpected request ${request.type}`);
    }
  }
  return { result: step.result, requests, view: loop.view() };
}

test("the loop asks for a completion as an effect, with the tools and the prompt", () => {
  const loop = createHarnessLoop({ prompt: PROMPT, tools: TOOLS, now: () => 0 });
  const { request } = loop.begin();
  assert.equal(request.type, "complete");
  assert.equal(request.effect.kind, HARNESS_COMPLETION_EFFECT_KIND);
  assert.equal(request.effect.request.messages[0].role, "system");
  assert.match(request.effect.request.messages[0].content, /^You build levels\./);
  assert.deepEqual(request.effect.request.messages[1], { role: "user", content: "Make one small room." });
  assert.deepEqual(request.effect.request.tools.map((tool) => tool.name), ["agon_create", "agon_validate", "agon_info", "agon_observe"]);
  assert.equal(request.effect.request.toolChoice, "required");
});

// The counting before #940, asked for by the tests that are about it.
const CHECKED = { finalCheck: true };
const COUNTED = { finalCheck: true, invalidCommitUsesTurn: true };

test("defaults: no final check, refusals are free, two checks then a build (#940)", () => {
  assert.equal(DEFAULT_HARNESS_POLICY.maxTurns, 3);
  assert.equal(DEFAULT_HARNESS_POLICY.maxRounds, 10);
  assert.equal(DEFAULT_HARNESS_POLICY.maxTokens, 100000);
  assert.equal(DEFAULT_HARNESS_POLICY.finalCheck, false);
  assert.equal(DEFAULT_HARNESS_POLICY.maxValidateOnlyRounds, 2);
  assert.equal(DEFAULT_HARNESS_POLICY.schemaCheck, "enforce");
  assert.equal(DEFAULT_HARNESS_POLICY.invalidCommitUsesTurn, false);
});

test("happy path: validate, commit, final check DONE", () => {
  const { result, requests } = drive({
    policy: CHECKED,
    replies: [call("agon_validate", { room: ["size=small"] }), call("agon_create", { room: ["size=small"] }), words("DONE")],
  });
  assert.equal(result.stopReason, "success");
  assert.equal(result.turnsUsed, 1);
  assert.equal(result.firstSuccessTurn, 1);
  assert.equal(result.validateCalls, 1);
  assert.equal(result.rounds, 3);
  assert.equal(result.tokens, 210);
  assert.equal(result.best, 0);
  assert.equal(result.turns[0].outcome, "committed");
  assert.deepEqual(result.turns[0].detail, { built: true });
  // A commit is always validated first: commit only what a verdict approved.
  assert.deepEqual(requests.filter((r) => r.type !== "complete").map((r) => r.type),
    ["propose", "validate", "propose", "validate", "commit"]);
  // The final check round may answer in words.
  assert.equal(requests.filter((r) => r.type === "complete")[2].effect.request.toolChoice, "auto");
  assert.match(requests.filter((r) => r.type === "complete")[2].effect.request.messages.at(-1).content, /1 room, total cost 32 tokens[\s\S]*Make one small room\./);
});

test("a refused commit uses a turn and returns the engine's words; the next one builds", () => {
  let attempt = 0;
  const { result, requests } = drive({
    policy: COUNTED,
    engine: () => { attempt += 1; return attempt > 1; },
    replies: [call("agon_create", { room: ["size=huge"] }), call("agon_create", { room: ["size=small"] }), words("DONE")],
  });
  assert.equal(result.stopReason, "success");
  assert.equal(result.turnsUsed, 2);
  assert.equal(result.firstSuccessTurn, 2);
  assert.equal(result.turns[0].outcome, "refused");
  assert.deepEqual(result.turns[0].detail, { dry: true });
  const second = requests.filter((r) => r.type === "complete")[1].effect.request.messages;
  assert.equal(second.at(-1).role, "tool");
  assert.match(second.at(-1).content, /^Build failed:\nroom size must be small, medium or large/);
});

test("a refused commit is free feedback: on the record, not counted against the turn cap (#940)", () => {
  let attempt = 0;
  const { result, requests } = drive({
    policy: { maxTurns: 1 },
    engine: () => { attempt += 1; return attempt > 1; },
    replies: [call("agon_create", { room: ["size=huge"] }), call("agon_create", { room: ["size=small"] })],
  });
  assert.equal(result.stopReason, "success");
  assert.equal(result.turnsUsed, 1);
  assert.deepEqual(result.turns.map((turn) => [turn.outcome, turn.free === true]), [["refused", true], ["committed", false]]);
  // pass@1 still says whether the first call built.
  assert.equal(result.firstSuccessTurn, 2);
  const second = requests.filter((r) => r.type === "complete")[1].effect.request.messages;
  assert.match(second.at(-1).content, /^Not built \(this did not use one of your attempts\):\nroom size/);
});

test("schema-invalid commit is caught before the engine and uses a turn", () => {
  const { result, requests } = drive({
    policy: { finalCheck: false },
    replies: [call("agon_create", { budgetTokens: 0 }), call("agon_create", { room: ["size=small"] })],
  });
  assert.equal(result.schemaRejections, 1);
  assert.equal(result.turns[0].outcome, "schema_invalid");
  assert.deepEqual(result.turns[0].schemaErrors, ["budgetTokens must be >= 1 (got 0)"]);
  // The engine was never asked about the invalid call.
  assert.equal(requests.filter((r) => r.type === "validate").length, 1);
  assert.equal(result.turnsUsed, 2);
});

test("schemaCheck record: errors are recorded and the engine still decides", () => {
  const { result, requests } = drive({ policy: { schemaCheck: "record", finalCheck: false, maxTurns: 1 }, replies: [call("agon_create", { budgetTokens: 0 })] });
  assert.equal(result.schemaRejections, 0);
  assert.deepEqual(result.turns[0].schemaErrors, ["budgetTokens must be >= 1 (got 0)"]);
  assert.equal(requests.filter((r) => r.type === "commit").length, 1);
});

test("unparseable arguments use a turn without asking the session", () => {
  const { result, requests } = drive({ policy: { maxTurns: 1 }, replies: [call("agon_create", "{not json")] });
  assert.equal(result.stopReason, "turn_cap");
  assert.match(result.turns[0].schemaErrors[0], /not valid JSON/);
  assert.equal(requests.filter((r) => r.type === "propose").length, 0);
});

test("turn cap stops after maxTurns refused commits", () => {
  const { result } = drive({ policy: COUNTED, engine: () => false, replies: [1, 2, 3].map(() => call("agon_create", { room: ["x"] })) });
  assert.equal(result.stopReason, "turn_cap");
  assert.equal(result.turnsUsed, 3);
  assert.equal(result.best, null);
});

test("a capability's maxTurns lowers the turn cap", () => {
  const { result } = drive({ capability: { maxTurns: 1 }, policy: COUNTED, engine: () => false, replies: [call("agon_create", { room: ["x"] })] });
  assert.equal(result.maxTurns, 1);
  assert.equal(result.stopReason, "turn_cap");
});

test("round, token and time caps stop the loop", () => {
  const validateForever = Array.from({ length: 20 }, () => call("agon_validate", { room: ["x"] }));
  assert.equal(drive({ policy: { maxRounds: 4 }, replies: validateForever }).result.stopReason, "round_cap");
  assert.equal(drive({ policy: { maxTokens: 250 }, replies: validateForever }).result.stopReason, "token_cap");
  assert.equal(drive({ policy: { loopTimeoutMs: 30 }, replies: validateForever }).result.stopReason, "timeout");
});

test("maxValidateOnlyRounds forces a commit after that many validate-only rounds (#940)", () => {
  const { requests } = drive({
    policy: { maxValidateOnlyRounds: 2, finalCheck: false },
    replies: [call("agon_validate", { room: ["x"] }), call("agon_validate", { room: ["x"] }), call("agon_create", { room: ["x"] })],
  });
  const choices = requests.filter((r) => r.type === "complete").map((r) => r.effect.request.toolChoice);
  assert.deepEqual(choices, ["required", "required", { name: "agon_create" }]);
});

test("words instead of a tool call before any build is no_tool_call", () => {
  assert.equal(drive({ replies: [words("I think a room would be nice.")] }).result.stopReason, "no_tool_call");
});

test("an unknown tool is answered and the loop goes on", () => {
  const { result, requests } = drive({ policy: { finalCheck: false }, replies: [call("rm_rf", {}), call("agon_create", { room: ["x"] })] });
  assert.equal(result.stopReason, "success");
  const second = requests.filter((r) => r.type === "complete")[1].effect.request.messages;
  assert.match(second.at(-1).content, /^Unknown tool rm_rf\. Available: agon_create, agon_validate, agon_info, agon_observe\./);
});

test("info and observe tools are answered by the host and use no turn", () => {
  const { result, requests } = drive({
    policy: { finalCheck: false },
    replies: [call("agon_info", { topic: "costs" }), call("agon_observe", {}), call("agon_create", { room: ["x"] })],
  });
  assert.equal(result.infoCalls, 1);
  assert.equal(result.observeCalls, 1);
  assert.equal(result.turnsUsed, 1);
  const third = requests.filter((r) => r.type === "complete")[2].effect.request.messages;
  assert.match(third.at(-1).content, /"knowledgeLevel":"designer"/);
  assert.equal(third.at(-3).content, "rooms cost 32");
});

test("a transport error with a status is retried once; a dead provider is not", () => {
  const failure = (status) => ({ error: { message: "boom", status } });
  const retried = drive({ policy: { finalCheck: false }, replies: [failure(500), call("agon_create", { room: ["x"] })] });
  assert.equal(retried.result.stopReason, "success");
  assert.equal(retried.result.llmRetries, 1);
  assert.equal(retried.result.rounds, 1);
  const dead = drive({ replies: [failure(null)] });
  assert.equal(dead.result.stopReason, "llm_error");
  assert.equal(dead.result.llmError, "boom");
  const twice = drive({ replies: [failure(500), failure(500)] });
  assert.equal(twice.result.stopReason, "llm_error");
  assert.equal(twice.result.llmErrorStatus, 500);
});

test("a stale commit refusal is a refused turn, not a build", () => {
  const { result } = drive({ policy: { maxTurns: 1 }, commitRefusal: { code: "stale", message: "the level changed since the verdict" }, replies: [call("agon_create", { room: ["x"] })] });
  assert.equal(result.turns[0].outcome, "refused");
  assert.match(result.turns[0].error, /changed since the verdict/);
  assert.equal(result.best, null);
});

test("a revision after the final check replaces the build", () => {
  const { result } = drive({ policy: CHECKED, replies: [call("agon_create", { room: ["x"] }), call("agon_create", { room: ["x", "y"] })] });
  assert.equal(result.stopReason, "success");
  assert.equal(result.revisions, 1);
  assert.equal(result.best, 1);
  assert.equal(result.turns[1].revision, true);
});

test("JSON-reply fallback for a model without native tools", () => {
  const { result, requests } = drive({
    capability: { nativeTools: false },
    policy: { finalCheck: false },
    replies: [{ message: { content: '{"name":"agon_create","arguments":{"room":["x"]}}' }, usage: { totalTokens: 5 } }],
  });
  const first = requests[0].effect.request;
  assert.deepEqual(first.tools, []);
  assert.match(first.messages[0].content, /reply with one JSON object/i);
  assert.match(first.messages[0].content, /agon_create/);
  assert.equal(result.stopReason, "success");
});

test("every model round is logged with its time, tokens and tool (#940)", () => {
  const { result } = drive({ policy: { finalCheck: false }, replies: [call("agon_validate", { room: ["x"] }), call("agon_create", { room: ["x"] })] });
  assert.deepEqual(result.roundLog.map((round) => [round.n, round.tool, round.tokens]), [[1, "agon_validate", 100], [2, "agon_create", 100]]);
  assert.ok(result.roundLog.every((round) => Number.isFinite(round.ms) && round.ms >= 0));
});

test("the loop's state is serializable and requests are refused out of order", () => {
  const loop = createHarnessLoop({ prompt: PROMPT, tools: TOOLS, now: () => 0 });
  assert.throws(() => loop.fulfill({}), /begin/);
  loop.begin();
  assert.throws(() => loop.begin(), /once/);
  const view = loop.view();
  assert.equal(view.state, "awaiting_model");
  assert.deepEqual(JSON.parse(JSON.stringify(view)), view);
});

test("the design prompt says which motivation makes an actor the player's and which an AI's (#969)", () => {
  const prompt = buildHarnessDesignPrompt({ tools: [{ name: "agon_create", verb: "commit" }] });
  assert.match(prompt, /user_controlled/);
  assert.match(prompt, /ai_controlled/);
});

test("a loop needs a commit tool, and every tool a known verb", () => {
  assert.throws(() => createHarnessLoop({ prompt: PROMPT, tools: [TOOLS[1]], now: () => 0 }), /commit/);
  assert.throws(() => createHarnessLoop({ prompt: PROMPT, tools: [...TOOLS, { name: "x", verb: "delete" }], now: () => 0 }), /verb/);
  assert.throws(() => createHarnessLoop({ prompt: PROMPT, tools: TOOLS }), /now/);
});

test("a provider without forced tool choice is asked with auto, and its raw turn is kept", () => {
  const raw = [{ type: "thinking", thinking: "", signature: "sig" }, { type: "tool_use", id: "t1", name: "agon_create", input: { room: ["x"] } }];
  const { requests } = drive({
    capability: { forcedToolChoice: false },
    policy: { finalCheck: false, maxTurns: 2 },
    engine: (() => { let n = 0; return () => { n += 1; return n > 1; }; })(),
    replies: [{ ...call("agon_create", { room: ["x"] }), message: { ...call("agon_create", { room: ["x"] }).message, raw } }, call("agon_create", { room: ["x"] })],
  });
  const completes = requests.filter((r) => r.type === "complete").map((r) => r.effect.request);
  assert.deepEqual(completes.map((r) => r.toolChoice), ["auto", "auto"]);
  assert.deepEqual(completes[1].messages[2].raw, raw);
});

// #934: a tool says what kind of change it proposes (default author), and a live loop may let the
// model pass: a round that asks for no tool ends it without a build and without an error.
test("a tool's changeKind rides on the propose request", () => {
  const tools = [
    { name: "tell_lore", description: "tell", parameters: { type: "object" }, verb: "commit", changeKind: "lore" },
    { name: "check_lore", description: "check", parameters: { type: "object" }, verb: "validate", changeKind: "lore" },
  ];
  const { requests } = drive({ replies: [call("check_lore", {}), call("tell_lore", {})], tools, policy: { finalCheck: false } });
  assert.deepEqual(requests.filter((r) => r.type === "propose").map((r) => r.kind), ["lore", "lore"]);
});

test("a tool with no changeKind proposes an author change, as before", () => {
  const { requests } = drive({ replies: [call("agon_create", { room: ["size=small"] })], policy: { finalCheck: false } });
  assert.deepEqual(requests.filter((r) => r.type === "propose").map((r) => r.kind), ["author"]);
});

test("an unknown changeKind is refused when the loop is made", () => {
  assert.throws(() => createHarnessLoop({ prompt: PROMPT, now: () => 0,
    tools: [{ name: "x", description: "", parameters: { type: "object" }, verb: "commit", changeKind: "teleport" }] }), /changeKind/);
});

test("requireTool false lets a model pass: words end the round as passed, not as an error", () => {
  const { result } = drive({ replies: [words("Nothing to do this round.")], policy: { requireTool: false, finalCheck: false } });
  assert.equal(result.stopReason, "passed");
  assert.equal(result.turnsUsed, 0);
});

test("requireTool false asks for a tool by choice, not by force", () => {
  const { requests } = drive({ replies: [words("pass")], policy: { requireTool: false } });
  assert.equal(requests[0].effect.request.toolChoice, "auto");
});
