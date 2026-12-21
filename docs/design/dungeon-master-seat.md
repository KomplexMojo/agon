# Dungeon-master seat: now a harness seat (#681 → #934, 2026-12-21)

The #681 prototype, a model that gives standing orders to the level's `ai_controlled` actors, no longer has a driver of its own. It is the **strategist** mode of the harness prototypes (`scripts/testing/play-sim-harness.mjs`, #934): a `seat:<actor>` harness session, whose `order` change goes through the same Configurator and Actor path as `agon_play_order`. There is one seat driver, not two. The harness prototypes run locally only and are never a merge gate.

## What stayed from #681

- **What the master may do.** It orders only its own seat's actor, which must be `ai_controlled`. It never spawns, moves or re-equips. An order costs a turn, as it does for a player.
- **What it sees.** Only that actor's fogged view (`seat:<actor>`): no exit position, nothing it has not seen. The prompt holds nothing the seat cannot observe.
- **Score.** The delver's `scoreRun` (#674), reported per run and never collapsed: token value acquired, non-renewable use, time under 50% and 25% per vital and whether it reacted, kills, turns.
- **First finding.** On the 2026-11-08 boards, a master that only reacts to sightings changed nothing: each delver reached the exit before an ordered warden could close the distance. To matter, a master has to place before contact. That is what `inject` (#933) is for, and the director mode tries it.

## What changed

- One harness session per `ai_controlled` actor, each at `seat:<actor>`. The cadence is per round (default every 5 ticks, 12 rounds a run), and a round may pass.
- The orders are `order` changes: validated (the Actor's own strategy check), free, and committed at the seat.
- A model is any harness provider (`ollama`, `claude`); `--provider fake` uses a stand-in.

## Running

```bash
node packages/adapters-cli/src/cli/agon.mjs create --seed 1 --room "size=medium;count=3" \
  --delver "count=1;id=hero;affinity=fire;motivation=exploring+goal_oriented;affinities=fire:push:2:1;vitals=health:20:0,mana:20:2,stamina:12:2,durability:5:0" \
  --warden "count=2;id=keeper;affinity=decay;motivation=ai_controlled+exploring+goal_oriented;affinities=decay:push:2:1" \
  --resource "permanenceMode=permanent;vital=mana;delta=3" --budget-tokens 8000 --out-dir /tmp/dm-seed1
node scripts/testing/play-sim-harness.mjs --level /tmp/dm-seed1 --mode strategist --provider fake          # a stand-in
node scripts/testing/play-sim-harness.mjs --level /tmp/dm-seed1 --mode strategist --provider ollama --model <id>
node scripts/testing/play-sim-harness.mjs --level /tmp/dm-seed1 --mode strategist --baseline               # no harness, to compare
```

The other two modes read the player's side: `--mode director` (a level with a `user_controlled` delver; `--grade A..F` sets the injection budget) and `--mode narrative` (`--lore passages.json`, a list of `{ id, text, about: { kind: "role" | "affinity", ref } }`).
