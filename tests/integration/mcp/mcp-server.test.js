const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require("node:fs");
const { resolve, join } = require("node:path");
const os = require("node:os");

const ROOT = resolve(__dirname, "../../..");
const SERVER = resolve(ROOT, "packages/adapters-cli/src/mcp/server.mjs");

const E2E_SCENARIO = resolve(ROOT, "tests/fixtures/e2e/e2e-scenario-v1-basic.json");
const LLM_FIXTURE = resolve(ROOT, "tests/fixtures/adapters/llm-generate-summary.json");

async function writeUnifiedRunArtifacts(dir) {
  const { boxedTerrain, buildUnifiedArtifacts } = await import("../../fixtures/personas/unified-actor-runtime.mjs");
  const width = 3;
  const height = 3;
  const terrain = boxedTerrain(width, height);
  terrain[width + 1] = "floor";
  const { simConfig, initialState } = buildUnifiedArtifacts({
    width,
    height,
    terrain,
    runId: "run_mcp_server",
    clock: "2026-04-10T00:00:00.000Z",
    actors: [{
      id: "actor_1",
      category: "delver",
      position: { x: 1, y: 1 },
      motivations: ["exploring"],
      vitals: { health: { current: 10, max: 10, regen: 0 } },
    }],
  });
  const simConfigPath = join(dir, "sim-config.json");
  const initialStatePath = join(dir, "initial-state.json");
  writeFileSync(simConfigPath, `${JSON.stringify(simConfig, null, 2)}\n`);
  writeFileSync(initialStatePath, `${JSON.stringify(initialState, null, 2)}\n`);
  return { simConfigPath, initialStatePath };
}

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
    this.process.stderr.on("data", (chunk) => {
      this.stderr += chunk;
    });
    this.process.on("exit", (code, signal) => {
      this.closed = true;
      const reason = `MCP server exited before response (code=${code}, signal=${signal})`;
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
    let newlineIndex = this.stdoutBuffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = this.stdoutBuffer.slice(0, newlineIndex).replace(/\r$/, "");
      this.stdoutBuffer = this.stdoutBuffer.slice(newlineIndex + 1);
      if (line.trim()) {
        this.#handleMessage(line);
      }
      newlineIndex = this.stdoutBuffer.indexOf("\n");
    }
  }

  #handleMessage(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch (error) {
      throw this.#error(`Failed to parse MCP message: ${error.message}\nLINE: ${line}`);
    }

    if (message.id === undefined) {
      return;
    }

    const pending = this.pending.get(message.id);
    if (!pending) {
      return;
    }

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
      clientInfo: {
        name: "agon-mcp-test",
        version: "1.0.0",
      },
    });
    this.notify("notifications/initialized", {});
    return result;
  }

  notify(method, params) {
    assert.ok(this.process.stdin, "MCP server stdin is unavailable");
    this.process.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  request(method, params) {
    assert.ok(this.process.stdin, "MCP server stdin is unavailable");
    const id = this.nextId;
    this.nextId += 1;
    const payload = { jsonrpc: "2.0", id, method, params };
    return new Promise((resolveRequest, rejectRequest) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectRequest(this.#error(`Timed out waiting for ${method}`));
      }, 15000);
      this.pending.set(id, { resolve: resolveRequest, reject: rejectRequest, timer });
      this.process.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  async callTool(name, args = {}) {
    const result = await this.request("tools/call", {
      name,
      arguments: args,
    });
    assert.equal(Array.isArray(result.content), true, `Expected content array for ${name}`);
    assert.equal(result.content[0]?.type, "text");
    const parsedContent = JSON.parse(result.content[0].text);
    assert.deepEqual(parsedContent, result.structuredContent);
    assert.equal(result.structuredContent.ok, true, `Expected ok: true for ${name}`);
    return result.structuredContent;
  }

  async close() {
    if (!this.process || this.closed) {
      return;
    }
    await new Promise((resolveClose) => {
      this.process.once("close", () => {
        this.closed = true;
        resolveClose();
      });
      this.process.stdin.end();
      setTimeout(() => {
        if (!this.closed) {
          this.process.kill("SIGTERM");
        }
      }, 500).unref();
      setTimeout(() => {
        if (!this.closed) {
          this.process.kill("SIGKILL");
        }
      }, 2000).unref();
    });
  }
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

test("mcp server lists required tools and schemas round-trips over stdio", async () => {
  const harness = new McpServerHarness({
    AGON_SCHEMA_CATALOG_TIME: "2000-01-01T00:00:00.000Z",
  });
  try {
    const initializeResult = await harness.initialize();
    assert.equal(initializeResult.serverInfo.name, "agon-cli");

    const listed = await harness.request("tools/list", {});
    const toolNames = listed.tools.map((tool) => tool.name);
    assert.ok(toolNames.includes("agon_create"));
    assert.ok(toolNames.includes("agon_run"));
    assert.ok(toolNames.includes("agon_llm_plan"));
    assert.ok(toolNames.includes("agon_inspect"));
    assert.ok(toolNames.includes("agon_schemas"));

    const outDir = mkdtempSync(join(os.tmpdir(), "agon-mcp-schemas-"));
    const schemas = await harness.callTool("agon_schemas", { outDir });
    assert.equal(schemas.command, "schemas");
    assert.equal(schemas.stdout, `schemas: wrote ${outDir}`);

    const artifact = join(process.cwd(), "tests/fixtures/artifacts/sim-config-artifact-v1-basic.json");
    const identity = await harness.callTool("agon_content_id", { file: artifact });
    assert.match(identity.contentId, /^sha256:[0-9a-f]{64}$/);
    assert.equal(identity.schema, "agon/SimConfigArtifact");

    const catalog = readJson(join(outDir, "schemas.json"));
    assert.equal(catalog.generatedAt, "2000-01-01T00:00:00.000Z");
    const names = catalog.schemas.map((entry) => entry.schema);
    assert.ok(names.includes("agon/BuildSpec"));
    assert.ok(names.includes("agon/SimConfigArtifact"));
    assert.ok(names.includes("agon/TelemetryRecord"));
  } finally {
    await harness.close();
  }
});

test("mcp authoring tools expose the current full scenario schema", async () => {
  const harness = new McpServerHarness();
  try {
    await harness.initialize();

    const listed = await harness.request("tools/list", {});
    const createTool = listed.tools.find((tool) => tool.name === "agon_create");
    const configureTool = listed.tools.find((tool) => tool.name === "agon_configure");
    for (const tool of [createTool, configureTool]) {
      assert.ok(tool, "expected authoring tool to be listed");
      const properties = tool.inputSchema?.properties || {};
      assert.ok(properties.room);
      assert.ok(properties.floorTile);
      assert.ok(properties.hazard);
      assert.ok(properties.hazard);
      assert.ok(properties.resource);
      assert.ok(properties.delver);
      assert.ok(properties.warden);
      assert.ok(properties.budgetTokens);
      assert.ok(properties.dungeonBudgetTokens);
      assert.ok(properties.delverBudgetTokens);
      assert.match(properties.outDir?.description || "", /temp/i);
    }
  } finally {
    await harness.close();
  }
});

test("mcp server create and llm-plan tool calls round-trip with fixture inputs", async () => {
  const harness = new McpServerHarness({
    AGON_LLM_LIVE: "1",
  });
  try {
    await harness.initialize();

    const createOutDir = mkdtempSync(join(os.tmpdir(), "agon-mcp-create-"));
    const createResult = await harness.callTool("agon_create", {
      dryRun: true,
      text: "Create one fire delver within a total budget of 200 tokens.",
      delver: ["count=1;affinity=fire;motivation=attacking;goals=max_mana,mana_regen"],
      budgetTokens: 200,
      runId: "run_mcp_create_dry_run",
      createdAt: "2026-04-10T00:00:00.000Z",
      outDir: createOutDir,
    });
    assert.equal(createResult.command, "create");
    assert.equal(createResult.dryRun, true);
    assert.equal(createResult.valid, true);
    assert.equal(createResult.runId, "run_mcp_create_dry_run");
    assert.equal(existsSync(join(createOutDir, "spec.json")), false);

    const llmPlanOutDir = mkdtempSync(join(os.tmpdir(), "agon-mcp-llm-plan-"));
    const llmPlanResult = await harness.callTool("agon_llm_plan", {
      scenario: E2E_SCENARIO,
      model: "fixture",
      fixture: LLM_FIXTURE,
      runId: "run_mcp_llm_plan_fixture",
      createdAt: "2025-01-01T00:00:00Z",
      outDir: llmPlanOutDir,
    });
    assert.equal(llmPlanResult.command, "llm-plan");
    assert.equal(llmPlanResult.runId, "run_mcp_llm_plan_fixture");
    assert.equal(existsSync(join(llmPlanOutDir, "spec.json")), true);
    assert.equal(existsSync(join(llmPlanOutDir, "manifest.json")), true);
    assert.equal(existsSync(join(llmPlanOutDir, "intent.json")), false);
    assert.equal(existsSync(join(llmPlanOutDir, "plan.json")), false);

    const spec = readJson(join(llmPlanOutDir, "spec.json"));
    const manifest = readJson(join(llmPlanOutDir, "manifest.json"));
    assert.equal(spec.schema, "agon/BuildSpec");
    assert.equal(spec.meta.runId, "run_mcp_llm_plan_fixture");
    assert.ok(manifest.artifacts.every((entry) => entry.schema !== "agon/CapturedInputArtifact"));
  } finally {
    await harness.close();
  }
});

test("mcp authoring tools expose preview handoff metadata for persisted outputs", async () => {
  const harness = new McpServerHarness();
  try {
    await harness.initialize();

    const roomOutDir = mkdtempSync(join(os.tmpdir(), "agon-mcp-room-plan-"));
    const roomPlanResult = await harness.callTool("agon_room_plan", {
      room: ["size=small;count=1"],
      runId: "run_mcp_room_plan_preview",
      createdAt: "2026-04-10T00:00:00.000Z",
      outDir: roomOutDir,
    });
    assert.equal(roomPlanResult.preview.ready, true);
    assert.equal(roomPlanResult.preview.bundlePath, join(roomOutDir, "bundle.json"));
    assert.equal(roomPlanResult.preview.manifestPath, join(roomOutDir, "manifest.json"));
    assert.equal(roomPlanResult.preview.resourceBundlePath, join(roomOutDir, "resource-bundle.json"));
    assert.equal(roomPlanResult.preview.hasActors, false);
    assert.equal(roomPlanResult.preview.runReady, false);

    const delverOutDir = mkdtempSync(join(os.tmpdir(), "agon-mcp-delver-plan-"));
    const delverPlanResult = await harness.callTool("agon_delver_plan", {
      delver: ["count=1;affinity=fire;motivation=attacking"],
      runId: "run_mcp_delver_plan_preview",
      createdAt: "2026-04-10T00:00:00.000Z",
      outDir: delverOutDir,
    });
    assert.equal(delverPlanResult.preview.ready, true);
    assert.equal(delverPlanResult.preview.hasActors, true);
    assert.equal(delverPlanResult.preview.runReady, false);

    const wardenOutDir = mkdtempSync(join(os.tmpdir(), "agon-mcp-warden-plan-"));
    const wardenPlanResult = await harness.callTool("agon_warden_plan", {
      warden: ["count=1;affinity=dark;motivation=defending"],
      runId: "run_mcp_warden_plan_preview",
      createdAt: "2026-04-10T00:00:00.000Z",
      outDir: wardenOutDir,
    });
    assert.equal(wardenPlanResult.preview.ready, true);
    assert.equal(wardenPlanResult.preview.hasActors, true);
    assert.equal(wardenPlanResult.preview.runReady, false);
  } finally {
    await harness.close();
  }
});

test("mcp create defaults full scenario outputs into a writable temp folder and remembers them for follow-up tools", async () => {
  const harness = new McpServerHarness();
  try {
    await harness.initialize();

    const runId = "run_mcp_full_scenario";
    const createResult = await harness.callTool("agon_create", {
      runId,
      createdAt: "2026-04-19T00:00:00.000Z",
      text: "Create a full playable dungeon scenario with room layout, hazards, resources, delvers, and a warden under a total budget of 2000 tokens.",
      room: ["size=medium;count=1"],
      floorTile: ["count=12"],
      hazard: ["x=2;y=2;affinity=dark;expression=emit;stacks=2;blocking=false"],
      hazard: ["affinity=dark;expression=emit;proximityRadius=1;mana=one-time:1"],
      resource: ["permanenceMode=consumable;vital=health;delta=2"],
      delver: ["count=1;affinity=fire;motivation=attacking"],
      warden: ["count=1;affinity=dark;motivation=defending"],
      budgetTokens: 2000,
    });
    assert.equal(createResult.command, "create");
    assert.equal(createResult.runId, runId);
    assert.equal(existsSync(join(createResult.outDir, "spec.json")), true);
    assert.equal(existsSync(join(createResult.outDir, "manifest.json")), true);
    assert.equal(createResult.outDir.startsWith(os.tmpdir()), true);
    assert.equal(createResult.preview.ready, true);
    assert.equal(createResult.preview.runReady, true);
    assert.equal(createResult.artifactLocation?.outDir, createResult.outDir);
    assert.equal(createResult.artifactLocation?.defaultedToTemp, true);
    assert.equal(createResult.artifactLocation?.remembered, true);

    const showResult = await harness.callTool("agon_show", { runId });
    assert.equal(showResult.command, "show");
    assert.equal(showResult.runId, runId);
    assert.equal(showResult.commands.some((entry) => entry.command === "create" && entry.outDir === createResult.outDir), true);

    const runsListResult = await harness.callTool("agon_runs_list");
    assert.equal(runsListResult.command, "runs");
    assert.equal(runsListResult.action, "list");
    assert.equal(runsListResult.runs.some((entry) => entry.runId === runId), true);

    const runResult = await harness.callTool("agon_run", {
      fromRun: runId,
      ticks: 1,
    });
    assert.equal(runResult.command, "run");
    assert.equal(existsSync(join(runResult.outDir, "tick-frames.json")), true);
    assert.equal(runResult.outDir.startsWith(os.tmpdir()), true);

    const showWithRun = await harness.callTool("agon_show", { runId });
    assert.equal(showWithRun.commands.some((entry) => entry.command === "run" && entry.outDir === runResult.outDir), true);
  } finally {
    await harness.close();
  }
});

test("mcp agon_run stitches tickFrames into bundle.json even when run in place (outDir === sim-config's directory)", async () => {
  // M7 gap 3's stitching only carries the create-time bundle.json forward when
  // it detects "the run's inputs came from an authored create outDir" via a
  // sibling bundle.json next to --sim-config. The detection in agon-impl.mjs
  // additionally requires that sibling path to differ from the run's own
  // --out-dir/bundle.json — which is false, and so the whole stitch silently
  // no-ops, whenever a caller runs a scenario "in place" by pointing --out-dir
  // at the same directory as --sim-config (the natural choice: no reason to
  // invent a nested subdirectory just to run what you just created). The run
  // still executes and writes tick-frames.json correctly; only the bundle.json
  // that a client loads is left stale, silently missing every tick.
  const harness = new McpServerHarness();
  try {
    await harness.initialize();

    const runId = "run_mcp_in_place_stitch";
    const createResult = await harness.callTool("agon_create", {
      runId,
      createdAt: "2026-04-19T00:00:00.000Z",
      text: "Create a small playable dungeon scenario for an in-place run.",
      room: ["size=medium;count=1"],
      floorTile: ["count=12"],
      hazard: ["x=2;y=2;affinity=dark;expression=emit;stacks=2;blocking=false"],
      resource: ["permanenceMode=consumable;vital=health;delta=2"],
      delver: ["count=1;affinity=fire;motivation=attacking"],
      warden: ["count=1;affinity=dark;motivation=defending"],
      budgetTokens: 2000,
    });
    assert.equal(createResult.command, "create");
    const createOutDir = createResult.outDir;

    const preRunBundle = readJson(join(createOutDir, "bundle.json"));
    assert.equal(Array.isArray(preRunBundle.tickFrames), false);

    const runResult = await harness.callTool("agon_run", {
      simConfig: join(createOutDir, "sim-config.json"),
      initialState: join(createOutDir, "initial-state.json"),
      outDir: createOutDir,
      ticks: 3,
    });
    assert.equal(runResult.command, "run");
    assert.equal(runResult.outDir, createOutDir);
    assert.equal(existsSync(join(createOutDir, "tick-frames.json")), true);

    const postRunBundle = readJson(join(createOutDir, "bundle.json"));
    assert.equal(Array.isArray(postRunBundle.tickFrames), true);
    assert.ok(
      postRunBundle.tickFrames.length > 0,
      `expected bundle.json's tickFrames to carry the run's ${runResult.ticks ?? "?"} ticks, got ${JSON.stringify(postRunBundle.tickFrames)}`,
    );
  } finally {
    await harness.close();
  }
});


test("mcp server run and inspect tool calls round-trip over stdio", async () => {
  const harness = new McpServerHarness();
  try {
    await harness.initialize();

    const runOutDir = mkdtempSync(join(os.tmpdir(), "agon-mcp-run-"));
    const artifacts = await writeUnifiedRunArtifacts(runOutDir);
    const runResult = await harness.callTool("agon_run", {
      simConfig: artifacts.simConfigPath,
      initialState: artifacts.initialStatePath,
      ticks: 1,
      outDir: runOutDir,
    });
    assert.equal(runResult.command, "run");
    assert.equal(runResult.outDir, runOutDir);
    assert.equal(existsSync(join(runOutDir, "tick-frames.json")), true);
    assert.equal(existsSync(join(runOutDir, "effects-log.json")), true);

    const inspectOutDir = mkdtempSync(join(os.tmpdir(), "agon-mcp-inspect-"));
    const inspectResult = await harness.callTool("agon_inspect", {
      tickFrames: join(runOutDir, "tick-frames.json"),
      effectsLog: join(runOutDir, "effects-log.json"),
      outDir: inspectOutDir,
    });
    assert.equal(inspectResult.command, "inspect");
    assert.equal(inspectResult.outDir, inspectOutDir);
    assert.equal(existsSync(join(inspectOutDir, "inspect-summary.json")), true);

    const inspectSummary = readJson(join(inspectOutDir, "inspect-summary.json"));
    assert.equal(inspectSummary.schema, "agon/TelemetryRecord");
    assert.equal(inspectSummary.schemaVersion, 1);
  } finally {
    await harness.close();
  }
});

test("mcp hazard-plan and resource-plan tools produce cardSet entries the Design UI can render", async () => {
  // agon_create's --hazard/--resource always land as "placed" objects baked straight into
  // the room grid layout, never a plan.hints.cardSet entry — so a hazard/resource authored
  // via agon_create is real (priced, positioned) but invisible in the UI's Design tab, which
  // renders from cardSet. hazard-plan/resource-plan already produce cardSet entries via the
  // same commandKernel.planBuild pipeline room-plan/delver-plan/warden-plan use; they just
  // never had MCP tool wrappers. This asserts the new wrappers actually produce a card.
  const harness = new McpServerHarness();
  try {
    await harness.initialize();

    const hazardOutDir = mkdtempSync(join(os.tmpdir(), "agon-mcp-hazard-plan-"));
    const hazardPlanResult = await harness.callTool("agon_hazard_plan", {
      hazard: ["affinity=fire;expression=push;proximityRadius=2"],
      runId: "run_mcp_hazard_plan_preview",
      createdAt: "2026-04-10T00:00:00.000Z",
      outDir: hazardOutDir,
    });
    assert.equal(hazardPlanResult.command, "hazard-plan");
    assert.equal(existsSync(join(hazardOutDir, "spec.json")), true);
    const hazardSpec = readJson(join(hazardOutDir, "spec.json"));
    const hazardCardSet = hazardSpec.plan?.hints?.cardSet || [];
    assert.equal(hazardCardSet.some((card) => card.type === "hazard"), true);

    const resourceOutDir = mkdtempSync(join(os.tmpdir(), "agon-mcp-resource-plan-"));
    const resourcePlanResult = await harness.callTool("agon_resource_plan", {
      resource: ["permanenceMode=consumable;vital=health;delta=2"],
      runId: "run_mcp_resource_plan_preview",
      createdAt: "2026-04-10T00:00:00.000Z",
      outDir: resourceOutDir,
    });
    assert.equal(resourcePlanResult.command, "resource-plan");
    assert.equal(existsSync(join(resourceOutDir, "spec.json")), true);
    const resourceSpec = readJson(join(resourceOutDir, "spec.json"));
    const resourceCardSet = resourceSpec.plan?.hints?.cardSet || [];
    assert.equal(resourceCardSet.some((card) => card.type === "resource"), true);
  } finally {
    await harness.close();
  }
});

// #1011: a misspelt argument used to be dropped and answered ok, so the caller could not tell.
test("mcp server refuses an argument no schema names, and does nothing", async () => {
  const harness = new McpServerHarness();
  const outDir = mkdtempSync(join(os.tmpdir(), "agon-mcp-unknown-"));
  try {
    await harness.initialize();
    const call = async (name, args) => (await harness.request("tools/call", { name, arguments: args }));
    const refused = await call("agon_create", { room: ["size=small;count=1"], budgetToken: 100, outDir });
    assert.equal(refused.isError, true);
    assert.equal(refused.structuredContent.ok, false);
    assert.match(refused.structuredContent.error, /^agon_create does not take budgetToken\. It takes: .*budgetTokens/);
    assert.deepEqual(readdirSync(outDir), []);
    assert.match((await call("agon_show_state", { runId: "x", tick: 3 })).structuredContent.error, /does not take tick/);
    assert.match((await call("agon_runs_list", { limit: 3 })).structuredContent.error, /It takes: no arguments\./);
  } finally {
    await harness.close();
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("mcp server exits when its stdin ends, even with no kill signal ever sent (Finding #2b)", async () => {
  // StdioServerTransport never listens for stdin "end" itself, so an orphaned server.mjs
  // (parent gone, no SIGTERM/SIGKILL ever delivered, e.g. a crashed harness) relied on the event
  // loop draining. server.mjs now exits explicitly on stdin end. This spawns a real server, closes
  // ONLY its stdin (deliberately never sends any signal, mirroring "parent died silently"), and
  // asserts the process exits on its own.
  const proc = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: { ...process.env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  try {
    await new Promise((resolveReady, rejectReady) => {
      proc.stdout.setEncoding("utf8");
      // The server is up once it responds to an initialize request over stdio.
      proc.stdout.on("data", (chunk) => {
        if (chunk.includes('"id":1')) resolveReady();
      });
      proc.once("error", rejectReady);
      proc.stdin.write(`${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1" } },
      })}\n`);
      setTimeout(() => rejectReady(new Error("server did not become ready")), 5000).unref();
    });

    const exited = new Promise((resolveExit) => proc.once("exit", (code, signal) => resolveExit({ code, signal })));
    proc.stdin.end();

    const result = await Promise.race([
      exited,
      new Promise((_, reject) => setTimeout(() => reject(new Error("server did not exit within 3s of stdin ending, with no signal ever sent — it would zombie forever")), 3000)),
    ]);
    assert.equal(result.signal, null);
    assert.equal(result.code, 0);
  } finally {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
  }
});

test("agon_sandbox_create omitting outDir defaults into a temp folder instead of crashing (createHandlerTool has no tool.command)", async () => {
  // agon_sandbox_create is built via createHandlerTool, which returns {name, description,
  // inputSchema, handler} — no `command` field. server.mjs's resolveDefaultOutDir does
  // join(SESSION_TEMP_ROOT, runId, tool.command) whenever outDir is omitted and runId is
  // given (the documented, normal usage pattern — see the outDir schema description: "When
  // omitted, the MCP server uses a writable temp folder and remembers it"). tool.command is
  // undefined for any createHandlerTool-based tool, and path.join throws on an undefined
  // argument — so every other MCP tool that omits outDir works, and this one throws.
  const harness = new McpServerHarness();
  try {
    await harness.initialize();

    const result = await harness.callTool("agon_sandbox_create", {
      budget: resolve(ROOT, "tests/fixtures/artifacts/budget-artifact-v1-basic.json"),
      runId: "run_mcp_sandbox_create_no_outdir",
    });
    assert.equal(result.command, "sandbox-create");
    assert.equal(typeof result.outDir, "string");
    assert.ok(result.outDir.length > 0);
    assert.equal(existsSync(join(result.outDir, "sandbox-session.json")), true);
  } finally {
    await harness.close();
  }
});

// ## Gap Registry — Uncovered MCP Tools (M7 scope boundary)
//
// This file is the authoritative MCP verification surface for the session.
// Tools verified working (M5): agon_schemas, agon_create (dry-run + full), agon_configure,
// agon_llm_plan, agon_room_plan, agon_delver_plan, agon_warden_plan, agon_show, agon_runs_list, agon_run, agon_inspect.
//
// The tool families below are uncovered at the MCP layer. Each requires fixture files or
// core-backed runs that do not yet exist, placing them outside the local-model permutation
// scope (complex async integration, multi-system coordination). They remain here as an
// explicit gap registry so the uncovered surface stays observable rather than implied.
//
// Simulation tools:
// - Permutation: agon_build with a fixture spec — confirm the MCP envelope returns a bundle ref and
//   the same artifact set as `agon build` on the CLI.
// - Permutation: agon_solve with --solver-fixture — confirm the MCP server returns the SolverResult
//   envelope deterministically (no network).
// - Permutation: agon_configurator with a level-gen + actors fixture — confirm the configurator
//   FSM result schema matches the CLI's `configurator` command.
// - Permutation: agon_budget against a fixed budget + price list — confirm the MCP receipt envelope
//   matches the CLI receipt envelope byte-for-byte except for ids/timestamps.
// - Permutation: agon_replay against a recorded tick-frames artifact — confirm parity with CLI
//   `replay` (replay-summary + replay-tick-frames present).
// - Permutation: agon_scenario with --from-run and a deterministic fixture — confirm scenario
//   chaining works from MCP without leaking temp paths.
//
// LLM tools:
// - Permutation: agon_llm with --fixture set — confirm fixture-backed text path returns the expected
//   payload schema and never opens a network socket.
// - Permutation: agon_ollama against a fixture path — confirm same envelope surface as agon_llm.
//
// Inspection tools:
// - Permutation: agon_diff between two recorded runs — confirm diff envelope contains a stable
//   shape (added/removed/changed) when both runs have run-step artifacts (covers GAP-3 boundary).
// - Permutation: agon_narrate against tick-frames + initial-state — confirm the narrative artifact
//   schema matches the CLI's `narrate` command.
//
// External adapters (must remain fixture-backed under test):
// - Permutation: agon_ipfs with --fixture — confirm payload envelope and no network.
// - Permutation: agon_ipfs_publish with --fixture-cid — confirm artifact map handling.
// - Permutation: agon_ipfs_load with --fixture-map — confirm the per-file fetch loop.
// - Permutation: agon_blockchain with --fixture-chain-id and --fixture-balance — confirm wallet
//   shape envelope.
// - Permutation: agon_blockchain_mint with --fixture-mint — confirm token id is echoed back.
// - Permutation: agon_blockchain_load with --fixture-load — confirm card payload round-trips.
//
// Test-tooling MCP surface (lowest priority — verifying the verifier):
// - Permutation: agon_test_list_suites — confirm the suite list matches the file system.
// - Permutation: agon_test_discover_patterns — confirm pattern discovery produces a deterministic
//   list for a fixed snapshot.
// - Permutation: agon_test_plan_from_change — confirm the plan envelope shape against a known diff.
// - Permutation: agon_test_run — confirm a single test invocation returns a stable status envelope.
// - Permutation: agon_test_scaffold_case — confirm the scaffolded test file matches an in-tree
//   golden.
// - Permutation: agon_test_insert_case — confirm idempotent insertion (re-running does not duplicate).
// - Permutation: agon_test_explain_failure — confirm the explanation envelope shape for a stub
//   failing test.
// - Permutation: agon_test_lint_structure — confirm the lint envelope shape against a known-good and
//   a known-bad fixture.
