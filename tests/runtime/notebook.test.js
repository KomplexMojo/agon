/**
 * The notebook (Darren, 2026-10-30): the player's remembered context, drawn as symbols. A room is
 * one pie, hallways are single lines, and the pie counts only what was seen there.
 */
const assert = require("node:assert/strict");
const { buildNotebook, pieQuarters, PIE_GLYPHS } = require("../../packages/runtime/src/render/notebook.js");

const legend = { wall: "#", floor: ".", fog: "~", wallGlyphs: [] };
const paintMarks = (row) => row.map(({ glyph, mark }) => (mark ? `<${mark}:${glyph}>` : glyph)).join("");
const room = (over = {}) => ({ id: "R1", x: 0, y: 0, width: 4, height: 4, seen: 0, done: 0, explored: false, ...over });

test("pies count only what was seen, and full needs the room explored", () => {
  assert.equal(pieQuarters(room()), 0);
  assert.equal(pieQuarters(room({ explored: true })), 4);
  assert.equal(pieQuarters(room({ seen: 4, done: 1 })), 1);
  assert.equal(pieQuarters(room({ seen: 4, done: 2 })), 2);
  assert.equal(pieQuarters(room({ seen: 4, done: 3 })), 3);
  assert.equal(pieQuarters(room({ seen: 4, done: 4 })), 3);
  assert.equal(pieQuarters(room({ seen: 4, done: 4, explored: true })), 4);
});

test("every pie is one column wide (East Asian Width N, #575)", () => {
  for (const glyph of PIE_GLYPHS) assert.equal([...glyph].length, 1);
  assert.deepEqual(PIE_GLYPHS, ["◌", "◔", "◒", "◕", "◉"]);
});

test("two rooms joined by a hallway are two pies and a single line between them", () => {
  const fog = "~".repeat(16);
  const rows = [fog, "................", fog, fog];
  const rooms = [room({ id: "A", x: 0, y: 0, width: 4, height: 4 }), room({ id: "B", x: 12, y: 0, width: 4, height: 4, seen: 2, done: 1 })];
  const { lines } = buildNotebook({ rows, legend, rooms, player: null });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^◌[─]+◒$/);
});

test("the room you stand in is marked @ and named; nothing noted gives no lines", () => {
  const { lines, here } = buildNotebook({ rows: ["....", "....", "....", "...."], legend, rooms: [room()], player: { x: 1, y: 1 } });
  assert.deepEqual(lines, ["@"]);
  assert.equal(here.id, "R1");
  assert.deepEqual(buildNotebook({ rows: ["~~"], legend, rooms: [] }).lines, []);
});

test("a doorway stub outside one room does not draw phantom hallways through the room", () => {
  // Scale-4 blocks: room body is several notebook cells; a single seen floor tile north of the
  // room hashes into that footprint. Leading it through the body painted corridor art inside a
  // room the player had walked (draw-reach seed 9 playtest). Body-overlap tiles are not hallways.
  const rows = [
    "~~~~~~~~~~~~",
    "~~~~~.~~~~~~",
    "~~........~~",
    "~~........~~",
    "~~........~~",
    "~~........~~",
    "~~........~~",
    "~~........~~",
    "~~........~~",
    "~~........~~",
    "~~~~~~~~~~~~",
    "~~~~~~~~~~~~",
  ];
  const rooms = [room({ x: 2, y: 2, width: 8, height: 8, seen: 40, done: 10 })];
  const { lines } = buildNotebook({ rows, legend, rooms, player: { x: 5, y: 5 }, scale: 4 });
  assert.deepEqual(lines, ["@"], "room is one mark; doorway tile on the body footprint is not a stub");
});

test("spawn or doorway on a room body block is not a dangling corridor stub", () => {
  // full-budget-tactics seed 9: spawn S sits one tile north of the start room but shares the
  // room's notebook cell, which used to render as `│` above `@`.
  const rows = [
    "????????",
    "????S???",
    "???.....",
    "???.....",
    "???.....",
    "???.....",
    "????????",
    "????????",
  ];
  const rooms = [room({ id: "R8", x: 3, y: 2, width: 5, height: 4 })];
  const { lines } = buildNotebook({
    rows, legend: { ...legend, fog: "?", wallGlyphs: ["│", "─", "┌", "┐", "└", "┘", "├", "┤", "┬", "┴", "┼"] },
    rooms, player: { x: 5, y: 2 }, scale: 4,
  });
  assert.deepEqual(lines, ["@"]);
});

test("a short doorway compressed onto room footprints still joins the two marks", () => {
  // Two rooms one tile apart: the door tile sits outside both rects but in a body block, so it
  // must not paint a stub on the footprint — yet the pies still need a line between them.
  const rows = [
    "~~~~~~~~~~~~",
    "~~~~~~~~~~~~",
    "~~....~~~~~~",
    "~~....~~~~~~",
    "~~....~~~~~~",
    "~~....~~~~~~",
    "~~~.~~~~~~~~",
    "~~....~~~~~~",
    "~~....~~~~~~",
    "~~....~~~~~~",
    "~~....~~~~~~",
    "~~~~~~~~~~~~",
  ];
  const rooms = [
    room({ id: "A", x: 2, y: 2, width: 4, height: 4, seen: 1, done: 1, explored: true }),
    room({ id: "B", x: 2, y: 7, width: 4, height: 4, seen: 1, done: 0 }),
  ];
  const { lines } = buildNotebook({ rows, legend, rooms, player: { x: 3, y: 3 }, scale: 4 });
  const drawing = lines.join("\n");
  assert.match(drawing, /@/);
  assert.match(drawing, /◌/);
  // Scale may place the two marks in neighbouring cells (no │ between) or one apart (a │).
  assert.equal(lines.length, 2, "door joins the rooms into one contiguous sketch");
  assert.doesNotMatch(drawing, /[└┘┌┐├┤┬┴┼]/);
});

test("a hallway outside the room footprint still meets the room mark", () => {
  // Room starts at y=5 so body blocks are y>=1; hallway floor at y=1..3 sits in block y=0 and
  // must be led down to the pie (full-budget-tactics seed 9 geometry).
  const rows = Array.from({ length: 16 }, () => "~".repeat(16));
  const put = (x, y, ch) => { const row = [...rows[y]]; row[x] = ch; rows[y] = row.join(""); };
  const rooms = [room({ x: 2, y: 5, width: 8, height: 8, seen: 2, done: 1 })];
  for (let y = 5; y < 13; y += 1) for (let x = 2; x < 10; x += 1) put(x, y, ".");
  put(5, 1, ".");
  put(5, 2, ".");
  put(5, 3, ".");
  const { lines } = buildNotebook({ rows, legend, rooms, player: null, scale: 4 });
  const drawing = lines.join("\n");
  assert.match(drawing, /◒/);
  assert.match(drawing, /│/, "hallway meets the room");
  assert.doesNotMatch(drawing, /[└┘┌┐├┤┬┴┼]/);
});

test("#593: S and E sit beside the pie, start then exit, and their cells say which they are", () => {
  const fog = "~".repeat(16);
  const rows = [fog, fog, fog, fog];
  const both = buildNotebook({ rows, legend, rooms: [room({ start: true, exit: true })], player: null });
  assert.deepEqual(both.lines, ["S◌E"]);
  const start = buildNotebook({ rows, legend, rooms: [room({ start: true })], player: null });
  assert.deepEqual(start.lines, ["◌S"]);
  const none = buildNotebook({ rows, legend, rooms: [room()], player: null });
  assert.deepEqual(none.lines, ["◌"]);
  const painted = buildNotebook({ rows, legend, rooms: [room({ exit: true })], player: null });
  assert.deepEqual(painted.cells.map(paintMarks), ["◌<exit:E>"]);
});

test("#593: with no blank cell beside the pie, the pie takes the colour and the exit wins", () => {
  const rows = ["~~~~~~~~~~~~~~~~", "................", "~~~~~~~~~~~~~~~~", "~~~~~~~~~~~~~~~~"];
  const rooms = [room({ id: "A", x: 0, y: 0, width: 4, height: 4, start: true, exit: true }), room({ id: "B", x: 12, y: 0, width: 4, height: 4 })];
  const lines = buildNotebook({ rows, legend, rooms, player: null }).cells.map(paintMarks);
  // The left of room A is free, the right is the hallway: start takes the left letter only when both fit, so the pie is coloured.
  assert.match(lines[0], /^<exit:◌>[─]+◌$/);
});

test("room graph: one pie per room, single-line hallways, no invented corridor rectangles", () => {
  // generate-random seed 4 topology (AK-13): four rooms in a rectangle, doors on scale-compressed
  // body blocks. Leading A→B and B→A used to paint opposite L-paths into ├┤ corridor boxes.
  const rows = Array.from({ length: 30 }, () => "#".repeat(30));
  const put = (x, y, ch) => { const row = [...rows[y]]; row[x] = ch; rows[y] = row.join(""); };
  for (let y = 2; y < 14; y += 1) for (let x = 5; x < 13; x += 1) put(x, y, "."); // R4
  for (let y = 3; y < 15; y += 1) for (let x = 19; x < 27; x += 1) put(x, y, "."); // R3
  for (let y = 16; y < 28; y += 1) for (let x = 5; x < 13; x += 1) put(x, y, "."); // R2
  for (let y = 16; y < 28; y += 1) for (let x = 15; x < 23; x += 1) put(x, y, "."); // R1
  put(18, 2, "E");
  put(4, 22, "S");
  put(9, 14, ".");
  put(9, 15, ".");
  put(23, 15, ".");
  put(23, 16, ".");
  put(13, 22, ".");
  put(14, 22, ".");

  const rooms = [
    room({ id: "R1", x: 15, y: 16, width: 8, height: 12, seen: 4, done: 4, explored: true }),
    room({ id: "R2", x: 5, y: 16, width: 8, height: 12, seen: 4, done: 4, explored: true, start: true }),
    room({ id: "R3", x: 19, y: 3, width: 8, height: 12, seen: 4, done: 4, explored: true, exit: true }),
    room({ id: "R4", x: 5, y: 2, width: 8, height: 12, seen: 4, done: 4, explored: true }),
  ];
  const { lines } = buildNotebook({
    rows,
    legend: { ...legend, fog: "?", wallGlyphs: ["│", "─", "┌", "┐", "└", "┘", "├", "┤", "┬", "┴", "┼"] },
    rooms,
    player: { x: 6, y: 22 },
    scale: 4,
  });
  const drawing = lines.join("\n");
  const pies = drawing.match(/[◌◔◒◕◉@]/g) || [];
  assert.equal(pies.length, 4, "exactly one pie (or @) per room");
  assert.doesNotMatch(drawing, /[├┤┬┴┼]/, "no junction glyphs from invented corridor rectangles");
  assert.match(drawing, /[│─]/, "connected rooms still show single-line hallways");
  assert.match(drawing, /S/);
  assert.match(drawing, /E/);
});

test("side-by-side rooms may abut pies with no hallway between them", () => {
  // Two rooms whose centres land in neighbouring notebook cells after scale=4.
  const rows = Array.from({ length: 8 }, () => "#".repeat(12));
  const put = (x, y, ch) => { const row = [...rows[y]]; row[x] = ch; rows[y] = row.join(""); };
  for (let y = 2; y < 6; y += 1) for (let x = 2; x < 6; x += 1) put(x, y, ".");
  for (let y = 2; y < 6; y += 1) for (let x = 6; x < 10; x += 1) put(x, y, ".");
  const rooms = [
    room({ id: "A", x: 2, y: 2, width: 4, height: 4, seen: 1, done: 0 }),
    room({ id: "B", x: 6, y: 2, width: 4, height: 4, seen: 1, done: 1, explored: true }),
  ];
  const { lines } = buildNotebook({ rows, legend, rooms, player: null, scale: 4 });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /◌◉|◉◌/);
  assert.doesNotMatch(lines[0], /[─│└┘┌┐├┤┬┴┼]/);
});
