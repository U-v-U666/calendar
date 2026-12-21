const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../app/calendar-swipe.js'), 'utf8');

function setup(previewDelay = 0, readyDelay = 0, context = 'month') {
  const listeners = new Map(), timers = new Map();
  const document = { addEventListener: (type, listener) => listeners.set(type, listener) };
  const window = { addEventListener() {} };
  const inside = {}, outside = {};
  let now = 0, nextTimer = 0;
  const turns = [], previews = [];
  const advance = ms => {
    now += ms;
    for (const [id, timer] of timers) if (timer.at <= now) { timers.delete(id); timer.callback(); }
  };
  const viewport = {
    contains: target => target === inside,
    getBoundingClientRect: () => ({ left: 100, right: 900, top: 100, bottom: 700, width: 800, height: 600 }),
    clientWidth: 800, clientHeight: 600,
  };
  vm.runInNewContext(source, { window, document, performance: { now: () => now },
    setTimeout: (callback, delay) => { const id = ++nextTimer; timers.set(id, { callback, at: now + delay }); return id; },
    clearTimeout: id => timers.delete(id) });
  const swipe = new window.CalenderSwipe({ element: document, viewport, context: () => context, onPreview: (direction, axis) => {
    advance(previewDelay);
    const preview = { direction, axis, progress: 0, decisions: [], canceled: false };
    previews.push(preview);
    const handle = { preparing: readyDelay > 0, move: value => { preview.progress = value; },
      settle: commit => { preview.decisions.push(commit); if (commit) turns.push(direction); },
      cancel: () => { preview.canceled = true; } };
    if (readyDelay) handle.ready = new Promise(resolve => {
      timers.set(++nextTimer, { at: now + readyDelay, callback: () => { handle.preparing = false; resolve(); } });
    });
    return handle;
  } });
  const wheel = (deltaX, { delay = 16, deltaY = 0, target = inside, clientX = 300, clientY = 300, ctrlKey = false } = {}) => {
    advance(delay);
    const event = { target, deltaX, deltaY, deltaMode: 0, clientX, clientY, ctrlKey, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} };
    listeners.get('wheel')(event);
    return event.defaultPrevented;
  };
  return { wheel, turns, previews, outside, advance, listeners,
    phase: (phase, dx = 0, dy = 0, pinch = 0) => swipe.onTouchpadPhase({ phase, x: 300, y: 300, dx, dy, pinch }) };
}

test('page displacement follows accumulated wheel distance before release', () => {
  const { wheel, previews, turns, advance } = setup();
  wheel(20);
  assert.equal(previews[0].progress, 20 / 800);
  wheel(40);
  assert.equal(previews[0].progress, 60 / 800);
  wheel(-15);
  assert.equal(previews[0].progress, 45 / 800);
  assert.deepEqual(turns, []);
  assert.deepEqual(previews[0].decisions, []);
  advance(140);
  assert.deepEqual(previews[0].decisions, [false], 'A short drag springs back only after release.');
});

test('a long fluctuating burst and its inertia settle at most one page', () => {
  const { wheel, turns, previews, advance } = setup();
  for (const dx of [80, 80, 80, 40, 20, 5, 1, 8, 24, 80, 80, 40, 10, 2]) wheel(dx);
  assert.deepEqual(turns, [], 'Crossing the threshold does not flip while fingers are moving.');
  advance(140);
  assert.deepEqual(turns, [1]);
  assert.equal(previews.length, 1);
  advance(1000);
  assert.deepEqual(turns, [1]);
});

test('returning toward the starting point cancels a previously large drag', () => {
  const { wheel, turns, previews, advance } = setup();
  wheel(250);
  wheel(-220);
  assert.equal(previews[0].progress, 30 / 800);
  advance(140);
  assert.deepEqual(turns, []);
  assert.deepEqual(previews[0].decisions, [false]);
});

test('reversing across the origin previews the other neighbor and commits only that page', () => {
  const { wheel, previews, turns, advance } = setup();
  wheel(240);
  wheel(-480);
  assert.equal(previews[0].canceled, true);
  assert.equal(previews[1].direction, -1);
  assert.equal(previews[1].progress, 240 / 800);
  advance(140);
  assert.deepEqual(turns, [-1]);
});

test('a drag is limited to one page and reversing from the limit moves immediately', () => {
  const { wheel, previews, turns, advance } = setup();
  wheel(5000);
  assert.ok(previews[0].progress < 1);
  wheel(-100);
  assert.equal(previews[0].progress, 700 / 800);
  advance(140);
  assert.deepEqual(turns, [1]);
});

test('an expensive preview render does not split one continuous gesture into multiple pages', () => {
  const { wheel, previews, turns, advance } = setup(220);
  wheel(80);
  wheel(80);
  wheel(80);
  assert.equal(previews.length, 1);
  assert.deepEqual(turns, []);
  advance(140);
  assert.deepEqual(turns, [1]);
});

test('asynchronous snapshot preparation cannot release a gesture before it becomes interactive', async () => {
  const { wheel, previews, turns, advance } = setup(0, 220);
  wheel(80);
  advance(180);
  assert.deepEqual(previews[0].decisions, []);
  wheel(80);
  advance(30);
  await Promise.resolve();
  wheel(80);
  assert.equal(previews.length, 1);
  assert.deepEqual(turns, []);
  advance(140);
  assert.deepEqual(turns, [1]);
});

test('successive gestures work on ancestor targets without moving or clicking', () => {
  const { wheel, turns, outside, advance } = setup();
  wheel(240);
  advance(140);
  assert.equal(wheel(240, { delay: 300, target: outside }), true);
  advance(140);
  assert.equal(wheel(-240, { delay: 300, target: outside }), true);
  advance(140);
  assert.deepEqual(turns, [1, 1, -1]);
  assert.equal(wheel(240, { delay: 300, target: outside, clientY: 50 }), false);
  assert.deepEqual(turns, [1, 1, -1]);
});

test('vertical input and pinch zoom do not start horizontal previews', () => {
  const { wheel, previews, advance } = setup();
  assert.equal(wheel(0, { deltaY: 40 }), false);
  wheel(240);
  assert.equal(previews.length, 0, 'The axis stays vertical for this gesture.');
  advance(140);
  assert.equal(wheel(240, { ctrlKey: true }), false);
  assert.equal(previews.length, 0);
});

test('an interrupted gesture cancels its preview and cannot commit from a leftover timer', () => {
  const { wheel, previews, turns, advance, listeners } = setup();
  wheel(240);
  listeners.get('keydown')({ key: 'Escape' });
  assert.equal(previews[0].canceled, true);
  advance(1000);
  assert.deepEqual(turns, []);
});

test('native contact holds the page still during a pause and starts snapping on release', () => {
  const { phase, wheel, previews, turns, advance } = setup();
  phase('begin');
  phase('move', .18);
  wheel(120); // Browser packets between raw contact reports must be ignored.
  advance(2000);
  assert.equal(previews[0].progress, 180 / 800);
  assert.deepEqual(previews[0].decisions, []);
  phase('release');
  assert.deepEqual(previews[0].decisions, [true]);
  assert.deepEqual(turns, [1]);
  // An arbitrarily long inertia tail may not move or turn another page.
  for (const dx of [120, 60, 20, -10, 8]) assert.equal(wheel(dx, { delay: 300 }), true);
  assert.equal(previews[0].progress, 180 / 800);
  assert.equal(previews.length, 1);
  phase('begin');
  phase('move', -.18);
  phase('release');
  assert.deepEqual(turns, [1, -1]);
});

test('release before the page snapshot is ready chooses the destination immediately', () => {
  const { phase, wheel, previews, turns } = setup(0, 300);
  phase('begin');
  phase('move', .04);
  phase('release');
  assert.deepEqual(previews[0].decisions, [false]);
  wheel(300);
  assert.deepEqual(turns, []);
  assert.equal(previews.length, 1);
});

test('rapid native gestures use absolute displacement and have independent release decisions', () => {
  const { phase, wheel, previews, turns } = setup();
  for (const direction of [1, 1, -1, 1, -1]) {
    phase('begin');
    phase('move', direction * .05);
    wheel(direction * 500);
    phase('move', direction * .23);
    phase('release');
    wheel(-direction * 500);
  }
  assert.deepEqual(turns, [1, 1, -1, 1, -1]);
  assert.equal(previews.length, 5);
  assert.ok(previews.every(preview => preview.progress === .23 * 1000 / 800));
});

test('native vertical and pinch gestures leave their browser actions available', () => {
  const { phase, wheel, previews } = setup();
  phase('begin');
  phase('move', .02, .2, 0);
  assert.equal(wheel(0, { deltaY: 60 }), false);
  phase('release');
  phase('begin');
  phase('move', .02, 0, .2);
  assert.equal(wheel(0, { deltaY: -20, ctrlKey: true }), false);
  phase('release');
  assert.equal(previews.length, 0);
});

test('year vertical touchpad gestures follow their displacement and ignore wheel inertia', () => {
  const { phase, wheel, previews, turns, advance } = setup(0, 0, 'year');
  phase('begin');
  assert.equal(wheel(0, { deltaY: 120 }), true, 'No old year wheel animation before axis detection.');
  phase('move', .001, .015, .025); // Initial finger placement can resemble a pinch.
  assert.equal(wheel(0, { deltaY: 120 }), true, 'Ambiguous initial movement must not turn the old year view.');
  phase('move', .005, .18);
  assert.equal(previews[0].axis, 'y');
  assert.equal(previews[0].progress, 180 / 600);
  advance(1000);
  assert.deepEqual(turns, []);
  phase('release');
  assert.deepEqual(turns, [1]);
  assert.equal(wheel(0, { deltaY: 120 }), true);
  phase('begin');
  phase('move', .005, -.18);
  phase('release');
  assert.deepEqual(turns, [1, -1]);
  phase('begin');
  phase('move', .005, .04);
  phase('release');
  assert.deepEqual(previews[2].decisions, [false]);
});
