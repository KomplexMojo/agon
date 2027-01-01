// #931: the harness providers map the loop's neutral request to each vendor's shape and back. No
// network: Ollama gets a fake fetch, Claude a fake SDK client.
import assert from "node:assert/strict";
import { test } from "vitest";

import {
  createClaudeHarnessProvider,
  createHarnessProvider,
  createOllamaHarnessProvider,
} from "../../packages/adapters-cli/src/adapters/harness/index.js";
import { dispatchEffect } from "../../packages/runtime/src/ports/effects.js";
import { HARNESS_COMPLETION_EFFECT_KIND, HARNESS_MISSING_PROVIDER_REASON } from "../../packages/runtime/src/contracts/harness.js";

const REQUEST = {
  messages: [
    { role: "system", content: "You build levels." },
    { role: "user", content: "One small room." },
    { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "agon_validate", arguments: "{\"room\":[\"size=small\"]}" }] },
    { role: "tool", toolCallId: "c1", content: "Valid: the engine would accept these arguments." },
  ],
  tools: [{ name: "agon_create", description: "build", parameters: { type: "object" } }],
  toolChoice: "required",
  temperature: 0.1,
  maxOutputTokens: 4096,
  contextTokens: 16384,
};

function fakeFetch(reply, calls, status = 200) {
  return async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return { ok: status === 200, status, statusText: status === 200 ? "OK" : "Server Error", json: async () => reply, text: async () => "model crashed" };
  };
}

test("Ollama: the agent-mode request body, and the reply mapped back", async () => {
  const calls = [];
  const provider = createOllamaHarnessProvider({
    model: "qwen4:35b", baseUrl: "http://box:11434",
    fetchFn: fakeFetch({ choices: [{ message: { content: "", tool_calls: [{ id: "t9", function: { name: "agon_create", arguments: "{\"room\":[\"size=small\"]}" } }] } }], usage: { total_tokens: 321 } }, calls),
  });
  const answer = await provider.complete(REQUEST);
  assert.equal(calls[0].url, "http://box:11434/v1/chat/completions");
  assert.deepEqual(calls[0].body, {
    model: "qwen4:35b", think: false, stream: false, temperature: 0.1, max_tokens: 4096, tool_choice: "required",
    options: { num_ctx: 16384 },
    tools: [{ type: "function", function: { name: "agon_create", description: "build", parameters: { type: "object" } } }],
    messages: [
      { role: "system", content: "You build levels." },
      { role: "user", content: "One small room." },
      { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "agon_validate", arguments: "{\"room\":[\"size=small\"]}" } }] },
      { role: "tool", tool_call_id: "c1", content: "Valid: the engine would accept these arguments." },
    ],
  });
  assert.deepEqual(answer, { message: { content: "", toolCalls: [{ id: "t9", name: "agon_create", arguments: "{\"room\":[\"size=small\"]}" }] }, usage: { totalTokens: 321, inputTokens: null, outputTokens: null } });
  assert.equal(provider.id, "ollama");
  assert.equal(provider.model, "qwen4:35b");
});

test("Ollama: a forced tool is named, and no tools means no tool fields", async () => {
  const calls = [];
  const provider = createOllamaHarnessProvider({ model: "m", fetchFn: fakeFetch({ choices: [{ message: { content: "{}" } }] }, calls) });
  await provider.complete({ ...REQUEST, toolChoice: { name: "agon_create" } });
  assert.deepEqual(calls[0].body.tool_choice, { type: "function", function: { name: "agon_create" } });
  await provider.complete({ ...REQUEST, tools: [], contextTokens: null });
  assert.equal("tools" in calls[1].body, false);
  assert.equal("tool_choice" in calls[1].body, false);
  assert.equal("options" in calls[1].body, false);
});

test("Ollama: an HTTP error carries its status, so the loop can retry it", async () => {
  const provider = createOllamaHarnessProvider({ model: "m", fetchFn: fakeFetch({}, [], 500) });
  await assert.rejects(provider.complete(REQUEST), (error) => error.status === 500 && /model crashed/.test(error.message));
});

function fakeClaude(reply, calls) {
  const create = async (params) => { calls.push(params); return reply; };
  return { messages: { create }, beta: { messages: { create } } };
}

test("Claude: Messages API shape, tool results in one user turn, no sampling parameters", async () => {
  const calls = [];
  const provider = createClaudeHarnessProvider({
    model: "claude-haiku-5-5",
    client: fakeClaude({ content: [{ type: "text", text: "Building." }, { type: "tool_use", id: "tu1", name: "agon_create", input: { room: ["size=small"] } }], usage: { input_tokens: 100, output_tokens: 20 }, stop_reason: "tool_use" }, calls),
  });
  const answer = await provider.complete({ ...REQUEST, toolChoice: "auto" });
  const params = calls[0];
  assert.equal(params.model, "claude-haiku-5-5");
  assert.equal(params.system, "You build levels.");
  assert.equal(params.max_tokens, 4096);
  assert.equal("temperature" in params, false);
  assert.deepEqual(params.tool_choice, { type: "auto" });
  assert.deepEqual(params.tools, [{ name: "agon_create", description: "build", input_schema: { type: "object" } }]);
  assert.deepEqual(params.messages, [
    { role: "user", content: [{ type: "text", text: "One small room." }] },
    { role: "assistant", content: [{ type: "tool_use", id: "c1", name: "agon_validate", input: { room: ["size=small"] } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: "Valid: the engine would accept these arguments." }] },
  ]);
  assert.deepEqual(params.betas, ["server-side-fallback-2026-07-01"]);
  assert.equal(params.fallbacks, "default");
  assert.deepEqual(answer.message.toolCalls, [{ id: "tu1", name: "agon_create", arguments: "{\"room\":[\"size=small\"]}" }]);
  assert.equal(answer.message.content, "Building.");
  assert.equal(answer.usage.totalTokens, 120);
});

test("Claude: an assistant turn's own blocks are replayed unchanged", async () => {
  const calls = [];
  const provider = createClaudeHarnessProvider({ client: fakeClaude({ content: [], usage: {} }, calls) });
  const raw = [{ type: "thinking", thinking: "", signature: "s" }, { type: "tool_use", id: "c1", name: "agon_validate", input: { room: ["size=small"] } }];
  const messages = REQUEST.messages.map((message) => (message.role === "assistant" ? { ...message, raw } : message));
  await provider.complete({ ...REQUEST, messages });
  assert.deepEqual(calls[0].messages[1], { role: "assistant", content: raw });
});

test("Claude refuses forced tool use, so its profile asks the loop for auto", () => {
  const provider = createClaudeHarnessProvider({ client: fakeClaude({}, []) });
  assert.equal(provider.capability.forcedToolChoice, false);
  assert.equal(provider.model, "claude-opus-5-5");
});

test("the person picks the provider; an unknown one is refused", () => {
  assert.equal(createHarnessProvider({ provider: "ollama", model: "m", fetchFn: async () => ({}) }).id, "ollama");
  assert.equal(createHarnessProvider({ provider: "claude", client: fakeClaude({}, []) }).id, "claude");
  assert.throws(() => createHarnessProvider({ provider: "parrot" }), /ollama, claude/);
});

test("the completion effect reaches the provider through the effects port, and defers without one", async () => {
  const effect = { kind: HARNESS_COMPLETION_EFFECT_KIND, request: REQUEST };
  assert.deepEqual(dispatchEffect({}, effect), { status: "deferred", reason: HARNESS_MISSING_PROVIDER_REASON });
  const dispatched = dispatchEffect({ harness: { complete: async (request) => request.toolChoice } }, effect);
  assert.equal(dispatched.status, "fulfilled");
  assert.equal(await dispatched.result, "required");
});
