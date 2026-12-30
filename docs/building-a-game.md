# Building a game on Agon

Agon is the engine; a game brings its look, sound, levels and story. This guide walks the loop a game runs, using
Primordial (the first game built on Agon) as the worked example. It describes what exists today; the full list of
importable modules and the rules for changing them are in [`engine-api.md`](engine-api.md).

A complete runnable version of sections 2 to 4 is in `examples/minimal-game/`.

## The split

| Agon decides | The game decides |
|---|---|
| What is legal, what it costs, what it does, who can see what | What it looks and sounds like, and what the player is shown |
| How levels are built, priced and validated | Which levels ship, their order and story |
| How AI-driven actors choose | How opponents are presented |

If the game needs different behaviour from the engine, it files an `api-request` in the engine repository. The
engine never reaches into the game, and the game never imports `core-ts`. `tests/architecture/framework-game-boundary.test.js`
enforces both.

## 1. Install

```bash
npm install @agon-engine/engine
```

The public API is the named entries: `@agon-engine/engine/client` (play and draw), `/authoring` (build levels
and characters; a browser bundle imports `/authoring/browser`), `/harness` (an agent that designs levels), `/skin` (palette, sprites, resource bundle), `/vocabulary` (kinds, vitals, motivations, sound
cues) and `/terminal` (the reference terminal client). `z3-solver` is an optional peer, needed only for
solver commands.

## 2. Get a level

Levels come from the `agon` command (or the `agon_create` MCP tool), never from hand-priced files. Describe the level
and the Allocator prices it against a token budget:

```bash
node node_modules/@agon-engine/engine/dist/adapters-cli/cli/agon.mjs create \
  --room "size=small;count=1" \
  --delver "count=1;affinity=fire;motivation=user_controlled" \
  --warden "count=1;affinity=dark;motivation=defending" \
  --out-dir ./levels/first
```

A level asks the player to reach the exit unless it says otherwise. `--objective` (repeatable) sets other goals, for
example `--objective "kind=defeat;role=warden"` or `--objective "kind=survive;ticks=40"`, and `kind=within;ticks=<n>`
puts a turn limit on the rest. The full grammar is in the `agon` README; a level that cannot meet an objective is refused.

The run directory holds the artifacts a game uses: `sim-config.json`, `initial-state.json`, `resource-bundle.json`
and a budget receipt. A level with no receipt still plays, but the session reports it as unpriced
(`session.pricingReport`), so a game can warn about hand-written content.

A game can also spawn the command line from code. `playtest-scenarios.js` exports `AGON_CLI`, the resolved path of
`agon.mjs`, and a shared catalogue of ready-made scenarios (`loadPlaytestScenarios()`).

## 3. Play a level

`@agon-engine/engine/client` is the entry a client plays through; its art comes from `/skin` (section 4):

```js
import { createPlaySession } from "@agon-engine/engine/client";

const session = await createPlaySession({ simConfig, initialState });
let result = await session.act({ kind: "move", params: { direction: "east" } });
const view = session.view();   // the board, sight, HUD data and legend for this turn
```

The session runs the real tick loop. Your command is the player's decision; every other actor decides through its
own persona, so opponents, hazards and companions all act under the same rules. `result` reports what was accepted
or rejected, and sound and animation cues for the turn. `result.events` lists what happened in the turn as data, so a
client can animate without comparing two views. Each event has `tick`, `seq` (its order in the run) and `event`, which is
one of `TURN_EVENT_KINDS` (on `/vocabulary`):

| `event` | Fields |
|---|---|
| `move` | `sourceId`, `from` (left out when you did not see where it came from), `to`, `sprint` |
| `cast` | `sourceId`, `targetId`, `kind`, `expression`, `struck`, `reception`; on your side's hit, the words `hit` and `condition` |
| `field` | `sourceId`, `targetId`, `kind`, `expression`: a lasting field started hurting `targetId` |
| `vital` | `targetId`, `vital`, `delta`, `regen` (the part of `delta` that regeneration gave back). Only for your own side |
| `take` | `sourceId`, `targetId`, `taken` |
| `defeat` | `targetId`, `defeatVital`, and the `sourceId`, `kind` and `expression` that did it |
| `exit` | `targetId` |

Fog memory: `fogMemory` on `createGameController` / `createPlaySession` is `true` (every cell seen stays `REMEMBERED`, default), `false` (fog returns when you leave), or `FOG_MEMORY.STRUCTURE` (`"structure"`, #905): walls stay remembered, floor returns to fog.

Light fixtures (#906): a level built with the `torch` tactic holds cheap torches that light for a few turns, go dark and refill. `torchActivation` on `createGameController` / `createPlaySession` is `"proximity"` (a torch lights when a delver comes within 3 tiles) or `"room_enter"` (when a delver enters its room); omit it and torches are always on, as before.

Token cost (#976): `tokenCost` on `view().player`, `view().actors`, `view().hazards` and each `buildBoardFrame()` entity is the total number of tokens spent on that element, so you can draw a stronger one differently. The engine sets no tiers: the thresholds are yours. It shows for anything in sight, before its properties are revealed, and never changes during play. A minion's cost is its own, not its leader's. When it is absent the cost is unknown (an older level, a raised barrier), so draw your default image; it does not mean 0.

Holding back (#1180): a warden or companion in sight whose every attack takes nothing from someone has `holdsBack` on its `view().actors` record, `{ reason: "casts_take_nothing", targetId, targetLabel }`, for as long as it only moves or waits because of it. Show it so a player can tell a warden that sees it cannot hurt them from one that is stuck. `notice.inSight` carries it too, with `self: true` when the target is the seat.

Pickups and minions (#977): a pickup in sight has `pickup` on its `view().actors` record (or `view().lootBodies`, for what a fallen actor left) and on its board entity: `{ yields: "vital", vital, permanence, spent }`, with `permanence` `"consumable"`, `"level"` or `"permanent"`, or `{ yields: "affinity", affinity, expression, spent }`. Pass `{ ...entity.sprite, ...entity.pickup }` to `resolveElementArt` to draw it. A pickup holding several things names the first still to be taken; `view().loot` lists them all once the player is beside it. An emptied vital pickup leaves the board; an emptied affinity one stays, with `spent: true`. A minion that a retinue composed has `minionRole`: `"shield"`, `"support"` or `"striker"`. A minion authored by hand has none. All of it shows on sight, never out of sight.

Traps and shrines (#989): each `view().hazards` record has `restores`: `true` when everything it does gives a vital back (a shrine or a torch, lit or out of mana), `false` otherwise. It shows on sight, judged from the affinity the hazard is seen running; a second one counts once the hazard is revealed. The terminal client's `Mind the traps` counts only the `false` ones.

Pocket lantern (#907): `createCharacterSheet()` with a blank spec starts the delver with `light:emit` range 1, intensity 1 (`DEFAULT_DELVER_LANTERN`) equipped in slot 1, about 47 tokens of the delver pool. Unequip it on the sheet or pass `lantern: false` for a dark or stealth build. A spec that is written, wardens, hazards and every other actor never get it.

Under fog only what your party saw or took part in is listed. `session.eventsSince(seq)` returns the events after a
`seq`, and the game controller's `frame().events` holds the last call's. `session.status()` says whether the run is won, lost or still
going: `outcome` is `playing`, `won` or `lost`, and `objectives` lists the level's objectives (#867), each
`{ id, kind, required, state }` with `state` `open`, `met` or `failed` and, where something is counted, `progress`
`{ done, of }`. A level with no `objectives` has one, `reach_exit`, so it is won on leaving and lost on defeat.
`endedBy` says the seat has nothing left to play, and why: `"exited"`, `"defeated"`, `"won"` (a level won without leaving it,
such as `survive`) or null. Test that rather than `exited` to show an end screen: once it is `"won"`, `advance` runs no more
ticks (`stoppedBy: "won"`), and the game controller takes no more turns and lets `next_level` go on. In a party, a win by the
exit ends the level only for who left.
`view().status` carries the same report for a HUD. `captureInput()` records the commands, and `replayPlaySession` re-simulates them, which is how a run is
verified or shared.

### Save and resume

`session.save({ meta })` returns an `agon/PlaySave`: the capture plus the level it belongs to, the engine version
(`ENGINE_VERSION`) and a digest of the state it reached. Store it however your game likes. To continue:

```js
import { resumePlaySession } from "@agon-engine/engine/client";

const session = await resumePlaySession({ simConfig, initialState, save });
```

Resume replays the commands through the same tick loop, so there is no second way to build state. It throws an
error with `code` `PLAY_SAVE_WRONG_LEVEL` when the save is for another level, and `PLAY_SAVE_STALE` when this
engine's rules no longer reproduce the saved state (the message names both engine versions). A newer engine that
still reproduces the state resumes normally. `validatePlaySave` checks a save's shape without running it. The game
controller has `save(meta)` and a `resume: { levelIndex, save }` option that starts the level fresh, with a message,
when the save is stale.

### Carrying a character between levels

By default every level starts with the character it was authored with. To keep the player's character from one
level to the next, take it as it leaves and hand it to the next session:

```js
const character = session.characterState({ meta });   // once status().endedBy is "exited" or "won"
const next = await createPlaySession({ simConfig, initialState, arrivingCharacter: character });
```

The character is an `agon/CharacterState`. Its affinities, slots, what is equipped and each vital's max and regen
carry over. Vitals arrive full, and a grant that lasts one level does not carry. It takes the next level's player
seat, so the position and motivations are that level's own. The Allocator prices it against the character the
level was built for and adds the difference to `next.pricingReport` as a `character_arrived` finding; the level
itself is not rebalanced. A capture records which character it started with, and replay refuses a different
one. With the game controller, `createGameController({ carry: true })` does this on each next level, and
`arrivingCharacter()` returns the character to keep beside a save (`resume: { levelIndex, save, arrivingCharacter }`).

### Wording

The game controller's sentences (refusals, battle and vital lines, loot and order replies) are data first.
`frame().messageData` is the list of `{ id, params }` behind `frame().message`; params are numbers, ids, affinity keys
and positions, never English. To re-word or translate, pass a catalogue of templates for the ids you want to change:

```js
import { createGameController, MESSAGE_IDS } from "@agon-engine/engine/client";

const game = await createGameController({ levels, messages: {
  [MESSAGE_IDS["slot.empty"]]: ({ slot }) => `Emplacement ${slot} vide.`,
} });
```

The situation comes the same way. `frame().notices` (or `buildNotices(view)`) lists what there is to say now, most pressing
first: `notice.hostileNear`, `notice.allyDoing`, `notice.findExit`, `notice.traps`, `notice.affinityOff`, `notice.soaked`,
`notice.fieldRestores`, `notice.departure`, one `notice.inSight` for each actor or hazard in sight, `notice.party`,
`notice.order` and `notice.inspection`. At the exit `notice.atExit` replaces `notice.findExit`; once the level is over there is one:
`notice.won`, `notice.escaped` or `notice.defeated`. Whoever a notice is about is an object (`id`, `label`, `role`,
`activeAffinityKey`, `position`, and `minionRole`, `fixture` or `restores` where they apply), so name them as your game draws
them, and leave out the ids you show another way:

```js
const here = game.frame().notices.filter(({ id }) => id !== "notice.findExit");
const warden = here.find(({ id }) => id === "notice.hostileNear")?.params;
if (warden) say(`The ${warden.actor.activeAffinityKey.split(":")[0]} warden is ${warden.distance} tiles away`);
```

Each `view().battleLog` row has its `text` as a `message` too: `log.cast`, `log.take`, `log.defeat`, `log.field`, `log.exit`,
`log.arrive` or `log.withdraw`, with `source` and `target` (`{ id, label, role, self }`, `self` for the seat) and `affinityKey`.

An open panel comes as fields. `game.panelModel()` is `{ type, title, lines, choices, selected, hint }`: `lines` are facts to read,
each of `choices` has an `index` and a `label` (its item is `frame().panel.items[index]`), and `hint` says what picking or confirming
does. No key is named in any of them, so draw your own buttons or add your own key hints. It is null when no panel is
open. The notebook adds `map`: `rows` of `{ glyph, mark }` cells (`mark` is `"start"`, `"exit"` or null, for you to
colour) and a `legend` of what each room mark means.
In a list (affinities, loot, orders) the `select` intent with a choice's `index` picks it at once. `selected` is the
highlighted choice, or null where nothing is highlighted; `next_target` steps it. In a target picker `pointAt` also sets
it and `cast` confirms; in the affinity list the `level_up`, `level_down`, `intensity_up` and `intensity_down` intents act
on it. An affinity choice also has its `slot` (null when not equipped), a `note` that words the slot, and its `role`.
In a target picker and while aiming, `action` says what confirming does: `cast`, `raise`, `inspect`, `watch` or `unwatch`.
Its words are the `panel.*` ids of the same catalogue, and `game.panelMessages()` is the same model with a `{ id, params }` message
wherever `panelModel()` has a text.

The help comes the same way: `game.helpModel()` is a list of `{ id, title, text, intents }` topics, worded by the `help.*`
ids. `intents` are the ones a topic covers, so you can put its button or your own key beside it. The
default keys are in `MOVE_BINDINGS` (for `move`), `INTENT_BINDINGS` and, for a recorded run, `WATCH_BINDINGS`; `select` is the digits 1 to 9. `buildHelpModel({ mode: "watch" })` is the help for stepping through a recorded run.
The character sheet (on `/authoring`) has `sheet.help()`, topics of the same shape, and `sheet.view().notes`, its rule notes
by the row or label each explains. `createCharacterSheet({ messages })` re-words both by their `help.sheet*` and `sheet.note.*` ids.

Ids you leave out keep `DEFAULT_MESSAGES`, which name no key. The terminal's `createGame` words four of them with its keys, so
a phone app that runs it passes `messages: DEFAULT_MESSAGES`, with its own words on top; `formatMessage({ id, params }, catalogue)` words one message.
`view().battleLog[].text` is always the default English; word the row's `message` with your catalogue instead.

## 4. Draw it

Agon never draws. `view()` and `buildBoardDrawModel` return data: what is on each cell, what the player can see, what
is remembered, and which actors and resources are present. Everything visual comes from the **ResourceBundle**, the
only art contract, on `@agon-engine/engine/skin`:

- `createDefaultResourceBundleArtifact` gives the engine's plain defaults.
- `dressResourceBundle` lets the game layer its own sprites, palette and animation on top, validated by
  `validateResourceBundleArtifact`.
- `resolveElementArt` maps a game element (an affinity, a role, a resource) to the art the bundle names for it.

For a board with controls, drive the game controller and paint its board frame:

```js
import { createGameController, buildBoardFrame } from "@agon-engine/engine/client";

const game = await createGameController({ levels: [level], window: 11 });
const board = buildBoardFrame(game.frame());
// board.cells / board.overlay / board.entities / board.cursor: the play window, in window coordinates
await game.pointAt({ x: tapX + board.origin.x, y: tapY + board.origin.y });   // a tap on the board
```

`buildBoardFrame` cuts the draw model and the affinity overlay to the play window (around the player, or around the
aim cursor while aiming) and carries the cursor, so a client never draws the whole level or re-implements the
window. `pointAt` turns a tapped tile into the right thing for the open panel: move the aim cursor, pick a target,
or step to an adjacent tile.

A terminal client, a phone app and a graphical client can all sit on the same data. The reference terminal client
(`packages/ui-ascii`, run with `agon play`) is the smallest example.

## Primordial as the example

| Concern | Where it lives |
|---|---|
| Affinities, vitals, motivations, fog of war, turn order | Agon |
| Token prices, budgets, receipts | Agon (the Allocator) |
| Level generation and validation | Agon (`agon create`) |
| AI-driven opponents | Agon (the Actor persona) |
| Draw model and HUD model | Agon (`@agon-engine/engine/client`) |
| Palette, glyphs, sprites, animation, sound | Primordial |
| The phone app and its screens | Primordial |
| Scenarios it ships, lore, story | Primordial (the shared playtest catalogue stays in the engine) |

When Primordial shows a fire wizard casting at a warden, Agon decided that the cast was legal, what it cost, what it
did and who was in sight. Primordial decided what it looks and sounds like.

## Rules of thumb

- Put game rules in the engine through an `api-request`, never in the client.
- Never hand-price content. If a level needs a number, it comes from `agon create` and the Allocator.
- Import only listed modules. A missing export is an `api-request`, not a deep import.
- Pin an exact engine version while it is on 0.x, and read `CHANGELOG.md` when bumping.
