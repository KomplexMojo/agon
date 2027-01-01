# Director Persona

The Director is the **planning and intent-translation persona**.

It is responsible for turning high-level strategy into **structured, actionable plans** that can be executed by downstream personas. The Director bridges the gap between external intent and internal execution by shaping goals, constraints, and tactics into a form the system can reason about.

When LLMs are used, the Director authors the prompt plan and response contract. The Orchestrator runs the exchange as a persona round that *asks* for the call; glue dispatches it and the adapter performs the IO. The captured exchange comes back as explicit artifacts.

This document defines the Director as a **runtime planning role**. Simulation rules, configuration assembly, budgeting policy, and execution remain the responsibility of other personas and the simulation core (`core-ts`).

---

## At a Glance

| Area | Director responsibility |
| --- | --- |
| Owns | Translating goals into structured plans and prompt contracts |
| Does not own | IO, configuration assembly, budget enforcement, or execution |
| Primary inputs | Human/agent intent, scenario objectives, external guidance artifacts |
| Primary outputs | Planning artifacts, constraints, directives, prompt plans |
| Boundary | Defines what should be attempted; downstream personas decide feasibility and execution |

## Ownership status (A1–A5)

Ownership is not "the call goes through the controller". The charter defines it as **A1–A5**
(`docs/architecture-charter.md` → *Ownership — what "belongs to a persona" means*), and **a chartered
behavior with no G1 test is not owned**. The rows below mirror
`tests/architecture/persona-authority-registry.js`, which is the single origin for that status;
`tests/architecture/persona-readme-authority.test.js` fails if this table and the registry disagree.

<!-- A1-A5-STATUS:director -->

| Behavior | Criteria | Status | Proof |
|---|---|---|---|
| `director/plan-artifact` — the persisted PlanArtifact is the plan that actually drove the spec | A2, A5 | ✅ owned (CR.3) | `tests/architecture/persona-authority.test.js` |
| `director/pool-mapping` — mapping a summary onto catalog pools, inside an open round | A2, A3 | ✅ owned (CR.4 M5b.2a′) | `tests/personas/orchestrator/orchestrator-llm-budget-loop.test.js` |
| `director/card-set-translation` — summary → cardSet, with one gated and one ungated surface | A3 | ✅ owned (CR.4 M5b.2e / CR.7) | `tests/personas/director/director-card-translation.test.js` |
| `director/pricing-relay` — it relays the Allocator's pricing answers and computes none of them | A1, A2 | ✅ owned (CR.4 M5b.2b–2d) | `tests/personas/orchestrator/orchestrator-llm-budget-loop.test.js` |

<!-- /A1-A5-STATUS -->

⚠️ **The three translation rows were registered on 2026-08-12, and their proofs already existed.**
An earlier version of this section said they had no G1 entry and were therefore unowned. That was
true of the *registry* and false of the *tree*: `orchestrator-llm-budget-loop.test.js` had been
asserting "the loop REFUSES to run without a Director pool mapper" — and the same for each relayed
Allocator answer — since CR.4 M5b. **A required capability with no default is the A2 question asked
in production**: the persona cannot be neutered, because its absence is a refusal rather than a
fallback. Nothing walked from those tests back to the registry, which is the same gap in the
opposite direction from the stale CR.4 entry fixed the same day.

## Persona Scope

The Director persona is responsible for **deciding what should be attempted**, not for deciding how it is configured or how it unfolds during execution.

At a high level, the Director:
- Consumes high-level goals, strategy, or external guidance.
- Produces structured plans and directives.
- Ensures plans are internally coherent and well-scoped.
- Hands plans to downstream personas for feasibility checks and configuration.

The Director does not participate in simulation execution and does not mutate simulation state.

---

## Responsibilities

### Strategy Translation
The Director translates inputs such as:
- External instructions or prompts (human, AI, or scripted).
- Scenario-level objectives (e.g. difficulty, affinities, success conditions).
- Environmental or narrative constraints.

Into **explicit planning artifacts**, such as:
- Target objectives and priorities.
- Actor roles and high-level behaviors.
- Structural intents (e.g. defensive layout, exploration focus).
- Constraint envelopes to be respected downstream.

---

### Plan Structuring
The Director produces plans that are:
- Explicit and serializable.
- Decomposed into clear directives.
- Free of implementation details.

Plans describe *what is desired*, not *how it will be built* or *how it will be enforced*.

**Placement tactics (#396).** The Director owns which tactics exist (`PLAN_TACTIC_IDS`: `ambush`,
`retinue`, `minefield`, `shrine`, `torch`, `boss_room`, `maze`) and reads the authored list (`parseTactic` for `"<tactic>[;key=value...]"`,
`normalizeTactics` for strings or `{ tactic, params }`), refusing an unknown tactic with the known
ones named. The list rides in the plan as `directives.tactics` and in the BuildSpec as
`plan.hints.tactics` (`tactics.js`; shape checked by `contracts/build-spec.js`). Compiling a tactic
into placement is the Configurator's. `tacticBudgetPools` (#418) names the budget pools a tactic adds
things to (`minefield` and `shrine`: `hazards`; `boss_room` only when it asks for hazards, #983), so a level asking for one gets that share without authoring a hazard.
`pickSeededTactics(seed, { wardens, resources })` (#401) answers `--tactic auto`: the seed picks a mix of
tactics that fit the level, with their sizes, as an ordinary tactic list in catalogue order. A minefield and a
shrine (#531, `count` 1 or 2) always fit, since they bring their own hazards. With an optional third
argument `sizing` (#651), `{ hazards: { room, unit }, wardens: { room, unit } }` (the tokens a pool has free and the
Allocator's quote for one added hazard or minion, handed in as data), `growTacticsToPools` then grows the picked
sizes in turn, up to a ceiling per tactic, until the pool's room is used. The mix stays the seed's; the build's fit step
trims any overshoot. A mix with no retinue and a warden to spare has a `boss_room` about two times in three (#983), drawn after the rest. A `torch` or a `maze` (#985) is never drawn: an author or the model asks for one.
For `--tactic llm` (#402) the Orchestrator's `buildTacticPlanPrompt`/`readTacticPlanResponse` ask for and read
the model's plan, the Director's `normalizeTactics` refuses unknown tactics, and the Configurator's
`validateTactics` checks params and counts; any failure falls back to the seeded pick.

### Prompt Plan Authoring (LLM)
When using an LLM (e.g. Ollama), the Director owns the prompt plan:
- Decide the questions to ask (level design intent, constraints, roles) and the expected response contract.
- Keep the contract small (design intent/constraints), leaving schema completion and defaults to the Orchestrator.
- Provide a repair prompt strategy for invalid responses (e.g. "return JSON only; fix field X").

The Director does not perform IO. The Orchestrator's round asks for the call and captures the result as an artifact; the IO itself happens in an adapter, dispatched by `commands/llm-host.js` (CR.4).

---

### Boundary Management
The Director ensures that:
- Plans are scoped narrowly enough to be feasible.
- Responsibilities are clearly delegated to downstream personas.
- No execution or configuration details leak into planning artifacts.

Feasibility, cost, and validation are delegated to other personas.

## State machine & phases
- States: uninitialized → intake → draft_plan → refine → ready → stale.
- Subscribed tick phases: decide (ignores other phases).
- **Tick-plane events are `observe` only, unless the run has no plan to consume** (PX.5).
  `bootstrap`/`ingest_intent`/`draft_complete`/`refinement_complete` are the BUILD-plane vocabulary that
  `director-services.js` drives (`beginBuild`, `assembleBuildSpec`), so reaching `ready` asserts a completed
  build round. The runner used to send them on every tick, reporting `ready` with `buildSpecCount: 0` and
  `planId: null` while minting a PlanArtifact mid-run — build-plane work inside a loop whose plan already
  exists and is named by `simConfig.planRef`. A run that already has a plan now gets the state-preserving
  `observe`. **The exception is real and preserved:** a runtime started from a bare `IntentEnvelope` with no
  SimConfig has nothing to consume, and there the Director drafting a plan in-loop is the feature.
- Outputs: data-only planning artifacts; no IO and no direct state mutation.
- `currentRound()` returns the open round as `{ intent, plan }` (null before `beginBuild`). A build passes
  it to `orchestrateBuild` as `directorRound`, so the persisted plan is the one this round drafted (#280;
  `agon llm-plan` and `agon scenario` used to drop it). A build with only a spec (`agon build --spec`, the sandbox
  bridge) has no earlier round, so `map-build-spec.js` opens the Director's round from the spec's intent.

---

## Determinism and Replay

To preserve determinism and replayability:
- Director outputs are pure functions of their inputs.
- The same inputs will always yield the same plan.
- Plans are explicit artifacts that can be logged and replayed.

Replay does not require re-running external systems that originally produced the strategy.

---

## Relationship to Other Personas

The Director:
- **Consumes** intent from the Orchestrator or external drivers.
- **Supplies** structured plans to the Configurator.
- **Does not** enforce budgets (Allocator).
- **Does not** assemble configurations (Configurator).
- **Does not** influence execution or observe outcomes (Annotator).

### `assessFeasibility` — the Director derives, the Configurator judges (CR.4 M5b.2f)

`assessFeasibility({ layout, roomCount, actorCount })` relays the Configurator's feasibility verdict,
and the Director's own contribution is the **levelGen**: when the caller has no layout, the geometry a
room count implies is intent translation, so it is derived here and the result is handed over. The
Configurator deriving it would be the reverse edge D8.1 removed.

Gated on `PLANNED_STATES` like the pricing relays — judging a build's layout against its actors before
a round exists is the same "artifact produced with no round" defect. Refuses with
`DirectorStateError` when no Configurator was injected, unlike `roomGeometry()` above, which returns
`undefined` on purpose: feasibility cannot be answered at all without the Configurator, whereas room
geometry is only needed for summaries that carry room cards.

⚠️ **Two functions in `personas/director/` are named `deriveLevelGen` and they are not
interchangeable** — `({ roomCount })` in `buildspec-assembler.js`, and `(summary)` published on this
controller. This method uses the former; the import is aliased `deriveLevelGenFromRoomCount` so the
call site says which. Nothing guards the name.

⚠️ **`roomCount` is accepted and no production caller supplies one** — both budget-loop call sites
pass a layout. The no-layout path is still a real capability: an integer `roomCount` derives valid
geometry and answers normally.

**Fixed as ITEM C (2026-08-12).** A *missing* `roomCount` with no layout used to derive from
`undefined` — `deriveLevelGen` computes `Math.max(5, roomCount * 2 + 5)`, so the levelGen came out
`{ width: NaN, height: NaN }` and the refusal blamed `levelGen.width`/`levelGen.height`, fields the
caller never supplied. It now refuses with `{ field: "roomCount", code:
"missing_layout_or_room_count" }`, naming the caller's actual omission. The guard tests
`Number.isInteger`, not truthiness: `roomCount: 0` derives a valid minimum-side level and is not the
broken input.

The refusal lives in `director-services.js`, **not** in `configurator/feasibility.js`. Deriving
geometry from an intent is this persona's translation, so validating that the intent is derivable is
this persona's job — and the Configurator's `assessLayoutFeasibility` is characterized by 185
captured cases, 56 of them on the absent-layout branch recording the old NaN verdict. A guard pushed
down there would drift that fixture.

### Card-set translation — `resolveSummary` / `normalizeCard` / `cardSetFromSummary` (CR.7 / WP-5)

Published 2026-08-12, ungated. `commands/card-authoring.js` imported these three from
`summary-selections.js` directly and was the last of the eight orphaned allowlist rows; the charter
names `card-authoring` as glue, and glue holds no domain logic.

⚠️ **`cardSetFromSummary` is an ungated sibling of the gated `buildCardSet` below, and they call the
same function.** The distinction is the caller's situation, not the computation:

| | For | Gate |
|---|---|---|
| `buildCardSet` | a cardSet stamped into a **persisted BuildSpec**, during a build round | `PLANNED_STATES` |
| `cardSetFromSummary`, `resolveSummary`, `normalizeCard` | reading/normalizing a card set the caller **already holds**, on an authoring or preview surface that stamps nothing | none |

Gating the translation surface would refuse the card-authoring and preview paths, where no build
round exists or should — an outage rather than a boundary, which is the D8.3 trap. It is the same
split `deriveLevelGen` (ungated preview) already makes against `assembleBuildSpec` (gated).

**The Orchestrator must keep using `buildCardSet`**, which it receives injected from
`beginDirectorBuildCapabilities` bound to an open round. Its gate was a *label* until M5b.2e's
perturbation forced it to be real, so `tests/personas/director/director-card-translation.test.js`
asserts both halves: the translation answers with no round, **and** `buildCardSet` is still gated and
returns exactly what `cardSetFromSummary` returns — one origin, two entry points.

`resolveSummary` fetches the Configurator's room geometry itself (D8.3), so callers no longer
assemble the `deriveRoomLayout`/`buildRoomDesign` pair.

### `buildCardSet` — the Director's own translation, not a relay (CR.4 M5b.2e)

`buildCardSet(summary)` turns an LLM summary into a normalized card set: bare `affinity: "wind"`
becomes the structured `affinities`/`expressions` pair, actors become `warden` cards with generated
ids, `setupMode` defaults. That is intent translation — the same law `mapPool` applies — so unlike the
pricing methods below it asks no other persona. The Orchestrator's budget loop used to do it by
importing `summary-selections.js` directly.

**Gated on `PLANNED_STATES`,** because the card set is returned on the loop's summary and reaches a
persisted BuildSpec: producing one with no round open is the "artifact produced with no round"
defect. Contrast `deriveLevelGen`, which is deliberately ungated — it previews from inputs the caller
already holds and issues nothing.

⚠️ **Two things here were proven only by perturbation, and both had passed every other check.** The
state gate was a *label* — deleting it left the whole suite green, because every caller passes an open
round. And `summary.cardSet` had **no coverage at all**: returning a sentinel array instead of the
real normalization passed 2845 tests. Both now have tests. *Required and used is not the same as
verified.*

### It relays the Allocator's pricing answers; it does not compute them (CR.4 M5b.2b)

The Orchestrator's `runLlmBudgetLoop` used to price a build by importing three Allocator internals
(`budget-allocation.js`, `layout-spend.js`, `selection-spend.js`) — pricing policy executing inside the
Orchestrator, which is what *"Economy — Allocator Authority"* forbids. The maintainer's Option 1
(2026-08-07) makes the **Director the loop's sole counterpart**, so the loop asks the Director and the
Director asks the Allocator. As of **M5b.2d (2026-08-08) the loop imports none of those three modules**
— it performs no pricing of its own at all:

| Director method | Asks the Allocator for |
|---|---|
| `resolveTileCosts({ priceList })` | per-tile layout costs |
| `allocateBudget({ budgetTokens, priceList, poolWeights, … })` | the budget split into pools |
| `evaluateSelectionSpend({ selections, budgetTokens, priceList, normalizeMotivations })` | which selections the remaining budget admits |
| `prepareLayoutBudgetFit({ layout, remainingBudgetTokens, priceList, layoutCosts })` | an Allocator-authored solver effect for host dispatch (CR.4 M5b.2c) |
| `completeLayoutBudgetFit({ prepared, solverResult, … })` | Allocator validation or exact fallback after host dispatch |
| `fitLayoutToBudget({ layout, remainingBudgetTokens, priceList, layoutCosts })` | the deterministic no-solver fallback-compatible revision |
| `evaluateLayoutSpend({ layout, budgetTokens, priceList, tileCosts })` | what a proposed layout costs and whether it fits (CR.4 M5b.2d) |

Three properties are load-bearing, not incidental:

1. **The call goes through `allocator/persona.js`, the public barrel** — the same seam the CR.1 hazard
   pool split already uses. Because that edge is *not* an allowlist row, the loop's crossings **die
   rather than move**. (That parenthetical used to warn that routing *Configurator* answers through
   here would launder instead of fix, because the Director reached the Configurator through internals.
   ✅ **No longer true, and the warning is retired: D8 closed 2026-08-08.** `controller.js` now imports
   `configurator/persona.js`, the public barrel, exactly as it imports `allocator/persona.js`, and the
   two internal imports it used to hold — `pool-mapper.js → configurator/pool-catalog.js` and
   `summary-selections.js → configurator/card-model.js` — are gone. See below.)

### The Configurator seam (D8.3, 2026-08-08) — and why the cycle is really gone

The Director once reached the Configurator through **internals**, in both directions, which is what
made D8 a cycle rather than an ordering question. All of it is closed, by two different mechanisms:

| Was | Now |
|---|---|
| `configurator/guidance-level-builder.js` → `director/buildspec-assembler.js` | ✅ D8.1 — the Director publishes `deriveLevelGen`; the Configurator asks |
| `director/pool-mapper.js` → `configurator/pool-catalog.js` | ✅ D8-V — `normalizePoolCatalog` was **shared vocabulary** and moved to `contracts/`; nobody asks anybody |
| `director/summary-selections.js` → `configurator/card-model.js` | ✅ D8.3 — room geometry is a **decision with an owner**; the Director asks `configurator.deriveRoomLayout` / `.buildRoomDesign` |

⚠️ **The middle two rows are the lesson.** They looked identical — a Director internal importing a
Configurator internal — and they needed opposite fixes. `normalizePoolCatalog` validates and sorts and
**decides nothing**, so threading it through an FSM-gated controller would have been ceremony;
`deriveLayoutFromRoomCards` reads the SIZE → LAYOUT table that `card-model.js` records as Configurator
geometry, so relocating it would have moved a decision away from its owner. *Ask whether the symbol
decides anything before choosing between relocation and threading — the crossing looks the same either
way, and only one of the two fixes is right.*

`extractSummaryFromCardSet` refuses with **`DirectorRoomGeometryError`** when a card set holds room
cards and no `{ deriveRoomLayout, buildRoomDesign }` was supplied — the mirror of
`AllocatorRoomGeometryError`, raised for the *same two functions* one persona over at CR.9 M2. The
persona supplies the capability to itself, so callers of `director.deriveLevelGen` and
`director.assembleBuildSpec` need to know nothing about it; only code calling the assembler modules
directly (glue, tests) passes `roomGeometry`.
2. **All three are gated on `PLANNED_STATES`, like `mapPool`.** Pricing a build no round has begun is
   the same "artifact produced with no round" defect as CR.4's `producedBy` stamp. The gate is the
   substance; re-pointing the import alone would satisfy the boundary rule and leave the authority
   defect untouched.
3. **The caller's price list is forwarded, never defaulted away.** The Allocator is constructed per
   call with the caller's `priceList`. A persona built once without one would answer against the
   *default* list, and a silently defaulted price is still a well-formed number — nothing would report it.

The Director **does not** decide any of these; it holds the build round they are asked within.

---

## Relationship to core-ts

The Director does **not**:
- Apply simulation rules.
- Assemble world state or layouts.
- Modify actors or state directly.
- Interpret or emit simulation events.

`core-ts` remains the sole authority on legality, state transitions, and outcomes.

---

## Architectural Intent

Cross-persona artifacts live in `packages/runtime/src/contracts/artifacts.ts`; a persona has no contracts file of its own.

This separation ensures that:
- Strategic reasoning remains isolated from execution mechanics.
- Planning logic can evolve independently of configuration and simulation rules.
- External intelligence (including AI systems) can be integrated without destabilizing determinism.

The Director is therefore a **planner and intent shaper**, focused on *what should be attempted*, leaving *how it is realized* to downstream personas and the simulation core.

## Drift guardrails
- Canonical source: `controller.js` + `state-machine.js`. The 1-line `.mts` re-export shims were deleted 2026-08-01; consumers import `persona.js` (the controller barrel), not the state machine.
- Keep README, contracts, fixtures, and any state-diagram metadata in sync when states/events/subscriptions change.
- Table-driven persona tests (phase/transition fixtures) are the safety net; turn off `TS_NODE_TRANSPILE_ONLY` in CI to catch signature drift.
- Entry points are `.js`. There is no `.mts` twin (no `ts-node/esm` required).

### Unified actor request cutover

BuildSpec actor requests now carry `category` and authored common actor properties.
All motivations and explicit alignment, capabilities, defeat vital, active pair
(including null), and holdings survive selection mapping. Planning cost and setup
mode remain on selections; legacy kind/archetype/traits/tokenCost fields are not
mechanical configuration. Configurator applies preset defaults and validates the
request. The remaining card hazard/resource and level generation paths are still
being migrated; this handoff does not establish a working production runner.

## Harness injection draft (#933)

`draftInjectionRequest`: the `agon create` request that builds one injected element alone in the smallest room, at the Allocator's draft budget, so the whole authoring path drafts, judges and prices it as it would in a level. Pure; called by `runner/harness-session.js`.

### Level-build plan (#1245)

`level-build-plan.js` builds the model prompt and tool schemas, normalizes the model's recipe choices and emits the content-addressed `agon/LevelBuildPlan` artifact.
