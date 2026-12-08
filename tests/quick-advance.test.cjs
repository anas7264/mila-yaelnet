"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const QuickAdvance = require("../static/quick-advance.js");

function fakeClock() {
  let now = 0;
  let nextId = 1;
  const tasks = new Map();
  return {
    setTimeout(callback, delay) {
      const id = nextId++;
      tasks.set(id, { at: now + delay, callback });
      return id;
    },
    clearTimeout(id) { tasks.delete(id); },
    tick(ms) {
      const end = now + ms;
      while (true) {
        const next = [...tasks.entries()].filter(([, task]) => task.at <= end)
          .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!next) break;
        now = next[1].at;
        tasks.delete(next[0]);
        next[1].callback();
      }
      now = end;
    },
    get size() { return tasks.size; }
  };
}

test("correct answer advances after exactly 750ms, not earlier", () => {
  const clock = fakeClock();
  const controller = QuickAdvance.create({ setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
  let advances = 0;
  let current = true;
  assert.equal(controller.schedule({ correct: true, isCurrent: () => current, advance: () => advances++ }), true);
  clock.tick(749);
  assert.equal(advances, 0);
  clock.tick(1);
  assert.equal(advances, 1);
  assert.equal(clock.size, 0);
  assert.equal(controller.pending, false);
});

test("incorrect answers never auto-advance", () => {
  const clock = fakeClock();
  const controller = QuickAdvance.create({ setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
  let advances = 0;
  assert.equal(controller.schedule({ correct: false, isCurrent: () => true, advance: () => advances++ }), false);
  clock.tick(5000);
  assert.equal(advances, 0);
  assert.equal(clock.size, 0);
});

test("manual navigation cancels pending advance and prevents double advance", () => {
  const clock = fakeClock();
  const controller = QuickAdvance.create({ setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
  let advances = 0;
  controller.schedule({ correct: true, isCurrent: () => true, advance: () => advances++ });
  controller.cancel();
  clock.tick(1000);
  assert.equal(advances, 0);
  assert.equal(controller.pending, false);
});

test("reset/unmount cancellation and stale-question guard prevent race conditions", () => {
  const clock = fakeClock();
  const controller = QuickAdvance.create({ setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
  let currentQuestion = "q1";
  let advances = 0;
  controller.schedule({
    correct: true,
    isCurrent: () => currentQuestion === "q1",
    advance: () => advances++
  });
  currentQuestion = "q2";
  clock.tick(750);
  assert.equal(advances, 0);

  controller.schedule({ correct: true, isCurrent: () => true, advance: () => advances++ });
  controller.cancel();
  clock.tick(750);
  assert.equal(advances, 0);
});
