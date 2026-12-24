/**
 * #1051 — one price for one character: what the character sheet quotes is what a level's receipt
 * charges, whatever affinities the character holds (each once). The receipt left out the surcharge for several always-on
 * affinities (#650), so the kits it was meant to make dear stayed cheap in a real level.
 */
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const P = "../../../packages/runtime/src/personas/";
const CLI = resolve(__dirname, "../../../packages/adapters-cli/src/cli/agon.mjs");
const CLOCK = () => "2026-12-23T00:00:00.000Z";
const VITALS = { health: { max: 20, regen: 1 }, mana: { max: 48, regen: 9 }, stamina: { max: 30, regen: 3 }, durability: { max: 10, regen: 1 } };

async function pricers() {
  const { createAllocatorPersona, evaluateConfiguratorSpend } = await import(`${P}allocator/persona.js`);
  const { createConfiguratorPersona } = await import(`${P}configurator/persona.js`);
  const { normalizeMotivations } = createConfiguratorPersona({ clock: CLOCK });
  const allocator = createAllocatorPersona({ clock: CLOCK, normalizeMotivations });
  return {
    sheet: (actor) => allocator.pricing.quoteActor(actor).cost,
    receipt: (actors) => evaluateConfiguratorSpend({ actors, normalizeMotivations, priceList: allocator.pricing.priceList(),
      layout: { budgetScaffold: true }, budget: { budget: { tokens: 1_000_000 } } }).receipt,
    tokenCosts: allocator.elementTokenCosts,
  };
}

const pair = (key, stacks = 1, intensity = 1) => ({ kind: key.split(":")[0], expression: key.split(":")[1], stacks, intensity });
const hero = (affinities, more = {}) => ({ id: "hero", category: "delver", vitals: VITALS, motivations: ["user_controlled"], affinities, ...more });

test("the sheet and the receipt agree on the issue's kits", async () => {
  const { sheet, receipt } = await pricers();
  for (const [keys, expected] of [
    [["fire:emit"], 216],
    [["fire:emit", "water:emit"], 310],
    [["fire:emit", "water:draw"], 310],
    [["fire:emit", "water:emit", "dark:emit"], 451],
  ]) {
    const actor = hero(keys.map((key) => pair(key)));
    assert.equal(sheet(actor), expected, `sheet: ${keys}`);
    assert.equal(receipt([actor]).totalCost, expected, `receipt: ${keys}`);
  }
});

test("they agree over 400 characters of every kind, expression, range, intensity, motivation and vital", async () => {
  const { AFFINITY_KINDS, AFFINITY_EXPRESSIONS } = await import("../../../packages/runtime/src/contracts/domain-constants.js");
  const { sheet, receipt, tokenCosts } = await pricers();
  let state = 1051;
  const pick = (count) => { state = (state * 48271) % 2147483647; return state % count; };
  const actors = Array.from({ length: 400 }, (_, index) => {
    const keys = new Set(Array.from({ length: pick(7) }, () => `${AFFINITY_KINDS[pick(AFFINITY_KINDS.length)]}:${AFFINITY_EXPRESSIONS[pick(AFFINITY_EXPRESSIONS.length)]}`));
    return hero([...keys].map((key) => pair(key, 1 + pick(5), 1 + pick(4))), {
      id: `c${index}`,
      category: index % 2 ? "warden" : "delver",
      motivations: [["user_controlled"], ["attacking"], ["defending"], ["patrolling"]][pick(4)],
      vitals: Object.fromEntries(Object.keys(VITALS).map((key) => [key, { max: 1 + pick(90), regen: pick(12) }])),
      ...(pick(3) === 0 ? { temperament: 1 + pick(3) } : {}),
    });
  });
  const lasting = actors.filter(({ affinities }) => affinities.filter(({ expression }) => ["emit", "draw"].includes(expression)).length > 1);
  assert.ok(lasting.length > 100, `${lasting.length} characters hold several always-on affinities`);
  // All in one receipt, so an actor's surcharge can't leak into another's.
  const charged = tokenCosts(receipt(actors));
  for (const actor of actors) assert.equal(charged[actor.id], sheet(actor), JSON.stringify(actor));
});

test("each surcharged line says which slot it is, and its lines add up", async () => {
  const { receipt } = await pricers();
  const { lineItems } = receipt([hero([pair("dark:emit", 3), pair("fire:emit"), pair("water:push", 2)])]);
  const lines = (key) => lineItems.filter((line) => line.detail?.affinity === key);
  const total = (key) => lines(key).reduce((sum, line) => sum + line.totalCost, 0);
  assert.deepEqual([...new Set(lines("fire:emit").map((line) => line.detail.lastingRank))], [1], "the cheapest is at its own price");
  assert.deepEqual([...new Set(lines("dark:emit").map((line) => line.detail.lastingRank))], [2]);
  assert.ok(lines("water:push").every((line) => line.detail.lastingRank === undefined), "a cast slot is never surcharged");
  assert.equal(total("fire:emit"), 47);
  assert.equal(total("dark:emit"), (47 + 2 * (9 - 1)) * 2);
});

test("a hazard holding two emits is priced as its card is, with no surcharge (#281)", async () => {
  const { receipt } = await pricers();
  const held = hero([pair("fire:emit"), pair("water:emit")], { id: "h", category: "hazard", motivations: [] });
  const { lineItems } = receipt([held]);
  assert.ok(lineItems.every((line) => line.detail?.lasting === undefined));
  assert.equal(lineItems.filter((line) => line.kind === "affinity").reduce((sum, line) => sum + line.totalCost, 0), 2 * 47);
});

test("a level built by agon create stamps the sheet's price", async () => {
  const { sheet } = await pricers();
  const work = mkdtempSync(join(tmpdir(), "agon-one-price-"));
  try {
    const built = spawnSync(process.execPath, [CLI, "create", "--room", "size=large;count=1", "--seed", "3", "--budget-tokens", "90000", "--out-dir", work,
      "--delver", "count=1;id=hero;affinity=fire;affinities=fire:emit:1,water:emit:1;equip=fire:emit,water:emit;motivation=user_controlled;vitals=health:20:1,mana:48:9,stamina:30:3,durability:10:1"],
    { encoding: "utf8" });
    assert.equal(built.status, 0, built.stderr);
    const { presentation } = JSON.parse(readFileSync(join(work, "initial-state.json"), "utf8"));
    assert.equal(presentation["hero-1"].tokenCost, sheet(hero([pair("fire:emit"), pair("water:emit")])));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

// ## TODO: Test Permutations
// - a price list whose range and intensity units change which slot is cheapest
