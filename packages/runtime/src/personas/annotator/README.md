# Annotator Persona

The Annotator is the **telemetry and observability persona** for the simulation.

It is responsible for capturing what occurred during execution, structuring that information into stable, queryable formats, and emitting it for downstream consumption. The Annotator does not influence simulation outcomes; it records them.

In practice, the Annotator is the steward of runtime truth: it collects telemetry from actors and personas, aggregates raw signals into structured summaries, and emits accurate run views for the Orchestrator, UI, and observability stacks.

This document defines the Annotator as a **runtime observation and formatting role**. Simulation rules, state transitions, and event generation remain the responsibility of the simulation core (`core-ts`).

---

## At a Glance

| Area | Annotator responsibility |
| --- | --- |
| Owns | Telemetry collection, summarization, and inspection-ready records |
| Does not own | Decisions, rule enforcement, state mutation, or feedback into execution |
| Primary inputs | Events, effects, TickFrames, persona views, state snapshots |
| Primary outputs | Telemetry records, summaries, timeline/inspection artifacts |
| Boundary | Observes runtime truth; never changes it |

## Ownership status (A1–A5)

Ownership is not "the call goes through the controller". The charter defines it as **A1–A5**
(`docs/architecture-charter.md` → *Ownership — what "belongs to a persona" means*), and **a chartered
behavior with no G1 test is not owned**. The rows below mirror
`tests/architecture/persona-authority-registry.js`, which is the single origin for that status;
`tests/architecture/persona-readme-authority.test.js` fails if this table and the registry disagree.

<!-- A1-A5-STATUS:annotator -->

| Behavior | Criteria | Status | Proof |
|---|---|---|---|
| `annotator/run-summary-provenance` — the end-of-run RunSummary is produced by the instance that observed the run | A2, A5 | ✅ owned (CR.8) | `tests/architecture/persona-authority.test.js` |
| `annotator/per-tick-telemetry` — per-tick TelemetryRecords are captured by the Annotator, not assembled by the runner | A2, A5 | ✅ owned (P5.4) | `tests/personas/annotator/annotator-per-tick-telemetry.test.js` |

| `annotator/battle-log` — battle-log entries are derived by the Annotator, not worded or assembled by play-session or a UI | A2, A5 | ✅ owned (#554) | `tests/personas/annotator/annotator-battle-log.test.js` |

<!-- /A1-A5-STATUS -->

⚠️ **Provenance is why the first row exists, and why an output test could never have settled it.**
`summarizeRun` is a pure derivation, so a freshly constructed Annotator that observed nothing
produces a **byte-identical** summary — which is exactly how the violation survived a green suite.
The gate is therefore the refusal: a run that ticked cannot be summarized by an instance still in
`idle` (`annotator_did_not_observe`).

**The per-tick row (P5.4) is an ablation, not a refusal, and the difference is structural.** A
silent Annotator means the tick frames carry no records — the runner keeps no fallback that
assembles them from the observations it already holds, which it could trivially do. There is no
refusal to add here because the tick loop drives the Annotator itself: unlike `summarizeRun`, no
glue-side call exists to intercept. **If one is ever added** — an out-of-band emit for a run someone
else ticked — it needs CR.8's refusal, and this ablation will not catch it.

**A frame records its own tick only (#968).** SUMMARIZE is handed every observation so far, for the
running totals in its summary (`ticksObserved`, `totalEffects`), but adds a record for the latest one
alone. Repeating the earlier records made `tick-frames.json` grow with the square of the run length.

**The battle log (#554) is the same shape as per-tick telemetry.** On the EMIT phase the Annotator
turns what the tick applied (casts, takes, lifecycle changes, exits; supplied on the observation as
`battle`) into `agon/BattleLogEntry` artifacts, carried on the tick's telemetry as
`battleLog`. Two entries feed turn events only (#864): `move` (from `battle.moves`: who stepped where,
and whether it sprinted) and `vital` (from `battle.vitalChanges`: one actor's vital change in
numbers, `delta` and its `regen` part). `play-session` keeps both out of the worded log and the cues,
and shows a `vital` entry only to the actor's own side. The worded entries carry no vitals: a cast shows its affinity and whether it
struck (#497). A cast that struck another also carries words for how it landed (#692): `condition`,
a band on the target's defeat vital after the tick (`unhurt` / `hurt` / `bloodied` / `near_defeat`),
`hit` (`glancing` / `solid` / `crushing` against the struck vital's max) and `reception`
(`amplified` / `resisted`, from core's cast). When the hit landed hardest on a vital other than the
defeat vital (armour before health), `struckVital` and `struckCondition` band that vital too (Darren,
2026-11-02), worded "its durability looks worn". The cuts are core's (`rules/actor-condition.ts`); the
observation's `struck` readings hold the numbers and never reach an entry. `play-session` shows them
only to the caster's side and ages the band, reading `unknown` after `ACTOR_CONDITION_FADE_TICKS`. The words live in `render/battle-log-lines.js`; `play-session` keeps the entries, filters
them to what the seat may read, and `ui-ascii` and the phone app only render. The Annotator remembers
the last roster lifecycles in its context to spot a defeat; observation only, never fed back. A lasting
field hurting someone is a `field` entry (playtest 2026-10-30 / AK-12): the observation's `fieldHits`
lists contacts core already attributed (a lasting field that actually took a vital from that target —
idle restoring draws that top-up nothing are absent); the Annotator keeps the harmful ones (any draw,
an emit of a damaging kind in core's table) and logs each contact once, when it starts (last tick's
contacts are in its context as `fieldHits`), so `Your wind emit — a cutting gale — is hurting W1 guard-1.` appears once,
not every tick. Cast hits and field hurt lines carry a short affinity×mode flavor phrase from
`render/battle-log-lines.js` (`AFFINITY_ATTACK_FLAVOR`; AK-28) — deterministic observation wording,
not how-to copy.

`damageFromBattleLog` (#1012) sums a run's `vital` entries into what each actor lost to others, net per
tick and before regeneration; `agon diff` reports it.

**Build-scope `telemetry.json` is deliberately absent from this table.** It is glue-owned by charter
rule 3 (the plane boundary): `build`/`llm-plan` run no tick, and the Annotator subscribes only to the
EMIT/SUMMARIZE tick phases. That is a structural consequence, not a missing G1 entry.

## Persona Scope

The Annotator persona is responsible for **recording and describing what happened**, not for deciding what should happen.

At a high level, the Annotator:
- Subscribes to events, effects, and state snapshots emitted during a run.
- Aggregates raw signals into structured telemetry.
- Emits summaries and streams suitable for inspection, debugging, and monitoring.

The Annotator never mutates simulation state and never feeds information back into decision-making loops.

---

## Responsibilities

### Telemetry Collection
The Annotator collects:
- Events emitted by the simulation core.
- Action decisions supplied by runtime personas.
- Budget or limit violations surfaced during execution.
- Effect fulfillment outcomes captured by the Moderator (fulfilled/deferred + results).
- TickFrame records emitted by the Moderator as the authoritative execution timeline.
- Timing and sequencing information relevant to replay and analysis.

Collection is passive and non-intrusive.

---

### Aggregation and Structuring
Raw signals are transformed into:
- Canonical event records.
- Per-tick or per-phase summaries.
- Persona-level and actor-level rollups.
- Run-level metadata suitable for comparison and audit.

All aggregation logic is deterministic and reproducible.

End-of-run `WorldStateArtifact` snapshots copy the live actor registry
(equipment, defeat, claims, hazard/resource actors). They do not emit a
separate hazards or resources collection.

### Run proof (#924)
`agon/RunProof` is what an attester needs to replay a run and check its result. It is not a second
`RunSummary`: a summary describes a run for a reader, a proof pins it down by content id.
`run-proof.js` derives it after the run (`proveRun` on the controller, read-only, behind the same
"this instance observed the run" refusal as the summary); `agon run` and `agon replay` write it as
`run-proof.json`, and a replay of the same inputs (level, seed, ticks, policy) proves equal except for
`meta` timestamps (`runProofDifferences` in `contracts/run-proof.js` compares two). The outcome is the
Moderator's verdict on facts gathered by `runner/objective-facts.js`. Fields:

| Field | Holds |
| --- | --- |
| `engineVersion`, `seed` | the engine release and the seed the run was initialised with |
| `simConfig`, `initialState` | a `ContentRef` to each half of the level, as the run played it |
| `priceList`, `budgetReceipt`, `executionPolicy` | a `ContentRef` to each, when the run had one |
| `ticks` | ticks executed |
| `actionLogHash` | content id of the actions core accepted, in the order it applied them |
| `finalStateHash` | content id of the world as the run left it, without the snapshot's `meta` |
| `outcome` | `status` in the Moderator's own words (`playing`: ended undecided, `won`, `lost`) judged for the level's default seat, and the `tick` it was decided on (`ticks` when it was not) |

### Harness observation (#932)
`harness-observation.js` shapes what a harness may read at its knowledge level, from views the
engine already built for that seat (it builds none of its own): `projectDesignerView` (the
analysis console's whole level, #500), `projectDirectorView` (the player's play view without the
dungeon side it seats and orders) and `projectSeatView` (one actor's own sight). Each is an
allowlist of play-view fields, so a new play-view field reaches no harness until a level is given
it (#497). `foldDirectorSignals` / `directorSignals` summarise the player's turn events into the
director's signals: turns, the player's vitals as condition bands (words, never numbers), kills,
losses and ticks since the player last stepped. The harness session (`runner/harness-session.js`)
reads the game from the level's seat and calls these through `controller.js`.

### Injections in the battle log (#933)
A harness's injection is never a silent change: `buildBattleLogEntries` logs each arrival
(`arrive`, with its role and cell) and withdrawal (`withdraw`) the Moderator applied at the tick
boundary, first in the tick. The play session lets the whole party read that something arrived,
and only those who see the cell read what and where.

---

### Emission
The Annotator emits telemetry through ports to downstream systems, such as:
- Console or log output.
- UI timelines and inspectors.
- Metrics and traces for observability stacks.
- Persisted artifacts for replay or offline analysis.

Emission targets are provided via adapters; the Annotator does not perform IO directly.

---

## Determinism and Replay

To preserve determinism and replayability:

- Annotator behavior is a pure function of observed inputs.
- Telemetry formats are stable and versioned.
- The same inputs will always yield the same annotated output.

Telemetry generation must never affect simulation timing or outcomes.

---

## Relationship to core-ts

The Annotator does **not**:
- Generate or alter simulation events.
- Interpret or enforce rules.
- Influence actor decisions or allocations.
- Access simulation internals beyond exposed events and snapshots.

## State machine & phases
- States: idle → recording → summarizing → idle.
- Subscribed tick phases: emit, summarize.
- Outputs: telemetry records/summaries (data-only); no IO or feedback into decisions.

`core-ts` is the authoritative source of truth for what occurred.  
The Annotator is responsible only for **describing that truth**.

---

## Architectural Intent

Cross-persona artifacts live in `packages/runtime/src/contracts/artifacts.ts`; a persona has no contracts file of its own.

This separation ensures that:
- Observability can evolve independently of simulation mechanics.
- Telemetry pipelines can change without affecting determinism.
- Multiple views of the same run (UI, logs, metrics) remain consistent.

The Annotator is therefore a **steward of recorded truth**, providing clarity and insight without altering the course of execution.

## Drift guardrails
- Canonical source: `controller.js` + `state-machine.js`. The 1-line `.mts` re-export shims were deleted 2026-08-01; consumers import `persona.js` (the controller barrel), not the state machine.
- Keep README, contracts, fixtures, and any state-diagram metadata in sync when states/events/subscriptions change.
- Table-driven persona tests (phase/transition fixtures) are the safety net; turn off `TS_NODE_TRANSPILE_ONLY` in CI to catch signature drift.
- Entry points are `.js`. There is no `.mts` twin (no `ts-node/esm` required).
