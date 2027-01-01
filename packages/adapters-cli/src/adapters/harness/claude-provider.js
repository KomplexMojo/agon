/**
 * #931 — a harness provider for Claude, through the Anthropic SDK's Messages API.
 *
 * IO only: it maps the loop's neutral messages to Messages API content blocks and back.
 *   - The system prompt is the top-level `system`; tool results go back as `tool_result` blocks in
 *     one user turn.
 *   - Current Claude models refuse forced tool use (`tool_choice` any/tool is a 400), so the profile
 *     says `forcedToolChoice: false` and the loop asks with "auto"; the prompt names the tool.
 *   - Sampling parameters are not sent: current models refuse them.
 *   - Each assistant turn's content blocks are kept as `raw` and replayed unchanged, so reasoning
 *     blocks survive the loop's history (the API checks replayed history).
 *   - Server-side refusal fallbacks are on by default (`fallbacks: "default"`); a refusal that
 *     survives them comes back as words, which the loop reads as "no tool call".
 *
 * Credentials: the SDK's own resolution (ANTHROPIC_API_KEY, or an `ant auth login` profile).
 */
import Anthropic from "@anthropic-ai/sdk";

export const DEFAULT_CLAUDE_HARNESS_MODEL = "claude-opus-5-5";
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

export function claudeCapabilityProfile() {
  return { nativeTools: true, forcedToolChoice: false, contextTokens: null, maxTurns: null };
}

function toClaudeMessages(messages) {
  const out = [];
  const push = (role, blocks) => {
    const last = out[out.length - 1];
    if (last && last.role === role && role === "user") last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const message of messages) {
    if (message.role === "system") continue;
    if (message.role === "user") push("user", [{ type: "text", text: message.content }]);
    else if (message.role === "tool") push("user", [{ type: "tool_result", tool_use_id: message.toolCallId, content: message.content }]);
    else if (message.role === "assistant") {
      if (Array.isArray(message.raw)) {
        out.push({ role: "assistant", content: message.raw });
      } else {
        const blocks = [];
        if (message.content) blocks.push({ type: "text", text: message.content });
        for (const call of message.toolCalls || []) {
          let input = {};
          try { input = JSON.parse(call.arguments); } catch { /* an unparseable call keeps an empty input */ }
          blocks.push({ type: "tool_use", id: call.id, name: call.name, input });
        }
        out.push({ role: "assistant", content: blocks });
      }
    }
  }
  return out;
}

export function createClaudeHarnessProvider({ model = DEFAULT_CLAUDE_HARNESS_MODEL, client, apiKey, maxOutputTokens, fallbacks = "default" } = {}) {
  const anthropic = client || new Anthropic(apiKey ? { apiKey } : {});

  async function complete(request) {
    const system = request.messages.filter((message) => message.role === "system").map((message) => message.content).join("\n\n");
    const params = {
      model,
      max_tokens: maxOutputTokens ?? request.maxOutputTokens,
      system,
      messages: toClaudeMessages(request.messages),
    };
    if (request.tools.length > 0) {
      params.tools = request.tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters }));
      params.tool_choice = { type: "auto" };
    }
    if (fallbacks) {
      params.betas = [FALLBACK_BETA];
      params.fallbacks = fallbacks;
    }
    const response = await (fallbacks ? anthropic.beta.messages.create(params) : anthropic.messages.create(params));
    // A reply cut off at max_tokens can hold half a tool call. Report it as an error, not as an answer.
    if (response.stop_reason === "max_tokens") {
      throw new Error(`Claude's reply was cut off at max_tokens (${params.max_tokens}). Raise maxOutputTokens.`);
    }
    const content = response.content || [];
    const text = content.filter((block) => block.type === "text").map((block) => block.text).join("");
    const toolCalls = content.filter((block) => block.type === "tool_use")
      .map((block) => ({ id: block.id, name: block.name, arguments: JSON.stringify(block.input ?? {}) }));
    const usage = response.usage || {};
    return {
      message: { content: text, toolCalls, raw: content },
      usage: { totalTokens: (usage.input_tokens || 0) + (usage.output_tokens || 0), inputTokens: usage.input_tokens ?? null, outputTokens: usage.output_tokens ?? null },
      stopReason: response.stop_reason ?? null,
    };
  }

  return { id: "claude", transport: "anthropic-messages", model, capability: claudeCapabilityProfile(), complete };
}
