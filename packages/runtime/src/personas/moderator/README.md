# Moderator Persona

The Moderator is the **execution and sequencing persona** for the simulation.

It is responsible for running the simulation loop in a controlled, deterministic manner. The Moderator advances time, sequences and applies actions, and ensures that the simulation progresses according to a well-defined execution model.

This document defines the Moderator as a **runtime execution role**. Simulation rules, legality, and state transitions are enforced by the simulation core (`core-ts`), while planning, configuration, and policy are handled by other personas.

---

## At a Glance

| Area | Moderator responsibility |
| --- | --- |
| Owns | Tick advancement, phase order, action sequencing, effect routing |
| Does not own | Strategy, configuration assembly, external IO, or rule legality |
| Primary inputs | Configuration artifacts, actor action proposals, execution policies |
| Primary outputs | Ordered action batches, TickFrames, effects logs, run summaries |
| Boundary | Calls `core-ts`; does not replace `core-ts` rule enforcement |

## Ownership status (A1–A5)

Ownership is not "the call goes through the controller". The charter defines it as **A1–A5**
(`docs/architecture-charter.md` → *Ownership — what "belongs to a persona" means*), and **a chartered
behavior with no G1 test is not owned**. The rows below mirror
`tests/architecture/persona-authority-registry.js`, which is the single origin for that status;
`tests/architecture/persona-readme-authority.test.js` fails if this table and the registry disagree.

<!-- A1-A5-STATUS:moderator -->

| Behavior | Criteria | Status | Proof |
|---|---|---|---|
| `moderator/tick-ordering` — ordering strategy is the Moderator's decision | A1, A2 | ✅ owned (CR.5) | `tests/architecture/persona-authority.test.js` |
| `moderator/effect-fulfillment` — effect fulfilment disposition: which status and reason each effect resolves to | A1, A2 | ✅ owned (CR.5, split 2026-08-18) | `tests/architecture/persona-authority.test.js` |
| `moderator/pausing-gates-advancement` — a paused Moderator refuses to advance `step()` | A3 | ✅ owned (P3.1) | `tests/personas/moderator/moderator-pause-gates-tick.test.js` |
| `moderator/affinity-target-resolution` — who an affinity targets, and the effects that follow | A1, A2 | ✅ owned (P5.4) | `tests/personas/moderator/moderator-affinity-resolution.test.js` |
| `all/port-contract-single-origin` — one effect codebook; the port contract is not redeclared | A1 | ✅ owned (PX.1) | `tests/architecture/single-origin.test.js` |
| `all/injected-clock` — no persona reads a clock; time is injected, never defaulted | A4 | ✅ owned (PX.3 M6) | `tests/architecture/single-origin.test.js` |
| `all/restorable-from-view` — a persona can be rebuilt from its own serialized `view()` | A4 | ✅ owned (PX.4) | `tests/architecture/persona-serialization-equivalence.test.js` |
| `all/controller-only-boundary` — external code imports persona controllers only | A1, A2 | ✅ owned (CR.7 / P5.1 flip) | `tests/architecture/persona-boundary.test.js` |

<!-- /A1-A5-STATUS -->

**Four of these five are cross-persona infrastructure, registered here rather than owned here.**
The registry files them under the Moderator because they are tick-plane invariants that no single
domain persona could hold — not because the Moderator implements them. `moderator/tick-ordering` is
the one row about this persona's own decisions.

🟢 **`all/controller-only-boundary` flipped on 2026-08-12 — the allowlist is EMPTY and the guard is
a hard error.** It ran 74 → 62 → 55 → 53 → 35 → 3 → 1 → 0, and the last row died by *deleting* a
dead price model rather than by re-pointing its import. The empty file is still there on purpose: a
guard that reads an empty list can be re-opened with a one-line JSON edit, so a separate test now
refuses a non-empty allowlist outright. Adding an entry does not make a crossing legal — it stops
the persona's FSM running for that call, which is what **A2** forbids.

**Affinity target resolution closed on 2026-08-13, and how it closed is worth knowing.** Its only
test used to drive `resolveAffinityTargetEffectsForList` **directly** — proof the function works,
silence on whether production consults the persona. It now has both an **ablation** (a Moderator
that plans no affinity actions leaves the world untouched, against a control that arms one hazard
in the actor registry) and a **differential** (what production applied equals what a fresh standalone
Moderator plans from the payload production actually sent, captured through a proxy).

⚠️ **Only the ablation has teeth against the defect that matters, and this was measured.** Perturb
the runner into calling `planModeratorAffinityActions` itself: the ablation fails, the differential
**passes** — a runner duplicating the persona's own function agrees with it by construction. Same
shape as CR.8's provenance pair, where the output test could not see the façade and the refusal
could.

## Persona Scope

The Moderator persona is responsible for **how the simulation is executed**, not for deciding what should be attempted or how the world is configured.

At a high level, the Moderator:
- Owns the simulation clock and tick advancement.
- Sequences execution phases in a deterministic order.
- Submits actions to the simulation core.
- Receives events and effects emitted by the core.
- Coordinates action sequencing and batching at the execution level.

The Moderator does not plan strategy, assemble configuration, or integrate with external systems.

---

## Responsibilities

### Tick and Phase Advancement
The Moderator:
- Advances the simulation clock one tick at a time.
- Enforces a strict phase order (e.g. observe → decide → act → resolve → emit).
- Ensures that all actors and systems observe a consistent notion of time.

Tick progression is explicit and fully controlled by the Moderator.

---

### Action Submission and Ordering
The Moderator:
- Collects actions proposed by Actor personas.
- Orders or batches actions according to deterministic rules.
- Submits actions to `core-ts` for validation and application.

The Moderator does not decide *which* actions actors choose—only *when* and *in what order* they are applied.

---

### Action Sequencing and Conflict Preparation
When multiple actions interact (e.g. simultaneous movement or competing interactions), the Moderator is responsible for:

- Collecting unordered action proposals.
- Transforming them into a deterministic, ordered execution sequence.
- Optionally rejecting or deferring actions procedurally (e.g. capacity limits, phase rules).

The Moderator does **not** decide whether an action is legal or what its effects are.
It supplies an ordered sequence of actions to `core-ts`, which enforces legality
and produces authoritative outcomes (accepted, rejected, or state-changing).

Order matters because there are no simultaneous trades (#165): `core-ts` refuses
any action from an actor that is no longer alive (`WrongActor`), so an actor downed
earlier in the sequence loses its own action that turn. Pinned by
`tests/core-ts/actor-downed-cannot-act.test.mts`.

The Moderator also rules the order actors **propose** in (#164, `orderActorsForDecision` in
`actor-ordering.js`). An actor deciding earlier claims contested tiles first, through the
runner's `reservedTargets`, so this order is load-bearing too. It sorts by the **previous**
tick's intent class (highest first). Ties go to a coin from the run's seed, the tick and the actor
(#1138, Darren, 2026-12-24), so no name claims tiles more often; tick 1 has no intentions, so the coin
orders everyone. Pinned by `tests/personas/moderator/moderator-decide-order.test.js`.

**Who strikes first (#1129, Darren, 2026-12-24).** Resolution order (`orderActorsForResolution`) sorts
by the **current** tick's intent class, highest first. Actors in one class are told apart by, in order:

1. **An ambush.** A caster whose target takes a turn but could not see it when the turn started.
2. **Stamina.** The higher current stamina, so sprinting or exhaustion costs the first strike. An actor
   without the vital counts as having none.
3. **A coin** from the run's seed, the tick and the actor. Each actor gets one draw, so three or more
   tied actors still sort, and a replay matches.

The Actor names the target (`ActorIntentionV1.targetId`), the runner reads the stamina and core's sight
rule (`facts`), and the rule is here. Actor ids and the actor list's order do not decide. The proposing
order above uses only a coin, drawn apart from this one. Pinned by `tests/personas/moderator/moderator-first-strike.test.js` and
`tests/runtime/runtime-first-strike.test.js`.

**Hibernation (vast boards).** Before decide-order, `filterAwakeActorIds` in
`actor-hibernation.js` keeps only actors within a **Chebyshev** radius of the current
controlled actor (default **50** tiles — same metric as sight/cast “N tiles in each
direction”). Off-screen actors inside that radius still decide: the level stays alive;
hibernation is **not** fog or camera. Beyond the radius they skip propose only — registry,
lasting fields, regen, and exits still run. Explicit commands always wake the commanded
actor. A run that seats no one (`agon run`, the sims) has no controlled actor, so nobody
hibernates. Override via `createRuntime` / `createPlaySession` `hibernationRadius`, step
`hibernationRadius`, or `simConfig.execution.actorHibernationRadius` (`false` disables).
Pinned by `tests/personas/moderator/moderator-actor-hibernation.test.js` and
`tests/runtime/actor-hibernation.test.js`. Separately from distance (#700), an actor that
cannot move and has no motivation (a wall, a prop) never enters decide, at any radius: the
Actor never had a turn to propose for it. A command or a strategy (an order, or the level's)
still wakes it; its fields, regen and lifecycle run as before.

### Level objectives and the run outcome (#867)

End-of-run is tick control, so the Moderator judges it. `objective-evaluation.js`
(`evaluateLevelObjectives`, published on the controller) reads a level's `objectives`
(`contracts/objectives.js`; none means one `reach_exit`) and returns each one's state
(`open | met | failed`, with `progress` where counting applies) and the run's `outcome`
(`playing | won | lost`). It is stateless: the caller supplies facts (tick, when each actor was
defeated or left, the party's takes, actor roles), never verdicts, so a replay reads the same.
Lost when the seat is defeated, a required objective fails, or the seat leaves with one still
open; won when every required one is met. With the default that is exactly "won on exit, lost on
defeat". `seatEndedBy` (#893) says when a seat has nothing left to play: it left, it was defeated,
or the level was won where its player stands, which ends it for everyone. Pinned by `tests/personas/moderator/moderator-objectives.test.js`. For a finished run
`advanceRunOutcome` (#925) carries the verdict from tick to tick with the tick since when it has stood.

In short:
- The Moderator decides **when and in what order** actions are applied, and in what order actors propose them.
- It also judges when a run is won or lost, from the level's objectives.

### Harness injections at the tick boundary (#933)
`injection-arrivals.js` (`planInjectionArrivals`): a harness's committed injections are due at the
next tick boundary, applied before the tick reads its observation, withdrawals first and then
arrivals, each in commit order (decided, Darren, 2026-12-20). The runner applies the plan through
core (`addActor`, `withdrawActor`), which admits an arrival exactly as the loader admits an actor;
the outcome of each (`applied`, or `refused` with a reason) is kept for the session and logged by
the Annotator. Pure; published on the controller.

## State machine & phases
- States: initializing → ticking → pausing → stopping.
- Subscribed tick phases: all (init, observe, decide, apply, emit, summarize).
- Outputs: ordered actions and execution records (data-only); IO stays at adapters.
- `core-ts` decides **what happens** when each ordered action is applied.

---

### Event and Effect Handling
The Moderator:
- Receives events and effects emitted by `core-ts`.
- Routes events to downstream consumers (notably the Annotator).
- Routes effects according to their declared fulfillment category.
- Records effect fulfillment outcomes (fulfilled/deferred) for replay.
- Emits per-tick TickFrame records used as the canonical execution timeline.

During execution (`phase: "execute"`), the Moderator may **only fulfill deterministic effects**,
using pure, replayable providers (e.g. seeded randomness or pre-captured facts).

Effects that require external IO (persistence, publication, anchoring, notifications, etc.)
are **never fulfilled during execution**. These effects are recorded and deferred for
post-run handling by the Orchestrator and adapters.

For `need_external_fact` effects:
- Deterministic fulfillment is allowed only when `sourceRef` points to pre-captured artifacts.
- If no deterministic source is provided, fulfillment must be deferred and handled post-run.

🟢 **"Handled post-run" became true in P5.5 (2026-08-13).** This paragraph described the intended
design for as long as the persona model has been enforced, and nothing downstream of the deferral
existed: `agon inspect` counted the records and they went nowhere. The Orchestrator's post-run
coordination round now picks them up — see `personas/orchestrator/README.md` → "External Side-Effect
Coordination". What the Moderator does here is unchanged; what happens to its `DEFER` decisions is
no longer nothing.

The Moderator does not interpret events or effects beyond what is required for sequencing
and routing.

---

## Determinism and Replay

To preserve determinism and replayability:
- Tick advancement is explicit and reproducible.
- Action ordering rules are deterministic.
- No external IO is performed during execution.
- All inputs to execution (configuration, actions, constraints) are explicit artifacts.
- Effect fulfillment during execution is limited to deterministic providers; all IO-bound
  side effects are deferred and handled outside the execution phase.

Replaying a run requires only the recorded inputs and does not involve external systems.

---

## Relationship to Other Personas

The Moderator:
- **Consumes** configuration artifacts produced by the Configurator.
- **Applies** actions chosen by Actor personas.
- **Enforces** budget caps and limits supplied by the Allocator (via core enforcement).
- **Exposes** events and effects to the Annotator.
- **Does not** plan strategy (Director).
- **Does not** integrate with external systems (Orchestrator).

---

## Relationship to core-ts

The Moderator does **not**:
- Implement simulation rules.
- Mutate state directly.
- Decide action legality.
- Interpret simulation outcomes.

Instead, the Moderator:
- Calls into `core-ts` to apply actions and advance state.
- Treats `core-ts` as the sole authority on state transitions and outcomes.

---

## Architectural Intent

Cross-persona artifacts live in `packages/runtime/src/contracts/artifacts.ts`; a persona has no contracts file of its own.

The runtime runner module is owned by the Moderator and exists to execute Moderator-controlled ticks.

**Where the tick policies live (CR.5).** Until CR.5 the two policies below were declared inside
`runner/runtime-fsm.mjs`, so the runner decided them without ever consulting this persona. They now
have exactly one origin each, and `runtime-fsm.mjs` asks for a plan and executes it:

| Policy | Module | Planning event |
|---|---|---|
| Persona execution order | `tick-ordering.js` | `plan_persona_order` (INIT phase) |
| Effect fulfilment + emission order | `effect-fulfillment.js` | `plan_effect_fulfillment` (EMIT phase) |
| Affinity target resolution | `affinity-target-effects.js` | `resolve_affinity` (APPLY phase) |

The Moderator no longer plans tick close or affinity contact: both events planned work on the old
core world (advancing its tick and recomputing its affinity field; resolving contact between its
actors), no runner asked for either after #227, and #258 removed them. The actor registry closes its
own tick and resolves overlapping fields in `core-ts/src/rules/actor-turn.ts`. Affinity target
resolution plans `arm_static_hazard` only; `raise_barrier` and `destroy_barrier` were dropped with
the old engine (#206), since they only wrote the old core world's tiles.

These are **planning** events: they answer a question as data and deliberately do not transition the
FSM, because deciding an order or a disposition is not a lifecycle change. The persona decides; the
runner does the IO, with dispatch staying behind `ports/effects.js`. The runner keeps no fallback copy
of either policy — a Moderator that will not answer is a hard error, not a silent reversion to glue.
Because ordering is Moderator policy, a runtime that runs ticks always has a Moderator: one is
supplied even if a caller-provided persona registry omits it.

This separation ensures that:
- Execution mechanics are isolated from planning and policy.
- The simulation loop remains inspectable and testable.
- Deterministic behavior is preserved even as strategies and policies evolve.

The Moderator is therefore the **timekeeper and referee coordinator**, responsible for orderly execution while deferring all rule enforcement to the simulation core.

## Drift guardrails
- Canonical source: `controller.js` + `state-machine.js`. The 1-line `.mts` re-export shims were deleted 2026-08-01; consumers import `persona.js` (the controller barrel), not the state machine.
- Keep README, contracts, fixtures, and any state-diagram metadata in sync when states/events/subscriptions change.
- Table-driven persona tests (phase/transition fixtures) are the safety net; turn off `TS_NODE_TRANSPILE_ONLY` in CI to catch signature drift.
- Entry points are `.js`. There is no `.mts` twin (no `ts-node/esm` required).
