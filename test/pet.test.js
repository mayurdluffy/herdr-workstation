import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FRAMES, MOMENTS, MOMENT_GAP, MOMENT_AFTER_TOUCH_MS, UP_RIGHT, THINK_DOT_MS,
  createPet, hover, press, release, clicked, observe, look, tick, hop,
  HAPPY_MS, JUMP_MS, JUMP_PX, PURR_MS, HOLD_MS, CHEER_MS, SLEEP_MS, YAWN_AT, YAWN_MS,
  BLINK_EVERY, BLINK_MS, FLICK_EVERY, FLICK_MS, RAPID_CLICKS,
} from "../mods/ws-pet/pet.js";

const agent = (address, status) => ({ address, status });
const frame = (s, now) => look(s, now).frame;
const fixed = (v) => () => v;
const AHEAD = { x: 0, y: 0 };

test("every frame look() can return is in the sprite sheet", () => {
  const s = createPet(0, fixed(0));
  const seen = new Set();
  const states = [
    s, hover(s, true, 0), clicked(s, 2, 0), clicked(s, 1, 0), press(s, 0),
    observe(s, [agent("a", "blocked")], 0), observe(s, [agent("a", "working")], 0), { ...s, cheerUntil: 1e9 },
    ...MOMENTS.map((m) => ({ ...s, moment: { name: m.name, since: 0, until: 1e9 } })),
  ];
  for (const st of states) for (let t = 0; t < 120000; t += 50) seen.add(frame(st, t));
  for (const f of seen) assert.ok(FRAMES.includes(f), f);
  assert.equal(new Set(FRAMES).size, FRAMES.length);
});

test("left alone it just sits, its eyes looking ahead", () => {
  assert.deepEqual(look(createPet(0), 1000), { frame: "sit", hop: 0, eyes: AHEAD });
});

test("hovering makes it happy and leaving ends it", () => {
  const s = hover(createPet(0), true, 1000);
  assert.equal(frame(s, 1500), "happy");
  assert.equal(frame(hover(s, false, 2000), 2500), "sit");
});

test("a click keeps it happy for a while, then it settles", () => {
  const s = clicked(createPet(0), 1, 5000);
  assert.equal(frame(s, 5000), "happy");
  assert.equal(frame(s, 5000 + HAPPY_MS - 1), "happy");
  assert.equal(frame(s, 5000 + HAPPY_MS), "sit");
});

test("a double-click jumps: one tall arc, then back to the ground", () => {
  const s = clicked(createPet(0), 2, 10000);
  assert.equal(look(s, 10000).hop, 0);
  assert.equal(look(s, 10000 + JUMP_MS / 2).hop, JUMP_PX);
  assert.equal(look(s, 10000 + JUMP_MS - 1).hop <= 1, true);
  assert.equal(look(s, 10000 + JUMP_MS + 1).hop <= 4, true); // back to a click's small bounce
  assert.equal(look(s, 10000 + JUMP_MS / 2).frame, "happy");
});

test("four quick clicks purr, slow ones don't", () => {
  let s = createPet(0);
  for (let i = 0; i < RAPID_CLICKS; i++) s = clicked(s, 1, 1000 + i * 300);
  const at = 1000 + (RAPID_CLICKS - 1) * 300;
  assert.match(frame(s, at + 10), /^purr[AB]$/);
  assert.doesNotMatch(frame(s, at + PURR_MS + 10), /^purr/);

  let slow = createPet(0);
  for (let i = 0; i < RAPID_CLICKS; i++) slow = clicked(slow, 1, i * 2000);
  assert.equal(frame(slow, 3 * 2000 + 10), "happy");
});

test("purring alternates two frames", () => {
  const s = { ...createPet(0), purrUntil: 1e9 };
  const names = new Set([0, 300, 600, 900].map((t) => frame(s, t)));
  assert.deepEqual([...names].sort(), ["purrA", "purrB"]);
});

test("holding the button down purrs after a moment, and letting go stops it", () => {
  const s = press(createPet(0), 1000);
  assert.equal(frame(s, 1000 + HOLD_MS - 1), "sit");
  assert.match(frame(s, 1000 + HOLD_MS), /^purr[AB]$/);
  assert.equal(frame(release(s), 1000 + HOLD_MS + 50), "sit");
});

test("an agent finishing makes it cheer, but only when it was seen working", () => {
  let s = observe(createPet(0), [agent("a", "working")], 1000);
  s = observe(s, [agent("a", "done")], 5000);
  assert.equal(frame(s, 5000), "cheer");
  assert.equal(frame(s, 5000 + CHEER_MS), "sit");
  // finishing while you look at it goes working -> idle: cheer too
  let t = observe(createPet(0), [agent("b", "working")], 1000);
  t = observe(t, [agent("b", "idle")], 2000);
  assert.equal(frame(t, 2000), "cheer");
});

test("an agent that is already done when it first looks doesn't cheer", () => {
  const s = observe(createPet(0), [agent("a", "done"), agent("b", "idle")], 1000);
  assert.equal(frame(s, 1000), "sit");
  // nor does an agent that merely appears, or goes idle -> done
  let t = observe(s, [agent("a", "done"), agent("b", "idle"), agent("c", "done")], 2000);
  assert.equal(frame(t, 2000), "sit");
  t = observe(t, [agent("a", "done"), agent("b", "done"), agent("c", "done")], 3000);
  assert.equal(frame(t, 3000), "sit");
});

test("it is alert while any agent is blocked and relaxes when none is", () => {
  let s = observe(createPet(0), [agent("a", "working"), agent("b", "idle")], 1000);
  s = observe(s, [agent("a", "blocked"), agent("b", "idle")], 2000);
  assert.equal(frame(s, 2500), "alert");
  assert.equal(frame(s, 500000), "alert"); // doesn't give up, even asleep-length later
  s = observe(s, [agent("a", "idle"), agent("b", "idle")], 3000);
  assert.notEqual(frame(s, 3500), "alert");
});

test("while an agent works it thinks: a bubble gaining dots, eyes up on it", () => {
  const s = observe(createPet(0), [agent("a", "working")], 1000);
  const frames = [0, 1, 2, 3].map((i) => frame(s, 1000 + i * THINK_DOT_MS));
  assert.equal(new Set(frames.slice(0, 3)).size, 3); // three different dot counts...
  assert.deepEqual(frames.slice(0, 3).sort(), ["think1", "think2", "think3"]);
  assert.equal(frames[3], frames[0]); // ...in a loop
  assert.deepEqual(look(s, 1100).eyes, UP_RIGHT);
  assert.equal(look(s, 1100).hop, 0);
  // it stops thinking when the agent stops
  const idle = observe(s, [agent("a", "idle")], 5000);
  assert.doesNotMatch(frame(idle, 6000), /^think/);
});

test("thinking never falls asleep, however long the agent works", () => {
  const s = observe(createPet(0), [agent("a", "working")], 0);
  assert.match(frame(s, SLEEP_MS * 5), /^think/);
});

test("priority: touch beats cheer beats alert beats thinking", () => {
  let s = observe(createPet(0), [agent("a", "working")], 0);
  assert.match(frame(s, 50), /^think/);
  s = observe(s, [agent("a", "blocked"), agent("b", "working")], 100);
  assert.equal(frame(s, 200), "alert");
  s = { ...s, cheerUntil: 10000 };
  assert.equal(frame(s, 200), "cheer");
  assert.equal(frame(hover(s, true, 150), 200), "happy");
  assert.match(frame(press(s, 0), HOLD_MS + 1), /^purr/);
});

test("left alone for a minute it falls asleep", () => {
  const s = createPet(0);
  assert.notEqual(frame(s, SLEEP_MS - 1), "sleep");
  assert.equal(frame(s, SLEEP_MS), "sleep");
});

test("a touch, or an agent changing status, wakes it", () => {
  const s = createPet(0);
  assert.equal(frame(s, SLEEP_MS + 10), "sleep");
  assert.equal(frame(hover(s, true, SLEEP_MS + 10), SLEEP_MS + 20), "happy");
  assert.notEqual(frame(hover(hover(s, true, SLEEP_MS + 10), false, SLEEP_MS + 30), SLEEP_MS + 40), "sleep");
  let a = observe(s, [agent("x", "idle")], 1000);
  assert.equal(frame(a, SLEEP_MS + 10), "sleep");
  a = observe(a, [agent("x", "done")], SLEEP_MS + 10); // something happened
  assert.notEqual(frame(a, SLEEP_MS + 20), "sleep");
});

test("idle life: a blink, a tail flick and a yawn, on a fixed clock", () => {
  const s = createPet(0);
  assert.deepEqual(look(s, BLINK_EVERY - BLINK_MS - 1).eyes, AHEAD);
  assert.equal(look(s, BLINK_EVERY - BLINK_MS).eyes, null);
  assert.deepEqual(look(s, BLINK_EVERY).eyes, AHEAD);
  assert.equal(frame(s, FLICK_EVERY - FLICK_MS - 1), "sit");
  assert.equal(frame(s, FLICK_EVERY - FLICK_MS), "tailflick");
  assert.equal(frame(s, FLICK_EVERY), "sit");
  assert.notEqual(frame(s, YAWN_AT - 1), "yawn");
  assert.equal(frame(s, YAWN_AT), "yawn");
  assert.equal(frame(s, YAWN_AT + YAWN_MS), "sit");
  assert.notEqual(frame(s, YAWN_AT + YAWN_MS + 5000), "yawn");
});

test("the idle clock restarts after a touch", () => {
  const s = hover(hover(createPet(0), true, 50000), false, 50000);
  assert.notEqual(frame(s, 50000 + 5000), "sleep");
  assert.equal(frame(s, 50000 + SLEEP_MS), "sleep");
});

test("a new pet's first moment is a while away", () => {
  const early = createPet(0, fixed(0));
  assert.equal(early.nextMomentAt, MOMENT_GAP[0]);
  assert.equal(createPet(0, fixed(1)).nextMomentAt, MOMENT_GAP[1]);
});

test("when quiet for long enough it does a cute thing, chosen by the dice", () => {
  const s = createPet(0, fixed(0)); // first moment due at 8s
  assert.equal(tick(s, MOMENT_GAP[0] - 1, fixed(0)).moment, null);
  const first = tick(s, MOMENT_GAP[0], fixed(0));
  assert.equal(first.moment.name, MOMENTS[0].name);
  assert.equal(first.moment.until, MOMENT_GAP[0] + MOMENTS[0].ms);
  // every moment is reachable, and the weights decide which
  const names = new Set();
  for (let r = 0; r < 1; r += 0.01) names.add(tick(s, MOMENT_GAP[0], fixed(r)).moment.name);
  assert.deepEqual([...names].sort(), MOMENTS.map((m) => m.name).sort());
  assert.equal(tick(s, MOMENT_GAP[0], fixed(0.999999)).moment.name, MOMENTS.at(-1).name);
});

test("a moment shows on screen while it lasts, then the next one is scheduled", () => {
  let s = tick(createPet(0, fixed(0)), 9000, fixed(0)); // a glance
  assert.equal(look(s, 9500).frame, "sit");
  assert.deepEqual([look(s, 9100).eyes, look(s, 9900).eyes, look(s, 10500).eyes, look(s, 11200).eyes],
    [{ x: -1, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 0 }, AHEAD]);
  s = tick(s, s.moment.until, fixed(0.5));
  assert.equal(s.moment, null);
  const gap = s.nextMomentAt - 11400;
  assert.ok(gap >= MOMENT_GAP[0] && gap <= MOMENT_GAP[1]);
  assert.equal(tick(s, s.nextMomentAt - 1, fixed(0)).moment, null);
  assert.ok(tick(s, s.nextMomentAt, fixed(0)).moment);
});

test("each cute thing looks like itself", () => {
  const at = (name) => ({ ...createPet(0), moment: { name, since: 0, until: 10000 } });
  assert.equal(frame(at("wink"), 500), "wink");
  assert.equal(frame(at("content"), 500), "content");
  assert.deepEqual(look(at("daydream"), 500), { frame: "daydream", hop: 0, eyes: UP_RIGHT });
  // an ear twitching: the twitch frame and the plain one, back and forth
  assert.deepEqual([0, 200, 400, 600].map((t) => frame(at("earwiggle"), t)), ["earwiggle", "sit", "earwiggle", "sit"]);
  // the butterfly crosses the strip left to right while the eyes go with it
  const b = (t) => look(at("butterfly"), t * 100); // moment lasts 10s here
  assert.equal(b(1).fly.u < b(50).fly.u, true);
  assert.equal(b(50).fly.u < b(90).fly.u, true);
  assert.deepEqual([b(5).eyes.x, b(50).eyes.x, b(95).eyes.x], [-1, 0, 1]);
  assert.equal(b(5).eyes.y, -1);
  assert.ok([0, 1].includes(b(5).fly.wing));
  assert.equal(look(at("glance"), 100).fly, undefined);
});

test("a touch ends a cute thing, and none starts soon after one", () => {
  let s = tick(createPet(0, fixed(0)), 9000, fixed(0.99)); // the butterfly
  assert.equal(s.moment.name, "butterfly");
  assert.ok(look(s, 9500).fly);
  s = hover(s, true, 9600);
  assert.equal(look(s, 9700).fly, undefined); // happy now
  s = hover(s, false, 9800);
  assert.equal(look(s, 10000).fly, undefined); // and the moment doesn't come back
  s = tick(s, 14100, fixed(0)); // its time is up
  assert.equal(s.moment, null);
  // and the next one waits for quiet after the touch
  const next = { ...s, nextMomentAt: 0 };
  assert.equal(tick(next, 9800 + MOMENT_AFTER_TOUCH_MS - 1, fixed(0)).moment, null);
  assert.ok(tick(next, 9800 + MOMENT_AFTER_TOUCH_MS, fixed(0)).moment);
});

test("no cute thing starts while it's busy with something else", () => {
  const due = (s) => ({ ...s, nextMomentAt: 0, lastTouch: -1e9 });
  const base = createPet(100000, fixed(0));
  assert.ok(tick(due({ ...base, lastTouch: 100000 - 1000 }), 100000, fixed(0)).moment === null); // just touched
  assert.equal(tick(due(hover(base, true, 0)), 100000, fixed(0)).moment, null);
  assert.equal(tick(due(observe(base, [agent("a", "blocked")], 0)), 100000, fixed(0)).moment, null);
  assert.equal(tick(due(observe(base, [agent("a", "working")], 0)), 100000, fixed(0)).moment, null);
  const asleep = due(base);
  assert.equal(tick({ ...asleep, lastTouch: 0 }, SLEEP_MS + 1000, fixed(0)).moment, null);
  const yawning = { ...base, nextMomentAt: 0, lastTouch: 0 };
  assert.equal(tick(yawning, YAWN_AT + 10, fixed(0)).moment, null);
});

test("the bounce stays within a few pixels of the ground", () => {
  for (let t = 0; t < 5000; t += 37) assert.ok(hop(t) >= 0 && hop(t) <= 4);
});
