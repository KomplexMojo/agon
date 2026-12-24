'use strict';

// M1 — Interactive tick control MCP contract tests.
//
// Tools tested:
//   agon_tick_forward  — advance the session cursor one tick; returns ok, runId, tick, maxTick, previousTick
//   agon_tick_backward — rewind the session cursor one tick; structured error when already at tick 0
//   agon_show_state    — return current dungeon state for the session cursor; ascii grid (core runtime)

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { existsSync, mkdtempSync, mkdirSync, writeFileSync } = require("node:fs");
const { resolve, join, dirname } = require("node:path");
const os = require("node:os");

const ROOT = resolve(__dirname, "../../..");
const SERVER = resolve(ROOT, "packages/adapters-cli/src/mcp/server.mjs");


// ---------------------------------------------------------------------------
// Fixture helpers
// ---------------------------------------------------------------------------

function writeJson(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function makeMeta(id, runId) {
  return { id, runId, createdAt: "2026-01-01T00:00:00.000Z", producedBy: "fixture" };
}

function makeTickFrame(tick, runId) {
  return {
    schema: "agon/TickFrame",
    schemaVersion: 1,
    meta: makeMeta(`tick_frame_${tick}`, runId),
    tick,
    phase: "execute",
    acceptedActions: [
      {
        schema: "agon/Action",
        schemaVersion: 1,
        actorId: "actor_delver",
        tick,
        kind: "wait",
        params: { reason: "idle" },
      },
    ],
  };
}

async function scaffoldRun(workDir, runId, { maxTick = 10 } = {}) {
  const buildDir = join(workDir, "artifacts", "runs", runId, "build");
  const runDir = join(workDir, "artifacts", "runs", runId, "run");
  const { boxedTerrain, buildUnifiedArtifacts } = await import("../../fixtures/personas/unified-actor-runtime.mjs");
  const { simConfig, initialState } = buildUnifiedArtifacts({
    width: 5,
    height: 5,
    terrain: boxedTerrain(5, 5),
    runId,
    actors: [{
      id: "actor_delver",
      category: "delver",
      position: { x: 1, y: 1 },
      motivations: ["exploring"],
      vitals: { health: { current: 10, max: 10, regen: 0 } },
    }],
  });
  writeJson(join(buildDir, "sim-config.json"), simConfig);
  writeJson(join(buildDir, "initial-state.json"), initialState);

  const frames = Array.from({ length: maxTick }, (_, i) => makeTickFrame(i + 1, runId));
  writeJson(join(runDir, "tick-frames.json"), frames);

  writeJson(join(runDir, "run-summary.json"), {
    schema: "agon/RunSummary",
    schemaVersion: 1,
    meta: makeMeta("run_summary", runId),
    outcome: "success",
    metrics: { ticks: maxTick },
  });
}

// ---------------------------------------------------------------------------
// MCP harness — stdio JSON-RPC
// ---------------------------------------------------------------------------

class McpServerHarness {
  constructor(env = {}) {
    this.nextId = 1;
    this.stdoutBuffer = "";
    this.stderr = "";
    this.pending = new Map();
    this.closed = false;
    this.process = spawn(process.execPath, [SERVER], {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });

    this.process.stdout.setEncoding("utf8");
    this.process.stderr.setEncoding("utf8");
    this.process.stdout.on("data", (chunk) => this.#onStdout(chunk));
    this.process.stderr.on("data", (chunk) => { this.stderr += chunk; });
    this.process.on("exit", (code, signal) => {
      this.closed = true;
      const reason = `MCP server exited (code=${code}, signal=${signal})`;
      for (const { reject, timer } of this.pending.values()) {
        clearTimeout(timer);
        reject(this.#error(reason));
      }
      this.pending.clear();
    });
  }

  #error(message) {
    return new Error(`${message}\nSTDERR:\n${this.stderr || "<empty>"}`);
  }

  #onStdout(chunk) {
    this.stdoutBuffer += chunk;
    let idx = this.stdoutBuffer.indexOf("\n");
    while (idx !== -1) {
      const line = this.stdoutBuffer.slice(0, idx).replace(/\r$/, "");
      this.stdoutBuffer = this.stdoutBuffer.slice(idx + 1);
      if (line.trim()) this.#handleMessage(line);
      idx = this.stdoutBuffer.indexOf("\n");
    }
  }

  #handleMessage(line) {
    let message;
    try { message = JSON.parse(line); } catch (err) {
      throw this.#error(`Failed to parse MCP message: ${err.message}\nLINE: ${line}`);
    }
    if (message.id === undefined) return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(message.id);
    if (message.error) {
      pending.reject(this.#error(`MCP request failed: ${message.error.message}`));
      return;
    }
    pending.resolve(message.result);
  }

  async initialize() {
    const result = await this.request("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "agon-mcp-tick-control-test", version: "1.0.0" },
    });
    this.notify("notifications/initialized", {});
    return result;
  }

  notify(method, params) {
    this.process.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  request(method, params) {
    const id = this.nextId++;
    const payload = { jsonrpc: "2.0", id, method, params };
    return new Promise((resolveReq, rejectReq) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectReq(this.#error(`Timed out waiting for ${method}`));
      }, 30000);
      this.pending.set(id, { resolve: resolveReq, reject: rejectReq, timer });
      this.process.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  async callTool(name, args = {}) {
    const result = await this.request("tools/call", { name, arguments: args });
    assert.equal(Array.isArray(result.content), true, `Expected content array for ${name}`);
    assert.equal(result.content[0]?.type, "text");
    const parsedContent = JSON.parse(result.content[0].text);
    assert.deepEqual(parsedContent, result.structuredContent);
    assert.equal(
      result.structuredContent.ok,
      true,
      `Expected ok: true for ${name}\n${JSON.stringify(result.structuredContent, null, 2)}`,
    );
    return result.structuredContent;
  }

  async callToolRaw(name, args = {}) {
    const result = await this.request("tools/call", { name, arguments: args });
    assert.equal(Array.isArray(result.content), true, `Expected content array for ${name}`);
    assert.equal(result.content[0]?.type, "text");
    return result.structuredContent;
  }

  async close() {
    if (!this.process || this.closed) return;
    await new Promise((resolveClose) => {
      this.process.once("close", () => { this.closed = true; resolveClose(); });
      this.process.stdin.end();
      setTimeout(() => { if (!this.closed) this.process.kill("SIGTERM"); }, 500).unref();
      setTimeout(() => { if (!this.closed) this.process.kill("SIGKILL"); }, 2000).unref();
    });
  }
}

function makeTempDir(prefix) {
  return mkdtempSync(join(os.tmpdir(), prefix));
}

// ---------------------------------------------------------------------------
// agon_tick_forward
// ---------------------------------------------------------------------------

test("mcp agon_tick_forward initializes cursor and advances from tick 0 to tick 1", async () => {
  const workDir = makeTempDir("mcp-tick-fwd-");
  const runId = "run_mcp_tick_fwd";
  await scaffoldRun(workDir, runId, { maxTick: 10 });

  const harness = new McpServerHarness({ AGON_ARTIFACTS_DIR: join(workDir, "artifacts") });
  try {
    await harness.initialize();
    const result = await harness.callTool("agon_tick_forward", { runId });

    assert.equal(result.command, "tick");
    assert.equal(result.action, "forward");
    assert.equal(result.runId, runId);
    assert.equal(result.previousTick, 0);
    assert.equal(result.tick, 1);
    assert.equal(result.maxTick, 10);
  } finally {
    await harness.close();
  }
});

test("mcp agon_tick_forward sequential calls advance tick by one each time", async () => {
  const workDir = makeTempDir("mcp-tick-fwd-seq-");
  const runId = "run_mcp_tick_fwd_seq";
  await scaffoldRun(workDir, runId, { maxTick: 10 });

  const harness = new McpServerHarness({ AGON_ARTIFACTS_DIR: join(workDir, "artifacts") });
  try {
    await harness.initialize();
    await harness.callTool("agon_tick_forward", { runId });
    const result = await harness.callTool("agon_tick_forward", { runId });

    assert.equal(result.tick, 2);
    assert.equal(result.previousTick, 1);
  } finally {
    await harness.close();
  }
});

test("mcp agon_tick_forward at maxTick returns ok false", async () => {
  const workDir = makeTempDir("mcp-tick-fwd-max-");
  const runId = "run_mcp_tick_fwd_max";
  await scaffoldRun(workDir, runId, { maxTick: 2 });

  const harness = new McpServerHarness({ AGON_ARTIFACTS_DIR: join(workDir, "artifacts") });
  try {
    await harness.initialize();
    await harness.callTool("agon_tick_forward", { runId }); // tick 1
    await harness.callTool("agon_tick_forward", { runId }); // tick 2 (max)

    const result = await harness.callToolRaw("agon_tick_forward", { runId });
    assert.equal(result.ok, false);
    assert.equal(result.tick, 2);
    assert.equal(result.maxTick, 2);
    assert.match(result.error, /max tick|cannot advance/i);
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// agon_tick_backward
// ---------------------------------------------------------------------------

test("mcp agon_tick_backward rewinds cursor from tick 2 to tick 1", async () => {
  const workDir = makeTempDir("mcp-tick-bwd-");
  const runId = "run_mcp_tick_bwd";
  await scaffoldRun(workDir, runId, { maxTick: 10 });

  const harness = new McpServerHarness({ AGON_ARTIFACTS_DIR: join(workDir, "artifacts") });
  try {
    await harness.initialize();
    await harness.callTool("agon_tick_forward", { runId });
    await harness.callTool("agon_tick_forward", { runId });

    const result = await harness.callTool("agon_tick_backward", { runId });
    assert.equal(result.command, "tick");
    assert.equal(result.action, "backward");
    assert.equal(result.previousTick, 2);
    assert.equal(result.tick, 1);
    assert.equal(result.maxTick, 10);
  } finally {
    await harness.close();
  }
});

test("mcp agon_tick_backward at tick 0 returns ok false", async () => {
  const workDir = makeTempDir("mcp-tick-bwd-zero-");
  const runId = "run_mcp_tick_bwd_zero";
  await scaffoldRun(workDir, runId, { maxTick: 10 });

  const harness = new McpServerHarness({ AGON_ARTIFACTS_DIR: join(workDir, "artifacts") });
  try {
    await harness.initialize();

    const result = await harness.callToolRaw("agon_tick_backward", { runId });
    assert.equal(result.ok, false);
    assert.equal(result.tick, 0);
    assert.match(result.error, /tick 0|cannot rewind/i);
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// agon_show_state
// ---------------------------------------------------------------------------

test("mcp agon_show_state returns runId, tick, maxTick, and ascii field", async () => {
  const workDir = makeTempDir("mcp-tick-state-");
  const runId = "run_mcp_tick_state";
  await scaffoldRun(workDir, runId, { maxTick: 10 });

  const harness = new McpServerHarness({ AGON_ARTIFACTS_DIR: join(workDir, "artifacts") });
  try {
    await harness.initialize();
    await harness.callTool("agon_tick_forward", { runId });

    const result = await harness.callTool("agon_show_state", { runId });
    assert.equal(result.command, "tick");
    assert.equal(result.action, "state");
    assert.equal(result.runId, runId);
    assert.equal(result.tick, 1);
    assert.equal(result.maxTick, 10);
    assert.ok("ascii" in result, "response must include ascii field");
  } finally {
    await harness.close();
  }
});

test("mcp agon_show_state ascii is a non-empty grid string", async () => {
  const workDir = makeTempDir("mcp-tick-state-core-");
  const runId = "run_mcp_tick_state_core";
  await scaffoldRun(workDir, runId, { maxTick: 10 });

  const harness = new McpServerHarness({ AGON_ARTIFACTS_DIR: join(workDir, "artifacts") });
  try {
    await harness.initialize();
    await harness.callTool("agon_tick_forward", { runId });

    const result = await harness.callTool("agon_show_state", { runId });
    assert.equal(typeof result.ascii, "string");
    assert.ok(result.ascii.length > 0, "ascii must not be empty");
    assert.ok(result.ascii.includes("\n"), "ascii must contain newline-separated rows");
  } finally {
    await harness.close();
  }
});

test("mcp agon_show_state at tick 0 returns the initial dungeon layout", async () => {
  const workDir = makeTempDir("mcp-tick-state-t0-");
  const runId = "run_mcp_tick_state_t0";
  await scaffoldRun(workDir, runId, { maxTick: 10 });

  const harness = new McpServerHarness({ AGON_ARTIFACTS_DIR: join(workDir, "artifacts") });
  try {
    await harness.initialize();

    // No forward — cursor should default to tick 0
    const result = await harness.callTool("agon_show_state", { runId });
    assert.equal(result.tick, 0);
    assert.equal(result.maxTick, 10);
    assert.ok("ascii" in result);
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// Rewind parity over MCP — tick N after rewind == direct forward to tick N
// ---------------------------------------------------------------------------

test("mcp agon_show_state ascii at tick 2 after rewind matches direct forward replay", async () => {
  const workDir = makeTempDir("mcp-tick-parity-");
  const runId = "run_mcp_parity";
  await scaffoldRun(workDir, runId, { maxTick: 10 });

  const workDir2 = makeTempDir("mcp-tick-parity2-");
  const runId2 = "run_mcp_parity2";
  await scaffoldRun(workDir2, runId2, { maxTick: 10 });

  const harnessA = new McpServerHarness({ AGON_ARTIFACTS_DIR: join(workDir, "artifacts") });
  const harnessB = new McpServerHarness({ AGON_ARTIFACTS_DIR: join(workDir2, "artifacts") });

  try {
    await harnessA.initialize();
    // Path A: forward x3, backward x1 → tick 2
    await harnessA.callTool("agon_tick_forward", { runId });
    await harnessA.callTool("agon_tick_forward", { runId });
    await harnessA.callTool("agon_tick_forward", { runId });
    await harnessA.callTool("agon_tick_backward", { runId });
    const stateA = await harnessA.callTool("agon_show_state", { runId });

    await harnessB.initialize();
    // Path B: forward x2 → tick 2
    await harnessB.callTool("agon_tick_forward", { runId: runId2 });
    await harnessB.callTool("agon_tick_forward", { runId: runId2 });
    const stateB = await harnessB.callTool("agon_show_state", { runId: runId2 });

    assert.equal(stateA.tick, 2);
    assert.equal(stateB.tick, 2);
    // The title line names each run, so compare below it.
    const belowTitle = (ascii) => ascii.split("\n").slice(1).join("\n");
    assert.equal(belowTitle(stateA.ascii), belowTitle(stateB.ascii));
  } finally {
    await harnessA.close();
    await harnessB.close();
  }
});

test("mcp agon_tick_forward on unknown runId returns ok:false with not found error", async () => {
  const harness = new McpServerHarness({ AGON_ARTIFACTS_DIR: join(makeTempDir("mcp-tick-unknown-"), "artifacts") });
  try {
    await harness.initialize();
    const result = await harness.callToolRaw("agon_tick_forward", { runId: "run_missing_tick_session" });
    assert.equal(result.ok, false);
    assert.match(String(result.error || ""), /not found/);
  } finally {
    await harness.close();
  }
});

test("mcp agon_tick_backward on unknown runId returns ok:false with not found error", async () => {
  const harness = new McpServerHarness({ AGON_ARTIFACTS_DIR: join(makeTempDir("mcp-tick-bwd-unknown-"), "artifacts") });
  try {
    await harness.initialize();
    const result = await harness.callToolRaw("agon_tick_backward", { runId: "run_missing_tick_session" });
    assert.equal(result.ok, false);
    assert.match(String(result.error || ""), /not found/);
  } finally {
    await harness.close();
  }
});

test("mcp agon_show_state before any forward returns tick 0 ok:true", async () => {
  const workDir = makeTempDir("mcp-tick-state-zero-");
  const runId = "run_mcp_tick_state_zero";
  await scaffoldRun(workDir, runId, { maxTick: 10 });
  const harness = new McpServerHarness({ AGON_ARTIFACTS_DIR: join(workDir, "artifacts") });
  try {
    await harness.initialize();
    const result = await harness.callTool("agon_show_state", { runId });
    assert.equal(result.ok, true);
    assert.equal(result.tick, 0);
  } finally {
    await harness.close();
  }
});

test("mcp agon_tick_forward on maxTick 1 succeeds once then returns ok:false", async () => {
  const workDir = makeTempDir("mcp-tick-max1-");
  const runId = "run_mcp_tick_max1";
  await scaffoldRun(workDir, runId, { maxTick: 1 });
  const harness = new McpServerHarness({ AGON_ARTIFACTS_DIR: join(workDir, "artifacts") });
  try {
    await harness.initialize();
    const first = await harness.callTool("agon_tick_forward", { runId });
    assert.equal(first.tick, 1);
    const second = await harness.callToolRaw("agon_tick_forward", { runId });
    assert.equal(second.ok, false);
    assert.match(String(second.error || ""), /max tick|cannot advance/i);
  } finally {
    await harness.close();
  }
});

test.skip("mcp agon_tick_forward with missing runId returns structured error without server crash", () => {});
test.skip("mcp agon_show_state with missing cursor defaults valid run to tick 0", () => {});
test("mcp interleaved forward backward sequence preserves final cursor", async () => {
  const workDir = makeTempDir("mcp-tick-interleave-");
  const runId = "run_mcp_tick_interleave";
  await scaffoldRun(workDir, runId, { maxTick: 10 });
  const harness = new McpServerHarness({ AGON_ARTIFACTS_DIR: join(workDir, "artifacts") });
  try {
    await harness.initialize();
    await harness.callTool("agon_tick_forward", { runId });
    await harness.callTool("agon_tick_forward", { runId });
    await harness.callTool("agon_tick_backward", { runId });
    const result = await harness.callTool("agon_tick_forward", { runId });
    assert.equal(result.tick, 2);
    assert.equal(result.previousTick, 1);
  } finally {
    await harness.close();
  }
});

test("mcp agon_show_state after backward to tick 0 matches initial ascii layout", async () => {
  const workDir = makeTempDir("mcp-tick-ascii0-");
  const runId = "run_mcp_tick_ascii0";
  await scaffoldRun(workDir, runId, { maxTick: 10 });
  const harness = new McpServerHarness({ AGON_ARTIFACTS_DIR: join(workDir, "artifacts") });
  try {
    await harness.initialize();
    const initial = await harness.callTool("agon_show_state", { runId });
    await harness.callTool("agon_tick_forward", { runId });
    await harness.callTool("agon_tick_backward", { runId });
    const restored = await harness.callTool("agon_show_state", { runId });
    assert.equal(restored.tick, 0);
    assert.equal(restored.ascii, initial.ascii);
  } finally {
    await harness.close();
  }
});

// ---------------------------------------------------------------------------
// Runs made in this session (#1013): agon_run without a runId writes to run-<random>
// ---------------------------------------------------------------------------

const LEVEL = {
  room: [{ size: "small", count: 1 }],
  delver: [{ count: 1, id: "hero", affinity: "fire", motivation: "attacking" }],
  budgetTokens: 20000,
  seed: 3,
};

async function assertTickToolsWork(client, runId) {
  const start = await client.callTool("agon_show_state", { runId, visualization: "ascii" });
  assert.equal(start.tick, 0);
  assert.ok(start.ascii.includes("@"), `no board drawn:\n${start.ascii}`);
  assert.ok(start.visualization, "the layered view needs the level the run recorded");
  const forward = await client.callTool("agon_tick_forward", { runId });
  assert.deepEqual([forward.previousTick, forward.tick, forward.maxTick], [0, 1, start.maxTick]);
  assert.equal((await client.callTool("agon_show_state", { runId })).tickFrame.tick, 1);
  assert.equal((await client.callTool("agon_tick_backward", { runId })).tick, 0);
}

test("mcp tick tools find a run made by agon_create then agon_run, wherever it was written", async () => {
  const workDir = makeTempDir("agon-mcp-tick-session-");
  const client = new McpServerHarness({ AGON_ARTIFACTS_DIR: join(workDir, "artifacts") });
  try {
    await client.initialize();
    await client.callTool("agon_create", { ...LEVEL, runId: "tick_session" });
    await client.callTool("agon_run", { fromRun: "tick_session", ticks: 4 });
    await assertTickToolsWork(client, "tick_session");

    await client.callTool("agon_run", { fromRun: "tick_session", runId: "tick_own_dir", ticks: 4, outDir: join(workDir, "mine") });
    await assertTickToolsWork(client, "tick_own_dir");

    await client.callTool("agon_run", { fromRun: "tick_session", runId: "tick_named", ticks: 4 });
    await assertTickToolsWork(client, "tick_named");

    await client.callTool("agon_scenario", { fromRun: "tick_session", runId: "tick_scenario", ticks: 4 });
    await assertTickToolsWork(client, "tick_scenario");
  } finally {
    await client.close();
  }
}, 60000);
