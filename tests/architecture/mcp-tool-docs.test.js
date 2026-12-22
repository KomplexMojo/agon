// packages/adapters-cli/src/mcp/README.md documents every agon_* tool the MCP server
// registers, in its Tool Index and in the Overview's stated tool count. A tool landing
// in packages/adapters-cli/src/mcp/tools/*.mjs without a matching row is exactly the kind
// of drift that leaves the agon-tools skill routing to a doc that no longer matches the
// server — this guard makes that drift fail the suite instead of going unnoticed.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

const TOOLS_DIR = "packages/adapters-cli/src/mcp/tools";
const README = "packages/adapters-cli/src/mcp/README.md";

function sourceTools() {
  const names = new Set();
  for (const file of readdirSync(new URL(`../../${TOOLS_DIR}`, import.meta.url))) {
    if (!file.endsWith(".mjs")) continue;
    const source = read(`${TOOLS_DIR}/${file}`);
    for (const m of source.matchAll(/name:\s*["'](agon_[a-zA-Z_]+)["']/g)) names.add(m[1]);
  }
  return names;
}

function readmeToolIndex() {
  const doc = read(README);
  const start = doc.indexOf("## Tool Index");
  const end = doc.indexOf("## Tool Groups");
  expect(start, "README has no '## Tool Index' heading").not.toBe(-1);
  expect(end, "README has no '## Tool Groups' heading after Tool Index").not.toBe(-1);
  const section = doc.slice(start, end);
  return new Set([...section.matchAll(/agon_[a-zA-Z_]+/g)].map((m) => m[0]));
}

function readmeToolCount() {
  const doc = read(README);
  const m = doc.match(/Tool count:\s*`?(\d+)`?/);
  return m ? Number(m[1]) : null;
}

describe("agon-cli MCP tool docs", () => {
  it("documents every registered tool in the Tool Index", () => {
    const registered = sourceTools();
    const documented = readmeToolIndex();
    const missing = [...registered].filter((name) => !documented.has(name)).sort();
    expect(
      missing,
      `Tool(s) registered in ${TOOLS_DIR}/*.mjs but missing from ${README}'s Tool Index: ${missing.join(", ")}. ` +
        "Add a row for each (and update any skill or CLAUDE.md pointing at this doc) in the same diff that added the tool.",
    ).toEqual([]);
  });

  it("states the correct tool count in the Overview", () => {
    const registered = sourceTools();
    const stated = readmeToolCount();
    expect(stated, `${README} has no 'Tool count: N' line in its Overview`).not.toBeNull();
    expect(
      stated,
      `${README} says "Tool count: ${stated}" but ${registered.size} tools are registered. ` +
        "Update the Overview line in the same diff that added or removed a tool.",
    ).toBe(registered.size);
  });
});
