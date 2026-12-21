import { EffectKind } from "../../../core-ts/src/ports/effects.ts";
import { LLM_REQUEST_EFFECT_KIND, LLM_MISSING_ADAPTER_REASON } from "../contracts/llm-protocol.js";
import { HARNESS_COMPLETION_EFFECT_KIND, HARNESS_MISSING_PROVIDER_REASON } from "../contracts/harness.js";
import {
  EFFECT_SCHEMA,
  INTENT_ENVELOPE_SCHEMA,
} from "../contracts/artifacts.ts";

const TARGET_ADAPTER_HINTS = ["fixtures", "ipfs", "ollama"];
const REQUEST_DETAIL_MASK = 0xff;

// PX.1: the numeric core effect codebook is domain-owned. Runtime re-exports the
// canonical value for compatibility, but never declares a second copy.
export { EffectKind };

function buildEffectId(tick, index, kind, value) {
  return `eff_${tick}_${index}_${kind}_${value}`;
}

function decodeRequestPayload(value) {
  return {
    requestSeq: value >> 8,
    detail: value & REQUEST_DETAIL_MASK,
  };
}

function buildRequestId(prefix, seq) {
  return `${prefix}-${seq}`;
}

export function buildEffectFromCore({ tick, index, kind, value, actorId, x, y, reason, delta }) {
  const base = {
    schema: EFFECT_SCHEMA,
    schemaVersion: 1,
    id: buildEffectId(tick, index, kind, value),
    tick,
    fulfillment: "deterministic",
    personaRef: "core",
    tags: ["core"],
  };

  switch (kind) {
    case EffectKind.Log: {
      const severity = value === 0 ? "debug" : value === 1 ? "info" : value === 2 ? "warn" : "error";
      return {
        ...base,
        kind: "log",
        severity,
        data: { counter: value, message: `log#${value}` },
      };
    }
    case EffectKind.InitInvalid:
      return {
        ...base,
        kind: "log",
        severity: "error",
        data: { reason: "init_invalid", code: value },
      };
    case EffectKind.ActionRejected:
      return {
        ...base,
        kind: "log",
        severity: "warn",
        data: { reason: "action_rejected", code: value },
      };
    case EffectKind.LimitReached:
      return {
        ...base,
        kind: "limit_violation",
        severity: "warn",
        data: { status: "reached", spent: value, category: "default" },
      };
    case EffectKind.LimitViolated:
      return {
        ...base,
        kind: "limit_violation",
        severity: "error",
        data: { status: "violated", spent: value, category: "default" },
      };
    case EffectKind.NeedExternalFact: {
      const { requestSeq, detail } = decodeRequestPayload(value);
      const hasSourceRef = (detail & 1) === 0;
      const targetAdapter = TARGET_ADAPTER_HINTS[detail % TARGET_ADAPTER_HINTS.length];
      return {
        ...base,
        id: buildEffectId(tick, index, "need_external_fact", value),
        kind: "need_external_fact",
        requestId: buildRequestId("fact", requestSeq),
        targetAdapter,
        data: { query: `fact-${detail}`, detail },
        sourceRef: hasSourceRef
          ? { id: `fact-${detail}`, schema: INTENT_ENVELOPE_SCHEMA, schemaVersion: 1 }
          : undefined,
        fulfillment: hasSourceRef ? "deterministic" : "deferred",
      };
    }
    case EffectKind.Telemetry:
      return {
        ...base,
        kind: "telemetry",
        data: { metric: value, scope: "core" },
      };
    case EffectKind.SolverRequest: {
      const { requestSeq, detail } = decodeRequestPayload(value);
      return {
        ...base,
        id: buildEffectId(tick, index, "solver_request", value),
        kind: "solver_request",
        requestId: buildRequestId("solver", requestSeq),
        targetAdapter: "solver",
        data: { problem: { language: "custom", data: { difficulty: detail } } },
      };
    }
    case EffectKind.EffectFulfilled:
      return {
        ...base,
        kind: "effect_fulfilled",
        requestId: buildRequestId("fact", value),
        data: { status: "fulfilled" },
        fulfillment: "deterministic",
      };
    case EffectKind.EffectDeferred:
      return {
        ...base,
        kind: "effect_deferred",
        requestId: buildRequestId("fact", value),
        data: { status: "deferred" },
        fulfillment: "deferred",
      };
    // The core models movement/blockage/durability as structured simulation
    // facts. EffectV1 has no actor_* kinds, so runtime exposes them through the
    // existing telemetry route without changing the artifact schema. Config
    // invalidity follows InitInvalid's error-log route.
    case EffectKind.ActorMoved:
      return {
        ...base,
        kind: "telemetry",
        data: { event: "actor_moved", actorId, x, y },
      };
    case EffectKind.ConfigInvalid:
      return {
        ...base,
        kind: "log",
        severity: "error",
        data: { reason: "config_invalid", code: value },
      };
    case EffectKind.DurabilityChanged:
      return {
        ...base,
        kind: "telemetry",
        data: { event: "durability_changed", actorId, delta },
      };
    case EffectKind.ActorBlocked:
      return {
        ...base,
        kind: "telemetry",
        data: { event: "actor_blocked", actorId, x, y, reason },
      };
    default:
      throw new RangeError(`Unknown core effect kind: ${kind}`);
  }
}

function normalizeKind(effect) {
  if (!effect) return "custom";
  const kind = effect.kind;
  if (typeof kind === "string") return kind;
  if (typeof kind === "number") return `${kind}`;
  if (kind && typeof kind.kind === "string") return kind.kind;
  if (kind && typeof kind.kind === "number") return `${kind.kind}`;
  if (kind && typeof kind.type === "string") return kind.type;
  if (kind && typeof kind.type === "number") return `${kind.type}`;
  if (kind && typeof kind.name === "string") return kind.name;
  if (kind && typeof kind === "object") {
    const stringEntries = Object.values(kind).filter((value) => typeof value === "string");
    if (stringEntries.length === 1) {
      return stringEntries[0];
    }
  }
  return "custom";
}

export function dispatchEffect(adapters, effect) {
  if (!effect) {
    return { status: "deferred", reason: "invalid_effect" };
  }

  const normalized = normalizeKind(effect);
  const kind = typeof normalized === "string" ? normalized : `${normalized}`;

  switch (kind) {
    case "log": {
      const logger = adapters?.logger;
      if (!logger) {
        return { status: "deferred", reason: "missing_logger" };
      }
      const severity = effect.severity || "info";
      const message = (effect.data && effect.data.message) || "log";
      const logFn = severity === "error"
        ? logger.error || logger.warn || logger.log
        : severity === "warn"
          ? logger.warn || logger.log
          : logger.log;
      if (!logFn) {
        return { status: "deferred", reason: "missing_logger" };
      }
      return { status: "fulfilled", result: logFn.call(logger, message, effect.data) };
    }
    case "telemetry":
      if (!adapters?.telemetry?.emit) {
        return { status: "deferred", reason: "missing_telemetry" };
      }
      return { status: "fulfilled", result: adapters.telemetry.emit(effect) };
    case "solver_request":
      if (!adapters?.solver?.solve) {
        return { status: "deferred", reason: "missing_solver" };
      }
      return { status: "fulfilled", result: adapters.solver.solve(effect) };
    // CR.4 M2. This case MUST exist explicitly. The `default:` branch below reports
    // `status: "fulfilled"` for any unrecognised kind after merely logging a warning —
    // for an LLM request that would mean the model was never called and the caller was
    // told it was, a silent no-op wearing a success status. Deferring is the only honest
    // answer when no adapter is wired. Guarded by tests/runtime/llm-request-effect.test.js.
    case LLM_REQUEST_EFFECT_KIND:
      if (!adapters?.llm?.generate) {
        return { status: "deferred", reason: LLM_MISSING_ADAPTER_REASON };
      }
      // The adapter is the only thing that performs IO; the result may be a promise and
      // the host awaits it, exactly as `solver_request` already works.
      return { status: "fulfilled", result: adapters.llm.generate(effect.request) };
    // #931. Explicit for the same reason as the LLM case above: the harness loop's model call
    // must never fall through to `default:` and be reported fulfilled without a provider.
    case HARNESS_COMPLETION_EFFECT_KIND:
      if (!adapters?.harness?.complete) {
        return { status: "deferred", reason: HARNESS_MISSING_PROVIDER_REASON };
      }
      return { status: "fulfilled", result: adapters.harness.complete(effect.request) };
    // P5.5. This case MUST exist explicitly, for exactly the reason the LLM case above
    // does: without it a post-run external-fact request falls through to `default:`,
    // which warns and then reports `fulfilled` — a fact that was never fetched, wearing a
    // success status, which the coordination round would then capture as provenance.
    //
    // ⚠️ It cannot fire during a tick. The Moderator's fulfilment plan resolves every
    // `need_external_fact` to DETERMINISTIC (it has a sourceRef) or DEFER (it does not)
    // and never to DISPATCH, so the only caller that reaches here is the post-run
    // coordination round — which is the one place the charter permits this IO.
    case "need_external_fact":
      if (!adapters?.externalFacts?.fetch) {
        return { status: "deferred", reason: "missing_external_fact_adapter" };
      }
      return { status: "fulfilled", result: adapters.externalFacts.fetch(effect) };
    case "limit_violation":
      if (!adapters?.logger?.warn) {
        return { status: "deferred", reason: "missing_logger" };
      }
      return { status: "fulfilled", result: adapters.logger.warn("Budget limit", effect.data) };
    case "effect_fulfilled":
    case "effect_deferred":
      return { status: "fulfilled", result: effect.data };
    default:
      if (!adapters?.logger?.warn) {
        return { status: "deferred", reason: "missing_logger" };
      }
      return {
        status: "fulfilled",
        result: adapters.logger.warn(`Unhandled effect kind: ${kind}`, effect.data ?? effect),
      };
  }
}
