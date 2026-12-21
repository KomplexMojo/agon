// #933 (H3): an injection is never a silent change. The Annotator logs each arrival and withdrawal
// the Moderator applied at the tick boundary, first in the tick, as structured entries.
import assert from "node:assert/strict";
import { test } from "vitest";

import { buildBattleLogEntries } from "../../../packages/runtime/src/personas/annotator/battle-log.js";
import { toTurnEvent, TURN_EVENT_KINDS } from "../../../packages/runtime/src/contracts/turn-events.js";

const CLOCK = () => "2026-12-21T00:00:00.000Z";

test("arrivals and withdrawals are logged first in the tick, stamped by the Annotator", () => {
  const entries = buildBattleLogEntries({
    clock: CLOCK,
    battle: {
      tick: 5,
      moves: [{ actorId: "hero-1", from: { x: 1, y: 1 }, to: { x: 2, y: 1 } }],
      injections: [
        { op: "remove", actorId: "imp-1", status: "applied" },
        { op: "add", actorId: "imp-2", category: "warden", position: { x: 7, y: 3 }, status: "applied" },
      ],
    },
  });
  assert.deepEqual(entries.map((entry) => entry.event), ["withdraw", "arrive", "move"]);
  const arrive = entries[1];
  assert.equal(arrive.targetId, "imp-2");
  assert.equal(arrive.category, "warden");
  assert.deepEqual(arrive.at, { x: 7, y: 3 });
  assert.equal(arrive.meta.producedBy, "annotator");
});

test("arrive and withdraw are turn events; where it arrived is kept only for a seat that saw it", () => {
  assert.ok(TURN_EVENT_KINDS.includes("arrive") && TURN_EVENT_KINDS.includes("withdraw"));
  const entry = { tick: 5, event: "arrive", targetId: "imp-2", category: "warden", at: { x: 7, y: 3 } };
  assert.deepEqual(toTurnEvent(entry, 9), { tick: 5, seq: 9, event: "arrive", targetId: "imp-2", category: "warden", at: { x: 7, y: 3 } });
  // Unseen: something arrived, nothing says what or where.
  assert.deepEqual(toTurnEvent(entry, 9, { fromSeen: false }), { tick: 5, seq: 9, event: "arrive" });
  assert.deepEqual(toTurnEvent({ tick: 6, event: "withdraw", targetId: "imp-2" }, 10, { fromSeen: false }), { tick: 6, seq: 10, event: "withdraw" });
});
