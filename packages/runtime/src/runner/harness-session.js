/**
 * #931 — the harness session: four verbs a harness (an agent on any model) uses on a level.
 *
 *   observe()                 what the harness may see, at its knowledge level, and what changed
 *   propose(args)             the Orchestrator takes the request in as a HarnessChange; applies nothing
 *   validate(change)          the authoring build as a dry run; the Configurator's verdict, priced by
 *                             the Allocator. Free, and never mutates
 *   commit(change, verdict)   the build for real, only for a change its verdict approved on the
 *                             current state; the Allocator's receipt
 *
 * This is GLUE: it sequences the personas and decides nothing. Rules, prices and validity come from
 * the authoring path the host's `author` runs (`agon create`: Director, Configurator, Allocator, no
 * persona skipped), and each artifact is built and stamped by its persona through its controller.
 *
 * H1 is design time: the knowledge level is `designer` and a change authors a whole level. Later
 * stages add observation levels (H2) and live injection (H3) on the same four verbs.
 *
 * The `author` host runs the build: `author(args, { dryRun, runId, createdAt })` resolves to
 *   { ok: true, budgetReceipt?, estimate?, level?, levelId?, summary?, warnings?, detail? }
 *   { ok: false, errors, detail? }
 * `level` is `{ simConfig, initialState }` (its content id becomes the state id) unless the host
 * gives `levelId` itself. `detail` is the host's own record, passed back untouched. A host that
 * throws is reported as a refusal with its message.
 *
 * No clock, no IO: ids come from `runId` and a counter, times from `createdAt`, both injected.
 */
import { contentIdOf } from "../contracts/content-id.js";
import { HARNESS_EMPTY_STATE_ID, validateHarnessChange } from "../contracts/harness.js";
import { buildHarnessChange } from "../personas/orchestrator/controller.js";
import { buildHarnessVerdict } from "../personas/configurator/controller.js";
import { buildHarnessReceipt } from "../personas/allocator/controller.js";

const asPersisted = (value) => JSON.parse(JSON.stringify(value));

function refusal(code, message, detail = null) {
  return { refused: { code, message }, detail };
}

export function createHarnessSession({ author, runId, createdAt, from } = {}) {
  if (typeof author !== "function") throw new Error("A harness session needs an author host (author(args, { dryRun, runId, createdAt })).");
  const state = from
    ? asPersisted(from)
    : { runId, createdAt, seq: 0, stateId: HARNESS_EMPTY_STATE_ID, knowledgeLevel: "designer", level: null, events: [] };
  if (typeof state.runId !== "string" || !state.runId) throw new Error("A harness session needs a runId.");
  if (typeof state.createdAt !== "string" || !state.createdAt) throw new Error("A harness session needs createdAt.");

  const nextMeta = (kind) => {
    state.seq += 1;
    return { id: `${state.runId}-${kind}-${state.seq}`, runId: state.runId, createdAt: state.createdAt };
  };

  async function runAuthor(args, dryRun) {
    const levelRunId = `${state.runId}-level-${state.seq + 1}`;
    try {
      const outcome = await author(asPersisted(args), { dryRun, runId: levelRunId, createdAt: state.createdAt });
      return outcome && typeof outcome === "object" ? outcome : { ok: false, errors: ["the author host returned nothing"] };
    } catch (error) {
      return { ok: false, errors: [error?.message || String(error)] };
    }
  }

  function observe() {
    const events = state.events;
    state.events = [];
    return asPersisted({ knowledgeLevel: state.knowledgeLevel, stateId: state.stateId, level: state.level, events });
  }

  function propose(args, { kind = "author" } = {}) {
    const change = buildHarnessChange({ kind, args, basisStateId: state.stateId, meta: nextMeta("change") });
    return { change };
  }

  async function validate(change) {
    const meta = nextMeta("verdict");
    const shape = validateHarnessChange(change);
    if (!shape.ok) {
      const verdict = buildHarnessVerdict({ change, stateId: state.stateId, outcome: { ok: false, errors: shape.errors }, meta });
      return { verdict, detail: null };
    }
    const outcome = await runAuthor(change.args, true);
    const verdict = buildHarnessVerdict({ change, stateId: state.stateId, outcome, meta });
    return { verdict, detail: outcome.detail ?? null };
  }

  async function commit(change, verdict) {
    const shape = validateHarnessChange(change);
    if (!shape.ok) return refusal("invalid_change", shape.errors.join("; "));
    if (!verdict?.valid || verdict.changeId !== change.changeId) {
      return refusal("not_approved", "Only a change its verdict approved can be committed: validate this change first.");
    }
    if (verdict.stateId !== state.stateId) {
      return refusal("stale", "The level changed since this change was validated: validate it again.");
    }
    const outcome = await runAuthor(change.args, false);
    if (!outcome.ok) return refusal("build_failed", (outcome.errors || ["the build failed"]).join("\n"), outcome.detail ?? null);
    const levelId = outcome.levelId || (outcome.level ? contentIdOf(asPersisted(outcome.level)) : null);
    if (!levelId) return refusal("build_failed", "The author host returned no level to commit.", outcome.detail ?? null);
    const budgetReceipt = outcome.budgetReceipt;
    let receipt;
    try {
      receipt = buildHarnessReceipt({
        change,
        verdict,
        budgetReceipt,
        stateId: levelId,
        summary: outcome.summary || `total cost ${budgetReceipt?.totalCost} tokens`,
        meta: nextMeta("receipt"),
      });
    } catch (error) {
      return refusal("receipt_refused", error.message, outcome.detail ?? null);
    }
    state.stateId = levelId;
    state.level = {
      changeId: change.changeId,
      receiptId: receipt.meta.id,
      summary: receipt.summary,
      budget: {
        granted: verdict.budget.granted,
        spent: budgetReceipt.totalCost,
        remaining: Number.isFinite(budgetReceipt.remaining) ? budgetReceipt.remaining : null,
      },
    };
    state.events.push({ kind: "committed", changeId: change.changeId, stateId: levelId });
    return { receipt, detail: outcome.detail ?? null };
  }

  function save() {
    return asPersisted(state);
  }

  return { observe, propose, validate, commit, save };
}
