#!/usr/bin/env node
// Draws the sidebar cat's sprite sheets (mods/ws-pet/cat-light.svg and cat-dark.svg) from the pixel
// grid below. The grid is the pixel-art orange tabby read cell by cell (23 x 22); every other frame
// is that grid with a few cells changed. Run `node scripts/make-pet-art.mjs` after changing it and
// commit the SVGs it writes.
//
// A sheet has one frame per column, in the order of FRAMES in pet.js. The mod loads one file and
// shows a window onto it, so a change of frame never waits on an image to load.
//
// Frames the view gives live eyes (sit, tailflick, the thinking and daydreaming ones, earwiggle) have
// none in the picture: the view draws them, one cell wide and two tall, rising from EYES, so they can
// blink and look about. Every other frame has its own eyes in the picture.
//
// After the cat frames the sheet carries the butterfly (two 7 x 5 wing positions), so it never loads
// on its own.
//
// Letters: k outline  w whiskers  O fur  D stripes  P cheeks/mouth  r heart  y sparkle  z sleep
//          c bubble  b butterfly wings  . nothing
// Light themes get the black outline of the original art. A dark theme would swallow black, so its
// sheet draws the outline and whiskers in browns that still show.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FRAMES as ORDER } from "../mods/ws-pet/pet.js";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "mods", "ws-pet");
const COLS = 23;
const ROWS = 22;
/** The eye cell each of the original's eyes is in: [col, row]. The view's live eyes stand on it and rise one cell. */
export const EYES = [[5, 6], [11, 6]];

const FUR = { O: "#ef9e5c", D: "#d97324", P: "#f4b0dc", r: "#e5484d", y: "#ffd34d", z: "#6f9bff", c: "#f2f2f2", b: "#7aa7ff" };
const PALETTES = {
  light: { ...FUR, k: "#000000", w: "#000000" },
  dark: { ...FUR, k: "#5a3a2a", w: "#8c7767" },
};

// The cat as the original art has it, eyes included.
const ORIGINAL = [
  ".....k.....k...........",
  "....kOk...kOk..........",
  "....kODkkkDOk..........",
  "...kOODODODOOk.........",
  "ww.kOOOOOOOOOk.ww......",
  "..kOOOOOOOOOOOk........",
  "wwkOOkOOkOOkOOkww......",
  "..kOPOOkOkOOPOk........",
  ".kOOOOOOOOOOOOOk.......",
  ".kOOOOOOOOOOOOOk.......",
  ".kOOOOOOOOOOOOOk.......",
  ".kOOOOOOOOOOOOOk.......",
  "kOOOOOOOOOOOOOOOk......",
  "kDDOOOOOOOOOOODDk...kk.",
  "kDOOOOOOOOOOOOODk..kOOk",
  "kOOOOOOOOOOOOOOOk..kOk.",
  "kDDOOOOOOOOOOODDk..kDk.",
  "kDOOkOOOOOOOkOODk..kOk.",
  "kOOOkOkOOOkOkOOOkkkODk.",
  ".kOOkOkOOOkOkOOkOODOk..",
  "..kkkOkkkkkOkkkkkkkk...",
  "....kkk...kkk.........."
];

// --- frames: copies of the grid with cells changed ---------------------------------------------
const copy = (grid) => grid.map((r) => [...r]);
const done = (g) => g.map((r) => r.join(""));
const mark = (g, col, row, ch) => { g[row][col] = ch; };
const marks = (g, cells, ch) => cells.forEach(([c, r]) => mark(g, c, r, ch));
const eyesOff = (g) => EYES.forEach(([c, r]) => mark(g, c, r, "O"));
const heart = (g, col, row) => marks(g, [[col, row], [col + 2, row], [col + 1, row + 1]], "r");

// Smiling eyes (^ ^), a deeper blush and an open mouth: the happy face.
function smile(g, mouth = true) {
  eyesOff(g);
  for (const [[c, r], blush] of [[EYES[0], [3, 4, 5]], [EYES[1], [11, 12, 13]]]) {
    marks(g, [[c, r - 1], [c - 1, r], [c + 1, r]], "k");
    blush.forEach((x) => mark(g, x, 7, "P"));
  }
  if (mouth) mark(g, 8, 7, "P");
}
// Eyes shut: a short dash each.
function shut(g) {
  eyesOff(g);
  for (const [c, r] of EYES) marks(g, [[c - 1, r], [c, r], [c + 1, r]], "k");
}

const sit = copy(ORIGINAL); eyesOff(sit);

const happy = copy(sit); smile(happy); heart(happy, 0, 0); heart(happy, 14, 0);

// The tip of the tail leans over the body.
const tailflick = copy(sit);
for (const r of [13, 14, 15]) {
  for (let c = 19; c <= 22; c++) { tailflick[r][c - 1] = sit[r][c]; }
  tailflick[r][22] = ".";
}

// A big yawn: eyes shut, mouth open.
const yawn = copy(sit); shut(yawn); marks(yawn, [[7, 7], [9, 7], [8, 8]], "k"); mark(yawn, 8, 7, "P");

// Asleep: eyes shut, a Z over its head.
const sleep = copy(sit); shut(sleep);
marks(sleep, [[16, 0], [17, 0], [18, 0], [18, 1], [17, 2], [16, 3], [17, 3], [18, 3]], "z");

// On the lookout: wide eyes (two cells square) and a red "!".
const alert = copy(sit);
marks(alert, [[4, 5], [5, 5], [4, 6], [5, 6], [11, 5], [12, 5], [11, 6], [12, 6]], "k");
marks(alert, [[17, 0], [18, 0], [17, 1], [18, 1], [17, 3], [18, 3]], "r");

// Cheering: the happy face and a sparkle each side.
const cheer = copy(sit); smile(cheer);
const sparkle = (g, col, row) => marks(g, [[col + 1, row], [col, row + 1], [col + 1, row + 1], [col + 2, row + 1], [col + 1, row + 2]], "y");
sparkle(cheer, 0, 0); sparkle(cheer, 14, 0);

// Purring: the happy face and hearts that rise, in two positions.
const purrA = copy(sit); smile(purrA); heart(purrA, 0, 1); heart(purrA, 14, 1); heart(purrA, 19, 0);
const purrB = copy(sit); smile(purrB); heart(purrB, 0, 0); heart(purrB, 14, 0); heart(purrB, 19, 2);

// A thought bubble up and to the right (columns 16-22, rows 0-4, three rows inside), with a small
// circle trailing towards the head.
function bubble(g) {
  for (let c = 16; c <= 22; c++) marks(g, [[c, 0], [c, 4]], "k");
  for (let r = 1; r <= 3; r++) { marks(g, [[16, r], [22, r]], "k"); for (let c = 17; c <= 21; c++) mark(g, c, r, "c"); }
  mark(g, 15, 4, "k");
}
// Thinking: the bubble fills with dots, one, two, three. The eyes are live: the view looks up at it.
const think = (dots) => {
  const g = copy(sit);
  bubble(g);
  marks(g, [[17, 2], [19, 2], [21, 2]].slice(0, dots), "k");
  return g;
};
const think1 = think(1), think2 = think(2), think3 = think(3);

// A wink: one eye open, one shut, and a sparkle.
const wink = copy(sit);
marks(wink, [[5, 5], [5, 6], [10, 6], [11, 6], [12, 6]], "k");
sparkle(wink, 14, 0);

// An ear twitch: the left ear's tip leans over.
const earwiggle = copy(sit); mark(earwiggle, 5, 0, "."); mark(earwiggle, 4, 0, "k");

// Content: a happy face with no fuss, no hearts.
const content = copy(sit); smile(content, false);

// Daydreaming of love: a bubble with a heart in it, eyes up at it.
const daydream = copy(sit);
bubble(daydream);
marks(daydream, [[18, 1], [20, 1], [18, 2], [19, 2], [20, 2], [19, 3]], "r");

const GRIDS = { sit, happy, tailflick, yawn, sleep, alert, cheer, purrA, purrB, think1, think2, think3, wink, earwiggle, content, daydream };

// The butterfly that flutters past: two wing positions side by side, after the cat frames.
const BUTTERFLY = [
  ["bb...bb", "bbb.bbb", "bbbkbbb", "bb.k.bb", ".b.k.b."],
  [".b.k.b.", ".bbkbb.", "..bkb..", "..bkb..", "...k..."],
];
const BW = 7;
const BSTRIDE = BW + 1; // a blank column between the two wing positions, so neither bleeds into the other

// One <rect> per run of a colour, shifted right by `ox` cells on the sheet.
function rects(grid, ox, colours) {
  const out = [];
  grid.forEach((row, y) => {
    for (let x = 0; x < row.length; ) {
      const c = row[x];
      let end = x;
      while (end < row.length && row[end] === c) end++;
      if (c !== ".") {
        if (!colours[c]) throw new Error("unknown letter " + c);
        out.push(`<rect x="${ox + x}" y="${y}" width="${end - x}" height="1" fill="${colours[c]}"/>`);
      }
      x = end;
    }
  });
  return out;
}

const frames = ORDER.map((name) => {
  const g = GRIDS[name];
  if (!g) throw new Error(`pet.js lists frame "${name}" but there is no grid for it`);
  const rows = done(g);
  if (rows.length !== ROWS || rows.some((r) => r.length !== COLS)) throw new Error(`${name}: frame must be ${COLS}x${ROWS}`);
  return rows;
});
for (const name of Object.keys(GRIDS)) if (!ORDER.includes(name)) throw new Error(`grid "${name}" is not in pet.js FRAMES`);

for (const [name, colours] of Object.entries(PALETTES)) {
  const all = [
    ...frames.flatMap((frame, i) => rects(frame, i * COLS, colours)),
    ...BUTTERFLY.flatMap((wings, i) => rects(wings, frames.length * COLS + i * BSTRIDE, colours)),
  ];
  const width = frames.length * COLS + BUTTERFLY.length * BSTRIDE;
  writeFileSync(join(OUT, `cat-${name}.svg`), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${ROWS}" shape-rendering="crispEdges">${all.join("")}</svg>\n`);
}
console.log(`wrote cat-light.svg and cat-dark.svg: ${frames.length} frames`);
