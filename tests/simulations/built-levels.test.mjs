// Built levels (#1242): every level a model built and the catalogue stores replays with no model call
// and gives the same planId, inside its grade's budget.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { AGON_CLI, builtLevelArgs, loadBuiltLevels } from "../../packages/adapters-cli/src/cli/playtest-scenarios.mjs";

const levels = loadBuiltLevels();
const dir = mkdtempSync(join(tmpdir(), "built-levels-"));

test("the catalogue holds the model-built levels, with unique ids", () => {
  expect(levels.length).toBeGreaterThanOrEqual(8);
  expect(new Set(levels.map((level) => level.id)).size).toBe(levels.length);
});

test.each(levels.map((level) => [level.id, level]))("%s replays to the same plan", (_id, level) => {
  const choicesPath = join(dir, `${level.id}.json`);
  writeFileSync(choicesPath, JSON.stringify(level.choices));
  const out = JSON.parse(execFileSync("node", [AGON_CLI, ...builtLevelArgs(level, choicesPath), "--out-dir", join(dir, level.id)], { encoding: "utf8" }));
  expect(out.ok).toBe(true);
  expect(out.planId).toBe(level.planId);
  expect(out.spend.withinBudget).toBe(true);
}, 120_000);
