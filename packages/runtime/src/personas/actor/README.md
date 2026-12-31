# Actor Persona

## Unified rewrite status — September 14

The active implementation reads one actor registry: alignment governs hostility,
capabilities govern movement/exit/casting, and terminal actors stop deciding.
Movement actions contain `params.target`; focused casts contain `params.targetId`, and casts at a tile (#413) contain `params.target`.
A cast at another actor travels the same line a tile cast does and hits the first wall or living actor it meets (#538), so an ally in between takes it.
Only active push/pull equipment supplies focused casting and its range. Cast
ranking reads shared actor mana. Ordinary walls and floors remain terrain.
When every route to the exit is held or sealed (wardens in a corridor, barriers
across it), the exit walk goes to the open cell nearest the exit, facing whoever or
whatever holds the way, and waits there (#1113). A diagonal step between two actors is a way,
used when there is no other (#1147). A threat it can reach from there is fought by
the usual rules. When it is barriers that shut every route, and someone moving on would not
open one, it breaks the barrier beside it on the way (#1116): it draws a weapon from its
pack if none is equipped, sets the range, and passes over a cast that took nothing (#830). It
spares a barrier of its own side (the same alignment; a raised barrier has its raiser's), and waits while someone who can move holds another way.

An attacker remembers where it last saw a hostile (#516), per actor in the view's
`contacts` (`{ targetId, position, tick, from }`, `from` being where it stood). Levels are
unlit, so a push or pull of two or more tiles takes the target out of sight; when its own
cast did that, the sighting moves to where that cast sends what it hits (#1102: the slot's
intensity times its kind's displacement along the line, stopping at walls; terrain and its own
slot only). The attacker then walks to the sighting and looks again. It forgets once that tile is back in sight with no one
there, once it sees that actor defeated or gone, or when a new sighting replaces
it. A sighting is never cast at, and a defender still holds. Moves are proposed
only when the actor can pay core's stamina price for them (diagonal, sprint and
soak included); a turn whose every move is too dear waits.

Runtime observations now project independent movement and sight grids, active
fields, and live actor records from core. Observing applies no field effects.
The Actor suite passes including production movement and the Actor ablation.

Each motivation contributes proposals without vetoing other motivations;
`canMove: false` filters movement across the union. Solver objective rows evaluate
every authored motivation and retain the greatest complete nine-member tuple
for each candidate, preserving the features that produced it.

Deterministic execution ranks the deduplicated proposals with that same objective,
emits one winning action per actor, and reports its intention from the winning row. A cast's
intention names whom the attack is aimed at (`targetId`), which the Moderator's first-strike rule reads (#1129).
Equal evaluations retain input order. Solver candidate expansion remains specific
to the solver request path.

Field scoring now consumes unified projected cells through core's receiver forecast.
It uses the active pair, common vital routing, actual vital capacity, and terminal
defeat. The forecast is local to this receiver, which is all the tick reads too (#347),
and doubles for an opposite slot or a breach as the tick does (#990). Observations retain
pre-cancellation contributions for visible cells, including unseen emitters.
Field-driven equip candidates replace the actor's contribution and reuse core's
opposition projection. Equipment comparison uses focused-cast readiness, then field
safety and benefit, in existing tuple order. Readiness uses the ordinary nearest
hostile proposal and motivation intent classifier. Only strict improvement over
the current pair creates a candidate; ties retain equipment. An equip that readies an attack on
a hostile already in its reach (a weapon from the pack, or a range set to the target) ranks as
closing on that hostile, so a fighter that is also walking to the exit draws its weapon (#1114);
any other equip competes as a stationary action. Core consumes the turn when it is accepted.
Taking candidates enumerate unclaimed holdings on the sources core lets this receiver claim
(`actorHoldingsOpen` + `actorHoldingsClaimableBy`: an enemy corpse, or an intact one that
cannot move, #435 / AK-7 — same-side corpses stay sealed) in the same
or an adjacent cell for living actors with `canTake`. They use the stationary
intent class and existing tuple, except loot worth a stop (#1115, below), which ranks as closing on a hostile does. Source and holding IDs determine stable ordering;
solver candidate IDs distinguish separate holdings. Core owns atomic claims,
one-stack affinity rewards and authored vital grants. Newly acquired pairs remain
unequipped. Defeated/exited sources are excluded from combat targeting, and solver
observations retain lifecycle and holding claims.
Focused readiness includes range, casting capability, combat motivation and live
hostility. It preserves existing cast evaluation; it is not a new damage-efficiency
or mana-cost optimizer. Core still decides cast affordability and effect outcomes.
The subtype, role, and independent-grant descriptions below are historical
material awaiting replacement as those paths are removed; they are superseded by
the approved unified-actor Prompt.md and this status for the changed paths.

Actors are the foundational building blocks of the simulation.

An **actor** represents any entity that exists in the world. One concept, with clear subtypes:

- **Static actors** (walls, floors, tiles, barriers): durability only, no other vitals, typically `canMove=false`. These build rooms/layout and can optionally gain duration/mobility if you want dynamic restructuring.
- **Dynamic actors** (dungeon-controlled interactors): anything the dungeon spawns that can act—monsters and hazards.
  - Monsters: may have all vitals, one or more affinities, and multiple motivations (including movement).
  - Hazards: durability + mana; may have motivations like `attacking`/`defending` but no movement motivations; `canMove=false`.
- **Player-controlled dynamic actors**: directly controlled, one tick at a time. The runner routes a command to one actor with `runtime.step({ actorCommands: { [actorId]: command } })`; every other actor decides normally in the same tick. See *Commanded actors* below.

This document focuses on the **Actor persona** as a decision-making and behavior construct. Detailed simulation rules and physics are documented separately in the `core-ts` README.

---

## At a Glance

| Area | Actor responsibility |
| --- | --- |
| Owns | Intent selection and action proposals for actors |
| Does not own | Rule legality, state mutation, IO, or artifact persistence |
| Primary inputs | Observations, motivations, candidate actions, runtime-decision context |
| Primary outputs | Proposed actions and runtime-decision request artifacts |
| Boundary | `core-ts` remains authoritative for accepted/rejected outcomes |

## Ownership status (A1–A5)

Ownership is not "the call goes through the controller". The charter defines it as **A1–A5**
(`docs/architecture-charter.md` → *Ownership — what "belongs to a persona" means*), and **a chartered
behavior with no G1 test is not owned**. The rows below mirror
`tests/architecture/persona-authority-registry.js`, which is the single origin for that status;
`tests/architecture/persona-readme-authority.test.js` fails if this table and the registry disagree.

<!-- A1-A5-STATUS:actor -->

| Behavior | Criteria | Status | Proof |
|---|---|---|---|
| `actor/serializable-decision` — the decision is a pure function of serialized state | A4 | ✅ owned (CR.6) | `tests/architecture/persona-authority.test.js` |
| `actor/no-budget-policy` — the Actor proposes; budget admissibility is not its call | A1 | ✅ owned (CR.6) | `tests/architecture/persona-authority.test.js` |
| `actor/motivation-to-proposal` — turning motivations and an observation into proposed actions | A2 | ✅ owned (P5.4) | `tests/personas/actor/actor-proposes-or-nothing-does.test.js` |
| `actor/runtime-decisioning` — solver/LLM-routed proposals: posing and resolving a runtime-decision problem | A2 | ✅ owned (THE NINE, 2026-08-18) | `tests/architecture/actor-runtime-decisioning-authority.test.js` |

<!-- /A1-A5-STATUS -->

⚠️ **The third row is the one the persona exists for, and it was the last to get a proof.** The
other two cover what the Actor must *not* do — hold state outside `view()`, decide budget
admissibility. Neither asks whether production could produce an action stream without it, and the
movement and filter tests below cannot: they drive the persona and check its output, which
demonstrates the function works.

P5.4 answered it with an **ablation**: two runs of the same fixture through the same registry,
differing only in whether the Actor proposes anything. The control emits three `move` actions across
three ticks; the neutered run emits **none**, so nothing else in the tick makes up the difference.
Both runs use the same registry shape on purpose — a caller-supplied persona registry replaces the
defaults, so building one from defaults and one by hand would have varied two things at once.

## Persona Scope

The Actor persona is responsible for **deciding what to do**, not for enforcing what happens.

At a high level, the Actor persona:
- Consumes observations produced by the simulation.
- Determines intent and selects actions.
- Submits chosen actions to the simulation runner.

The simulation core (`core-ts`) remains the sole authority on legality, state transitions, and outcomes.

---

## Motivations

Dynamic actors express behavior through **stackable motivations** organised into three canonical families. Motivations within the same family are mutually exclusive; motivations from different families compose freely (e.g. `random + attacking + reflexive`). Boss status is a tier/cost outcome, not a motivation.

### Motivation Families

| Family | Kinds | Purpose |
|---|---|---|
| **Mobility** | `random`, `stationary`, `exploring`, `patrolling`, `escorting` | How the actor moves |
| **Posture** | `attacking`, `defending`, `stealthy`, `friendly` | How the actor engages |
| **Cognition** | `reflexive`, `goal_oriented`, `strategy_focused` | How the actor thinks |

`escorting` (#251) keeps near one ally: the one named in `initialState.escorts`, else the playable delver (the first `user_controlled` actor). It runs the `follow` goal on that ally whatever the actor's thinking, before motivations are asked: further than its distance (default 2 tiles, `ESCORT_DEFAULT_DISTANCE`) it steps toward the ally; within it, it holds, and any other motivation's moves are kept within reach. The exception is an ally whose way its escorts shut (#1107): when the ally has not moved since the last turn, and a free cell just beyond reach, or nearer, would open to it without the actors the escort sees, the escort steps to the free cell furthest from it, never closer. It stays there until the ally moves, still fighting. If that step lost sight of the ally, it goes back to look after 8 turns, once for each place the ally stands. Out of sight it walks to where it last saw the ally, then goes on the way the ally was heading for up to 8 turns (#1108): to the nearest cell that way it cannot see, such as the one behind a doorway, or through the nearest opening where that way ends. After that it holds, looking again, rather than wandering off on its other motivations; with no ally, or the ally gone, the turn goes to its other motivations. Its affinities play no part. Bare sight in an unlit level is one tile, so an escort keeps sight of an ally further off only where the ally stands in light.

**A patrol's circuit (#1105).** `patrolling` walks its room's edge clockwise. Barriers and other actors stand on that edge, so the way to the next free cell can leave it. The Actor keeps, per actor, the edge cell it is heading for (`context.patrols`, plain data) until it arrives or the cell is taken, then takes the next free one clockwise that it can reach without leaving the room. When an actor that can move holds the shorter way, it waits or goes the long way round on a seeded coin (salt 1105), as an explorer does (#645). An edge cell it cannot reach is skipped; with none, or outside any room, it waits.

**Yielding in a crowd (#457).** The Actor keeps, per actor, where it last proposed a move from (`context.moves`). If the actor still stands there next turn, core refused the move (another actor took the cell first); on a seeded coin (`deterministicRandom`, salt 457) it waits this turn instead of trying again, so a crowd sorts itself out and two actors yielding to each other don't fall in step. It is the chosen move that yields, wherever it stood among the candidates (#1000); when a solver chooses, only a move listed first does. A commanded actor never yields.

**A held way (#645).** An `exploring` actor sees only what is adjacent, so a warden patrolling a one-wide gateway is in sight from one cell and out of sight from the next; re-planning every turn with no memory, it used to step back along the longer detour, lose sight, and walk back in: a two-cycle that never arrived. When another actor that can move holds the next cell of the shortest route, the only route round it is longer, and the step it would take does not close on the exit, it waits or takes the detour on a seeded coin (`deterministicRandom`, salt 645). Stateless, so the context stays serializable; the same for a seed and tick; a detour that closes on the exit, a way round that loses nothing, and actors that cannot move (barrier furniture) are unchanged.

**`ai_controlled` (2026-11-02).** The same `control` family as `user_controlled`, for any actor including hazards: an AI, not a player, holds the controls. It proposes nothing of its own, follows strategies in full, and is seated, commanded and ordered through the play session's legal list (`agon_play_*`); a level lists such actors under `view().aiControlled`, apart from the player's party and its shared sight. One actor has one controller, so it refuses both kinds together. The Allocator prices it as the playable premium (dearest autonomous stack + 1).

**Nothing to do (#522).** An actor with a motivation of its own (anything but `user_controlled` or `ai_controlled`) that finds nothing it can do, boxed into a dead end for instance, proposes `wait` rather than nothing, so its turn and the telemetry say it waited. Objects and the player's actor still propose nothing. On the solver route every wait is the candidate `wait_here`.

**What a solver chooses between (#1125).** The Actor's own proposals, every neighbouring step and a wait. It is offered only the Actor's own proposals, and a wait, when no way to the exit is open, on the exit itself, while it retreats (#1119), and on a turn a goal gave actions (#1142): a step aside ranks above waiting, so the character paced in front of a held exit for ever. A live LLM is offered the same list.

**Whom an attacker goes for (#830).** On the motivation path (`attacking`, `defending`) and for a strategy's goals (#1093), as in tactics (#731), a hostile is a threat: never a barrier or a resource with no affinity, which carry the dungeon's alignment and are often all an actor in an unlit level sees; nor a pickup the actor can take from (#1158), unless a field it keeps lit harms. Seven rules follow:

- **Structures are struck only in the way.** When structures shut every route to the threat (or to where it was last seen), an attacker casts at the first one on the route, and walks up to it first if it is out of reach. A structure it can walk over (a chest) or through (a barrier it raised) is not in the way.
- **No step into a hostile's cell.** Core refuses it, so the actor waits beside a hostile that holds the way. A step up behind an ally is still proposed, since the ally may have moved on by then.
- **Range is set to the target.** When it cannot cast at the level a slot runs at, the actor re-equips its first harmful push or pull at the target's distance, keeping its intensity: range multiplies the price and adds nothing to the hit. It waits instead when the next turn's mana pays for the cast anyway, and sets a longer range only when that mana pays for it.
- **An emit or draw is kept on its target** (#1103). Beside its target with nothing to cast, an attacker with a lit emit or draw that attacks waits where that field reaches, or takes the one step from which it does, instead of walking on.
- **Without an attack there is no fight** (#1141). An attacker closes on a hostile, or adopts its defeat as a goal, only when it holds an attack it could ever pay for, waiting for mana included: an equipped push or pull as it runs, a packed one as it would be drawn, or an equipped emit or draw that attacks. Otherwise its other motivations and the way out get the turn. With runtime decisioning on, the solver may still choose the step towards the hostile (#1125).
- **A cast that took nothing is passed over** for eight turns (`SPENT_CAST_TURNS`), and the next nearest threat is attacked meanwhile; with none, its other motivations and the way out get the turn. This reads `took` in `payload.dealtCasts` (any vital lost, so a drain that has not spilled yet still counts as working) and is kept per actor in the view's `spentCasts` (`{ targetId: { "kind:expression": tick } }`).
- **A restoring pull waits for room** (#1100). The pull of growth, fortify or light fills its caster and takes nothing while that pool is full (#537), so the Actor does not cast it then, unless paying for the cast makes room: only light fills mana, so its pull is cast at full mana when the price is more than a turn gives back, and that first, empty cast is not learned as spent. An attacker with nothing else to throw does not chase; its other motivations and the way out get the turn.

**A fight that goes nowhere is given up (#1168).** An `attacking` actor that can leave the level keeps, for each target it has struck, the least health and durability it has seen it with (`low`) and how many of its casts have landed since without the target sinking below that (`casts`), in the view's `stalemates`. After six (`STALEMATE_CASTS`) the target is no longer fought, readied for or pursued, and the other threats, its other motivations and the way out get the turn. A cast that only drains another vital is not counted. It takes the fight up again when it sees the target weaker than ever, and it fights on while it has no step to take towards the exit. A cell a hit knocks it off on its way out counts as blocked for 20 turns (`KNOCKED_OFF_TURNS`), so it looks for a way round. An order or an authored strategy is followed to the end all the same.

**Nothing left to cast (#1180).** An `attacking` or `defending` actor struck by someone every one of its weapons takes nothing from does not stand there. Struck last turn, or beside them within eight turns of the last hit, it heads for the nearest cell further from every fighter it sees against it, up to three steps away (`WAY_OUT_STEPS`, enough to leave a corner), the one nearest an ally first. With no such cell it goes nearer to an ally in sight, and otherwise holds. No step goes nearer to its attackers. No step leads into worse field harm than where it stands.

- **What it replaces:** a wait, or a round of its room. A walk to the exit, the wait on it that lets the actor leave, a cast, a take, a heal, a retreat (#1119), a command and an order come first. An attacker that sees someone it can still hurt goes for them.
- **Who holds:** a `stationary` actor, one that cannot move, and one nobody has struck: a guard keeps its place beside someone who only stands there. One whose own lit field harms its attacker stays too.
- **Hits from out of sight:** a hit often shoves it out of sight of whoever cast it, so a cast from someone unseen counts as theirs once a hostile it cannot hurt is beside it. Hit again with no fighter in sight, round a corner say, it goes from where it last saw them.

It is kept per actor in the view's `heldBack` (`{ struck?, lastSeen?: { id, x, y }, targetId?, reason? }`): the turn it was last struck, where it last saw the one it cannot hurt and, while it neither casts nor does anything else but move or wait, whom it holds back from and why (`"casts_take_nothing"`). The play session shows `targetId` and `reason` as `holdsBack` on `view().actors`.

**Healing allies (#1117).** An actor with a motivation of its own and an equipped push of a restoring kind (growth, fortify, light) casts it at a hurt ally in reach, whichever motivations it has. An open attack comes first, as do commands, orders, a reflex and leaving a lethal field; walking and following wait.

- **Who:** an actor on its own side, with motivations, that can use all the push would give it, by core's receiver rules: one whose own slot of that kind cancels the push is passed over. The one with the smallest share of that vital left comes first, then the nearest. An ally's vitals are read for its own side only.
- **Range:** it sets the push to the ally's distance first, which takes a turn. A push shoves what it hits, but never past its own range (#482), so the ally stays where it stands, and the cast costs less mana. The turn after setting it, the healer casts if it reaches at all, so an ally stepping in and out is still healed.
- **Line:** it does not cast when any living actor, a trap included, is on the line between them, since that actor would take the heal.

**Loot on the way (#1115).** An actor that can leave by the exit stops for loot beside it before it walks on. The loot must be of use: an affinity, a raised maximum or regeneration, or a vital it lacks, and nothing that costs it a vital. No hostile that fights may be in reach (next to it, or as far as its own attack goes), and no field may be wounding it. Orders, retreating, healing an ally and an attack in reach come first. Each item costs a turn, and it never steps aside for one. An actor that cannot leave, such as a warden, takes loot only when it has nothing else to do.

**A guard leaves its bait (#1097).** An actor does not take from a resource that `InitialState.baits` lists for it: the loot an ambush seated it to guard. It takes from anything else as before, and other wardens may take that loot.

**Retreating (#1119).** An actor that fights (`attacking`, `defending`) and is near defeat, a quarter or less of its defeat vital, breaks off when a hostile with motivations of its own is in sight. Commands, orders and escorts come first, and an actor that holds its position stays.

- **One that can leave** takes its walk to the exit, unless that step closes on the hostile. Then it fights whoever is in sight, and tries the exit again when no one is. One step from the exit, or on it, it leaves whatever is about.
- **One that cannot** steps away from every such hostile it knows of. With no one in sight it rests until it has half of the vital back (`RETREAT_RECOVERED_SHARE`), then returns to its motivations. Without regeneration it does not retreat, and while a field harms it, it does not rest.
- **Cornered, a warden fights and does not pace.** Each step must gain distance and land on a cell it has not stood on in this retreat. With no such step it turns to fight, and does not fall back again before it has recovered. Struck by casts from out of sight with nowhere to go, it stops resting at the second and its motivations take over, which for an attacker means going after the caster.

What it remembers of the retreat is kept per actor in the view's `retreats` (`{ dangers, visited?, struck?, stands?, cornered? }`). With runtime decisioning on, the solver weighs every neighbouring step beside this one, so it may pick another (#1125).

**Sharing a source (#478).** The same memory keeps which holding a take claimed. If another actor holds it next turn, the take was refused, and the actor switches ends: it works through the sources and their holdings from the other end of id order, and stays there until refused again. Two takers beside one source, who often cannot see each other, then split its holdings from both ends instead of one being refused turn after turn. A taker never refused takes holdings in id order.

Intelligence is represented through Cognition motivations — there is no separate parallel system for "smartness". They change play with or without a strategy (#308):

- `reflexive` reacts to what touches it this tick. Standing in a field that harms it, it steps to the adjacent free cell that harms it least, or holds when no step is better; unharmed, it plays its other motivations. It flinches once per source (#1120): for the next eight turns (`FLINCH_CALM_TURNS`) that source no longer moves it, so it loses a turn or two at a field on its way and then gets past. The sources are kept per actor in the view's `flinches` (`{ sourceId: tick }`). A lethal field is still left every time (#622, below).
- **Every motivated actor leaves a lethal field (#622).** A cell is lethal when the fields the actor observes there would, this turn, leave its defeat vital near defeat (core's condition band: 25% of max or less). Standing in one, its motivations' proposals (a cast at the emitter included) give way to the step to the best neighbouring cell: not lethal, else the least harmful, and only if it beats staying. Out of one, it proposes no move into one. Commands, orders and escorts are not changed by this rule.
- **An actor on its way out minds the fields on it (#1109).** This holds for an actor that walks to the exit by its own motivations (not placed by a mobility motivation, not after a hostile, no order, strategy or driver). Its route takes the least harm among those up to four steps longer than the shortest. It keeps harmful cells it saw in mind for 20 turns (`context.fields`), since an unlit actor sees only the cells beside it. When it gets out of a lethal field it rests: it steps into no harmful cell until its defeat vital is full or has not risen since last turn. Only cells that wound that vital count, so a mana drain does not disturb a rest. One with no regen does not rest, and #622 alone decides, as before. An adopted goal's walk out follows both rules and #622.
- `goal_oriented` with no order or strategy, or one it has finished (#1094), adopts a goal from its other motivations (`attacking` with a hostile in sight: defeat the nearest; `exploring`: reach the exit) and follows it as a planned route until it is done or stalled, then adopts again.
- `strategy_focused` adopts the same way but re-plans every turn, so it switches goal when the situation changes (an explorer that spots a hostile while attacking turns on it).
- **An adopted goal follows the rules of the motivations it came from (#1092).** The fight is the attacker's (above); the exit walk is that of `stealthy` or `friendly` when the actor has one, else of `exploring`, held ways included; and it leaves lethal fields as any motivated actor does. The goal stalls, and the turn goes to the motivations before the actor adopts again, when it has nothing left to hurt its target with (`no_effect`) or no step it can take, pay for or survive (`no_step`). `goal_oriented` drops a target that is neither in sight nor its remembered contact. An actor that cannot leave by the exit never adopts it.
- **It acts on the way to an adopted exit (#1121, #1096).** Without leaving its route, an `attacking` or `defending` actor casts at the nearest threat in reach that its casts still hurt, setting its slot's range first when that is what its mana will pay for, a `stealthy` or `friendly` one answers whoever struck it (#1098), and any thinking actor takes the loot beside it, except loot that costs it a vital. It never steps aside or waits for either: with nothing of the kind to do, it walks on. After eight such turns in a row (`ACT_ON_WAY_TURNS`) it tries its next step before it acts again, so a target it cannot bring down does not keep it from the exit. Only an adopted walk does this (to the exit, or on a search for an objective); an ordered `reach` just walks.
- **It takes on what the level asks for first (#1118).** A thinking actor that walks out by itself adopts a step towards the first required objective still open (`objective-goals.js`): `defeat` or `take` a target it sees, or `reach` a place to look: where it last saw its target, else the nearest floor it has not looked at in the nearest room it has not searched. Then it leaves. The other kinds add no step: leaving meets `reach_exit` and `survive` by itself (so it does not wait a `survive` out), an ally to `escort` walks out by itself or keeps with it, and `within` is only a clock. It judges by what it has seen, not by the Moderator's verdict: it counts its own takes, not its party's. It leaves alone a source that holds anything harmful. Once every room is searched or given up, a `collect` still short opens cages (#1161): the build rings each resource with barriers, which hide it too, so the actor breaks one barrier at the nearest floor it found no way to and looks there. A cage it gives up counts for all the hidden floor joined to it, and an actor with no cast that breaks a barrier tries none. A `take` it was ordered opens the cage of its chest too, for 60 turns in all (`OPENING_TURNS`). Neither breaks a barrier of its own side, nor one while only somebody who can move stands in the way. Every target and room has one budget of turns (`OBJECTIVE_PATIENCE_TURNS`, twice the walk, and a room's size), which a fight, a retreat or a rest does not use up, so the search always ends. An attacker fights whoever is in sight first; orders and authored strategies come before all of it. Its posture does not matter for a `defeat` it is asked for. The memory is `context.cognition[actorId].level`; the cells it sees arrive as `payload.visibleCells`, only on levels with authored objectives.
- With nothing to adopt, or as a `user_controlled` or `ai_controlled` actor, it plays its motivations as before. The adopted goal is kept per actor in `context.cognition[actorId]` (`{ adopted, goal, status, ... }`), apart from `context.strategies`, which holds only what was ordered or authored.

With a strategy, cognition sets how much of it the actor follows (see *Strategies* below).

Motivations are plain members of a stack: there is no motivation intensity (#309). An `intensity` (or `stacks`) on an older motivation entry still loads and is ignored by validation, evaluation, proposals and pricing alike.

**Mobility decides where, posture decides how (#1110).** With `random`, `stationary`, `patrolling` or `escorting`, the postures `stealthy` and `friendly` add no walk to the exit. They only rank the steps the mobility offers: `random+stealthy` picks among the free steps furthest from the nearest hostile in sight, `random+friendly` among those within two tiles of its nearest ally in sight. `stationary` offers no step and `patrolling` offers one, so those hold and circuit as they do alone. An actor so placed that finds nothing to do waits; `attacking` still pursues whatever the mobility. With `exploring`, or no mobility motivation, the walks below apply.

Posture kinds that move differ from `exploring` (#311). `stealthy` takes, of the steps on a shortest route to the exit, the one furthest from the nearest hostile, then the one with the most wall within two tiles. `friendly` keeps with its side: an ally in sight further than two tiles (`FRIENDLY_REACH`) is gone back to first, otherwise it takes the exit step that keeps within reach of that ally and waits when none does; with no ally in sight it walks like `exploring`, unless it remembers one (#1099). It keeps where it last saw its nearest ally, per actor in the view's `allies` (`{ targetId, position, tick }`, plus `lost` or `stays`): it gives that ally one turn to catch up, then goes back to look. An ally found on the very tile it was lost on is not following, so the actor keeps beside it while it stays there. It forgets the tile once it sees no ally there. With `exploring` in the stack too it has a level to finish (#1157): it takes the exit step nearest its ally, but does not wait for one in sight, and it looks once for each ally it loses, for 20 turns at most (`ALLY_LOOK_TURNS`), then leaves without it; `looked` in its `allies` entry names those. While it looks, `exploring` proposes nothing. `friendly` is also what makes an actor a **companion**: only a `friendly` actor on the seated actor's side takes orders in a play session (party members, authored `user_controlled`, take them anyway). Allegiance is one rule, `alignmentsAreAllied` in `proposal-helpers.js`, used by proposals and the decision rows alike.

**It plans with the blockers it knows (#1104).** The movement grid in an actor's observation marks walls and the actors in its sight, not anyone out of it, so an actor walks up to an unseen blocker and finds it. What it learns is kept per actor in the view's `blockers`, by cell: something that cannot move (`{ id }`) until it looks there again and finds it gone; someone who can (`{ id, until }`) for four turns after it saw them; and a cell its step was refused into twice running by someone it cannot see (`{ until }`), as in blinding dark, for four turns.

**A warden roams its room (#1098).** `exploring`, `stealthy` and `friendly` move by walking to the exit, which a warden cannot use. A warden with one of them and no mobility motivation that places it (#1110) walks the edge of its own room instead, as a patrol does (`context.patrols` holds its heading). `friendly` takes only the steps that keep it within reach of its ally. `stealthy` steps away from a hostile it sees, without leaving the room, and for eight turns after losing sight of it does not step back beside where it stood (kept in `context.contacts`). Outside every room it waits.

**Stealthy and friendly answer (#1098).** They have no combat role and never start a fight. Struck by a hostile's cast, such an actor casts back the next turn at the nearest hostile in reach that struck it and that it can see, with the same choice of weapon and range as a defender, and is ranked as one for that turn. A field (`emit`, `draw`) is not answered, nor is an ally.

**Ambushers are `defending` actors (#399).** `defending` holds position and casts at a hostile that is in its observation and in reach; observation is sight-scoped by core, so a guard the ambush tactic (#398) hides from a room's doorways waits unseen and strikes once a delver comes into sight. `stationary` alone has no combat role and never casts, by design; `attacking` pursues, so `stationary + attacking` does not hold still. `tests/personas/actor/actor-ambusher-holds.test.js` pins this for every kind; a guard whose only kind restores holds still too (a support role). A restoring push (growth, fortify, light: it gives the target its primary vital) is never aimed at a hostile; core would let it heal anyone, but the Actor does not choose to (seed-11 playtest, 2026-10-29). Its pull drains, so it is cast while the caster has room for what it takes (#1100). `tests/personas/actor/actor-restoring-casts.test.js`.

Conflicting motivations within the same family are rejected (e.g. `attacking + defending`, `stealthy + friendly`, `random + patrolling`, `reflexive + goal_oriented`). Compatible cross-family combinations are allowed (e.g. `random + attacking`, `goal_oriented + stealthy`).

Motivations are:
- Ordered and composable.
- Evaluated outside the simulation core.
- Explicit and inspectable, enabling debugging and experimentation.

---

## Decision-Making Model

The Actor persona follows a simple loop:

1. Receive an observation.
2. Evaluate active motivations.
3. Resolve motivations into a proposed action.
4. Submit the action to the simulation runner.

How motivations are resolved (priority, scoring, veto, etc.) is an implementation detail of the Actor persona and may evolve over time.

Each actor receives its own perception-scoped observation. Levels are unlit: core starts with a sight radius
of one tile, extended by the stacks of the actor's own light that survive at its tile. Which kinds light a cell and
which hide one are columns of the affinity table (`illuminates`: fire and light; `conceals`: dark; #416), and sight
reads those columns; below, "light" means any illuminating kind and "dark" any concealing one. Light and dark come from
the affinity field, the same projection every vital effect and floor shading read (#288): per cell the field
cancels the strongest emitted light against the strongest emitted dark, stack for stack, so more light and the cell
is lit, seen from any distance; more dark and the cell, and anyone in it, is hidden beyond one tile; a tie is
neither. An emit of s stacks reaches s tiles. Dark from other sources that still survives on the actor's own tile
by two or more stacks, with its own dark left out, blinds it: it sees only its own tile, plus lit cells in line of
sight (#284); an actor's own dark never blinds it, and never hides a cell from it either: each actor sees the field
re-resolved without its own dark, while everyone else sees that dark (#409). Light and dark switch on and off like every lasting affinity:
full strength while on, dark once a drained source switches off until its mana is full again (and stays off while its upkeep exceeds max mana, #441). Core then applies deterministic line of sight: walls and barriers block actors and hazards behind
them, including diagonal corner peeking. Seeing an actor is not knowing it: a `reveals` kind (light) on its cell, net of
concealing intensity there, reveals its properties up to that intensity (`readActorRegistryRevealLevels`); the observer's
own dark is left out. At level 0 only its glyph, colour and role show (#416). The shared world snapshot is
never mutated, and resources remain absent because actor observations do not currently expose them.

When runtime decisioning is enabled for an actor or boss, the Actor persona now constructs a `runtime-decision-v1`
envelope from live observation plus candidate-action context and emits it through the existing `solver_request`
pipeline. Solver-selected decisions are normalized back into executable `Action` records on the same runtime rail.

The envelope's self actor and `visibleActors` carry the same detached mechanical
fields: stable ID, live alignment, position, lifecycle, defeat vital, optional
vitals, capabilities, motivations, owned affinities, active key and holdings.
`hostile` on visible actors is Actor's ruling from live alignment and lifecycle;
terminal remnants remain inspectable but are not combat targets. Configured
alignment cannot override observed alignment.

Actor does not emit category `kind`, `affinityGrants`, or a separate `hazards`
collection. All owned pairs share the actor's mana vital, which supplies the
cast-reserve tuple member. Distinct UI categories remain presentation concerns.
The shared envelope reader now projects the same live mechanical keys, keeps
`motivationProfile` and `hostile`, and drops injected hazards plus grant aliases
before adapters see the payload. Solver adapters still rank opaque tuples only.

The self-actor's `motivationProfile` exposes AM.9's core-derived mobility, combat, and cognition tiers together
with its reasoning class and default flag mask. Human-readable reasoning and flag names are derived directly from
core's enums, so the runtime does not maintain a competing vocabulary. An unknown motivation kind omits the
profile but still receives an Actor-authored compatibility objective. That tuple preserves the former deterministic
focused-cast, hostile-progress, exit-progress, fallback-move, and wait ordering without asking an adapter to infer policy.

For known profiles, the `objectives.actorDecision` contract carries one Actor-authored nine-integer rank
per candidate, ordered by intent class, target finish, **cover alignment, stealth alignment**, field safety, field
benefit, cast reserve, **actor proposal**, then input order.

(On a goal's turn the goal's proposals are the only candidates, #1142, so what follows is about an actor's own motivations.)
v4 demoted `actorProposal` from an intent class of 600 to that second-to-last tiebreak, and it is the change that
made every other member of this tuple matter. A candidate matching the Actor's own deterministic proposal used to
outrank every alternative outright: measured over 3,942 decision steps that was 100% of them, and in 495 of the 498
steps that walked into harm a harm-free candidate had been ranked and lost to the stamp. The ranking was computed,
validated, carried across the solver port, sorted, and discarded. Demoting it cut suboptimal decisions from 46.3%
to 16.0% of a 936-board sweep with no new failure to reach the exit. The preference is kept rather than deleted because an Actor's own
suggestion is real information, and a genuine tie through all eight preceding members is better settled in the
Actor's favour than by raw input order. ⚠️ An earlier version of this paragraph justified it instead by claiming
deletion would drop an out-of-range cast to intent class 0; that was false — `intentClass` never reads
`actorProposal`, so such a cast lands at 0 either way — and adversarial review caught it.

Stage B (contract v3) split the former single `profileAlignment` member in two. v2 summed them — cover a flat 1000,
stealth 1000 x a distance delta — so `1000 + 0` and `0 + 1000` were the same number and a lexicographic sort could
not tell a sheltering actor from a retreating one. Separate members also removed the scaling constants, which existed
only to stop one signal swamping the other inside a shared slot. Cover precedes stealth deliberately: cover pays off
this tick, a stealth gain pays off next tick — revisit that ordering when there is a next tick to reason about.
Cover is now a **count** of adjacent opaque cells rather than a boolean, so a corner outranks a single wall; it used
to be true for any one neighbour, which meant "prefers cover" could not prefer better cover. `cognitionTier` and
`reasoningClass` remain diagnostic and deliberately hold no rank slot: they describe planning depth, and a one-step
choice gives them nothing to modulate. A move evaluates the perceived canonical post-cancellation affinity field at its destination;
every other action evaluates the current cell. Harm is penalized before beneficial effects, and a benefit is capped
at its matching vital's missing capacity.

Field scoring calls core's `previewActorFieldChanges` with the cells at the
candidate destination (or current cell for non-moves). This forecasts a detached
receiver using the same damage/restore/drain routing and vital mutation primitive
as execution. Each harmful kind hits its own vital first (see `docs/affinity-table.md`) and
spills the rest into the receiver's defeat vital (#353). Only active equipment supplies protection or draw absorption.
Owned inactive alternatives confer neither. Matching draw credits mana up to its
capacity; it never heals health. Missing vitals produce no changes, and terminal
defeat stops subsequent changes. Field inputs no longer carry legacy `vitalEffects`.

The forecast follows stable source-ID order and counts each source's slot once. It is
receiver-local: other receivers change nothing (#347), but it is not a full future tick.
Equipment candidates reproject from observed contributions, replacing only the
actor's own source. This preserves unseen emitters and reveals contributions that
the previous equipment canceled. Harm and benefit remain tuple members after
intent and alignment. Focused readiness can also propose equipment in a field-free
room when an owned alternative brings the ordinary target into range.
Mobility/combat tiers and `PrefersCover`/`PrefersStealth` affect those ranks; cognition and reasoning remain
diagnostic because this is a one-step choice, while `AggroRangeBoost` remains perception/candidate policy. The
shared envelope code validates row identity and deep-copies the contract but does not interpret the ranks. The CLI
and web Actor lexicographic adapters validate and compare the tuples without re-deriving their meaning, accepting
valid v1 envelopes for compatibility. The old `createRealZ3SolverAdapter` factory and `AGON_SOLVER_ENGINE=z3-real`
selector remain compatibility aliases; `z3-real` now names the default engine rather than enabling it, and neither
initializes Z3 on this path. Measured over 819 candidate/rank permutations, this adapter's selection diverges from a
plain lexicographic sort on 0.0% of them and initializes Z3 zero times — the domain performs no search. Missing or malformed objectives defer with typed
reasons; runtime then follows its deterministic Actor fallback. Old envelopes remain readable but adapters do not
manufacture ranked diagnostics.

Live LLM-backed runtime decisions are not implicit. Default execution remains deterministic and replay-safe:
- solver-first during execution
- LLM only from pre-captured/deferred structured responses
- live local Ollama allowed only in an explicit manual non-deterministic mode

That explicit manual mode now runs on the same `solver_request` transport:
- the actor still emits a `runtime-decision-v1` request envelope
- the tick orchestrator fulfills it through the configured local LLM adapter
- the prompt/response is captured as `CapturedInputArtifact`
- the chosen action is normalized and enacted on the same runtime rail

---

## Reading others (#564)

An actor learns another actor's equipped affinities only when a revealing field (the table's `reveals` column) reaches it, with the same intensity cap as the player's view. The runtime hands the Actor `payload.readings`; the strategy path remembers each as `{ kinds, tick }` (a snapshot with an age) and a cast at that target prefers the opposite kind among the slots that reach. `counterKinds` in `strategy.js` is the one decision point #395 replaces. The equip ranking also gains a `counters` member after readiness: a loadout whose cast lands a counter kind beats one that does not, so a warden with a pack swaps when it cannot cast usefully now. The attacking/defending path has no memory and uses only this turn's readings.

## Commanded actors

A `propose` payload may carry `command`, the decision of whoever controls that actor (a player, a
script). The command vocabulary is this persona's (`ACTOR_COMMAND_KINDS`):

- `{ kind: "move", params: { direction, sprint? } }` with an eight-way direction name; `sprint: true`
  proposes two steps that way (`params: { target, via }`), which core checks and prices as a sprint (#437)
- `{ kind: "wait" }`
- `{ kind: "equip_affinity", params: { affinityKey, replaceKey?, stacks? } }` with `"<kind>:<expression>"` keys;
  `replaceKey` names the equipped slot to swap out, otherwise core fills a free slot or replaces the oldest;
  `stacks` (a positive integer) runs it below what is held, and re-equipping an equipped key re-levels it.
  The Actor reads a slot's running level (`equippedAffinityStacks`) when it judges cast reach
- `{ kind: "unequip_affinity", params: { affinityKey } }`
- `{ kind: "cast_affinity", params: { targetId, affinityKey? } }`; `affinityKey` names the equipped slot,
  otherwise core casts the first equipped push or pull. On its own turns the Actor proposes a cast
  only from a slot that reaches the target and whose price (the authored `castManaBase` on core's
  `actorCastManaPrice` curve) the actor's mana covers, so it never wastes a turn on a refused cast (#367)
- `{ kind: "cast_affinity", params: { target: { x, y }, affinityKey? } }` at a tile (#413, #461): it travels
  the line sight uses and hits the first actor on it or stops at a wall; a push that meets nobody leaves
  core's one-turn field (`castTrails`) on its path. `{ kind: "raise_barrier", params: { target: { x, y },
  affinityKey? } }` (#460) is how a push raises a line of barriers of its kind into empty tiles. The
  Actor never proposes one on its own turns. Pathing treats a raised barrier (movement kind 2 in the
  observation, core's `RAISED_BARRIER_TILE_KIND`) as temporary: `findPath` goes round it when it can and
  through it only when there is no other way, so the actor waits at it rather than giving up; its owner's
  scoped observation shows it open, since the owner walks through
- `{ kind: "take", params: { targetId, holdingId } }`
- `{ kind: "watch", params: { targetId } }` (#519): keep watching that actor for 1 mana a turn, or stop; core charges it

Only the shape is checked. Anything else throws, so a controlled actor never falls back to autonomous
play by accident.

- The command becomes the actor's **only** proposal. Motivations are not consulted and the actor is
  not posed to the solver, even with runtime decisioning enabled — the decision has already been made.
  (`payload.proposals` is different: under runtime decisioning it only feeds the `actorProposal` tiebreak.)
- A move's `from`/`to` are filled from the actor's observed position. The Actor does **not** check
  legality: a move into a wall is proposed and core rejects it. Likewise an equip of an unknown
  affinity, a cast out of range or without mana, or a take with nothing to claim is proposed, and core
  rejects it with a ValidationError name the play session reports.
- The actor still surfaces an intention, so the Moderator orders it among the others. A command is
  classed by **what it does**, whatever the actor's motivations (#1128): a cast at a hostile in reach (by
  name, or as the first actor on the line to a tile) is combat, and so is a cast at a named actor it cannot see itself, since its commander
  may (a party shares its sight); a step towards the nearest hostile, or an equip that brings one into reach, is pursuit, a step towards the exit is
  exit progress, any other step a sidestep or a retreat, a take worth a stop (#1115) ranks with pursuit, and everything else ranks with waiting.

The runner only routes `actorCommands` to the named actor's payload (an unknown id throws); it does not
interpret them; it does call this persona's exported `normalizeActorCommand` first, so a malformed command
is refused before the tick starts. `runner/play-session.js` wraps this into `act` / `view` / `status` for a
playable UI.
Proof: `tests/personas/actor/actor-player-command.test.js`, `tests/runtime/runtime-actor-commands.test.js`.

## Strategies (Phase 2b)

A strategy is standing orders an actor follows on its own turns: an ordered list of **goals**
and, optionally, conditional **tactics**. The vocabulary is this persona's (`strategy.js`,
checked by the exported `normalizeActorStrategy`), like the command vocabulary.

| Goal | Does | Finishes |
|---|---|---|
| `reach {place}` | walks to `{x,y}`, or onto the exit and waits there until it leaves | on arrival; for the exit, on the turn it leaves |
| `defeat {target}` | closes in and casts | when the target is defeated |
| `take {target}` | defeats it first unless core already lets it be taken (an intact resource, #435), then takes each unclaimed holding; stalls on a same-side corpse (AK-7) | when nothing is left |
| `guard {target, radius=2}` | engages hostiles near the target, else stays within `radius` | never |
| `follow {target, distance=1}` | stays within `distance`; its motivations play inside that. Out of sight, it walks to where it last saw the target | never |
| `lead {target, place="exit", distance=3}` | walks to the place, waiting for an ally that falls behind. An ally out of sight gets one turn to catch up, then the leader goes back toward where it last saw it | on arrival; for the exit, on the turn it leaves |
| `hold {place, ticks}` | goes there and stays `ticks` ticks | after the ticks |
| `survive {distance=3}` | steps away from a hostile that close | never |

Tactics are `{ when, do }`, checked before goals each turn, first match wins. `when` is
`{vital, below, hostileWithin?}` (percent; with `hostileWithin`, only while a hostile is that close, #758),
`{hostileWithin}`, `{defeated}`, `{tickAtLeast}`, or (#718)
`{hitBy: <kind>, by?: "cast" | "field"}` (a hit it felt last turn revealed that affinity), `{hitByCast: true}`
(another's cast struck it last turn) or `{structureOnRoute: true}` (a structure it can see, an immobile
durability actor, stands on its walk to the current goal; when structures close every way, the one in the
way). `do` is a command, `{ kind: "retreat" }`, or a cast at a selector: `"nearest_hostile"`, `"attacker"`
(whoever struck it, when it saw them) or `"route_structure"` (what `structureOnRoute` found).
A strategy's **hostile** (`hostileWithin`, `retreat`, `"nearest_hostile"`, `survive`) is an actor of
another side that can harm or chase: never a barrier, and never a resource with no affinity (#731).
Structures in the way are `structureOnRoute` and `"route_structure"`'s.

A tactic whose action the actor's kit cannot do (equipping what it does not hold or already has on,
unequipping what is off) is passed over, and a cast at a selector is proposed only when a slot reaches
and its mana covers the price; named by `affinityKey`, only that equipped slot (#1095). `"nearest_ally"` names the nearest ally in view, for a
restoring cast. On a turn its strategy hands over (no tactic fires; its goals are done, stalled or searching; its thinking
motivation ignores it), an `escorting` actor escorts; once a strategy without tactics is done, a thinking actor
adopts goals of its own again (#1094).

**A lapsed bond (#408).** A minion whose leader could not pay its mana upkeep (`bondLapsed` on its
record) follows no strategy or order until the bond holds again: its progress is kept where it stood,
and the turn goes to its escort and its own motivations. The play session refuses new orders to it
(`bond_lapsed`).

**Temperament (#675).** An actor's temperament (`InitialState.temperaments`, authored by the
Configurator, priced by the Allocator) sets how adventurous its pick among the tactics that fire is. At
0, the default, the first tactic that fires wins, as before. Above 0 it draws among every tactic that
fires, the one in place r weighted (t / (t + 1))^r, from a seeded coin (`deterministicRandom` over the
level's seed, actor and tick): the same seed replays the same draws. Goals and move ranking stay
deterministic; only which tactic fires is drawn.

**What an order learns (#758).** An actor keeps two things in its progress entry for the whole order.
An unnamed cast of a tactic passes over a slot it saw leave that target's health and durability untouched
(`payload.dealtCasts`, from core's `readActorDealtCasts`: its own casts, as they landed; a mana drain or
a resisted cast is not harm), so with no useful slot left the tactic hands the turn to the goal
(`futileCasts`; a later harmful cast of that slot clears it). A goal that fights (`defeat`, `guard`,
`take`) does so by the attacker rules of #830 instead: it passes over only a slot that took nothing at all, since a push
that first empties stamina or mana spills into health after, and it sets its range to its target (#1093). And a tactic that waits to recover a vital
it is low on (`{vital, below}` → `wait`) is passed over once a wait did not raise that vital, say when its
fields' upkeep eats the regen, until the vital rises again (`waited`, `waitStalled`).

**Strategy recipes (#719, #720).** `strategy-recipes.js` reads `strategy-recipes/strategy-recipes.json`,
fifteen named strategies (`attack-alignment`, `kite`, `structure-breaker`, ...) in this persona's
canonical grammar, each tagged with the postures it fits (aggressive ones `attacking`), its mobility, its
derived cognition (`strategy_focused` when it has tactics, else `goal_oriented`), the kit it expects,
`fits: list | z3-candidate` and, where the list version falls short, `limits`. Checked against
`normalizeActorStrategy` when first read; only `strategy-recipes.js` reads the JSON
(`tests/architecture/single-origin.test.js`). Exposed as `actorStrategyRecipe`,
`actorStrategyRecipeNames` and `describeActorStrategyRecipes`; `strategy-recipe=` on a spec uses them.
No new price.

**Seat rule.** A condition reads only what the actor observes: its own record, its scoped view, the
hits it felt (`payload.receivedHits`, from core's `readActorReceivedHits`: its own hits only, the
source named only when in sight) and the tick. `STRATEGY_CONDITION_INPUTS` declares each condition's
inputs, and `tests/personas/actor/actor-strategy-hit-conditions.test.js` fails a condition that
reads anything else.

**How deep an actor follows is its thinking motivation** (`actorStrategyDepth`): none or
`reflexive` ignores the strategy, `goal_oriented` follows the goals, `strategy_focused` and
`user_controlled` (on turns it is not commanded) follow the goals and the tactics. What an actor
does not follow is ignored and reported (`actorStrategyIgnoredParts`), never refused.

**When its action resolves (#1132).** An action a goal gave (a strategy, a standing order, escort duty or
an adopted goal) reports **what it does** to the Moderator, as a command does (see *Commanded actors*),
whatever the actor's motivations: a cast at a hostile in reach is combat. The candidate ranking still uses
the motivations' class, so the choice between a goal's own proposals is unchanged. On turns a goal gives no
action, the actor's motivations choose and class it as usual. When a solver chooses, it is offered only the
turn's proposals if a goal gave any (#1142), or a wait if the budget left none, not the neighbouring steps and
the wait it gets otherwise. A `follow` within its distance gives no action, and the solver is then offered only
steps that keep that distance. So it cannot set the strategy aside. The class also sets who proposes first next turn (#164).
Proof: `tests/personas/actor/actor-goal-intent.test.js`.

**Sight bounds it.** A goal whose target the actor cannot see is `searching` and hands the turn to
its motivations (a `follow` that saw its target first walks to the last-seen spot instead); one that cannot be met is `stalled` with a reason (`unknown_target`, `no_route`: no way there, or a cell no one can stand on, a wall or a barrier it has seen (#1154),
`target_gone`, `ally_source`; `no_effect`, no cast left that can hurt the target or that its mana can ever pay for; `cannot_exit`, #1093). Strategy proposals replace the motivated candidates for that turn; the decision
tuple still picks among them, and core still judges legality.

**Where it lives.** A level's strategies are `InitialState.strategies`, keyed by actor id (core
owns every actor-record field, so they sit beside the roster). A mid-game order arrives as
`runtime.step({ actorStrategies: { [actorId]: strategy } })` and is kept in this persona's
context. Progress, per actor, is `context.strategies[actorId]`: `{ goal, status, reason?,
heldSince?, tactic?, ignored?, order? }`. The decision stays a pure function of (FSM view,
event, payload).
Proof: `tests/personas/actor/actor-strategy.test.js`, `tests/runtime/play-session-orders.test.js`.

## Determinism and Replay

To support deterministic replay and analysis:

- Actor decisions are treated as explicit artifacts.
- Chosen actions can be recorded independently of how they were produced.
- The same sequence of actions applied to the same simulation state will always yield the same outcome.

This allows actors driven by humans, scripts, heuristics, or AI models to be replayed and compared on equal footing.

**Every decision input arrives in the payload (CR.6).** This persona holds **no state outside its FSM**.
It used to cache the last observation, base tiles, simConfig, affinity effects and hazards in its
controller closure, and none of them appeared in `view()` — so two Actors with identical serialized state
could propose different actions, which is an A4 violation and defeats the replay guarantee above.

Practical consequence for **direct callers**: `observation` and `baseTiles` must be supplied on *every*
`advance()` that needs them, not just on the `observe` call. The runner has always done this; only
in-process callers were relying on the carry-over. A `propose` with no observation in its payload now
proposes nothing rather than deciding from a remembered one.

**Restoration is supported (PX.4 / HANDOFF-4).** Pass a JSON-round-tripped `view()` as `{ from }` when
creating an Actor persona. The shared restore boundary validates the Actor state and object context;
the G4 gate then advances the original and restored instances with the same next event and requires
identical state, actions, effects, and telemetry.

---

## Architectural Intent

Cross-persona artifacts live in `packages/runtime/src/contracts/artifacts.ts`; a persona has no contracts file of its own.

Persona controllers and state machines are authored as `.js` — that is the only implementation.
Consumers import `persona.js`, the controller barrel.

This separation ensures that:

- Actor behavior can evolve rapidly without destabilizing the simulation core.
- Advanced decision-making (including AI-driven policies) can be introduced without violating architectural boundaries.
- The Actor persona remains focused on **intent and choice**, not simulation mechanics.

Actors are therefore modeled as **decision-makers layered on top of a deterministic simulation**, with responsibilities placed deliberately to support long-term evolution and experimentation.

## State machine & phases
- States: idle → observing → deciding → proposing → cooldown.
- Subscribed tick phases: observe, decide (ignores others).
- Outputs: proposed actions only (data); no IO or simulation mutation.

## Drift guardrails
- Canonical source: `controller.js` + `state-machine.js`. The 1-line `.mts` re-export shims were deleted 2026-08-01; consumers import `persona.js` (the controller barrel), not the state machine.
- Keep README, contracts, fixtures, and any state-diagram metadata in sync when states/events/subscriptions change.
- Table-driven persona tests (phase/transition fixtures) are the safety net; turn off `TS_NODE_TRANSPILE_ONLY` in CI to catch signature drift.
- Entry points are `.js`. There is no `.mts` twin (no `ts-node/esm` required).
