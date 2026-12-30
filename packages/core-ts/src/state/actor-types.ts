// Mechanical actor data belongs to core; runtime owns only artifact envelopes.
export type AffinityKind = "fire" | "water" | "earth" | "wind" | "growth" | "decay" | "corrode" | "fortify" | "light" | "dark";
export type AffinityExpression = "push" | "pull" | "emit" | "draw";
export interface ActorVitalRecord { current: number; max: number; regen: number }
export interface ActorVitalGrant {
  key: "health" | "mana" | "stamina";
  delta: number;
  regen?: number;
}
export type ActorHoldingPermanence = "consumable" | "level" | "permanent";

export interface ActorPosition {
  x: number;
  y: number;
}

export type ActorAlignment = "external" | "dungeon";
export type ActorLifecycle = "alive" | "defeated" | "exited";
export type ActorVitalKind = "health" | "durability" | "mana" | "stamina";
export type ActorAffinityKey = `${AffinityKind}:${AffinityExpression}`;

/** Capabilities are explicit after Configurator normalization, never label-derived. */
export interface ActorCapabilities {
  canMove: boolean;
  canCast: boolean;
  canEquip: boolean;
  canTake: boolean;
  canExit: boolean;
  blocksMovement: boolean;
  blocksSight: boolean;
}

/** One entry per (kind, expression); mana exists only in the actor's vitals. */
export interface ActorAffinityEntry {
  kind: AffinityKind;
  expression: AffinityExpression;
  /** Range: how far the affinity reaches (#340). */
  stacks: number;
  /** Strength per hit or per tile (#340); absent reads as 1, which is how older entries load. */
  intensity?: number;
  /**
   * #971: a picked-up grant's own charge. Present, the entry's casts and upkeep pay from `mana`
   * (never the actor's pool), `manaRegen` refills it up to `manaMax`, and with no regen the entry
   * is removed once it cannot pay for another use. Absent, the entry is paid from the actor's vitals.
   */
  mana?: number;
  manaMax?: number;
  manaRegen?: number;
}

/**
 * A claim from a defeated source transfers one stack, regardless of its stack count (derived loot).
 * A floor holding on an intact resource (#970) is authored and carries `stacks`: a claim adds that many.
 */
export interface ActorAffinityHolding {
  id: string;
  kind: "affinity";
  affinity: AffinityKind;
  expression: AffinityExpression;
  claimedBy: string | null;
  /** #970: authored on an intact resource's floor holding only; absent reads as 1. */
  stacks?: number;
  /** #971: the charge a claimed grant arrives with (authored on an intact resource's floor holding). */
  mana?: number;
  manaRegen?: number;
}

/** Explicit rewards are separate from the source's current living vital pools. */
export interface ActorVitalHolding {
  id: string;
  kind: "vital";
  vitals: ActorVitalGrant[];
  permanenceMode: ActorHoldingPermanence;
  claimedBy: string | null;
}

export type ActorHolding = ActorAffinityHolding | ActorVitalHolding;

export type ActorDormancy =
  | { mode: 'proximity'; radius: number }
  | { mode: 'room_enter'; area: { x: number; y: number; width: number; height: number } };

export interface ActorRecordBase {
  id: string;
  alignment: ActorAlignment;
  position: ActorPosition;
  lifecycle: ActorLifecycle;
  /** Consecutive completed ticks on exit terrain; omitted means zero. */
  exitDwell?: number;
  /**
   * Id of the ally this actor escorts. While that ally is still `alive`, this actor
   * cannot complete exit dwell (AK-6: minions leaving while the hero stays has no
   * game value). Omitted means no escort exit gate.
   */
  escortOf?: string;
  /**
   * Id of this actor's leader (#408). Each turn the leader pays mana upkeep for it;
   * omitted means it is no one's minion.
   */
  minionOf?: string;
  /**
   * True while the leader could not pay this minion's upkeep (#408): it takes no orders
   * and runs its own motivations until the leader's mana is full again. Omitted means false.
   */
  bondLapsed?: true;
  /**
   * True while the actor's lasting affinity (emit, draw) is off because it could
   * not pay its per-turn mana upkeep; it comes back on when mana is full again.
   * Omitted means false.
   */
  affinityExhausted?: boolean;
  /**
   * The lasting affinities that are off, when only some equipped slots are. Omitted
   * while `affinityExhausted` is true means every equipped slot is off.
   */
  exhaustedAffinityKeys?: ActorAffinityKey[];
  /**
   * The actor whose push raised this barrier (#413). Its owner walks through it; it
   * pays its invested mana down a turn at a time, then erodes. Omitted on authored actors.
   */
  raisedBy?: string;
  /**
   * #420: turns left soaked by a `soak`-trait affinity; each move costs more stamina while
   * soaked. Omitted means dry.
   */
  soaked?: number;
  /**
   * #478: per vital, regen phases left without regeneration after a hit (health, durability,
   * stamina and the vital the hit took). Omitted means none paused.
   */
  regenPaused?: Partial<Record<ActorVitalKind, number>>;
  /**
   * #906: a light fixture's role (`wall` or `standing`). Authoring data only: it names a torch so a
   * client option can set its activation; core reads no rule from it.
   */
  fixture?: 'wall' | 'standing';
  /**
   * #906: the actor is dormant, so none of its lasting affinities is lit (no field, no upkeep) until
   * its trigger holds, when `wakeDormantActors` deletes this. `proximity`: any living external actor
   * within `radius` (Chebyshev). `room_enter`: any living external actor inside `area`. Omitted means awake.
   */
  dormant?: ActorDormancy;
  /**
   * #519: the actors this one keeps watching, by id, in the order it began. Each pays a mana
   * upkeep a turn; a watch ends when mana cannot pay it or the target is gone. Omitted means none.
   */
  watching?: string[];
  /** How many affinities the actor can equip at once, 1..6; omitted means 1. */
  affinitySlots?: number;
  capabilities: ActorCapabilities;
  motivations: string[];
  affinities: ActorAffinityEntry[];
  /** Null means unequipped; an entry must exist for a non-null key. Always the first equipped key. */
  activeAffinityKey: ActorAffinityKey | null;
  /**
   * Every equipped key in equip order, written only when more than one is equipped;
   * omitted means `[activeAffinityKey]`, or nothing when that is null.
   */
  equippedAffinityKeys?: ActorAffinityKey[];
  /**
   * #230: equipped affinities run below the stacks held, by key. Each value is
   * 1..held-1; an equipped key without an entry runs at everything held.
   */
  equippedAffinityStacks?: Partial<Record<ActorAffinityKey, number>>;
  /**
   * #345: equipped affinities run below the intensity held, by key. Each value is
   * 1..held-1; an equipped key without an entry runs at all the intensity it holds.
   */
  equippedAffinityIntensity?: Partial<Record<ActorAffinityKey, number>>;
  holdings: ActorHolding[];
}

/**
 * Single mechanical boundary record for every authored preset. Core must validate
 * numeric bounds, unique IDs/pairs/holdings, and active-key membership at load.
 * The selected defeat vital must exist; the other vitals are optional.
 */
export type ActorRecord = ActorRecordBase & (
  | { defeatVital: "health"; vitals: Partial<Record<ActorVitalKind, ActorVitalRecord>> & { health: ActorVitalRecord } }
  | { defeatVital: "durability"; vitals: Partial<Record<ActorVitalKind, ActorVitalRecord>> & { durability: ActorVitalRecord } }
);


/** Row-major terrain. Destructible barriers are actors, not terrain codes. */
export type TerrainKind = "wall" | "floor" | "spawn" | "exit";
export interface ActorRegistrySnapshot {
  dimensions: { width: number; height: number };
  terrain: TerrainKind[];
  actors: ActorRecord[];
  /** One-turn fields push casts that hit no actor left this tick (#461); absent when none. */
  castTrails?: ActorCastTrail[];
  /** Creeping fields `spread`-trait pushes left where they landed (#421); absent when none. */
  spreadEmbers?: ActorSpreadEmber[];
}

/**
 * Where a `spread`-trait push lands (#421) its field creeps on: each new tick it moves to a
 * neighbouring cell, one intensity weaker, until it reaches 0. It burns where it is that tick.
 * `fresh` marks the tick it landed: the push itself already hit there, so it burns from its first move.
 */
export interface ActorSpreadEmber {
  sourceId: string;
  kind: AffinityKind;
  stacks: number;
  intensity: number;
  position: ActorPosition;
  fresh?: boolean;
}

/**
 * A push cast at a tile that met no actor (#461) leaves a one-turn field of its kind and
 * intensity on every cell it travelled, landing cell included, until the next tick begins.
 */
export interface ActorCastTrail {
  sourceId: string;
  kind: AffinityKind;
  stacks: number;
  intensity: number;
  cells: ActorPosition[];
}

/** Mechanical action vocabulary; runtime supplies artifact envelopes. */
export type ActorAction = { actorId: string; tick: number } & (
  | { kind: "wait"; params?: never }
  // `via` makes it a sprint (#437): two steps in one turn, `via` then `target`.
  | { kind: "move"; params: { target: ActorPosition; via?: ActorPosition } }
  | { kind: "cast_affinity"; params: { targetId: string; target?: never; affinityKey?: ActorAffinityKey }
    | { target: ActorPosition; targetId?: never; affinityKey?: ActorAffinityKey } }
  | { kind: "equip_affinity"; params: { affinityKey: ActorAffinityKey; replaceKey?: ActorAffinityKey; stacks?: number; intensity?: number } }
  | { kind: "unequip_affinity"; params: { affinityKey: ActorAffinityKey } }
  | { kind: "take"; params: { targetId: string; holdingId: string } }
  // #519: begin watching an actor, or stop if already watching it.
  | { kind: "watch"; params: { targetId: string } }
  // #460: raise a line of barriers at a tile with an equipped push (#413's raise, now its own action).
  | { kind: "raise_barrier"; params: { target: ActorPosition; affinityKey?: ActorAffinityKey } }
);

/** ValidationError names a refused move reports (`validate/inputs.ts`). */
export type ActorMoveRejection = 'WrongActor' | 'InvalidCapability' | 'OutOfBounds' | 'NotAdjacent'
  | 'BlockedByWall' | 'ActorCollision';

/**
 * What the cast and affinity rules ask of the actor registry (`actor-registry.ts`, which is one).
 * Declared here so that those rules, which the registry's own imports lead back to, need not import
 * it (#1182).
 */
export interface ActorRegistryPort {
  getActor(id: string): ActorRecord | null;
  getActorsAt(point: ActorPosition): ActorRecord[];
  changeVital(id: string, key: ActorVitalKind, delta: number): number;
  spendAffinityCharge(id: string, key: ActorAffinityKey, cost: number): boolean;
  soakActor(id: string, turns: number): boolean;
  explainMove(id: string, target: ActorPosition, from?: ActorPosition): ActorMoveRejection | null;
  moveActor(id: string, target: ActorPosition): boolean;
  isWall(point: ActorPosition): boolean;
  isMovementBlocked(point: ActorPosition): boolean;
  raiseBarrierAt(point: ActorPosition, record: Omit<ActorRecord, 'id' | 'position'>): string | null;
  leaveCastTrail(trail: ActorCastTrail): void;
}
