/**
 * #1192: what is inside `session.view()`, as types. `play-view.js` lists the same top-level, player, actor
 * and status fields by name; `tests/contracts/play-view-contract.test.js` holds the two together, and
 * checks live views against these types. Types only: nothing here runs.
 *
 * A field marked `?` is absent when the thing it describes is not there or cannot be read.
 */
import type {
  ActorAffinityEntry, ActorAffinityKey, ActorHoldingPermanence, ActorPosition, ActorVitalKind, ActorVitalRecord,
  AffinityExpression, AffinityKind,
} from "../../../core-ts/src/state/actor-types.ts";

/** What an actor is; null when the level does not say. */
export type PlayRole = "delver" | "warden" | "hazard" | "resource" | "barrier";
export type PlayFacing = "north" | "east" | "south" | "west";
export type PlayPosition = ActorPosition;
export type PlayVital = ActorVitalRecord;

/** One vital of the seated player, ready to draw as a bar. */
export interface PlayPlayerVital extends PlayVital {
  key: ActorVitalKind;
  /** Two letters, such as `HP`. */
  label: string;
  /** 0 to 1; 0 when `max` is 0. */
  fraction: number;
  colorHex: string;
}

/** An affinity of someone else. With fog, a value above what the light reveals reads as that level with a `+`. */
export interface PlayAffinity extends Omit<ActorAffinityEntry, "stacks" | "intensity"> {
  /** Range. */
  stacks: number | `${number}+`;
  /** Strength; absent reads as 1. */
  intensity?: number | `${number}+`;
}

export type PlayPickup =
  | { yields: "vital"; vital: ActorVitalKind; permanence: ActorHoldingPermanence; spent: boolean }
  | { yields: "affinity"; affinity: AffinityKind; expression: AffinityExpression; spent: boolean };

/** What your side's hits have shown of an actor's state, and how many ticks ago (#692). */
export interface PlayCondition {
  band: "unhurt" | "hurt" | "bloodied" | "near_defeat" | "unknown";
  age: number;
  struckVital?: ActorVitalKind;
  struckBand?: "unhurt" | "hurt" | "bloodied" | "near_defeat";
}

/** An entry of `view().actors`: anyone in sight but the player. `view().hazards` adds `restores`. */
export interface PlayActor {
  id: string;
  role: PlayRole | null;
  position: PlayPosition;
  blocksMovement: boolean;
  activeAffinityKey: ActorAffinityKey | null;
  /** With fog, how much of it the light shows. At 0 its `vitals`, `affinities` and `motivations` are absent. */
  revealed?: number;
  vitals?: Partial<Record<ActorVitalKind, PlayVital>>;
  affinities?: PlayAffinity[];
  motivations?: string[];
  /** A short name, such as `W2`. */
  label?: string;
  facing?: PlayFacing;
  /** Whether it moved this turn. */
  moved?: boolean;
  condition?: PlayCondition;
  /** How a light is mounted. */
  fixture?: "wall" | "standing";
  /** Turns left during which each move costs more stamina. */
  soaked?: number;
  affinityExhausted?: true;
  /** Every affinity it has equipped is off until its mana is full. */
  affinityOff?: true;
  /** Off for good: its full mana cannot pay the upkeep. */
  affinityUnpayable?: { upkeep: number; maxMana: number };
  tokenCost?: number;
  pickup?: PlayPickup;
  minionRole?: string;
  /** Why a fighter that was just struck does not cast: nothing it can cast hurts `targetId` (#1180). */
  holdsBack?: { reason: "casts_take_nothing"; targetId: string; targetLabel: string | null };
  /** On every hazard and on nothing else: whether all it does is give a vital back. */
  restores?: boolean;
}

export interface PlayHazard extends PlayActor {
  restores: boolean;
}

/** `view().player`: the seated actor. */
export interface PlayPlayer {
  id: string;
  role: PlayRole;
  position: PlayPosition;
  /** In drawing order. Everyone else's `vitals` is a record by vital instead. */
  vitals: PlayPlayerVital[];
  affinities: ActorAffinityEntry[];
  activeAffinityKey: ActorAffinityKey | null;
  affinitySlots: number;
  maxAffinitySlots: number;
  equippedAffinityKeys: ActorAffinityKey[];
  exhaustedAffinityKeys: ActorAffinityKey[];
  /** Off slots whose upkeep is above its full mana: they never come back on. */
  unpayableAffinities: { key: ActorAffinityKey; upkeep: number; maxMana: number }[];
  /** The range each slot runs at, where that is below what is held. */
  equippedAffinityStacks: Partial<Record<ActorAffinityKey, number>>;
  /** The strength each slot runs at, where that is below what is held. */
  equippedAffinityIntensity: Partial<Record<ActorAffinityKey, number>>;
  /** Each equipped push and pull: how far it reaches and what one cast costs. */
  castableAffinities: Partial<Record<ActorAffinityKey, { range: number; mana?: number }>>;
  canMove: boolean;
  /** Stamina per move; null when its price is not known. */
  moveStamina: { step: number; diagonal: number; sprint: number; sprintDiagonal: number } | null;
  minions: { id: string; label?: string; upkeep: number; lapsed: boolean }[];
  /** Mana a turn for all its minions. */
  minionUpkeep: number;
  label?: string;
  facing?: PlayFacing;
  moved?: boolean;
  /** Its first motivation, or "". */
  motivation?: string;
  /** Its first affinity's kind, or "". */
  affinity?: AffinityKind | "";
  /** Its first affinity's expression, or "". */
  expression?: AffinityExpression | "";
  affinityExhausted?: true;
  soaked?: number;
  /** The actor this one is a minion of. */
  leader?: string;
  bondLapsed?: true;
  tokenCost?: number;
  minionRole?: string;
}

/** Where one party member stands. */
export interface PlaySeatStatus {
  tick: number;
  atExit: boolean;
  exited: boolean;
  defeated: boolean;
}

export interface PlayObjective {
  id: string;
  kind: "reach_exit" | "defeat" | "survive" | "collect" | "escort" | "within";
  required: boolean;
  state: "open" | "met" | "failed";
  progress?: { done: number; of: number };
}

/** `view().status`, and what `status()` returns. */
export interface PlayStatus extends PlaySeatStatus {
  outcome: "playing" | "won" | "lost";
  objectives: PlayObjective[];
  /** Why the seat has nothing left to play, or null while it does. */
  endedBy: "exited" | "defeated" | "won" | null;
}

/** One affinity on a cell. Out of sight only the reach of the player's own shows: `own`, with no strength. */
export interface PlayFieldEntry {
  kind: AffinityKind;
  stacks?: number;
  intensity?: number;
  falloff?: number;
  sources?: string[];
  own?: true;
  restores?: boolean;
  vital?: ActorVitalKind;
  /** On `drawField` entries only. */
  expression?: "draw";
}
/** `[y][x]`, each cell a list. */
export type PlayField = PlayFieldEntry[][][];

export interface PlayLegend {
  wall: string;
  floor: string;
  spawn: string;
  exit: string;
  barrier: string;
  /** The player's glyph on `rows`. */
  actor: string;
  fog: string;
  glyphs: Record<"player" | PlayRole, string>;
  /** Every glyph a wall can have; empty when the level draws walls its own way. */
  wallGlyphs: string[];
}

/** Something the player can take this turn. */
export type PlayLoot = { targetId: string; holdingId: string; position: PlayPosition; intact?: true } & (
  | { kind: "affinity"; affinity: AffinityKind; expression: AffinityExpression }
  | { kind: "vital"; permanenceMode: ActorHoldingPermanence; vitals: { key: ActorVitalKind; delta: number; regen?: number }[] });

export interface PlayPartyMember {
  id: string;
  label: string | null;
  active: boolean;
  /** Absent once it has left the level. */
  position?: PlayPosition;
  motivations: string[];
  status: PlaySeatStatus;
}

export interface PlayRoom {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** How many things were seen in it, and how many of those are dealt with. */
  seen: number;
  done: number;
  explored: boolean;
  start: boolean;
  exit: boolean;
}

export interface PlayCast {
  sourceId: string;
  sourceLabel: string | null;
  kind: AffinityKind;
  expression: AffinityExpression;
  targetId?: string;
  targetLabel?: string | null;
  path: { x: number; y: number; glyph: string | null; direction: string | null }[];
  changes: { actorId: string; vital: ActorVitalKind; delta: number }[];
}

export interface PlayVitalChange {
  actorId: string;
  label: string | null;
  vital: ActorVitalKind;
  hit: number;
  regen: number;
  current: number;
  max: number;
}

/** Someone who left the level or fell last turn. A fall says where, and by whom when that is known. */
export interface PlayDeparture {
  id: string;
  label?: string;
  role: PlayRole | null;
  how: "defeated" | "exited";
  position?: PlayPosition;
  by?: { id: string; label?: string; kind?: AffinityKind; expression?: AffinityExpression; field?: true } | null;
}

/** One actor under orders, or with a goal it adopted itself. */
export interface PlayOrder {
  id: string;
  label: string | null;
  status: "active" | "searching" | "stalled" | "done" | "ignored";
  /** Which of its `goals` it is on, from 0. */
  goal: number;
  goals: number;
  doing?: { kind: string; target?: string; place?: PlayPosition | "exit"; radius?: number; distance?: number; ticks?: number };
  tactic?: number;
  reason?: string;
  ignored?: ("goals" | "tactics")[];
  adopted?: true;
}

export interface PlayBattleLogRow {
  tick: number;
  event: "cast" | "take" | "defeat" | "field" | "exit" | "arrive" | "withdraw";
  text: string;
  /** `text` as an id and its values, for a client with its own words. */
  message: { id: string; params: any } | null;
  /** One of your own side did it to one of your own side. */
  ally?: true;
  targetId?: string;
  seatDefeat?: true;
  defeatVital?: ActorVitalKind;
  detailed?: true;
}

/** What `session.view()` returns. Grids are `[y][x]`. */
export interface PlayView {
  tick: number;
  /** The board, one string per row. */
  rows: string[];
  /** Per cell of `rows`, a `PLAY_SIGHT` character: seen now, seen before or never seen. */
  sight: string[];
  wallMasks: (number | null)[][];
  wallBlobMasks: (number | null)[][];
  floorVariants: (number | null)[][];
  floorDecor: (number | null)[][];
  field: PlayField | null;
  drawField: PlayField | null;
  legend: PlayLegend;
  status: PlayStatus;
  hazards: PlayHazard[];
  /** Null once the player has left the level. */
  player: PlayPlayer | null;
  loot: PlayLoot[];
  actors: PlayActor[];
  lootBodies: { id: string; label?: string; role: "resource"; position: PlayPosition; pickup?: PlayPickup; claimable: boolean }[];
  party: PlayPartyMember[];
  /** Only on a level with `ai_controlled` actors. */
  aiControlled?: PlayPartyMember[];
  rooms: PlayRoom[];
  inspections: (PlayActor & { inspectedAt: number; age: number; watched?: true })[];
  lastSeen: (PlayActor & { lastSeen: true })[];
  ownBarriers: PlayPosition[];
  spentBlockers: PlayPosition[];
  casts: PlayCast[];
  vitalChanges: PlayVitalChange[];
  departures: PlayDeparture[];
  defeatMarks: { x: number; y: number; role: PlayRole | null; age: number; spent?: true }[];
  orders: PlayOrder[];
  orderable: { id: string; label: string | null }[];
  battleLog: PlayBattleLogRow[];
}
