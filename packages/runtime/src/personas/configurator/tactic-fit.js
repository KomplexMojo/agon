/**
 * #1041 — tactics add no more than the level has tiles for. Each tactic is sized to its room and its
 * budget share; together, in a small level, they could ask for more things than it holds, and the
 * whole level was refused. The one adding the most gives one up until everything fits, and its report
 * row says so, as it does for the budget (`fitRetinues`, `fitTacticHazards`).
 */
const ADDED = Object.freeze([["minions", "minions"], ["hazards", "hazards"]]);

const addedBy = (row) => ADDED.flatMap(([field]) => (Array.isArray(row?.[field]) ? row[field] : []).map(({ id }) => id));

/**
 * `added` is what `compileTactics` made: `{ report, actors, hazards, placement }`. `fits(added)` says
 * whether the level seats it. Returns it as is when it fits, or when giving things up does not help:
 * then the tactics are not the reason, and the placement refuses the level with its own.
 */
export function fitTacticsToTiles(added, fits) {
  if (added.actors.length + added.hazards.length === 0 || fits(added)) return added;
  const dropped = new Set();
  const left = added.report.map(addedBy);
  for (;;) {
    const most = left.reduce((best, ids, index) => (ids.length > 0 && (best < 0 || ids.length >= left[best].length) ? index : best), -1);
    if (most < 0) return added;
    dropped.add(left[most].pop());
    const smaller = without(added, dropped);
    if (fits(smaller)) return smaller;
  }
}

function without({ report, actors, hazards, placement }, dropped) {
  const kept = ({ id }) => !dropped.has(id);
  return {
    report: report.map((row) => ADDED.reduce((next, [field, noun]) => {
      if (!Array.isArray(row?.[field])) return next;
      const stay = row[field].filter(kept);
      if (stay.length === row[field].length) return next;
      const note = `the level has tiles for ${stay.length} of ${row[field].length} ${noun}`;
      return { ...next, [field]: stay, ...(Array.isArray(row.shrines) ? { shrines: row.shrines.filter(kept) } : {}),
        note: next.note ? `${next.note}; ${note}` : note };
    }, row)),
    actors: actors.filter(kept),
    hazards: hazards.filter(kept),
    placement: placement.filter(({ subject }) => !dropped.has(subject?.ref)),
  };
}
