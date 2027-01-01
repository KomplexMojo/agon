import type { ActorTurnCosts } from "../../../core-ts/src/rules/actor-turn.ts";
/**
 * Runtime Contracts: Canonical Artifacts
 * -------------------------------------
 * This module defines the stable, versioned artifacts used to hand off work between
 * personas (Orchestrator, Director, Configurator, Allocator, Actor, Moderator, Annotator) and
 * the simulation core (`core-ts` via bindings).
 *
 * Design goals:
 * - Explicit, serializable artifacts (easy to log, replay, compare).
 * - Versioned schemas with discriminated unions.
 * - Minimal fields that can evolve without breaking determinism.
 *
 * IMPORTANT:
 * - These types describe *data*, not behavior.
 * - `core-ts` consumes configuration/state/action inputs and emits events/effects/snapshots.
 * - Personas operate in `runtime` and communicate using these artifacts.
 */

import type {
  TerrainKind, ActorAction, ActorRecord, ActorPosition, ActorAffinityKey, AffinityKind, AffinityExpression,
  ActorVitalRecord as VitalRecordV1, ActorVitalGrant as ResourceVitalGrant,
  ActorHoldingPermanence as ResourcePermanenceMode,
} from "../../../core-ts/src/state/actor-types.ts";
export type {
  ActorRecord, ActorRecordBase, ActorPosition, ActorAlignment, ActorLifecycle,
  ActorVitalKind, ActorAffinityKey, ActorCapabilities, ActorAffinityEntry,
  ActorAffinityHolding, ActorVitalHolding, ActorHolding, AffinityKind, AffinityExpression,
  ActorVitalRecord as VitalRecordV1, ActorVitalGrant as ResourceVitalGrant,
  ActorHoldingPermanence as ResourcePermanenceMode,
} from "../../../core-ts/src/state/actor-types.ts";

// -------------------------
// Shared traceability types
// -------------------------

/** ISO-8601 timestamp in UTC (e.g. 2025-12-26T03:14:15.000Z). */
export type IsoUtcTimestamp = string;

/**
 * Minimal metadata carried by all top-level artifacts.
 * `id` should be globally unique within a run; `runId` ties artifacts to a simulation run.
 */
export interface ArtifactMeta {
  /** Unique identifier for this artifact (UUID/ULID/etc.). */
  id: string;
  /** Identifier for the run this artifact belongs to (UUID/ULID/etc.). */
  runId: string;
  /** Creation timestamp (UTC). */
  createdAt: IsoUtcTimestamp;

  /** Originating persona/module (e.g., "orchestrator", "director", "allocator"). */
  producedBy: string;

  /** Optional correlation id for external systems (e.g., request id). */
  correlationId?: string;

  /** Optional human/AI readable note for debugging. */
  note?: string;

  /** Optional cost context linking this artifact to the run's canonical receipt/proposal. */
  cost?: ArtifactCostContextV1;
}

/** A stable reference to another artifact. */
export interface ArtifactRef {
  id: string;
  schema: string;
  schemaVersion: number;
}

export type ContentAddressAlgorithm = "sha256" | "sha512" | "blake3";

/** Content-addressed payload reference. Adapters own storage and retrieval. */
export interface ContentAddressedRefV1 {
  algorithm: ContentAddressAlgorithm;
  digest: string;
  bytes?: number;
  mediaType?: string;
}

export const CONTENT_REF_SCHEMA = "agon/ContentRef";

/**
 * How one artifact points at another across a boundary (#922): by the target's content id, so
 * whoever holds the target can check it is the one meant. `ArtifactRef` names an artifact by its
 * `meta.id` inside one run; this names its bytes. Checked by `validateContentRef`
 * (`contracts/content-refs.js`).
 */
export interface ContentRefV1 {
  schema: typeof CONTENT_REF_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  /** `contentIdOf(target)`: `sha256:<64 lowercase hex>`. */
  contentId: string;
  targetSchema: string;
  targetSchemaVersion: number;
}

export type ContentRef = ContentRefV1;

/**
 * Lightweight cost traceability context attached to ArtifactMeta.
 * Every generated artifact may carry this to link back to the canonical
 * receipt/proposal for the run without duplicating full receipt payloads.
 * All numeric fields are non-negative tokens (base unit: 1 health point = 1 token).
 */
export interface ArtifactCostContextV1 {
  /** Tokens attributable to this artifact alone. */
  selfTokens?: number;
  /** Running total tokens spent across the full run at the time this artifact was emitted. */
  runTotalTokens?: number;
  /** Total token budget for the run. */
  budgetTokens?: number;
  /** #422: the level's difficulty grade (H..S), when one set the budget. */
  grade?: string;
  /** Spend category this artifact belongs to (e.g. "rooms", "hazards", "delvers"). */
  category?: string;
  /** Reference to the canonical BudgetReceiptArtifact for this run. */
  receiptRef?: ArtifactRef;
  /** Reference to the SpendProposal for this run. */
  proposalRef?: ArtifactRef;
  /** Stable line-item IDs from the proposal/receipt that cover this artifact's cost. */
  lineItemIds?: string[];
}

export type Phase = "intake" | "plan" | "allocate" | "configure" | "execute" | "annotate" | "publish";

// -------------------------
// Persona CLI invocation contracts (DECISION D-j)
// -------------------------
// The in/out envelope for `agon-persona <name> --in <spec.json> --out <result.json>`:
// artifact in, artifact out, one process. This is the contract the G1
// CLI-differential tests diff against — capture what the production path handed a
// persona, run the persona standalone on the same input, and compare. A mismatch
// means glue computed a different answer than the owning persona would have.
//
// The pair maps 1:1 onto the existing `advance({phase, event, payload, tick})`
// signature, so adding the CLI required no persona code changes.

export const PERSONA_INVOCATION_SCHEMA = "agon/PersonaInvocation";
export const PERSONA_RESULT_SCHEMA = "agon/PersonaResult";

export type PersonaName =
  | "orchestrator"
  | "director"
  | "configurator"
  | "actor"
  | "allocator"
  | "annotator"
  | "moderator";

export interface PersonaInvocationV1 {
  schema: typeof PERSONA_INVOCATION_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;

  persona: PersonaName;

  /**
   * REQUIRED — there is no default anywhere in this envelope.
   * A defaulted clock is how determinism degrades silently (PX.3): 28 persona
   * factories default to a real wall clock, so any caller that forgets to inject
   * one still "works". Making it mandatory here is a deliberate forcing function.
   */
  clock: IsoUtcTimestamp;

  /**
   * Serialized persona state to resume from, or null to construct fresh at the
   * persona's initial state.
   *
   * **`null` is the only supported value today.** No persona can be rebuilt from
   * its own `view()` — every factory takes a state LABEL, not a context (finding
   * PX.4) — so restoring is not yet possible. `restore(view)` lands in HANDOFF-4;
   * until then a non-null value is rejected rather than silently ignored.
   */
  state: Record<string, unknown> | null;

  /** Actor only: the seed its randomness derives from. Null for other personas. */
  seed: number | null;

  /**
   * Allocator only: the price list it prices against, and that list's meta.
   *
   * NOT IN D-j AS ORIGINALLY DECIDED — added when the envelope met the code.
   * `createAllocatorPersona` takes `{priceList, priceListMeta}` at construction,
   * and the Allocator is built to fail loudly rather than default a price
   * (P1.4/CR.1), so without these it can be invoked but cannot price anything.
   * D-j accounted for the Actor's `seed` and missed this.
   */
  priceList?: Record<string, unknown> | null;
  priceListMeta?: Record<string, unknown> | null;

  invocation: {
    phase: "init" | "observe" | "decide" | "apply" | "emit" | "summarize";
    event: string;
    payload: Record<string, unknown>;
    tick: number;
  };
}

export interface PersonaResultV1 {
  schema: typeof PERSONA_RESULT_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;

  persona: PersonaName;

  /** The persona's `view()` after the round: `{state, context}`. */
  state: Record<string, unknown>;

  /**
   * Whether the persona subscribes to the invoked phase and therefore actually
   * ran a round.
   *
   * NOT IN D-j — added because without it the envelope is misleading. Each persona
   * subscribes to only some phases (the Director to `decide` alone), and an
   * unsubscribed phase returns the current snapshot with empty outputs. That is
   * indistinguishable from "ran and changed nothing", which is exactly the
   * distinction a G1 differential test needs to make.
   */
  subscribed: boolean;

  actions: unknown[];
  effects: unknown[];

  /**
   * Director-produced artifacts. Always present, empty for the other six.
   *
   * NOT IN D-j — the Director's `advance` returns an extra `artifacts` array that
   * the other six do not. Emitting the field uniformly keeps the output shape
   * identical across personas, which matters more for differential comparison than
   * matching each persona's native return exactly.
   */
  artifacts: unknown[];

  telemetry: unknown | null;
}

// -------------------------
// Visualization snapshot
// -------------------------

export const VISUALIZATION_SNAPSHOT_SCHEMA = "agon/VisualizationSnapshot";

export interface VisualizationActorDetail {
  id: string;
  kind: "delver" | "warden";
  position: { x: number; y: number };
  affinities: Array<{ name: string; stacks: number; intensity?: number; expression: string }>;
  vitals: Record<string, unknown>;
  motivation: string;
}

export interface VisualizationSnapshotAsciiV1 {
  schema: typeof VISUALIZATION_SNAPSHOT_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  mode: "ascii";
  tick: number;
  runId: string;
  ascii: string;
  layers: {
    layout: string;
    hazards: string;
    resources: string;
    delvers: string;
    wardens: string;
  };
  actorDetails: VisualizationActorDetail[];
}

export interface VisualizationSnapshotImageV1 {
  schema: typeof VISUALIZATION_SNAPSHOT_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  mode: "image";
  tick: number;
  runId: string;
  /** #144 — always null from the adapters-cli image path; the PNG is written to visualizationPath
   * instead of inlined, since a data URI this size reliably exceeds an MCP tool-result token
   * budget. Stays `string | null` (not dropped) so a caller that still wants inline bytes for some
   * other producer of this artifact isn't structurally prevented from supplying them. */
  visualizationDataUri: string | null;
  /** Absolute path to the rendered PNG on disk. Set by adapters-cli's image path; absent for
   * ascii mode and for any producer of this artifact that doesn't write to disk. */
  visualizationPath?: string;
  actorDetails: VisualizationActorDetail[];
}

export type VisualizationSnapshot = VisualizationSnapshotAsciiV1 | VisualizationSnapshotImageV1;

// -------------------------
// Captured inputs (adapters)
// -------------------------

export const CAPTURED_INPUT_SCHEMA = "agon/CapturedInputArtifact";

export interface CapturedInputRefV1 {
  /** Path to an on-disk payload (adapter output). */
  path?: string;
  /** Reference to another artifact containing the payload. */
  artifactRef?: ArtifactRef;
}

export interface CapturedInputArtifactV1 {
  schema: typeof CAPTURED_INPUT_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;

  /** Adapter source that captured the payload (ipfs/blockchain/llm/etc). */
  source: {
    adapter: string;
    requestId?: string;
    request?: Record<string, unknown>;
  };

  /** Content type for the payload (e.g., application/json, text/plain). */
  contentType: string;

  /** Inline payload for small JSON/text captures. */
  payload?: unknown;

  /** Reference for large/binary payloads. */
  payloadRef?: CapturedInputRefV1;
}

export type CapturedInputArtifact = CapturedInputArtifactV1;

// -------------------------
// Play save (#863)
// -------------------------

export const PLAY_SAVE_SCHEMA = "agon/PlaySave";

/** A saved run: a player capture plus what it takes to resume it and to tell a stale save. */
export interface PlaySaveArtifactV1 {
  schema: typeof PLAY_SAVE_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  /** The engine release that made the save (`ENGINE_VERSION`). */
  engineVersion: string;
  /** The level the capture belongs to. */
  level: { simConfigId: string; initialStateId: string; seed: number };
  /** Digest of the state the capture reached (`playStateDigest`); a replay must reproduce it. */
  stateDigest: string;
  tick: number;
  status: { exited: boolean; atExit: boolean; defeated: boolean };
  /** The played commands (`source.adapter: "player"`). */
  capture: CapturedInputArtifactV1;
  /** Set by the game controller: which of its levels the save is on. */
  levelIndex?: number;
}

export type PlaySaveArtifact = PlaySaveArtifactV1;

// -------------------------
// Harness session (#931)
// -------------------------
// A harness (an agent on any model) works on a level through four verbs: observe, propose,
// validate, commit. It only proposes; the personas decide. Each step leaves one of these, stamped by
// the persona that produced it: the change by the Orchestrator (request intake), the verdict by the
// Configurator (validation), the receipt by the Allocator (receipts). Ids are `contentIdOf` (#921).

export const HARNESS_CHANGE_SCHEMA = "agon/HarnessChange";
export const HARNESS_VERDICT_SCHEMA = "agon/HarnessVerdict";
export const HARNESS_RECEIPT_SCHEMA = "agon/HarnessReceipt";
export const HARNESS_SCENARIO_SCHEMA = "agon/HarnessScenario";

/** H1 authors whole levels; `edit`, `inject` and `order` arrive with later stages (#932-#934). */
export type HarnessChangeKind = "author" | "inject" | "order" | "lore";

/** A proposed change. Nothing is applied by proposing it. */
export interface HarnessChangeArtifactV1 {
  schema: typeof HARNESS_CHANGE_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  kind: HarnessChangeKind;
  /**
   * For `author`: `agon create` arguments in the `agon_create` tool's shape. For `inject` (#933):
   * `{ op: "add", element, spec, at, revealOk?, why? }` (one warden, hazard or resource in the
   * authoring spec vocabulary, at a cell of the live level) or `{ op: "remove", actorId, why? }`.
   * For `order` (#934): `{ actor, goals, why? }`, a seat's standing order for its own actor. For
   * `lore` (#934): `{ passage, why? }`, the id of a passage the session holds.
   */
  args: Record<string, unknown>;
  /**
   * `author` only (#953). Absent: the change adds to the committed level. `"level"`: it takes the
   * whole level's place. A changeId: it takes the place of that one committed change.
   */
  replaces?: string;
  /** `contentIdOf({ kind, args, replaces? })`: the same request always has the same id. */
  changeId: string;
  /** The session state the change was proposed against. */
  basisStateId: string;
}

export type HarnessChangeArtifact = HarnessChangeArtifactV1;

/** Whether the engine would accept a change, and what it would cost. Validating never mutates. */
export interface HarnessVerdictArtifactV1 {
  schema: typeof HARNESS_VERDICT_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  changeId: string;
  /** The session state the change was judged against; a commit on any other state is stale. */
  stateId: string;
  valid: boolean;
  /** The engine's own refusal text, so a model can fix the request. */
  errors: string[];
  warnings: string[];
  /** Questions for the person when the request is ambiguous or over budget. */
  ask: string[];
  /** Tokens the Allocator priced the change at; null when it was refused before pricing. */
  price: number | null;
  budget: { granted: number | null; remainingAfter: number | null };
  /** Fairness checks (#304, H3); empty at design time in H1. */
  fairness: string[];
}

export type HarnessVerdictArtifact = HarnessVerdictArtifactV1;

/** What a commit applied, with the Allocator's receipt for it. */
export interface HarnessReceiptArtifactV1 {
  schema: typeof HARNESS_RECEIPT_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  changeId: string;
  /** `meta.id` of the verdict that approved the change. */
  verdictId: string;
  /** Tick the change took effect; null at design time. An injection's is the next tick boundary (#933). */
  appliedAtTick: number | null;
  /** The session state after the commit (the built level's content id). */
  stateId: string;
  /** The Allocator's receipt for the build; null for a removal, which builds and costs nothing (#933). */
  budgetReceipt: BudgetReceiptArtifactV1 | null;
  /** Tokens the change spent: a level's whole total, an injection its element's lines only (#933). */
  price?: number;
  /** Counts of what was built, in words, for a model to compare with the request. */
  summary: string;
}

export type HarnessReceiptArtifact = HarnessReceiptArtifactV1;

// -------------------------
// Build a level from recipes (#1242)
// -------------------------
// A grade, the player's delver, a seed and a model's recipe choices become a level. Each step leaves one
// of these, stamped by the persona that produced it: the plan by the Director (intent translation), the
// usage by the Orchestrator (the model round it hosted), the cost by the Allocator (spend and money).

export const LEVEL_BUILD_PLAN_SCHEMA = "agon/LevelBuildPlan";
export const LEVEL_BUILD_USAGE_SCHEMA = "agon/LevelBuildUsage";
export const LEVEL_BUILD_COST_SCHEMA = "agon/LevelBuildCost";

export type LevelBuildLayer = "entry" | "threat" | "reward" | "final";

/** One recipe the model chose for one layer of the level. `id` is `<kind>:<name>`, never a raw spec. */
export interface LevelBuildChoice {
  layer: LevelBuildLayer;
  id: string;
  /** The recipe's own parameters (`recipe`, `kind`, `vital`), as its catalogue row lists them. */
  params?: Record<string, string>;
  count?: number;
  /** A strategy recipe name, given beside a configuration recipe. */
  strategy?: string;
}

/** The Director's constrained plan: same intent and seed, same plan. Names only retrievable recipes. */
export interface LevelBuildPlanArtifactV1 {
  schema: typeof LEVEL_BUILD_PLAN_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  /** `contentIdOf({ grade, budgetOverride?, delver, seed, choices })`. */
  planId: string;
  /** H (easiest) to S (ultra hard). */
  grade: string;
  /** Set only when the build's budget is not the grade's. */
  budgetOverride?: number;
  seed: number;
  /** The player's delver: its spec as typed and the profile the fit is judged on. */
  delver: { spec: string; profile: Record<string, unknown> };
  choices: LevelBuildChoice[];
  /** What the plan hands the BuildSpec (`plan.hints`): the placement tactics its choices name. */
  hints: { tactics: string[] };
}

export type LevelBuildPlanArtifact = LevelBuildPlanArtifactV1;

/** What a model round used, captured by the Orchestrator that hosted it. Every attempt leaves one. */
export interface LevelBuildUsageArtifactV1 {
  schema: typeof LEVEL_BUILD_USAGE_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  provider: string | null;
  model: string | null;
  /** Model calls, recipe look-ups included. */
  rounds: number;
  infoCalls: number;
  /** Commit attempts the model made. */
  turns: number;
  /** Tokens as the provider reported them; the split is null when it reported only a total. */
  tokens: { total: number; input: number | null; output: number | null };
  llmMs: number;
  llmRetries: number;
  stopReason: string | null;
  outcome: "chosen" | "no_plan";
  /** Why a round produced no plan (model error, cap, no tool call). */
  error: string | null;
}

export type LevelBuildUsageArtifact = LevelBuildUsageArtifactV1;

/** The price of one model-assisted build, shown to the caller; unknown money is `known: false`, never zero. */
export interface LevelBuildCostArtifactV1 {
  schema: typeof LEVEL_BUILD_COST_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  planId: string;
  /** The grade budget as a versioned envelope (`resolveBuildEnvelope`). */
  envelope: Record<string, unknown>;
  /** The build's receipt against the envelope (`reconcileLevelBuild`). */
  spend: { status: string; budgetTokens: number; spentTokens: number | null; remainingTokens: number | null; withinBudget: boolean; budgetOverride?: number };
  /** Model usage for the build, copied from the Orchestrator's artifact. */
  usage: { provider: string | null; model: string | null; rounds: number; tokens: { total: number; input: number | null; output: number | null } };
  /** Money, when the caller gave a price for the model. `known: false` carries the reason. */
  money: { known: true; amount: number; currency: string; basis: string } | { known: false; reason: string };
}

export type LevelBuildCostArtifact = LevelBuildCostArtifactV1;

/**
 * A failed or denied harness run, exported as a replayable regression scenario (#935). It holds the
 * request, the tools and policy the run had, and the model's replies in order, so replaying it calls
 * no model: the same replies go through the CURRENT engine, and the outcome says whether the failure
 * still happens. `scenarioId` is the content id of what is replayed, so the same failure exported
 * twice is one scenario.
 */
export interface HarnessScenarioArtifactV1 {
  schema: typeof HARNESS_SCENARIO_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  /** `contentIdOf({ request, system, tools, policy, capability, replies, authorSeed })`. */
  scenarioId: string;
  request: string;
  /** The system prompt the run used; null when it used the Orchestrator's default. */
  system: string | null;
  tools: Array<Record<string, unknown>>;
  policy: Record<string, unknown>;
  capability: Record<string, unknown>;
  /** The model's answers in order, in the recorded provider's shape. */
  replies: Array<Record<string, unknown>>;
  /** The author host's seed when the request carried none; null when unknown. */
  authorSeed: number | null;
  /** Why it was exported: `stop:<reason>`, `refused`, `schema_invalid`, `late_success`. */
  reasons: string[];
  /** What the original run did, to compare a replay against. */
  expect: {
    stopReason: string;
    outcomes: string[];
    firstSuccessTurn: number | null;
    errors: string[];
  };
  /** Who produced it, so accuracy is tracked per engine release and per model. */
  source: {
    engineVersion: string;
    provider: string | null;
    model: string | null;
    transport: string | null;
    policyId: string | null;
    rounds: number;
    tokens: number;
  };
}

export type HarnessScenarioArtifact = HarnessScenarioArtifactV1;

// -------------------------
// Character state (#868)
// -------------------------

export const CHARACTER_STATE_SCHEMA = "agon/CharacterState";

/** One vital as it carries between levels: its ceiling and regen (it arrives full). */
export interface CarriedVitalV1 {
  max: number;
  regen: number;
}

/**
 * The player's character as it leaves a level, to arrive in the next (#868). Holdings carry
 * (affinities with their stacks and intensity, equipped slots, the pack), vitals refill, and a
 * grant that lasts one level (`permanenceMode: "level"`) is taken back off. The Configurator
 * produces it and seats it; the Allocator prices it on arrival.
 */
export interface CharacterStateArtifactV1 {
  schema: typeof CHARACTER_STATE_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  /** The actor it was in the level it left. */
  actorId: string;
  /** The level it left, when known. */
  fromLevel?: { simConfigId: string; initialStateId: string };
  character: {
    defeatVital: "health" | "durability";
    vitals: Partial<Record<"health" | "durability" | "mana" | "stamina", CarriedVitalV1>>;
    affinitySlots?: number;
    affinities: { kind: string; expression: string; stacks: number; intensity?: number }[];
    /** Equipped affinity keys in equip order; the rest of `affinities` is the pack. */
    equippedAffinityKeys: string[];
    equippedAffinityStacks?: Record<string, number>;
    equippedAffinityIntensity?: Record<string, number>;
  };
}

export type CharacterStateArtifact = CharacterStateArtifactV1;

// -------------------------
// Agent authoring contract
// -------------------------

export const AGENT_COMMAND_REQUEST_SCHEMA = "agon/AgentCommandRequestArtifact";

export type AgentCommandAction = "author" | "configure";
export type AgentCommandObjectKind =
  | "room"
  | "floor_tile"
  | "hazard"
  | "hazard"
  | "resource"
  | "delver"
  | "warden"
  | "shared_config";
export type AgentCommandCompileTarget =
  | "build_spec_intent"
  | "build_spec_plan"
  | "build_spec_configurator"
  | "artifact_extension";
export type AgentCommandDirectiveSource = "text" | "flag" | "object_flag" | "budget_artifact" | "allocator_default";
export type AgentCommandOptimizationPriority = "low" | "medium" | "high";
export type AgentCommandOptimizationScope = AgentCommandObjectKind | "shared_config";
export type AgentCommandOptimizationGoalKind =
  | "maximize_budget_spend"
  | "maximize_vital_max"
  | "maximize_vital_regen";
/**
 * Type mirror of `AUTHORING_VALIDATION_OUTCOMES` in `contracts/spend-protocol.js`,
 * which is the runtime origin these values are read from (CR.9 M4). `build-spec.js`
 * validates against it and `allocator/budget-fulfillment.js` produces two of the four;
 * `invalid_requirements` is an accepted input value with no producer here.
 */
export type AgentCommandValidationOutcome =
  | "valid"
  | "invalid_requirements"
  | "conflicting_requirements"
  | "insufficient_budget";

export interface AgentCommandHardConstraintSetV1 {
  /** Total token budget is a hard cap; later fulfillment must not exceed it. */
  hardBudget?: {
    totalTokens: number;
    sources?: AgentCommandDirectiveSource[];
  };
}

export interface AgentCommandOptimizationGoalV1 {
  /** Canonical optimization direction for later deterministic fulfillment. */
  kind: AgentCommandOptimizationGoalKind;
  /** Target authored object scope for this optimization direction. */
  scope: AgentCommandOptimizationScope;
  /** Optional qualitative priority for later tie-breaking. */
  priority?: AgentCommandOptimizationPriority;
  /** Optional vital target when optimizing actor vitals or regen. */
  vital?: "health" | "mana" | "stamina" | "durability";
  /** Where the optimization direction came from. */
  source?: AgentCommandDirectiveSource;
}

export interface AgentCommandValidationIssueV1 {
  /** Stable machine-readable failure code. */
  code: string;
  /** Human-readable deterministic explanation. */
  message: string;
  /** Optional dot/bracket path for the blocking field or authored object. */
  path?: string;
}

export interface AgentCommandValidationV1 {
  /** Aggregate outcome for the request or compiled spec. */
  outcome: AgentCommandValidationOutcome;
  /** Stable user-facing summary for the overall validation result. */
  summary: string;
  /** Ordered blocking issues that explain the outcome. */
  issues: AgentCommandValidationIssueV1[];
}

export interface AgentCommandObjectRequestV1 {
  /** Canonical authored object kind. */
  kind: AgentCommandObjectKind;
  /** Original text span or normalized object prompt for this authored object. */
  prompt: string;
  /** Optional stable id for updates/reconfiguration flows. */
  id?: string;
  /** Optional object multiplicity for additive authoring. */
  count?: number;
  /** Optional object-specific structured attributes. */
  attributes?: Record<string, unknown>;
  /** Optional optimization directions for this authored object. */
  optimizationGoals?: AgentCommandOptimizationGoalV1[];
}

export interface AgentCommandCompilationRouteV1 {
  /** Downstream compilation target for this object kind. */
  target: AgentCommandCompileTarget;
  /** Dot path in BuildSpec/configurator payloads when target is build_spec_* . */
  path?: string;
  /** Schema name for additive artifacts when target is artifact_extension. */
  artifactSchema?: string;
  /** Existing additive flow that already satisfies this route. */
  legacyFlow?: string;
}

export interface AgentCommandCompilationRuleV1 {
  /** Authored object kind governed by this rule. */
  kind: AgentCommandObjectKind;
  /** Ordered compilation routes for this kind. */
  compileTo: AgentCommandCompilationRouteV1[];
  /** Optional implementor notes for later parser/mapper work. */
  notes?: string[];
}

export interface AgentCommandSharedConfigV1 extends Record<string, unknown> {
  dungeonAffinity?: string;
  budgetTokens?: number;
  dungeonBudgetTokens?: number;
  delverBudgetTokens?: number;
  levelSize?: string;
  roomCount?: number;
  constraints?: AgentCommandHardConstraintSetV1;
  optimizationGoals?: AgentCommandOptimizationGoalV1[];
}

export interface AgentCommandCompatibilityV1 {
  /** Contract is additive and must preserve existing direct commands. */
  preserveExistingCommands?: boolean;
  /** Existing commands/flows that remain supported during rollout. */
  supportedLegacyFlows?: string[];
  /** Optional notes for migration/backward compatibility. */
  notes?: string[];
}

export interface AgentCommandRequestArtifactV1 {
  schema: typeof AGENT_COMMAND_REQUEST_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;

  /** Canonical agent-originated authoring command. */
  command: {
    action: AgentCommandAction;
    text: string;
    source: string;
    taxonomyVersion: 1;
  };

  /** Normalized authored objects extracted from the command text. */
  objects: AgentCommandObjectRequestV1[];

  /** Optional shared configuration that applies across authored objects. */
  sharedConfig?: AgentCommandSharedConfigV1;

  /** Optional deterministic validation result for rejected authoring requests. */
  validation?: AgentCommandValidationV1;

  /** Explicit compilation mapping for each authored object kind. */
  compilation: {
    rules: AgentCommandCompilationRuleV1[];
  };

  /** Explicit backward compatibility expectations for current flows. */
  compatibility?: AgentCommandCompatibilityV1;
}

export type AgentCommandRequestArtifact = AgentCommandRequestArtifactV1;

// -------------------------
// Build spec intake (CLI/UI)
// -------------------------

export const BUILD_SPEC_SCHEMA = "agon/BuildSpec";

export interface BuildSpecMeta {
  /** Unique identifier for this spec. */
  id: string;
  /** Identifier for the run this spec belongs to (UUID/ULID/etc.). */
  runId: string;
  /** Creation timestamp (UTC). */
  createdAt: IsoUtcTimestamp;
  /** Source system for this spec (e.g., "ui-web", "cli-agent"). */
  source: string;
  /** Optional correlation id for external systems (e.g., request id). */
  correlationId?: string;
  /** Optional human/AI readable note for debugging. */
  note?: string;
}

export interface BuildSpecAdapterCaptureV1 {
  /** Adapter name to invoke (e.g., "ipfs", "blockchain", "llm"). */
  adapter: string;
  /** Adapter request payload; shape is adapter-specific. */
  request?: Record<string, unknown>;
  /** Optional content type override for captured payload. */
  contentType?: string;
  /** Optional fixture path for adapter responses. */
  fixturePath?: string;
  /** Optional reference for captured output. */
  outputRef?: ArtifactRef;
}

export interface BuildSpecRoomHintV1 {
  affinity?: string;
  hazard?: string;
  hazardAffinity?: string;
}

export interface BuildSpecActorHintV1 {
  role?: string;
  count?: number;
  affinity?: string;
  motivation?: string;
  motivations?: string[];
  strength?: number;
}

export interface BuildSpecActorGroupHintV1 {
  role?: string;
  count?: number;
}

export interface BuildSpecAgentHintsV1 extends Record<string, unknown> {
  budgetTokens?: number;
  /** Optional separate budget cap for dungeon-side objects (rooms, tiles, hazards). */
  dungeonBudgetTokens?: number;
  /** Optional separate budget cap for delver-side objects (delvers, wardens). */
  delverBudgetTokens?: number;
  /** #422: the level's difficulty grade (H..S), when one set the budget. */
  grade?: string;
  levelSize?: string;
  levelAffinity?: string;
  roomCount?: number;
  rooms?: BuildSpecRoomHintV1[];
  actors?: BuildSpecActorHintV1[];
  actorGroups?: BuildSpecActorGroupHintV1[];
}

export interface BuildSpecAuthoringV1 {
  /** Optional reference to the canonical agent command request. */
  requestRef?: ArtifactRef;
  /** Optional inline request for self-contained build specs. */
  request?: AgentCommandRequestArtifact;
  /** Canonical object kinds represented by this spec. */
  objectKinds?: AgentCommandObjectKind[];
  /** Explicit hard constraints extracted from authoring inputs. */
  constraints?: AgentCommandHardConstraintSetV1;
  /** Explicit optimization directions extracted from authoring inputs. */
  optimizationGoals?: AgentCommandOptimizationGoalV1[];
  /** Optional deterministic validation result for rejected authoring requests. */
  validation?: AgentCommandValidationV1;
}

/**
 * Agent-facing build spec that feeds the CLI/UI.
 * The agent translates informal prompts into this structured format.
 */
export interface BuildSpecV1 {
  schema: typeof BUILD_SPEC_SCHEMA;
  schemaVersion: 1;
  meta: BuildSpecMeta;

  /** High-level intent for the Director to translate. */
  intent: {
    goal: string;
    tags?: string[];
    hints?: BuildSpecAgentHintsV1;
  };

  /** Optional plan hints to seed the Director. */
  plan?: {
    hints?: Record<string, unknown> & {
      /** #396: the plan's placement tactics, as the Director read them. */
      tactics?: PlanTacticV1[];
    };
  };

  /** Optional configurator inputs (implementation-specific). */
  configurator?: {
    inputs?: BuildSpecAgentHintsV1;
  };

  /** Optional normalized authoring provenance for agent-authored requests. */
  authoring?: BuildSpecAuthoringV1;

  /** Optional budget inputs (refs or inline artifacts). */
  budget?: {
    budgetRef?: ArtifactRef;
    priceListRef?: ArtifactRef;
    receiptRef?: ArtifactRef;
    budget?: BudgetArtifact;
    // M9: was `PriceList`, which is not a type in this file — only the SCHEMA constant
    // has that name. Its two neighbours already used the artifact aliases.
    priceList?: PriceListArtifact;
    receipt?: BudgetReceiptArtifact;
  };

  /** Optional adapter capture requests. */
  adapters?: {
    capture?: BuildSpecAdapterCaptureV1[];
  };
}

export type BuildSpec = BuildSpecV1;

// -------------------------
// Orchestrator → Director
// -------------------------

export const INTENT_ENVELOPE_SCHEMA = "agon/IntentEnvelope";

/**
 * Normalized request envelope created at the boundary (UI/CLI/API/automation).
 * This is a runtime artifact only; `core-ts` never consumes it directly.
 */
export interface IntentEnvelopeV1 {
  schema: typeof INTENT_ENVELOPE_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;

  /** Where this request came from (e.g., "ui-web", "cli", "api", "automation"). */
  source: string;

  /**
   * High-level intent payload. Keep this intentionally loose.
   * Director is responsible for structuring this into a PlanArtifact.
   */
  intent: {
    /** Freeform goal description or command string. */
    goal: string;
    /** Optional tags that may influence planning (theme, difficulty, etc.). */
    tags?: string[];
    /** Optional structured hints (kept minimal and permissive). */
    hints?: Record<string, unknown>;
  };

  /** Optional external context captured as immutable inputs (never fetched during replay). */
  context?: {
    /** Any files, prompts, or external blobs captured at intake time. */
    capturedInputs?: Array<{ name: string; contentType?: string; dataRef?: ArtifactRef }>;
  };
}

export type IntentEnvelope = IntentEnvelopeV1;

// -------------------------
// Director → Configurator
// -------------------------

export const PLAN_ARTIFACT_SCHEMA = "agon/PlanArtifact";

/**
 * Structured plan produced by Director. This is still *not* executable configuration.
 * Configurator transforms this into SimConfigArtifact + InitialStateArtifact.
 */
export interface PlanArtifactV1 {
  schema: typeof PLAN_ARTIFACT_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;

  /** Reference to the originating intent. */
  intentRef: ArtifactRef;

  /**
   * What should be attempted (goals, priorities, constraints at the plan level).
   * Avoid layout specifics here.
   */
  plan: {
    objectives: Array<{
      id: string;
      description: string;
      priority: number; // lower = higher priority
    }>;

    /** Thematic guidance (optional, non-binding). */
    theme?: {
      name?: string;
      tags?: string[];
    };

    /** High-level constraints to be respected downstream (non-physics). */
    constraints?: Record<string, unknown>;
  };

  /**
   * Optional plan-to-persona directives (still not implementation details).
   * Examples: "prefer exploration", "keep actor count low", etc.
   */
  directives?: Record<string, unknown> & {
    /** #396: placement tactics for the Configurator to compile, in order. */
    tactics?: PlanTacticV1[];
  };
}

/**
 * #396 — one placement tactic in a plan: a named, parameterised pattern such as `ambush`,
 * `retinue`, `minefield`, `shrine`, `boss_room` or `maze`. The Director owns which ids exist; params are a flat map of strings and numbers.
 * Additive and optional, so PlanArtifact and BuildSpec stay at schemaVersion 1.
 */
export interface PlanTacticV1 {
  tactic: string;
  params?: Record<string, string | number>;
}

export type PlanArtifact = PlanArtifactV1;

// -------------------------
// Director → downstream (hazard seeding)
// -------------------------

/**
 * Effect emitted by the Director for each affinity-tagged room in the intent.
 * Downstream consumers (Configurator, Allocator) use this to auto-seed hazards.
 * This is effect data only — not a boundary-crossing artifact.
 */
export interface HazardProposalEffect {
  kind: "hazard_proposal";
  /** Affinity that the hazard should carry (e.g. "fire", "frost", "poison"). */
  affinity: string;
  /** Index / stable reference for the originating room hint (0-based). */
  roomIndex: number;
  /** Token budget ceiling for this hazard, derived from the layout pool share. */
  budgetCeiling: number;
  /** Originating persona. */
  personaRef: string;
  /** Reference to the plan artifact this proposal belongs to. */
  planRef?: ArtifactRef;
}

// -------------------------
// Budgeting (Director/Configurator/Actor → Allocator)
// -------------------------

export const BUDGET_ARTIFACT_SCHEMA = "agon/BudgetArtifact";
export const BUDGET_RECEIPT_ARTIFACT_SCHEMA = "agon/BudgetReceiptArtifact";
export const RUNTIME_BUDGET_RECEIPT_SCHEMA = "agon/RuntimeBudgetReceiptArtifact";
export const SPEND_PROPOSAL_SCHEMA = "agon/SpendProposal";
export const PRICE_LIST_SCHEMA = "agon/PriceList";
export const BUDGET_ALLOCATION_SCHEMA = "agon/BudgetAllocationArtifact";

export interface BudgetCategoryCaps {
  /**
   * Category caps (e.g., "movement", "cognition", "structure", "effects").
   * Canonical location for caps is SimConfigArtifactV1.constraints.categoryCaps.
   */
  caps: Record<string, number>;
}

// -------------------------
// Token budgets (Orchestrator → Director → Configurator → Allocator)
// -------------------------

export interface BudgetArtifactV1 {
  schema: typeof BUDGET_ARTIFACT_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  budget: {
    /** Total budget in tokens. */
    tokens: number;
    /** Optional owner reference (e.g., player, wallet, or scenario). */
    ownerRef?: ArtifactRef;
    /** Optional notes for audit/trace. */
    notes?: string;
  };
}

export interface ScenarioCategorySpend {
  actual: number;
  target: number;
  usagePercent: number;
}

export interface BudgetReceiptLineItemV1 {
  id: string;
  kind: string;
  quantity: number;
  unitCost: number;
  totalCost: number;
  status: "approved" | "denied" | "partial";
  category?: SpendProposalCategory;
  artifactRef?: ArtifactRef;
  subjectRef?: ArtifactRef;
  detail?: unknown;
}

export interface BudgetReceiptPoolStatusV1 {
  id: string;
  capTokens: number;
  spentTokens: number;
  remainingTokens: number;
  status: "approved" | "denied";
}

export interface BudgetReceiptArtifactV1 {
  schema: typeof BUDGET_RECEIPT_ARTIFACT_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  budgetRef: ArtifactRef;
  priceListRef: ArtifactRef;
  proposalRef?: ArtifactRef;
  allocationRef?: ArtifactRef;
  status: "approved" | "denied" | "partial";
  totalCost: number;
  remaining: number;
  lineItems: BudgetReceiptLineItemV1[];
  poolStatuses?: BudgetReceiptPoolStatusV1[];
  scenarioSpendReport?: {
    budget: number;
    totalSpend: number;
    remainingBudget: number;
    overBudget: boolean;
    categories: {
      rooms: ScenarioCategorySpend;
      floor_tiles: ScenarioCategorySpend;
      // M9: `hazards` was declared twice here. The real key set is these seven, and the
      // fixture named "full-categories" carries exactly seven.
      hazards: ScenarioCategorySpend;
      resources: ScenarioCategorySpend;
      delvers: ScenarioCategorySpend;
      wardens: ScenarioCategorySpend;
      shared_system: ScenarioCategorySpend;
    };
    totalBudgetUsagePercent: number;
    incentive: {
      actualRatio: number;
      targetRatio: number;
      mismatch: number;
      multiplier: number;
    };
  };
}

export type BudgetArtifact = BudgetArtifactV1;
export type BudgetReceiptArtifact = BudgetReceiptArtifactV1;

/** Allocator-issued accounting outcome for one submitted runtime action. */
export interface RuntimeBudgetReceiptRowV1 {
  /** Null when the originating action supplied no actor id; runtime must not infer one. */
  actorId: string | null;
  tick: number;
  actionKind: string;
  outcome: "accepted" | "rejected";
  units: number;
  source: "allocator_runtime_action_price_v1";
  /** Present for a rejected runtime outcome when runtime has a structured reason. */
  reason?: string;
}

export interface RuntimeBudgetActorTotalV1 {
  actorId: string;
  units: number;
}

/**
 * A descriptive, replayable runtime-work receipt. It does not participate in
 * action acceptance or core category-cap enforcement.
 */
export interface RuntimeBudgetReceiptArtifactV1 {
  schema: typeof RUNTIME_BUDGET_RECEIPT_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  unit: "runtimeBudgetUnits";
  enforcement: "descriptive";
  rows: RuntimeBudgetReceiptRowV1[];
  actorTotals: RuntimeBudgetActorTotalV1[];
  unattributedUnits: number;
  totalUnits: number;
}

export type RuntimeBudgetReceiptArtifact = RuntimeBudgetReceiptArtifactV1;

export interface BudgetAllocationPoolV1 {
  id: string;
  tokens: number;
  notes?: string;
}

export interface BudgetAllocationPolicyV1 {
  reserveTokens?: number;
  maxActorSpend?: number;
}

export interface BudgetAllocationArtifactV1 {
  schema: typeof BUDGET_ALLOCATION_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  budgetRef: ArtifactRef;
  priceListRef: ArtifactRef;
  pools: BudgetAllocationPoolV1[];
  policy?: BudgetAllocationPolicyV1;
}

export type BudgetAllocationArtifact = BudgetAllocationArtifactV1;

// M9: `"hazards"` appeared twice. A duplicate union member is legal TypeScript and raises
// nothing, which is why this copy outlived the interface's — the same duplication is in
// `SandboxEntityCategory` below and in `allocator/incentive-model.js`'s REPORT_CATEGORIES,
// where every use runs through Object.fromEntries and the repeat is inert.
export type SpendProposalCategory =
  | "rooms"
  | "floor_tiles"
  | "hazards"
  | "resources"
  | "delvers"
  | "wardens"
  | "shared_system";

export interface SpendProposalItemV1 {
  id: string;
  kind: string;
  quantity?: number;
  /** Canonical spend category for attribution and reporting. */
  category?: SpendProposalCategory;
  /** Per-unit token cost (base: 1 health point = 1 token). */
  unitCost?: number;
  /** Total token cost for this line item (unitCost × quantity). */
  totalCost?: number;
  /** Approval status from the Allocator. */
  status?: "approved" | "denied" | "partial";
  /** Reference to the generated artifact this line item funded. */
  artifactRef?: ArtifactRef;
  /** Reference to the subject entity (e.g. a specific actor or tile) this item covers. */
  subjectRef?: ArtifactRef;
  /** Optional free-form attribution detail for audit/trace. */
  detail?: unknown;
}

export interface SpendProposalV1 {
  schema: typeof SPEND_PROPOSAL_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  items: SpendProposalItemV1[];
}

export type SpendProposal = SpendProposalV1;

// -------------------------------------------------------------------------
// Propose / judge protocol (Allocator <-> Configurator) — CR.9 M3
// -------------------------------------------------------------------------
//
// The finding: budget maximization was building its own cards. The Allocator
// enumerated (manaRegen, manaMax) pairs, assembled candidate cards, filled their
// vitals and encoded configuration-validity rules — the Configurator's chartered
// role — and then priced the result. "The Allocator prices a config it did not
// author" was false; it authored and then priced its own work.
//
// These three types are the exchange that makes it true. The negotiation loop was
// already present, FUSED inside `maximizeBudgetCappedDelverCard`: propose -> price
// -> reject -> revise -> re-price. M3 splits the halves across the persona line.
//
//   Allocator    -> Configurator   BudgetEnvelope         "spend up to this"
//   Configurator -> Allocator      ConfigurationCandidate "here is a valid card"
//   Allocator    -> Configurator   SpendVerdict           "approved at N / rejected because"
//
// THE CAP IS VISIBLE, THE PRICES ARE NOT. The Configurator must see the cap or its
// enumeration is unbounded — today's bounds are budget-derived
// (`floor(sqrt(perUnitBudget/5)) + 2`), and termination depends on that. It must NOT
// see prices, or it is pricing again and nothing has changed. Cap-visible /
// price-opaque is the only line that satisfies both, and it is what "prices what it
// did not author" means operationally.
//
// WHY NO `meta`. ArtifactMeta is documented above as the metadata of *top-level*
// artifacts, and these are neither top-level nor persisted: a single delver round
// exchanges hundreds of candidates inside one pure, deterministic search. Stamping
// each with an id and a `createdAt` would require a clock inside the maximizer —
// which the charter forbids reading and which would make the search non-reproducible
// — to produce identifiers nothing ever reads. They carry `schema`/`schemaVersion`
// so the exchange is still versioned and discriminable.

export const BUDGET_ENVELOPE_SCHEMA = "agon/BudgetEnvelope";

/**
 * Allocator -> Configurator. The spending room available for one card, and nothing
 * else. Deliberately carries no prices, no price list and no line items.
 */
export interface BudgetEnvelopeV1 {
  schema: typeof BUDGET_ENVELOPE_SCHEMA;
  schemaVersion: 1;
  /** Total tokens available for this card across all of its copies. */
  capTokens: number;
  /** Tokens available for a single copy (`floor(capTokens / count)`). */
  perUnitCapTokens: number;
  /** Copies of this card the cap has to cover. */
  count: number;
}

export type BudgetEnvelope = BudgetEnvelopeV1;

export const CONFIGURATION_CANDIDATE_SCHEMA = "agon/ConfigurationCandidate";

/**
 * Configurator -> Allocator. One structurally valid, fully assembled card the
 * Allocator may price. The Configurator guarantees validity; the Allocator
 * guarantees nothing about it except a verdict.
 *
 * `preference` is the Configurator's own ordering signal, and it is OPAQUE by
 * design: the Allocator compares tuples lexicographically as plain numbers and
 * never learns that index 0 means "mana regen". That is what keeps
 * `optimizationGoals` — Director/Configurator intent — out of Allocator policy while
 * still reproducing today's exact tie-breaking.
 *
 * `motivations` arrive NORMALIZED. Before M3 the Allocator imported the
 * Configurator's `normalizeMotivations` to clean raw input mid-price; now the author
 * publishes the normalized form and the Allocator prices only published fields.
 */
export interface ConfigurationCandidateV1 {
  schema: typeof CONFIGURATION_CANDIDATE_SCHEMA;
  schemaVersion: 1;
  /** Stable identity of the candidate within its round (`delver[1]#12`). */
  candidateId: string;
  /**
   * The assembled card, exactly as it should be handed back downstream if this
   * candidate wins. Its `motivations` stay in the AUTHORED form the caller supplied.
   */
  card: Record<string, unknown>;
  /**
   * The published projection the Allocator is allowed to price, and the only part of
   * the candidate it reads. `motivations` here are normalized by the Configurator, so
   * the Allocator never runs the vocabulary rules itself.
   */
  priceable: {
    normalizedMotivations: unknown[];
    affinities: unknown[];
    vitals: Record<string, unknown>;
  };
  /** Opaque ordering signal, compared lexicographically by the Allocator. */
  preference: number[];
}

export type ConfigurationCandidate = ConfigurationCandidateV1;

export const SPEND_VERDICT_SCHEMA = "agon/SpendVerdict";

/**
 * Reject reasons. Closed union, so a verdict cannot carry an unclassifiable refusal.
 *
 * ⚠️ CR.9 M4 NARROWED THIS, and the correction is the milestone's finding. The union
 * used to also list `invalid_requirements` and `conflicting_requirements`, which
 * NOTHING has ever produced on a verdict: they are `AgentCommandValidationOutcome`
 * values (above), misfiled here. The M4 plan row read "promote
 * AUTHORING_VALIDATION_OUTCOMES into the SpendVerdict reason codes", which assumed the
 * two sets merge; reading the code says they answer different questions and merging
 * them would make both vaguer. A CANDIDATE is judged `over_cap` or `not_priceable`; a
 * REQUEST is judged `insufficient_budget` or `conflicting_requirements`. A candidate is
 * never short of budget — the budget is what it is being judged against.
 *
 * The runtime origin for both vocabularies is `contracts/spend-protocol.js`, which
 * runtime `.js` modules can import (this file they cannot). This union is its type
 * mirror; `single-origin.test.js` fails if either is declared anywhere else, and
 * `allocator-spend-verdict-reasons.test.js` asserts the two agree member-for-member.
 */
export type SpendVerdictRejectReason =
  | "over_cap"
  | "not_priceable";

/**
 * Allocator -> Configurator. The judgement on exactly one candidate.
 *
 * A rejection is a first-class result, not a `continue`. In the fused loop both
 * over-cap outcomes were bare `continue` statements, so "why did the budget not get
 * spent" had no answer anywhere in the system.
 */
export interface SpendVerdictV1 {
  schema: typeof SPEND_VERDICT_SCHEMA;
  schemaVersion: 1;
  candidateId: string;
  approved: boolean;
  /** Cost of one copy. Present only when approved. */
  unitCostTokens?: number;
  /** Total token cost across all copies (`unitCostTokens × count`). Approved only. */
  costTokens?: number;
  /**
   * Tokens still unspent under the per-unit cap (`perUnitCapTokens - unitCostTokens`).
   *
   * This is what makes revision a ROUND TRIP rather than a field. Today's fill step
   * spends `perUnitBudget - candidateCost` on stamina/mana, so the revised card is a
   * function of the PRICE — the Configurator cannot supply it up front without
   * pricing. So the Allocator judges, publishes the remaining room, and asks the
   * Configurator to revise; the Allocator still never assembles a card.
   *
   * Publishing a remainder does not breach the price-opaque rule in any way that
   * matters: remaining budget is a spend fact, which is the Allocator's to state, and
   * it is the same class of disclosure as the cap itself.
   */
  remainingTokens?: number;
  /** Why the candidate was refused. Present only when rejected. */
  reason?: SpendVerdictRejectReason;
}

export type SpendVerdict = SpendVerdictV1;

// -------------------------
// Price list (Orchestrator → Allocator)
// -------------------------

export interface PriceListItemLegacyV1 {
  key: string;
  /** Cost in tokens for one unit of the item. */
  unitCost: number;
  /** Optional unit label (e.g., "hp", "tick", "actor"). */
  unit?: string;
  /** Optional description for clarity/audit. */
  description?: string;
}

export interface PriceListItemTokenV1 {
  id: string;
  kind: string;
  /** Cost in tokens for one unit of the item. */
  unitCost?: number;
  /** Legacy cost field retained for old fixtures and imported artifacts. */
  costTokens?: number;
  /** Formula used to convert quantity into total cost. */
  formula?: "linear" | "quadratic" | "triangular";
  /** Optional description for clarity/audit. */
  notes?: string;
  description?: string;
}

export type PriceListItemV1 = PriceListItemLegacyV1 | PriceListItemTokenV1;

export interface PriceListArtifactV1 {
  schema: typeof PRICE_LIST_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;

  /** Source reference (e.g., IPFS CID) captured for replay. */
  sourceRef?: string;

  /** Price list entries keyed by stable identifiers. */
  items: PriceListItemV1[];
}

export type PriceListArtifact = PriceListArtifactV1;

// -------------------------
// Configurator → core-ts inputs (via bindings)
// -------------------------

export const SIM_CONFIG_SCHEMA = "agon/SimConfigArtifact";
export const INITIAL_STATE_SCHEMA = "agon/InitialStateArtifact";

export const EXECUTION_POLICY_SCHEMA = "agon/ExecutionPolicy";

export interface ExecutionPolicyV1 {
  schema: typeof EXECUTION_POLICY_SCHEMA;
  schemaVersion: 1;

  /**
   * Ordering strategy used by the Moderator.
   * - round_robin: iterate actors in a stable order
   * - priority: use explicit priority numbers (lower = higher priority)
   * - random_seeded: deterministic shuffle based on run seed and tick
   * - custom: interpreted by runtime using fully captured params
   */
  ordering: "round_robin" | "priority" | "random_seeded" | "custom";

  /**
   * Optional parameters for the strategy. Must be deterministic and fully captured.
   * Examples:
   * - actorSortKey: "id"
   * - prioritiesByActorId: { "a1": 0, "a2": 10 }
   * - batchSize: 16
   */
  params?: Record<string, unknown>;
}

/**
 * Executable simulation configuration. Immutable once execution begins.
 * This is consumed by the runtime runner and supplied to `core-ts` at initialization.
 */
/** #867: one level objective. `params` by kind are listed in `contracts/objectives.js`. */
export interface LevelObjectiveV1 {
  id: string;
  kind: "reach_exit" | "defeat" | "survive" | "collect" | "escort" | "within";
  params: {
    actorIds?: string[];
    role?: string;
    ticks?: number;
    count?: number;
    holdingKind?: "vital" | "affinity";
    actorId?: string;
  };
  /** false: an optional objective, for score; it never decides the outcome. */
  required: boolean;
}

export interface SimConfigArtifactV1 {
  schema: typeof SIM_CONFIG_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;

  /** References that led to this config for traceability. */
  planRef: ArtifactRef;
  budgetReceiptRef?: ArtifactRef;

  /** Deterministic seed for the run. */
  seed: number;

  /**
   * Optional execution policy used by the Moderator to transform unordered action proposals
   * into an ordered execution sequence. This is pure data and must be fully captured for replay.
   */
  executionPolicy?: ExecutionPolicyV1;

  /** Feature toggles (must be deterministic and fully captured here). */
  flags?: Record<string, boolean>;

  /**
   * Normalized terrain, with optional presentation/planning metadata.
   * All mechanical entities live in InitialState actors, never layout category lists.
   */
  layout: {
    kind: "grid";
    data: { width: number; height: number; terrain: TerrainKind[] } & Record<string, unknown>;
  };

  /** Configurator-authored vital costs, separate from Allocator token pricing. */
  actionCosts: ActorTurnCosts;

  /**
   * #867: what the level asks of the player, from the closed vocabulary in `contracts/objectives.js`.
   * Absent means one required `reach_exit`, the only goal before objectives existed, so every older
   * level plays as it did. The Configurator validates the list; the Moderator evaluates it each tick.
   */
  objectives?: LevelObjectiveV1[];

  /**
   * Externally supplied caps/limits for core enforcement.
   * Typically copied from a prior budgeting stage before execution.
   * These values initialize the core budget ledger before execution.
   */
  constraints?: {
    categoryCaps?: BudgetCategoryCaps;
    limits?: Record<string, number>;
  };
}

// -------------------------
// Budget enforcement reporting
// -------------------------

export interface BudgetEventDataV1 {
  category: string;
  cap: number;
  spent: number;
  available: number;
  /** Optional delta applied for this event. */
  delta?: number;
}

export interface BudgetLedgerViewV1 {
  caps: Record<string, number>;
  spent: Record<string, number>;
  available: Record<string, number>;
}

/**
 * Initial state description for a run. This is distinct from SimConfig to allow
 * scenario templating and state initialization policies to evolve independently.
 */
export interface InitialStateArtifactV1 {
  schema: typeof INITIAL_STATE_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;

  /** Reference to the executable config. */
  simConfigRef: ArtifactRef;

  /** All entity presets normalize to this common mechanical record. */
  actors: ActorRecord[];
  /** UI/CLI/MCP labels are keyed by actor ID, outside mechanical state. */
  presentation: Record<string, ActorPresentation>;
  /**
   * Phase 2b: standing orders the Actor follows on an actor's own turns, keyed by actor
   * ID. Optional and additive. Kept beside the roster because core owns every field of
   * an actor record. How much of one an actor follows is set by its thinking motivation.
   */
  strategies?: Record<string, ActorStrategyV1>;
  /**
   * #251: who an `escorting` actor keeps near, keyed by actor ID. Optional and additive,
   * kept beside the roster like `strategies`. A missing target is the playable delver; a
   * missing distance is the Actor's default (2 tiles). The Configurator also stamps
   * `escortOf` onto those actors so core can refuse exit dwell while the leader lives (AK-6).
   */
  escorts?: Record<string, ActorEscortV1>;
  /**
   * #408: each minion's leader, keyed by minion ID: the leader pays the minion's mana upkeep
   * every turn. Optional and additive. An escort's ally is its leader unless another is
   * authored. The Configurator stamps `minionOf` onto those actors for core, and the run
   * loader refuses a map that disagrees with them.
   */
  leaders?: Record<string, string>;
  /**
   * #675: each actor's temperament, keyed by actor ID: how adventurous its pick among the
   * tactics that fire is. Optional and additive; a whole number above 0 (an actor left out
   * takes the first tactic that fires). Only the Actor reads it; the Allocator prices it.
   */
  temperaments?: Record<string, number>;
  /**
   * #1097: the resources each guard of an `ambush` tactic was seated to guard, keyed by guard ID.
   * Optional and additive. Only the Actor reads it: a guard does not take from its own bait.
   */
  baits?: Record<string, string[]>;
}

/** #251: the ally an `escorting` actor keeps near, and within how many tiles. */
export interface ActorEscortV1 {
  target?: string;
  distance?: number;
}

/** A place on the grid, or the level's exit. */
export type StrategyPlace = { x: number; y: number } | "exit";

/** Goals run in order; guard, follow and survive never finish. Targets are actor IDs. */
export type StrategyGoalV1 =
  | { kind: "reach"; place: StrategyPlace }
  | { kind: "defeat"; target: string }
  | { kind: "take"; target: string }
  | { kind: "guard"; target: string; radius: number }
  | { kind: "follow"; target: string; distance: number }
  | { kind: "lead"; target: string; place: StrategyPlace; distance: number }
  | { kind: "hold"; place: { x: number; y: number }; ticks: number }
  | { kind: "survive"; distance: number };

export type StrategyConditionV1 =
  | { vital: "health" | "mana" | "stamina" | "durability"; below: number }
  | { hostileWithin: number }
  | { defeated: string }
  | { tickAtLeast: number };

/**
 * A tactic's action is a player command (`ActorAction` without actor and tick), or
 * `retreat`. A cast may target "nearest_hostile", resolved on the turn it fires.
 */
export interface StrategyTacticV1 {
  when: StrategyConditionV1;
  do: { kind: string; params?: Record<string, unknown> };
}

export interface ActorStrategyV1 {
  goals: StrategyGoalV1[];
  tactics?: StrategyTacticV1[];
}

export type SimConfigArtifact = SimConfigArtifactV1;
export type InitialStateArtifact = InitialStateArtifactV1;

// -------------------------
// Configurator affinity/loadout artifacts
// -------------------------

export const AFFINITY_PRESET_SCHEMA = "agon/AffinityPresetArtifact";
export const ACTOR_LOADOUT_SCHEMA = "agon/ActorLoadoutArtifact";
export const AFFINITY_SUMMARY_SCHEMA = "agon/AffinitySummary";
// Preset catalogs readers accept: v2, and v1 whose effects/abilities are ignored (#264).
export const AFFINITY_PRESET_SCHEMA_VERSIONS: readonly number[] = Object.freeze([1, 2]);

export type AffinityTargetType = "self" | "ally" | "enemy" | "area" | "barrier" | "floor";
export type AffinityStackScaling = "linear" | "multiplier";
export type AffinityAbilityKind = "attack" | "buff" | "area";

export interface AffinityEffectV1 {
  id: string;
  potency: number;
}

export interface VitalModifierV1 {
  current: number;
  max: number;
  regen: number;
}

export interface VitalModifiersV1 {
  health?: VitalModifierV1;
  mana?: VitalModifierV1;
  stamina?: VitalModifierV1;
  durability?: VitalModifierV1;
}

export interface AffinityAbilityV1 {
  id: string;
  kind: AffinityAbilityKind;
  affinityKind: AffinityKind;
  potency: number;
  manaCost?: number;
  expression?: AffinityExpression;
  targetType?: AffinityTargetType;
}

export interface AffinityPresetV1 {
  id: string;
  kind: AffinityKind;
  expression: AffinityExpression;
  manaCost: number;
  effects: {
    attack?: AffinityEffectV1;
    buff?: AffinityEffectV1;
    area?: AffinityEffectV1;
  };
  vitalsModifiers?: VitalModifiersV1;
  abilities?: AffinityAbilityV1[];
  stack: {
    max: number;
    scaling: AffinityStackScaling;
  };
}

export interface AffinityPresetArtifactV1 {
  schema: typeof AFFINITY_PRESET_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  presets: AffinityPresetV1[];
}

// v2 (#264): no `effects` (attack/buff/area) and no `abilities`. Nothing read them --
// there is no conventional attack; harm comes only from affinity casts. v1 artifacts are
// still read, and their effects/abilities are ignored.
export interface AffinityPresetV2 {
  id: string;
  kind: AffinityKind;
  expression: AffinityExpression;
  manaCost: number;
  vitalsModifiers?: VitalModifiersV1;
  stack: {
    max: number;
    scaling: AffinityStackScaling;
  };
}

export interface AffinityPresetArtifactV2 {
  schema: typeof AFFINITY_PRESET_SCHEMA;
  schemaVersion: 2;
  meta: ArtifactMeta;
  presets: AffinityPresetV2[];
}

export interface ActorLoadoutAffinityV1 {
  presetId: string;
  kind: AffinityKind;
  expression: AffinityExpression;
  stacks: number;
  /** Strength per hit or per tile (#340); `stacks` is the range. Absent reads as 1. */
  intensity?: number;
  targetType?: AffinityTargetType;
}

export interface AffinityResolvedEffectV1 {
  id: string;
  category: "vital" | "environment";
  operation: string;
  sourceType: "actor" | "hazard" | "static_hazard";
  sourceId?: string;
  kind: AffinityKind;
  expression: AffinityExpression;
  stacks: number;
  /** Strength per hit or per tile (#340); `stacks` is the range. Absent reads as 1. */
  intensity?: number;
  targetType: AffinityTargetType;
  targetVital?: "health" | "mana" | "stamina" | "durability";
  potency?: number;
  manaReserve?: number;
  minimumStacks?: number;
}

export interface ActorLoadoutV1 {
  actorId: string;
  affinities: ActorLoadoutAffinityV1[];
}

export interface ActorLoadoutArtifactV1 {
  schema: typeof ACTOR_LOADOUT_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  loadouts: ActorLoadoutV1[];
}

export type AffinityPresetArtifact = AffinityPresetArtifactV2 | AffinityPresetArtifactV1;
export type ActorLoadoutArtifact = ActorLoadoutArtifactV1;

export interface AffinitySummaryActorV1 {
  actorId: string;
  vitals: {
    health: VitalRecordV1;
    mana: VitalRecordV1;
    stamina: VitalRecordV1;
    durability: VitalRecordV1;
  };
  abilities: AffinityAbilityV1[];
  affinityStacks: Record<string, number>;
  affinityTargets?: Record<string, number>;
  resolvedEffects?: AffinityResolvedEffectV1[];
}

export interface AffinitySummaryHazardV1 {
  position: { x: number; y: number };
  vitals: {
    health: VitalRecordV1;
    mana: VitalRecordV1;
    stamina: VitalRecordV1;
    durability: VitalRecordV1;
  };
  abilities: AffinityAbilityV1[];
  affinityStacks: Record<string, number>;
  affinityTargets?: Record<string, number>;
  resolvedEffects?: AffinityResolvedEffectV1[];
}

export interface AffinitySummaryV1 {
  schema: typeof AFFINITY_SUMMARY_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  presetsRef?: ArtifactRef;
  loadoutsRef?: ArtifactRef;
  simConfigRef?: ArtifactRef;
  initialStateRef?: ArtifactRef;
  actors: AffinitySummaryActorV1[];
  hazards: AffinitySummaryHazardV1[];
}

// v2 (#264): actors and hazards no longer carry `abilities`.
export type AffinitySummaryActorV2 = Omit<AffinitySummaryActorV1, "abilities">;
export type AffinitySummaryHazardV2 = Omit<AffinitySummaryHazardV1, "abilities">;

export interface AffinitySummaryV2 {
  schema: typeof AFFINITY_SUMMARY_SCHEMA;
  schemaVersion: 2;
  meta: ArtifactMeta;
  presetsRef?: ArtifactRef;
  loadoutsRef?: ArtifactRef;
  simConfigRef?: ArtifactRef;
  initialStateRef?: ArtifactRef;
  actors: AffinitySummaryActorV2[];
  hazards: AffinitySummaryHazardV2[];
}

export type AffinitySummary = AffinitySummaryV2;

// -------------------------
// Authoring cost parameters retained until producer migration. Mechanical vital
// and capability records now come from core actor-types.ts.
// -------------------------


export interface CapabilityRecordV1 {
  movementCost?: number;
  actionCostMana?: number;
  actionCostStamina?: number;
}

// -------------------------
// Solver artifacts (runtime adapters)
// -------------------------

export const SOLVER_REQUEST_SCHEMA = "agon/SolverRequest";
export const SOLVER_RESULT_SCHEMA = "agon/SolverResult";

export interface SolverRequestV1 {
  schema: typeof SOLVER_REQUEST_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;

  /** Optional references for traceability. */
  intentRef?: ArtifactRef;
  planRef?: ArtifactRef;
  simConfigRef?: ArtifactRef;

  /**
   * Problem description to solve. Keep deterministic and fully captured here.
   *
   * `language: "smt2"` is declared intent, not a working route: nothing in this repo produces
   * a `data` string in SMT-LIB syntax, and nothing consumes `language` to decide how to parse
   * `data` (see #166). The two live problem stacks (`ConstraintProblemV1` for Allocator/
   * Configurator, `runtime-decision-v1` for Actor) both go through `language: "custom"` with a
   * structured `data` object. Using `"smt2"` today would require: an adapter that serializes
   * `data` to SMT-LIB text, and a solver port implementation that shells out to (or embeds) an
   * SMT-LIB-speaking solver and parses its output back into `SolverResultV1` -- neither exists.
   */
  problem: {
    language: "smt2" | "custom";
    data: string | Record<string, unknown>;
  };

  /** Optional solver configuration (captured for replay). */
  options?: {
    engine?: "z3" | "custom";
    version?: string;
    params?: Record<string, unknown>;
  };
}

export interface SolverResultV1 {
  schema: typeof SOLVER_RESULT_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;

  /** Reference back to the request. */
  requestRef: ArtifactRef;

  /** Solver outcome. */
  status: "sat" | "unsat" | "unknown" | "error";

  /** Optional model or solution payload. */
  model?: Record<string, unknown>;

  /** Optional diagnostics for trace/debug. */
  diagnostics?: string[];
}

export type SolverRequest = SolverRequestV1;
export type SolverResult = SolverResultV1;

// -------------------------
// LLM artifacts (runtime adapters) — CR.4 M2
// -------------------------

/**
 * The request/response pair the Orchestrator exchanges with an LLM adapter.
 *
 * WHY THIS IS NOT A CORE `EffectKind`. core-ts's `EffectKind` is backed by `Int32Array`s
 * and carries only integers (actor ids, coordinates, deltas). A prompt string, a model
 * name and an options bag cannot be represented on that bus at all, so the LLM effect
 * rides the runtime's STRUCTURED effect layer under the string kind `"llm_request"` —
 * the same place `solver_request` lives. PX.1 is unaffected: core-ts is still the sole
 * origin of the numeric `EffectKind`, and this adds no fifteenth member to it.
 *
 * WHY IT EXISTS (CR.4). `runLlmSession` currently `await`s `adapter.generate(...)` at
 * three sites inside the Orchestrator, so external IO happens inline, is not returned as
 * data, and never passes through `ports/effects.js` — inside the persona whose chartered
 * role is external interaction. These artifacts are what the persona returns INSTEAD of
 * performing the call.
 */
export const LLM_REQUEST_SCHEMA = "agon/LlmRequest";
export const LLM_RESPONSE_SCHEMA = "agon/LlmResponse";

export interface LlmRequestV1 {
  schema: typeof LLM_REQUEST_SCHEMA;
  schemaVersion: 1;

  /** Correlates the response back to this request. Derived, never generated — replay depends on it. */
  requestId: string;

  /** Model identifier the adapter should call. */
  model: string;

  /** The fully-resolved prompt. Captured here so a replay needs nothing else. */
  prompt: string;

  /** Which stage of the build conversation this request belongs to. */
  phase?: string;

  /** Adapter call configuration, captured for replay (`num_predict`, `format`, …). */
  options?: Record<string, unknown>;

  /** Response format hint passed through to the adapter. */
  format?: string;

  /** Whether the adapter should stream. Captured because it changes the response shape. */
  stream?: boolean;

  /** Optional endpoint, recorded for provenance rather than routing. */
  baseUrl?: string;
}

export interface LlmResponseV1 {
  schema: typeof LLM_RESPONSE_SCHEMA;
  schemaVersion: 1;

  /** Reference back to the request that produced it. */
  requestId: string;

  /**
   * The adapter's raw payload, unnormalized. `runLlmSession`'s `extractResponseText`
   * accepts four different shapes (`response`, `message.content`, `choices[0].message
   * .content`, `choices[0].text`), so normalization stays a reader concern and the
   * artifact records exactly what came back.
   */
  payload: Record<string, unknown>;

  /** Set when the adapter itself failed, as distinct from returning an unusable response. */
  error?: { code: string; message: string };
}

export type LlmRequest = LlmRequestV1;
export type LlmResponse = LlmResponseV1;

// -------------------------
// Runtime ↔ core-ts execution contracts
// -------------------------

export const ACTION_SCHEMA = "agon/Action";
export const EFFECT_SCHEMA = "agon/Effect";

/** Effect fulfillment category used by the Moderator to route effects deterministically. */
export type EffectFulfillment = "deterministic" | "deferred";

export const TICK_FRAME_SCHEMA = "agon/TickFrame";

export interface EffectFulfillmentRecordV1 {
  effect: EffectV1;
  status: "fulfilled" | "deferred";
  /** Deterministic outputs captured for replay. */
  result?: Record<string, unknown>;
  /** Reason for deferral or failure. */
  reason?: string;
}

/** Envelope for a simulation action; telemetry and IO requests are effects. */
export interface ActionEnvelopeV1 {
  schema: typeof ACTION_SCHEMA;
  schemaVersion: 1;
  actorId: string;
  tick: number;
}

/**
 * Unified-actor clean break: no conventional attacks or category-specific actions.
 * Core resolves the equipped pair and its stacks; callers cannot invent potency.
 * Envelope selectors stay unchanged by explicit maintainer instruction.
 */
export type ActionV1 = ActionEnvelopeV1 & ActorAction;

/**
 * Observation derived from simulation state for a specific actor.
 * Produced by `core-ts` (or by runtime via core APIs), consumed by Actor policies.
 *
 * Schema stability rules:
 * - Additive fields must be optional and backward compatible.
 * - Breaking changes require a schemaVersion bump.
 * - Do not embed internal memory layouts.
 */
/**
 * Facts emitted by `core-ts` after applying actions (or advancing ticks).
 * Annotator consumes these as read-only inputs.
 *
 * Schema stability rules:
 * - Additive fields must be optional and backward compatible.
 * - Breaking changes require a schemaVersion bump.
 * - Do not embed internal memory layouts.
 */
/**
 * NOT a standalone artifact (PA.4, 2026-07-28). `agon/Event` was retired — nothing
 * ever produced or consumed an Event artifact. This shape survives because it is the element
 * type of `TickFrameV1.emittedEvents`, which IS live: agon-impl.mjs reads it when narrating a
 * run. Consumers use `kind`, `actorId`, `targetActorId`, `targetId` and `data` — never a
 * schema envelope — so the envelope was removed rather than versioned.
 */
export interface EventV1 {
  tick: number;

  /** Stable event kind. */
  kind:
    | "action_applied"
    | "action_rejected"
    | "init_invalid"
    | "config_invalid"
    | "actor_moved"
    | "actor_blocked"
    | "durability_changed"
    | "state_changed"
    | "limit_reached"
    | "limit_violated"
    | "custom";

  /** Entity ids relevant to the event. */
  actorId?: string;

  /**
   * Event payload (data-only).
   * For limit_reached/limit_violated, use BudgetEventDataV1.
   */
  data?: Record<string, unknown>;
}

/**
 * Effects/requests emitted by `core-ts` when interaction beyond pure simulation is required.
 * These are fulfilled by runtime/adapters; core-ts never performs IO.
 *
 * Schema stability rules:
 * - Additive fields must be optional and backward compatible.
 * - Breaking changes require a schemaVersion bump.
 * - Do not embed internal memory layouts.
 */
export type EffectKind =
  | "log"
  | "telemetry"
  | "solver_request"
  | "need_external_fact"
  | "effect_fulfilled"
  | "effect_deferred"
  | "need_random"
  | "persist_required"
  | "publish_required"
  | "limit_violation"
  | "custom";

export interface EffectV1 {
  schema: typeof EFFECT_SCHEMA;
  schemaVersion: 1;

  /**
   * Deterministic effect identifier derived from state + action inputs (no clocks/random).
   * Used by adapters and personas to fulfill/track responses idempotently.
   */
  id: string;

  tick: number;

  /**
   * Indicates whether this effect may be fulfilled during `phase: "execute"` by deterministic
   * providers (no IO), or must be deferred to the Orchestrator/adapters after execution.
   */
  fulfillment: EffectFulfillment;

  kind: EffectKind;

  /**
   * Effect payload (data-only).
   * Examples:
   * - log: { message, counter, severity }
   * - telemetry: { metrics }
   * - solver_request: { intent, plan, problem }
   * - need_external_fact: { query, scope }
   */
  data?: Record<string, unknown>;

  /**
   * Optional source reference for deterministic fulfillment (e.g., ArtifactRef or captured input id).
   * If absent for need_external_fact, fulfillment must be deferred.
   */
  sourceRef?: ArtifactRef;

  /** Idempotent request identifier used to correlate fulfill/defer responses. */
  requestId?: string;

  /** Hint for routing to a specific adapter (e.g., "fixtures", "ipfs", "ollama"). */
  targetAdapter?: string;

  /** Severity for log-like effects. */
  severity?: "debug" | "info" | "warn" | "error";

  /** Persona or module that originated this effect (core often supplies "core"). */
  personaRef?: string;

  /** Optional tags for telemetry/log filtering. */
  tags?: string[];

  /** Optional correlation id for external systems. */
  correlationId?: string;
}

/**
 * Optional minimal snapshot emitted for debugging/inspection/replay acceleration.
 * Keep this minimal and stable; avoid leaking internal memory layouts.
 *
 * Schema stability rules:
 * - Additive fields must be optional and backward compatible.
 * - Breaking changes require a schemaVersion bump.
 * - Do not embed internal memory layouts.
 */
/**
 * NOT a standalone artifact (PA.4, 2026-07-28). `agon/Snapshot` was retired — it had
 * no producer and no consumer. This shape survives only as the type of the optional
 * `TickFrameV1.emittedSnapshot` field, which no producer populates today. `BudgetLedgerViewV1`
 * below is retained for the same reason and is unrelated to the deleted BudgetLedgerArtifact
 * (P3.3) despite the similar name.
 */
export interface SnapshotV1 {
  tick: number;

  /** Reference to the config this snapshot belongs to. */
  simConfigRef?: ArtifactRef;

  /** Minimal, stable state view for inspectors (NOT the full internal state). */
  view: Record<string, unknown>;

  /** Optional budget ledger view (caps/spend/available) for inspection. */
  budgetLedger?: BudgetLedgerViewV1;
}

/**
 * Moderator-owned execution frame for a single tick/step.
 * This makes execution sequencing and pre-core rejections explicit and replayable.
 */
export interface TickFrameV1 {
  schema: typeof TICK_FRAME_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;

  /** Monotonic tick/step index (owned by Moderator). */
  tick: number;

  /** Execution phase at the time this frame was recorded. */
  phase: Phase;
  /** Optional sub-phase within the execution phase (e.g., observe/collect/apply/emit). */
  phaseDetail?: string;

  /**
   * Actions accepted for this tick in the exact order they were submitted to `core-ts`.
   * These should already have `tick` set to this frame's tick.
   */
  acceptedActions: ActionV1[];

  /**
   * Actions rejected or deferred before reaching `core-ts` (procedural reasons only).
   * Legality rejections belong to `core-ts` and appear as events.
   */
  preCoreRejections?: Array<{
    action: ActionV1;
    reason: string;
    deferred?: boolean;
  }>;

  /**
   * Optional authoritative outputs captured for convenience.
   * These are facts emitted by `core-ts` and may also be recorded elsewhere.
   */
  emittedEvents?: EventV1[];
  emittedEffects?: EffectV1[];
  fulfilledEffects?: EffectFulfillmentRecordV1[];
  emittedSnapshot?: SnapshotV1;

  /** Optional references to externally stored logs/chunks for this tick. */
  refs?: {
    eventsLog?: ArtifactRef;
    effectsLog?: ArtifactRef;
    snapshotLog?: ArtifactRef;
  };
}

export type Action = ActionV1;
export type Event = EventV1;
export type BudgetEventData = BudgetEventDataV1;
export type BudgetLedgerView = BudgetLedgerViewV1;
export type Effect = EffectV1;
export type EffectFulfillmentRecord = EffectFulfillmentRecordV1;
export type Snapshot = SnapshotV1;
export type TickFrame = TickFrameV1;

// -------------------------
// Annotator outputs
// -------------------------

export const TELEMETRY_RECORD_SCHEMA = "agon/TelemetryRecord";
export const RUN_PROOF_SCHEMA = "agon/RunProof";
export const RUN_SUMMARY_SCHEMA = "agon/RunSummary";
export const BATTLE_LOG_ENTRY_SCHEMA = "agon/BattleLogEntry";
export const WORLD_STATE_SCHEMA = "agon/WorldStateArtifact";
// Z.1 — the constraint-problem family. Declared here like every other schema:
// `contracts/constraint-problem.js` imports these rather than writing the
// literals, because a retyped literal is a second origin no declaration-keyed
// census can see (M7/M8/M9).
export const CONSTRAINT_PROBLEM_SCHEMA = "agon/ConstraintProblem";
export const CONSTRAINT_RESULT_SCHEMA = "agon/ConstraintResult";
export const ACTOR_INTENTION_SCHEMA = "agon/ActorIntention";
export const NARRATIVE_ARTIFACT_SCHEMA = "agon/NarrativeArtifact";

/**
 * Canonical telemetry record. These can be streamed or stored.
 * Telemetry must never affect simulation outcomes.
 *
 * PRODUCER DEPENDS ON PLANE (corrected 2026-07-28, P3.4/D2a — the previous blanket claim
 * "emitted by Annotator" was inaccurate for build scope and sent P3.2 down a wrong premise):
 * - TICK/RUN scope (`run`, `replay`) — emitted by the **Annotator**, which subscribes to the
 *   EMIT and SUMMARIZE tick phases. This is the persona-owned case.
 * - BUILD scope (`build`, `llm-plan`) — produced by GLUE (`build/telemetry.js`,
 *   `buildBuildTelemetryRecord`), stamped with the caller's `producedBy` (e.g. "cli-build").
 *   Builds run no tick at all, so the Annotator structurally cannot participate; giving build
 *   telemetry a persona producer would require inventing a fake tick round for authoring builds.
 *   That was considered and REJECTED (maintainer, 2026-07-26/28).
 * Do not "fix" a build-scope record to claim Annotator provenance — check which plane it came
 * from first.
 */
export interface TelemetryRecordV1 {
  schema: typeof TELEMETRY_RECORD_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;

  /** What this record is about (e.g., "tick", "phase", "persona", "run"). */
  scope: "tick" | "phase" | "persona" | "run";

  /** Tick is optional depending on scope. */
  tick?: number;

  /** Persona name if scope is "persona". */
  persona?: string;

  /** Structured telemetry payload (stable and queryable). */
  data: Record<string, unknown>;
}

/**
 * Run-level summary emitted by Annotator at end of run.
 */
export interface RunSummaryV1 {
  schema: typeof RUN_SUMMARY_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;

  /** References to primary run inputs. */
  intentRef?: ArtifactRef;
  planRef?: ArtifactRef;
  simConfigRef?: ArtifactRef;
  budgetReceiptRef?: ArtifactRef;

  /** Outcome classification (intentionally minimal). */
  outcome: "success" | "failure" | "aborted" | "unknown";

  /** Key metrics for comparison. */
  metrics?: Record<string, number>;

  /** Optional human-readable highlights (kept short). */
  highlights?: string[];

  /** Optional pointers to stored logs/snapshots. */
  artifacts?: Array<ArtifactRef>;
}

/** The run's outcome as the Moderator judges it (`LEVEL_OUTCOMES`, `contracts/objectives.js`). */
export type LevelOutcome = "playing" | "won" | "lost";

/**
 * What an attester needs to replay a run and check its result (#924): the inputs by content id, and
 * digests of what the run did and where it ended. Emitted by the Annotator at the end of a run.
 * Every hash is a `contentIdOf` id (`sha256:<64 lowercase hex>`). Replaying the same inputs for
 * `ticks` ticks must give an equal proof, every `meta` in it aside (the refs' too). Checked by `validateRunProof`
 * (`contracts/run-proof.js`).
 */
export interface RunProofV1 {
  schema: typeof RUN_PROOF_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  /** The engine release that ran it (`ENGINE_VERSION`). */
  engineVersion: string;
  seed: number;
  simConfig: ContentRefV1;
  initialState: ContentRefV1;
  priceList?: ContentRefV1;
  budgetReceipt?: ContentRefV1;
  executionPolicy?: ContentRefV1;
  /** Ticks the run executed. */
  ticks: number;
  /** Of the actions core accepted, in the order it applied them (not the `--actions` file, which a run only copies). */
  actionLogHash: string;
  /** Of the world as the run left it, without the snapshot's `meta` (which names the run, not the world). */
  finalStateHash: string;
  /**
   * Judged for the level's default seat (`defaultPlayerActorId`). `playing`: the run ended undecided.
   * `tick`: when it was decided; `ticks` when it was not.
   */
  outcome: { status: LevelOutcome; tick: number };
}

/**
 * #554: one line of the battle log, derived by the Annotator from the tick's applied casts, takes
 * and lifecycle changes. Structured, never text (message text lives in runtime render), and never a
 * vital: a cast shows the attack's affinity and whether it struck, not what it did to anyone (#497).
 */
export interface BattleLogEntryV1 {
  schema: typeof BATTLE_LOG_ENTRY_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  tick: number;
  /** field: a lasting field (emit, draw) of `sourceId` started hurting `targetId` this tick (logged once, when it starts). */
  /** move and vital (#864) feed turn events; the worded battle log leaves them out. */
  /** arrive and withdraw (#933): a harness's injection landed at this tick's boundary. */
  event: "cast" | "take" | "defeat" | "exit" | "field" | "move" | "vital" | "arrive" | "withdraw";
  /** Who acted (a defeat's source is whoever's cast last landed on it, else whose emit field it stood in). */
  sourceId?: string;
  /** Who it was done to (the actor that left, for a defeat or an exit). */
  targetId?: string;
  /** defeat: the vital whose loss ended it; a thing that lives on durability (hazard, resource, barrier) reads "destroyed". */
  defeatVital?: string;
  /** cast, defeat and field: the affinity and expression that did it. */
  kind?: string;
  expression?: string;
  /** cast: whether it landed on another actor. */
  struck?: boolean;
  /** move (#864): where `sourceId` stood before the tick and where the move put it; sprint when it took two steps. */
  from?: { x: number; y: number };
  to?: { x: number; y: number };
  sprint?: boolean;
  /** arrive (#933): the injected actor's role and the cell it arrived on. */
  category?: string;
  at?: { x: number; y: number };
  /** vital (#864): `targetId`'s vital that changed this tick by `delta`; `regen` is the part regeneration gave back (the rest is casts, fields and upkeep). */
  vital?: string;
  delta?: number;
  regen?: number;
  /**
   * #692, cast that struck another: how hurt the target looks after the tick, as a band on its defeat
   * vital (`unhurt` >75% of max, `hurt` >50%, `bloodied` >25%, else `near_defeat`); words only, never vitals.
   */
  condition?: "unhurt" | "hurt" | "bloodied" | "near_defeat";
  /** #692: how hard the hit was against the struck vital's max (`glancing` <10%, `solid` <25%, else `crushing`). */
  hit?: "glancing" | "solid" | "crushing";
  /** #692: the target's slots amplified the cast (an opposite slot, a breach) or resisted it (immune, absorbed). */
  reception?: "amplified" | "resisted";
  /** #692: the vital the hit landed hardest on, when it is not the defeat vital (armour before health), and its band. */
  struckVital?: string;
  struckCondition?: "unhurt" | "hurt" | "bloodied" | "near_defeat";
  /**
   * take: what it gave, as core's holding: `{ kind: "vital", vitals: [{ key, delta, regen? }], permanenceMode }`,
   * or `{ kind: "affinity", affinity, expression }`.
   */
  taken?: { kind: string; vitals?: { key: string; delta: number; regen?: number }[]; permanenceMode?: string; affinity?: string; expression?: string };
}

export type TelemetryRecord = TelemetryRecordV1;
export type BattleLogEntry = BattleLogEntryV1;
export type RunSummary = RunSummaryV1;
export type RunProof = RunProofV1;

/**
 * AM.0b — what the world actually LOOKED LIKE when the run ended.
 *
 * A run used to emit tick-frames, effects, action and summary logs: a complete
 * record of what was *decided* and nothing at all about what *happened*. No
 * position, no vital, no hazard state was written anywhere (finding F11). That
 * made the simulation unobservable from outside the process — no CLI or MCP
 * caller, and no test at that seam, could tell a run in which every actor moved
 * from one in which core rejected every move. It is also why the multi-actor CLI
 * suite could only ever assert the action ledger.
 *
 * Emitted by the Annotator, whose chartered role is capturing and normalizing
 * run observability. Persistence stays with the caller, exactly as RunSummary
 * does — the runtime never touches the filesystem.
 */
/** Presentation only: never supplied as an input to core mechanical rules. */
export const ACTOR_PRESENTATION_CATEGORIES = ["delver", "warden", "hazard", "resource", "barrier"] as const;
/** #400: what a retinue minion does for its leader; the Configurator composes each role. */
export const MINION_ROLES = ["shield", "support", "striker"] as const;
export interface ActorPresentation {
  category: typeof ACTOR_PRESENTATION_CATEGORIES[number];
  /** #976: tokens spent on this element (its receipt lines), fixed when the level was priced. Absent when unknown. */
  tokenCost?: number;
  /** #977: the role the retinue tactic gave this minion. Absent on everyone else, and on a minion authored by hand. */
  minionRole?: typeof MINION_ROLES[number];
}

/**
 * Unified-actor snapshot. The existing envelope selector stays 2; there is no
 * historical union or compatibility reader in the rewritten contract.
 * Runtime producers/consumers migrate in their separately scoped milestones.
 */
export interface WorldStateArtifactV2 {
  schema: typeof WORLD_STATE_SCHEMA;
  schemaVersion: 2;
  meta: ArtifactMeta;
  simConfigRef?: ArtifactRef;
  tick: number;
  dimensions: { width: number; height: number };
  actors: ActorRecord[];
  presentation: Record<string, ActorPresentation>;
}

export type WorldStateArtifact = WorldStateArtifactV2;

/**
 * Z.1 — a constraint problem posed to a solver, and the normalized answer.
 *
 * Both carry `meta`, so both are persisted artifacts rather than bare protocol
 * messages: `agon solve` already writes a solver request and result to disk, and a
 * problem whose provenance cannot be traced is not auditable. The classification
 * in `schema-catalog.js` is derived from exactly that — the presence of `meta`
 * here IS the statement of what these are.
 *
 * `domain` is the discriminator. What `variables`, `constraints` and `objective`
 * MEAN is the owning persona's business, so they stay opaque here; giving this
 * file an opinion about them would move domain logic into a contract.
 */
/**
 * What an actor INTENDS this tick, surfaced to the Moderator so it can decide who resolves
 * first (maintainer ruling, 2026-09-04: "the Moderator should own actor ordering; intentions
 * should be surfaced from the actor to the moderator").
 *
 * Before this, turn order was `initialState.actors` array order — the sequence actors happened
 * to be written into the build spec — and no persona owned it. Measured over 48 scenarios, 75%
 * had an outcome that depended on that order: who claims a contested tile, and whether a
 * defender escapes a blow or takes it.
 *
 * This carries the INTENT, not the action. The Actor keeps authority over what it will do and
 * over what its intent class means; the Moderator decides only the sequence. A Moderator that
 * received actions could reorder outcomes rather than actors, which is the persona boundary
 * this shape exists to keep.
 */
export interface ActorIntentionV1 {
  schema: typeof ACTOR_INTENTION_SCHEMA;
  schemaVersion: 1;
  // No `meta`, deliberately, and the classification guard derives the kind from that
  // absence: an intention is an in-process protocol message like `ActionV1`, not a record.
  // It is consumed by the Moderator in the tick that produced it and never persisted.
  actorId: string;
  /** The Actor's own class for its chosen candidate; higher intends sooner. */
  intentClass: number;
  /** Human-readable form of the same ruling, e.g. "in_range_combat". Diagnostic. */
  intentTag: string;
  /** Whom an attack is cast at (on a commander's word, someone the caster cannot see). The Moderator's first-strike rule reads it (#1129). */
  targetId?: string;
  tick: number;
}

export type ActorIntention = ActorIntentionV1;

export interface ConstraintProblemV1 {
  schema: typeof CONSTRAINT_PROBLEM_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  /** One of the adopted constraint domains. */
  domain: string;
  /** The persona that owns this domain, and therefore may pose it. */
  posedBy: string;
  variables: unknown[];
  constraints: unknown[];
  objective?: unknown;
  context?: Record<string, unknown>;
}

export interface ConstraintResultV1 {
  schema: typeof CONSTRAINT_RESULT_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  domain: string;
  status: "fulfilled" | "unsat" | "deferred" | "error";
  model: Record<string, unknown> | null;
  /** Required on `unsat`: an unexplained infeasibility cannot be acted on. */
  reason?: string;
}

export type ConstraintProblem = ConstraintProblemV1;
export type ConstraintResult = ConstraintResultV1;

export interface NarrativeCastEntryV1 {
  id: string;
  label: string;
  kind: "stationary" | "ambulatory";
  archetype?: string;
}

export interface NarrativeTurnV1 {
  tick: number;
  title: string;
  summary: string;
  lines: string[];
  stats: {
    frames: number;
    actions: number;
    events: number;
    effects: number;
  };
}

export interface NarrativeArtifactV1 {
  schema: typeof NARRATIVE_ARTIFACT_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;

  /** Source summary used to derive the narrative without re-running the simulation. */
  source: {
    initialStateRef?: ArtifactRef;
    frames: number;
    ticks: number;
  };

  /** Stable cast list for UI/CLI consumers to map ids to readable labels. */
  cast: NarrativeCastEntryV1[];

  /** High-level summary of the generated story. */
  summary: string;

  /** Human-readable multiline story string spanning all turns. */
  story: string;

  /** Deterministic per-turn breakdown used to render readable narratives. */
  turns: NarrativeTurnV1[];
}

export type NarrativeCastEntry = NarrativeCastEntryV1;
export type NarrativeTurn = NarrativeTurnV1;
export type NarrativeArtifact = NarrativeArtifactV1;

// -------------------------
// Resource Bundle (rendering)
// -------------------------

export const RESOURCE_BUNDLE_SCHEMA = "agon/ResourceBundleArtifact";
/** A game's painted art laid over a ResourceBundle, asset id by asset id (render/resource-bundle.js). */
export const RESOURCE_BUNDLE_DRESSING_SCHEMA = "agon/ResourceBundleDressing";

/**
 * Visual resource bundle for rendering simulation state.
 * V1 uses IPFS references; V2 includes embedded data URIs and relative paths.
 */
export interface ResourceBundleAssetV1 {
  id: string;
  kind: "tile" | "actor" | "card" | "overlay" | "affinity" | "motivation" | "expression" | "icon";
  label: string;
  ipfsUri: string;
  mimeType: string;
  width: number;
  height: number;
  /** V2+: Embedded data URI for offline rendering. */
  dataUri?: string;
  /** V2+: Relative path for file export. */
  relativePath?: string;
  /** V2+: Optional size-specific sprite variants for HUD, grid, and preview use. */
  variants?: Record<string, ResourceBundleAssetVariantV1>;
  /** Where the pixels came from. Absent means procedural; a dressing sets "painted". */
  origin?: "procedural" | "painted";
  /** Optional presentation-only frame sequences by name (e.g. idle, pulse). A still image always works. */
  animations?: Record<string, ResourceBundleAnimationV1>;
}

export interface ResourceBundleAnimationFrameV1 {
  dataUri: string;
  relativePath: string;
  durationMs: number;
}

export interface ResourceBundleAnimationV1 {
  loop: "loop" | "once" | "pingpong";
  frames: ResourceBundleAnimationFrameV1[];
}

export interface ResourceBundleAssetVariantV1 {
  width: number;
  height: number;
  dataUri: string;
  relativePath: string;
}

export interface ResourceBundleMappingsV1 {
  tiles: Record<string, string>;
  actors: Record<string, string> & {
    byRoleAndAffinity?: Record<string, Record<string, string>>;
  };
  cards: Record<string, string>;
  affinities?: Record<string, string>;
  motivations?: Record<string, string>;
  expressions?: Record<string, string>;
  overlays?: {
    affinities?: Record<string, string>;
    expressions?: Record<string, string>;
    stackTiers?: Record<string, string>;
    motivations?: Record<string, string>;
    tileAffinities?: {
      floor?: Record<string, string>;
      wall?: Record<string, string>;
    };
    darknessMask?: string;
  };
  tileEffects?: {
    composition?: string;
    alphaFormula?: string;
    affinityOverlays?: {
      floor?: Record<string, string>;
      wall?: Record<string, string>;
    };
  };
  icons?: {
    types?: Record<string, string>;
    items?: Record<string, string>;
    affinities?: Record<string, string>;
    expressions?: Record<string, string>;
    motivations?: Record<string, string>;
    vitals?: Record<string, string>;
    ui?: Record<string, string>;
  };
}

export interface ResourceBundleArtifactV1 {
  schema: typeof RESOURCE_BUNDLE_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  bundleId: string;
  bundleVersion: number;
  tileWidth: number;
  tileHeight: number;
  gatewayBaseUrl: string;
  assets: ResourceBundleAssetV1[];
  mappings: ResourceBundleMappingsV1;
}

export interface ResourceBundleArtifactV2 {
  schema: typeof RESOURCE_BUNDLE_SCHEMA;
  schemaVersion: 2;
  meta: ArtifactMeta;
  bundleId: string;
  bundleVersion: number;
  tileWidth: number;
  tileHeight: number;
  gatewayBaseUrl: string;
  assets: ResourceBundleAssetV1[];
  mappings: ResourceBundleMappingsV1;
}

export type ResourceBundleArtifact = ResourceBundleArtifactV1 | ResourceBundleArtifactV2;

/** Painted replacement for one bundle asset. Every size is 32x32; variants carry their own size. */
export interface ResourceBundleDressingAssetV1 {
  mimeType: string;
  width: number;
  height: number;
  dataUri: string;
  /** Defaults to the dressed asset's own relativePath. */
  relativePath?: string;
  variants?: Record<string, ResourceBundleAssetVariantV1>;
  animations?: Record<string, ResourceBundleAnimationV1>;
}

export interface ResourceBundleDressingV1 {
  schema: typeof RESOURCE_BUNDLE_DRESSING_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  dressingId: string;
  /** Keyed by existing ResourceBundle asset id. Assets not listed stay procedural. */
  assets: Record<string, ResourceBundleDressingAssetV1>;
}

// -------------------------
// Resource artifacts
// -------------------------

export const RESOURCE_ARTIFACT_SCHEMA = "agon/ResourceArtifact";

/** Stats that a resource artifact can affect. */
export type ResourceStat =
  | "vitalMax"
  | "vitalRegen"
  | "affinity"
  | "affinityStack"
  | "pushExpression";

/** Tier of a resource artifact. */
export type ResourceTier = "level" | "permanent";

/**
 * A single entry in a frequency table describing how often a resource artifact drops.
 * `dropRate` is expressed as 1-in-N (e.g. 10 = 1-in-10 chance per eligible drop).
 */
export interface ArtifactFrequencyEntry {
  artifactId: string;
  dropRate: number; // positive integer: 1-in-N
}

export interface ResourceArtifactV1 {
  schema: typeof RESOURCE_ARTIFACT_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;

  /** Whether the artifact persists only for the current level or permanently. */
  tier: ResourceTier;

  /** The stat this artifact modifies. */
  stat: ResourceStat;

  /** Signed delta applied to the stat (may be negative for debuffs). */
  delta: number;

  /**
   * Drop rate expressed as 1-in-N integer (e.g. 5 = drops once per 5 eligible encounters on average).
   * Must be a positive integer.
   */
  dropRate: number;
}

/** Vital keys that a resource artifact can grant (subset of actor vitals). */
export type ResourceVitalKey = "health" | "mana" | "stamina";


export interface ResourceArtifactV2 {
  schema: typeof RESOURCE_ARTIFACT_SCHEMA;
  schemaVersion: 2;
  meta: ArtifactMeta;
  /** One or more vital grants this artifact provides. */
  vitals: ResourceVitalGrant[];
  /** When true the artifact persists permanently (~10× token cost). */
  permanent: boolean;
}



/** V3: replaces `permanent: boolean` with explicit three-way permanenceMode. */
/**
 * The affinity a resource grants to whichever actor passes over it.
 *
 * `manaRegen` is the only thing that distinguishes a permanent grant from a
 * temporary one — regen refills the pool, so the affinity never expires. There is
 * deliberately no tier or permanence flag here: `manaRegen > 0` is the single
 * source of truth. Note this is orthogonal to `permanenceMode`, which governs the
 * VITAL payload (current vs max).
 */
export interface ResourceAffinityGrant {
  kind: string;
  expression: string;
  stacks: number;
  /** Mana pool the grant carries. Drained to 0 with no regen, the grant is lost. */
  mana: number;
  /** Refill per tick. > 0 makes the granted affinity permanent. */
  manaRegen: number;
}

export interface ResourceArtifactV3 {
  schema: typeof RESOURCE_ARTIFACT_SCHEMA;
  schemaVersion: 3;
  meta: ArtifactMeta;
  /** Vital payload. Empty for an affinity-only resource; always present. */
  vitals: ResourceVitalGrant[];
  permanenceMode: ResourcePermanenceMode;
  /** Optional affinity payload — additive, so V3 readers are unaffected. */
  affinity?: ResourceAffinityGrant;
  /**
   * Retired (Darren, 2026-10-30; V4 drops it): slot-unlock loot. An actor equips at most
   * three affinities and carries the rest, so nothing reads or prices this any more.
   */
  slotGrant?: number;
}

/** V3 without the retired `slotGrant` (#577): a breaking removal, so a new schemaVersion. */
export interface ResourceArtifactV4 {
  schema: typeof RESOURCE_ARTIFACT_SCHEMA;
  schemaVersion: 4;
  meta: ArtifactMeta;
  /** Vital payload. Empty for an affinity-only resource; always present. */
  vitals: ResourceVitalGrant[];
  permanenceMode: ResourcePermanenceMode;
  /** Optional affinity payload. */
  affinity?: ResourceAffinityGrant;
}

export type ResourceArtifact = ResourceArtifactV1 | ResourceArtifactV2 | ResourceArtifactV3 | ResourceArtifactV4;

// -------------------------
// Hazard artifacts
// -------------------------

export const HAZARD_ARTIFACT_SCHEMA = "agon/HazardArtifact";

export type HazardVitalKind = "mana" | "durability";

export interface HazardVitalOneTimeV1 {
  kind: "one-time";
  amount: number;
}

export interface HazardVitalRegenV1 {
  kind: "regen";
  current: number;
  max: number;
  regen: number;
}

export type HazardVitalV1 = HazardVitalOneTimeV1 | HazardVitalRegenV1;

export interface HazardArtifactV1 {
  schema: typeof HAZARD_ARTIFACT_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  affinity: AffinityKind;
  expression: AffinityExpression;
  mana: HazardVitalV1;
  durability: HazardVitalV1;
}

/** V2: legacy mana-only hazard artifact. */
export interface HazardArtifactV2 {
  schema: typeof HAZARD_ARTIFACT_SCHEMA;
  schemaVersion: 2;
  meta: ArtifactMeta;
  affinity: AffinityKind;
  expression: AffinityExpression;
  mana: HazardVitalV1;
}

export interface HazardAffinityStackV3 {
  kind: AffinityKind;
  expression: AffinityExpression;
  stacks: number;
  /** Strength per hit or per tile (#340); `stacks` is the range. Absent reads as 1. */
  intensity?: number;
  targetType?: AffinityTargetType;
}

export interface HazardVitalsV3 {
  mana: HazardVitalV1;
  durability: HazardVitalV1;
}

/** V3: canonical public hazard artifact. Hazard remains only an input alias. */
export interface HazardArtifactV3 {
  schema: typeof HAZARD_ARTIFACT_SCHEMA;
  schemaVersion: 3;
  meta: ArtifactMeta;
  affinity: AffinityKind;
  expression: AffinityExpression;
  affinityStacks: HazardAffinityStackV3[];
  vitals: HazardVitalsV3;
  proximityRadius?: number;
}

export type HazardArtifact = HazardArtifactV1 | HazardArtifactV2 | HazardArtifactV3;

// -------------------------
// RoomTileActorConfig
// -------------------------

export const ROOM_TILE_CONFIG_SCHEMA = "agon/RoomTileActorConfig";

/**
 * Authored configuration for a room tile actor.
 * Room tiles are inanimate: no health, mana, stamina, or affinity expressions.
 * Allowed: affinities, motivations, durability.
 */
export interface RoomTileActorConfigV1 {
  schema: typeof ROOM_TILE_CONFIG_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  affinity?: AffinityKind;
  affinityStacks?: number;
  motivation?: string;
  durability?: HazardVitalV1;
}

export type RoomTileActorConfig = RoomTileActorConfigV1;

// -------------------------
// TickCursorArtifact
// -------------------------

export const TICK_CURSOR_SCHEMA = "agon/TickCursor";

/**
 * Session artifact tracking the current interactive tick position for a run.
 * Written to artifacts/runs/<runId>/session/cursor.json.
 */
export interface TickCursorArtifactV1 {
  schema: typeof TICK_CURSOR_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;
  runId: string;
  tick: number;
  maxTick: number;
}

export type TickCursorArtifact = TickCursorArtifactV1;

// -------------------------
// Sandbox Session (Phaser sandbox surface)
// -------------------------

export const SANDBOX_SESSION_SCHEMA = "agon/SandboxSessionArtifact";

/**
 * A single room definition inside a sandbox session.
 * Default dimensions are 10×10.
 */
export interface SandboxRoomV1 {
  /** Stable room identifier (e.g. "room_default", "room_extra"). */
  id: string;
  /** Room width in tiles. Must be a positive integer. Default: 10. */
  width: number;
  /** Room height in tiles. Must be a positive integer. Default: 10. */
  height: number;
}

/**
 * Index of artifact references produced during a sandbox session.
 * References existing artifacts rather than duplicating their payloads.
 * Fields are written lazily as the sandbox progresses through creation steps.
 */
export interface SandboxArtifactIndexV1 {
  /** Reference to the canonical SimConfigArtifact for this sandbox run. */
  simConfigRef?: ArtifactRef;
  /** Reference to the canonical InitialStateArtifact for this sandbox run. */
  initialStateRef?: ArtifactRef;
  /** Reference to the canonical ResourceBundleArtifact for this sandbox. */
  resourceBundleRef?: ArtifactRef;
  /**
   * Reference to the BudgetReceiptArtifact that governed this sandbox creation.
   * Required — budget enforcement must be completed before entity placement.
   */
  budgetReceiptRef: ArtifactRef;
  /** Optional reference to the latest tick-frames output for navigation. */
  tickFramesRef?: ArtifactRef;
}

/**
 * Supported entity categories for the sandbox at launch.
 * Future entity kinds may be added as the sandbox surface evolves.
 */
// M9: `"hazard"` was listed twice — see the note on SpendProposalCategory above.
export type SandboxEntityCategory = "delver" | "warden" | "hazard" | "resource";

/**
 * Session envelope for a standalone Phaser sandbox.
 *
 * This is a boundary-crossing artifact: MCP, CLI, runtime, and the Phaser
 * sandbox surface all reference the session by schema/id. It must be stable
 * and versioned.
 *
 * Design contract:
 * - Single room by default; additional rooms are always explicit.
 * - References existing artifacts; never embeds full payloads.
 * - The sandbox is the evolutionary foundation for the primary Phaser game
 *   surface — it must not depend on the Web UI for rendering or game logic.
 */
export interface SandboxSessionArtifactV1 {
  schema: typeof SANDBOX_SESSION_SCHEMA;
  schemaVersion: 1;
  meta: ArtifactMeta;

  /**
   * Rooms in this sandbox session.
   * The first room is always the default room (10×10 unless overridden).
   * Additional rooms must be explicitly requested.
   */
  rooms: SandboxRoomV1[];

  /**
   * Index of canonical artifact references for this sandbox session.
   * At minimum the budgetReceiptRef must be present.
   */
  artifacts: SandboxArtifactIndexV1;

  /**
   * Optional declared entity categories this session was created to host.
   * Must be a subset of the supported launch categories.
   * If omitted, all launch categories are implicitly supported.
   */
  entityCategories?: SandboxEntityCategory[];
}

export type SandboxSessionArtifact = SandboxSessionArtifactV1;

// -------------------------
// M8 (2026-08-11) — the seven M7 enumerated and left outside this file
// -------------------------
//
// M7 recorded these seven in
// `KNOWN_OUTSTANDING` rather than silencing them: the same charter violation
// (boundary data carrying a schema declared somewhere other than artifacts.ts),
// elsewhere in the tree. That list is now empty.
//
// Two of the seven had a constant, in two places at once: `GAMEPLAY_BUNDLE_SCHEMA`
// was declared independently in `adapters-cli/src/cli/agon-impl.mjs` AND in
// `ui-web/src/phaser-surface-ingestion.js` — a CLI writer and a browser reader of the
// same bundle, each free to drift from the other. The remaining five had no constant
// anywhere; the literal was retyped at each use site, four times for `ActorArtifact`
// and `LayoutArtifact` inside a single Allocator module.
//
// Relocation only: every string value is unchanged, so no artifact identity moves and
// no schemaVersion is affected. TypeScript interfaces are deliberately NOT part of M8,
// for the same reason M7 excluded them — the charter rule is about where the constant
// lives, and inventing seven interfaces would be new contract surface rather than a
// move. `ActorArtifact` and `LayoutArtifact` are not even artifacts that get written:
// they appear only as the type half of a `subjectRef`, naming what a spend line is
// about.
export const ACTION_SEQUENCE_SCHEMA = "agon/ActionSequence";
export const ACTOR_ARTIFACT_SCHEMA = "agon/ActorArtifact";
export const AFFINITY_RULES_ARTIFACT_SCHEMA = "agon/AffinityRulesArtifact";
export const GAMEPLAY_BUNDLE_SCHEMA = "agon/GameplayBundle";
export const LAYOUT_ARTIFACT_SCHEMA = "agon/LayoutArtifact";
export const MOTIVATION_RULES_ARTIFACT_SCHEMA = "agon/MotivationRulesArtifact";
export const POOL_CATALOG_SCHEMA = "agon/PoolCatalog";
