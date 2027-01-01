# Changelog

The engine API contract and stability policy are in `docs/engine-api.md`. Entries name changes to the public API (`apiSurface`, `agon`, `agon_*` MCP tools) only.

## Unreleased

### Added

- `agon build-level` and the `agon_build_level` MCP tool (#1242, #1251): build a level for a grade and a delver from recipes. A model (or `--choices`) picks recipes by id (`<kind>:<name>`); the Configurator assembles one `agon create` request; the Allocator fits it to the dungeon share, issues the receipt and reports the cost (`build-plan.json`, `build-usage.json`, `build-cost.json`). `--check-challenge` plays the delver's route against the wardens. `@agon-engine/engine/harness` exports `runLevelBuild` and `checkLevelChallenge`.
- Encounter recipes (#1244): `agon recipes --kind encounter`, composite choices that expand only to existing create specs. Recipe rows carry an `id`.
- Model providers report `inputTokens` and `outputTokens` beside the total.

### Changed (breaking)

- The file-path subpaths of `@agon-engine/engine` are removed (#1233): each path below no longer resolves. Import from the entry named. The two command lines, `adapters-cli/cli/agon.mjs` and `ui-ascii/character-cli.mjs`, stay.
  - `runtime/render/client-surface.js`: `/client`, and `/skin` for the resource bundle and sprite names.
  - `runtime/controls/{intents,game-controller,messages}.js`, `runtime/render/{affinity-role,window-size}.js`: `/client`.
  - `runtime/contracts/game-elements.js`, `runtime/render/entity-sprite-composer.js`: `/skin` (the vocabulary names are on `/vocabulary`).
  - `runtime/contracts/sound-cues.js`: `/vocabulary`.
  - `runtime/commands/author-level.js`, `runtime/runner/character-sheet.js`, `adapters-web/adapters/solver-recorded/index.js`: `/authoring`, or `/authoring/browser` in a browser bundle.
  - `adapters-cli/cli/playtest-scenarios.js` and `playtest-scenarios.json`: `/authoring` (`loadPlaytestScenarios()` returns what the JSON holds).
  - `ui-ascii/{game,screen,keymap,html}.js`: `/terminal`.

## 0.19.0

### Changed (breaking)

- The deprecated aliases are removed (#1193): each name below is now importable from one entry only. Import it from the entry named; the value is the same.
  - From `/terminal`, now on `/client`: `HOLD_ORDER_TICKS`, `INTENT`, `WATCH_INTENT`, `affinityLabel`, `allyWarningLines`, `battleLines`, `motivationNote`, `revealNote`, `slotLevelLabel`, `vitalChangeLine`.
  - From `/client`, now on `/terminal`: `HELP_LINES`, `WATCH_HELP_LINES`.
  - From `/client`, now on `/skin`: `ENTITY_SPRITE_ROLES`, `RESOURCE_BUNDLE_DRESSING_SCHEMA`, `RESOURCE_BUNDLE_SCHEMA`, `createDefaultResourceBundleArtifact`, `dressResourceBundle`, `elementArtCoverage`, `elementKeyFor`, `listResourceBundleAssetFiles`, `normalizeEntitySpriteState`, `resolveElementArt`, `validateResourceBundleArtifact`, `validateResourceBundleDressing`.
  - From `/skin`, now on `/vocabulary`: `GAME_AFFINITY_EXPRESSIONS`, `GAME_AFFINITY_KINDS`, `GAME_MOTIVATION_DISPLAY_GROUPS`, `GAME_MOTIVATION_FAMILIES`, `GAME_MOTIVATION_KINDS`, `GAME_MOTIVATION_KIND_IDS`, `GAME_VITAL_KEYS`.
  - From `/authoring`: `traitKinds`; use `affinityTraitKinds` on `/client`.

  The file-path subpaths are unchanged.
- Types for what is inside `session.view()`, and for `view()` and `frame().view` on the game controller and `createGame` (#1192): `PlayView`, `PlayPlayer`, `PlayActor`, `PlayHazard`, `PlayStatus` and the rest, exported from `/client`. These fields were `any`, so a misspelt field compiled. A strict TypeScript game now has to allow for `player` being null and for an actor's `vitals`, `affinities` and `motivations` being hidden by fog. JavaScript games are not affected.

### Changed (rules)

- Computer-controlled characters plan their routes with only the barriers and characters they can see, or remember seeing (#1104). Their routes used to bend round someone out of sight. Runs and saves with such characters replay differently.
- An `attacking` or `defending` character takes an affinity pickup instead of casting at it first (#1158). It attacks a pickup only when the pickup keeps a harmful emit or draw lit, or when it cannot take from it. Runs and saves with such characters replay differently.
- An `attacking` or `defending` character whose every attack takes nothing from the one hitting it steps out of their reach, or towards an ally, instead of standing still (#1180). It holds where neither is possible. Runs and saves with such characters replay differently.
- A character with both `friendly` and `exploring` looks once for an ally it has lost and then leaves the level without it (#1157). It used to walk back and forth, often until the end of the run, when its ally stood still or had gone on ahead. A `friendly` character without `exploring` still stays with an ally that stands still. Runs and saves with such characters replay differently.
- An `attacking` character that can leave the level gives up a fight that goes nowhere (#1168): once six of its casts in a row leave the target with no less health and durability than before, it walks to the exit, and fights on only if it has no way there or sees the target weaker than ever. Two fighters who healed each exchange away used to go on for the rest of the run. Orders and authored strategies are followed as before. Runs and saves with such characters replay differently.

### Added

- `holdsBack` on `view().actors` (#1180): why a fighter in sight does not cast, `{ reason: "casts_take_nothing", targetId, targetLabel }`. The `notice.inSight` params and `inSight` of `agon play-session` and the `agon_play_*` tools carry it, and the default words read "its casts do nothing to you".
- `agon create` / `agon_create`: a trap whose emit or draw costs more mana a turn than its mana max, so it can never stay lit, is warned about on stderr and listed under `unpayableTraps` (#1185).
- `agon run --autoplay` (`autoplay` on `agon_run`) has the computer play every `user_controlled` actor; the motivations it adds are priced by the Allocator. A run in which such an actor only waits now says so under `warnings` (#1199).
- `play:ascii --logical-keys <json>`: scripted keys by name (`["ArrowUp","Enter"]`), played after `--keys`. `agon play` passes them through.

### Fixed

- With runtime decisioning on, a character whose way out is held or sealed waits beside it as it does without, instead of pacing between two tiles (#1125). It also stays on the exit to leave, and keeps to its own step while it retreats. A solver or a live LLM is then offered only what the character itself proposes, and a wait.
- A `reach`, `hold` or `lead` goal on a cell nobody can stand on (a wall, or a barrier or chest the actor has seen) is `stalled` with `no_route`, and the turn goes to the actor's motivations (#1154). The actor used to walk up to it and try the refused step, or wait there, for the rest of the level.
- A strategy goal's step goes diagonally between two others when no other way is open (#1151), as a walk to the exit does. The goal used to be `stalled` with `no_route`.
- Playtest scenarios (`scenarioArgs`, `createArgs`): a warden no longer starts with only the weapons the player has equipped (#1191); it takes another harmful kind's, at the same price. Levels for some seeds change.
- `agon create` / `agon_create`: a warden or minion that a `--tactic` seats keeps off the cells round every resource, so the resource's cage closes. Where there is too little room the level still builds and the tactic's `placementReport` row names who stands there. Levels built with `ambush`, `retinue`, `boss_room` or `auto` can seat their wardens differently for the same seed (#1186).
- `agon create` / `agon_create`: `--tactic` `leader=`, `--place`, `leader=`, `escort=`, `strategy` targets and `--objective` take a spec's `id=` as well as the built `<id>-<n>`; an `id=` with `count` above 1 is refused, naming its actors. A `strategy` that names an actor the level lacks is now refused (it was reported under `strategyReport` and stalled in play) (#1187).
- Playtest scenarios (`scenarioArgs`, `createArgs`): the traps in every scenario but `fields` are now range 1, intensity 2, `mana=regen:40:40:8`, so a harmful one costs a delver something instead of being healed back or going out for good (#1185). Levels and their prices change.
- `agon recipes --kind tactic`, `agon recipe torch`, `agon_recipe_list` and `agon_recipe_show` include `torch`, priced for `light`, the only kind a torch is (#1188).
- A run with live LLM decisions reports the picked action's intention to the Moderator, so its cast no longer resolves after every other actor's (#1165).
- `agon runs list` / `agon_runs_list` list every run when one holds a malformed file; that command folder has `status: "unreadable"` and an `error` naming the file (#1194). The command used to fail.
- `BudgetAllocation` and `WorldState` artifacts always carry `meta.producedBy` (`allocator`, `annotator`), whoever asked for them.

## 0.18.0

### Added

- `frame().notices` on the game controller, and `buildNotices(view)` on `/client` (#1176): the situation as `{ id, params }` messages, most pressing first (nearest hostile, exit, traps, an affinity that is off, departures, who is in sight, party, orders, inspections, how the level ended), so a client words it without taking English apart. The words are `notice.*` ids in `DEFAULT_MESSAGES`. `agon play-session --json` and the `agon_play_*` tools on a live game return them as `notices`.
- `panelMessages()` on the game controller (and `createGame`) (#1176): `panelModel()` with a `{ id, params }` message wherever it has a text.
- `message` on each `view().battleLog` row (#1176): its `text` as `{ id, params }`, worded by `log.*` ids in `DEFAULT_MESSAGES`. The ally warnings in `frame().messageData` carry it as `battle`.

### Changed

- A hazard, barrier or pickup that was hit reads as `intact`, `chipped`, `cracked` or `about to break` in the battle log and the "In sight" line (#1177), not `unhurt`, `hurt`, `bloodied` or `near defeat`. The bands in the data are unchanged.
- The terminal's note on an affinity slot that is off shows the mana pool it waits for (`off until mana is full — now 3/8`), as it was meant to since #454.

## 0.17.0

### Changed (rules)

- A warden's health or durability regen written as 0 is kept, and costs nothing (#1173). It used to be raised to 1, so every enemy healed, and a player who hit one and backed away to regain mana could never finish it. A delver's 0 is still raised and reported, and so is a mana regen of 0. A regen left out still gets the floor's 1: leave it out of a vitals object, or write it empty in a spec (`health:20:`). A spec that already gives a warden `health:20:0` builds a warden that does not heal, and costs less.
- The minions of a warden's `retinue` or `boss_room` no longer regain health or durability (#1173), and cost 2 tokens less each. A delver's own minions still do.


## 0.16.0

### Added

- `restores` on each `view().hazards` record (#989): `true` when all the hazard does is give a vital back, as a shrine or a torch does.
- `panelModel()` on the game controller (and `createGame`) (#822): the open panel as `{ type, title, lines, choices, selected, hint }`, with no key named, so a client no longer strips terminal key hints out of the text. It covers the affinity, loot and order lists, the target, inspect and watch pickers, aiming a cast or a barrier, and the notebook, whose drawing is `map: { rows, legend }`. On the pickers and aiming, `action` says what confirming does (`cast`, `raise`, `inspect`, `watch`, `unwatch`). Affinity choices add `slot`, `note` and `role`. The words are `panel.*` ids in `DEFAULT_MESSAGES`. `panelChoices()` and the terminal's text are unchanged. Each `orderChoices()` entry also carries `message`, its label as `{ id, params }`.
- `helpModel()` on the game controller and `buildHelpModel({ mode, catalogue })` on `/client` (#822): the help as `{ id, title, text, intents }` topics with no key named, for playing (`mode: "play"`) or watching a recorded run (`"watch"`). The words are `help.*` ids in `DEFAULT_MESSAGES`. `HELP_LINES` and `WATCH_HELP_LINES` are unchanged and stay the terminal's text.
- `view().notes` and `help()` on the character sheet (#822): its rule notes by the row or label each explains (`motivation`, `affinities`, `pack`, `minions`, `mana` (for `manaPerTick`), `attack`, `defence`, `support`, `prices`), and its help as topics like `helpModel()`. `createCharacterSheet({ messages })` re-words both.
- `motivationNote` and `revealNote` on `@agon-engine/engine/client` (#822). They stay on `/terminal` too.
- `agon run` and `agon replay` write `run-proof.json` (`agon/RunProof`, #924, #925): content ids of the level, the actions and the final state, with the seed, engine version and outcome, so someone else can replay a run and check its result. `replay-summary.json` reports `runProof: { match, differences }`.
- `--favour "room=<id|entry|exit|between|centre>;kind=<affinity>;by=<k>"` on `agon create` and `agon configure`, and `favour` on `agon_create` and `agon_configure` (#302): seats the cheapest emitters that make a room favour a kind, paid from the hazard share. `fieldReport` says what was seated, its tokens, and whether the finished level holds it.
- `--check-winnable` and `--require-winnable` on `agon create` and `agon configure`, and `checkWinnable` and `requireWinnable` on the MCP tools (#304): report under `winnable` whether the delver can reach the exit alive, or refuse a level unless it can.
- `agon content-id --file <path>` and `--run-id <id>`, and the `agon_content_id` MCP tool (#923): local content ids of an artifact, or of a stored run's level and receipt.
- TypeScript declarations for every module a game imports (#822). They name every export; an option or value the source does not describe is `any`. JavaScript games are not affected.
- `blocksMovement` on `view().actors` and `view().hazards`, and `sprintDiagonal` on `view().player.moveStamina` (#1007).
- `endedBy` on `status()` and `view().status` (#893): `"exited"`, `"defeated"`, `"won"` or null.
- `view().ownBarriers`, the barriers in sight that the seat raised, and `view().player.canMove` (#1044).
- `view().spentBlockers`, the emptied resources in sight that still block (#1057). The legal-command list no longer offers a step onto one. Only a level written by hand can have such a resource.

### Changed

- A level charges for several always-on affinities as the character sheet does (#1051, decided in #650): an actor's second emit or draw, cheapest first, costs twice its price, the third three times. The receipt left this out, so `tokenCost` could be lower than the sheet's total. Actors with two or more emits or draws are dearer and a level built close to its budget can be refused. No bundled scenario or simulation is; of the bundled recipes at grades H to D, one is newly refused: a `spellward` warden at grade G, 54 tokens over the wardens' share. Hazards are unchanged. The receipt lines concerned carry `detail.lasting` and `detail.lastingRank`.
- An affinity pickup pays the resource premium (#1043): its base, expression, range, intensity, mana and mana regen are charged at the `resource_*` prices (1.5 times an actor's, rounded to whole tokens, so a mana point goes from 1 to 2), as its vital grants already were. A level with affinity pickups is dearer, and one built close to its budget can be refused; no bundled scenario or simulation is. A caged pickup is harder to break out, because a cage is as tough as its loot is dear.
- A character sheet opened from a spec with `equip=` keeps the affinities it leaves out in the pack, as `agon create` does (#1052). A free slot used to take them, so saving and reopening a character could equip something the player had packed. A spec without `equip=` still fills every slot.
- A level whose placement is too hard for the solver is refused with `solve_limit_reached` (#1004). It ran for minutes, or never ended. The limit counts work, not time, so a level that builds on one machine builds on all.
- `agon replay` takes the seed from the `run-proof.json` beside the tick frames when `--seed` is not given (#925). It used 0.
- `tick-frames.json` and `bundle.json` are written without indentation (#1016), about 60% smaller on big levels. The values are the same.
- A tick's `summarize` frame in `tick-frames.json` holds that tick's telemetry record only, not every earlier one again (#968). A 250-tick run of one test level writes 8.6 MB instead of 26.2 MB.
- Ticks on big levels are faster (#361): about 30% less time per tick on a 210x210 test level with 1,100 actors. Results are the same.
- Four default messages no longer name a terminal key (#1001): `rejection.NoActiveAffinity`, `take.stillStanding`, `level.last` and `relevel.equipFirst`. `REJECTION_MESSAGES`, `rejectionMessage()` and `takeRefusal()` follow. `createGame()` keeps the old words through `TERMINAL_MESSAGES` (new on `/terminal`), since it is the terminal's; a client with no keys that runs it passes `messages: DEFAULT_MESSAGES`.
- The `agon_create` schema, the harness author schema (`HARNESS_AUTHOR_PARAMETERS`) and `buildHarnessDesignPrompt` say that a delver the player moves needs `user_controlled`, and that a warden an AI is to control during play needs `ai_controlled` (#969).
- A level won without leaving it, such as by a `survive` objective, now ends there (#893). `advance` stops with `stoppedBy: "won"`; the game controller refuses further turns (`reason: "won"`), says `level.won`, and `next_level` goes on; with `carry`, the character as it stands arrives in the next level. Before, play went on and the next level could not be reached without the exit. A client that waits for `status.exited` to offer the next level should test `endedBy`. Older saves still resume.

### Changed (rules)

- With solver decisions on, an actor following a strategy, an order or a goal chooses only between the actions that goal proposes (#1142). It could pick a wait or a stray step instead, and without `attacking` or `defending` the strategy's cast ranked last.
- Actors that want the same tile no longer get it in name order (#1138). When they meant to do the same kind of thing last turn, a coin from the run's seed decides who chooses first, so a replay still matches. A recorded play session with such a tie plays out differently.
- A cast is no longer wasted because another cast moved its caster first (#1164). If the target was in reach where the caster stood when the turn began, the cast leaves from there. Some evenly matched fights could never end: the defender shoved the attacker out of its line every turn, and the attacker paid for casts that hit nothing. A caster that is downed first still loses its cast. Between equals the side that stood still now tends to win, since both sides land their casts and walking in costs the stamina that decides who strikes first. `turn.casts` entries carry `from` when a cast left from a cell its caster had been shoved off. Recorded runs and play sessions with such a shove play out differently.
- An actor following a strategy, a standing order, escort duty or a goal it adopted takes its place in the turn by what it does, as a commanded one does (#1132). Its casts used to resolve last unless it was also `attacking` or `defending`; its steps are now classed the same way, so one that closes on a hostile resolves earlier. A recorded run that depends on the old order plays out differently.
- A `goal_oriented` or `strategy_focused` actor breaks a barrier of the cage round a chest it is after when no way leads to it (#1161): for a level's `collect` objective, once no room is left to search, or for a `take` it was ordered. It gave the chest up. Cages of other chests are left alone. Saves with such an actor on such a level replay differently and are refused.
- A `goal_oriented` or `strategy_focused` actor that walks out by itself first takes on the level's required objectives (#1118): it searches the rooms for what it is to defeat or collect, gives up what it cannot find or do, and then leaves. It used to walk straight out and lose the level. Saves with such an actor on a level with objectives replay differently and are refused.
- A `reflexive` actor flinches once from each field that harms it, then plays on for eight turns (#1120). It used to pace at the edge of a harmful field on its way, or stand in it, and never leave the level. Saves with such an actor replay differently and are refused.
- Actors that do the same kind of thing in one turn no longer go in name order (#1129). First comes a caster its target could not see when the turn started, then whoever has more stamina, then a coin from the run's seed, so a replay still matches. A recorded play session with such a tie plays out differently.
- An actor walking to the exit by itself goes round harmful fields when that costs up to four more steps, and rests after leaving a lethal one until its health is full or stops rising (#1109). It walked straight through, or stepped in and out for ever. Saves with such an actor near a harmful field replay differently and are refused.
- The `ping_pong` and `random_walk` patrol patterns are gone (#1111). No level could be authored with them; `random` does what `random_walk` did. An older level that names one still loads, and its patroller walks the circuit.
- An escort that loses sight of its ally goes on the way it was heading for up to 8 turns (#1108). It stopped at the first corner, even with a lit ally. An escort standing in a doorway its ally needs also gets out of it.
- A commanded actor (`user_controlled`, `ai_controlled`, or any actor given a command) takes its place in the turn by what it does (#1128): a cast at a hostile in reach, or at a named actor the caster cannot see itself, resolves with the other casts, before movement. It used to resolve after every other actor, so a computer-played attacker always struck first. A recorded play session that depends on the old order plays out differently.
- An escort steps aside when it and others wall in the ally it follows (#1107). A computer-controlled leader with three minions often never moved. Saves with an escort replay differently and are refused.
- `stealthy` and `friendly` no longer walk a `stationary`, `patrolling`, `random` or `escorting` actor to the exit (#1110). They only rank the steps the mobility motivation offers. An escort, such as a minion, whose ally has left the level now stays in it. With `exploring`, or with no mobility motivation, nothing changes. Saves with such an actor replay differently and are refused.
- A `goal_oriented` or `strategy_focused` actor on its way to an exit it adopted casts at a hostile in reach, if its posture fights, and takes the loot beside it, without leaving its route (#1121). It used to walk past both.
- An actor that can leave by the exit stops for useful loot beside it when no hostile is in reach and no field wounds it (#1115). It used to walk past, however hurt. Wardens take loot only when they have nothing else to do, as before. Saves with loot on an actor's way replay differently and are refused.
- An emit or draw field doubles against an opposite slot, and corrode's against a structure, at every distance, as a cast does (#990). Before, a field's harm was capped at its own strength, so within about half its reach the doubling was partly or wholly lost.
- An emit or draw field reaches a barrier that blocks sight, and stops there (#991). Harmful fields wear a barrier down, fortify's emit repairs it, and draws steal from it. Before, no field touched one. What a barrier hides, and what can be seen of it, is unchanged.

### Deprecated

- A name importable from two entries now has one home, and the other is a deprecated alias (#822): the control names on `/terminal` (home `/client`), `HELP_LINES` and `WATCH_HELP_LINES` on `/client` (home `/terminal`), the resource bundle and sprite names on `/client` (home `/skin`), and the vocabulary on `/skin` (home `/vocabulary`). Nothing is removed. The list is in `docs/engine-api.md` under "One home per name".

### Fixed

- An actor following a goal walks over a fallen actor (#1118). It waited behind the body for good when that was the only way. A cast made for a goal by an actor without a fighting posture resolves with the other casts, so it is no longer pushed out of range first.
- A `goal_oriented` or `strategy_focused` actor carries out the goal it adopts by the rules of the motivations it came from (#1092): it leaves lethal fields, sets its range to its target, lets go of a target its casts take nothing from, and turns on whoever holds its way. It used to wait beside such a target for good. A warden no longer adopts the exit it cannot use.
- An ordered or authored goal that fights (`defeat`, `guard`, `take`) does so by the same rules as an attacker (#1093), so a water or dark push fights on. It used to cast once and wait. Goals report `stalled` with the new reasons `no_effect`, `no_step` and `cannot_exit`.
- A minion returns to its leader once an order is finished, stalled or ignored, and a thinking actor adopts goals again after one (#1094).
- A tactic that names a slot is passed over when mana does not cover the cast or it does not reach the target (#1095).
- A `patrolling` actor walks a full circuit of its room (#1105). With a barrier on the edge, as on every generated level, it stepped back and forth between two cells. Saves with a patrolling actor replay differently and are refused.
- Tactics that ask for more things than a small level has tiles for are shortened, and `placementReport` says so (#1041). The whole level was refused, `--tactic auto` included.
- `agon create` lists a vital regen written as 0 in `vitalsReport` when it raises it to 1 (#1018). It raised it without saying so.
- `agon create` with the `retinue`, `boss_room` or `auto` tactic builds large levels in seconds (#1004). One four-room level took over five minutes. Levels come out the same.
- `agon run --vital-default` sets only the vitals it names, and only on actors that have them (#1026). It also reset the ones it did not name: mana and stamina to 0, durability to 1.
- The status line (`screen({ parts }).status` and the terminal) no longer says `Mind the traps` when every hazard in sight only restores (#989).
- The winnable check settles levels where a field slowly wears down a barrier (#1066). Most of them came back `deferred`, so `--require-winnable` refused some that can be won, and the report did not say why the others cannot.
- `agon run --actor` and `--tile-barrier` change only the actors they name (#1039). They raised the vitals of every trap and pickup in the level, up to ten times. An actor moved with `--actor` keeps its vitals too.
- `agon run` with an override charges only for walls the override adds (#1078). It also charged for the furniture and cage walls the build places for free, so a level well inside its budget was reported over it: a 159-token level read as 768.
- `agon run` with an override keeps charging for each actor's temperament, and files hazards and pickups under their own share of the budget (#1069). The new receipt left temperament out and filed both under wardens.
- In a browser (`agon play --web`), Shift+arrow sprints as it does in the terminal, and `--record` writes the game (#1062). It stepped, and no file was written.
- A game kept in a session file (`agon play-session`, `agon_play_*`) reopens on the level it has reached (#1061). After going on to the next bundled level, the next call reopened the first one, played the later level's moves on it and saved that.
- `agon run --actor` and `--tile-barrier` work on a level with minions (#979). Each minion keeps its leader, its escort and its role.
- No barrier is built on a `minefield`'s safe line (#1027). A pickup's cage or a divider could close it. A warden may still stand on it.
- The `torch`, `shrine` and `minefield` tactics no longer ask for a tile that is already taken, such as the spawn or exit tile, which refused the whole level (#1002). `--tactic auto` failed this way in every small one-room level tried.
- `agon replay` no longer reports `match: true` for a run it did not reproduce (#1010). It compared only how many effects each frame had; it now compares actions, refusals, effects and the board, and `firstMismatch` names the tick and the first field that differs.
- `agon diff` reports when two runs diverge and the damage each actor took (#1012). It said "no divergence" for any two runs of the same length with the same number of effects, and always 0 damage. It also gives each actor's `finalVitalsA` and `finalVitalsB`; `vitalsA` and `vitalsB` are still the starting ones.
- A creeping field or a cast trail harms at its own strength (#1014). An older, weaker one of the same caster and kind weakened every other. A field of the opposite kind no longer puts a creeping field out through a wall. Both keep harming after their caster unequips the affinity or spends its last charge; they were drawn and did nothing.
- An actor whose move was refused can wait next turn even when `wait` was its first candidate (#1000). An escorting minion could try the same blocked step for ever.
- When the way to the exit is held or sealed, an actor walking there goes to the nearest open cell facing what holds it and waits (#1113). It used to pace between two tiles for the rest of the run.
- An actor with no other way open steps diagonally between two others, as the rules allow (#1147). Since the change above it waited beside them.
- A fighter that is also walking to the exit draws a weapon from its pack, or sets its range, when a hostile is in reach (#1114). It used to walk off.
- A delver's striker minion strikes a hostile within two tiles of it (#1117): it has `strategy_focused` in place of `goal_oriented` and starts with the `guard-the-leader` strategy. It still takes orders. Its motivation costs more, so a level or character with a striker costs more.
- An actor that fights breaks off at a quarter of its health or less (#1119): one that can leave goes for the exit, a warden steps away and rests until half healed. Cornered, it fights. Guards that hold their position, and wardens that do not regenerate, never retreat. It used to fight on until defeated.
- An actor walking to the exit breaks a barrier that shuts the only way out, if it holds a cast that can (#1116). It used to wait there for ever.
- An actor with a restoring push heals an ally in reach that can use the whole heal, on its own, support minions included (#1117). It used to need a strategy or an order.
- An attacker keeps at a target its own push or pull knocked out of its sight: it walks to where that cast sends it (#1102). It used to forget the target and stand still.
- An attacker that holds no attack it could ever pay for no longer walks up to a hostile (#1141), except with runtime decisioning on. It paced beside it and never left.
- A thinking character that also defends casts back at a hostile in its reach instead of walking on to the exit (#1096).
- An attacker with an emit or draw stays where that reaches its target when it has nothing to cast (#1103). It used to walk back and forth beside it.
- A `friendly` character remembers where it last saw its ally and goes back there (#1099). In the dark it used to lose its ally at the first gap and leave alone.
- A guard that the `ambush` tactic seats no longer takes the loot it guards (#1097). `InitialState` gains an optional `baits` map from guard to loot. Other wardens loot as before.
- A warden with only `exploring`, `stealthy` or `friendly` to move it walks the edge of its own room (#1098). It used to stand still, because all three walk to the exit and a warden cannot use one.
- A `stealthy` or `friendly` character casts back at a hostile whose cast struck it last turn, when that hostile is in reach (#1098). It used to take hits without answering. It still never starts a fight.
- An actor no longer casts a growth, fortify or light pull that would take nothing: the vital it fills is full, and paying for the cast does not make room in it (#1100). Only light fills mana, which casts are paid from, so a light puller still starts at full mana. An attacker with nothing else to throw turns to its other motivations until it is short again.
- A cast that names an actor strikes that actor when it shares a tile with a trap or a resource, or stands on the caster's own (#999). It struck whichever id sorted first, or the caster. Saves with such a cast replay differently and are refused.
- A tick's `emit` frame in `tick-frames.json` holds its telemetry once (#1006). From tick 2 on it held it twice, and the second copy could miss a defeat.
- The legal-command list (`agon play-session legal`, `agon_play_legal`) agrees with core about traps, pickups and diagonal sprints (#1007): it offers a step or sprint onto a trap or a pickup and says what is there, offers a diagonal sprint only with the stamina for it, and marks a sprint `unseen` when either cell is out of sight. A refused diagonal sprint now names its real cost, and the terminal's "Move costs" line shows it.
- A resumed or replayed game keeps what the saved one knew (#1008): `inspect` readings with their age, watched readings and `lastSeen` markers. They were lost on every call of a CLI or MCP game. Sight is now noted for each party member after each tick, not when a client draws. Every logged turn names its seat; captures without one replay as before.
- A game with a seat change before a multi-actor tick (`actTick`, `agon_play_tick`) resumes to the same state (#1023). The tick now logs who was seated; the CLI and MCP game no longer moves the wrong party member between calls. Saves from before the fix replay as they did.
- The play view contract (`PLAY_VIEW_ACTOR_FIELDS`, `PLAY_VIEW_PLAYER_FIELDS`) lists every field the view carries (#1031): `revealed`, `affinityOff`, `affinityUnpayable`, `tokenCost`, `pickup` and `minionRole`. An actor's `vitals` and `affinities` are now listed as optional, because under fog they are absent while its `revealed` is 0. The view itself is unchanged.
- The legal-command list offers a move through a barrier the seat raised itself, which core allows, and no move to a seat that cannot move, such as a trap an AI drives (#1044).
- `agon play`, `agon play-session` and the drawn runs of `agon tick` work in the published package (#994). The terminal client they start, and its bundled levels, were not in it.
- The installed `agon` command runs when npm links it (#988). `npx agon ...` and `node_modules/.bin/agon ...` exited 0 without doing anything.
- `@agon-engine/engine/ui-ascii/character-cli.mjs` loads and runs (#988). The built file had two shebang lines, and it also started the terminal client.
- A process that builds many levels no longer runs out of solver memory (#1017). The MCP server stopped answering after about 180 `agon_create` calls, and a hard placement could crash, hang, or answer differently for the same level and seed.
- The MCP tick tools (`agon_show_state`, `agon_tick_forward`, `agon_tick_backward`) find every run and scenario made in the session, whatever directory it was written to (#1013).
- MCP tools refuse an argument their schema does not name, instead of dropping it and answering `ok` (#1011). Schemas no longer offer arguments their command ignores: `dryRun` on `agon_configure`, the planner's fields on `agon_llm` and `agon_ollama`, and `out`, `createdAt` or `runId` where they did nothing. A vitals object keeps its `current`.
- `agon sandbox-move` (`agon_sandbox_move`) refuses a step into another actor (#1025), as a run does. It wrote a level that no longer loaded.

### Known issues

- A duel between a fortify attacker and a corrode defender can go on for ever: each heals what the other does (#1168). Earlier versions do the same.

## 0.15.0

### Added

- `boss_room` tactic (#983): `agon create --tactic "boss_room;minions=2;bypass=true"` and `agon_create` `tactics`. It makes one room larger than the others and seats the dearest warden in it, with the minions, hazards and loot asked for; `bypass=true` adds a way to the exit that avoids the room. Its `placementReport` row has `avoidable`. A level that does not ask for it is unchanged.
- `maze` tactic (#985): `agon create --tactic "maze;loops=3;dead_ends=2"` and `agon_create` `tactics`. It adds winding halls, so there is more than one way through a level; its `placementReport` row lists the rooms that are `avoidable` and those that are `mustPass`. `--tactic llm` offers it; `--tactic auto` never picks it. A level that does not ask for it is unchanged.
- Room role `centre` (#983) in `--place` and every tactic's `room=`.

### Changed

- `--tactic llm` (#983) tells the model each warden's id, affinity and token cost, and accepts `true`/`false` in a tactic's params. `--tactic auto` adds a boss room to about two thirds of its mixes that have no retinue and a warden to spare, so those seeds build a different level.
- Rebuild levels to get the fixes below. Levels built with 0.14.0 still load.

### Fixed

- A `minefield` in the entry or exit room no longer tries to seat a hazard or its reward on the spawn or exit tile, which refused the whole level (#985).
- A pickup in a one-tile doorway no longer keeps a cage that seals the exit (#982). Those levels lose that cage when rebuilt; every other level is unchanged.

## 0.14.0

### Changed

- Emit and draw upkeep (#901) is twice the matching cast at the same range and intensity: `2 x base x intensity^2 x range x (range + 1) / 2`, with the kind's push base for an emit and pull base for a draw. It was `2 + range + intensity^2` for every kind. Hazards, torches and the `sneak`, `lantern-bearer`, `scout`, `spellward` and `shadowblade` recipes are retuned to afford it.
- A resource built with an affinity offers it on the floor (#970): `view().loot` lists it while the resource is intact, and taking it adds its authored stacks. A defeated actor still gives one stack.
- An affinity taken from the floor carries its own mana (#971): its casts and upkeep spend that charge, not the actor's mana. `manaRegen` refills it; without regen it is gone once it cannot pay for another use.
- Rebuild levels when you upgrade. Existing levels still load, without the new fields. Engines before 0.14.0 refuse levels built with this one. A save made on an earlier engine is refused on resume when these rules change how it replays.

### Added

- `tokenCost` (#976): the tokens spent on an element, on `view().player`, `view().actors`, `view().hazards` and every `buildBoardFrame()` entity, so a client can pick an image by power. It is the total of the element's receipt lines, fixed when the level was priced; a minion's is its own. It is absent when unknown (a level built before this release, a raised barrier). `InitialStateArtifact.presentation[id]` carries it, optional.
- `pickup` (#977): what a pickup in sight holds, on `view().actors` (resources), `view().lootBodies` and `buildBoardFrame()` entities: `{ yields: "vital", vital, permanence, spent }` or `{ yields: "affinity", affinity, expression, spent }`. `spent` is true when nothing is left to take. `elementKeyFor({ ...entity.sprite, ...entity.pickup })` names its art.
- `minionRole` (#977): `"shield"`, `"support"` or `"striker"`, on `view().player`, `view().actors` and `buildBoardFrame()` entities, for minions a retinue composed. `InitialStateArtifact.presentation[id]` carries it, optional.

## 0.13.0

### Changed

- Harness (#953): a proposal now adds to the committed level. `replaces` (`"level"` or a committed `changeId`; `propose --replace`, MCP `replace`) starts over. `HARNESS_REPLACES_LEVEL` is exported from `@agon-engine/engine/harness`.
- `agon harness commit` and `run`, and the MCP tools, answer with `receipt.budget` (totals by category) in place of `receipt.budgetReceipt`; `--full-receipt` / `fullReceipt` returns every priced line (#955).
- Harness loop (#940): a build the dry run refuses uses none of the build attempts and is marked `free` in `turns`; the final check is off by default (`--final-check`); the `agon_validate` loop tool is gone; after two check-only rounds the next must build.
- Sight (#937): walls are as lit or as dark as the floor they face, so lit spaces show their walls and dark fogs and forgets them. In the overlay model and the terminal, light adds no tint: a cell only light reaches has `alpha` 0.

### Added

- Harness provider `claude-code`: the signed-in `claude` CLI, for a Claude plan without an API key (#940).
- Tactics take a room by role (`entry`, `exit`, `between`) as well as by id, and `kind=` themes ambush, retinue, minefield and shrine (#949, #956).
- `agon recipes --kind tactic` and the MCP catalogue list each tactic with its price per affinity kind (#956).

### Fixed

- `vitalsReport` names only vitals the author wrote (#939).
- The default player seat is never a barrier, hazard or resource (#951).
- The authoring tool docs list the fields the parsers accept (#950, #952, #954).
- The harness summary counts hazards and resources (#955).
- The harness author host hosts the solver adapter (#948).

## 0.12.0

### Added

- `@agon-engine/engine/harness` (#931): a harness session with four verbs (`observe`, `propose`, `validate`, `commit`) over the authoring path, the artifacts `agon/HarnessChange`, `agon/HarnessVerdict` and `agon/HarnessReceipt`, and the agent loop (`runHarnessAgent`) with a provider of the person's choice (`createOllamaHarnessProvider`, `createClaudeHarnessProvider`, `createRecordedHarnessProvider`). The loop moved here from agon-ops' agent mode; its defaults are agent mode's.
- `agon harness observe|propose|validate|commit|run|end` and the MCP tools `agon_harness_observe`, `agon_harness_propose`, `agon_harness_validate`, `agon_harness_commit`, `agon_harness_run` (#931).
- Harness knowledge levels (#932): `createHarnessSession({ knowledgeLevel, play })` reads a live game as `designer` (the whole level), `director` (what the player has seen, plus `signals`: turns, vital bands, kills, losses, ticks without a step) or `seat:<actor>` (one actor's fogged view). The level is chosen at open, kept in the save and recorded in `runHarnessAgent`'s `log.knowledgeLevel`; `parseHarnessKnowledgeLevel` reads one. `observe()` also returns `budget`, and `game` (view, events since the last look) when a game is attached. A play session reports `fogged`.
- Harness injection (#933): an `inject` change (`{ op: "add", element, spec, at, revealOk?, why? }` or `{ op: "remove", actorId }`) adds one warden, hazard or resource to a live game, or takes off one the session added. Open the session with `injection: { grade, minTicksBetween?, maxLive? }`: the player's difficulty grade grants the pool (`levelGradeInjectionPercent`). The verdict names its `fairness` checks; the receipt carries `price` and `appliedAtTick`, and a removal's has no budget receipt. `observe()` reports `budget.injection` and `injection_applied` / `injection_refused` events (a refused one is refunded). `HARNESS_INJECTABLE_ELEMENTS` lists what may be added.
- Live games (#933): `playSession.inject()` and `injections()`; the turn events and battle log gain `arrive` and `withdraw` (`TURN_EVENT_KINDS` grows, first in a tick). A party member that does not see the cell reads them without who or where. `debugView()` adds `terrain`. Core's actor registry gains `addActor` and `withdrawActor`.
- Harness live prototypes (#934): two more change kinds. An `order` (`{ actor, goals, why? }`) gives a `seat:<actor>` session's own actor a standing order, the strategy `agon_play_order` takes; it costs a turn, as for a player. A `lore` beat (`{ passage, why? }`) tells the player one passage of the story the session holds (`createHarnessSession({ lore: { passages, maxBeats?, minTicksBetween? } })`, each `{ id, text, about: { kind: "role" | "affinity", ref } }`): free, allowed only at the `director` level, once, about something the player's view shows, and rationed. `observe()` reports `lore: { told, available }` (only passages the player has earned). `liveHarnessTools(mode)` and `LIVE_HARNESS_MODES` give a model the tools of a director, storyteller or strategist, and `buildHarnessLivePrompt` its prompt. A loop tool may name its `changeKind`, and the policy `requireTool: false` lets a round pass. The #681 dungeon-master driver is replaced by `scripts/testing/play-sim-harness.mjs` (local, never a merge gate).
- `contentIdOf` and `canonicalizeArtifact` (#921): a stable `sha256:` id for any JSON artifact, from `@agon-engine/engine/harness`.

- Releasing is automatic (no API change): merging a PR that bumps the engine `version` publishes `@agon-engine/engine` and tags `v<version>` (`publish-engine.yml`). The manual tag step is gone.

## 0.11.1

### Fixed

- A mover whose `vitals` spec names no stamina vital is no longer refused (#920); the movement floor gives it a stamina pool. A stamina vital that is written and conflicts is still refused.

## 0.11.0

### Added

- The play view contract (#822): `PLAY_VIEW_VERSION`, `PLAY_VIEW_FIELDS`, `PLAY_VIEW_PLAYER_FIELDS`, `PLAY_VIEW_ACTOR_FIELDS` and `PLAY_VIEW_STATUS_FIELDS` from `@agon-engine/engine/vocabulary`. They list which fields of `session.view()` are public, which are always present and which come and go; a test pins them against a live view, so a field cannot change without this list and the changelog changing too.
- The budget receipt lists a level's objectives as zero-cost `objective` lines (#893); totals and status are unchanged.

## 0.10.0

### Changed

- A same-kind `draw` now absorbs an incoming push or emit only up to its own magnitude (intensity squared), the way a same-kind slot resists (#831); the rest lands. Only a lit draw absorbs: one that is off, exhausted or dormant takes nothing. Before, any equipped same-kind draw turned the whole hit into mana for free (#900). Affects casts, fields and the forecast alike.

## 0.9.2

### Fixed

- `agon create` no longer refuses a mover whose stamina pool covers one move but whose regen was left at 0 (the MCP argv builder writes an omitted regen as 0); the movement floor fills it (#918).

### Added

- Torch tactic params `burn=<turns>` (default 2, unchanged) and `sustain=1` (regen pays the upkeep, so a woken torch stays lit) (#917).

## 0.9.1

### Added

- Torch mount on the client model (#915): `fixture` (`"wall"` or `"standing"`) on `view().hazards` entries and on `buildBoardDrawModel(view).entities` for a light fixture, so a client paints a sconce or a brazier without guessing from neighbouring walls. Absent on anything that is not a fixture. Additive.

## 0.9.0

### Changed

- Pocket lantern (#907): a blank `createCharacterSheet()` starts with `light:emit` 1x1 equipped (`DEFAULT_DELVER_LANTERN`); `lantern: false` or unequipping opts out, and a written spec is never given one. Changes what a blank sheet opens with (about 47 tokens more); additive option.

## 0.8.0

### Added

- Hybrid fog memory (#905): `fogMemory` also takes `"structure"` (`FOG_MEMORY.STRUCTURE`, exported on `/client`): out of sight, walls stay `REMEMBERED` with their masks and every other cell returns to `UNKNOWN`. `true` and `false` are unchanged. Additive.
- Torches (#906): the `torch` tactic (`agon create --tactic "torch;wall=2;standing=1"`, `tactics` on `agon_create`) adds cheap light fixtures priced from the hazard share. `torchActivation` on `createGameController` / `createPlaySession` is `"proximity"` or `"room_enter"`; omitted, torches are always on. Actor records may carry `fixture` and `dormant`. Additive.

## 0.7.0

### Added

- Sparse floor decor (#884): draw-model `floor`, `spawn` and `exit` cells carry `decor`, `null` or a slot 0..`FLOOR_DECOR_COUNT`-1 (4 slots), beside the quiet `floorVariant`. The grid is cut into 4x4 blocks and each holds at most one decor in its inner 2x2 cells, so decor is never denser than one per 16 cells and no two decor cells touch, even diagonally. It is a function of the true grid position and the level seed, so it is the same under fog and in any window crop, and it is hashed apart from `floorVariant`. `view().floorDecor` is the grid (null in unknown cells). `FLOOR_DECOR_COUNT` is exported on `/client`. Additive.
- Actor facing (#898): `view().player`, every actor in `view().actors` and each draw-model entity from them carry `facing` (`north`, `east`, `south` or `west`) and `moved` (true when the actor stepped during the latest command). Facing is the last step, so standing still keeps it; before any step it is `south`. A step takes the axis it moves farther along and a perfect diagonal takes the horizontal one. The play session reads the Annotator's `move` entries, so a replay or resume reads the same. `FACINGS`, `DEFAULT_FACING` are on `/vocabulary`. Additive.
- `createGameController().frame()` has `events`, the turn events of the same call as `state().events` (#895), as the docs already said.

## 0.6.0 and 0.6.1

- Actor facing (#898): `view().player`, every actor in `view().actors` and each draw-model entity from them carry `facing` (`north`, `east`, `south` or `west`) and `moved` (true when the actor stepped during the latest command). Facing is the last step, so standing still keeps it; before any step it is `south`. A step takes the axis it moves farther along and a perfect diagonal takes the horizontal one. The play session reads the Annotator's `move` entries, so a replay or resume reads the same. `FACINGS`, `DEFAULT_FACING` are on `/vocabulary`. Additive.
- `createGameController().frame()` has `events`, the turn events of the same call as `state().events` (#895), as the docs already said.
- Carrying a character, step 3 (#868): `session.characterState({ meta })` (once the player has left) and `createPlaySession({ arrivingCharacter })` carry the player's character into the next level, with the Allocator's `character_arrived` finding in `pricingReport`. A capture records `characterStateId` and replay refuses a different character. `createGameController({ carry: true })` carries on each next level (default off, so levels play as authored) and `arrivingCharacter()` returns it for a save. Additive.
- Carrying a character, step 2 (#868): the Allocator prices a character carried in from the last level against the seat the level was priced for (`priceArrivingCharacter`, on the Allocator controller): a `character_arrived` finding with both prices and the difference, or `character_unpriced`. Report only; the level is not rebalanced. Additive.
- Carrying a character, step 1 (#868): `agon/CharacterState` v1, the player's character as it leaves a level. The Configurator writes it (`characterStateFromActor`) and seats it in the next level (`seatArrivingCharacter`): holdings carry, vitals refill, one-level grants come back off. Nothing calls it yet. Additive.
- Level objectives, step 4 (#867): `agon create --objective "kind=defeat;role=warden"` (repeatable; `objectives` on the `agon_create` MCP tool) authors them, and the Configurator refuses an objective the built level cannot satisfy (no such actor or role, too few holdings to collect). `parseObjectiveSpec`, `checkLevelObjectives` and `withLevelObjectives` are on the Configurator controller. A level built without `--objective` is unchanged. Additive.
- Level objectives, step 3 (#867): `session.status()` (and so every turn result and `view().status`) gains `outcome` (`playing`, `won`, `lost`) and `objectives`, as the Moderator judges them for the level's player. `exited`, `atExit` and `defeated` keep their meaning, and a level with no objectives reads `won` exactly when the player has left. The session does not stop on its own when a run is won by another objective; the client reads `outcome`. Additive.
- Level objectives, step 2 (#867): the Moderator judges them. `evaluateLevelObjectives` (Moderator controller) returns each objective's state (`open`, `met`, `failed`, with `progress` where it counts) and the run's `outcome` (`playing`, `won`, `lost`) from facts only, so a replay reads the same. With no objectives that is won on exit, lost on defeat. Not yet wired into the session. Additive.
- Level objectives, step 1 (#867): SimConfig may carry `objectives`, a list from a closed vocabulary (`reach_exit`, `defeat`, `survive`, `collect`, `escort`, `within`), each `{ id, kind, params, required }`. Absent means one required `reach_exit`, so every existing level is unchanged. `OBJECTIVE_KINDS`, `OBJECTIVE_STATES` and `OBJECTIVE_HOLDING_KINDS` are on `/vocabulary`. Evaluation and the session report follow. Additive.
- Turn events (#864): every turn result that has `cues` (`act`, `actTick`, `order`, `advance`, `autoTick`) also has `events`, what happened in its ticks as data: `move`, `cast`, `field`, `vital`, `take`, `defeat`, `exit`, each with `tick` and `seq`. The Annotator derives them; the session filters them like the cues. `vital` events carry numbers and reach only the seat's own side. `session.eventsSince(seq)` and the controller's `frame().events` give the same list. `TURN_EVENT_KINDS` is exported on `/vocabulary`. `agon/BattleLogEntry` gains the `move` and `vital` events, which the worded battle log and the cues leave out. Additive.
- Fog that returns when you leave (#858): `createPlaySession({ fog: true, fogMemory: false })` (and `createGameController({ fogMemory: false })`) shows only what is in sight now. Every other cell is `UNKNOWN`, with no `REMEMBERED` board, so only base sight (adjacent cells when unlit) and light emit reveal tiles, and a lit cell turns back to fog once the light is gone or out of sight. The session still keeps what was seen for the rooms notebook. Default `true`, so behaviour is unchanged unless a client opts in.
- `examples/minimal-game/` (#869): the smallest complete game, authoring a level with `authorLevel`, playing it with `createPlaySession` and printing the board, importing only the published entries. The suite runs it. No API change.
- Player wording as data (#865): every controller sentence has an id in `MESSAGE_IDS` with today's English in `DEFAULT_MESSAGES`; `createGameController({ messages })` overrides templates and `frame().messageData` lists the `{ id, params }` behind `message`. `formatMessage` words one. Data twins `rejectionMessageData`, `battleLinesData`, `allyWarningData`, `vitalChangeData`, `takeRefusalData` sit beside the string functions, whose output is unchanged. Additive.
- Save and resume (#863): `session.save({ meta })` returns an `agon/PlaySave` (capture, level ids, `ENGINE_VERSION`, state digest, tick, status), and `resumePlaySession({ simConfig, initialState, save })` replays it, throwing `PLAY_SAVE_WRONG_LEVEL` or `PLAY_SAVE_STALE`. The game controller gains `save(meta)` and a `resume` option. `resumePlaySession`, `validatePlaySave`, `PLAY_SAVE_SCHEMA` and `ENGINE_VERSION` are exported on `/client`. Additive.
- The package installs an `agon` command (`bin`, built with a shebang) and ships a README that says which entry to import (#822). No API change.
- `@agon-engine/engine/authoring/browser` (#846): `authorLevel`, the character sheet and the recorded solver adapter with no Node builtin in the import graph, so a browser bundle can import them. `/authoring` is unchanged and still adds the playtest catalogue, which a Node build script uses. Additive; a test bundles the entry for a browser and fails on any `node:` import.

### Removed

- The seven unused persona `contracts.ts` files (#861, 497 lines, imported by nothing). A persona no longer requires one; `contracts.ts` is out of the controller-only boundary's public files. Not part of the public API.
- `agon workflow` and the `agon_workflow_*` MCP tools (and the MCP resources they served), with the whole `AdaptiveWorkflowAgent` control plane, its artifact schemas, model-provider adapters and benchmark tool (#870). Nothing in play, authoring or the public engine entries used them. `agon llm` is unchanged.
- The sandbox WebSocket bridge: the `agon_push_to_ui` MCP tool, `AGON_SANDBOX_BRIDGE_PORT`, and the optional `ws` peer dependency (#859). No client uses them since the web UI moved to Primordial. `agon_sandbox_*` tools are unchanged and still write their artifacts to disk.
- The browser CLI worker, level-builder worker and the browser LLM, IPFS, blockchain and z3 adapters (#859). The recorded solver adapter and `authoring/browser` are unchanged.
- The `ui_cli_equivalence` recipe is no longer scaffoldable by `agon_test_scaffold` (#859); its browser half is gone.

## 0.5.1

### Added

- Floor face variants (#854): draw-model `floor`, `spawn` and `exit` cells carry `floorVariant` (0..`FLOOR_VARIANT_COUNT`-1, 8 variants), a stable per-cell index from the cell's position in the true grid and the level seed, independent of sight and the window crop. `view().floorVariants` is the grid (null in unknown cells). `FLOOR_VARIANT_COUNT` is exported on `/client`. Additive; ASCII output is unchanged.
- Wall blob connectivity for 47-face atlases (#829): draw-model wall cells also carry `wallBlobMask` (0..255, reduced 8-neighbour bits `WALL_BLOB_BITS` = N 1, NE 2, E 4, SE 8, S 16, SW 32, W 64, NW 128) and `wallBlobSlot` (0..46, index in `WALL_BLOB_MASKS`, ascending). Same true-grid derivation as `wallMask`, but outside the level counts as wall and a diagonal counts only when both cardinals beside it are wall. Frame windows keep full-level values, fog cells carry none. `view().wallBlobMasks` is the grid. `WALL_BLOB_BITS`, `WALL_BLOB_MASKS` and `wallBlobSlot` are exported on `/client`. Additive; `wallMask` and ASCII glyphs are unchanged.

## 0.5.0

### Changed (rules)

No API change. These change prices and mana costs, so levels and characters built on 0.4.0 price differently.

- A harmful kind whose primary vital is health, which is decay today, pays 3 mana a tier for a push or pull where every other kind pays 2 (#833), because its hits go past armour. Emit and draw cost what they did. The `archer` recipe's decay push drops from range 5 to 4 (still 120 mana a shot) and the `leech` recipe's mana rises from 30 to 36, so each can still pay for its cast.
- Mana regen is priced linearly at 3 tokens a point (#834); it was n² like the other regens. Regen 1 costs 3 (was 1), regen 3 costs 9 either way, and anything above is cheaper: regen 18, which casts intensity 3 every turn, costs 54 instead of 324. Health, stamina and durability regen are still n². Every actor carries at least 1 mana regen, so the cheapest actor costs 2 tokens more and minimum level budgets rise with it; recipes that lean on mana regen cost less (`glass-cannon` 432 → 362, `wellspring` 475 → 405 as delvers).
- The 21 configuration recipes are retuned into one price band after the two changes above (#841): every recipe costs 420 to 460 tokens as a delver (they ran 279 to 463). Fifteen recipes gained vitals and mana regen in what they are for; none changed its affinities, ranges or intensities. `scout`, `sneak`, `lantern-bearer` and `watcher` now regenerate enough mana to keep their field lit.

## 0.4.0

### Added

- Five named entry points (#828), which are now the way to import the engine: `@agon-engine/engine/client` (play session, game controller, intents, messages, board frame, HUD and overlay models, window size), `/authoring` (`authorLevel`, character sheet, recorded solver adapter, playtest catalogue), `/skin` (palette, element visuals, board sprite pixels, resource bundle with dressing and element art), `/vocabulary` (affinity kinds and expressions, vitals, motivations, sound cues) and `/terminal` (the reference terminal client). Each only re-exports and its names are pinned by a test. The file-path subpaths (`@agon-engine/engine/runtime/...`, `/ui-ascii/...`, `/adapters-*/...`) still resolve and are unchanged; they are aliases now and will be removed in a later minor release once the game has moved.

### Changed (breaking)

- `@agon-engine/engine/runtime/contracts/domain-constants.js` is no longer public (#828). It exported 80 internal names, among them the engine's LLM prompt builders and model settings; no game imported it. The vocabulary a game needs (`GAME_AFFINITY_KINDS`, `GAME_AFFINITY_EXPRESSIONS`, `GAME_VITAL_KEYS`, the motivation lists) is on `@agon-engine/engine/vocabulary`.

### Changed (rules)

- A same-kind slot resists by its own size instead of cancelling the hit (#831). A push or emit slot of the incoming kind takes its expression's base × its intensity² off each hit of that kind (an emit of intensity 1 takes 1, a push of intensity 2 takes 8); the strongest such slot counts, once, and an opposite slot or a breach doubles only what gets past. Before, any such slot, however small, was total immunity. A same-kind draw still absorbs the whole hit into mana.
- A harmful kind's pull or draw credits its caster half of what the target's vital gave up, rounded down (#832). The target loses what it lost before. Restoring kinds (growth, fortify, light) still credit in full.

### Fixed

- A run with no controlled actor (`agon run`, the simulations) no longer hibernates anyone. The hibernation focus fell back to the level's first actor, so every actor more than 50 tiles from that arbitrary one never decided for the whole run (#702; in `sweep-big-20k`, four patrolling guards were silent for 150 turns). Play sessions, which name their seat, are unchanged.
- A resource whose barrier cage would cut the route from the spawn to the exit gets no cage, and a cage never covers the spawn or exit approach tile (#696). In a narrow room the ring spanned the room wall to wall and sat on the exit approach, so the level could only be finished by breaking furniture (`sweep-demand-recovery`: exit on turn 9 became no exit in 80). Levels with such a resource are built with fewer barriers than before; cages in open floor are unchanged.

## 0.3.2

### Added

- `buildBoardFrame(frame)` on `client-surface.js`: the game controller's frame cut to the play window, for a graphical client to paint. `cells` (draw model) and `overlay` (affinity overlay) are cropped to the window, `entities` are those inside it, all in window coordinates with `origin` giving the window's place on the level, and `cursor` is the aim, raise, target, inspect or watch tile (`{ x, y, kind }`, null when no panel points at a tile). The window follows the aim cursor, as the terminal's does.
- `playWindowBounds({ width, height, windowSize, center })` on `window-size.js` and `client-surface.js`: the window rule itself. The terminal screen now crops with it, so there is one rule; its output is unchanged.
- `createGameController().pointAt({ x, y })`: point at a level tile (a tap or click). While aiming it moves the cursor there; in a target, inspect or watch list it picks whoever stands there (a cast list falls back to aiming at the tile); with no panel open an adjacent tile is a step that way. Returns whether the point meant anything.
- `ui-ascii/game.js` `createGame()` also returns the controller's `frame()`, so a client running the terminal game can draw the board from `buildBoardFrame(game.frame())` and keep `screen({ parts })` for text.
- `targetsInSight(view)` items (and so target, inspect and watch panel items) carry `position`.

### Fixed

- The published `agon` command line could not reach `z3-solver` even when it was installed: the bundle's optional-peer shim imported itself, so `agon create` refused every level whose placement needs the solver with `placement_constraints_need_solver ... (constraint_compile_error)`. This broke the game's build on 0.2.0, 0.3.0 and 0.3.1 for any scenario with a `--tactic`. `ws` had the same fault. The refusal now also carries the solver's own message, so a missing peer says so.

## 0.3.1

### Added

- Wall connectivity for graphical clients (#817): `buildBoardDrawModel` cells with `tile: "wall"` carry `wallMask` (0..15, bits `WALL_NEIGHBOUR_BITS` = north 1, east 2, south 4, west 8), the same true-grid rule as the ASCII wall glyphs, so remembered walls join under fog; fog cells carry none. `view().wallMasks` is the underlying grid (null off walls and in unknown cells; also null where a level draws walls its own way). `WALL_NEIGHBOUR_BITS` is exported from `client-surface.js`. Additive; `tile` is unchanged.

## 0.3.0

### Added

- `buildAffinityBoardOverlayModel(view)` on `client-surface.js` (#814): per cell, the field layer (mark, tint `{mix, alpha, valence}`, per-kind contributors with `weight`, `falloff`, `intensity`, `stacks`, `strength`, `restores`, `vital`, `sources`), the draw layer, the last tick's cast arrow (`glyph`, `direction`, kind hex) and defeat or spent marks, from the fog-masked view. The tint maths is one shared `affinityFieldTint` in `ascii-cell-style.js` that the terminal also paints with, so ASCII output is unchanged.
- `view().drawField` (#815): lasting draw sustains in a grid of their own (`expression: "draw"` on each entry, `restores: false`), masked by sight like `view.field`, with your own reach kept in fog. `view.field` still holds emit and push only. Cast path cells in `view().casts` also carry `direction` (`north`, `southeast`, ...).
- `agon play` / `play-session` take `--logical-keys` (a JSON array of key names such as `["ArrowUp","Enter","Escape"]`), and the `agon_play_*` MCP tools take `logicalKeys`, played after `keys` (#811). Raw `keys` work as before.
- A guard that the benchmark's `agon_create` tool schema uses the runtime's affinity, expression, motivation and vital vocabularies (`tests/tools/agon-tool-schema-vocabulary.test.js`, #765). The schema itself is unchanged, so benchmark results stay comparable.
- The game controller moved into runtime (#505, step 1b): `runtime/controls/game-controller.js` (`createGameController`: intents to play-session commands, the open panel, `frame()` for any client to draw). `ui-ascii`'s `createGame` wraps it and adds only the ASCII screen and panel layout; its return value and every export are unchanged. The new module is in the API surface.
- The shared controls moved into runtime (#505, step 1a): `runtime/controls/intents.js` (intents, default key bindings as data by logical key name, help text) and `runtime/controls/messages.js` (rejection wording, battle, vital and loot lines, order choices). `ui-ascii` keeps terminal key decoding and drawing and re-exports everything it exported before, so nothing changes for its callers. Both new modules are in the API surface.
- A `watcher` configuration recipe (#564): a warden or delver whose emit and pull take a kind from the affinity table's `reveals` column (`kindColumn`), the first by default, rather than a kind the data names. `kind=` accepts only kinds with that column. The catalogue is 21 recipes.
- A warden that has read a hostile's affinity ranks a pack swap to the counter kind above staying, behind the same `counterKinds` decision point (#564). Casting at the hostile still outranks an equip, so the swap happens on a turn the warden cannot usefully cast; a counter it could not aim (a restoring push) is never swapped to.
- A revealing kind's push or pull that struck an actor reveals it the next turn at the slot's intensity, less any concealing field there; `readActorRegistryRevealLevels` and `readActorRegistryReadings` take the last turn, and the player's fog view and the Actor's readings share the rule (#564). Changes what the player sees after a light push or pull.
- Actors read other actors' affinities only through revealing fields (core `readActorRegistryReadings`, capped by the reveal level as the player's view is); a read kind is remembered with its tick, and a cast prefers the opposite kind among slots that reach, through one replaceable decision point `counterKinds` (#564). No inspect, no new pricing.

### Fixed

- The adaptive-workflow sectional seam hosts the Allocator's budget fit when a `ports.solver` adapter is supplied, instead of always using the greedy fallback; an architecture guard now requires every build-capability spread to host the fit or be named (#381).
- The Actor's seeded draws (random movement, yield coins, tie-breaks) now use the level's run seed (#791). They all fell back to seed 0 before, so two levels built with different seeds drew the same coins for the same actor and tick. Levels with a seed and a random actor play differently; runs still replay exactly. The simulation sweep (62 scenarios, which carry no seed) is unchanged.

### Removed
- `render/sprite-atlas-manifest.js` and the `agon/SpriteAtlasManifest` schema (#772). The ResourceBundle, dressed by a game with a `ResourceBundleDressing`, is the one art contract. It was never on `apiSurface`; a game packaging an Aseprite atlas turns it into a dressing.

### Changed
- `--tactic auto` (#651): with a budget, the Director sizes the seeded mix to the hazard and warden pools, using the Allocator's pool split and one-unit quotes, so a level spends most of its dungeon share instead of about a fifth. The mix and the draws are the seed's; only the sizes grow, and the build's fit step still trims what the Allocator does not approve. `pickSeededTactics(seed, counts, sizing?)` takes the optional third argument. Levels built with `auto` change, and build slower.
- Pricing (#650): lasting expressions (emit, draw) cost more the more an actor holds. The k-th lasting slot, cheapest first, costs k times its price; one slot is unchanged. Actors with two or more emit or draw slots quote higher (the shadowblade delver 391 to 454, the spellward 378 to 461).

### Fixed
- `@agon-engine/engine` 0.2.0 (#796): the published bundle now includes `playtest-scenarios.json`, a working `agon` command line (`adapters-cli/cli/agon.mjs`, which `AGON_CLI` points at) and the character configuration command line (`ui-ascii/character-cli.mjs`). Both command lines are listed in the public API. `z3-solver` and `ws` are optional peers, needed only by solver and bridge commands.
### Added
- `docs/engine-api.md`: the public API list and the 0.x stability policy.

- `@agon-engine/engine`: a built (plain JS) bundle of the public API, published to npm on a `v*` tag by `.github/workflows/publish-engine.yml`. Subpaths are `./<package>/<path under src>`, for example `@agon-engine/engine/runtime/render/client-surface.js`.

### Changed (breaking)
- Renamed the `ak` command to `agon` (`agon.mjs`, `agon-impl.mjs`; bins `agon`, `agon-mcp`, `agon-persona`, `agon-maze`), every `ak_*` MCP tool to `agon_*`, every `AK_*` environment variable to `AGON_*` (including the `AK_CLI` export of `playtest-scenarios`, now `AGON_CLI`), and the `ak.uiReady.v1` message type to `agon.uiReady.v1` (#795). No aliases are kept. Update saved MCP configs, shell aliases and environment files.
- Renamed agent-kernel to **Agon**. Schema ids are now `agon/<Name>` (was `agent-kernel/<Name>`), packages are `@agon-engine/*` (was `@agent-kernel/*`), the MCP server is `agon-cli`, and the root package is `agon`. No aliases are kept. The `agon` command and `agon_*` MCP tool names are unchanged for now.
