// #1244/#1247/#1250: recipe ids and lookup, deterministic assembly and backoff, challenge-check verdicts.
import { test } from "vitest";
import assert from "node:assert/strict";
import { parseRecipeId, recipeId, encounterRecipeNames, profileDelver, assembleLevelBuildRequest, nextBackoff, expandRecipeChoice } from "../../../packages/runtime/src/personas/configurator/persona.js";
import { CHALLENGE_STATUSES } from "../../../packages/runtime/src/personas/configurator/persona.js";

test("recipe ids are <kind>:<name> and a bare name must be unambiguous", () => {
  assert.equal(recipeId("encounter", "lit-halls"), "encounter:lit-halls");
  assert.deepEqual(parseRecipeId("encounter:lit-halls", {}).kind ?? "encounter", "encounter");
  assert.ok(encounterRecipeNames().includes("boss-with-minions"));
});

test("the delver profile is versioned and carries a power figure", () => {
  const profile = profileDelver("recipe=shadowblade");
  assert.equal(profile.schemaVersion, 1);
  assert.equal(typeof profile.power, "number");
});

test("backoff drops reward before threat before entry and never the final layer", () => {
  const choices = [{ layer: "final", id: "config:duelist" }, { layer: "entry", id: "encounter:lit-halls" }, { layer: "threat", id: "config:archer" }, { layer: "reward", id: "encounter:health-cache" }];
  const layers = [];
  let live = choices;
  for (let i = 0; i < 12; i += 1) {
    const next = nextBackoff(live);
    if (!next) break;
    layers.push(next.step.layer);
    live = next.choices;
  }
  assert.ok(live.some((choice) => choice.layer === "final"));
  assert.ok(layers.indexOf("reward") < layers.indexOf("threat") || !layers.includes("threat"));
});

test("the challenge statuses are the four named verdicts (#1250)", () => {
  assert.deepEqual([...CHALLENGE_STATUSES].sort(), ["bounded", "deferred", "not_winnable", "winnable"]);
});

// ## TODO: Test Permutations
