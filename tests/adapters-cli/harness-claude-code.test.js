/**
 * #940 — the Claude Code CLI provider: how history and tools are flattened into one headless run and
 * how its structured reply maps back to a tool call. The CLI is a recorded stand-in; no live model.
 */
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");

const { createClaudeCodeHarnessProvider, createHarnessProvider, defaultHarnessTools } = require("../../packages/adapters-cli/src/adapters/harness/index.js");

function recordedCli(outputs) {
  const calls = [];
  const spawnFn = (command, args, options) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = new EventEmitter();
    child.stdin.end = (input) => {
      calls.push({ command, args, options, input });
      const { code = 0, body } = outputs.shift();
      setImmediate(() => { child.stdout.emit("data", JSON.stringify(body)); child.emit("close", code); });
    };
    return child;
  };
  return { calls, spawnFn };
}

const tools = [{ name: "agon_create", description: "Build.", parameters: { type: "object", properties: { rooms: { type: "string" } } } }];
const messages = [
  { role: "system", content: "Design levels." },
  { role: "user", content: "One small room." },
  { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "agon_create", arguments: '{"rooms":"big"}' }] },
  { role: "tool", toolCallId: "c1", content: "Not built: too big." },
];
const flag = (args, name) => args[args.indexOf(name) + 1];
const reply = (structured, usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2 }) => ({ body: { is_error: false, uuid: "u1", structured_output: structured, usage } });

test("one call is one headless run: no tools, no session, history flattened, reply mapped to a tool call", async () => {
  const cli = recordedCli([reply({ tool: "agon_create", arguments: { rooms: "count=1;size=small" } })]);
  const provider = createClaudeCodeHarnessProvider({ spawnFn: cli.spawnFn });
  const answer = await provider.complete({ messages, tools, toolChoice: "required" });
  assert.deepEqual(answer.message.toolCalls, [{ id: "call_u1", name: "agon_create", arguments: '{"rooms":"count=1;size=small"}' }]);
  assert.equal(answer.usage.totalTokens, 17);
  const [{ command, args, input }] = cli.calls;
  assert.equal(command, "claude");
  assert.deepEqual([flag(args, "--model"), flag(args, "--effort"), flag(args, "--tools")], ["haiku", "low", ""]);
  assert.ok(args.includes("-p") && args.includes("--no-session-persistence") && !args.includes("--bare"));
  assert.match(flag(args, "--system-prompt"), /Design levels\.[\s\S]*agon_create: Build\./);
  assert.deepEqual(JSON.parse(flag(args, "--json-schema")).properties.tool.enum, ["agon_create"]);
  assert.equal(input, 'One small room.\n\nYou called agon_create with {"rooms":"big"}\n\nResult:\nNot built: too big.');
  assert.deepEqual([provider.id, provider.transport, provider.model], ["claude-code", "claude-code-cli", "haiku"]);
});

test("the tool choice bounds the names a reply may use, and 'none' is words", async () => {
  const cli = recordedCli([reply({ tool: "none", arguments: {}, text: "DONE" }), reply({ tool: "agon_create", arguments: {} })]);
  const provider = createClaudeCodeHarnessProvider({ spawnFn: cli.spawnFn });
  const words = await provider.complete({ messages, tools, toolChoice: "auto" });
  assert.deepEqual([words.message.content, words.message.toolCalls], ["DONE", []]);
  await provider.complete({ messages, tools: [...tools, { name: "look", description: "", parameters: {} }], toolChoice: { name: "agon_create" } });
  assert.deepEqual(cli.calls.map((call) => JSON.parse(flag(call.args, "--json-schema")).properties.tool.enum), [["agon_create", "none"], ["agon_create"]]);
});

test("a failed run throws, with the server's status when it answered", async () => {
  const cli = recordedCli([{ code: 1, body: { is_error: true, result: "overloaded", api_error_status: 529 } }]);
  const provider = createClaudeCodeHarnessProvider({ spawnFn: cli.spawnFn });
  await assert.rejects(provider.complete({ messages, tools, toolChoice: "auto" }), (error) => error.status === 529 && /overloaded/.test(error.message));
});

test("the provider is chosen by name, and there is no separate check tool", () => {
  assert.equal(createHarnessProvider({ provider: "claude-code" }).model, "haiku");
  assert.deepEqual(defaultHarnessTools().map((tool) => tool.name), ["agon_create", "agon_observe"]);
});

// ## TODO: Test Permutations
// - effort and model overrides reach the command line
// - output that is not JSON is reported with the stderr text
