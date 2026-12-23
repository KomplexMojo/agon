/**
 * The character sheet: the model behind a screen where a player configures their own delver.
 *
 * It holds the choices and the cursor and nothing else. What a choice costs is the Allocator's
 * (`pricing.quoteActor`); what is allowed (kinds, expressions, motivations, the viability floor,
 * slot limits) is read from the shared constants. The sheet turns a screen's keys into edits
 * (`apply`), describes what to draw (`view`), and writes the result as the same `--delver` spec
 * `agon create` takes (`spec`), so the level is still authored and priced by the personas.
 *
 * A terminal, a browser page and a phone all draw `view()` and send the same intents.
 * The sheet is built for a delver; the row builders take the actor kind so wardens, hazards and
 * resources can add theirs.
 */
import { AFFINITY_EXPRESSIONS, AFFINITY_KINDS, ACTOR_VIABILITY_FLOOR, DEFAULT_DELVER_LANTERN, PRESET_AFFINITY_SLOTS } from "../contracts/domain-constants.js";
import { GAME_VITAL_KEYS } from "../contracts/game-vocabulary.js";
import { createAllocatorPersona } from "../personas/allocator/persona.js";
import { createConfiguratorPersona } from "../personas/configurator/persona.js";
import { DEFAULT_MESSAGES, formatMessage, msg } from "../controls/message-catalogue.js";
import { helpTopics, wordHelpTopics } from "../controls/help-model.js";
import { UNUSED_CLOCK } from "../personas/_shared/require-clock.js";
import { MAX_AFFINITY_SLOTS } from "../../../core-ts/src/state/actor-inventory.ts";
import { affinityRole, hasAttackOption } from "../../../core-ts/src/state/affinity-table.ts";
import { isLastingAffinityExpression } from "../../../core-ts/src/rules/actor-upkeep.ts";

export const SHEET_INTENT = Object.freeze({
  UP: "up", DOWN: "down", LEFT: "left", RIGHT: "right",
  INC: "inc", DEC: "dec", INC_BIG: "incBig", DEC_BIG: "decBig",
  CLEAR_SLOT: "clearSlot", RESET: "reset", CONFIRM: "confirm", CANCEL: "cancel",
  // #717: step through the Configurator's configuration recipes; each loads into the sheet.
  NEXT_RECIPE: "nextRecipe", PREV_RECIPE: "prevRecipe",
});

/** #822: what each intent does, for `help()`. */
const SHEET_HELP_TOPICS = helpTopics({
  sheetCursor: [SHEET_INTENT.UP, SHEET_INTENT.DOWN, SHEET_INTENT.LEFT, SHEET_INTENT.RIGHT],
  sheetChange: [SHEET_INTENT.INC, SHEET_INTENT.DEC, SHEET_INTENT.INC_BIG, SHEET_INTENT.DEC_BIG],
  sheetRecipe: [SHEET_INTENT.NEXT_RECIPE, SHEET_INTENT.PREV_RECIPE],
  sheetClear: [SHEET_INTENT.CLEAR_SLOT],
  sheetReset: [SHEET_INTENT.RESET],
  sheetConfirm: [SHEET_INTENT.CONFIRM],
  sheetCancel: [SHEET_INTENT.CANCEL],
});
/** #822: the rule notes `view().notes` words, by the row or label each explains. */
const SHEET_NOTES = Object.freeze(["motivation", "affinities", "pack", "minions", "mana", "attack", "defence", "support", "prices"]);

const BIG_STEP = 5;
/** Affinity rows on the sheet: the equipped slots, then the pack (more when a spec packs more than fit). */
export const SHEET_AFFINITY_ROWS = 6;
export const SLOT_FIELDS = Object.freeze(["kind", "expression", "range", "intensity"]);
export const VITAL_FIELDS = Object.freeze(["max", "regen"]);
export const MINION_FIELDS = Object.freeze(["role"]);
/** Fields that hold a number (− and + change them); the rest are choices a tap steps through. */
export const NUMERIC_FIELDS = Object.freeze(["range", "intensity", "max", "regen"]);
/** What a slot's kind can be set to: no affinity, or any kind (none of them is a default). */
export const SLOT_KIND_CHOICES = Object.freeze(["none", ...AFFINITY_KINDS]);

// An empty slot still shows its other fields, at these values, ready for a kind to be chosen.
const blankSlot = () => ({ kind: null, expression: AFFINITY_EXPRESSIONS[0], range: 1, intensity: 1 });
const held = (slot) => Boolean(slot?.kind);

function cycle(list, current, step) {
  const at = Math.max(0, list.indexOf(current));
  return list[(at + step + list.length * 4) % list.length];
}

const clone = (value) => JSON.parse(JSON.stringify(value));

/** The tuples of a `--delver` spec's `affinities=`, `equip=`, `vitals=`, `slots=` and `minions=` fields. */
export function sheetChoicesFromSpec(spec) {
  const fields = new Map();
  String(spec || "").split(";").forEach((segment) => {
    const at = segment.indexOf("=");
    if (at > 0) fields.set(segment.slice(0, at).trim().toLowerCase(), segment.slice(at + 1).trim());
  });
  const held = [];
  String(fields.get("affinities") || "").split(",").filter(Boolean).forEach((entry) => {
    const [kind, expression, range, intensity] = entry.trim().toLowerCase().split(":");
    held.push({ kind, expression, range: Number(range) || 1, intensity: Number(intensity) || 1 });
  });
  // Every slot you hold starts equipped (Darren, 2026-10-29), unless the spec's `equip=` says which are:
  // then the rest stay in the pack, as `agon create` reads it (#1052, Darren, 2026-12-23).
  const equipKeys = String(fields.get("equip") || "").split(",").map((entry) => entry.trim().toLowerCase().split(":").slice(0, 2).join(":"));
  const listed = (slot) => equipKeys.includes(`${slot.kind}:${slot.expression}`);
  const at = (slot) => equipKeys.indexOf(`${slot.kind}:${slot.expression}`);
  const named = held.filter(listed).sort((a, b) => at(a) - at(b));
  const ready = named.length > 0 ? named : held;
  const equipped = ready.slice(0, MAX_AFFINITY_SLOTS);
  const pack = held.filter((slot) => !equipped.includes(slot));
  const slots = [...equipped, ...Array.from({ length: MAX_AFFINITY_SLOTS - equipped.length }, () => null), ...pack];
  const vitals = {};
  GAME_VITAL_KEYS.forEach((key) => { vitals[key] = { max: ACTOR_VIABILITY_FLOOR[key]?.max ?? 10, regen: ACTOR_VIABILITY_FLOOR[key]?.regen ?? 1 }; });
  String(fields.get("vitals") || "").split(",").filter(Boolean).forEach((entry) => {
    const parts = entry.split(":");
    const key = parts[0];
    if (!vitals[key]) return;
    const numbers = parts.slice(1).map(Number);
    vitals[key] = numbers.length >= 3 ? { max: numbers[1], regen: numbers[2] } : { max: numbers[0], regen: numbers[1] };
  });
  const minions = String(fields.get("minions") || "").split("+").map((role) => role.trim()).filter(Boolean);
  return { slots, vitals, minions };
}

/** The caller's figure, else the delver pool of the Allocator's reference budget. */
function allowanceFor(requested, allocator) {
  if (Number.isFinite(requested)) return requested;
  const reference = allocator.pricing.levelAuthoring().referenceBudgetTokens;
  return allocator.pricing.budgetPools({ budgetTokens: reference }).pools.find((pool) => pool.id === "delver").tokens;
}

/**
 * @param {{ spec?: string, budgetTokens?: number, id?: string, lantern?: boolean, messages?: object }} options
 *   `spec` is the starting character (a scenario's own delver, `minions=` included); `budgetTokens`
 *   is what the Allocator allots this character and its minions (the delver pool of the level it
 *   joins); `id` is the actor id written into the spec; `lantern: false` (#907) starts a blank sheet
 *   without the default pocket lantern (`DEFAULT_DELVER_LANTERN`); `messages` re-words the notes and the help (#822), as for the
 *   game controller.
 */
export function createCharacterSheet({ spec = "", budgetTokens: requested, id = "hero", lantern = true, messages = null } = {}) {
  const catalogue = messages ? { ...DEFAULT_MESSAGES, ...messages } : DEFAULT_MESSAGES;
  const notes = Object.freeze(Object.fromEntries(SHEET_NOTES.map((id) => [id, formatMessage(msg(`sheet.note.${id}`), catalogue)])));
  const configurator = createConfiguratorPersona({ clock: UNUSED_CLOCK });
  const allocator = createAllocatorPersona({ clock: UNUSED_CLOCK, normalizeMotivations: configurator.normalizeMotivations });
  // What the Allocator allots a delver: the caller's figure (a level's own delver pool), else the
  // delver pool of the Allocator's reference budget. Never "no limit".
  const allowance = allowanceFor(requested, allocator);
  const roleChoices = ["none", ...configurator.retinueRoles()];
  const parsed = sheetChoicesFromSpec(spec);
  // #907: a blank sheet starts with a pocket lantern equipped. A spec that is written (even one with no
  // affinities, as when the lantern was unequipped) opens as written, and `lantern: false` opts out.
  if (lantern && !String(spec).trim()) parsed.slots[0] = { ...DEFAULT_DELVER_LANTERN };
  const initial = { ...parsed, minions: parsed.minions.filter((role) => roleChoices.includes(role) && role !== "none") };
  let choices = clone(initial);
  const cursor = { row: 0, field: 0 };
  // #717: the recipe last loaded (null: the starting character); `recipeChoices` is what it was
  // loaded as, so the view can say when the sheet has been edited since.
  const recipeNames = configurator.configurationRecipeNames();
  let recipe = null;
  let recipeChoices = null;

  // Darren, 2026-10-30: the first MAX_AFFINITY_SLOTS rows are the equipped slots, ready at once;
  // the rest are the pack, carried and swapped in for a turn in play. A row set to none is not bought.
  const slotRows = () => Array.from({ length: Math.max(SHEET_AFFINITY_ROWS, choices.slots.length) }, (_, index) => ({ kind: "slot", index }));
  const slotsBought = () => PRESET_AFFINITY_SLOTS.delver;
  const isPacked = (index) => index >= MAX_AFFINITY_SLOTS;
  const equippedSlots = () => choices.slots.slice(0, MAX_AFFINITY_SLOTS).filter(held);
  // Minions: each one picked so far, then one more row (set to none) to add another. The
  // allowance is the only limit.
  const minionRows = () => Array.from({ length: choices.minions.length + 1 }, (_, index) => ({ kind: "minion", index }));
  const rows = () => [...slotRows(), ...GAME_VITAL_KEYS.map((key) => ({ kind: "vital", key })), ...minionRows()];
  const fieldsOf = (row) => (row.kind === "slot" ? SLOT_FIELDS : row.kind === "minion" ? MINION_FIELDS : VITAL_FIELDS);

  // What a held slot spends in mana, as core charges it: an emit or draw pays twice its matching
  // cast (#901) every tick it is on; a push or pull pays its cast price
  // (base × intensity² × r(r+1)/2) each time it is cast.
  function manaCost(slot) {
    if (isLastingAffinityExpression(slot.expression)) {
      return { amount: configurator.resolveAffinityUpkeep({ kind: slot.kind, expression: slot.expression, stacks: slot.range, intensity: slot.intensity }), per: "tick" };
    }
    const amount = configurator.resolveAffinityManaCost({ kind: slot.kind, expression: slot.expression, stacks: slot.range, intensity: slot.intensity });
    return Number.isFinite(amount) ? { amount, per: "cast" } : null;
  }
  // Above max mana it can never be paid: an emit stays off, a cast is never made.
  const withReach = (mana) => (mana ? { ...mana, overMax: mana.amount > choices.vitals.mana.max } : null);

  // How far a tap takes a held slot's range or intensity before it loops back to 1 (Darren,
  // 2026-10-30). Core caps neither; what stops them in play is mana (core never pays a cost above
  // max mana, so a larger value is never cast or never stays on) and the allowance. The limit is
  // the largest value whose mana still fits max mana and whose total still fits the allowance.
  const TAP_CEILING = 99;
  function tapLimit(index, name) {
    const slot = choices.slots[index];
    if (!held(slot)) return 1;
    const kept = slot[name];
    let limit = 1;
    for (let value = 2; value <= TAP_CEILING; value += 1) {
      slot[name] = value;
      const mana = manaCost(slot);
      if (!mana || mana.amount > choices.vitals.mana.max || spent() > allowance) break;
      limit = value;
    }
    slot[name] = kept;
    return limit;
  }

  // The minions as the build composes them (the Configurator's retinue for this delver), so the
  // sheet prices exactly what `agon create` adds.
  function composedMinions() {
    if (choices.minions.length === 0) return { minions: [], roles: [], notes: [] };
    const owned = choices.slots.filter(held);
    const equipped = equippedSlots()[0];
    const leader = {
      id: `${id}-1`,
      category: "delver",
      defeatVital: "health",
      motivations: ["user_controlled"],
      affinities: owned.map((slot) => ({ kind: slot.kind, expression: slot.expression, stacks: slot.range, intensity: slot.intensity })),
      ...(equipped ? { activeAffinityKey: `${equipped.kind}:${equipped.expression}` } : {}),
    };
    return configurator.composeRetinue({ leader, size: choices.minions.length, roles: choices.minions, category: "delver" });
  }

  function minionQuote(minion) {
    const vitals = {};
    Object.entries(minion.vitals).forEach(([key, vital]) => { vitals[key] = { max: vital.max, regen: vital.regen }; });
    return allocator.pricing.quoteActor({ type: "delver", vitals, affinities: minion.affinities, affinitySlots: 1, motivations: minion.motivations });
  }

  function entry() {
    const vitals = {};
    GAME_VITAL_KEYS.forEach((key) => { vitals[key] = { ...choices.vitals[key] }; });
    return {
      type: "delver",
      vitals,
      affinities: choices.slots.filter(held).map((slot) => ({ kind: slot.kind, expression: slot.expression, stacks: slot.range, intensity: slot.intensity })),
      affinitySlots: slotsBought(),
      motivations: ["user_controlled"],
    };
  }

  function priced() {
    const quote = allocator.pricing.quoteActor(entry());
    const items = quote.detail?.lineItems ?? [];
    const price = (label) => items.find((item) => item.label === label)?.spendTokens ?? 0;
    const affinityItems = items.filter((item) => item.category === "affinity");
    const filled = choices.slots.map((slot, index) => (held(slot) ? index : -1)).filter((index) => index >= 0);
    return {
      quote,
      motivation: price("motivation:user_controlled"),
      slot: (index) => affinityItems[filled.indexOf(index)]?.spendTokens ?? 0,
      vital: (key, field) => price(`${key} ${field}`),
    };
  }

  function problems(total, retinue) {
    const found = [];
    retinue.notes.forEach((note) => found.push(`Minions: ${note}.`));
    const seen = new Set();
    choices.slots.filter(held).forEach((slot) => {
      const key = `${slot.kind} ${slot.expression}`;
      if (seen.has(key)) found.push(`${key} is held twice; change one slot.`);
      seen.add(key);
    });
    Object.entries(ACTOR_VIABILITY_FLOOR).forEach(([key, floor]) => {
      const vital = choices.vitals[key];
      if (vital.max < floor.max || vital.regen < floor.regen) found.push(`${key} needs max ${floor.max}+ and regen ${floor.regen}+.`);
    });
    if (total > allowance) found.push(`${total - allowance} tokens over the allowance.`);
    return found;
  }

  // What the character and its minions cost together.
  function spent() {
    return priced().quote.cost + composedMinions().minions.reduce((sum, minion) => sum + minionQuote(minion).cost, 0);
  }

  function view() {
    const cost = priced();
    const retinue = composedMinions();
    const minionPrices = retinue.minions.map((minion) => minionQuote(minion).cost);
    const total = cost.quote.cost + minionPrices.reduce((sum, price) => sum + price, 0);
    // Which composed minion each picked role became: the retinue keeps the order and leaves out
    // a role this delver cannot fill.
    const composedAt = [];
    let next = 0;
    choices.minions.forEach((role, index) => {
      if (retinue.roles[next]?.role === role) { composedAt[index] = next; next += 1; }
    });
    const list = rows().map((row, rowIndex) => {
      const active = rowIndex === cursor.row;
      if (row.kind === "slot") {
        const slot = choices.slots[row.index] ?? blankSlot();
        return {
          id: `slot-${row.index + 1}`, kind: "slot", label: `${row.index + 1}`, active, empty: !held(slot),
          ...(isPacked(row.index) ? { packed: true } : {}),
          fields: [
            { name: "kind", value: slot.kind ?? "none" }, { name: "expression", value: slot.expression },
            { name: "range", value: slot.range, ...(held(slot) ? { limit: tapLimit(row.index, "range") } : {}) },
            { name: "intensity", value: slot.intensity, ...(held(slot) ? { limit: tapLimit(row.index, "intensity") } : {}) },
          ],
          // attack / defence / support, from the affinity table; null for an empty slot.
          role: held(slot) ? affinityRole(slot.kind, slot.expression) : null,
          // A guide, not a price: the mana the slot spends, per tick while on or per cast.
          mana: held(slot) ? withReach(manaCost(slot)) : null,
          price: held(slot) ? cost.slot(row.index) : 0,
        };
      }
      if (row.kind === "minion") {
        const role = choices.minions[row.index] ?? "none";
        const at = composedAt[row.index] ?? -1;
        const affinity = at >= 0 ? retinue.minions[at].affinities?.[0] : null;
        return {
          id: `minion-${row.index + 1}`, kind: "minion", label: `${row.index + 1}`, active, empty: role === "none",
          fields: [{ name: "role", value: role }],
          loadout: affinity ? `${affinity.kind} ${affinity.expression} r${affinity.stacks}` : null,
          price: at >= 0 ? minionPrices[at] : 0,
        };
      }
      const vital = choices.vitals[row.key];
      return {
        id: `vital-${row.key}`, kind: "vital", label: row.key, active,
        fields: [{ name: "max", value: vital.max }, { name: "regen", value: vital.regen }],
        price: cost.vital(row.key, "max") + cost.vital(row.key, "regen"),
      };
    });
    const found = problems(total, retinue);
    return {
      rows: list,
      cursor: { ...cursor },
      // Whether − and + mean anything for the field under the cursor.
      cursorNumeric: NUMERIC_FIELDS.includes(fieldsOf(rows()[cursor.row])[cursor.field]),
      motivation: { name: "user_controlled", price: cost.motivation },
      // What every emit and draw costs together each tick, against the mana regen bought.
      manaPerTick: list.reduce((sum, row) => sum + (row.mana?.per === "tick" && !row.packed ? row.mana.amount : 0), 0),
      total,
      allowance,
      remaining: allowance - total,
      problems: found.concat(cost.quote.errors ?? []),
      // Not a block (restoring-only characters are allowed): a heads-up that nothing held can harm.
      warnings: hasAttackOption(choices.slots.filter(held)) ? [] : ["No attack option: nothing held can harm a target."],
      ok: found.length === 0 && !cost.quote.errors,
      slotCount: slotsBought(),
      equipSlots: MAX_AFFINITY_SLOTS,
      choices: { kind: SLOT_KIND_CHOICES, expression: AFFINITY_EXPRESSIONS, role: roleChoices },
      minions: [...choices.minions],
      // #717: the recipe loaded (null: none), whether the sheet was changed since, and the choices.
      recipe: recipe === null ? null : {
        name: recipe,
        title: configurator.configurationRecipe(recipe).title,
        description: configurator.configurationRecipe(recipe).description,
        edited: JSON.stringify({ slots: choices.slots, vitals: choices.vitals }) !== recipeChoices,
      },
      recipes: recipeNames,
      // #822: the rules behind the rows, in words with no key named, by the row or label each explains.
      notes,
    };
  }

  function slotAt(index) {
    choices.slots[index] = choices.slots[index] ?? blankSlot();
    return choices.slots[index];
  }
  const kindOf = (choice) => (choice === "none" ? null : choice);

  function change(step) {
    const row = rows()[cursor.row];
    const name = fieldsOf(row)[cursor.field];
    if (row.kind === "vital") {
      const vital = choices.vitals[row.key];
      vital[name] = Math.max(name === "max" ? 1 : 0, vital[name] + step);
      return;
    }
    if (row.kind === "minion") {
      const next = cycle(roleChoices, choices.minions[row.index] ?? "none", Math.sign(step));
      // none takes the minion out; the rest close up.
      if (next === "none") choices.minions.splice(row.index, 1);
      else choices.minions[row.index] = next;
      cursor.row = Math.min(cursor.row, rows().length - 1);
      return;
    }
    const slot = slotAt(row.index);
    const sign = Math.sign(step);
    if (name === "kind") slot.kind = kindOf(cycle(SLOT_KIND_CHOICES, slot.kind ?? "none", sign));
    else if (name === "expression") slot.expression = cycle(AFFINITY_EXPRESSIONS, slot.expression, sign);
    else slot[name] = Math.max(1, slot[name] + step);
  }

  function apply(intent) {
    const all = rows();
    switch (intent) {
      case SHEET_INTENT.UP: cursor.row = (cursor.row + all.length - 1) % all.length; break;
      case SHEET_INTENT.DOWN: cursor.row = (cursor.row + 1) % all.length; break;
      case SHEET_INTENT.LEFT: case SHEET_INTENT.RIGHT: {
        const fields = fieldsOf(all[cursor.row]);
        cursor.field = (cursor.field + (intent === SHEET_INTENT.RIGHT ? 1 : fields.length - 1)) % fields.length;
        break;
      }
      case SHEET_INTENT.INC: change(1); break;
      case SHEET_INTENT.DEC: change(-1); break;
      case SHEET_INTENT.INC_BIG: change(BIG_STEP); break;
      case SHEET_INTENT.DEC_BIG: change(-BIG_STEP); break;
      case SHEET_INTENT.CLEAR_SLOT: {
        const row = all[cursor.row];
        if (row.kind === "slot") choices.slots[row.index] = blankSlot();
        break;
      }
      case SHEET_INTENT.RESET: choices = clone(initial); recipe = null; recipeChoices = null; cursor.row = 0; cursor.field = 0; break;
      case SHEET_INTENT.NEXT_RECIPE: stepRecipe(1); break;
      case SHEET_INTENT.PREV_RECIPE: stepRecipe(-1); break;
      case SHEET_INTENT.CONFIRM: return view().ok ? { done: "confirm", spec: spec_() } : { done: null, refused: view().problems };
      case SHEET_INTENT.CANCEL: return { done: "cancel" };
      default: break;
    }
    const fields = fieldsOf(rows()[cursor.row]);
    if (cursor.field >= fields.length) cursor.field = fields.length - 1;
    return { done: null };
  }

  /**
   * #717: load a configuration recipe (the Configurator's, by name) into the sheet: its affinities
   * fill the equipped slots in order, its vitals replace the sheet's, minions are kept. Everything
   * stays editable and every price is still the Allocator's quote. Throws for an unknown name.
   */
  function loadRecipe(name) {
    const expanded = configurator.expandConfigurationRecipe({ name, role: "delver", label: "character" });
    const slots = expanded.affinities.map((entry) => ({ kind: entry.kind, expression: entry.expression, range: entry.stacks, intensity: entry.intensity }));
    choices = {
      ...choices,
      slots: [...slots, ...Array.from({ length: MAX_AFFINITY_SLOTS - slots.length }, () => null)],
      vitals: Object.fromEntries(GAME_VITAL_KEYS.map((key) => [key, { ...expanded.vitals[key] }])),
    };
    recipe = expanded.name;
    recipeChoices = JSON.stringify({ slots: choices.slots, vitals: choices.vitals });
    cursor.row = 0;
    cursor.field = 0;
  }

  function stepRecipe(step) {
    const at = recipe === null ? (step > 0 ? -1 : 0) : recipeNames.indexOf(recipe);
    loadRecipe(recipeNames[(at + step + recipeNames.length) % recipeNames.length]);
  }

  /** Put the cursor on one row and field, for a screen that is tapped rather than stepped. */
  function select(row, field = 0) {
    const all = rows();
    if (!Number.isInteger(row) || row < 0 || row >= all.length) return;
    cursor.row = row;
    cursor.field = Math.max(0, Math.min(fieldsOf(all[row]).length - 1, Number.isInteger(field) ? field : 0));
  }

  /**
   * A tap on one field: it takes the cursor, and a choice (kind, form, minion role) steps to its
   * next value (kind: none, then each kind, then none again). A held slot's range or intensity
   * steps up by one and loops back to 1 past its limit (`fields[].limit`). A vital only takes the
   * cursor, for − and + to change.
   */
  function tap(row, field = 0) {
    select(row, field);
    if (cursor.row !== row) return;
    const target = rows()[row];
    const name = fieldsOf(target)[cursor.field];
    if (target.kind === "slot" && (name === "range" || name === "intensity")) {
      const slot = choices.slots[target.index];
      if (held(slot)) slot[name] = slot[name] + 1 > tapLimit(target.index, name) ? 1 : slot[name] + 1;
      return;
    }
    if (!NUMERIC_FIELDS.includes(name)) change(1);
  }

  /**
   * Set one slot field to a named value, for a screen that offers the choices as a list: `kind`
   * takes any of `SLOT_KIND_CHOICES` ("none" empties the slot), `expression` any expression.
   */
  function choose(row, field, value) {
    const target = rows()[row];
    if (target?.kind !== "slot") return;
    if (field === "kind" && SLOT_KIND_CHOICES.includes(value)) slotAt(target.index).kind = kindOf(value);
    else if (field === "expression" && AFFINITY_EXPRESSIONS.includes(value)) slotAt(target.index).expression = value;
  }

  /** The `--delver` spec for the character as it stands. */
  function spec_() {
    const kept = choices.slots.filter(held);
    const parts = ["count=1", `id=${id}`];
    if (kept.length > 0) {
      parts.push(`affinity=${kept[0].kind}`);
      parts.push(`affinities=${kept.map((slot) => `${slot.kind}:${slot.expression}:${slot.range}${slot.intensity > 1 ? `:${slot.intensity}` : ""}`).join(",")}`);
      const ready = equippedSlots();
      if (ready.length > 0) parts.push(`equip=${ready.map((slot) => `${slot.kind}:${slot.expression}`).join(",")}`);
    }
    parts.push("motivation=user_controlled");
    // The Configurator composes them as a retinue this delver leads; the Allocator prices them.
    if (choices.minions.length > 0) parts.push(`minions=${choices.minions.join("+")}`);
    parts.push(`vitals=${GAME_VITAL_KEYS.map((key) => `${key}:${choices.vitals[key].max}:${choices.vitals[key].regen}`).join(",")}`);
    return parts.join(";");
  }

  /** #822: the sheet's help as `{ id, title, text, intents }` topics, with no key named. */
  const help = () => wordHelpTopics(SHEET_HELP_TOPICS, catalogue);

  return { view, help, apply, select, tap, choose, loadRecipe, spec: spec_, minions: () => [...choices.minions] };
}
