# Configurator Persona

The Configurator is the **simulation configuration and composition persona**.

It is responsible for translating high-level plans into **concrete, executable simulation configurations**. The Configurator turns intent into structure by setting parameters, assembling layouts, and enabling or disabling features required for a run.

This document defines the Configurator as a **runtime composition and validation role**. Simulation rules, legality, and state transitions remain the responsibility of the simulation core (`core-ts`).

---

## At a Glance

| Area | Configurator responsibility |
| --- | --- |
| Owns | Building coherent executable configuration artifacts |
| Does not own | Runtime conflict resolution, tick execution, or simulation rule outcomes |
| Primary inputs | Director plans, level-gen inputs, actor payloads, budget receipts |
| Primary outputs | `SimConfigArtifact`, `InitialStateArtifact`, resource bundles, `ConfigurationCandidate`s for the Allocator to price |
| Boundary | Prepares startup state; `core-ts` enforces rules after execution begins |

## Ownership status (A1–A5)

Ownership is not "the call goes through the controller". The charter defines it as **A1–A5**
(`docs/architecture-charter.md` → *Ownership — what "belongs to a persona" means*), and **a chartered
behavior with no G1 test is not owned**. The rows below mirror
`tests/architecture/persona-authority-registry.js`, which is the single origin for that status;
`tests/architecture/persona-readme-authority.test.js` fails if this table and the registry disagree.

<!-- A1-A5-STATUS:configurator -->

| Behavior | Criteria | Status | Proof |
|---|---|---|---|
| `configurator/validate-lock@build` — assembles, validates and locks configurations, BUILD plane | A2, A3 | ✅ owned (CR.2) | `tests/architecture/persona-authority.test.js` |
| `configurator/validate-lock@tick` — the same sentence on the TICK plane | A3 | ✅ owned (PX.5) | `tests/personas/dual-surface-shadowing.test.js` |
| `configurator/locked-config-is-the-input` — the config a build consumes is the one that was locked, unedited afterwards | A5 | ✅ owned (PX.6) | `tests/runtime/build-locked-input-immutability.test.js` |
| `configurator/feasibility-verdict` — layout feasibility is its verdict; the Director derives the geometry judged | A1, A2 | ✅ owned (CR.4 M5b.2f) | `tests/personas/orchestrator/orchestrator-llm-budget-loop.test.js` |
| `configurator/input-preparation` — grid sizing, hazard placement and resource mapping run behind the CONFIG-plane surface | A3 | ✅ owned (P2.2 / P2.3.1) | `tests/personas/configurator/configurator-input-prep.test.js` |
| `configurator/cards` — card configuration: assembling and validating candidate delver/room cards | A2 | ✅ owned (THE NINE, 2026-08-18) | `tests/architecture/configurator-cards-authority.test.js` |
| `configurator/actors` — actor configuration: defaulting, enum validation and assembly of a build/run request's delver roster entry | A2 | ✅ owned (2026-08-18) | `tests/architecture/configurator-actors-authority.test.js` |

<!-- /A1-A5-STATUS -->

⚠️ **One charter sentence, two ownership answers — which is why the first two rows exist separately.**
Validate/lock is genuinely owned on the build plane and was label-only on the tick plane, because
`advance()` reached the FSM without going through the service surface. PX.5 settled it by removing
the events rather than by implementing them twice: configuration is build-plane work, and the tick
plane consumes an already-built `SimConfig`.

`configurator/validate-lock@build` is the differential this project's G1 mechanism was proven on —
production and the standalone persona are handed the same config and their **verdicts** must agree,
which a façade cannot satisfy by producing identical output.

## Persona Scope

The Configurator persona is responsible for **deciding how a simulation is set up**, not for enforcing what happens once it runs.

At a high level, the Configurator:
- Consumes structured plans produced by the Director.
- Produces a fully specified simulation configuration.
- Ensures configurations are internally consistent before execution.
- Hands validated configuration artifacts to the runtime runner.

> **The Configurator does NOT author spend proposals** (corrected 2026-08-04, CR.9 M1). `spend-proposal.js`
> lived in this directory but was Allocator work throughout: every export prices or itemizes spend, it
> imported four Allocator modules, and **no Configurator file imported it**. It now lives at
> `personas/allocator/spend-proposal.js`. Charter law is "the Allocator alone owns pricing" — this persona
> assembles and validates structure, and the Allocator prices what it publishes.

> **It DOES publish room geometry for the Allocator to price** (CR.9 M2). `deriveRoomLayout(cardSet)` on
> the persona surface returns `{ floorTiles, connectorFloorTiles, billableFloorTiles }`. The SIZE → LAYOUT
> table (small 24 / medium 48 / large 96, `card-model.js`) is Configurator geometry and stays here; the
> Allocator receives this capability **injected at the composition root** and refuses to price a room card
> without it (`allocator_room_geometry_required`) rather than deriving a second answer. Same wiring shape as
> CR.6's `createActorPersona({ admitProposals: allocator.admitProposals })`, in the opposite direction.

> **And it publishes room SHAPE, for the DIRECTOR** (D8.3, 2026-08-08). `buildRoomDesign(cardSet)`
> returns `{ roomCount, roomMinSize, roomMaxSize, corridorWidth, rooms }` — the sibling of
> `deriveRoomLayout`, published one milestone later for the same reason and gated the same way (not at
> all: both are stateless reads of a card set the caller already holds). `director/summary-selections.js`
> used to import `card-model.js` for **both** and stamp the results into the summary it was resolving,
> which made the Director a second author of the same table. It now asks, and refuses without the
> capability (`director_room_geometry_required`). That import was the **last leg of the
> Director↔Configurator cycle**; with it gone, the persona graph is a DAG in fact as well as by decision.
>
> The two are published separately rather than bundled because they answer different questions for
> different consumers: the Allocator needs "how many tiles" to price, and never asks for shape.

> **And it publishes the FEASIBILITY VERDICT** (CR.4 M5b.2f, 2026-08-08).
> `assessFeasibility({ layout, levelGen, actorCount })` answers "can this level host these actors?",
> stateless and ungated like the two above. It came out of `orchestrator/llm-budget-loop.js`.
>
> ⚠️ **The two `validateLayout*` calls were never the point — the DISPATCH was.** Above
> `MAX_EXACT_LAYOUT_FEASIBILITY_TILES` (1,000,000 floor tiles) the exact check materializes a grid and
> becomes unaffordable, so feasibility is approximated from tile counts instead. That threshold and
> that approximation are this persona's law, and they were executing in the Orchestrator. Threading
> only the two calls would have cleared both allowlist rows and left the decision behind — M5b.2c's
> finding, in a new file. **Ask what a symbol DECIDES, not what it imports.**
>
> The caller supplies `levelGen` rather than a `roomCount`: deriving level geometry from an intent is
> the Director's translation, and asking the Director for it from here would be the reverse edge D8.1
> removed. The Director derives, then asks.
>
> `tests/personas/configurator/configurator-layout-feasibility.test.js` replays **185 cases** captured
> before the move. **If one fails, do not re-record it** — a drifted approximation still returns a
> well-formed `{ ok, errors }`, so nothing downstream could question it.

> **It AUTHORS the candidates the Allocator prices** (CR.9 M3). `candidate-authoring.js`, published as
> `authorCandidates` on the persona surface, owns card assembly (`readCardVitals`,
> `fillFlexibleDelverVitals`, `buildMinimumDelverCard`), structural validity (`assessDelverStructure`) and
> candidate enumeration (`proposeDelverCandidates` / `proposeRoomCandidates` / `reviseDelverCandidate`).
> It applies `ACTOR_VIABILITY_FLOOR` while authoring, and `reportActorViabilityFloor(initialState)` answers
> the same question for a level loaded as written (the play session asks it): each delver or warden vital
> below the floor, reported and never raised. `reportActorStrategies(initialState)` does the same for
> strategies (Phase 2b): the parts each actor's thinking motivation will not follow and the target ids
> the level lacks, reported and never refused (`agon create` returns it as `strategyReport`).
> All of it previously lived in `allocator/budget-fulfillment.js`, where the budget maximizer built its own
> cards and then priced them.
>
> **`maximizeActorBudget` joined `authorCandidates` in WP-5/D10, and it is the one member that DOES take
> prices — read the next paragraph's rule with this exception in mind.** Scaling authored actors to spend a
> leftover budget is assembly, so it is this persona's work, but it cannot be done without knowing what a
> vital point costs. The prices are **passed in** from `createAllocatorPersona().pricing` (`unitCosts()` and
> `priceMap()`); the Configurator neither derives nor stores them. Before this change the module imported
> `buildPriceMap`/`normalizePriceItems` straight out of `allocator/validate-spend.js` and built the maps
> itself — the Configurator holding the Allocator's pricing tools.
>
> It also carried its own fallback price of `1` for any vital the list did not price. **Every vital in the
> Allocator's default list costs exactly 1**, so that fallback and the real price agreed numerically and no
> test on output could ever tell them apart. It now **refuses** an unpriced vital by name instead. The
> distinction the charter draws is not "may a persona see a number" but "may a persona *decide* one" —
> taking a published price is consuming the Allocator's decision; defaulting when it is missing is making
> your own.
>
> The Configurator sees the **cap** (`BudgetEnvelope`) because its enumeration bounds are cap-derived and
> termination depends on that; during candidate enumeration it never sees **prices**, or it would be pricing
> again. Each candidate
> publishes a `priceable` projection — the only part the Allocator reads — plus an opaque `preference`
> tuple that carries this persona's ordering intent without exposing what the positions mean. Both personas
> read the protocol's schema strings and refusal vocabularies from `contracts/spend-protocol.js` (CR.9 M4);
> neither restates them locally, and `single-origin.test.js` fails if either does.
>
> **Decision (c), settled 2026-08-04:** a card whose motivations contradict each other (same exclusive
> group) is **never proposed**, so it is never priced and the maximizer will not grow it. Previously the
> pricing path called `normalizeMotivations`, discarded its `ok`/`errors`, and silently costed the coerced
> survivor. `normalizeMotivations` is also published on the persona surface for the legacy raw-data pricing
> paths, which **still coerce** — that residue is recorded in `allocator/spend-proposal.js` and is not
> closed by M3.

> **It AUTHORS a build/run request's delver roster entry** (`configurator/actors`, 2026-08-18).
> `actor-authoring.js`'s `authorDelverCandidate`, published on the persona surface, owns the
> defaulting (missing motivation → `attacking`), enum validation (affinity/motivation/setup-mode
> against the chartered vocabularies) and final assembly of one delver candidate. This was
> previously `agon-impl.mjs`'s `parseDelverSpec` doing all three inline — domain logic in adapter
> glue. The CLI keeps the `;`-delimited field splitting and the generic value-format tokenizers
> (`affinities`/`vitals`/`goals` tuples, shared with the still-unmigrated `parseWardenSpec`): those
> are DSL syntax, not configuration authoring, and moving them was out of this milestone's scope.
>
> `authorActorEquipment`, beside it, authors a delver or warden card's `slots=` and `equip=`
> (`agon create`) into core's `affinitySlots`, `activeAffinityKey`, `equippedAffinityKeys` and
> `equippedAffinityStacks`. It refuses only what core could not load: more equips than slots, an
> affinity the actor does not hold, a duplicate, more stacks than held, slots outside 1 to the preset
> (extra slots are retired, Darren 2026-10-30: affinities past the slots are carried as a pack). Any mix,
> opposite emits included, is allowed. The preset slot counts are `PRESET_AFFINITY_SLOTS` in contracts.
>
> `equipOmissionWarnings` (#722) reads the same request and returns a warning for each held attack
> (`affinityRole` `attack`) an explicit equip order leaves in the pack while a slot is free. `agon create`
> prints them and returns them as `warnings`; nothing is refused.
>
> Range and intensity (#340, #343): an authored affinity entry may carry `intensity` beside its
> `stacks` (the range). The Configurator carries it unchanged onto the actor and hazard records
> (`input-preparation.js` `mapHazards`, `cost-model.js` `normalizeAffinityList`); absent, core reads 1.
>
> Not the same responsibility as the candidate-authoring block above: that one assembles **priced
> cards** for the Allocator to judge; this one assembles a request's **actor roster entry**
> directly, with no pricing involved. `tests/helpers/actor-generator.js`'s `generateActorSet` was investigated
> as a possible fulfiller and ruled out — it is a real, separate grid-placement generator for
> scale/perf test fixtures (`tests/helpers/tier-generators.js`), untouched by this milestone.
>
> **Motivations are authored exactly as asked** (Phase 1b, 2026-10-14). `authorMotivations`, on the
> persona surface, turns a `+`/`,`-joined motivation string into a delver's or warden's list: each kind
> checked against the vocabulary, repeats collapsed, at most one kind per exclusive family (mobility,
> posture, cognition), `user_controlled` beside any of them, and the role's default (`attacking` /
> `defending`) when none is given. Nothing is tagged `user_controlled` automatically: only an actor
> authored that way is playable. Nothing is tagged `friendly` automatically either: only a delver authored `friendly` is a companion that takes orders (#311); the role default stays `attacking`. `parseWardenSpec` calls it too.
> `logical-validation.js`'s `requiresMovementStamina` counts `user_controlled` as moving, since its
> player moves it every turn; the core mobility tier, which drives autonomous movement, is unchanged.

The simulation core (`core-ts`) remains the sole authority on rule enforcement and state mutation.

---

## Responsibilities

### Configuration Assembly
The Configurator assembles:
- World and layout parameters (rooms, corridors, anchors, topology).
- Actor instantiation details (counts, traits, initial placement).
- Enabled systems and rule toggles.
- Initial limits and constraints supplied by upstream personas.

All configuration is explicit, serializable, and inspectable.

---

### Validation and Consistency Checks
Before execution, the Configurator performs:
- Structural validation (e.g. connectivity, reachability, containment).
- Constraint checks (e.g. required anchors present, queues sized correctly).
- Compatibility checks between enabled systems.

Validation ensures that the simulation starts from a **coherent state**, not that it will behave correctly at runtime.

---

### Logical Validation and Solver Boundary
The Z8.0 current-source benefit test rejects solver routing for actor logical validity. Motivation
exclusivity, mana/stamina prerequisites, configured-affinity slot count, and stack bounds are bounded
pair/count/threshold checks with no objective and no choice search. Authored values are hard; omitted
values already resolve to one approved default or floor. Z3 would only re-evaluate the same rules with
more machinery.

Z8.1 routes these checks through `logical-validation.js` while retaining the existing
`authorCandidates.assessDelverStructure(...)` public surface. Artifact-specific modules still own
shape normalization and adapt the shared issues to their established result shapes. The configured
affinity limit is `AFFINITY_KINDS.length`; it constrains authored loadout entries, not affinity kinds
gained later from resources. Stack limits remain preset-authored.

The exact diagnostic families are
`conflicting_kind`, `affinity_requires_mana`, `affinity_requires_mana_regen`,
`movement_requires_stamina_pool`, `movement_requires_stamina_regen`,
`affinity_slot_limit_exceeded`, and `stacks_exceed_max`.

The stamina floor (`applyMovementStaminaFloor`) gives a mover a pool and regen that each cover one worst-case
move. Core regenerates stamina every tick and twice over on a turn without a move (#407, replacing #273's rest-only
rule), so at the floor a plain step costs no more than the regen it gets back and walking never drains; more regen,
priced by the Allocator like any other vital, pays for costlier moves.

Authored vitals stand (#371). The stamina regen floor and the cast floor (`applyAffinityDerivedVitalRequirements`,
mana max raised to one cast) fill only a value left unset at 0; a regen of 1 means more rest turns, and a pool
smaller than one cast keeps that affinity off, both as the author wrote. `applyAuthoredActorVitalFloors` applies
the movement, cast and viability floors to each authored actor in `agon create` and returns every max or regen
someone set that a floor still raised, such as a pool below one step, health below the viability floor or a
delver's regen written as 0 (#1018: raised, and reported). A warden's health or durability regen written as 0
stands (#1173: an enemy's healing goes with its power); one left out is filled (`regenWhenOmitted`). A delver's or warden's vital counts as set, in every field, when
any field differs from `DEFAULT_VITALS`; the create result lists them under `vitalsReport`.
`reportUnaffordableCasts` (#732) names each push or pull an actor with a motivation holds whose cast price
is above its mana max: core never pays more than the pool holds, so that cast is never made and the Actor
falls through to a weaker slot. It reports and changes nothing; `agon create` lists the rows under
`unaffordableCasts` and warns on stderr.
`reportUnpayableUpkeep` (#1185) does the same for a trap: each emit or draw whose upkeep a turn is above its
mana max (no `mana=` is a max of 0), which goes off on the first turn and never comes back. `agon create`
lists the rows under `unpayableTraps` and warns on stderr.

The existing `configurator_satisfiability` constraint domain remains reserved for Z9 object-placement
assignment, which is a genuine combinatorial search. It uses
`context.problemKind: "object_placement"`. Core's live resource-affinity grant slots are runtime state,
not authored loadout slots, and are never variables in a Configurator problem.

---

## Determinism and Replay

To preserve determinism:
- Configuration output is a pure function of input plans and parameters.
- Validation decisions are deterministic and reproducible.
- The same inputs will always yield the same configuration artifact.

Once execution begins, the Configurator no longer participates in the simulation loop.

---

## Relationship to core-ts

The Configurator does **not**:
- Apply simulation rules.
- Resolve conflicts at runtime.
- Modify state during ticks.
- Interpret or emit simulation events.

Instead, it supplies:
- Initial world state descriptions.
- Configuration flags and constraints.
- Static artifacts consumed by the simulation core at startup.

## State machine & phases
- States: uninitialized → pending_config → configured → locked.
- Subscribed tick phases: init, observe — **but the tick plane does not drive the build round.**
  The runner used to inject `provide_config` → `validate` → `lock` on every run, walking the FSM
  without calling any service method: a run reached `locked` with `hasConfig: false` and no published
  snapshot, and nothing read the resulting state except the code choosing the next event (PX.5).
  Configuration assembly, validation and locking are **build-plane** concerns (charter rule 3), and
  the two planes did not even pass the same type — the build plane's `config` is
  `spec.configurator.inputs`, the tick plane's was the `SimConfigArtifact`. During a run the
  Configurator now correctly stays `uninitialized`. The subscriptions remain so a caller that
  genuinely wants a tick-plane round can still drive one via `personaEvents`.
- Outputs: configuration artifacts/refs (data-only); no IO or runtime mutation.

### CONFIG-plane service surface

Two planes, one persona: the tick plane drives the FSM via `advance()` in init/observe;
the CONFIG plane uses the service surface below. Both move the same state machine.

| Call | Requires state | Effect |
|---|---|---|
| `provideConfig(config, {configRef})` | uninitialized | Takes a **serializable copy** of the config → pending_config |
| `prepareLevelGen({existingLevelGen, rooms, floorTiles, hazards})` | pending_config \| configured | Sizes the grid, attaches hazards, records the result on the persona's config |
| `mapResources(resources)` | pending_config \| configured | Maps authored resources to the input shape, records the result |
| `validate()` | pending_config | Runs `config-validation.js`; **throws `ConfiguratorValidationError` (`code: "configurator_invalid"`, `.errors[]`) on a malformed config without moving the FSM** → configured |
| `lock()` | configured | Publishes a deep-frozen, versioned snapshot → locked; returns `{state, config, version}` |
| `lockedConfig()` | any | The published snapshot, or `null` before `lock()` |

`validate()` and `lock()` were label-only until CR.2 (2026-07-29): both were
`requireState` + `fsm.advance`, and the production authoring path
(`build/authoring-build.js`) called neither, so a malformed `levelGen` or resource
list reached `orchestrateBuild` untouched. Since #280 `orchestrateBuild` itself validates and
locks, so every build path (create/configure, the *-plan commands, `agon build`, `agon llm-plan`,
`agon scenario`, the sandbox bridge) gets the same verdict, and `agon configurator` runs the same
round on its `--level-gen`/`--actors` input — a config the Configurator rejects fails the build.

Validation is **permissive on presence, strict on type**: production emits partial
shapes that are legitimate (the `resource-plan-g4` golden carries
`shape: { roomCount: 1 }` with no roomMinSize/roomMaxSize/corridorWidth), so every
field is optional and checked only when present. The one cross-field invariant is
`roomMinSize <= roomMaxSize`.

**Room footprints and interior barriers.** Layout placement still uses axis-aligned
bboxes, then `sculptRoomFootprints` subtracts cells so many rooms are true non-
rectangles (L-notches / eroded interiors) while staying connected and playable —
including `size=large` rooms (up to 12×12). Feasibility megasrooms above that area
skip sculpt. `shape.interiorBarriers` defaults to `true`: divider geometry plans
cells that stay **floor**, and `buildInteriorBarrierActors` materializes destroyable
**earth push** barrier actors (durability from earth `raiseScale`, no `raisedBy`).
Every resource also gets a king-move ring of barriers on walkable neighbours
(`planResourceEnclosureCells` / `buildResourceEnclosureBarrierActorsForResources`);
walls already count as casing. A cage never covers the spawn or exit approach tile, and
a resource whose ring would cut the spawn-to-exit route (a narrow room, a corridor) gets
no cage at all (`cageCellsToOpenForPassage`), so the level stays passable without
breaking furniture, as the dividers already promise. A pickup does not block movement, so one in a one-tile
doorway counts as walkable when nothing else leads past it (#982). Cage **durability scales with the Allocator token
total** for that resource (`enclosureDurabilityForTokenValue`: at least 2, else
`ceil(tokens)`), so expensive loot is harder to crack with push; pull still
one-shots. Room dividers stay at full earth raise durability. Explicit
`shape.pattern` overlays still carve permanent wall terrain when opted in; they are
not the default interior-barrier path. Set `shape.interiorBarriers: false` to disable
divider furniture (resource cages still apply when resources are placed).

The locked snapshot is **not** what `orchestrateBuild` consumes. `orchestrateBuild`
still writes `affinityRules`, `motivationRules` and `actors` back into
`spec.configurator.inputs`, so the spec remains the mutable working document and the
snapshot is the record of what the Configurator approved. Making the locked artifact
the consumed input requires removing those write-backs — CR.3's scope, not CR.2's.

`core-ts` enforces all rules and transitions based on the provided configuration.

---

## Architectural Intent

Cross-persona artifacts live in `packages/runtime/src/contracts/artifacts.ts`; a persona has no contracts file of its own.

This separation ensures that:
- Scenario setup complexity does not leak into the simulation core.
- Configuration logic can evolve independently of runtime mechanics.
- Invalid or incoherent scenarios are rejected early and explicitly.

The Configurator is therefore a **bridge between planning and execution**, responsible for preparing the simulation so that deterministic rules can operate without ambiguity.

### RB2.0 reachable build behavior lock (2026-08-30)

`tests/personas/configurator/configurator-mixed-room-composition.test.js` and
`configurator-actor-placement.test.js` characterize the configuration decisions that
`orchestrateBuild` actually reaches before those decisions move behind this persona's public surface.

- Room cards expand in authored card/count order, then a seed-shuffled room order receives the
  profiles cyclically. Each emitted affinity gets one deterministic unoccupied cell in its assigned
  room. Generated hazard ids include affinity plus room index; mana upkeep is twice the matching cast, `2 × base × intensity² × range(range + 1)/2` with the kind's push base for an emit and pull base for a draw (#901, 2026-11-21; `resolveAffinityUpkeep`; range is `stacks`, intensity defaults to 1), the pool
  is three upkeep ticks, regen equals upkeep, and durability is `5 * stacks`. A push or pull hazard's
  pool is exactly two casts at the price core charges for that kind and stack count, with no regen
  and durability `3 * stacks`. The price comes from the build's authored affinity rules when it has
  them (#247): `orchestrateBuild` passes them to object placement, which hands them to `mapHazards`.
- Cast prices (#232, #340): a push or pull costs the kind's base times its intensity squared times `r(r+1)/2`
  of its range (`stacks`), with no cap. The base is
  the rules artifact's tier-1 `manaCost`; `resolveActorTurnCosts` sends it to core as
  `actionCosts.castManaBase`, and `resolveAffinityManaCost` returns the same curve. Push/pull tiers
  2-5 are no longer read. Every default push and pull costs at least 1.
- Actor placement uses explicit alignment, with category supplying its authoring default. External actors
  prefer the entry room; dungeon actors prefer a matching affinity room, then the exit room,
  then any room. Spawn, exit, hazards, and resources are occupied. The resolved build output preserves
  authored actor order and identity; `InitialStateArtifact` separately canonicalizes actors by id.
- Capacity failure identifies the delver or warden that exhausted placement and reports the available
  room-tile count plus the number already occupied.

The audit also found two dormant paths that RB2.1/RB2.2 must not accidentally activate. Default
affinity rules publish no `worldActorCostModel.mixedRoomAssembly.templates`, and the build call supplies
no alternate catalog, so template composition remains unreachable through `orchestrateBuild`.
Likewise, generated layouts always contain at least one viable room, so the private legacy group-anchor
fallback is not reached by this entry point. Its removal or preservation remains RB2.2's explicit
caller/residue decision—not part of the characterized contract.

### RB2.1 mixed-room capability (2026-08-31)

`composeMixedRooms({ layout, cardSet, seed, affinityRules })` is the single public Configurator
capability for room-profile expansion, seeded room assignment, room template metadata, candidate-cell
selection, and generated affinity-hazard vitals. It is stateless and pure: it returns a new layout and
does not mutate caller-owned data.

`orchestrateBuild` now passes plain layout/card/seed inputs and consumes the returned layout. It owns no
room-card filtering, affinity-expression default, stack default, cell choice, mana/upkeep, regen, or
durability formula. The A2 residue guard rejects restoring those named helpers in build glue.

The existing template-catalog branch moved behind the same capability without being activated: current
default rules still publish no templates and the production caller still supplies none. RB3.0's price
boundary is unchanged—Configurator structure contains no price hints or arithmetic. RB3.2 now has build
pass each published composition to the Allocator's `priceMixedRoomDesignSpend` capability and attach only
that answer as `designTokenSpend`; this persona neither imports the Allocator nor derives a component or
total. Actor role/group/placement policy remains outside this capability until RB2.2.

### RB2.2 actor-placement capability (2026-08-31)

`placeActors({ actors, layout, reservedActors })` is the single public Configurator capability for actor
power fallback, legacy leader/support grouping and distant anchors, alignment-aware room
placement, affinity-room preference, and occupancy. It is stateless and pure: it never mutates the
caller-owned actor list or layout and returns `{ actors, changed }` in authored actor order.
The build also passes its own barriers as `dividers` and `cages` (#1041): when a full level cannot seat every actor
around them, the cages are left out, then the dividers, before it is refused; `barriers` lists those still standing.

The strategic path reserves spawn/exit **wall portals**, hazards, and resources. Delvers seat on
the spawn approach (entry doorway floor), then prefer the entry room. No dungeon-aligned actor seats
on the exit approach itself, so none can seal the exit (#397, #360): the first guards the exit room
beside it, and the rest prefer affinity-matching rooms, else spread one room each over the rooms
other than the entry room (exit room first, then nearest the exit), anchored at the room's centre,
then the exit room, and finally any room.
Spawn and exit tiles themselves are non-walkable perimeter portals — not seating cells. Layouts without a
viable room context retain the existing deterministic power-group/anchor fallback. `orchestrateBuild`
passes only actors, layout, and the delver-count hint through the public persona surface and consumes
the result; it owns no actor role, ranking, grouping, or placement decision.

### Z9.1 object-placement search (2026-09-02)

`prepareObjectPlacement({ layout, hazards, resources, actors })` authors the Configurator's
`configurator_satisfiability` problem with `problemKind: "object_placement"`.
`completeObjectPlacement(...)` validates the model and publishes a canonical layout plus placed
hazard/resource actors. Fixed coordinates,
room containment, unique walkable cells, spawn/exit/actor reservations, and a surviving
spawn-to-exit path are hard constraints.

The objective is deterministic: hazards and resources apart first (#370), then authored object
order, then row-major cell order. Two things touch exactly when a 2x2 window holds both, so each
window carries a slack for every object past the first and the total slack is minimised. It is a
preference, not a refusal: a level too small to keep everything apart still builds. Next, nothing
sits inside another's lasting field (#403): an object whose emit or draw reaches R >= 2 gets a slack
counting the others within R of the cell it takes (one big-M row per candidate cell), and the total
is minimised; objects with no field only keep from touching. An actor the search seats (a tactic's
guard or retinue minion) with a lasting field of reach R >= 1 gets the same slack over the hazards and
resources within R (#473), so a tactic never seats a field on the loot.
Before all of that, a creature a tactic seats (`offRings`, from `compileTactics`) keeps off the king-move ring round
every pickup (#1186), field or none, so the pickup's cage closes: one slack per creature counts the pickups it touches
(`off_pickup_rings`). A pair an authored `--place` puts within 1 is not counted. When they cannot all keep off, each
in turn does if the rest can still be seated, and the placement returns the others as `onRings`. Objects
already in place (authored, or placed with the layout) count, their fields too. The
problem uses binary placement variables plus integer path-flow variables, allowing both platform Z3
adapters to compile it through their generic linear solver without learning Configurator policy.
`orchestrateBuild` only passes plain inputs and consumes the result; it holds no placement helpers.

The problem is sized by the objects, not the grid (#331). An object that cannot seal the route
gets variables for only its first `(2R + 1)² × others + 1` candidate cells (in row-major order, R the
widest field reach, at least 1): each other object rules out at most that neighbourhood, so one of
them touches nothing and sits in no field, and the answer never lies beyond them (#370 widened this
from `pending`, #403 from 3x3). When nothing seals the route, `first-seating.js` first looks for the
answer itself: each object in turn takes its earliest cell that touches nothing, sits in no field,
holds every `near` and `far` (#1004) and leaves the rest somewhere to go. If it finds one, each object
stops at that cell. It gives up on a level too full to keep everything apart, or after a set number of looks. The solver lands on the same cells as with the whole grid. Only a route-sealing object
keeps every candidate cell, and only then is the path-flow network posed. A 5,700-cell level with
21 objects poses a few hundred variables rather than over a hundred thousand.

A search that reaches the solver's limit (`solve_limit_reached`, #1004) is refused with that reason: the fallback would
seat a different level. When the domain is otherwise unavailable, deferred, or errors, completion uses the characterized
hazards-first row-major fallback. A solver `unsat` is final and reports one actionable family:
`capacity`, `containment`, `collision`, or `path_obstruction`.

Both paths share one route test (#297, Darren 2026-10-17): a blocking object counts against the
spawn-to-exit route only if it can't be destroyed (no durability to lose). A destroyable trap is
passable, so it never causes `path_obstruction`. The fallback stays first-fit and refuses with
`path_obstruction` when its cell would seal the route, rather than emitting a level that can't be
finished. Both surfaces are stateless and pure;
neither mutates caller-owned layout or object data. Hazard affinities become owned equipment with
the authored pair active; category-specific hazard/resource collections do not enter SimConfig.

### Carrying a character between levels (#868, 2026-11-16)

`character-carry.js` writes the player's character down as it leaves a level
(`characterStateFromActor`, an `agon/CharacterState`) and seats it in the next
(`seatArrivingCharacter`). Holdings carry (affinities with stacks and intensity, slots, what is
equipped), vitals refill to their max, and a grant that lasts one level comes back off. The seat
keeps the next level's id, position, alignment, capabilities and motivations. `validateCharacterState`
checks the shape. All three are on the controller. Pricing the arriving character is the Allocator's.
Pinned by `tests/personas/configurator/configurator-character-carry.test.js`.

### Level objectives (#867, 2026-11-16)

`objective-authoring.js` owns the `--objective` grammar (`parseObjectiveSpec`) and the check that a
level can satisfy its objectives (`checkLevelObjectives`: named actors exist, a role has an actor,
enough holdings outside the party to collect). `withLevelObjectives` puts the checked list on the
SimConfig once the roster is built, or throws with every reason; no objectives leaves the SimConfig
as it was. All three are on the controller. The vocabulary and shape check are
`contracts/objectives.js`; judging them during play is the Moderator's. Objectives are not priced.
Pinned by `tests/personas/configurator/configurator-objectives.test.js`.

### Making a region favour a kind (#302, 2026-12-23)

`planFieldCondition({ layout, actors, condition: { kind, by, cells }, quote, maxSteps? })` answers the inverse
affinity question: the cheapest emitters that leave every cell of a region favouring a kind by at least `by`.

| `status` | Carries |
|---|---|
| `met` | nothing to add |
| `planned` | `emitters` (`x`, `y`, `kind`, `range`, `intensity`, `tokens`), their total `tokens`, and `exact` when no cheaper set exists |
| `impossible` | `unreachable`: the cells no emitter can serve |
| `stopped` | the step bound came before any answer |

Core's field projection says what each emitter reaches and what survives on a cell, and `quote` is the Allocator's
price for one composed emitter, so neither is restated in `field-condition.js`. The plan is for the level at rest: a
sleeping or exhausted opposite emitter counts as lit, and one of the kind counts only if it stays put and can pay its
upkeep. The bound counts steps, not time: a whole open room took about 0.4 s at 10x10 and 7 s at 18x18, so a caller
should ask about a room, not a level. Z3 was measured and not adopted: `docs/design/field-condition-solver-ledger.md`.
Pinned by `tests/personas/configurator/configurator-field-condition.test.mjs`.

`agon create --favour` uses it. `seatFieldConditions` runs once the level's own hazards are placed, and plans each room
in the order asked, round what stands, the cells held for placed delvers and wardens, and the dividers and pickup cages
that go up after pricing. It leaves out a condition the hazard share cannot pay for; the Allocator quotes each candidate
and judges the share. `finishFieldConditions` judges each room again on the initial state, so `holds` is about the
finished level. The region is the room's floor a delver can walk to without opening a barrier: a cell under a barrier
takes no field, and none reaches a pickup shut in its cage. While building, the search takes at most 5,000 steps: an open
12x10 room takes about half a second to plan. Pinned by `tests/personas/configurator/configurator-field-seating.test.mjs`
and `tests/adapters-cli/agon-create-favour.test.mjs`.

### Is this level winnable? (#304, 2026-12-23)

`checkLevelWinnable({ simConfig, initialState, delverId?, withinTurns?, maxCoreTurns? })` answers whether the
level's delver can reach the exit alive within a bounded number of turns:

| `status` | Carries |
|---|---|
| `winnable` | `plan`: one play command a turn, which the play session replays to the exit |
| `not_winnable` | `binding`: each limit that alone would let the delver out if lifted (`health`, `mana`, `stamina`, `blockers`, `turns`, or `walls` when no route exists; `bindingTogether` when only the three pools together do, `bindingIncomplete` when the bound cut that question short), and `anyHorizon` when no number of turns would do with the actions searched |
| `deferred` | `reason`: `other_actors_act` (a warden, companion or AI), `objective_not_exit`, `search_bound`, `no_delver`, `unpriced_level`, `no_level` |

It is a report: an unwinnable level is flagged, never refused, unless the caller asks for a guarantee
(`requireLevelWinnable` throws unless the report says `winnable`; `agon create --require-winnable`). It holds no rule: `winnability.js` steps core's own
turn (`createActorTurn`) on a detached copy of the level, so it neither ticks a live game nor changes its input.
It covers one delver with walls, hazards, blockers and resources. `not_winnable` speaks for waiting, stepping,
sprinting in a line, casting at an actor in reach, equipping at any level held, unequipping and taking; the actions it leaves out are
listed in the module's header. The bound counts core turns, never time;
a delver that can chip at many barriers reaches it soonest (on one generated level 60,000 core turns did not settle
what 741 did once its attack was taken away).

While a field wears a barrier down (#991) every turn is a new state, so a search there runs out sooner. One that does is
asked again about a kinder level (`kinderLevel`, #1066) where no barrier changes: one that would outlast the horizon
stands, and any other may be walked through but still shelters what is behind it. No way out there means none in the real
level, so the answer is `not_winnable`. A way out there proves nothing, and neither does a level where a barrier's fall
could help in some other way (the conditions are listed on the function): the real level is then searched for three
times as many turns before the answer is `deferred`. Z3 was measured against the search and
the verdict is in `docs/design/winnability-solver-ledger.md`. Pinned by
`tests/personas/configurator/configurator-winnable.test.mjs`.

### Actor references (#1187)

`actor-refs.js` owns which names a spec may use for an actor. `resolveActorRefs` turns a spec's own id
(`guard`) into the built id (`guard-1`) in every field that names an actor, as the specs are read, and
refuses an id that stands for several actors. `requireKnownStrategyTargets` refuses a built level whose
strategies name nobody; a level loaded for play is not checked (the goal stalls).

### Seats in a run with no player (#1199)

`autoplay.js`: `autoplaySeats` gives each `user_controlled` actor the motivations to play itself, and
`idleSeats` names those that only waited in a run. The Allocator prices what autoplay adds.

### Relational placement constraints (#301, 2026-10-18)

`placement-constraints.js` owns the shape, the `--place` grammar (`parsePlacementConstraint`,
`normalizePlacementConstraints`, both on the controller) and the check of a finished placement.
A constraint names a subject (`hazard|resource|delver|warden:<id|n|*>`) and any of: `near=<target>:<d>`,
`far=<target>:<d>`, `count=<n>` (with `near`: at least n of the subjects), `onRoute`/`offRoute`, and
`spread`/`clump`. Targets are `spawn`, `exit` (their approach floors), `room:<id>` (nearest cell), or
one placed thing. Distances are Chebyshev. `onRoute` is a cell every spawn-to-exit route passes
(an articulation point between the approaches, computed once).

`orchestrateBuild` passes `configurator.inputs.placement` to `prepareObjectPlacement` as `placement`.
A constraint whose other side is already in place narrows the subject's candidate cells; one
relating two things still to be placed is linear on their coordinates (each object's X and Y are
linear in its own cell variables), and `far`, a count against an unplaced target and `spread` use
a binary per alternative with a big-M row. `spread` (maximise the closest pair) and `clump`
(minimise the farthest pair) come before the default cell-order objectives. An object a `count`,
`spread` or `clump` constraint names keeps every candidate cell (the #331 trim does not apply to it), and so does
one named by any relation when `first-seating.js` finds no answer; a large level is then slow to solve, or refused at the solver's limit.

A delver or warden a constraint names is placed by this search: its cell comes back in
`actorPositions`, and `placeActors({ pinnedPositions })` keeps it while seating the rest as usual.
Every result carries `placementReport` (one row per constraint: `held`, plus `matched`,
`closestPair` or `farthestPair`), and the hosted decision record repeats it. A constraint that cannot
hold is `unsat` with reason `placement_constraint` and the constraint named in `detail`; a bad
reference is `error`/`placement_constraint_invalid`. The reading-order fallback cannot honour these,
so without a solver a constrained placement is refused (`placement_constraints_need_solver`), never
placed as if unconstrained.

### Placement tactics (#396, tracker #395)
The plan's `directives.tactics` (`ambush`, `retinue`, ...) are the Director's; the Configurator
compiles each it knows into #301 placement constraints over the level's own wardens and resources
(`compileTactics` in `tactic-report.js`, run by the build just before object placement), so the
placement search seats them. Every tactic gets a report row, which the build returns as
`tacticReport` and `agon create` appends to its `placementReport`; one not compiled yet is
`{ tactic, params?, applied: false, note }`, so an asked-for tactic is never silently dropped.
Its creatures keep off the ring round every pickup, where they would leave its cage open; `noteOnRings` says on the
row who could not: `too little room to keep <ids> off the ring round <pickup>` (#1186).
What the tactics add together must fit the level (#1041, `tactic-fit.js`): while the placement could not give
every thing and every actor a tile (`levelSeats`, which counts by the rules of `placeActors`), the tactic adding the most gives one up, and its row says
`the level has tiles for k of n minions` (or `hazards`). When giving things up does not help, nothing is, and the
placement refuses the level.
`validateTactics(tactics, { wardens, resources })` (#402) checks a plan the Configurator didn't author (the
model's, under `--tactic llm`) before the build: params through the same readers the compile uses, and the
wardens and resources it claims against the level's; it returns the reasons, `[]` when valid.

`ambush` (#398): `guards=<n>` (default 2) of the wardens and `resources=<n>` (default 1) of the
resources no `--place` constraint names, in id order, go to one room: `room=<id>`, else one picked
from the build seed among the rooms other than the entry and exit rooms. Each guard is constrained
into the room and `outOfSight` of its doorways; with `visible=true`, into the room and within 2 of
the first resource instead. `outOfSight=room:<id>` is a #301 relation: a cell none of that room's
doorways (walkable cells just outside it) can see, by core's own line of sight
(`computeVisibleCells` with an unbounded radius, in `doorway-sight.js`), so hiding never depends on
light, dark or any affinity. A room that cannot hide every guard hides as many as fit, seats the rest
in the open and says so in its row (`hidden`, `note`); the level is not refused. Guards are the
level's ordinary wardens, priced as such.
`baitsOf(report)` records which loot each guard was seated to guard; the build writes it to
`InitialState.baits` (`{ guardId: [resourceId] }`), so the Actor's guards leave it alone (#1097).

`retinue` (#400, `retinue.js`): `leader=<warden id>` (else the first free warden) gets `size=<n>`
(default 3) new minion wardens, each constrained within 2 of it. Roles fill in order and repeat,
each loadout derived from core's `AFFINITY_TABLE`, never picked per kind: *shield* emits the leader's
kind; *support* pushes the restoring kind whose primary vital is the leader's defeat vital; *striker*
takes the leader's kind in the first harmful expression it lacks (pull and draw steal for every kind,
push and emit harm only for a damaging kind). A leader with no affinity gets supports only. Minions
carry the leader's motivations and the actor viability floor, less its health and durability regen
(#1173: the weakest enemies do not heal; a delver's minions keep it), so they are priced like any warden;
`fitRetinues` drops minions from the end until the Allocator's `wardenShareApproved` holds for the
receipt, and the row says `the warden share affords k of n minions`. `roles=shield+support` names
the roles in order instead of `size` (a role the leader cannot fill is left out, with a note). A
named `leader` may be a delver (the player's own minions, set on the character sheet): its minions
are delvers that escort it and take its orders (`escorting` + `friendly` + `goal_oriented`, an
`escort` on the leader at distance 1, since bare sight is one tile; without `goal_oriented`, Actor
reports mid-game orders as `ignored`). Its striker thinks with `strategy_focused` instead and starts with the Actor's
`guard-the-leader` strategy (#1117), so it strikes a hostile within two tiles; an order still replaces that. They come
with the same loadouts, floor and slot, and `fitRetinues` checks the Allocator's
`delverShareApproved` too. `composeRetinue` is published so the character sheet prices exactly the
minions the build adds. When InitialState carries `escorts`, the Configurator also stamps
`escortOf` onto those actors so core refuses exit dwell while the leader is still alive (AK-6).

**Minion bonds (#408).** `buildInitialStateArtifact` binds each minion to one leader, who pays its mana
upkeep every turn: from `leader` on the actor (`agon create ...;leader=<id>`), a `leaders` map, or by
default an escort's ally (`escortOf`). A retinue's minions carry `leader` too. The bonds ride beside the
roster as `InitialState.leaders` (`{ <minion id>: <leader id> }`) and as `minionOf` on each minion's
record, which is what core reads. A leader that is not another actor in the level, or bonds that loop,
are refused by name.

**Temperaments (#675).** `buildInitialStateArtifact` keeps each actor's temperament beside the roster as
`InitialState.temperaments` (`{ <actor id>: <n> }`): from `temperament` on the actor
(`agon create ...;temperament=<n>`) or a `temperaments` map. Only the Actor reads it, so it is never on a
core record; 0 is the default and is left out. A value that is not a whole number 0 or more, or one for
an actor not in the level, is refused.

`minefield` (#418, `minefield.js`): a room the spawn-to-exit route passes through (`room=<id>`, else
one picked from the seed, inner rooms first, with at least two doorways) gets `hazards=<n>`
(default 4) new emit hazards of range `range=<n>` (default 1). The safe line runs from the doorway
the route enters by to the one it leaves by, along the room's edge: the long way round first, so
the short way through is left for the minefield, then the short way, then the short route itself,
whichever seats everything first. No divider, cage or sealing hazard is built on it (`minefieldOpenCells`,
#1027); an actor may still stand there, and a hazard authored
with coordinates keeps them. Each hazard is seated on a chosen cell (a `cells` near-target,
#301's internal form) at least the *clearance* from every line cell: the Chebyshev distance at which
core's `computeAffinityFalloff` reaches zero, so the line carries no field for any kind. The seats
cluster around the cell nearest the short route and never touch (#370), so neighbouring fields
overlap. Kinds come from the affinity table's damaging rows by the seed, skipping any opposite of
one already drawn; `kinds=a+b` names them instead. One free resource is seated in the cluster as
the reward. Hazards carry the actor viability floor and mana regen equal to their upkeep
(`computeInternalManaUpkeep`), so the field stays lit. The Director names the hazard share as a
pool the tactic spends from (`tacticBudgetPools`); `fitTacticHazards` drops hazards from the end until
the Allocator's `hazardShareApproved` holds, and the row says `the hazard share affords k of n hazards`.

`shrine` (#486, `shrine.js`): helping hazards are a placement role, not a new actor type. A room the
spawn-to-exit route does not pass through (`room=<id>`, else one picked from the seed; a route room
other than the entry and exit when there is no detour) gets `count=<n>` (default 1) emit hazards of
range `range=<n>` (default 1) whose kind restores a vital: drawn from the affinity table's restoring
rows by the seed, or named with `kinds=a+b` (restoring kinds only). They sit nearest the room's centre
and touch no other hazard (#370), on `cells` near-targets like a minefield's. They are the same field
hazards as a minefield's (`composeFieldHazard`: viability floor, mana regen covering upkeep). The row
lists `shrines: [{ id, kind, restores, name }]`; `name` is `healing well` when the table's
`primaryVital` is health, else `shrine`. The hazard share prices them, and `fitTacticHazards` drops
shrines and minefield hazards alike from the end of the last such tactic.

`boss_room` (#983, `boss-room.js`, geometry in `boss-room-shape.js`) shapes the level, so it is
handled before the carve. The build generates the plain level, `planBossRoom` picks the room on it (so a role means what
it means elsewhere; unnamed, a middle room with space to grow), and the same seed is generated again with
`{ focal: { roomId, entryRoomId, exitRoomId, size, bypass } }`: `growRoom` makes that room larger than every other
before corridors exist, and the entry and exit rooms stay put. `fitBossRoom` lowers `size` until the Allocator's
`roomsShareApproved` holds. Under a floor budget, rooms share the floor by area instead of evenly. `bypass=true` carves the
cheapest way from spawn to exit that stays out of the room and a tile off it; `bossRoomBypassCells` keeps dividers, cages
and route-sealing hazards off that way. `compileTactics` handles the boss room before the other tactics: it claims the
dearest free warden (`tokenCosts`, the Allocator's) and the others pick other rooms. Minions are `composeRetinue`'s and
hazards `composeFieldHazard`'s, so `fitRetinues` and `fitTacticHazards` shrink them too. `finishBossRoom` sets the row's
`avoidable` once every barrier stands. With no `boss_room` in the plan, `focal` is null and none of this runs.

`maze` (#985, `maze.js`, geometry in `maze-shape.js`) adds halls to the carved level. `planMaze` reads `{ loops, deadEnds }`
and the level is generated with `{ maze }`, after any boss room; `composeMaze` draws from its own seed stream, so the
level underneath is the one the seed always gave. Each loop takes the first room on the route that every way to the exit must pass and
digs a hall between rooms on either side of it; when none is left, it links the two rooms whose walk is longest for the
gap between them. A hall enters only the two rooms it joins. `fitMaze` drops dead ends, then loops, until `roomsShareApproved`
holds; a floor budget leaves nothing to add. `mazeOpenCells` keeps dividers, cages and route-sealing hazards off a way
around each avoidable room, and `finishMaze` lists `avoidable` and `mustPass` once every barrier stands. With no `maze` in
the plan none of this runs.

**Rooms by role, tactics by kind (`tactic-params.js`).** Every `room=` and every `--place` `room:<id>` takes an id or a
role (#949): `entry`, `exit`, `between`, the middle room of those the spawn-to-exit route crosses (a level with none
is refused), or `centre` (#983), the room nearest the middle of the level. `kind=<affinity>` (#956) holds a tactic to one kind: a minefield's or shrine's hazards (`kinds=` still names
several), every minion of a retinue (support only when that kind restores the leader's defeat vital; the leader is never
changed), or the wardens an ambush picks. `themedTacticAdditions(kind)` composes what each tactic adds at its default
size, for the recipe catalogue to have the Allocator price.

`torch` (#906, `torch.js`): cheap light fixtures, `wall=<n>` (2) on a room's edge cells and `standing=<n>` (1) on its
interior cells, `range=<n>` (1), `burn=<turns>` (2), `sustain=1` (regen = upkeep, stays lit; #917), `room=` (else seeded). A torch is a light emit hazard with a small mana pool and regen below
its own upkeep, so it lights for a couple of turns, goes dark, and refills (#412). Hazards are never raised to the actor
viability floor, so no exemption is needed; the Allocator prices it through the hazard path at far less than a
`composeFieldHazard` hazard. `fitTacticHazards` drops torches the hazard share cannot afford. Not in the Director's auto plan.

A torch, shrine or minefield asks the placement search for one exact cell each, so it never picks one the
search will find taken: the spawn and exit approaches, what is already in the layout, and whatever was
authored with a position (`heldPlacementCells`, `object-placement.js`, #1002). A room that cannot seat them all seats what fits
and its `placementReport` row says so.

### Configuration recipes (#713, tracker #726)

`recipes.js` reads `recipes/configuration-recipes.json`, the one catalogue of named actor
configurations (`shadowblade`, `tank`, `lantern-bearer`, ...; 20 at launch). A recipe is data: vitals
with regen, and up to three affinities with range and intensity in importance order, plus a
description, its weaknesses and the strategy recipes it pairs with. It has no price of its own: the
Allocator quotes its expansion like any typed spec. `expandConfigurationRecipe({ name, role, kind })`
returns the fields a delver or warden spec carries, with every affinity equipped; a role with fewer
slots keeps the first ones and lists the rest as `dropped`. A `{K}` recipe (`spellward`) takes the
author's kind. `watcher` (#564) names a table column instead (`kindColumn: "reveals"`): its kind is any
kind with that column, the table's first by default, so the data names no affinity and a new revealing
kind is picked up without editing it. The catalogue is validated when it loads (names, kinds, the viability floor, an
intensity cap of 3, and every push or pull affordable from a full pool, #732), and only `recipes.js` may read the JSON (`tests/architecture/single-origin.test.js`).
Exposed on the controller as `configurationRecipe`, `configurationRecipeNames`,
`describeConfigurationRecipes` and `expandConfigurationRecipe`.

A strategy recipe (#719) is the Actor's; what the Configurator owns is the motivations it needs.
`composeStrategyRecipeMotivations({ role, index, raw, recipe })` adds the recipe's posture, mobility
and cognition to the spec's motivations, one per family: an explicit kind in one of those families
must fit or the spec is refused naming both, and a role default that does not fit is replaced.

## Drift guardrails
- Canonical source: `controller.js` + `state-machine.js`. The 1-line `.mts` re-export shims were deleted 2026-08-01; consumers import `persona.js` (the controller barrel), not the state machine.
- Keep README, contracts, fixtures, and any state-diagram metadata in sync when states/events/subscriptions change.
- Table-driven persona tests (phase/transition fixtures) are the safety net.
- Entry points are `.js`. There is no `.mts` twin (no `ts-node/esm` required).


## Unified actor normalization

`normalizeActorDefinition(input)` is a pure authoring method on the public
Configurator controller. It accepts one of the five `category` presets plus
stable `id`, `position`, explicit `vitals`, and mechanical overrides. It returns
`{ actor, presentation: { category } }`. Labels are excluded from actor state.
Alignment, defeat vital, capabilities and affinity slots default from the
preset; explicit properties override them. Slots (how many affinities an actor
can equip at once) are delver 3, warden 2, hazard/resource/barrier 1; one slot
is core's default, so a one-slot record carries no `affinitySlots` field. An
authored `equippedAffinityKeys` is kept and checked by core, and so is an
authored `equippedAffinityStacks` (a slot run below the stacks it holds). Vital quantities and prices are never invented here.
All motivations and owned affinity/expression pairs are preserved. Core-owned
validators enforce common vital/inventory/holding shapes. Explicit null values
are rejected where the property requires a value; only omitted values default.

Every artifact builder uses this seam.

`resolveActorTurnCosts({ rules?, movementStamina })` assembles the unified turn
window's vital costs. It reads all five authored mana tiers for all forty pairs,
including equipment acquired later. Omitted rules use the existing default rules;
invalid supplied rules fail. Movement stamina costs are explicit nonnegative safe
integers keyed by actor ID. Returned tables are detached. This does not price
Allocator tokens. `assembleMovementStamina({ actors, movementStamina? })` builds
that ID map from the placed roster: explicit entries win, then nonnegative
`capabilities.movementCost`, then the Configurator cardinal default for mobile
actors (category preset, `canMove`, or unmigrated `type: delver|warden`). Immobile
actors are omitted. Glue must call this helper rather than inventing costs.

`normalizeActorRoster({ actors, dimensions, terrain })` assembles normalized
`{ actors, presentation }` for artifact assembly. Entries use the single-actor
preset definition above. Core validates the whole roster against terrain and
capabilities, rejects duplicate IDs and blocking overlaps, and resolves initial
zero-vital defeat before occupancy. Results are detached and sorted by ordinal
actor ID; labels remain in the separate presentation map. No placement or defeat
rule is duplicated in Configurator. buildInitialStateArtifact uses this collection
method; its legacy authoring callers still require migration.


Production artifact assembly (unified cutover): `buildSimConfigArtifact` requires
`layout: {width,height,terrain}` and a valid `movementStamina` map; optional
`affinityRules` supply authored tuning. Production create assembles that map
through `assembleMovementStamina` from the placed roster when CLI input omits it. It emits `actionCosts` and normalized grid
data. Entity lists, numeric kinds and ASCII tiles are no longer accepted there.
`budgetScaffold` stays a levelGen/pricing flag on the working layout for
Allocator spend; locked SimConfig layout data drops it and still rejects other
extras. `buildInitialStateArtifact` requires `actors` as preset definitions, `dimensions`,
`terrain`, `meta` and `simConfigRef`. Optional `tokenCosts` (the Allocator's `elementTokenCosts`) sets
`presentation[id].tokenCost` (#976); `withTokenCosts({ initialState, tokenCosts })` replaces them all when a
level is priced again. Optional `minionRoles` (`minionRolesOf(tacticReport)`) sets `presentation[id].minionRole` on
actors bound to a leader (#977). It emits one actor list and presentation map, and, when an
authored actor carries a `strategy` (or `strategies` is passed by id), `strategies` keyed by actor id,
each checked by the Actor's `normalizeActorStrategy`. The strategy rides on the authored card
(`ACTOR_STRATEGY_FIELD`, copied through the Director like the equipment fields) but never onto the
actor record, whose fields are core's.
The resolved-effects/traits merge has been removed. Envelope versions stay fixed
by the approved clean-break decision. Current legacy producers fail until migrated.

Generated layouts now contain a row-major `terrain` array (`floor`, `wall`,
`spawn`, `exit`). Numeric kinds, glyph tile rows, legends and duplicate marker
coordinates are removed from the generated artifact data. Rendering hints remain
presentation metadata. Actor placement reads walkable cells and marker positions
from this terrain while retaining the existing strategic room placement policy.
Object placement and feasibility also read canonical terrain; previews project
that terrain to glyphs only at the rendering boundary. Generated hazard/resource
planning entries still await the common actor authoring migration. No historical layout reader is provided.
Room-affinity composition also derives reserved spawn/exit positions from canonical
terrain, preserving those cells when choosing emitter locations.

`mapResources` now authors resource presets through `normalizeActorDefinition`.
Requests require a stable ID and common vital records; rewards are explicit
`holdings` and owned affinity pairs. Capability/alignment/equipment overrides are
preserved. An omitted position stays omitted until placement. CLI V3
`permanenceMode` plus grant `vitals` becomes one unclaimed vital holding; source
durability uses the Configurator default rather than synthesizing loot from the
source pool. Slot-unlock loot is gone (Darren, 2026-10-30; removed in #577): `slotGrant` is an unknown
key and a `slot` holding is not a holding kind, since an actor equips at most three affinities and
carries the rest. Version-specific `tier`/`stat` shapes are still rejected.
`mapHazards` uses the same mechanical boundary: authored regen vitals keep their
quantities and drop the authoring `kind` field; one-time `{amount}` becomes
`{current:amount, max:amount, regen:0}`. Incomplete records are skipped so
computed expression defaults remain. CLI string `affinity` plus `expression` or
`affinityStacks[0]` is accepted; extra authoring fields are not spread into the
mechanical record.

## Harness session (#931)

`buildHarnessVerdict` (#931): the judgement of a harness change, read from the authoring outcome (`valid`, the engine's errors, the Allocator's numbers) with `ask` questions for an ambiguous or over-budget request; stamped `configurator`. Pure. Published on the controller; called by `runner/harness-session.js`.

`judgeOrder`, `judgeLoreBeat`, `seenSubjects`, `DEFAULT_LORE_FAIRNESS` (#934, `harness-live.js`): an `order` change judged (the seat's own actor, alive, and a strategy the Actor accepts, given as `strategyError`) and a `lore` beat judged (director level, a passage the session holds, told once, about a role or affinity `seenSubjects` reads from the director's own view, at most `maxBeats` and `minTicksBetween` apart). Both are free; the verdict is built with `buildInjectionVerdict`. Pure; called by `runner/harness-session.js`.

`judgeInjection`, `extractInjectedElement`, `buildInjectionVerdict` (#933): an `inject` change judged against the live level. The draft build must have made exactly one actor of the asked role; it must arrive on an open floor cell nobody holds, out of the party's sight unless marked `revealOk`, beyond its own reach of the party (never lethal on arrival), no sooner than `minTicksBetween` after the last injection, and within `maxLive` injected elements alive at once (`DEFAULT_INJECTION_FAIRNESS`); only an element the session added can be removed. Passed checks are named in the verdict's `fairness`. Pure; called by `runner/harness-session.js`.

### Level build from recipes (#1242)

The Configurator owns the recipe lookup (`recipe-lookup.js`: ids `<kind>:<name>`, encounter recipes, delver fit profile), the deterministic assembly of one `agon create` request and its backoff order (`level-build-assembly.js`), and the challenge check (`challenge-check.js`: `winnable`, `not_winnable`, `bounded`, `deferred`). All are stateless and published through `controller.js`.
