import { PERSONA_IDS, stampPersona } from "../_shared/persona-stamp.js";
import {
  BUDGET_ALLOCATION_SCHEMA,
  BUDGET_ARTIFACT_SCHEMA,
  BUDGET_RECEIPT_ARTIFACT_SCHEMA,
  PRICE_LIST_SCHEMA,
} from "../../contracts/artifacts.ts";

// The category → pool map has ONE origin, in budget-allocation.js beside the pools it names.
// This file declared it verbatim alongside incentive-model.js — the copy is why the `hazards`
// duplicate-key defect existed in two places at once.
import { POOL_ID_BY_SPEND_CATEGORY } from "./budget-allocation.js";

function isFiniteNumber(value) {
  return Number.isFinite(value);
}

function buildRef(artifact, fallbackSchema) {
  const meta = artifact?.meta;
  if (meta?.id && artifact?.schema && artifact?.schemaVersion) {
    return { id: meta.id, schema: artifact.schema, schemaVersion: artifact.schemaVersion };
  }
  return { id: meta?.id || "unknown", schema: fallbackSchema, schemaVersion: 1 };
}

export function normalizePriceItems(priceList) {
  const items = Array.isArray(priceList?.items) ? priceList.items : [];
  const map = new Map();
  items.forEach((item) => {
    if (typeof item?.id === "string" && typeof item?.kind === "string") {
      // Canonical shape: unitCost takes precedence over legacy costTokens field
      const rawCost = isFiniteNumber(item?.unitCost) ? item.unitCost
        : isFiniteNumber(item?.costTokens) ? item.costTokens
        : null;
      if (rawCost !== null && rawCost >= 0) {
        map.set(`${item.kind}:${item.id}`, {
          unitCost: rawCost,
          kind: item.kind,
          id: item.id,
          formula: item.formula || "linear",
        });
        return;
      }
    }
    if (typeof item?.key === "string" && isFiniteNumber(item?.unitCost)) {
      map.set(`legacy:${item.key}`, { unitCost: item.unitCost, kind: "legacy", id: item.key, formula: "linear" });
    }
  });
  return map;
}

export function buildPriceMap(priceList) {
  const normalized = normalizePriceItems(priceList);
  const map = new Map();
  for (const [key, entry] of normalized) {
    if (typeof key === "string" && key.includes(":") && !key.startsWith("legacy:")) {
      map.set(key, entry.unitCost);
    }
  }
  return map;
}

export function calculatePriceTotal(price, quantity) {
  const unitCost = isFiniteNumber(price?.unitCost) ? price.unitCost : 0;
  const q = normalizeQuantity(quantity);
  if (price?.formula === "quadratic") return unitCost * q * q;
  if (price?.formula === "triangular") return (unitCost * q * (q + 1)) / 2;
  return unitCost * q;
}

/**
 * #650: a lasting slot (emit, draw) stays on every turn, so keeping several on is what makes a kit
 * strong. The k-th lasting slot of one actor, cheapest first, costs k times its price; one slot is
 * unchanged. Takes each slot's own price and gives each its k, in the order given. The one rule behind
 * an actor's quote and its receipt lines (#1051).
 */
export function lastingSlotRanks(costs) {
  const ranks = new Array(costs.length);
  costs.map((cost, index) => ({ cost, index }))
    .sort((a, b) => a.cost - b.cost || a.index - b.index)
    .forEach(({ index }, position) => { ranks[index] = position + 1; });
  return ranks;
}

/**
 * #1051: charge the rule above on the receipt. A proposal marks every line of an actor's lasting
 * affinities (`detail.lasting`, with the `affinity` it belongs to) when the actor has more than one; the
 * marked lines of one affinity are its price at this list. Each line's total is multiplied by the
 * affinity's k, which the line then says (`detail.lastingRank`).
 */
function chargeLastingSlots(lineItems) {
  const byActor = new Map();
  for (const line of lineItems) {
    if (line.detail?.lasting !== true) continue;
    const actorId = line.subjectRef?.id;
    if (!byActor.has(actorId)) byActor.set(actorId, new Map());
    const slots = byActor.get(actorId);
    if (!slots.has(line.detail.affinity)) slots.set(line.detail.affinity, []);
    slots.get(line.detail.affinity).push(line);
  }
  for (const slots of byActor.values()) {
    const affinities = [...slots.values()];
    const ranks = lastingSlotRanks(affinities.map((lines) => lines.reduce((sum, line) => sum + line.totalCost, 0)));
    affinities.forEach((lines, index) => lines.forEach((line) => {
      line.totalCost *= ranks[index];
      line.detail = { ...line.detail, lastingRank: ranks[index] };
    }));
  }
}

function buildAllocationRef(allocation) {
  return allocation ? buildRef(allocation, BUDGET_ALLOCATION_SCHEMA) : undefined;
}

function buildAllocationAudit({ allocation, lineItems, errors }) {
  const pools = Array.isArray(allocation?.pools) ? allocation.pools : [];
  if (pools.length === 0) return undefined;

  const spendByPool = new Map(pools.map((pool) => [pool.id, 0]));
  lineItems.forEach((item) => {
    const poolId = POOL_ID_BY_SPEND_CATEGORY[item.category];
    if (!poolId) {
      item.status = "denied";
      errors.push(`Unattributed spend item: ${item.kind}:${item.id}`);
      return;
    }
    spendByPool.set(poolId, (spendByPool.get(poolId) || 0) + item.totalCost);
  });

  const poolStatuses = pools.map((pool) => {
    const capTokens = Number.isInteger(pool.tokens) ? pool.tokens : 0;
    const spentTokens = spendByPool.get(pool.id) || 0;
    const remainingTokens = capTokens - spentTokens;
    const status = remainingTokens >= 0 ? "approved" : "denied";
    if (status === "denied") {
      errors.push(`Pool ${pool.id} exceeds allocation: spent ${spentTokens}, cap ${capTokens}.`);
      lineItems.forEach((item) => {
        if (POOL_ID_BY_SPEND_CATEGORY[item.category] === pool.id) item.status = "denied";
      });
    }
    return {
      id: pool.id,
      capTokens,
      spentTokens,
      remainingTokens,
      status,
    };
  });

  return { poolStatuses };
}

function normalizeQuantity(value) {
  if (!isFiniteNumber(value)) return 1;
  return value <= 0 ? 1 : value;
}

function copyAttribution(item, lineItem) {
  if (typeof item?.category === "string") lineItem.category = item.category;
  if (item?.artifactRef != null) lineItem.artifactRef = item.artifactRef;
  if (item?.subjectRef != null) lineItem.subjectRef = item.subjectRef;
  if (item?.detail !== undefined) lineItem.detail = item.detail;
  return lineItem;
}

const REGEN_LINE = /^vital_(health|mana|stamina|durability)_regen_tick$/;

/**
 * #893 item 2 (#867): objectives are free, and the receipt lists them: one zero-cost line per
 * objective. Totals, status and every existing line are untouched; the input is not mutated.
 * A receipt that already lists an objective keeps one line for it.
 */
export function withObjectiveReceiptLines({ receipt, objectives } = {}) {
  if (!receipt || !Array.isArray(objectives) || objectives.length === 0) return receipt;
  const existing = new Set((receipt.lineItems || []).map((line) => line.id));
  const lines = objectives
    .filter((objective) => objective && typeof objective.id === "string" && !existing.has(`objective:${objective.id}`))
    .map((objective) => ({
      id: `objective:${objective.id}`,
      kind: "objective",
      quantity: 1,
      unitCost: 0,
      totalCost: 0,
      status: "approved",
      detail: { objectiveKind: objective.kind, required: objective.required !== false },
    }));
  return lines.length === 0 ? receipt : { ...receipt, lineItems: [...(receipt.lineItems || []), ...lines] };
}

/**
 * #976: the tokens spent on each element, `{ [elementId]: tokens }`: the sum of the receipt lines whose
 * `subjectRef` names it. Lines that name nobody are left out. No receipt gives `{}`: unknown, not free.
 */
export function readElementTokenCosts(receipt) {
  const totals = new Map();
  for (const line of Array.isArray(receipt?.lineItems) ? receipt.lineItems : []) {
    const id = line?.subjectRef?.id;
    if (typeof id !== "string" || !id || !Number.isFinite(line.totalCost)) continue;
    totals.set(id, (totals.get(id) ?? 0) + line.totalCost);
  }
  return Object.fromEntries(totals);
}

/**
 * The regen a receipt charged for above each vital's max: one entry per subject and vital,
 * `{ subjectId, category, vital, regen, usableRegen, wastedTokens }`. Empty when none.
 */
export function readWastedRegen(receipt) {
  const lineItems = Array.isArray(receipt?.lineItems) ? receipt.lineItems : [];
  return lineItems.flatMap((item) => {
    const vital = REGEN_LINE.exec(item?.id ?? "")?.[1];
    const usableRegen = item?.detail?.usableRegen;
    if (!vital || !Number.isInteger(usableRegen) || usableRegen >= item.quantity) return [];
    return [{
      subjectId: item.subjectRef?.id ?? null,
      category: item.category ?? null,
      vital,
      regen: item.quantity,
      usableRegen,
      wastedTokens: item.detail.wastedTokens ?? 0,
    }];
  });
}

export function validateSpendProposal({
  budget,
  priceList,
  proposal,
  allocation,
  meta,
  budgetRef,
  priceListRef,
  proposalRef,
} = {}) {
  const errors = [];
  const budgetTokens = budget?.budget?.tokens;
  const priceMap = normalizePriceItems(priceList);
  const items = Array.isArray(proposal?.items) ? proposal.items : [];

  const lineItems = items.map((item) => {
    const id = item?.id;
    const kind = item?.kind;
    const quantity = normalizeQuantity(item?.quantity);
    if (typeof id !== "string" || typeof kind !== "string") {
      errors.push(`Invalid proposal item: ${JSON.stringify(item)}`);
      return copyAttribution(item, {
        id: String(id || "unknown"),
        kind: String(kind || "unknown"),
        quantity,
        unitCost: 0,
        totalCost: 0,
        status: "denied",
      });
    }

    const key = `${kind}:${id}`;
    const legacyKey = `legacy:${id}`;
    const price = priceMap.get(key) || priceMap.get(legacyKey);
    if (!price) {
      errors.push(`Unknown price item: ${kind}:${id}`);
      return copyAttribution(item, {
        id,
        kind,
        quantity,
        unitCost: 0,
        totalCost: 0,
        status: "denied",
      });
    }

    const totalCost = calculatePriceTotal(price, quantity);
    const lineItem = {
      id,
      kind,
      quantity,
      unitCost: price.unitCost,
      totalCost,
      status: "approved",
    };
    copyAttribution(item, lineItem);
    // Regen bought above max: what the unusable part cost at this line's own formula.
    const usableRegen = item?.detail?.usableRegen;
    if (Number.isInteger(usableRegen) && usableRegen < quantity) {
      const usableCost = usableRegen > 0 ? calculatePriceTotal(price, usableRegen) : 0;
      lineItem.detail = { ...lineItem.detail, wastedTokens: totalCost - usableCost };
    }
    return lineItem;
  });

  chargeLastingSlots(lineItems);

  const totalCost = lineItems.reduce((sum, item) => sum + item.totalCost, 0);
  const remaining = isFiniteNumber(budgetTokens) ? budgetTokens - totalCost : 0;
  const allocationAudit = buildAllocationAudit({ allocation, lineItems, errors });

  let status = "approved";
  if (!Number.isInteger(budgetTokens)) {
    errors.push("Invalid budget tokens.");
    status = "denied";
  }

  const hasDenied = lineItems.some((item) => item.status !== "approved");
  if (hasDenied && status !== "denied") {
    status = allocation ? "denied" : lineItems.some((item) => item.status === "approved") ? "partial" : "denied";
  }

  if (status !== "denied" && Number.isInteger(budgetTokens) && totalCost > budgetTokens) {
    errors.push("Total cost exceeds budget.");
    status = "denied";
    lineItems.forEach((item) => {
      item.status = "denied";
    });
  }

  return {
    receipt: {
      schema: BUDGET_RECEIPT_ARTIFACT_SCHEMA,
      schemaVersion: 1,
      meta: stampPersona(meta, PERSONA_IDS.allocator),
      budgetRef: budgetRef || buildRef(budget, BUDGET_ARTIFACT_SCHEMA),
      priceListRef: priceListRef || buildRef(priceList, PRICE_LIST_SCHEMA),
      proposalRef,
      ...(allocation ? { allocationRef: buildAllocationRef(allocation) } : {}),
      status,
      totalCost,
      remaining,
      lineItems,
      ...(allocationAudit ? allocationAudit : {}),
    },
    errors: errors.length ? errors : undefined,
  };
}
