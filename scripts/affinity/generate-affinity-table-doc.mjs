// #352 — writes docs/affinity-table.md from core's one affinity table. A drift test
// (tests/core-ts/affinity-table.test.mts) fails when the two disagree.
// Usage: node scripts/affinity/generate-affinity-table-doc.mjs
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  AFFINITY_FORMULAS,
  AFFINITY_RECEIVER_RULES,
  AFFINITY_TABLE,
} from "../../packages/core-ts/src/state/affinity-table.ts";

export const AFFINITY_TABLE_DOC_PATH = fileURLToPath(new URL("../../docs/affinity-table.md", import.meta.url));

const INWARD = { drain: "steal into the source" };
const RESTORING = AFFINITY_TABLE.filter((row) => row.outward === "restore");

export function renderAffinityTableDoc() {
  const lines = [
    "# Affinity table",
    "",
    "<!-- Generated from packages/core-ts/src/state/affinity-table.ts by",
    "     node scripts/affinity/generate-affinity-table-doc.mjs. Do not edit by hand. -->",
    "",
    "Every affinity kind's effect on a receiver, as core holds it (#352). Outward is push and emit;",
    "inward is pull and draw. Spill is where damage and a harmful steal go once the primary vital is empty (#354):",
    "the receiver's defeat vital (health for delvers and wardens, durability for hazards, resources",
    "and barriers). A harmful kind's whole hit lands there when the receiver has no primary vital (#353). A kind with no spill",
    "(a restoring kind) takes at most what the source lacks of the vital: a top-up, not a weapon (#537).",
    "",
    "| Kind | Primary vital | Outward (emit / push) | Inward (draw / pull) | Spill |",
    "|---|---|---|---|---|",
    ...AFFINITY_TABLE.map((row) => `| ${row.kind} | ${row.primaryVital} | ${row.outward} | ${INWARD[row.inward]} | ${row.spill === "defeat" ? "defeat vital" : "none"} |`),
    "",
    "## Sight",
    "",
    "What a kind's emitted field does to what others see (#416). Illuminates: lights the cell, so what is",
    "there is seen even under dark. Reveals: shows the properties of an actor on the cell, any value above",
    "the field's net intensity reading as that intensity with a `+`. Conceals: darkens the cell and hides",
    "what stands in it; it cancels illumination and revealing by intensity.",
    "A revealing kind's push or pull that struck an actor also reveals it for the turn after the cast, at the",
    "casting slot's intensity less any concealing field on its cell (#564); a miss reveals nothing.",
    "",
    "| Kind | Illuminates | Reveals | Conceals |",
    "|---|---|---|---|",
    ...AFFINITY_TABLE.map((row) => `| ${row.kind} | ${row.illuminates ? "yes" : "no"} | ${row.reveals ? "yes" : "no"} | ${row.conceals ? "yes" : "no"} |`),
    "",
    "## Traits",
    "",
    "A kind's physical identity beyond the vital it hits (#419), or none. Displacement is not a trait",
    "(#482): every kind's landed push moves what it hits away from the caster and every pull toward it, one",
    "cell per point of intensity times its kind's displace steps (wind 2, the rest 1, #536), only into free",
    "cells; a wall, the board's edge or an actor stops it, with no extra harm. A push never carries its",
    "target beyond the caster's own range (Darren, 2026-10-30), so the same push can hit it again. Soak (#420): a push that lands,",
    "or an emit field the receiver takes something from, soaks it for the hit's intensity in turns (a field",
    "keeps it soaked while it stands there); each move costs one more stamina while soaked. Spread (#421):",
    "where a push lands, its field creeps each turn to a seeded random neighbour that is not a wall, one",
    "intensity weaker, until 0; an opposite field at least as strong there puts it out, and it harms whoever",
    "it reaches for no further mana. Raising barriers is open to every kind (#442, #460); a barrier gets",
    "10 × intensity² mana and durability times its kind's raise scale, so raise (earth) builds sturdier ones (#534).",
    "Breach (#535): the kind's damage and steal, from fields and casts alike, are multiplied against structures",
    "(receivers whose defeat vital is durability: barriers, hazards, resources), as the receiver rules below say.",
    "",
    "| Kind | Trait | Raise scale | Displace steps |",
    "|---|---|---|---|",
    ...AFFINITY_TABLE.map((row) => `| ${row.kind} | ${row.trait ?? "none"} | ×${row.raiseScale} | ×${row.displaceSteps} |`),
    "",
    "## Receiver rules",
    "",
    "The same for fields and casts:",
    "",
    `- A same-kind \`${AFFINITY_RECEIVER_RULES.absorbedBy}\` on the receiver, while lit, absorbs an incoming ${AFFINITY_RECEIVER_RULES.absorbs.join(" or ")} into its mana, up to its own magnitude (intensity², #900); the rest lands.`,
    `- A same-kind slot cancels incoming harm of its kind up to ${AFFINITY_RECEIVER_RULES.sameKindResist}. The rest lands.`,
    `- Any opposite slot multiplies ${AFFINITY_RECEIVER_RULES.amplifies.join(" and ")} by ${AFFINITY_RECEIVER_RULES.oppositeAmplification}.`,
    `- A breach kind multiplies ${AFFINITY_RECEIVER_RULES.amplifies.join(" and ")} by ${AFFINITY_RECEIVER_RULES.breachAmplification} against a receiver whose defeat vital is ${AFFINITY_RECEIVER_RULES.breachesDefeatVital}.`,
    `- A harmful kind's steal gives its caster the amount taken from the primary vital divided by ${AFFINITY_RECEIVER_RULES.harmfulStealCreditDivisor}, rounded down. A restoring kind's steal credits in full.`,
    `- A restoring kind changes no vital of a receiver without its primary vital: ${RESTORING.map((row) => `${row.kind} without ${row.primaryVital}`).join(", ")}. Which vitals an actor has is set when it is authored: a level's own barriers carry a little health and mana, a drawn hazard only durability and mana. A cast that lands still moves its target.`,
    "- A pull of any kind takes a barrier down whole and steals nothing (#413), whatever the Inward column says. An emit or draw reaches a barrier as it does any receiver, and stops there (#991).",
    "- Elsewhere a draw steals as a pull does. A restoring kind's draw or pull takes at most what the source lacks of the vital, so it takes nothing when the source is already full (#537).",
    "",
    "## Formulas",
    "",
    "Every row names one formula per stack-driven quantity. Token prices are the Allocator's.",
    "",
    "| Id | Quantity | Formula | Computed in |",
    "|---|---|---|---|",
    ...Object.entries(AFFINITY_FORMULAS).map(([id, entry]) => `| \`${id}\` | ${entry.quantity} | ${entry.formula} | ${entry.source} |`),
    "",
  ];
  return lines.join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  writeFileSync(AFFINITY_TABLE_DOC_PATH, renderAffinityTableDoc());
  console.log(`wrote ${AFFINITY_TABLE_DOC_PATH}`);
}
