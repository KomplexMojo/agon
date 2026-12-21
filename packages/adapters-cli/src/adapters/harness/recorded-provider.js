/**
 * #931 — a recorded harness provider: answers from a fixture, in order, and records each request.
 * Deterministic; no model, no network. Used by `agon harness run --fixture` and by tests.
 */
export function createRecordedHarnessProvider({ replies = [], model = "recorded", capability } = {}) {
  const queue = JSON.parse(JSON.stringify(replies));
  const requests = [];
  async function complete(request) {
    requests.push(JSON.parse(JSON.stringify(request)));
    if (queue.length === 0) throw Object.assign(new Error("The recorded provider has no reply left."), { status: null });
    const reply = queue.shift();
    if (reply.error) throw Object.assign(new Error(reply.error.message || "recorded error"), { status: reply.error.status ?? null });
    return reply;
  }
  return { id: "recorded", transport: "fixture", model, capability, complete, requests };
}
