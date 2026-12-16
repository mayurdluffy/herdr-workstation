// An orange tabby that sits in the sidebar above Settings and reacts: to touch (happy when you point
// at it or click, a jump at a double-click, purring when petted), to your agents (a thought bubble
// while one works, an alert when one needs you, a cheer when one finishes) and to being left alone
// (blinks, yawns, falls asleep, and now and then does something cute on its own).
// What it does when is in pet.js; this wires events to it and draws it. The pictures are one sprite
// sheet per theme brightness (scripts/make-pet-art.mjs), one frame per column in FRAMES order.
import { View, div, image } from "gpui-kit";
import { checking, theme, agents, run } from "herdr";
import {
  FRAMES, TICK_MS, AGENT_POLL_MS,
  createPet, hover, press, release, clicked, observe, tick, look,
} from "./pet.js";

const COLS = 23; // cells across one frame of the art
const ROWS = 22;
const CELL = 1.5; // px a cell is drawn at
const W = COLS * CELL;
const H = ROWS * CELL;
const EYES = [[5, 6], [11, 6]]; // the eye cell [col, row] of each eye the view draws; as EYES in make-pet-art.mjs
const EYE_CELLS = 2; // live eyes are one cell wide and this many tall, rising from that cell
const BW = 7; // the butterfly: cells across one wing position...
const BH = 5; // ...and tall; two positions sit on the sheet after the cat frames, a blank column apart
const BSTRIDE = BW + 1;
const SHEET_COLS = FRAMES.length * COLS + 2 * BSTRIDE;

// Light or dark chrome? Anything we can't read counts as dark, the app's usual look.
function isDark(color) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(String(color ?? ""));
  if (!m) return true;
  const [r, g, b] = [m[1], m[2], m[3]].map((h) => parseInt(h, 16));
  return 0.299 * r + 0.587 * g + 0.114 * b < 140;
}

export default class PixelPet extends View {
  init(_props, cx) {
    this.pet = createPet(Date.now());
    this.shown = ""; // what is on screen, to redraw only when it changes
    this.polledAt = 0;
    if (checking()) return;
    cx.timer.every(TICK_MS, (cx) => {
      const now = Date.now();
      if (now - this.polledAt >= AGENT_POLL_MS) {
        this.polledAt = now;
        this.pet = observe(this.pet, agents(), now);
      }
      this.pet = tick(this.pet, now);
      if (JSON.stringify(look(this.pet, now)) !== this.shown) cx.notify();
    });
  }

  render() {
    const t = theme();
    const l = look(this.pet, Date.now());
    this.shown = JSON.stringify(l);
    const dark = isDark(t.chrome);
    const sheet = dark ? "mods/ws-pet/cat-dark.svg" : "mods/ws-pet/cat-light.svg";
    const ink = dark ? "#5a3a2a" : "#000000"; // the outline colour of that sheet, for the eyes
    // The whole sheet, shifted left by `cells` so the wanted piece shows in a window: it loads once,
    // so a change of frame never flashes empty.
    const window = (cells) => image(sheet).absolute().left(-cells * CELL).top(0).w(SHEET_COLS * CELL).h(H);
    const col = FRAMES.indexOf(l.frame);

    const cat = div().id("pixel-pet").relative().w(W).h(H).flex_none().overflow_hidden()
      .mb(l.hop).cursor_pointer()
      .on_hover((over, cx) => { this.pet = hover(this.pet, over, Date.now()); cx.notify(); })
      .on_mouse_down("left", (_e, cx) => { this.pet = press(this.pet, Date.now()); cx.notify(); })
      .on_window_mouse_up("left", (_e, cx) => { if (this.pet.downAt !== null) { this.pet = release(this.pet); cx.notify(); } })
      .on_click((e, cx) => {
        this.pet = clicked(this.pet, e.click_count, Date.now());
        // An alerting cat takes you to the agent that needs you.
        const blocked = this.pet.alert ? agents().find((a) => a.status === "blocked") : null;
        if (blocked) run("agent.focus", { terminal: blocked.address });
        cx.notify();
      })
      .child(window(col * COLS))
      // The eyes of the frames that have none drawn in: a cell wide, two tall, looking where told.
      .children(l.eyes ? EYES.map(([c, r]) => div().absolute()
        .left((c + l.eyes.x) * CELL).top((r - (EYE_CELLS - 1) + l.eyes.y) * CELL)
        .w(CELL).h(EYE_CELLS * CELL).bg(ink)) : []);

    // The butterfly crosses the whole strip above the cat: two spacers sized u : 1-u put it u of the way.
    const fly = l.fly
      ? div().absolute().top(0).left(0).right(0).flex().items_start()
        .child(div().flex_grow(l.fly.u).flex_shrink(1).flex_basis(0))
        .child(div().relative().w(BW * CELL).h(BH * CELL).flex_none().overflow_hidden()
          .mt(2 + Math.round(3 + 3 * Math.sin(l.fly.u * 12.57)))
          .child(window(FRAMES.length * COLS + l.fly.wing * BSTRIDE)))
        .child(div().flex_grow(1 - l.fly.u).flex_shrink(1).flex_basis(0))
      : null;

    return div().size_full().bg(t.chrome).relative().flex().items_end().justify_center().pb(4)
      .child(cat)
      .children(fly ? [fly] : []);
  }
}
