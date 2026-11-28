const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadModule } = require('./helpers/load-module.cjs');
const { dist } = require('./helpers/gpu.cjs');

const { RainField, emptyArrays } = loadModule(path.join(dist, 'sky/rainField.js'), {});

// A small generator, so that a run can be repeated.
function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function run(seconds, halfW = 300, halfH = 240, seed = 7) {
  const field = new RainField(seeded(seed));
  field.setBox(halfW, halfH, 24);
  const out = emptyArrays();
  const log = { falls: 0, maxMoving: 0, overlaps: 0, outside: 0, merges: 0, samples: 0 };
  let prevCount = 0;
  for (let t = 0; t < seconds; t += 1 / 30) {
    const moving = field.update(1 / 30);
    const n = field.write(out);
    log.samples++;
    if (moving) log.maxMoving++;
    for (const d of field._drops) {
      if (d.dying || d.into || d.mode === 3) continue;
      const m = d.r / Math.sqrt(d.ratio) + 2;
      if (Math.abs(d.x) + m > halfW + 1 || Math.abs(d.y) + m > halfH + 1) log.outside++;
    }
    prevCount = n;
  }
  return { field, out, log, prevCount };
}

test('the glass fills to about three drops per 10,000 square pixels', () => {
  const { prevCount } = run(20);
  const expected = 3 * (600 * 480) / 1e4;
  assert.ok(prevCount > expected * 0.6 && prevCount <= expected * 1.4, `${prevCount} drops, expected about ${expected}`);
});

test('drops stay on the glass', () => {
  const { log } = run(60);
  assert.equal(log.outside, 0);
});

test('resting drops do not overlap', () => {
  const { field } = run(30);
  const out = emptyArrays();
  const n = field.write(out);
  let worst = 0;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const gap = Math.hypot(out.x[i] - out.x[j], out.y[i] - out.y[j]) - (out.a[i] + out.a[j]);
    worst = Math.min(worst, gap);
  }
  assert.ok(worst > -3, `worst overlap ${worst}`);
});

test('a drop runs down now and then, at about the rate of a calendar menu, and gravity pulls it down', () => {
  const field = new RainField(seeded(3));
  field.setBox(400, 300, 24);
  field.update(0.05);
  let started = 0;
  const ever = new Set();
  let wasRunning = new Set();
  const out = emptyArrays();
  let down = 0;
  let up = 0;
  let last = null;
  for (let t = 0; t < 120; t += 1 / 30) {
    field.update(1 / 30);
    const drops = field._drops;
    const running = new Set(drops.filter(d => d.mode === 1));
    for (const d of running) if (!ever.has(d)) { ever.add(d); started++; }
    for (const d of running) {
      if (d._lastY !== undefined) (d.y > d._lastY ? down++ : d.y < d._lastY ? up++ : 0);
      d._lastY = d.y;
    }
    wasRunning = running;
  }
  const perSecond = started / 120;
  assert.ok(perSecond > 0.3 && perSecond < 1.2, `${perSecond} falls a second`);
  assert.ok(up === 0 && down > 100, `down ${down}, up ${up}`);
});

test('a running drop takes in the ones it meets and grows', () => {
  const field = new RainField(seeded(1));
  field.setBox(300, 300, 24);
  field.update(0.05);
  const mk = (x, y, r) => ({ x, y, r, target: r, growTime: 4, ratio: 1, angle: 0, contact: 70, vy: 0, mode: 0, runLeft: 0, wait: 0, runs: 0, trail: 0, into: null, merge: 0, dying: false });
  const top = mk(0, -100, 12);
  const below = mk(0, -60, 8);
  field._drops = [top, below];
  field._beginRun(top);
  top.runLeft = 200;
  const before = Math.cbrt(12 ** 3 + 8 ** 3);
  for (let i = 0; i < 90; i++) field.update(1 / 30);
  assert.ok(field._drops.includes(top));
  assert.ok(!field._drops.includes(below), 'the lower drop is gone');
  assert.ok(top.r > 12.2, `radius ${top.r}`);
  assert.ok(top.r <= before + 0.5, `radius ${top.r}`);
});

test('the uniform arrays hold what the shader reads, and no more drops than it has room for', () => {
  const { field } = run(10, 800, 600);
  const out = emptyArrays();
  const n = field.write(out);
  assert.ok(n <= 96);
  for (const key of ['x', 'y', 'a', 'b', 't', 'k']) assert.equal(out[key].length, n);
  for (let i = 0; i < n; i++) assert.ok(out.a[i] >= out.b[i] && out.b[i] > 0);
});

test('a drop that reaches the edge runs on, at the speed it had, and is gone once it has left the glass', () => {
  const field = new RainField(seeded(5));
  field.setBox(200, 150, 24);
  field.update(0.05);
  const mk = (x, y, r) => ({ x, y, r, target: r, growTime: 4, ratio: 0.72, angle: Math.PI / 2, contact: 70, vy: 0, mode: 0, runLeft: 0, wait: 0, runs: 0, trail: 0, into: null, merge: 0, dying: false });
  const drop = mk(0, 100, 12);
  field._drops = [drop];
  field._beginRun(drop);
  drop.runLeft = 1000;
  let speed = 0;
  for (let i = 0; i < 400 && field._drops.includes(drop); i++) {
    const before = drop.y;
    field.update(1 / 30);
    if (drop.mode === 3) speed = speed || (drop.y - before) * 30;
    if (drop.mode === 3 && field._drops.includes(drop)) assert.ok(Math.abs((drop.y - before) * 30 - speed) < 1e-6 || drop.y === before, 'speed is constant');
    assert.ok(drop.r >= 12 - 1e-9 || drop.mode !== 3, 'it does not shrink');
  }
  assert.ok(speed > 30, `left at ${speed}`);
  assert.ok(!field._drops.includes(drop), 'it is gone once it has left');
});
