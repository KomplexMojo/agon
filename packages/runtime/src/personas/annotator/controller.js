import { createAnnotatorStateMachine, AnnotatorStates } from "./state-machine.js";
/**
 * CR.7 / WP-5 — the capture-artifact predicate, published for the diagnostics view.
 *
 * `ui-web/views/diagnostics-view.js` imported `annotator/llm-trace.js` directly and was an
 * allowlist row. Recognising a capture artifact is Annotator law — it owns telemetry capture and
 * normalization — and a UI view deciding for itself what counts as one is a second origin for
 * that answer. Pure predicate, so ungated.
 */
export { isLlmCaptureArtifact } from "./llm-trace.js";
/**
 * #932 — what a harness may read at its knowledge level (designer, director, seat), shaped from
 * views the engine built, and the director's play signals. Pure, so ungated.
 */
export {
  directorSignals,
  foldDirectorSignals,
  projectDesignerView,
  projectDirectorView,
  projectSeatView,
} from "./harness-observation.js";
/** #1012 — what each actor lost to others, from a run's battle log. Pure, so ungated. */
export { damageFromBattleLog } from "./battle-log.js";
import { TickPhases } from "../_shared/tick-state-machine.mts";
import { buildTelemetry } from "../_shared/persona-helpers.mts";
import { attachAnnotatorServices } from "./annotator-services.js";
import { buildBattleLogEntries, fieldHitKey, fieldHitsOf } from "./battle-log.js";

const observationsOf = (payload) => (Array.isArray(payload.observations) ? payload.observations : []);

export const annotatorSubscribePhases = Object.freeze([TickPhases.EMIT, TickPhases.SUMMARIZE]);

export function createAnnotatorPersona({ initialState = AnnotatorStates.IDLE, clock, from } = {}) {
  const fsm = createAnnotatorStateMachine({ initialState, clock, from });
  const services = attachAnnotatorServices();

  function view() {
    return fsm.view();
  }

  function advance({ phase, event, payload = {}, tick } = {}) {
    if (!annotatorSubscribePhases.includes(phase) || !event) {
      const snapshot = view();
      return { ...snapshot, tick, actions: [], effects: [], telemetry: null };
    }
    const previous = fsm.view().context.lifecycles ?? {};
    const previousFieldHits = fsm.view().context.fieldHits ?? [];
    // From tick 2 on a tick opens with `reset` (leaving the last one), then `observe`. Only the second records it:
    // a reset that also did would log the tick twice, and leave `observe` comparing it with itself (#1006).
    const observations = event === "reset" ? [] : observationsOf(payload);
    const battle = phase === "emit" ? observations.at(-1)?.battle : undefined;
    const result = fsm.advance(event, battle
      ? { ...payload, lifecycles: battle.lifecycles, fieldHits: fieldHitsOf(battle).map(fieldHitKey) } : payload);
    let telemetry = null;
    if (observations.length > 0) {
      telemetry = buildTelemetry({
        observations,
        // SUMMARIZE is handed the run's whole log; only its latest entry is this tick's (#968).
        newObservations: phase === TickPhases.SUMMARIZE ? observations.slice(-1) : observations,
        runId: payload.runId || "run",
        clock,
        personaRef: "annotator",
      });
      // #554: the battle log rides with the tick's telemetry, so a silent Annotator leaves none.
      if (battle) telemetry.battleLog = buildBattleLogEntries({ battle, previous, previousFieldHits, runId: payload.runId || "run", clock });
    }
    return {
      ...result,
      tick,
      actions: [],
      effects: [],
      telemetry,
    };
  }

  return {
    subscribePhases: annotatorSubscribePhases,
    advance,
    view,
    summarizeRun: services.summarizeRun,
    proveRun: services.proveRun,
    classifyRunOutcome: services.classifyRunOutcome,
    captureWorldState: services.captureWorldState,
  };
}
