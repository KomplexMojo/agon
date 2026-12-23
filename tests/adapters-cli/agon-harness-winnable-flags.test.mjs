import assert from "node:assert/strict";
import { HARNESS_AUTHOR_PARAMETERS } from "../../packages/adapters-cli/src/adapters/harness/index.js";
import { authoringProperties } from "../../packages/adapters-cli/src/mcp/tools/authoring.mjs";

/** #304 — a harness model is not offered the winnable check: its verdict has no place for the report. */
test("agon_create offers the winnable flags and the harness's version of it does not", () => {
  for (const key of ["checkWinnable", "requireWinnable"]) {
    assert.ok(authoringProperties[key]);
    assert.equal(Object.hasOwn(HARNESS_AUTHOR_PARAMETERS.properties, key), false);
  }
});
