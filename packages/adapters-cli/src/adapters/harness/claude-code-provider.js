/**
 * #940 — a harness provider for the Claude Code CLI (`claude -p`), for a person who has a Claude plan
 * and no API key. One `complete` call is one headless run with no tools of its own, no saved session
 * and no user or project settings, in an empty directory.
 *
 * IO only. The CLI has no way to offer it another program's tools, so the loop's tools are described
 * in the system prompt, the history is flattened into one prompt, and `--json-schema` holds the reply
 * to `{ tool, arguments, text }`. The schema's list of tool names is how a forced or named tool choice
 * is kept. The transport is recorded as `claude-code-cli`, so its results are never compared with the
 * API or Ollama series.
 *
 * Not `--bare`: that mode reads no login, only an API key.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const DEFAULT_CLAUDE_CODE_HARNESS_MODEL = "haiku";
const DEFAULT_TIMEOUT_MS = 300000;
const NO_TOOL = "none";

export function claudeCodeCapabilityProfile({ contextTokens = null } = {}) {
  return { nativeTools: true, forcedToolChoice: true, contextTokens, maxTurns: null };
}

/** The tool names a reply may name under this tool choice. */
function allowedNames(tools, toolChoice) {
  const names = tools.map((tool) => tool.name);
  if (toolChoice && typeof toolChoice === "object") return [toolChoice.name];
  return toolChoice === "required" ? names : [...names, NO_TOOL];
}

function replySchema(tools, toolChoice) {
  return {
    type: "object",
    properties: {
      tool: { type: "string", enum: allowedNames(tools, toolChoice) },
      arguments: { type: "object", additionalProperties: true },
      text: { type: "string" },
    },
    required: ["tool", "arguments"],
  };
}

function systemPrompt(messages, tools) {
  const own = messages.filter((message) => message.role === "system").map((message) => message.content);
  if (tools.length === 0) return own.join("\n\n");
  const listed = tools.map((tool) => `- ${tool.name}: ${tool.description}\n  arguments (JSON Schema): ${JSON.stringify(tool.parameters)}`);
  return [...own,
    `The tools:\n${listed.join("\n")}`,
    `Call one tool by naming it in "tool" with its arguments in "arguments". To answer in words only, name "${NO_TOOL}", leave "arguments" empty and write in "text".`,
  ].join("\n\n");
}

/** The conversation so far as one prompt: what was asked, each call made, and what came back. */
export function flattenHarnessHistory(messages) {
  const parts = [];
  for (const message of messages) {
    if (message.role === "user") parts.push(message.content);
    else if (message.role === "tool") parts.push(`Result:\n${message.content}`);
    else if (message.role === "assistant") {
      if (message.content) parts.push(`You said: ${message.content}`);
      for (const call of message.toolCalls || []) parts.push(`You called ${call.name} with ${call.arguments}`);
    }
  }
  return parts.join("\n\n");
}

function runCli({ spawnFn, command, args, input, cwd, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const child = spawnFn(command, args, { cwd, stdio: ["pipe", "pipe", "pipe"], timeout: timeoutMs });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    // A child that exits before reading its input closes the pipe; `close` reports why.
    child.stdin.on("error", () => {});
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

function parseOutput({ code, stdout, stderr }) {
  let output = null;
  try { output = JSON.parse(stdout); } catch { /* reported below */ }
  if (code !== 0 || !output || output.is_error) {
    const said = output?.result || stderr.trim() || stdout.trim() || "no output";
    // A status means the server answered, so the loop tries once more.
    throw Object.assign(new Error(`Claude Code CLI failed (exit ${code}): ${String(said).slice(0, 500)}`), { status: output?.api_error_status ?? null });
  }
  return output;
}

export function createClaudeCodeHarnessProvider({
  model = DEFAULT_CLAUDE_CODE_HARNESS_MODEL, effort = "low", command = "claude", spawnFn = spawn, timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  async function complete(request) {
    const args = ["-p", "--model", model, "--effort", effort, "--tools", "", "--no-session-persistence",
      "--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands", "--output-format", "json",
      "--system-prompt", systemPrompt(request.messages, request.tools)];
    if (request.tools.length > 0) args.push("--json-schema", JSON.stringify(replySchema(request.tools, request.toolChoice)));

    const cwd = mkdtempSync(join(tmpdir(), "agon-claude-code-"));
    let output;
    try {
      output = parseOutput(await runCli({ spawnFn, command, args, input: flattenHarnessHistory(request.messages), cwd, timeoutMs }));
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }

    const reply = output.structured_output;
    const called = reply && reply.tool !== NO_TOOL && typeof reply.tool === "string";
    const usage = output.usage || {};
    return {
      message: {
        content: reply ? reply.text || "" : output.result || "",
        toolCalls: called ? [{ id: `call_${output.uuid || Date.now()}`, name: reply.tool, arguments: JSON.stringify(reply.arguments ?? {}) }] : [],
      },
      usage: {
        totalTokens: (usage.input_tokens || 0) + (usage.output_tokens || 0)
          + (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0),
        inputTokens: (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0),
        outputTokens: usage.output_tokens ?? null,
      },
    };
  }

  return { id: "claude-code", transport: "claude-code-cli", model, capability: claudeCodeCapabilityProfile(), complete };
}
