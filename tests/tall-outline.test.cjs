const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadModule } = require('./helpers/load-module.cjs');
const { dist } = require('./helpers/gpu.cjs');

const glyphs = loadModule(path.join(dist, 'desktop/glassText.js'), {});
const tall = loadModule(path.join(dist, 'desktop/tallOutline.js'), {});

const corner = (x, y) => ({ x, y, corner: true, line: true });
const even = (fixed, k) => ({ at: y => fixed + (y - fixed) * k, slope: () => k });
const fill = (loops, w, h) => glyphs.fillOutlines(loops.map(loop => loop.flatMap(p => [p.x, p.y])), w, h);
const points = loop => Array.from({ length: loop.length / 2 }, (_, i) => [loop[2 * i], loop[2 * i + 1]]);

// How far the ink of `alpha` runs from (x, y) in steps of (dx, dy), px.
function run(alpha, w, x, y, dx, dy) {
  let n = 0;
  while (alpha[Math.floor(y + n * dy) * w + Math.floor(x + n * dx)] >= 128) n++;
  return n * Math.hypot(dx, dy);
}

test('made taller from its outline, an L keeps its stem and foot widths, its edges straight and its corner sharp', () => {
  const [w, h] = [120, 400];
  // A stem 10 px wide and a foot 8 px tall, the foot's middle at y = 116.
  const L = [[corner(20, 20), corner(30, 20), corner(30, 112), corner(90, 112), corner(90, 120), corner(20, 120)]];
  const alpha = fill(L, w, h);
  const grown = tall.growOutline(L, alpha, w, h, [10, 8], even(116, 3));
  const p = points(grown[0]);
  assert.equal(p.length, 6);
  // The foot stays where its middle is, 8 px tall and flat (to the hundredth of a px it is measured to); the stem
  // keeps its 10 px.
  assert.ok(Math.abs(p[3][1] - 112) < 0.01 && Math.abs(p[4][1] - 120) < 0.01, JSON.stringify(p));
  assert.ok(Math.abs(p[2][1] - p[3][1]) < 0.01, 'the inner corner is where the foot meets the stem');
  assert.ok(Math.abs(p[1][0] - p[0][0] - 10) < 0.01 && Math.abs(p[2][0] - p[1][0]) < 0.01, JSON.stringify(p));
  // The top of the stem, a flat stroke measured as wide as the stem, rises by the stretch of what lies between.
  assert.ok(Math.abs(p[0][1] - (116 - 3 * (116 - 25) - 5)) < 1.2, String(p[0][1]));
});

test('made taller from its outline, a slanted stroke keeps its width across its new slope', () => {
  const [w, h] = [160, 600];
  // A stroke from a foot to a head, 12 px across, the ends cut flat.
  const [dx, dy] = [40, 150];
  const len = Math.hypot(dx, dy), width = 12 * len / dy;
  const stroke = [[corner(20, 200), corner(20 + width, 200), corner(20 + width + dx, 50), corner(20 + dx, 50)]];
  const alpha = fill(stroke, w, h);
  const before = run(alpha, w, 20 + dx / 2 + 1, 125, dy / len / 4, dx / len / 4);
  const out = tall.growOutline(stroke, alpha, w, h, [12, 12], even(194, 2.5));
  // Measured across the stroke as it slants now, from the middle of its left edge.
  const p = points(out[0]);
  const ex = p[3][0] - p[0][0], ey = p[3][1] - p[0][1], el = Math.hypot(ex, ey);
  const mid = [(p[0][0] + p[3][0]) / 2, (p[0][1] + p[3][1]) / 2];
  const after = run(glyphs.fillOutlines(out, w, h), w, mid[0] + 0.5, mid[1], -ey / el / 4, ex / el / 4);
  assert.ok(Math.abs(before - 12) < 0.6, `before ${before}`);
  assert.ok(Math.abs(after - 12) < 0.6, `after ${after}`);
});

test('made taller from its outline, a ring keeps its width all round', () => {
  const [w, h] = [200, 400];
  const ring = (r, turn) => Array.from({ length: 360 }, (_, i) => {
    const a = turn * i / 360 * 2 * Math.PI;
    return { x: 100 + r * Math.cos(a), y: 60 + r * Math.sin(a), corner: false, line: false };
  });
  const loops = [ring(40, 1), ring(30, -1)];
  const alpha = fill(loops, w, h);
  const grown = glyphs.fillOutlines(tall.growOutline(loops, alpha, w, h, [10, 10], even(25, 3)), w, h);
  // Across the top, across the sides and across the bottom.
  const top = run(grown, w, 100.5, 20.5, 0, 0.25);
  const left = run(grown, w, 60.5, 25 + 3 * (60 - 25), 0.25, 0);
  let row = 100;
  while (grown[row * w + 100] < 128) row++;
  assert.ok(Math.abs(top - 10) < 0.8, `top ${top}`);
  assert.ok(Math.abs(left - 10) < 0.8, `left ${left}`);
  assert.ok(Math.abs(run(grown, w, 100.5, row + 0.5, 0, 0.25) - 10) < 0.8, 'bottom');
});

test('made taller from its outline, the cuts across the ends of a wide bar move square with both its edges', () => {
  const [w, h] = [200, 400];
  // A bar 120 px long and 30 px thick, its end cuts longer than SHORT pens.
  const bar = [[corner(30, 20), corner(150, 20), corner(150, 50), corner(30, 50)]];
  const alpha = fill(bar, w, h);
  const p = points(tall.growOutline(bar, alpha, w, h, [20, 20], even(110, 3))[0]);
  // Both cuts stay upright and as long as the bar is thick; the bar's middle sits where the stretch puts it.
  for (const [top, bottom] of [[p[0], p[3]], [p[1], p[2]]]) {
    assert.ok(Math.abs(bottom[0] - top[0]) < 0.05, JSON.stringify(p));
    assert.ok(Math.abs(bottom[1] - top[1] - 30) < 0.1, JSON.stringify(p));
    assert.ok(Math.abs((top[1] + bottom[1]) / 2 + 115) < 0.1, JSON.stringify(p));
  }
  assert.ok(Math.abs(p[0][0] - 30) < 0.05 && Math.abs(p[1][0] - 150) < 0.05, JSON.stringify(p));
});

test('made taller from its outline, the two edges of a flag stay parallel and a stroke wide', () => {
  const [w, h] = [200, 500];
  // A stem with a slanted flag at its top left, the flag 28.5 px across at right angles to its edges.
  const flag = [
    corner(100, 53), corner(40, 88), corner(40, 55), corner(100, 20),
    corner(140, 20), corner(140, 200), corner(100, 200),
  ];
  const alpha = fill([flag], w, h);
  const out = points(tall.growOutline([flag], alpha, w, h, [10, 8], even(110, 3))[0]);
  const pt = p => Array.isArray(p) ? p : [p.x, p.y];
  const across = (from, to, p) => {
    from = pt(from); to = pt(to); p = pt(p);
    const ex = to[0] - from[0], ey = to[1] - from[1], l = Math.hypot(ex, ey);
    return ((p[0] - from[0]) * -ey + (p[1] - from[1]) * ex) / l;
  };
  const before = across(flag[2], flag[3], flag[0]);
  const left = across(out[2], out[3], out[0]);
  const right = across(out[2], out[3], out[1]);
  assert.ok(Math.abs(Math.abs(before) - 28.5) < 0.6, `before ${before}`);
  assert.ok(Math.abs(left - before) < 1 && Math.abs(right - before) < 1, `after ${left}, ${right}`);
  const turn = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);
  const d1 = turn(out[2], out[3]), d2 = turn(out[1], out[0]);
  assert.ok(Math.abs(Math.sin(d1 - d2)) < 0.02, 'the flag edges stay parallel');
});
