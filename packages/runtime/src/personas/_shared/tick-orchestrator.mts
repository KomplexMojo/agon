import { requireClock } from "./require-clock.js";
import { createTickStateMachine, TickPhases } from "./tick-state-machine.mts";
import type { TickEvent, TickPhase } from "./tick-state-machine.mts";
import { buildLlmCaptureArtifact } from "../orchestrator/persona.js";
import { buildActorIntention } from "../../contracts/actor-intention.js";
// The Actor persona, not this module, decides what its rank members MEAN. Naming
// `"intentClass"` here would put Actor tuple meaning in shared glue, which
// `actor-adapter-policy-residue.test.js` forbids — and caught on the first attempt.
import { resolveIntentFromDecision } from "../actor/persona.js";
import {
  allowsLiveLlmRuntime,
  buildRuntimeDecisionLlmPrompt,
  extractLlmResponseText,
  parseRuntimeDecisionResponseText,
  resolveActionFromLlmCapture,
  resolveActionFromSolverResult,
  resolveRuntimeDecisionProviderPolicy,
} from "./runtime-decision.mts";

type JsonRecord = Record<string, unknown>;

type PersonaResult = JsonRecord & {
  state: unknown; context: unknown;
  actions?: unknown[]; effects?: unknown[]; telemetry?: unknown; artifacts?: unknown[];
};

type PersonaSnapshot = Pick<PersonaResult, "state" | "context">;

type Persona = { subscribePhases: string[]; advance: (input: JsonRecord) => PersonaResult; view: () => PersonaResult };

type SolverRequest = JsonRecord & {
  id?: string; requestId?: string; meta?: JsonRecord;
  problem?: JsonRecord & { data?: JsonRecord };
};

type SolverEffect = JsonRecord & { kind?: string; request?: SolverRequest };
type SolverPort = { solve: (adapter: unknown, request: SolverRequest) => Promise<JsonRecord> | JsonRecord };

type LlmAdapter = {
  generate: (input: {
    model?: string; prompt: string; options: JsonRecord; stream: boolean; format?: string;
  }) => Promise<unknown> | unknown;
};

type PhasePayload = JsonRecord & {
  notes?: unknown; personaEvents?: Record<string, unknown>; events?: Record<string, unknown>;
  personaPayloads?: Record<string, unknown>; payloads?: Record<string, unknown>;
  payload?: unknown; inputs?: unknown; personaTick?: number; tick?: number;
};

type TickRecord = {
  tick: number; phase: TickPhase;
  personaViews: Record<string, PersonaSnapshot>;
  actions: unknown[]; effects: unknown[]; telemetry: unknown[]; artifacts: unknown[];
  /** Actor intentions surfaced this tick, for the Moderator to order actors from. */
  intentions: unknown[];
  solverResults: JsonRecord[]; solverFulfilled: JsonRecord[];
};

type OrchestratorLog = JsonRecord & { kind: string };

type LlmCaptureResult = { capture?: JsonRecord | null; errors?: string[] };

type LlmCaptureBuilder = (input: JsonRecord & { clock?: () => string }) => LlmCaptureResult;

// Pure tick orchestrator that advances the tick FSM and dispatches phase events to personas.
// Personas must declare subscribePhases and expose advance/view methods.
export function createTickOrchestrator({
  clock,
  onActions = () => {},
  debug = false,
  logger = null,
  solverPort = null,
  solverAdapter = null,
  llmAdapter = null,
}: {
  clock?: () => string;
  onActions?: (actions: unknown[]) => void;
  debug?: boolean;
  logger?: ((entry: OrchestratorLog) => void) | null;
  solverPort?: SolverPort | null;
  solverAdapter?: unknown;
  llmAdapter?: LlmAdapter | null;
} = {}) {
  // PX.3 (M6): enforced at construction; see tick-state-machine.mts.
  requireClock(clock, "tick-orchestrator");
  const fsm = createTickStateMachine({ clock, debug, logger });
  const personas = new Map<string, Persona>();
  const personaStates = new Map<string, PersonaResult | PersonaSnapshot>();
  const history: TickRecord[] = [];

  function registerPersona(name: string, persona: Persona) {
    if (!name || typeof name !== "string") {
      throw new Error("Persona name is required.");
    }
    if (!persona || !Array.isArray(persona.subscribePhases)) {
      throw new Error(`Persona ${name} must declare subscribePhases array.`);
    }
    if (typeof persona.advance !== "function" || typeof persona.view !== "function") {
      throw new Error(`Persona ${name} must implement advance() and view().`);
    }
    personas.set(name, persona);
    personaStates.set(name, persona.view());
  }

  function view() {
    const tickView = fsm.view();
    const snapshot: Record<string, PersonaResult | PersonaSnapshot> = {};
    for (const [name, state] of personaStates.entries()) {
      snapshot[name] = state;
    }
    return {
      tick: tickView.tick,
      phase: tickView.phase,
      personaStates: snapshot,
    };
  }

  async function fulfillLlmRuntimeRequest(entry: SolverEffect, tickValue: number) {
    const envelope = entry?.request?.problem?.data;
    const providerPolicy = resolveRuntimeDecisionProviderPolicy(envelope?.providerPolicy);
    if (!allowsLiveLlmRuntime(providerPolicy)) {
      return {
        result: {
          status: "deferred",
          reason: "llm_live_runtime_disabled",
          provider: {
            selected: "llm",
            status: "deferred",
            deterministic: false,
          },
        },
        fulfilled: {
          status: "deferred",
          reason: "llm_live_runtime_disabled",
          tick: tickValue,
        },
        action: null,
        artifact: null,
      };
    }
    if (!llmAdapter?.generate) {
      return {
        result: {
          status: "deferred",
          reason: "missing_llm",
          provider: {
            selected: "llm",
            status: "deferred",
            deterministic: false,
          },
        },
        fulfilled: {
          status: "deferred",
          reason: "missing_llm",
          tick: tickValue,
        },
        action: null,
        artifact: null,
      };
    }

    const prompt = buildRuntimeDecisionLlmPrompt({ requestEnvelope: envelope });
    try {
      const response = await llmAdapter.generate({
        model: providerPolicy.model,
        prompt,
        options: providerPolicy.options || {},
        stream: false,
        format: providerPolicy.format,
      });
      const responseText = extractLlmResponseText(response);
      const parsed = parseRuntimeDecisionResponseText(responseText, {
        defaultDecisionKind: envelope?.decisionKind as string | undefined,
      });
      const captureResult = (buildLlmCaptureArtifact as LlmCaptureBuilder)({
        prompt,
        responseText,
        responseParsed: parsed.responseParsed || undefined,
        parseErrors: parsed.errors.length > 0 ? parsed.errors : undefined,
        requestEnvelope: envelope,
        model: providerPolicy.model,
        baseUrl: providerPolicy.baseUrl,
        options: providerPolicy.options,
        stream: false,
        requestId: entry?.request?.id || entry?.request?.requestId,
        runId: entry?.request?.meta?.runId,
        producedBy: "runtime-llm",
        phase: envelope?.phase || "decide",
        phaseContext: envelope?.decisionKind || "next_move",
        clock,
      });
      const capture = captureResult.capture;
      if (!capture) {
        const reason = Array.isArray(captureResult.errors) && captureResult.errors.length > 0
          ? captureResult.errors.join(",")
          : "invalid_llm_capture";
        return {
          result: {
            status: "error",
            reason,
            provider: {
              selected: "llm",
              status: "error",
              deterministic: false,
            },
          },
          fulfilled: {
            status: "error",
            reason,
            tick: tickValue,
          },
          action: null,
          artifact: null,
        };
      }

      const normalized = resolveActionFromLlmCapture({ captureArtifact: capture });
      const status = normalized.ok ? "fulfilled" : "error";
      const result = normalized.ok
        ? {
            status,
            provider: {
              selected: "llm",
              status,
              deterministic: false,
            },
            captureRef: {
              id: (capture.meta as JsonRecord | undefined)?.id,
              schema: capture.schema,
              schemaVersion: capture.schemaVersion,
            },
            decision: normalized.decision,
            action: normalized.action,
          }
        : {
            status,
            reason: Array.isArray(normalized.errors) ? normalized.errors.join(",") : "invalid_llm_runtime_decision",
            provider: {
              selected: "llm",
              status,
              deterministic: false,
            },
            captureRef: {
              id: (capture.meta as JsonRecord | undefined)?.id,
              schema: capture.schema,
              schemaVersion: capture.schemaVersion,
            },
          };
      return {
        result,
        fulfilled: {
          status,
          result,
          reason: result.reason,
          tick: tickValue,
        },
        action: normalized.ok ? normalized.action : null,
        artifact: capture,
      };
    } catch (error) {
      const reason = (error as { message?: string })?.message || "llm_runtime_error";
      return {
        result: {
          status: "error",
          reason,
          provider: {
            selected: "llm",
            status: "error",
            deterministic: false,
          },
        },
        fulfilled: {
          status: "error",
          reason,
          tick: tickValue,
        },
        action: null,
        artifact: null,
      };
    }
  }

  async function handleSolverRequests(effects: unknown[], tickValue: number) {
    if (!Array.isArray(effects) || effects.length === 0) {
      return { results: [], fulfilled: [], actions: [], artifacts: [], intentions: [] };
    }
    const requests = (effects as SolverEffect[]).filter(
      (effect) => effect?.kind === "solver_request" && effect.request,
    ) as Array<SolverEffect & { request: SolverRequest }>;
    if (requests.length === 0) {
      return { results: [], fulfilled: [], actions: [], artifacts: [], intentions: [] };
    }
    const results: JsonRecord[] = [];
    const fulfilled: JsonRecord[] = [];
    const actions: unknown[] = [];
    const artifacts: unknown[] = [];
    // Intentions surfaced HERE and not by the persona: on this route the persona emits only a
    // request during decide, so the chosen action -- and therefore the intent -- does not exist
    // until the result comes back. See `resolveIntentFromDecision`.
    const intentions: unknown[] = [];
    // Both routes read the picked candidate's intention back from the request (#1165).
    const reportIntention = (solverRequest: SolverRequest, decision: unknown) => {
      const intent = resolveIntentFromDecision({
        solverRequest,
        selectedActionId: (decision as JsonRecord | undefined)?.selectedActionId as string | undefined,
      });
      if (intent) intentions.push(buildActorIntention(intent));
    };
    for (const entry of requests) {
      const envelope = entry?.request?.problem?.data;
      const providerPolicy = resolveRuntimeDecisionProviderPolicy(envelope?.providerPolicy);
      const prefersLlm = providerPolicy.preferred === "llm" || providerPolicy.mode === "llm";
      const useLiveLlm = allowsLiveLlmRuntime(providerPolicy);
      if (prefersLlm && useLiveLlm) {
        const llmOutcome = await fulfillLlmRuntimeRequest(entry, tickValue);
        results.push(llmOutcome.result);
        fulfilled.push(llmOutcome.fulfilled);
        if (llmOutcome.action) {
          actions.push(llmOutcome.action);
          reportIntention(entry.request, (llmOutcome.result as JsonRecord).decision);
        }
        if (llmOutcome.artifact) {
          artifacts.push(llmOutcome.artifact);
        }
      } else if (prefersLlm) {
        const result = {
          status: "deferred",
          reason: "llm_runtime_requires_capture_or_manual_mode",
          provider: {
            selected: "llm",
            status: "deferred",
            deterministic: false,
          },
        };
        results.push(result);
        fulfilled.push({ status: "deferred", reason: result.reason, result, tick: tickValue });
      } else if (solverPort && solverAdapter) {
        const res = await solverPort.solve(solverAdapter, entry.request);
        const normalized = resolveActionFromSolverResult({
          solverRequest: entry.request,
          solverResult: res,
        });
        const solverStatus = typeof res?.status === "string" && res.status.trim()
          ? res.status.trim()
          : "fulfilled";
        const fallbackRequested = providerPolicy.allowLlmFallback === true;
        const fallbackStatus = {
          requested: fallbackRequested,
          performed: false,
          reason: fallbackRequested ? "auto_llm_fallback_disabled" : "not_requested",
        };
        const result = normalized.ok
          ? {
              ...res,
              provider: {
                selected: "solver",
                status: solverStatus,
                deterministic: true,
              },
              decision: normalized.decision,
              action: normalized.action,
            }
          : {
              ...res,
              provider: {
                selected: "solver",
                status: solverStatus,
                deterministic: true,
              },
              fallback: fallbackStatus,
              reason: (typeof res?.reason === "string" && res.reason.trim())
                ? res.reason.trim()
                : fallbackStatus.reason,
            };
        results.push(result);
        fulfilled.push({ status: solverStatus, result, tick: tickValue });
        if (normalized.ok) {
          actions.push(normalized.action);
          reportIntention(entry.request, normalized.decision);
        }
      } else {
        fulfilled.push({ status: "deferred", reason: "missing_solver", tick: tickValue });
      }
    }
    return { results, fulfilled, actions, artifacts, intentions };
  }

  async function collectPhaseRecord({
    phase,
    event,
    payload = {},
    tickValue
  }: {
    phase: TickPhase;
    event: unknown;
    payload?: PhasePayload;
    tickValue?: number;
  }) {
    const currentTick = tickValue ?? fsm.view().tick;
    const personaViews: Record<string, PersonaSnapshot> = {};
    const actions: unknown[] = [];
    const effects: unknown[] = [];
    const telemetry: unknown[] = [];
    const artifacts: unknown[] = [];
    const intentions: unknown[] = [];
    const personaEvents = payload?.personaEvents || payload?.events || null;
    const hasPersonaEvents = personaEvents !== null && personaEvents !== undefined;
    const personaPayloads = payload?.personaPayloads || payload?.payloads || null;
    const basePayload = payload?.payload ?? payload?.inputs ?? payload;
    const personaTick = payload?.personaTick ?? payload?.tick;

    for (const [name, persona] of personas.entries()) {
      let result: PersonaResult | null = null;
      if (persona.subscribePhases.includes(phase)) {
        const personaPayload = personaPayloads && Object.prototype.hasOwnProperty.call(personaPayloads, name)
          ? personaPayloads[name]
          : basePayload;
        const requested = hasPersonaEvents
          ? Object.prototype.hasOwnProperty.call(personaEvents, name)
            ? personaEvents[name]
            : null
          : event;
        const eventSequence = Array.isArray(requested) ? requested : [requested];
        const events = eventSequence.filter((entry) => entry !== null && entry !== undefined);
        if (events.length === 0) {
          result = persona.view();
        } else {
          for (const personaEvent of events) {
            result = persona.advance({
              phase,
              event: personaEvent,
              payload: personaPayload,
              inputs: payload.inputs,
              tick: personaTick ?? currentTick,
              clock,
            });
            if (Array.isArray(result?.actions)) {
              actions.push(...result.actions);
            }
            if (Array.isArray(result?.effects)) {
              effects.push(...result.effects);
            }
            if (result?.telemetry) {
              telemetry.push(result.telemetry);
            }
            if (Array.isArray(result?.artifacts)) {
              artifacts.push(...result.artifacts);
            }
            // A persona's INTENTIONS travel on their own channel, not as actions or effects.
            // An intention is neither: it commits the actor to nothing and reaches no adapter.
            // It exists so the Moderator can decide who resolves first, which is its chartered
            // authority, without ever being handed the actions themselves — a Moderator holding
            // actions could reorder outcomes rather than actors.
            const reported = (result as unknown as { intentions?: unknown[] })?.intentions;
            if (Array.isArray(reported)) {
              intentions.push(...reported);
            }
          }
        }
      } else {
        result = persona.view();
      }
      personaStates.set(name, { state: (result as PersonaResult).state, context: (result as PersonaResult).context });
      personaViews[name] = { state: (result as PersonaResult).state, context: (result as PersonaResult).context };
    }

    // Handle solver requests emitted by personas
    const solverOutcome = await handleSolverRequests(effects, currentTick);
    if (solverOutcome.actions.length > 0) {
      actions.push(...solverOutcome.actions);
    }
    if (solverOutcome.artifacts.length > 0) {
      artifacts.push(...solverOutcome.artifacts);
    }
    if (solverOutcome.intentions.length > 0) {
      intentions.push(...solverOutcome.intentions);
    }

    if (actions.length) {
      onActions(actions);
    }

    const record: TickRecord = {
      tick: currentTick,
      phase,
      personaViews,
      actions,
      effects,
      telemetry,
      artifacts,
      intentions,
      solverResults: solverOutcome.results,
      solverFulfilled: solverOutcome.fulfilled,
    };

    history.push(record);
    if (debug && typeof logger === "function") {
      logger({
        kind: "tick_orchestrator_record",
        phase,
        tick: currentTick,
        actions: record.actions.length,
        effects: record.effects.length,
        personas: Object.keys(personaViews),
      });
    }
    return record;
  }

  async function stepPhase(event: TickEvent, payload: PhasePayload = {}) {
    const tickResult = fsm.advance(event, payload);
    return collectPhaseRecord({
      phase: tickResult.phase,
      event,
      payload,
      tickValue: tickResult.tick,
    });
  }

  async function dispatchPhase({
    phase = null,
    event = null,
    payload = {}
  }: {
    phase?: TickPhase | null;
    event?: unknown;
    payload?: PhasePayload;
  } = {}) {
    const view = fsm.view();
    const activePhase = phase || view.phase;
    const activeTick = view.tick;
    return collectPhaseRecord({
      phase: activePhase,
      event,
      payload,
      tickValue: activeTick,
    });
  }

  function getHistory() {
    return history.map((entry) => ({
      tick: entry.tick,
      phase: entry.phase,
      personaViews: { ...entry.personaViews },
      actions: [...entry.actions],
        effects: [...entry.effects],
        telemetry: Array.isArray(entry.telemetry) ? [...entry.telemetry] : entry.telemetry,
        artifacts: Array.isArray(entry.artifacts) ? [...entry.artifacts] : [],
    }));
  }

  return {
    registerPersona,
    stepPhase,
    dispatchPhase,
    view,
    phases: TickPhases,
    history: getHistory,
  };
}
