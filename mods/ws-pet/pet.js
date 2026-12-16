// What the sidebar cat does and shows. Pure: no host imports, and the clock and the dice come in as
// arguments, so test/pet.test.js can drive it. main.js owns the events and the drawing.
//
// The cat sits still. look() is its decision, highest priority first:
//   purr    4 quick clicks, or the button held down
//   jump    a double-click
//   happy   the pointer is on it, or it was just clicked
//   cheer   an agent just finished
//   alert   an agent is blocked, waiting for you
//   think   an agent is working: a thought bubble with dots
//   sleep   left alone for a minute (never while an agent works)
//   yawn    once, half a minute in
//   moment  a random cute thing: a glance, a wink, an ear wiggle, a contented smile, a daydream,
//           a butterfly (tick() starts one every so often when nothing else is going on)
//   sit     otherwise, blinking now and then and flicking its tail

/** Frame order in the sprite sheets (scripts/make-pet-art.mjs draws them); look().frame is one of these. */
export const FRAMES = [
  "sit", "happy", "tailflick", "yawn", "sleep", "alert", "cheer", "purrA", "purrB",
  "think1", "think2", "think3", "wink", "earwiggle", "content", "daydream",
];

export const TICK_MS = 100;
export const AGENT_POLL_MS = 500;

export const HAPPY_MS = 1800;
export const JUMP_MS = 700;
export const JUMP_PX = 12;
export const PURR_MS = 3000;
export const HOLD_MS = 600; // a held button is petting
export const RAPID_CLICKS = 4; // this many clicks within RAPID_MS purr
export const RAPID_MS = 1500;
export const CHEER_MS = 3000;
export const THINK_DOT_MS = 500; // the bubble gains a dot this often

export const SLEEP_MS = 60000;
export const YAWN_AT = 32000;
export const YAWN_MS = 2500;
export const BLINK_EVERY = 4200;
export const BLINK_MS = 200;
export const FLICK_EVERY = 11000;
export const FLICK_MS = 500;

/** Where the eyes look while it thinks or daydreams: up and to the bubble, in cells. */
export const UP_RIGHT = { x: 1, y: -1 };
const AHEAD = { x: 0, y: 0 };

/** The random moments: how long each lasts and how likely it is, relative to the others. */
export const MOMENTS = [
  { name: "glance", ms: 2400, weight: 3 },
  { name: "wink", ms: 1200, weight: 3 },
  { name: "earwiggle", ms: 800, weight: 3 },
  { name: "content", ms: 3000, weight: 2 },
  { name: "daydream", ms: 3500, weight: 2 },
  { name: "butterfly", ms: 5000, weight: 1 },
];
/** A moment starts this long (min, max ms) after the last one ended, and never right after a touch. */
export const MOMENT_GAP = [8000, 20000];
export const MOMENT_AFTER_TOUCH_MS = 6000;

const between = (rand, lo, hi) => lo + rand() * (hi - lo);

export function createPet(now, rand = Math.random) {
  return {
    hovering: false,
    happyUntil: 0,
    jumpUntil: 0,
    purrUntil: 0,
    downAt: null, // when the button went down, while it is held
    clicks: [], // times of recent clicks
    lastTouch: now, // the last touch or agent event: the sleep and idle clocks run from here
    alert: false,
    working: false,
    cheerUntil: 0,
    seen: null, // each agent's last status, null until the first look
    moment: null, // { name, since, until }: the cute thing it is doing
    nextMomentAt: now + between(rand, MOMENT_GAP[0], MOMENT_GAP[1]),
  };
}

export const hover = (s, over, now) => ({ ...s, hovering: over, lastTouch: now });
export const press = (s, now) => ({ ...s, downAt: now, lastTouch: now });
export const release = (s) => (s.downAt === null ? s : { ...s, downAt: null });

/** A click. `clickCount` is the event's: 2 on a double-click. */
export function clicked(s, clickCount, now) {
  const clicks = [...s.clicks.filter((t) => now - t < RAPID_MS), now];
  return {
    ...s,
    clicks,
    happyUntil: now + HAPPY_MS,
    jumpUntil: clickCount >= 2 ? now + JUMP_MS : s.jumpUntil,
    purrUntil: clicks.length >= RAPID_CLICKS ? now + PURR_MS : s.purrUntil,
    lastTouch: now,
  };
}

/**
 * Takes in the agents (herdr's agents()). It cheers when one that was working finishes, alerts while
 * one is blocked, thinks while one works, and counts any change of status as something happening (it
 * wakes the cat). The first look only learns who is there: an agent that was already done doesn't
 * cheer on startup.
 */
export function observe(s, agents, now) {
  const seen = {};
  for (const a of agents) seen[a.address] = a.status;
  let cheerUntil = s.cheerUntil;
  let changed = false;
  if (s.seen) {
    for (const a of agents) {
      const before = s.seen[a.address];
      if (before === undefined || before === a.status) continue;
      changed = true;
      if (before === "working" && (a.status === "done" || a.status === "idle")) cheerUntil = now + CHEER_MS;
    }
  }
  return {
    ...s,
    seen,
    cheerUntil,
    alert: agents.some((a) => a.status === "blocked"),
    working: agents.some((a) => a.status === "working"),
    lastTouch: changed ? now : s.lastTouch,
  };
}

/** A small bounce, in px above the ground. */
export const hop = (now, amp = 4) => Math.round(Math.abs(Math.sin(now / 140)) * amp);

// One tall arc over `remaining` ms left of a jump.
const jumpHop = (remaining) => Math.round(Math.sin((1 - Math.min(Math.max(remaining / JUMP_MS, 0), 1)) * Math.PI) * JUMP_PX);

const idleFor = (s, now) => Math.max(0, now - s.lastTouch);
const isBlinking = (t) => t % BLINK_EVERY >= BLINK_EVERY - BLINK_MS;

// Whatever outranks the cat's quiet life, or null when it is just sitting there.
function override(s, now) {
  if (now < s.purrUntil || (s.downAt !== null && now - s.downAt >= HOLD_MS)) {
    return { frame: Math.floor(now / 300) % 2 ? "purrB" : "purrA", hop: hop(now, 2), eyes: null };
  }
  if (now < s.jumpUntil) return { frame: "happy", hop: jumpHop(s.jumpUntil - now), eyes: null };
  if (s.hovering || now < s.happyUntil) return { frame: "happy", hop: hop(now), eyes: null };
  if (now < s.cheerUntil) return { frame: "cheer", hop: hop(now), eyes: null };
  if (s.alert) return { frame: "alert", hop: 0, eyes: null };
  if (s.working) {
    const dots = Math.floor(now / THINK_DOT_MS) % 3;
    return { frame: `think${dots + 1}`, hop: 0, eyes: isBlinking(idleFor(s, now)) ? null : UP_RIGHT };
  }
  if (idleFor(s, now) >= SLEEP_MS) return { frame: "sleep", hop: 0, eyes: null };
  return null;
}

const inYawn = (t) => t >= YAWN_AT && t < YAWN_AT + YAWN_MS;

function momentLook(m, now) {
  const p = (now - m.since) / (m.until - m.since); // how far through it is, 0..1
  switch (m.name) {
    case "glance": // left, then right, then back
      return { frame: "sit", hop: 0, eyes: p < 1 / 3 ? { x: -1, y: 0 } : p < 2 / 3 ? { x: 1, y: 0 } : AHEAD };
    case "wink":
      return { frame: "wink", hop: 0, eyes: null };
    case "earwiggle": // one ear twitching: the twitched frame and the plain one, alternating
      return { frame: Math.floor((now - m.since) / 200) % 2 ? "sit" : "earwiggle", hop: 0, eyes: AHEAD };
    case "content":
      return { frame: "content", hop: 0, eyes: null };
    case "daydream":
      return { frame: "daydream", hop: 0, eyes: UP_RIGHT };
    case "butterfly": // flies across, left to right; its eyes go with it
      return {
        frame: "sit", hop: 0, eyes: { x: p < 0.35 ? -1 : p < 0.65 ? 0 : 1, y: -1 },
        fly: { u: p, wing: Math.floor(now / 120) % 2 },
      };
    default:
      return { frame: "sit", hop: 0, eyes: AHEAD };
  }
}

/**
 * What to draw at `now`: a frame name (one of FRAMES), how many px off the ground, and, for the
 * frames whose eyes the view draws itself, where they look ({x, y} in cells, or null while blinking;
 * every other frame has its eyes in the picture). During the butterfly, also `fly`: how far across
 * the strip it is (u, 0..1) and which of its two wing positions.
 */
export function look(s, now) {
  const o = override(s, now);
  if (o) return o;
  const t = idleFor(s, now);
  if (inYawn(t)) return { frame: "yawn", hop: 0, eyes: null };
  // A moment belongs to the quiet stretch it began in: any touch or agent event since ends it.
  if (s.moment && s.moment.since >= s.lastTouch && now < s.moment.until) return momentLook(s.moment, now);
  const flicking = t % FLICK_EVERY >= FLICK_EVERY - FLICK_MS;
  return { frame: flicking ? "tailflick" : "sit", hop: 0, eyes: isBlinking(t) ? null : AHEAD };
}

/**
 * Moves the cat's own clock on: ends a moment that has run its time, and starts a new one when the
 * cat has been quiet long enough. Call it every tick with a source of randomness (0..1).
 */
export function tick(s, now, rand = Math.random) {
  if (s.moment && now >= s.moment.until) {
    return { ...s, moment: null, nextMomentAt: now + between(rand, MOMENT_GAP[0], MOMENT_GAP[1]) };
  }
  if (s.moment) return s;
  if (now < Math.max(s.nextMomentAt, s.lastTouch + MOMENT_AFTER_TOUCH_MS)) return s;
  if (override(s, now) || inYawn(idleFor(s, now))) return s; // busy with something else: not now
  let r = rand() * MOMENTS.reduce((sum, m) => sum + m.weight, 0);
  const pick = MOMENTS.find((m) => (r -= m.weight) < 0) ?? MOMENTS[0];
  return { ...s, moment: { name: pick.name, since: now, until: now + pick.ms } };
}
