/**
 * #931 — a harness provider for Ollama (and any OpenAI-compatible chat server), over
 * `/v1/chat/completions`. The request body is the one agon-ops' agent mode sent, so benchmark
 * results move across with the loop.
 *
 * IO only: no policy. It maps the loop's neutral messages to the OpenAI chat shape and back.
 */
import { DEFAULT_LLM_BASE_URL } from "../../../../runtime/src/contracts/domain-constants.js";
import { postJson } from "../llm/index.js";

function toChatMessage(message) {
  if (message.role === "assistant" && message.toolCalls?.length) {
    return {
      role: "assistant",
      content: message.content || "",
      tool_calls: message.toolCalls.map((call) => ({ id: call.id, type: "function", function: { name: call.name, arguments: call.arguments } })),
    };
  }
  if (message.role === "tool") return { role: "tool", tool_call_id: message.toolCallId, content: message.content };
  return { role: message.role, content: message.content };
}

function toolChoiceFor(choice) {
  if (choice && typeof choice === "object") return { type: "function", function: { name: choice.name } };
  return choice;
}

/** Ollama models get native tool calls; the loop also reads a JSON-in-content reply. */
export function ollamaCapabilityProfile({ contextTokens = null } = {}) {
  return { nativeTools: true, forcedToolChoice: true, contextTokens, maxTurns: null };
}

export function createOllamaHarnessProvider({ model, baseUrl = DEFAULT_LLM_BASE_URL, fetchFn = globalThis.fetch, think = false, contextTokens = null, timeoutMs } = {}) {
  if (!model) throw new Error("The Ollama harness provider needs a model.");
  if (!fetchFn) throw new Error("The Ollama harness provider needs fetch.");
  const fetchWithTimeout = timeoutMs
    ? (url, init) => fetchFn(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
    : fetchFn;

  async function complete(request) {
    const body = {
      model,
      think,
      messages: request.messages.map(toChatMessage),
      tools: request.tools.map((tool) => ({ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters } })),
      tool_choice: toolChoiceFor(request.toolChoice),
      stream: false,
      temperature: request.temperature,
      max_tokens: request.maxOutputTokens,
    };
    if (body.tools.length === 0) {
      delete body.tools;
      delete body.tool_choice;
    }
    const numCtx = request.contextTokens ?? contextTokens;
    if (numCtx) body.options = { num_ctx: numCtx };
    const response = await postJson(fetchWithTimeout, `${baseUrl}/v1/chat/completions`, body, { "content-type": "application/json" }, {
      errorPrefix: "Harness model request failed",
    });
    const message = response?.choices?.[0]?.message || {};
    return {
      message: {
        content: message.content || "",
        toolCalls: (message.tool_calls || []).map((call, index) => ({
          id: call.id || `call_${index}`,
          name: call.function?.name,
          arguments: call.function?.arguments,
        })),
      },
      usage: { totalTokens: response?.usage?.total_tokens || 0, inputTokens: response?.usage?.prompt_tokens ?? null, outputTokens: response?.usage?.completion_tokens ?? null },
    };
  }

  return { id: "ollama", transport: "openai-chat-completions", model, capability: ollamaCapabilityProfile({ contextTokens }), complete };
}
