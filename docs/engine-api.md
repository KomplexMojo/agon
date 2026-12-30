# Engine API contract

Agon is the engine; games (Primordial is the first) are built on it. This page says what a game may rely on and how that changes. It does not restate the boundary rules: those are in `docs/architecture-charter.md` -> "Framework vs Game".

## What is public

The public API is exactly the modules listed in `apiSurface` in `tests/architecture/framework-game-boundary.json` (below), plus the `agon` CLI and the `agon_*` MCP tools. A game imports `@agon-engine/*` modules from that list and nothing else; it never imports `core-ts`. Anything not listed is internal and may change without notice.

**Import the named entries** (#828): `@agon-engine/engine/client`, `/authoring`, `/skin`, `/vocabulary` and `/terminal`, plus `/authoring/browser` (#846), which is `/authoring` without the playtest catalogue and is the one a browser bundle imports (the catalogue reads files), and `/harness` (#931), an agent on a model of the player's choice designing levels through the engine. They are the first seven rows; each only re-exports, and `tests/architecture/engine-entry-points.test.js` pins its names. The file-path rows under them are the same modules by their place in the repository. They stay as aliases until the first game has moved to the entries and are then removed in a minor release, so new code should not use them.

| Module | Provides |
|---|---|
| `packages/engine/src/client.js` | named entry `@agon-engine/engine/client`: play session, game controller, intents, messages, board frame, HUD and overlay models, window size (#828) |
| `packages/engine/src/authoring.js` | named entry `@agon-engine/engine/authoring`: authorLevel, character sheet, recorded solver adapter, playtest catalogue (#828) |
| `packages/engine/src/authoring/browser.js` | named entry `@agon-engine/engine/authoring/browser`: authorLevel, character sheet, recorded solver adapter, with no Node builtin in the import graph; the entry a browser bundle uses (#846) |
| `packages/engine/src/harness.js` | named entry `@agon-engine/engine/harness`: harness session (observe, propose, validate, commit), agent loop host, harness artifacts, model providers (#931); knowledge levels designer, director, `seat:<actor>` over a live game (#932); `inject` changes into a live game (#933) |
| `packages/engine/src/skin.js` | named entry `@agon-engine/engine/skin`: palette, element visuals, board sprite pixels, resource bundle with dressing and element art (#828) |
| `packages/engine/src/vocabulary.js` | named entry `@agon-engine/engine/vocabulary`: affinity kinds and expressions, vitals, motivations, sound cues (#828), turn event kinds, objective kinds, and actor facing (`FACINGS`, `DEFAULT_FACING`, #898: the last step as north, east, south or west; a step takes the axis it moves farther along and a perfect diagonal takes the horizontal one, y grows downward) |
| `packages/engine/src/terminal.js` | named entry `@agon-engine/engine/terminal`: the reference terminal client (createGame, screen, key decoding, ANSI to HTML) (#828) |
| `packages/runtime/src/runner/character-sheet.js` | character configuration screen model and pipeline; its rule notes (`view().notes`) and help topics (`help()`) as fields, re-worded by `messages` (#822) |
| `packages/runtime/src/controls/intents.js` | the shared controls: intents, default key bindings as data (logical key names), help text (#505) |
| `packages/runtime/src/controls/game-controller.js` | the shared game controller: intents to play-session commands, panels, `panelModel()` for an open panel's words as fields with no key named, `panelMessages()` for the same as `{ id, params }` messages (#1176), and `helpModel()` for the help (#822), `frame()` for any client to draw (it carries the call's turn `events` too, #895, and the situation as `notices`, #1176), `pointAt` for taps (#505) |
| `packages/runtime/src/controls/messages.js` | the shared message wording and view readers every client uses (#505) |
| `packages/runtime/src/contracts/sound-cues.js` | sound cue vocabulary for the play session's turn results (#757) |
| `packages/runtime/src/contracts/game-elements.js` | skin: GAME_COLOR_PALETTE, element visuals, asset and icon ids (re-exports the vocabulary) |
| `packages/runtime/src/commands/author-level.js` | author a level through the personas |
| `packages/runtime/src/render/affinity-role.js` | attack/defence/support labels, trait kinds |
| `packages/runtime/src/render/window-size.js` | observed window size |
| `packages/runtime/src/render/entity-sprite-composer.js` | board sprite pixels |
| `packages/adapters-web/src/adapters/solver-recorded/index.js` | recorded-solver replay adapter |
| `packages/ui-ascii/src/game.js` | the reference terminal client's game: the shared controller (`runtime/controls/game-controller.js`) plus the ASCII screen (the phone app runs it in the page); `TERMINAL_MESSAGES`, the messages where it names its keys (#1001) |
| `packages/ui-ascii/src/screen.js` | the reference client's board, HUD and log drawing |
| `packages/ui-ascii/src/keymap.js` | the reference client's terminal key decoding (the bindings and intents are `runtime/controls/intents.js`) |
| `packages/ui-ascii/src/html.js` | ANSI screen to HTML, for browser views of the reference client |
| `packages/adapters-cli/src/cli/playtest-scenarios.mjs` | the playtest scenario catalogue and its `agon create` arguments per seed (#744: framework content, shared with the sims) |
| `packages/runtime/src/render/client-surface.js` | graphical client facade: play session, HUD and icon models, resource bundle, board sprite state, board frame (the play window with its cursor), affinity overlay model, wall connectivity `wallMask` on draw-model wall cells with `WALL_NEIGHBOUR_BITS` (north 1, east 2, south 4, west 8), and `wallBlobMask` / `wallBlobSlot` (8-neighbour, outside the level is wall, 47 slots, `WALL_BLOB_BITS`: N 1, NE 2, E 4, SE 8, S 16, SW 32, W 64, NW 128) for blob atlases (#767, #814, #817, #829), and `floorVariant` (0..`FLOOR_VARIANT_COUNT`-1, a stable per-cell index from position and level seed) on floor, spawn and exit draw-model cells (#854), `decor` (null or 0..`FLOOR_DECOR_COUNT`-1, a sparse busy accent on those same cells: at most one per 4x4 block, never on a cardinal or diagonal neighbour of another, stable under fog and window crop, independent of `floorVariant`, #884), `facing` and `moved` on draw-model entities and on `view().player` and `view().actors` (#898), `fixture` (`"wall"` or `"standing"`, light fixtures only) on `view().hazards` and draw-model entities (#915), `restores` (whether all it does is give a vital back) on `view().hazards` (#989), `tokenCost` (tokens spent on the element, absent when unknown) on `view().player`, `view().actors`, `view().hazards` and draw-model entities (#976), `pickup` (what a pickup holds and whether it is `spent`) on resources in `view().actors`, `view().lootBodies` and draw-model entities, and `minionRole` (`"shield"`, `"support"` or `"striker"`) on `view().player`, `view().actors` and draw-model entities (#977), and save/resume: `resumePlaySession`, `validatePlaySave`, `PLAY_SAVE_SCHEMA` (`agon/PlaySave`) and `ENGINE_VERSION` (#863), and player wording as data: `MESSAGE_IDS`, `DEFAULT_MESSAGES`, `formatMessage` (#865); the help as topics (`buildHelpModel`, #822) |
| `packages/adapters-cli/src/cli/agon.mjs` | the agon command line (spawn it with node: create, play, run, ...) |
| `packages/ui-ascii/src/character-cli.mjs` | the character configuration command line (spawn it with node) |

`tests/architecture/engine-api-doc.test.js` fails if this table and `apiSurface` disagree, so the list cannot drift.

### One home per name

Some names can be imported from two entries. They are the same value, but only one entry is the home; the other is a **deprecated alias**, kept so nothing breaks. No alias is removed until the first game has moved off it, as the stability policy below says. New code imports from the home.

| Home | Deprecated alias on | Names |
|---|---|---|
| `/client` | `/terminal` | `HOLD_ORDER_TICKS`, `INTENT`, `WATCH_INTENT`, `affinityLabel`, `allyWarningLines`, `battleLines`, `motivationNote`, `revealNote`, `slotLevelLabel`, `vitalChangeLine` |
| `/terminal` | `/client` | `HELP_LINES`, `WATCH_HELP_LINES` (they name keys; another client draws `helpModel()`) |
| `/skin` | `/client` | `ENTITY_SPRITE_ROLES`, `RESOURCE_BUNDLE_DRESSING_SCHEMA`, `RESOURCE_BUNDLE_SCHEMA`, `createDefaultResourceBundleArtifact`, `dressResourceBundle`, `elementArtCoverage`, `elementKeyFor`, `listResourceBundleAssetFiles`, `normalizeEntitySpriteState`, `resolveElementArt`, `validateResourceBundleArtifact`, `validateResourceBundleDressing` |
| `/vocabulary` | `/skin` | `GAME_AFFINITY_EXPRESSIONS`, `GAME_AFFINITY_KINDS`, `GAME_MOTIVATION_DISPLAY_GROUPS`, `GAME_MOTIVATION_FAMILIES`, `GAME_MOTIVATION_KINDS`, `GAME_MOTIVATION_KIND_IDS`, `GAME_VITAL_KEYS` |

`/authoring/browser` is a subset of `/authoring` on purpose, so its names are not aliases. `traitKinds` on `/authoring` is an older name for `affinityTraitKinds` on `/client`; use the latter. `tests/architecture/engine-name-homes.test.js` fails when two entries share a name this table does not list, or when the two are not the same value.

## Installing

The published package is `@agon-engine/engine` (public npm, built JavaScript). The named entries are importable as `@agon-engine/engine/<name>`, e.g. `@agon-engine/engine/client`; each other module above as `@agon-engine/engine/<package>/<path under src>`, e.g. `@agon-engine/engine/runtime/render/client-surface.js`. The two command lines are built as single files you spawn with `node`: `@agon-engine/engine/adapters-cli/cli/agon.mjs` and `@agon-engine/engine/ui-ascii/character-cli.mjs` (`playtest-scenarios.js` exports `AGON_CLI`, the resolved path of the first). `z3-solver` is an optional peer dependency for solver commands. The bundle carries type declarations for every module above except the two command lines (#822): `scripts/build/engine-types.mjs` reads them from the source and its JSDoc, so a better JSDoc line is a better type, and `tests/architecture/engine-types.test.js` compiles a strict game against them. Where the source says nothing, the type is `any`. In development the unbuilt workspace packages are used directly; `pnpm run build:engine` builds the bundle, and `tests/architecture/engine-bundle.test.js` keeps its exports equal to `apiSurface`.

What `session.view()` returns is typed field by field (#1192): `/client` exports `PlayView` and the types inside it (`PlayPlayer`, `PlayActor`, `PlayHazard`, `PlayStatus` and others), written in `packages/runtime/src/contracts/play-view-types.ts`. `player` is null once the player has left, an actor's `vitals`, `affinities` and `motivations` are optional because fog can hide them, and the player's `vitals` is a list while everyone else's is a record. `tests/contracts/play-view-contract.test.js` checks live views against the types and the types against the field lists in `play-view.js`.

## Stability policy (0.x)

- **Additive first.** A new export is added and listed before a game is asked to use it. An export is removed only after the game has moved off it (the `api-request` / `ui-request` issue pair records both sides).
- **Breaking changes** to a listed module (renamed or removed export, changed return shape) are named in `CHANGELOG.md` under "Changed (breaking)" and need a matching `ui-request` issue in the game repository in the same PR.
- **Artifacts** keep their own rule: `schemaVersion` bumps on a breaking change; fields are never renamed or removed in place.
- **Versions.** The engine is on 0.x: minor versions may carry breaking changes, patch versions never do. 1.0 is cut when the first game has shipped against a pinned version without needing an api-request for a month.

## Changing the surface

1. Open (or answer) an `api-request` issue.
2. Add the export, add the module to `apiSurface` with a `provides` line, update this table (the test tells you if you forgot).
3. Add a `CHANGELOG.md` entry.
