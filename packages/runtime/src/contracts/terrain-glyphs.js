/**
 * The characters a level's tile rows are written in. A contract, not a drawing choice: the Actor reads
 * terrain back from them and the drawing code writes them (#1183).
 */
/**
 * The ASCII glyph for each terrain kind of a unified layout (`layout.data.terrain`).
 * A level's own `layout.data.render` legend, when present, uses the same keys.
 * Destructible barriers are actors, drawn with the `barrier` glyph.
 */
export const ASCII_TERRAIN_GLYPHS = Object.freeze({
  wall: "#",
  floor: ".",
  spawn: "S",
  exit: "E",
  barrier: "B",
});
