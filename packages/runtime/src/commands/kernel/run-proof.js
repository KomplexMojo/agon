/**
 * What `run` and `replay` hand the Annotator for its RunProof (#925) beyond what the runtime
 * observed: the level's receipt and price list, and the Moderator's verdict. Shared, so a replay
 * proves the run from the same inputs.
 */
import { categoryOf, defaultPlayerActorId, playableActorIds } from "../../runner/play-session.js";
import { runOutcomeFromFrames } from "../../runner/objective-facts.js";

/**
 * The Allocator's receipt and price list written beside a level, or null for each that is missing or
 * is another level's: the receipt must be the one the SimConfig names, the price list the receipt's.
 */
export async function readLevelPricing({ dirname, exists, join, readJson }, { simConfig, simConfigPath }) {
  const levelDir = dirname(simConfigPath);
  const readNamed = async (file, ref) => {
    const path = join(levelDir, file);
    if (!ref?.id || !(await exists(path))) return null;
    const artifact = await readJson(path);
    return artifact?.meta?.id === ref.id ? artifact : null;
  };
  const budgetReceipt = await readNamed("budget-receipt.json", simConfig?.budgetReceiptRef);
  const priceList = budgetReceipt ? await readNamed("price-list.json", budgetReceipt.priceListRef) : null;
  return { budgetReceipt, priceList };
}

/** The RunProof of the run `runtime` just finished. A headless run is about the level's default seat. */
export function proveRun({ runtime, simConfig, initialState, runId, createdAt, pricing, executionPolicy }) {
  const presentation = runtime.getActorPresentation() ?? {};
  const seatId = defaultPlayerActorId(initialState);
  const partyIds = playableActorIds(initialState);
  const roles = Object.fromEntries(runtime.getActorSnapshot().actors.map((actor) => [actor.id, categoryOf(actor, presentation)])
    .filter(([, role]) => typeof role === "string"));
  return runtime.proveRun({
    meta: { id: `artifact_${runId}_runproof`, runId, createdAt, producedBy: "annotator" },
    ...pricing,
    executionPolicy,
    outcome: runOutcomeFromFrames({
      simConfig, initialState, tickFrames: runtime.getTickFrames(), seatId, roles,
      partyIds: seatId === undefined || partyIds.includes(seatId) ? partyIds : [seatId, ...partyIds],
    }),
  });
}
