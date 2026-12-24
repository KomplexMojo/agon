/**
 * #1043 — an affinity a placed resource offers (#970) is priced as the grant it is, with the
 * free-floating premium (`resource_*`), and only once: the body carries the same affinity and mana.
 */
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const SPEND = "../../../packages/runtime/src/personas/allocator/spend-proposal.js";
const CLI = resolve(__dirname, "../../../packages/adapters-cli/src/cli/agon.mjs");
const FIRE = { kind: "fire", expression: "push", stacks: 2 };

/** A placed resource as the Configurator builds it: the body carries each affinity it offers, and its mana. */
const placed = (grants, mana = grants.reduce((sum, grant) => sum + (grant.mana ?? 0), 0)) => ({
  id: "res_1", category: "resource", normalizedMotivations: [],
  vitals: { durability: { current: 1, max: 1, regen: 0 }, mana: { current: mana, max: mana, regen: grants.reduce((sum, grant) => sum + (grant.manaRegen ?? 0), 0) } },
  affinities: grants.map(({ kind, expression, stacks, intensity }) => ({ kind, expression, stacks, ...(intensity ? { intensity } : {}) })),
  holdings: grants.map(({ kind, expression, stacks, mana: pool = 0, manaRegen = 0 }) => ({ id: `affinity:${kind}:${expression}`, kind: "affinity",
    affinity: kind, expression, stacks, mana: pool, manaRegen, claimedBy: null })),
});
const quantities = (proposal) => Object.fromEntries(proposal.items.filter((item) => item.subjectRef?.id === "res_1")
  .map((item) => [`${item.id}${item.detail?.affinity ? ` ${item.detail.affinity}` : ""}`, item.quantity]));

test("a placed affinity pickup is charged the resource ids, not an actor's", async () => {
  const { buildSpendProposal } = await import(SPEND);
  assert.deepEqual(quantities(buildSpendProposal({ actors: [placed([{ ...FIRE, mana: 20, manaRegen: 3 }])] })), {
    actor_spawn: 1, vital_durability_point: 1,
    resource_affinity_base: 1, resource_affinity_expression_externalize: 1,
    "resource_affinity_range fire:push": 2, "resource_affinity_intensity fire:push": 1,
    resource_vital_mana_point: 20, resource_vital_mana_regen_tick: 3,
  });
});

test("it is charged what the same resource spec is, plus the placed body", async () => {
  const { buildSpendProposal } = await import(SPEND);
  const grant = { ...FIRE, mana: 20, manaRegen: 3 };
  const spec = quantities(buildSpendProposal({ resources: [{ id: "res_1", affinity: grant }] }));
  assert.deepEqual(quantities(buildSpendProposal({ actors: [placed([grant])] })), { actor_spawn: 1, vital_durability_point: 1, ...spec });
});

test("two affinities pay each one's range and intensity, never the square of their sum", async () => {
  const { buildSpendProposal } = await import(SPEND);
  const lines = quantities(buildSpendProposal({ actors: [placed([FIRE, { kind: "water", expression: "emit", stacks: 3, intensity: 2 }])] }));
  assert.equal(lines["resource_affinity_range fire:push"], 2);
  assert.equal(lines["resource_affinity_range water:emit"], 3);
  assert.equal(lines["resource_affinity_intensity water:emit"], 2);
});

test("what the body has beyond the grant keeps the actor price", async () => {
  const { buildSpendProposal } = await import(SPEND);
  const body = placed([{ ...FIRE, mana: 20 }], 26);
  body.affinities.push({ kind: "light", expression: "emit", stacks: 1 });
  const lines = quantities(buildSpendProposal({ actors: [body] }));
  assert.equal(lines.vital_mana_point, 6);
  assert.equal(lines.resource_vital_mana_point, 20);
  assert.equal(lines.affinity_base, 1);
  assert.equal(lines["affinity_range light:emit"], 1);
});

test("a body that runs a granted affinity further than it grants is not free", async () => {
  const { buildSpendProposal } = await import(SPEND);
  const body = placed([FIRE]);
  body.affinities[0].stacks = 6;
  const lines = quantities(buildSpendProposal({ actors: [body] }));
  assert.equal(lines["resource_affinity_range fire:push"], 2, "the grant");
  assert.equal(lines["affinity_range fire:push"], 6, "and the body's own reach");
});

test("an affinity holding core derived from a defeat is not a purchase", async () => {
  const { buildSpendProposal } = await import(SPEND);
  const fallen = placed([FIRE]);
  delete fallen.holdings[0].stacks;
  const lines = quantities(buildSpendProposal({ actors: [fallen] }));
  assert.equal(lines.resource_affinity_base, undefined);
  assert.equal(lines.affinity_base, 1);
});

test("the receipt of a built level charges the issue's resource with the premium", () => {
  const work = mkdtempSync(join(tmpdir(), "agon-pickup-"));
  try {
    const built = spawnSync(process.execPath, [CLI, "resource-plan", "--budget-tokens", "5000", "--out-dir", work,
      "--resource", "permanenceMode=consumable;vital=health;delta=5;regen=2;affinity=fire;expression=push;stacks=1;mana=20"], { encoding: "utf8" });
    assert.equal(built.status, 0, built.stderr);
    const { lineItems, totalCost } = JSON.parse(readFileSync(join(work, "budget-receipt.json"), "utf8"));
    assert.deepEqual(Object.fromEntries(lineItems.map((line) => [line.id, line.totalCost])), {
      actor_spawn: 5, vital_durability_point: 1, resource_base: 5, resource_vital_health_regen_tick: 8,
      resource_affinity_base: 15, resource_affinity_range: 3, resource_affinity_intensity: 15,
      resource_affinity_expression_externalize: 53, resource_vital_mana_point: 40,
    });
    assert.equal(totalCost, 145);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

// ## TODO: Test Permutations
// - pull, emit and draw pickups use their own resource_affinity_expression_* id
// - a pickup already claimed when the level is priced again
