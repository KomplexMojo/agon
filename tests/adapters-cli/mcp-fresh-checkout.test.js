// #1195: the agon-cli server registered in .mcp.json starts in a checkout with no node_modules,
// as a new cloud session's is: the start command installs first, keeping stdout for the protocol.
const assert = require("node:assert/strict");
const { execFileSync, spawn } = require("node:child_process");
const { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const ROOT = resolve(__dirname, "../..");

test("the agon-cli MCP server starts from .mcp.json in a fresh clone", async () => {
  const clone = mkdtempSync(join(tmpdir(), "agon-fresh-"));
  try {
    execFileSync("git", ["clone", "--quiet", "--no-hardlinks", ROOT, clone]);
    // The registration under test is the working tree's, committed or not.
    copyFileSync(join(ROOT, ".mcp.json"), join(clone, ".mcp.json"));
    assert.ok(!existsSync(join(clone, "node_modules")));
    const server = JSON.parse(readFileSync(join(clone, ".mcp.json"), "utf8")).mcpServers["agon-cli"];
    const child = spawn(server.command, server.args, { cwd: clone, env: { ...process.env, ...server.env }, detached: true });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    try {
      const reply = await new Promise((done, fail) => {
        let stdout = "";
        child.stdout.on("data", (chunk) => {
          stdout += chunk;
          if (stdout.includes("\n")) done(stdout.split("\n")[0]);
        });
        child.on("exit", (code) => fail(new Error(`server exited ${code}: ${stderr.slice(-600)}`)));
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize",
          params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "0" } } })}\n`);
      });
      assert.equal(JSON.parse(reply).result.serverInfo.name, "agon-cli");
    } finally {
      // A server that failed to start has no process group left to stop.
      if (child.exitCode === null) process.kill(-child.pid);
    }
  } finally {
    rmSync(clone, { recursive: true, force: true });
  }
}, 180_000);
