// The outline of a line of text as a signed distance field, for glass whose
// shape is the text itself (the glass clock).
//
// GJS cannot read a Cairo surface's pixels or a texture's back, so each glyph
// is drawn (with Pango, or from a font file the extension ships) into a Cairo
// surface that is written to a PNG and decoded here. Glyphs are measured once
// per font and kept: a new time only places the cached fields side by side.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';
import Cairo from 'cairo';

import { TrueTypeFont, traceGlyph, bundledFontFile } from './fonts.js';
import { decodePng } from '../imaging.js';

// Glyphs are drawn this many times larger and their fields scaled down, for
// sub-pixel accurate edges.
const SUPERSAMPLE = 2;

/** Signed distances in px (negative inside), `width` x `height`. */
export interface DistanceField {
  data: Float32Array;
  width: number;
  height: number;
}

interface GlyphField extends DistanceField {
  // Where the glyph's layout origin is in the field.
  originX: number;
  originY: number;
}

/** The coverage (alpha, 0-255) of every pixel of a PNG. */
export function decodePngAlpha(png: Uint8Array): { alpha: Uint8Array, width: number, height: number } {
  const { width, height, channels, data } = decodePng(png);
  const alpha = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++)
    alpha[i] = channels === 4 ? data[i * 4 + 3] : channels === 2 ? data[i * 2 + 1] : data[i * channels];
  return { alpha, width, height };
}

// Distance transform

const INF = 1e20;

// How far (px) the edge is from a pixel's center, positive when the center is
// outside, from its coverage `a` (0 to 1) and the coverage's gradient: the
// edge is taken to be straight across the pixel (Gustavson's anti-aliased
// distance transform).
function edgeOffset(gx: number, gy: number, a: number): number {
  if (gx === 0 || gy === 0) return 0.5 - a;
  const len = Math.hypot(gx, gy);
  let x = Math.abs(gx) / len, y = Math.abs(gy) / len;
  if (x < y) [x, y] = [y, x];
  const a1 = 0.5 * y / x;
  if (a < a1) return 0.5 * (x + y) - Math.sqrt(2 * x * y * a);
  if (a < 1 - a1) return (0.5 - a) * x;
  return -0.5 * (x + y) + Math.sqrt(2 * x * y * (1 - a));
}

// Signed distances (px, negative inside) from coverage (0-255), the piece of
// edge each pixel is nearest (the index of the pixel it crosses, or -1), and
// each piece's normal (into the glyph). Every pixel the outline crosses gets
// the short piece of edge that crosses it, placed to a fraction of a pixel
// from its coverage; every other
// pixel takes the nearest of those pieces from its neighbours. Distances to
// pixel centers instead would follow the pixels' staircase, which the glass
// shows as facets along a curve.
function edgeField(alpha: Uint8Array, w: number, h: number):
  { signed: Float32Array, nearest: Int32Array, nx: Float32Array, ny: Float32Array } {
  const n = w * h;
  const cov = new Float32Array(n);
  for (let i = 0; i < n; i++) cov[i] = alpha[i] / 255;
  const at = (x: number, y: number) => cov[Math.min(Math.max(y, 0), h - 1) * w + Math.min(Math.max(x, 0), w - 1)];
  // Each piece of edge: its middle, its normal (into the glyph) and half its length.
  const ex = new Float32Array(n);
  const ey = new Float32Array(n);
  const nx = new Float32Array(n);
  const ny = new Float32Array(n);
  const half = new Float32Array(n);
  const nearest = new Int32Array(n).fill(-1);
  const dist2 = new Float32Array(n).fill(INF);

  const squaredDistanceTo = (x: number, y: number, e: number) => {
    const dx = x - ex[e], dy = y - ey[e];
    const across = dx * nx[e] + dy * ny[e];
    const along = Math.max(Math.abs(dy * nx[e] - dx * ny[e]) - half[e], 0);
    return across * across + along * along;
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const a = cov[i];
      // The edge runs through this pixel, or right between it and a neighbour
      // covered the other way. A whole pixel next to a partly covered one
      // says little about where the edge is; the partly covered one does.
      const other = 1 - a;
      const crossed = (a > 0 && a < 1) || (x > 0 && cov[i - 1] === other) || (x < w - 1 && cov[i + 1] === other) ||
        (y > 0 && cov[i - w] === other) || (y < h - 1 && cov[i + w] === other);
      if (!crossed) continue;
      // Sobel, pointing into the glyph.
      const gx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1);
      const gy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1);
      const len = Math.hypot(gx, gy);
      if (len === 0) continue;
      const off = edgeOffset(gx, gy, a);
      nx[i] = gx / len;
      ny[i] = gy / len;
      ex[i] = x + nx[i] * off;
      ey[i] = y + ny[i] * off;
      half[i] = 0.5 / Math.max(Math.abs(nx[i]), Math.abs(ny[i]));
      nearest[i] = i;
      dist2[i] = squaredDistanceTo(x, y, i);
    }
  }

  const take = (i: number, x: number, y: number, j: number) => {
    const e = nearest[j];
    if (e < 0 || e === nearest[i]) return;
    const d = squaredDistanceTo(x, y, e);
    if (d < dist2[i]) {
      dist2[i] = d;
      nearest[i] = e;
    }
  };
  // A sweep down and one back up over the 8 neighbours.
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (x > 0) take(i, x, y, i - 1);
      if (y > 0) {
        if (x > 0) take(i, x, y, i - w - 1);
        take(i, x, y, i - w);
        if (x < w - 1) take(i, x, y, i - w + 1);
      }
    }
    for (let x = w - 2; x >= 0; x--) take(y * w + x, x, y, y * w + x + 1);
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (x < w - 1) take(i, x, y, i + 1);
      if (y < h - 1) {
        if (x < w - 1) take(i, x, y, i + w + 1);
        take(i, x, y, i + w);
        if (x > 0) take(i, x, y, i + w - 1);
      }
    }
    for (let x = 1; x < w; x++) take(y * w + x, x, y, y * w + x - 1);
  }

  const signed = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) signed[i] = (alpha[i] >= 128 ? -1 : 1) * Math.sqrt(dist2[i]);
  return { signed, nearest, nx, ny };
}

/** Signed distances (px, negative inside) from coverage (0-255); see edgeField(). */
export function signedDistances(alpha: Uint8Array, w: number, h: number): Float32Array {
  return edgeField(alpha, w, h).signed;
}

// The box widths for three box blurs that together approximate a Gaussian of `sigma`.
function boxRadii(sigma: number): number[] {
  const ideal = Math.sqrt(4 * sigma * sigma + 1);
  let lower = Math.floor(ideal);
  if (lower % 2 === 0) lower--;
  const upper = lower + 2;
  const m = Math.round((12 * sigma * sigma - 3 * lower * lower - 12 * lower - 9) / (-4 * lower - 4));
  return [0, 1, 2].map(i => ((i < m ? lower : upper) - 1) / 2);
}

// One box blur of radius r along rows (step 1) or columns (step w), edges extended.
function boxBlur(src: Float32Array, dst: Float32Array, w: number, h: number, r: number, alongRows: boolean): void {
  const [n, lines, step, lineStep] = alongRows ? [w, h, 1, w] : [h, w, w, 1];
  const norm = 1 / (2 * r + 1);
  const last = (n - 1) * step;
  for (let line = 0; line < lines; line++) {
    const base = line * lineStep;
    const first = src[base], end = src[base + last];
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += src[base + Math.min(Math.max(k, 0), n - 1) * step];
    for (let k = 0; k < n; k++) {
      dst[base + k * step] = sum * norm;
      const add = k + r + 1, drop = k - r;
      sum += (add < n ? src[base + add * step] : end) - (drop > 0 ? src[base + drop * step] : first);
    }
  }
}

// The passes of a blur of about a Gaussian of `sigma` px over `a` (`w` x
// `h`), which holds the result after the last; `b` is room for the passes.
function blurPasses(a: Float32Array, b: Float32Array, w: number, h: number, sigma: number): (() => void)[] {
  if (sigma <= 0.3) return [];
  return boxRadii(sigma).filter(r => r >= 1).flatMap(r => [
    () => boxBlur(a, b, w, h, r, true),
    () => boxBlur(b, a, w, h, r, false),
  ]);
}

/** `field` blurred by about a Gaussian of `sigma` px. */
export function softened(field: DistanceField, sigma: number): DistanceField {
  const { width: w, height: h } = field;
  const a = Float32Array.from(field.data);
  for (const pass of blurPasses(a, new Float32Array(w * h), w, h, sigma)) pass();
  return { data: a, width: w, height: h };
}

/** softened(), awaiting `pause` before each pass. */
export async function softenedInSteps(field: DistanceField, sigma: number, pause: () => Promise<void>): Promise<DistanceField> {
  const { width: w, height: h } = field;
  const a = Float32Array.from(field.data);
  for (const pass of blurPasses(a, new Float32Array(w * h), w, h, sigma)) {
    await pause();
    pass();
  }
  return { data: a, width: w, height: h };
}

// Taller glyphs
//
// A glyph is made taller by drawing it that much taller, evenly, which also
// thickens its strokes: a flat one by the whole factor, an upright one not
// at all, a slanted or curved one in between. Its outline is then pulled
// back into the ink by what the stretch added on each side, as if the
// stretched strokes had been drawn with the font's own pen: an ellipse as
// wide as its upright strokes and as tall as its flat ones. Every piece of
// the outline moves along its normal by an amount that depends only on which
// way it faces, and neighbouring pieces meet where their moved lines cross,
// so corners stay sharp and curves stay smooth.

// Pieces of edge whose normal is this close to across (down) the rows are
// on the side of an upright (flat) stroke.
const SIDE_NORMAL = 0.9;
// How far (px) the traced outline may stray from the pixels' edge.
const TRACE_TOLERANCE = 0.2;
// A tall glyph's outline is seen through the glass, where its facets show, so it keeps more points.
const TALL_TOLERANCE = 0.02;
// Corners rounded off by less than this many strokes are made sharp (see sharpenCorners()).
const CORNER_SIZE = 0.5;
// A corner whose moved lines meet further out than this many times the move
// is too sharp to keep; it is cut off between them instead.
const MITER_LIMIT = 6;

// The mean of the middle half of `values`: one side of a stroke may reach
// its middle and the other not, and joins and ends are far off either way.
function middleMean(values: number[]): number {
  values.sort((a, b) => a - b);
  const middle = values.slice(values.length >> 2, values.length - (values.length >> 2));
  return middle.length ? middle.reduce((sum, v) => sum + v, 0) / middle.length : 0;
}

/**
 * How thick the strokes of coverage `alpha` (`w` x `h`) are, px: across
 * the upright ones and across the flat ones. A stroke is as thick as the
 * largest circle that touches its edge from inside.
 */
export function strokeWidths(alpha: Uint8Array, w: number, h: number): [number, number] {
  const { signed, nearest, nx, ny } = edgeField(alpha, w, h);
  const deepest = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const e = nearest[i];
    if (signed[i] < 0 && e >= 0) deepest[e] = Math.max(deepest[e], -signed[i]);
  }
  const upright: number[] = [], flat: number[] = [];
  for (let e = 0; e < w * h; e++) {
    if (nearest[e] !== e || deepest[e] === 0) continue;
    // The pixel centers on the two sides of a stroke stop short of its
    // middle by a pixel between them.
    const width = 2 * deepest[e] + 1;
    if (Math.abs(nx[e]) > SIDE_NORMAL) upright.push(width);
    else if (Math.abs(ny[e]) > SIDE_NORMAL) flat.push(width);
  }
  const across = middleMean(upright) || middleMean(flat) || 1;
  return [across, middleMean(flat) || across];
}

/**
 * Coverage `alpha` (`w` x `h`) with each band of rows that has ink in it (a
 * dot of a colon) moved down by `shift(y)` whole px, y being the band's middle
 * row, so that the bands keep their shape. Also says how many rows were added
 * above.
 */
export function moveInkBands(alpha: Uint8Array, w: number, h: number, shift: (y: number) => number):
  { alpha: Uint8Array, height: number, above: number } {
  const inked = (y: number) => alpha.subarray(y * w, (y + 1) * w).some(v => v > 0);
  const bands: [number, number, number][] = [];
  for (let y = 0; y < h; y++) {
    if (!inked(y)) continue;
    let last = y;
    while (last + 1 < h && inked(last + 1)) last++;
    bands.push([y, last, Math.round(shift((y + last) / 2))]);
    y = last;
  }
  if (!bands.length) return { alpha, height: h, above: 0 };
  const above = Math.max(0, ...bands.map(([, , by]) => -by));
  const height = h + above + Math.max(0, ...bands.map(([, , by]) => by));
  const out = new Uint8Array(w * height);
  for (const [first, last, by] of bands) out.set(alpha.subarray(first * w, (last + 1) * w), (first + by + above) * w);
  return { alpha: out, height, above };
}

/**
 * Where coverage `alpha` (`w` x `h`) crosses half, as closed loops of
 * points [x0, y0, x1, y1, ...], pixel (x, y) covering x to x + 1, each loop
 * running with the ink on its left.
 */
export function traceOutlines(alpha: Uint8Array, w: number, h: number): number[][] {
  const inside = (i: number) => alpha[i] >= 128;
  // Edges between neighbouring pixel centers: 2i to the right of pixel i, 2i + 1 below it.
  const points = new Map<number, [number, number]>();
  const next = new Map<number, number>();
  const cross = (edge: number, i: number, j: number, x: number, y: number, dx: number, dy: number) => {
    if (!points.has(edge)) {
      const t = (127.5 - alpha[i]) / (alpha[j] - alpha[i]);
      points.set(edge, [x + 0.5 + t * dx, y + 0.5 + t * dy]);
    }
    return edge;
  };
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const tl = y * w + x, tr = tl + 1, bl = tl + w, br = bl + 1;
      const corners = [tl, tr, br, bl];
      const ins = corners.map(inside);
      if (ins.every(v => v === ins[0])) continue;
      // Round the cell clockwise: top, right, bottom, left.
      const sides = [
        () => cross(2 * tl, tl, tr, x, y, 1, 0),
        () => cross(2 * tr + 1, tr, br, x + 1, y, 0, 1),
        () => cross(2 * bl, bl, br, x, y + 1, 1, 0),
        () => cross(2 * tl + 1, tl, bl, x, y, 0, 1),
      ];
      const entries: number[] = [], exits: number[] = [];
      for (let k = 0; k < 4; k++) {
        if (ins[k] === ins[(k + 1) % 4]) continue;
        (ins[k] ? exits : entries).push(k);
      }
      if (entries.length === 1) {
        next.set(sides[entries[0]](), sides[exits[0]]());
        continue;
      }
      // A saddle: the ink joins across the middle if the middle is covered.
      const middle = corners.reduce((sum, c) => sum + alpha[c], 0) / 4 >= 127.5;
      for (const k of entries) {
        const exit = middle ? (k + 3) % 4 : (k + 1) % 4;
        next.set(sides[k](), sides[exit]());
      }
    }
  }

  const loops: number[][] = [];
  for (const start of next.keys()) {
    if (!points.has(start)) continue;
    const loop: number[] = [];
    let edge: number | undefined = start;
    while (edge !== undefined && points.has(edge)) {
      loop.push(...points.get(edge)!);
      points.delete(edge);
      edge = next.get(edge);
    }
    if (loop.length >= 6) loops.push(loop);
  }
  return loops;
}

// The indices of the points of a closed loop that it cannot do without to stay
// within `tolerance` px (Douglas-Peucker).
function simplifyKeep(loop: number[], tolerance: number): number[] {
  const n = loop.length / 2;
  const far = (from: number) => {
    let best = from, bestD = -1;
    for (let i = 0; i < n; i++) {
      const d = Math.hypot(loop[2 * i] - loop[2 * from], loop[2 * i + 1] - loop[2 * from + 1]);
      if (d > bestD) [best, bestD] = [i, d];
    }
    return best;
  };
  const a = far(0), b = far(a);
  const keep = new Uint8Array(n);
  keep[a] = keep[b] = 1;
  const stack = [[a, b], [b, a]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    const count = (j - i + n) % n;
    if (count < 2) continue;
    const [x0, y0, x1, y1] = [loop[2 * i], loop[2 * i + 1], loop[2 * j], loop[2 * j + 1]];
    const len = Math.hypot(x1 - x0, y1 - y0) || 1;
    let worst = -1, worstD = tolerance;
    for (let k = 1; k < count; k++) {
      const m = (i + k) % n;
      const d = Math.abs((x1 - x0) * (y0 - loop[2 * m + 1]) - (x0 - loop[2 * m]) * (y1 - y0)) / len;
      if (d > worstD) [worst, worstD] = [m, d];
    }
    if (worst < 0) continue;
    keep[worst] = 1;
    stack.push([i, worst], [worst, j]);
  }
  const kept: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) kept.push(i);
  return kept;
}

function pointsAt(loop: number[], indices: number[]): number[] {
  return indices.flatMap(i => [loop[2 * i], loop[2 * i + 1]]);
}



// A corner that is rounded off a little (by the font, or by anti-aliasing)
// would have its few short pieces moved by amounts between those of the two
// sides, and come out as a bevel. Short pieces adding up to less than
// `limit` px between two at least twice as long, which turn by more than
// CORNER_TURN, are put back to the corner where the long ones' lines cross,
// when that is about where the short ones are.
const CORNER_TURN = 0.5;
// ...and when the long ones' lines cross within that length of them; within CORNER_REACH times it when they
// turn by more than CORNER_ACUTE, where the lines of a narrow wedge cross a long way past its rounded tip.
const CORNER_ACUTE = 2.3;
const CORNER_REACH = 3;
// A narrow wedge's strokes are moved in full this many pen widths from its tip, and not at all at the tip.
const TIP_REACH = 2;

// The runs of `loop` (see above) and the corner each is put back to, by the index its first point has.
function cornerRuns(loop: number[], limit: number): Map<number, { end: number, at: [number, number], acute: boolean }> {
  const corners = new Map<number, { end: number, at: [number, number], acute: boolean }>();
  const n = loop.length / 2;
  if (n < 4) return corners;
  const pt = (k: number): [number, number] => [loop[2 * ((k % n + n) % n)], loop[2 * ((k % n + n) % n) + 1]];
  const lengths = Array.from({ length: n }, (_, k) => Math.hypot(pt(k + 1)[0] - pt(k)[0], pt(k + 1)[1] - pt(k)[1]));
  const long = (k: number) => lengths[(k % n + n) % n] >= limit;
  let first = 0;
  while (first < n && !long(first)) first++;
  if (first === n) return corners;
  for (let k = first + 1; k < first + n; k++) {
    if (long(k)) continue;
    let m = k, run = 0;
    while (!long(m)) run += lengths[m++ % n];
    const [a, b] = [k - 1, m];
    const next = m;
    if (run < limit && lengths[a % n] >= 2 * run && lengths[b % n] >= 2 * run) {
      const [a0, a1, b0, b1] = [pt(a), pt(a + 1), pt(b), pt(b + 1)];
      const [ux, uy, vx, vy] = [a1[0] - a0[0], a1[1] - a0[1], b1[0] - b0[0], b1[1] - b0[1]];
      const det = ux * vy - uy * vx;
      const turn = Math.abs(Math.atan2(det, ux * vx + uy * vy));
      if (turn >= CORNER_TURN) {
        const t = ((b0[0] - a1[0]) * vy - (b0[1] - a1[1]) * vx) / det;
        const at: [number, number] = [a1[0] + ux * t, a1[1] + uy * t];
        if (Math.hypot(at[0] - (a1[0] + b0[0]) / 2, at[1] - (a1[1] + b0[1]) / 2) <= (turn >= CORNER_ACUTE ? CORNER_REACH : 1) * run) {
          corners.set(k % n, { end: m % n, at, acute: turn >= CORNER_ACUTE });
        }
      }
    }
    k = next;
  }
  return corners;
}

// The points of `loop` at the indices `kept`, with the corners found on its coarse outline put back, and
// the tips of its narrow wedges.
function sharpenCorners(loop: number[], kept: number[], limit: number): { points: number[], tips: [number, number][] } {
  const n = loop.length / 2;
  const coarse = simplifyKeep(loop, TRACE_TOLERANCE);
  // The corner that replaces each point of a run.
  const cornerAt = new Map<number, [number, number]>();
  const tips: [number, number][] = [];
  for (const [k, { end, at, acute }] of cornerRuns(pointsAt(loop, coarse), limit)) {
    if (acute) tips.push(at);
    for (let i = coarse[k]; ; i = (i + 1) % n) {
      cornerAt.set(i, at);
      if (i === coarse[end]) break;
    }
  }
  const points: number[] = [];
  const placed = new Set<[number, number]>();
  for (const i of kept) {
    const corner = cornerAt.get(i);
    if (!corner) points.push(loop[2 * i], loop[2 * i + 1]);
    else if (!placed.has(corner)) points.push(...corner);
    if (corner) placed.add(corner);
  }
  return { points, tips };
}

/**
 * `loop` (ink on its left) with every piece moved into the ink by
 * `move(nx, ny, x, y)` px, its normal into the ink being (nx, ny) and its
 * middle (x, y): the corners
 * where the moved pieces' lines cross. A piece the move turns round (a curve
 * or a corner tighter than the move) is dropped, and its neighbours meet
 * instead. Empty when nothing is left.
 */
export function moveOutline(loop: number[], move: (nx: number, ny: number, x: number, y: number) => number): number[] {
  const n = loop.length / 2;
  const nx = new Float64Array(n), ny = new Float64Array(n), shift = new Float64Array(n), along = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const j = (k + 1) % n;
    const dx = loop[2 * j] - loop[2 * k], dy = loop[2 * j + 1] - loop[2 * k + 1];
    const len = Math.hypot(dx, dy) || 1;
    nx[k] = dy / len;
    ny[k] = -dx / len;
    // The moved line: the points p with p . normal = along.
    shift[k] = move(nx[k], ny[k], (loop[2 * k] + loop[2 * j]) / 2, (loop[2 * k + 1] + loop[2 * j + 1]) / 2);
    along[k] = loop[2 * k] * nx[k] + loop[2 * k + 1] * ny[k] + shift[k];
  }
  const prev = Array.from({ length: n }, (_, k) => (k + n - 1) % n);
  const next = Array.from({ length: n }, (_, k) => (k + 1) % n);
  // Where piece b starts: on piece a's line and on its own.
  const start = (a: number, b: number): [number, number] => {
    const det = nx[a] * ny[b] - ny[a] * nx[b];
    const [cx, cy] = [loop[2 * b], loop[2 * b + 1]];
    if (Math.abs(det) > 0.02) {
      const x = (along[a] * ny[b] - ny[a] * along[b]) / det, y = (nx[a] * along[b] - along[a] * nx[b]) / det;
      if (Math.hypot(x - cx, y - cy) <= MITER_LIMIT * Math.max(shift[a], shift[b], 0.5)) return [x, y];
    }
    // Nearly in line, or too sharp a corner: between where the two lines pass the corner.
    const end = (a + 1) % n;
    const [ex, ey] = [loop[2 * end], loop[2 * end + 1]];
    return [(ex + nx[a] * shift[a] + cx + nx[b] * shift[b]) / 2, (ey + ny[a] * shift[a] + cy + ny[b] * shift[b]) / 2];
  };
  const xs = new Float64Array(n), ys = new Float64Array(n);
  for (let k = 0; k < n; k++) [xs[k], ys[k]] = start(prev[k], k);
  let alive = n;
  for (let changed = true; changed && alive >= 3;) {
    changed = false;
    for (let k = 0; k < n && alive >= 3; k++) {
      if (next[k] < 0) continue;
      const j = next[k];
      // Turned round: it now runs against its normal's tangent.
      if ((xs[j] - xs[k]) * -ny[k] + (ys[j] - ys[k]) * nx[k] >= 0) continue;
      const [p, q] = [prev[k], next[k]];
      next[p] = q;
      prev[q] = p;
      next[k] = prev[k] = -1;
      alive--;
      [xs[q], ys[q]] = start(p, q);
      changed = true;
    }
  }
  if (alive < 3) return [];
  const out: number[] = [];
  let first = 0;
  while (next[first] < 0) first++;
  let k = first;
  do {
    out.push(xs[k], ys[k]);
    k = next[k];
  } while (k !== first);
  return out;
}

/**
 * Coverage (0-255, `w` x `h`) of the area inside `loops` (as
 * traceOutlines() gives them), anti-aliased by the exact area each pixel
 * has inside.
 */
export function fillOutlines(loops: number[][], w: number, h: number): Uint8Array {
  const stride = w + 2;
  const area = new Float32Array(stride * h);
  const line = (px: number, py: number, qx: number, qy: number) => {
    if (py === qy) return;
    const dir = py < qy ? 1 : -1;
    const [ax, ay, bx, by] = py < qy ? [px, py, qx, qy] : [qx, qy, px, py];
    const dxdy = (bx - ax) / (by - ay);
    let x = ax + Math.max(-ay, 0) * dxdy;
    for (let y = Math.max(Math.floor(ay), 0); y < Math.min(Math.ceil(by), h); y++) {
      const row = y * stride;
      const dy = Math.min(y + 1, by) - Math.max(y, ay);
      const xNext = x + dxdy * dy;
      const d = dy * dir;
      const x0 = Math.min(Math.max(Math.min(x, xNext), 0), w);
      const x1 = Math.min(Math.max(Math.max(x, xNext), 0), w);
      const i0 = Math.floor(x0), i1 = Math.ceil(x1);
      if (i1 <= i0 + 1) {
        const mid = (x0 + x1) / 2 - i0;
        area[row + i0] += d * (1 - mid);
        area[row + i0 + 1] += d * mid;
      } else {
        // The part of the row's slice left of each pixel boundary.
        const s = 1 / (x1 - x0);
        const f0 = x0 - i0;
        const a0 = 0.5 * s * (1 - f0) ** 2;
        const f1 = x1 - i1 + 1;
        const am = 0.5 * s * f1 * f1;
        area[row + i0] += d * a0;
        if (i1 === i0 + 2) {
          area[row + i0 + 1] += d * (1 - a0 - am);
        } else {
          const a1 = s * (1.5 - f0);
          area[row + i0 + 1] += d * (a1 - a0);
          for (let i = i0 + 2; i < i1 - 1; i++) area[row + i] += d * s;
          const a2 = a1 + (i1 - i0 - 3) * s;
          area[row + i1 - 1] += d * (1 - a2 - am);
        }
        area[row + i1] += d * am;
      }
      x = xNext;
    }
  };
  for (const loop of loops) {
    const n = loop.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      line(loop[2 * i], loop[2 * i + 1], loop[2 * j], loop[2 * j + 1]);
    }
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let sum = 0;
    for (let x = 0; x < w; x++) {
      sum += area[y * stride + x];
      out[y * w + x] = Math.round(Math.min(Math.abs(sum), 1) * 255);
    }
  }
  return out;
}

/**
 * How many times as tall a glyph was drawn across a stroke: from height y
 * (where it was drawn) into the ink along a normal whose downward part is
 * ny, over `depth` px of the glyph as it was.
 */
export type StrokeStretch = (y: number, ny: number, depth: number) => number;

/**
 * The outlines `loops` of a glyph drawn taller by `stretch`, each stroke
 * pulled back to the thickness a pen `pen` px across (upright strokes) and
 * tall (flat strokes) draws it at that angle.
 */
export function restroke(loops: number[][], pen: [number, number], stretch: StrokeStretch,
  tolerance = TRACE_TOLERANCE, restoreCorners = true): number[][] {
  const [across, tall] = pen;
  const corner = CORNER_SIZE * Math.min(across, tall);
  const reach = TIP_REACH * Math.min(across, tall);
  return loops.map(loop => {
    const kept = simplifyKeep(loop, tolerance);
    const { points, tips } = restoreCorners ? sharpenCorners(loop, kept, corner) : { points: pointsAt(loop, kept), tips: [] };
    // The strokes that meet at a wedge's tip are moved less the nearer they are to it, so the tip stays
    // where the font has it, as far from the stroke's outer edge, instead of closing in on it.
    const move = (nx: number, ny: number, x: number, y: number) => {
      const width = Math.hypot(across * nx, tall * ny);
      const full = (Math.hypot(across * nx, stretch(y, ny, width) * tall * ny) - width) / 2;
      const near = Math.min(...tips.map(([tx, ty]) => Math.hypot(x - tx, y - ty)), reach) / reach;
      return full * near * near * (3 - 2 * near);
    };
    return moveOutline(points, move);
  }).filter(loop => loop.length);
}

// A stroke that ends on a short flat (the middle of an 8, where its bowls
// join) reads as a wall once the glyph is made taller: the outline comes in
// at an angle from both sides and stops on the flat. The two sides, continued,
// meet in a point just inside the flat, which is the shape a pen would leave.
// This replaces each such flat with that point, and each lip with one smooth
// curve from the point out to the bowl: the restroked bowl and the waist,
// which keeps the font's shape, do not meet in a line, so their join is redrawn.

// The edges either side of the flat, fitted between these fractions of the
// flat's height from it, say which way they run.
const FLAT_LIP_NEAR = 0.4;
const FLAT_LIP_FAR = 1.6;
// The point may lie up to this many times the flat's height inside it.
const FLAT_END_REACH = 3;
// A lip's curve ends this many bands (of the waist's rows) beyond the band; the longer it is, the more evenly it turns.
const LIP_REACH = 2.5;
// The restroke comes in over this many bands beyond the band's edge; the outline there is not fitted.
const WAIST_EASE = 0.5;
// The bowl's direction at the end of a lip's curve is measured over this many px of outline.
const LIP_SPAN = 8;

function outlineBox(loop: number[]): [number, number, number, number] {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < loop.length; i += 2) {
    x0 = Math.min(x0, loop[i]);
    x1 = Math.max(x1, loop[i]);
    y0 = Math.min(y0, loop[i + 1]);
    y1 = Math.max(y1, loop[i + 1]);
  }
  return [x0, y0, x1, y1];
}

// The control points of the cubic from `p0` to `p3` that leaves p0 along `u` and arrives at p3 along `w`
// (a unit vector from p3 back along the curve), nearest to `data` in the least-squares sense.
function fitCubic(data: [number, number][], p0: [number, number], p3: [number, number], u: [number, number],
  w: [number, number]): [[number, number], [number, number]] {
  const m = data.length;
  const t = new Float64Array(m);
  let total = 0;
  const arc = data.map((d, i) => total += Math.hypot(d[0] - (i ? data[i - 1][0] : p0[0]), d[1] - (i ? data[i - 1][1] : p0[1])));
  total += Math.hypot(p3[0] - data[m - 1][0], p3[1] - data[m - 1][1]);
  for (let i = 0; i < m; i++) t[i] = arc[i] / total;
  const third = Math.hypot(p3[0] - p0[0], p3[1] - p0[1]) / 3;
  let [a, b] = [third, third];
  const control = (): [[number, number], [number, number]] =>
    [[p0[0] + a * u[0], p0[1] + a * u[1]], [p3[0] + b * w[0], p3[1] + b * w[1]]];
  for (let round = 0; round < 6; round++) {
    let [c11, c12, c22, x1, x2] = [0, 0, 0, 0, 0];
    for (let i = 0; i < m; i++) {
      const [s, r] = [t[i], 1 - t[i]];
      const [b0, b1, b2, b3] = [r ** 3, 3 * r * r * s, 3 * r * s * s, s ** 3];
      const [a1x, a1y, a2x, a2y] = [u[0] * b1, u[1] * b1, w[0] * b2, w[1] * b2];
      const rx = data[i][0] - (p0[0] * (b0 + b1) + p3[0] * (b2 + b3));
      const ry = data[i][1] - (p0[1] * (b0 + b1) + p3[1] * (b2 + b3));
      c11 += a1x * a1x + a1y * a1y;
      c12 += a1x * a2x + a1y * a2y;
      c22 += a2x * a2x + a2y * a2y;
      x1 += a1x * rx + a1y * ry;
      x2 += a2x * rx + a2y * ry;
    }
    const det = c11 * c22 - c12 * c12;
    if (Math.abs(det) < 1e-9) break;
    [a, b] = [(x1 * c22 - x2 * c12) / det, (c11 * x2 - c12 * x1) / det];
    // A handle that came out backwards or absurdly long would loop the curve.
    a = Math.min(Math.max(a, third / 4), third * 4);
    b = Math.min(Math.max(b, third / 4), third * 4);
    const [p1, p2] = control();
    for (let i = 0; i < m; i++) {
      const [s, r] = [t[i], 1 - t[i]];
      const at2 = (k: 0 | 1) => r ** 3 * p0[k] + 3 * r * r * s * p1[k] + 3 * r * s * s * p2[k] + s ** 3 * p3[k];
      const d1 = (k: 0 | 1) => 3 * (r * r * (p1[k] - p0[k]) + 2 * r * s * (p2[k] - p1[k]) + s * s * (p3[k] - p2[k]));
      const d2 = (k: 0 | 1) => 6 * (r * (p2[k] - 2 * p1[k] + p0[k]) + s * (p3[k] - 2 * p2[k] + p1[k]));
      const f = (at2(0) - data[i][0]) * d1(0) + (at2(1) - data[i][1]) * d1(1);
      const df = d1(0) ** 2 + d1(1) ** 2 + (at2(0) - data[i][0]) * d2(0) + (at2(1) - data[i][1]) * d2(1);
      if (Math.abs(df) > 1e-9) t[i] = Math.min(Math.max(t[i] - f / df, 0), 1);
    }
  }
  return control();
}

// The curve of the lip that leaves the waist's flat at index `from` of the outline (`at(k)`, `n` points),
// walking the way `step` says, from `tip` (where the lip's `line`, y = line[0] x + line[1], ends) out to
// the point `end` where the outline is clean again. It leaves the tip along the line and arrives along the
// outline's own direction, following the font's points in the band and those far enough beyond it. Null
// when the outline never gets that far.
function lipCurve(at: (k: number) => [number, number], n: number, from: number, step: 1 | -1, band: [number, number],
  tip: [number, number], line: number[]): { end: number, curve: number[] } | null {
  const height = band[1] - band[0];
  const reach = LIP_REACH * height;
  // Which way the lip goes: up (to smaller y) or down.
  let up = true;
  for (let c = 0; c < n; c++) {
    const dy = at(from + step * c)[1] - tip[1];
    if (Math.abs(dy) > 2) {
      up = dy < 0;
      break;
    }
  }
  const beyond = (py: number) => up ? band[0] - py : py - band[1];

  const walk: [number, number][] = [];
  const arc: number[] = [];
  let end = -1;
  for (let c = 0; c < n / 2; c++) {
    const p = at(from + step * c);
    arc.push((arc[c - 1] ?? 0) + (c ? Math.hypot(p[0] - walk[c - 1][0], p[1] - walk[c - 1][1]) : 0));
    walk.push(p);
    if (end < 0 && beyond(p[1]) >= reach) end = c;
    if (end >= 0 && arc[c] - arc[end] >= LIP_SPAN) break;
  }
  if (end < 3 || arc[walk.length - 1] - arc[end] < LIP_SPAN) return null;

  const anchor = walk[end];
  let before = end;
  while (before > 0 && arc[end] - arc[before] < LIP_SPAN) before--;
  const dir = [walk[walk.length - 1][0] - walk[before][0], walk[walk.length - 1][1] - walk[before][1]];
  const dirLen = Math.hypot(dir[0], dir[1]) || 1;
  const w: [number, number] = [-dir[0] / dirLen, -dir[1] / dirLen];
  const lean = Math.hypot(1, line[0]);
  const along = (anchor[0] - tip[0]) * (1 / lean) + (anchor[1] - tip[1]) * (line[0] / lean) >= 0 ? 1 : -1;
  const u: [number, number] = [along / lean, along * line[0] / lean];

  const data = walk.slice(0, end).filter(p => beyond(p[1]) <= 0 || beyond(p[1]) >= WAIST_EASE * height);
  if (data.length < 4) return null;
  const [p1, p2] = fitCubic(data, tip, anchor, u, w);
  const count = Math.max(8, Math.ceil(Math.hypot(anchor[0] - tip[0], anchor[1] - tip[1])));
  const curve: number[] = [];
  for (let k = 1; k <= count; k++) {
    const [s, r] = [k / count, 1 - k / count];
    for (const j of [0, 1] as const)
      curve.push(r ** 3 * tip[j] + 3 * r * r * s * p1[j] + 3 * r * s * s * p2[j] + s ** 3 * anchor[j]);
  }
  return { end: from + step * end, curve };
}

// One flat end of `loop` in `band` (its rows), on the left side when `side`
// is 1 and on the right when it is -1, made into a point.
function sharpenFlatEnd(loop: number[], band: [number, number], side: 1 | -1): number[] {
  const n = loop.length / 2;
  if (n < 8) return loop;
  const [x0, , x1] = outlineBox(loop);
  const centre = (x0 + x1) / 2;
  const at = (k: number): [number, number] => {
    const i = ((k % n) + n) % n;
    return [loop[2 * i], loop[2 * i + 1]];
  };
  // The end of the flat: the point nearest the middle of the glyph among
  // those in the band on this side.
  let tip = -1;
  for (let k = 0; k < n; k++) {
    const [x, y] = at(k);
    if (y < band[0] || y > band[1] || side * (x - centre) >= 0) continue;
    if (tip < 0 || side * (x - at(tip)[0]) > 0) tip = k;
  }
  if (tip < 0) return loop;
  const tipX = at(tip)[0];
  const onFlat = (k: number) => Math.abs(at(k)[0] - tipX) <= 1 && at(k)[1] >= band[0] - 1 && at(k)[1] <= band[1] + 1;
  let a = tip, b = tip;
  while (b - a < 15 && onFlat(a - 1)) a--;
  while (b - a < 15 && onFlat(b + 1)) b++;
  let [top, bottom] = [Infinity, -Infinity];
  for (let k = a; k <= b; k++) {
    const y = at(k)[1];
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  const flat = bottom - top;
  // A flat much taller than the band is a stroke's side, not an end.
  if (flat < 1 || flat > (band[1] - band[0]) / 2) return loop;

  const lip = (from: number, step: number): [number, number] | null => {
    const xs: number[] = [], ys: number[] = [];
    let walked = 0;
    for (let c = 0, k = from; c < n && walked <= FLAT_LIP_FAR * flat; c++, k += step) {
      const [x, y] = at(k);
      walked += Math.hypot(x - at(k + step)[0], y - at(k + step)[1]);
      if (walked >= FLAT_LIP_NEAR * flat) {
        xs.push(x);
        ys.push(y);
      }
    }
    if (xs.length < 3) return null;
    const midX = xs.reduce((s, v) => s + v, 0) / xs.length;
    const midY = ys.reduce((s, v) => s + v, 0) / ys.length;
    let sxx = 0, sxy = 0;
    for (let i = 0; i < xs.length; i++) {
      sxx += (xs[i] - midX) ** 2;
      sxy += (xs[i] - midX) * (ys[i] - midY);
    }
    if (sxx < 1e-9) return null;
    const m = sxy / sxx;
    return [m, midY - m * midX];
  };
  const before = lip(a, -1), after = lip(b, 1);
  if (!before || !after || Math.abs(before[0] - after[0]) < 0.05) return loop;
  const x = (after[1] - before[1]) / (before[0] - after[0]);
  const y = before[0] * x + before[1];
  const reach = side * (x - tipX);
  if (reach <= 0.5 || reach > FLAT_END_REACH * flat || side * (x - centre) >= 0) return loop;
  if (y < band[0] - flat || y > band[1] + flat) return loop;

  const apex: [number, number] = [x, y];
  const lipOf = (from: number, step: 1 | -1, line: number[]) => lipCurve(at, n, from, step, band, apex, line);
  const first = lipOf(a - 1, -1, before), second = lipOf(b + 1, 1, after);
  if (!first || !second) return loop;

  // From the bowl at one lip's end, round the tip, to the bowl at the other's.
  const out: number[] = [];
  for (let k = second.end; k <= first.end + n; k++) out.push(...at(k));
  for (let i = first.curve.length - 4; i >= 0; i -= 2) out.push(first.curve[i], first.curve[i + 1]);
  out.push(x, y, ...second.curve.slice(0, -2));
  return out;
}

// The outlines `loops` with the flat ends of a waist in `band` run together
// in a curve (see sharpenFlatEnd()).
function sharpenWaist(loops: number[][], band: [number, number]): number[][] {
  let outer = 0, largest = -1;
  loops.forEach((loop, i) => {
    const [x0, y0, x1, y1] = outlineBox(loop);
    const area = (x1 - x0) * (y1 - y0);
    if (area > largest) [outer, largest] = [i, area];
  });
  let loop = sharpenFlatEnd(loops[outer], band, 1);
  loop = sharpenFlatEnd(loop, band, -1);
  return loops.map((l, i) => i === outer ? loop : l);
}

// The outline of a tall glyph keeps the pixel trace's jitter: every point sits a fraction of a px off, so
// the direction changes by 10 to 20 degrees from one point to the next and the glass shows it as a rough
// edge. Between its real corners (turning by FAIR_TURN within FAIR_WINDOW px of outline) the outline is
// resampled every FAIR_STEP px and averaged with its neighbours; the corners stay where they are.
const FAIR_STEP = 1;
const FAIR_WINDOW = 2;
const FAIR_TURN = 0.7;
const FAIR_PASSES = 4;

function fairOutline(loop: number[]): number[] {
  const n = loop.length / 2;
  if (n < 8) return loop;
  const px = (i: number) => loop[2 * ((i % n + n) % n)];
  const py = (i: number) => loop[2 * ((i % n + n) % n) + 1];
  const turn = new Float64Array(n);
  const len = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const [ax, ay, bx, by] = [px(i) - px(i - 1), py(i) - py(i - 1), px(i + 1) - px(i), py(i + 1) - py(i)];
    turn[i] = Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
    len[i] = Math.hypot(bx, by);
  }
  // A corner is the point of greatest turn in a stretch where the outline turns by FAIR_TURN within
  // FAIR_WINDOW px; jitter turns back and forth and cancels out.
  const net = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let sum = turn[i];
    for (const step of [1, -1]) {
      let arc = 0;
      for (let k = 1; k < n && arc < FAIR_WINDOW; k++) {
        const j = ((i + step * k) % n + n) % n;
        arc += step > 0 ? len[((j - 1) % n + n) % n] : len[j];
        sum += turn[j];
      }
    }
    net[i] = sum;
  }
  const corner = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (Math.abs(net[i]) < FAIR_TURN) continue;
    let peak = true;
    for (let k = -3; k <= 3 && peak; k++) {
      const j = ((i + k) % n + n) % n;
      if (j !== i && Math.abs(turn[j]) * (net[j] * net[i] > 0 ? 1 : 0) > Math.abs(turn[i])) peak = false;
    }
    if (peak) corner[i] = 1;
  }
  const corners: number[] = [];
  for (let i = 0; i < n; i++) if (corner[i]) corners.push(i);
  if (!corners.length) return fairRun(loop, 0, n, true);
  const out: number[] = [];
  for (let c = 0; c < corners.length; c++) {
    const from = corners[c];
    const to = corners[(c + 1) % corners.length] + (c + 1 === corners.length ? n : 0);
    out.push(...fairRun(loop, from, to, false));
  }
  return out;
}

// The points from index `from` to `to` (past the end wraps) of `loop`, resampled and averaged, the first
// kept and the last left to the next run; all of a closed loop with no corner at all.
function fairRun(loop: number[], from: number, to: number, closed: boolean): number[] {
  const n = loop.length / 2;
  const pts: [number, number][] = [];
  for (let i = from; i <= to; i++) pts.push([loop[2 * (i % n)], loop[2 * (i % n) + 1]]);
  if (closed) pts.push(pts[0]);
  const arc = [0];
  for (let i = 1; i < pts.length; i++) arc.push(arc[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const total = arc[arc.length - 1];
  const count = Math.max(Math.round(total / FAIR_STEP), 1);
  const xs = new Float64Array(count + 1), ys = new Float64Array(count + 1);
  for (let k = 0, j = 1; k <= count; k++) {
    const at = total * k / count;
    while (j < pts.length - 1 && arc[j] < at) j++;
    const t = arc[j] > arc[j - 1] ? (at - arc[j - 1]) / (arc[j] - arc[j - 1]) : 0;
    xs[k] = pts[j - 1][0] + (pts[j][0] - pts[j - 1][0]) * t;
    ys[k] = pts[j - 1][1] + (pts[j][1] - pts[j - 1][1]) * t;
  }
  for (let pass = 0; pass < FAIR_PASSES; pass++) {
    const [x0, y0] = [xs.slice(), ys.slice()];
    for (let k = closed ? 0 : 1; k < count; k++) {
      const [a, b] = closed ? [(k + count - 1) % count, (k + 1) % count] : [k - 1, k + 1];
      xs[k] = (x0[a] + 2 * x0[k] + x0[b]) / 4;
      ys[k] = (y0[a] + 2 * y0[k] + y0[b]) / 4;
    }
  }
  const out: number[] = [];
  for (let k = 0; k < count; k++) out.push(xs[k], ys[k]);
  return out;
}

/** Coverage `alpha` (`w` x `h`) of a glyph drawn `stretch` times as tall, its strokes as thick as `pen` draws them. */
export function keepStrokeWidths(alpha: Uint8Array, w: number, h: number, pen: [number, number],
  stretch: number): Uint8Array {
  return fillOutlines(restroke(traceOutlines(alpha, w, h), pen, () => stretch), w, h);
}

// Taller along the upright strokes
//
// The other way to grow a glyph taller spaces its rows further apart, more in
// some rows than in others. Each row has a cost for growing (an edge that
// bends or lies flat through it would be drawn out of shape) and takes in
// inverse to it; neighbouring rows that an edge slants or curves through are
// tied to grow alike, or the edge would bend there. So upright straight
// strokes take the height, curves and slanted strokes grow evenly, and a
// glyph with nothing upright grows evenly all over. The glyph's upper and
// lower parts, where it has a join or a bar in its middle third (a 3, a 5, an
// 8), grow by the same factor. The outline is then spaced out with its rows
// and its strokes given back their width (see restroke()).

// How fast a row's cost rises as the outline bends through it: at this much
// change of an edge's slope (horizontal px per row) between half a stroke
// above and half a stroke below, it costs twice what a straight row does.
const BEND_HALF = 0.12;
// Edges flatter than this many px across per row change their angle visibly
// when their rows spread out; past it the row costs more, twice as much at
// FLAT_START + FLAT_HALF.
const FLAT_START = 1.5;
const FLAT_HALF = 1;
// A row whose longest stroke is this many times the glyph's usual stroke runs
// along a horizontal one (a bar, the top of a bowl), whose thickness is kept;
// fully past BAR_START + BAR_SPAN.
const BAR_START = 1.4;
const BAR_SPAN = 0.3;
// No row costs more than BEND_COST_MAX for bending, so the sharpest rows of a
// curve do not stand out from the rest. Rows within half a stroke of where an
// edge starts or ends cost END_COST more: the pixels there move with
// different strokes' middles, and the end of a stroke, or where strokes meet,
// keeps its shape only if its rows do not grow. Rows that must not grow at
// all cost HOLD: those along a bar, and those where an edge is there for that
// row only or nothing is covered past half (the tip of a curve).
const BEND_COST_MAX = 30;
const HOLD = 1e4;
const END_COST = 1000;
// Neighbouring rows an edge slants through by this many px per row, or
// bends through by this much (as BEND_HALF measures it), may differ in growth
// over about as many rows as the band has; the reach grows with the squares,
// so straight upright edges barely tie their rows, and slanted or curved ones
// make them grow as one.
const SLOPE_TIE = 0.03;
const BEND_TIE = 0.03;
// The Gaussian the rows' shares are smoothed by, in strokes.
const SHARE_SMOOTHING = 0.5;


// Where the outline crosses row y of coverage `alpha` (`w` wide): x to a
// fraction of a pixel, positive where the row enters the glyph and negative
// where it leaves (the sign is the direction, the magnitude x + 1).
function rowEdges(alpha: Uint8Array, w: number, y: number): number[] {
  const edges: number[] = [];
  let prev = 0;
  for (let x = 0; x <= w; x++) {
    const a = x < w ? alpha[y * w + x] : 0;
    if ((prev < 128) !== (a < 128)) {
      const at = x - 1 + (127.5 - prev) / (a - prev);
      edges.push(a >= 128 ? at + 1 : -(at + 1));
    }
    prev = a;
  }
  return edges;
}

// The rows of a band, top to bottom: their edges (see rowEdges()), and the
// slope (px across per row) and bend of each edge there, NaN for an edge
// that is there for that row only.
interface BandRows {
  edges: number[][];
  slopes: number[][];
  bends: number[][];
  // How many rows each edge has before it starts or after it ends, whichever
  // is fewer.
  ends: number[][];
  // Which edges go on into the next row, as the index of the edge they
  // become there (or -1).
  next: number[][];
  longest: Float64Array;
  // Whether anything is drawn in the row at all.
  inked: boolean[];
  stroke: number;
}

// The usual width of the strokes: the median of the rows' longest runs.
function medianStroke(longest: Float64Array): number {
  const stroked = Array.from(longest).filter(v => v > 0).sort((a, b) => a - b);
  return stroked.length ? stroked[stroked.length >> 1] : 1;
}

// The rows of a bar across the middle third of a glyph (the 8's waist),
// which must keep their shape when the glyph is made taller. Returns the
// first and last of them, or null when there is no such bar.
function joinBand(alpha: Uint8Array, w: number, h: number): [number, number] | null {
  const longest = new Float64Array(h);
  let first = h, last = -1;
  for (let y = 0; y < h; y++) {
    let run = 0;
    for (let x = 0; x < w; x++) {
      const a = alpha[y * w + x];
      run = a >= 128 ? run + 1 : 0;
      if (run > longest[y]) longest[y] = run;
      if (a > 0 && first === h) first = y;
      if (a > 0) last = y;
    }
  }
  if (last < 0) return null;
  const stroke = medianStroke(longest);
  const from = first + (last - first) / 3, to = last - (last - first) / 3;
  let bandFirst = -1, bandLast = -1;
  for (let y = Math.ceil(from); y <= Math.floor(to); y++) {
    if (longest[y] <= BAR_START * stroke) continue;
    if (bandFirst < 0) bandFirst = y;
    bandLast = y;
  }
  return bandFirst < 0 ? null : [bandFirst, bandLast];
}

// Follows each edge from row to row, nearest matches first, so strokes that
// start or end beside it do not break it.
function bandRows(alpha: Uint8Array, w: number, top: number, bottom: number): BandRows {
  const n = bottom - top;
  const edges: number[][] = [];
  const longest = new Float64Array(n + 1);
  const inked: boolean[] = [];
  for (let r = 0; r <= n; r++) {
    edges.push(rowEdges(alpha, w, top + r));
    let run = 0, ink = false;
    for (let x = 0, i = (top + r) * w; x < w; x++, i++) {
      run = alpha[i] >= 128 ? run + 1 : 0;
      longest[r] = Math.max(longest[r], run);
      ink ||= alpha[i] > 0;
    }
    inked.push(ink);
  }
  const stroke = medianStroke(longest);
  const reach = Math.max(Math.round(stroke / 2), 1);

  const next: number[][] = edges.map(row => row.map(() => -1));
  const chains: { start: number, xs: number[] }[] = [];
  const chainOf: number[][] = [];
  for (let r = 0; r <= n; r++) {
    const ids = edges[r].map(() => -1);
    if (r > 0) {
      const pairs: [number, number, number][] = [];
      edges[r - 1].forEach((a, i) => edges[r].forEach((b, j) => {
        const d = Math.abs(Math.abs(a) - Math.abs(b));
        if (Math.sign(a) === Math.sign(b) && d <= reach) pairs.push([d, i, j]);
      }));
      pairs.sort((p, q) => p[0] - q[0]);
      for (const [, i, j] of pairs) {
        if (next[r - 1][i] >= 0 || ids[j] >= 0) continue;
        next[r - 1][i] = j;
        ids[j] = chainOf[r - 1][i];
        chains[ids[j]].xs.push(Math.abs(edges[r][j]));
      }
    }
    edges[r].forEach((e, j) => {
      if (ids[j] >= 0) return;
      ids[j] = chains.length;
      chains.push({ start: r, xs: [Math.abs(e)] });
    });
    chainOf.push(ids);
  }

  const slopes = edges.map(row => row.map(() => NaN));
  const bends = edges.map(row => row.map(() => 0));
  const ends = edges.map(row => row.map(() => 0));
  for (let r = 0; r <= n; r++) {
    chainOf[r].forEach((c, j) => {
      const { start, xs } = chains[c];
      const i = r - start;
      ends[r][j] = Math.min(i, xs.length - 1 - i);
      if (xs.length < 2) return;
      const a = Math.max(i - reach, 0), b = Math.min(i + reach, xs.length - 1);
      const up = i > a ? (xs[i] - xs[a]) / (i - a) : null;
      const down = b > i ? (xs[b] - xs[i]) / (b - i) : null;
      slopes[r][j] = (xs[b] - xs[a]) / (b - a);
      if (up !== null && down !== null) bends[r][j] = Math.abs(down - up);
    });
  }
  return { edges, slopes, bends, ends, next, longest, inked, stroke };
}

// Solves the tridiagonal system with `diag` on the diagonal, -off[i] between
// i and i + 1, and `rhs` on the right.
function solveTridiagonal(diag: Float64Array, off: Float64Array, rhs: Float64Array): Float64Array {
  const n = diag.length;
  const c = new Float64Array(n);
  const d = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const below = i > 0 ? off[i - 1] : 0;
    const m = diag[i] + (i > 0 ? below * c[i - 1] : 0);
    c[i] = i < n - 1 ? -off[i] / m : 0;
    d[i] = (rhs[i] + (i > 0 ? below * d[i - 1] : 0)) / m;
  }
  for (let i = n - 2; i >= 0; i--) d[i] -= c[i] * d[i + 1];
  return d;
}

function bandShares(rows: BandRows): Float64Array {
  const n = rows.edges.length - 1;
  // The room above and below the glyph grows as the band does, so the glyph
  // stays where it was in it; the rest of the height goes to the rows between.
  let first = 0, last = n - 1;
  while (first < n && !rows.inked[first]) first++;
  while (last >= first && !rows.inked[last]) last--;
  const shares = new Float64Array(n).fill(1 / n);
  const m = last - first + 1;
  if (m <= 0) return shares;

  const cost = new Float64Array(m);
  const along = new Float64Array(m);
  for (let r = first; r <= last; r++) {
    let bend = 0, flat = 0, end = false;
    // Drawn but never covered past half: the tip of a curve.
    let lone = rows.inked[r] && rows.edges[r].length === 0;
    rows.edges[r].forEach((_e, j) => {
      if (rows.ends[r][j] < rows.stroke / 2) end = true;
      const slope = rows.slopes[r][j];
      if (Number.isNaN(slope)) lone = true;
      else flat = Math.max(flat, Math.abs(slope));
      bend = Math.max(bend, rows.bends[r][j]);
    });
    const b = bend / BEND_HALF;
    const f = Math.max(flat - FLAT_START, 0) / FLAT_HALF;
    const bar = Math.min(Math.max(rows.longest[r] / rows.stroke - BAR_START, 0) / BAR_SPAN, 1);
    along[r - first] = bar;
    const bending = Math.min((1 + b * b) * (1 + f * f), BEND_COST_MAX) + (end ? END_COST : 0);
    cost[r - first] = bending + HOLD * (bar * bar + (lone ? 1 : 0));
  }
  // Ties between rows r and r + 1, through the edges that run on.
  const tie = new Float64Array(m);
  for (let r = first; r < last; r++) {
    let pull = 0;
    rows.next[r].forEach((j, i) => {
      if (j < 0) return;
      const a = rows.slopes[r][i], b = rows.slopes[r + 1][j];
      if (Number.isNaN(a) || Number.isNaN(b)) return;
      const slope = Math.abs(a + b) / 2, bend = (rows.bends[r][i] + rows.bends[r + 1][j]) / 2;
      pull = Math.max(pull, (slope / SLOPE_TIE) ** 2 + (bend / BEND_TIE) ** 2);
    });
    // Not into a bar, which keeps its thickness however the edges that
    // run into it grow.
    const reach = n * pull * (1 - along[r - first]) * (1 - along[r + 1 - first]);
    tie[r - first] = reach * reach;
  }
  // Each row takes in inverse to its cost, then the ties even that out:
  // minimising sum((k - 1 / cost)^2) + sum(tie * (k[r + 1] - k[r])^2), so
  // rows tied together take the mean of what they would alone.
  const diag = new Float64Array(m);
  for (let i = 0; i < m; i++) diag[i] = 1 + (i > 0 ? tie[i - 1] : 0) + tie[i];
  const k = solveTridiagonal(diag, tie, cost.map(c => 1 / c));
  // The parts above and below the row in the middle third that resists
  // growing most each take the height in proportion to their own, when that
  // row is a join or a bar; otherwise one part would be drawn out more than
  // the other.
  let split = Math.floor(m / 3);
  for (let i = split; i < Math.ceil(m * 2 / 3); i++) if (cost[i] > cost[split]) split = i;
  const parts = cost[split] >= END_COST && split > 0 ? [[0, split], [split, m]] : [[0, m]];
  for (const [from, to] of parts) {
    let total = 0;
    for (let i = from; i < to; i++) total += k[i];
    for (let i = from; i < to; i++) shares[first + i] = total > 0 ? k[i] / total * (to - from) / n : 1 / n;
  }
  // Where the share changes from row to row, a curve through those rows
  // would bend there; spread over SHARE_SMOOTHING strokes, it bends
  // gradually. The strokes get their width back afterwards (restroke()).
  const smooth = new Float64Array(n);
  const sigma = SHARE_SMOOTHING * rows.stroke;
  const reach = Math.ceil(sigma * 3);
  for (let i = 0; i < n; i++) {
    let sum = 0, weight = 0;
    for (let j = Math.max(i - reach, 0); j <= Math.min(i + reach, n - 1); j++) {
      const w = Math.exp(-((j - i) ** 2) / (2 * sigma * sigma));
      sum += shares[j] * w;
      weight += w;
    }
    smooth[i] = sum / weight;
  }
  const total = smooth.reduce((a, b) => a + b, 0);
  return smooth.map(v => v / total);
}

/**
 * How much of a glyph's added height each row of coverage `alpha` (0-255,
 * `w` wide) takes, rows `top` to `bottom` (see the top of this section). The
 * shares add up to 1.
 */
export function rowShares(alpha: Uint8Array, w: number, top: number, bottom: number): Float64Array {
  return bandShares(bandRows(alpha, w, top, bottom));
}

/**
 * Where each row boundary of a glyph `h` rows tall lands when rows `top` to
 * `bottom` take `extra` more by `shares`: the rows above stay, the rows below
 * move down by all of it.
 */
export function rowLandings(h: number, top: number, shares: Float64Array, extra: number): Float64Array {
  const lands = new Float64Array(h + 1);
  for (let y = 0; y <= h; y++) {
    const r = y - top;
    lands[y] = y + (r <= 0 ? 0 : r >= shares.length ? extra : lands[y - 1] - (y - 1) + shares[r - 1] * extra);
  }
  return lands;
}

/**
 * The outlines `loops` of a glyph with its rows landed at `lands` (see
 * rowLandings()), and how many times as tall the glyph is drawn around each
 * height it lands at.
 */
export function spaceRows(loops: number[][], lands: Float64Array): { loops: number[][], stretch: StrokeStretch } {
  const h = lands.length - 1;
  const land = (y: number) => {
    if (y <= 0) return y;
    if (y >= h) return y - h + lands[h];
    const i = Math.floor(y);
    return lands[i] + (y - i) * (lands[i + 1] - lands[i]);
  };
  // Where a landed height was.
  const before = (y: number) => {
    if (y <= lands[0]) return y;
    if (y >= lands[h]) return y - lands[h] + h;
    let lo = 0, hi = h;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (lands[mid] <= y) lo = mid;
      else hi = mid;
    }
    return lo + (y - lands[lo]) / Math.max(lands[lo + 1] - lands[lo], 1e-9);
  };
  // Averaged over the stroke's thickness, which may span rows that grow by
  // very different amounts.
  const stretch = (y: number, ny: number, depth: number) => {
    const from = before(y);
    const down = ny * depth;
    if (Math.abs(down) < 0.5) return land(from + 0.5) - land(from - 0.5);
    return (land(from + down) - land(from)) / down;
  };
  return { loops: loops.map(loop => loop.map((v, i) => i % 2 ? land(v) : v)), stretch };
}

/**
 * Coverage `alpha` (`w` x `h`) made `extra` rows taller between rows `top`
 * and `bottom` by rowShares(), its strokes as thick as `pen` draws them;
 * `h + extra` rows.
 */
export function growUpright(alpha: Uint8Array, w: number, h: number, top: number, bottom: number, extra: number,
  pen: [number, number]): Uint8Array {
  top = Math.min(Math.max(Math.round(top), 0), h - 1);
  bottom = Math.min(Math.max(Math.round(bottom), top + 1), h - 1);
  const lands = rowLandings(h, top, rowShares(alpha, w, top, bottom), extra);
  const { loops, stretch } = spaceRows(traceOutlines(alpha, w, h), lands);
  return fillOutlines(restroke(loops, pen, stretch), w, h + extra);
}

// Averages `factor` x `factor` blocks and scales the distances to match.
function downsample(field: DistanceField, factor: number): DistanceField {
  const width = Math.floor(field.width / factor);
  const height = Math.floor(field.height / factor);
  const data = new Float32Array(width * height);
  const norm = 1 / (factor * factor * factor);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let j = 0; j < factor; j++) {
        const row = (y * factor + j) * field.width + x * factor;
        for (let i = 0; i < factor; i++) sum += field.data[row + i];
      }
      data[y * width + x] = sum * norm;
    }
  }
  return { data, width, height };
}

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** A font the digits are cut from, at one size. */
export interface TextFace {
  /** The union of the ink and the line of `text` at `scale` times the size, px from the line's top left. */
  bounds(text: string, scale: number): Box;
  /** Where each character of `text` starts, px. */
  offsets(text: string): number[];
  /** How wide `text` is, px. */
  advance(text: string): number;
  /** The top of the digits and the baseline, px from the line's top. */
  digitBand(): [number, number];
  /** Fills `text` on `cr` at `scale` times the size, the line's top left at the origin. */
  draw(cr: any, text: string, scale: number): void;
}

function layoutFor(cr: any, font: Pango.FontDescription, text: string): Pango.Layout {
  const layout = PangoCairo.create_layout(cr);
  layout.set_font_description(font);
  layout.set_text(text, -1);
  return layout;
}

// Runs `fn` with a Cairo context that draws nowhere, for measuring.
function measuring<T>(fn: (cr: any) => T): T {
  const probe = new Cairo.ImageSurface(Cairo.Format.ARGB32, 1, 1);
  const cr = new Cairo.Context(probe);
  const result = fn(cr);
  cr.$dispose();
  probe.finish();
  return result;
}

/** An installed font, through Pango: a description such as "Cantarell Bold" at `size` px. */
export function pangoFace(description: string, size: number): TextFace {
  const fontAt = (scale: number) => {
    const font = Pango.FontDescription.from_string(description);
    font.set_absolute_size(size * scale * Pango.SCALE);
    return font;
  };
  const font = fontAt(1);
  return {
    bounds: (text, scale) => measuring(cr => {
      const [ink, logical] = layoutFor(cr, scale === 1 ? font : fontAt(scale), text).get_pixel_extents();
      return {
        x0: Math.floor(Math.min(ink!.x, logical!.x)),
        y0: Math.floor(Math.min(ink!.y, logical!.y)),
        x1: Math.ceil(Math.max(ink!.x + ink!.width, logical!.x + logical!.width)),
        y1: Math.ceil(Math.max(ink!.y + ink!.height, logical!.y + logical!.height)),
      };
    }),
    offsets: text => measuring(cr => {
      const layout = layoutFor(cr, font, text);
      // Pango indexes the text by UTF-8 byte.
      const encoder = new TextEncoder();
      let byteIndex = 0;
      return Array.from(text, ch => {
        const x = layout.index_to_pos(byteIndex).x / Pango.SCALE;
        byteIndex += encoder.encode(ch).length;
        return x;
      });
    }),
    advance: text => measuring(cr => layoutFor(cr, font, text).get_pixel_size()[0]),
    digitBand: () => measuring(cr => {
      const digits = layoutFor(cr, font, '0123456789');
      const [ink] = digits.get_pixel_extents();
      return [ink!.y, digits.get_baseline() / Pango.SCALE] as [number, number];
    }),
    draw: (cr, text, scale) => PangoCairo.show_layout(cr, layoutFor(cr, fontAt(scale), text)),
  };
}

/** A font file the extension ships with, at `size` px. */
export function fileFace(font: TrueTypeFont, size: number): TextFace {
  const unit = size / font.unitsPerEm;
  const glyphs = (text: string) => Array.from(text, ch => font.glyph(ch.codePointAt(0)!));
  const ascent = font.ascender * unit;
  return {
    bounds: (text, scale) => {
      const s = unit * scale;
      let pen = 0;
      const box = { x0: 0, y0: 0, x1: 0, y1: (font.ascender - font.descender) * s };
      for (const g of glyphs(text)) {
        if (g.contours.length) {
          box.x0 = Math.min(box.x0, pen + g.xMin * s);
          box.x1 = Math.max(box.x1, pen + g.xMax * s);
          box.y0 = Math.min(box.y0, (font.ascender - g.yMax) * s);
          box.y1 = Math.max(box.y1, (font.ascender - g.yMin) * s);
        }
        pen += g.advance * s;
      }
      box.x1 = Math.max(box.x1, pen);
      return { x0: Math.floor(box.x0), y0: Math.floor(box.y0), x1: Math.ceil(box.x1), y1: Math.ceil(box.y1) };
    },
    offsets: text => {
      let pen = 0;
      return glyphs(text).map(g => {
        const x = pen;
        pen += g.advance * unit;
        return x;
      });
    },
    advance: text => glyphs(text).reduce((sum, g) => sum + g.advance * unit, 0),
    digitBand: () => [Math.min(...glyphs('0123456789').map(g => ascent - g.yMax * unit)), ascent],
    draw: (cr, text, scale) => {
      const s = unit * scale;
      let pen = 0;
      for (const g of glyphs(text)) {
        traceGlyph(cr, g, pen, font.ascender * s, s);
        pen += g.advance * s;
      }
      cr.fill();
    },
  };
}

/**
 * A shipped font for the characters it has, and Pango (which finds a font
 * for them) for the rest: the clock's date may be in a language the shipped
 * font has no letters for. Each stretch of one font is laid out as a whole,
 * so a script that joins its letters is still shaped.
 */
export function mixedFace(own: TrueTypeFont, face: TextFace, fallback: TextFace): TextFace {
  const faceFor = (ch: string) => own.hasCodePoint(ch.codePointAt(0)!) ? face : fallback;
  const runs = (text: string) => {
    const out: { face: TextFace, text: string }[] = [];
    for (const ch of text) {
      const f = faceFor(ch);
      const last = out[out.length - 1];
      if (last?.face === f) last.text += ch;
      else out.push({ face: f, text: ch });
    }
    return out;
  };
  return {
    bounds: (text, scale) => {
      let pen = 0;
      const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
      for (const run of runs(text)) {
        const b = run.face.bounds(run.text, scale);
        box.x0 = Math.min(box.x0, pen + b.x0);
        box.y0 = Math.min(box.y0, b.y0);
        box.x1 = Math.max(box.x1, pen + b.x1);
        box.y1 = Math.max(box.y1, b.y1);
        pen += run.face.advance(run.text) * scale;
      }
      if (box.x0 === Infinity) return { x0: 0, y0: 0, x1: 0, y1: 0 };
      return { x0: Math.floor(box.x0), y0: Math.floor(box.y0), x1: Math.ceil(box.x1), y1: Math.ceil(box.y1) };
    },
    offsets: text => {
      const out: number[] = [];
      let pen = 0;
      for (const run of runs(text)) {
        out.push(...run.face.offsets(run.text).map(x => pen + x));
        pen += run.face.advance(run.text);
      }
      return out;
    },
    advance: text => runs(text).reduce((sum, run) => sum + run.face.advance(run.text), 0),
    digitBand: () => face.digitBand(),
    draw: (cr, text, scale) => {
      let pen = 0;
      for (const run of runs(text)) {
        cr.save();
        cr.translate(pen, 0);
        run.face.draw(cr, run.text, scale);
        cr.restore();
        pen += run.face.advance(run.text) * scale;
      }
    },
  };
}

/** How the clock's digits are made taller: evenly, or along their upright strokes. */
export type TallStyle = 'even' | 'upright';

// How glyphs are made taller, in px at the size they are drawn at: evenly,
// y drawn at center + scale * (y - center), or along their upright strokes,
// rows top to bottom made extra px taller (see growUpright()). Either way
// the strokes are given back the thickness the pen draws them with,
// [across, tall] (see restroke()).
type Tallness = { even: true, scale: number, center: number, pen: [number, number] } |
  { even: false, top: number, bottom: number, extra: number, pen: [number, number] };

function tallY(tall: Tallness | null, y: number): number {
  if (!tall) return y;
  if (tall.even) return tall.center + tall.scale * (y - tall.center);
  return y <= tall.top ? y : y >= tall.bottom ? y + tall.extra : y + tall.extra * (y - tall.top) / (tall.bottom - tall.top);
}

// `tall` at `k` times the size.
function scaledTall(tall: Tallness, k: number, pen: [number, number]): Tallness {
  const scaledPen = pen.map(v => v * k) as [number, number];
  return tall.even ? { ...tall, center: tall.center * k, pen: scaledPen }
    : { ...tall, top: tall.top * k, bottom: tall.bottom * k, extra: tall.extra * k, pen: scaledPen };
}

// Draws `text` at `scale` times the size, stretched `stretch` times as wide (unless `keepShape`)
// and, made evenly taller by `tall` (in px at that scale), into a temporary
// PNG and reads its coverage back, with `margin` px of room around it. The
// coverage is in whole blocks of SUPERSAMPLE.
async function rasterize(face: TextFace, text: string, scale: number, stretch: number, tall: Tallness | null,
  margin: number, cancellable: Gio.Cancellable, keepShape = false): Promise<{ alpha: Uint8Array, width: number, height: number, originX: number, originY: number }> {
  const b = face.bounds(text, scale);
  const x0 = Math.floor(b.x0 * stretch) - margin;
  const y0 = Math.floor(tallY(tall, b.y0)) - margin;
  const x1 = Math.ceil(b.x1 * stretch) + margin;
  const y1 = Math.ceil(tallY(tall, b.y1)) + margin;
  // Whole blocks of SUPERSAMPLE, so the downscaled field keeps its origin.
  const ax = x0 - ((x0 % SUPERSAMPLE) + SUPERSAMPLE) % SUPERSAMPLE;
  const ay = y0 - ((y0 % SUPERSAMPLE) + SUPERSAMPLE) % SUPERSAMPLE;
  const width = Math.ceil((x1 - ax) / SUPERSAMPLE) * SUPERSAMPLE;
  const height = Math.ceil((y1 - ay) / SUPERSAMPLE) * SUPERSAMPLE;

  const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, width, height);
  const cr = new Cairo.Context(surface);
  cr.setSourceRGBA(1, 1, 1, 1);
  cr.translate(-ax, -ay);
  if (tall?.even) {
    cr.translate(0, tall.center);
    cr.scale(stretch, tall.scale);
    cr.translate(0, -tall.center);
  } else if (keepShape) {
    // The ink is not widened, only moved to where the middle of the widened text would put it.
    cr.translate((stretch - 1) * (b.x0 + b.x1) / 2, 0);
  } else {
    cr.scale(stretch, 1);
  }
  face.draw(cr, text, scale);
  cr.$dispose();

  const [fd, path] = GLib.file_open_tmp('liquid-glass-glyph-XXXXXX.png');
  GLib.close(fd);
  const file = Gio.File.new_for_path(path);
  try {
    surface.writeToPNG(path);
    surface.finish();
    const bytes = await new Promise<Uint8Array>((resolve, reject) => {
      file.load_contents_async(cancellable, (_f, res) => {
        try {
          resolve(file.load_contents_finish(res)[1]);
        } catch (e) {
          reject(e);
        }
      });
    });
    const { alpha, width: w, height: h } = decodePngAlpha(bytes);
    return { alpha, width: w, height: h, originX: -ax, originY: -ay };
  } finally {
    file.delete_async(GLib.PRIORITY_DEFAULT, null, (_f, res) => {
      // Throws a GError when the file is already gone; nothing is left behind then.
      try {
        file.delete_finish(res);
      } catch {
      }
    });
  }
}

// The digits are measured for their pen this many px tall.
const MEASURE_HEIGHT = 240;

/**
 * Distance fields of single glyphs of `face`, stretched `stretch` times as
 * wide and made `height` times as tall in `style`, built on first use.
 * `range` is how far (px) from the outline the fields reach. The work is
 * done in steps between which the main loop runs (see pause()).
 */
export class GlyphFields {
  private _glyphs = new Map<string, Promise<GlyphField>>();
  // Cancels the reads still running when the fields are no longer wanted.
  readonly cancellable = new Gio.Cancellable();
  /** The digits' height in the font as it is, px. */
  readonly digitHeight: number;
  private _band: [number, number];
  // How the digits are made taller, and how the colon is: evenly either way,
  // so its dots keep their shape.
  private _tall: Promise<{ digits: Tallness, colon: Tallness } | null> | null = null;
  // The pauses waiting for the main loop, and how to give each up.
  private _pauses = new Map<number, (error: GLib.Error) => void>();

  constructor(private _face: TextFace, readonly range: number, readonly stretch = 1, readonly height = 1,
    readonly style: TallStyle = 'even') {
    this._band = _face.digitBand();
    this.digitHeight = Math.max(this._band[1] - this._band[0], 1);
    this.cancellable.connect(() => {
      for (const [id, reject] of this._pauses) {
        GLib.Source.remove(id);
        reject(GLib.Error.new_literal(Gio.io_error_quark(), Gio.IOErrorEnum.CANCELLED, 'The digits are no longer wanted'));
      }
      this._pauses.clear();
    });
  }

  /**
   * Lets the main loop run before the next step of work. Rejects with a
   * GError once the fields are no longer wanted.
   */
  pause(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.cancellable.is_cancelled()) {
        reject(GLib.Error.new_literal(Gio.io_error_quark(), Gio.IOErrorEnum.CANCELLED, 'The digits are no longer wanted'));
        return;
      }
      const id = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        this._pauses.delete(id);
        resolve();
        return GLib.SOURCE_REMOVE;
      });
      this._pauses.set(id, reject);
    });
  }

  // How the glyphs are made taller, in px at the font's size. Evenly, each
  // end of the digits loses half of what the stretch added to a flat stroke,
  // so they are stretched that much more, about the middle of their top
  // stroke: their outline then spans `height` times the digits' height.
  private _tallness(): Promise<{ digits: Tallness, colon: Tallness } | null> {
    if (this._tall) return this._tall;
    if (this.height <= 1) return this._tall = Promise.resolve(null);
    this._tall = (async () => {
      const pen = await this._pen('0123456789');
      const h = this.digitHeight;
      const [top, baseline] = this._band;
      const flat = Math.min(pen[1], h / 3);
      const even: Tallness = { even: true, scale: (this.height * h - flat) / (h - flat), center: top + flat / 2, pen };
      const digits: Tallness = this.style === 'upright'
        ? { even: false, top, bottom: baseline, extra: Math.round((this.height - 1) * h), pen } : even;
      return { digits, colon: even };
    })();
    // Measured again next time when it failed.
    this._tall.catch(() => {
      this._tall = null;
    });
    return this._tall;
  }

  // How thick the strokes of `text` are, px at the font's size (see strokeWidths()).
  private async _pen(text: string): Promise<[number, number]> {
    const scale = Math.min(MEASURE_HEIGHT / this.digitHeight, SUPERSAMPLE);
    const big = await rasterize(this._face, text, scale, this.stretch, null, 2, this.cancellable);
    const [across, tall] = strokeWidths(big.alpha, big.width, big.height);
    return [across / scale, tall / scale];
  }

  private _glyph(ch: string): Promise<GlyphField> {
    let glyph = this._glyphs.get(ch);
    if (!glyph) {
      glyph = this._buildGlyph(ch);
      // A failed glyph is tried again next time.
      glyph.catch(() => this._glyphs.delete(ch));
      this._glyphs.set(ch, glyph);
    }
    return glyph;
  }

  private async _buildGlyph(ch: string): Promise<GlyphField> {
    const both = await this._tallness();
    const t = both && (ch === ':' ? both.colon : both.digits);
    const tall = t && scaledTall(t, SUPERSAMPLE, t.pen);
    // The colon's dots are not stretched and drawn back to a dot's thickness,
    // which leaves a traced outline with corners on them: each is drawn as the
    // font has it and moved to where the even stretch takes its middle.
    const dots = ch === ':' && !!tall?.even;
    // An 8 keeps its waist when made taller, so it is spaced as rows from the
    // unstretched glyph, even in the evenly stretched style.
    const joinGlyph = ch === '8' && !!tall && !dots;
    const big = await rasterize(this._face, ch, SUPERSAMPLE, this.stretch, tall?.even && !dots && !joinGlyph ? tall : null,
      this.range * SUPERSAMPLE, this.cancellable, ch === ':');
    const { width } = big;
    let { alpha, height, originY } = big;
    if (dots) {
      const moved = moveInkBands(alpha, width, height, y => tallY(tall, y - big.originY) - (y - big.originY));
      ({ alpha, height } = moved);
      originY += moved.above;
    } else if (tall) {
      await this.pause();
      let loops = traceOutlines(alpha, width, height);
      let stretch: StrokeStretch = () => tall.even ? tall.scale : 1;
      let joinFinal: [number, number] | null = null;
      if (joinGlyph) {
        const top = Math.min(Math.max(Math.round((tall.even ? this._band[0] * SUPERSAMPLE : tall.top) + big.originY), 0),
          height - 1);
        const bottom = Math.min(Math.max(Math.round((tall.even ? this._band[1] * SUPERSAMPLE : tall.bottom) + big.originY),
          top + 1), height - 1);
        const extra = tall.even ? Math.round((this.height - 1) * this.digitHeight * SUPERSAMPLE) : tall.extra;
        const join = joinBand(alpha, width, height);
        // Scale the bowls above and below by one factor, with the waist rows
        // shifted whole, so no row-share ripples or bulge reach their outline.
        const band = join ? join[1] + 1 - join[0] : 0;
        const scale = (bottom - top + extra - band) / Math.max(bottom - top - band, 1);
        const lands = new Float64Array(height + 1);
        for (let y = 0; y <= height; y++) {
          if (!join || y <= join[0]) lands[y] = top + (y - top) * scale;
          else if (y <= join[1] + 1) lands[y] = y + top + (join[0] - top) * scale - join[0];
          else lands[y] = join[1] + 1 + top + (join[0] - top) * scale - join[0] + (y - join[1] - 1) * scale;
        }
        await this.pause();
        ({ loops, stretch } = spaceRows(loops, lands));
        if (join) joinFinal = [lands[join[0]], lands[Math.min(join[1] + 1, height)]];
        height += extra;
      } else if (!tall.even) {
        const top = Math.min(Math.max(Math.round(tall.top + big.originY), 0), height - 1);
        const bottom = Math.min(Math.max(Math.round(tall.bottom + big.originY), top + 1), height - 1);
        await this.pause();
        const lands = rowLandings(height, top, rowShares(alpha, width, top, bottom), tall.extra);
        ({ loops, stretch } = spaceRows(loops, lands));
        height += tall.extra;
      }
      await this.pause();
      // The waist keeps the font's own shape and is not restroked; beyond it the restroke comes in gradually,
      // since a step at the band's edge makes the outline there jump.
      if (joinFinal) {
        const band = joinFinal;
        const base = stretch;
        const ease = WAIST_EASE * (band[1] - band[0]);
        stretch = (y, ny, depth) => {
          const k = Math.min(Math.max(band[0] - y, y - band[1], 0) / ease, 1);
          return k > 0 ? 1 + (base(y, ny, depth) - 1) * k * k * (3 - 2 * k) : 1;
        };
      }
      loops = restroke(loops, tall.pen, stretch, TALL_TOLERANCE, !joinGlyph);
      await this.pause();
      if (joinFinal) loops = sharpenWaist(loops, joinFinal);
      loops = loops.map(fairOutline);
      alpha = fillOutlines(loops, width, height);
    }
    await this.pause();
    const signed = signedDistances(alpha, width, height);
    await this.pause();
    const field = downsample({ data: signed, width, height }, SUPERSAMPLE);
    return { ...field, originX: big.originX / SUPERSAMPLE, originY: originY / SUPERSAMPLE };
  }

  /**
   * The field of `text` laid out on one line: each glyph's field placed where
   * the line puts it, merged by taking the nearest outline. Rejects with a
   * GError when a glyph cannot be drawn or `cancellable` was cancelled.
   */
  async fieldFor(text: string): Promise<DistanceField> {
    const glyphs = new Map<string, GlyphField>();
    for (const ch of new Set(text)) {
      if (!/\s/.test(ch)) glyphs.set(ch, await this._glyph(ch));
    }

    const b = this._face.bounds(text, 1);
    const offsets = this._face.offsets(text);
    const r = this.range;
    // The line's room above and below the digits stays as it was.
    const tall = (await this._tallness())?.digits ?? null;
    const [top, baseline] = this._band;
    const x0 = Math.floor(b.x0 * this.stretch) - r;
    const y0 = Math.floor(tallY(tall, top) - (top - b.y0)) - r;
    const width = Math.ceil(b.x1 * this.stretch) + r - x0;
    const height = Math.ceil(tallY(tall, baseline) + (b.y1 - baseline)) + r - y0;
    const data = new Float32Array(width * height).fill(r);

    for (const [index, ch] of Array.from(text).entries()) {
      const glyph = glyphs.get(ch);
      if (!glyph) continue;
      await this.pause();
      const left = Math.round(offsets[index] * this.stretch - glyph.originX - x0);
      const top = Math.round(-glyph.originY - y0);
      for (let gy = 0; gy < glyph.height; gy++) {
        const y = top + gy;
        if (y < 0 || y >= height) continue;
        for (let gx = 0; gx < glyph.width; gx++) {
          const x = left + gx;
          if (x < 0 || x >= width) continue;
          const v = glyph.data[gy * glyph.width + gx];
          const i = y * width + x;
          if (v < data[i]) data[i] = v;
        }
      }
    }
    return { data, width, height };
  }
}

/** The deepest point of `field`, px. */
export function maxDepth(field: DistanceField): number {
  let depth = 0;
  for (let i = 0; i < field.data.length; i++) depth = Math.max(depth, -field.data[i]);
  return depth;
}

/**
 * The pixels (RGBA) of a texture for glass.frag's LG_SHAPE_TEXTURE: `outline`
 * above `lens`, two fields of the same size, distances from -range to +range
 * in 16 bits, the high byte in red and the low in green.
 */
export function encodeFields(outline: DistanceField, lens: DistanceField, range: number): Uint8Array {
  const { width, height } = outline;
  const bytes = new Uint8Array(width * height * 8);
  const scale = 65535 / (2 * range);
  const put = (data: Float32Array, offset: number) => {
    for (let i = 0, o = offset * 4; i < width * height; i++, o += 4) {
      const v = ((data[i] + range) * scale + 0.5) | 0;
      const c = v < 0 ? 0 : v > 65535 ? 65535 : v;
      bytes[o] = c >> 8;
      bytes[o + 1] = c & 255;
      bytes[o + 3] = 255;
    }
  };
  put(outline.data, 0);
  put(lens.data, width * height);
  return bytes;
}

// The glass clock's digits for one time, as the pixels of the texture
// glass.frag's LG_SHAPE_TEXTURE reads (see glassText.ts). Made in a process
// of their own (digitsWorker.ts), or in the shell where that cannot start.

// How far (px) the distance field reaches past the outline: room for the
// drop shadow, whose reach stays a little inside it.
export const FIELD_RANGE = 48;
// The lens rises over at most this much of a stroke (px), as on any glass.
const MAX_BAND = 22;
// The lens's slope points the way of the outline softened by this fraction of
// its band, so it turns smoothly in a corner instead of folding along the
// corner's bisector.
const LENS_SOFTNESS = 0.35;

export interface DigitsRequest {
  extensionPath: string;
  // A font description such as "Barlow Condensed Regular".
  font: string;
  size: number;
  stretch: number;
  height: number;
  style: TallStyle;
  text: string;
  // Whether the ink's bounds are needed (the date's glass is placed by them).
  ink?: boolean;
}

export interface Digits {
  bytes: Uint8Array;
  width: number;
  // Of each of the two fields; the texture is twice as tall.
  height: number;
  band: number;
  // The digits' height in the font as it is, px.
  digitHeight: number;
  // The rows and columns of the field that the text's ink covers.
  inkTop: number;
  inkBottom: number;
  inkLeft: number;
  inkRight: number;
}

export function fontKey(r: DigitsRequest): string {
  return `${r.font}|${r.size}|${r.stretch}|${r.height}|${r.style}`;
}

/** Makes digits, keeping the glyphs of the last font asked for. */
export class DigitsMaker {
  private _key = '';
  private _fields: Promise<GlyphFields> | null = null;
  private _cancellable = new Gio.Cancellable();

  /** Rejects with a GError when the font cannot be read or the request was given up. */
  async make(request: DigitsRequest): Promise<Digits> {
    const key = fontKey(request);
    if (key !== this._key || !this._fields) {
      this._fields?.then(old => old.cancellable.cancel(), () => { });
      this._key = key;
      this._fields = this._face(request).then(face =>
        new GlyphFields(face, FIELD_RANGE, request.stretch, request.height, request.style));
      this._fields.catch(() => {
        if (this._key === key) this._fields = null;
      });
    }
    const fields = await this._fields;
    const field = await fields.fieldFor(request.text);
    const band = Math.min(Math.max(maxDepth(field), 2), MAX_BAND);
    const lens = await softenedInSteps(field, band * LENS_SOFTNESS, () => fields.pause());
    await fields.pause();
    // Where the ink is, so the date's glass can be placed and sized by it.
    let [inkTop, inkBottom, inkLeft, inkRight] = [0, field.height - 1, 0, field.width - 1];
    if (request.ink) {
      [inkTop, inkBottom, inkLeft, inkRight] = [field.height, -1, field.width, -1];
      for (let y = 0; y < field.height; y++) {
        for (let x = 0; x < field.width; x++) {
          if (field.data[y * field.width + x] >= 0) continue;
          inkTop = Math.min(inkTop, y);
          inkBottom = Math.max(inkBottom, y);
          inkLeft = Math.min(inkLeft, x);
          inkRight = Math.max(inkRight, x);
        }
      }
      if (inkBottom < 0) [inkTop, inkBottom, inkLeft, inkRight] = [0, field.height - 1, 0, field.width - 1];
    }
    return {
      bytes: encodeFields(field, lens, FIELD_RANGE), width: field.width, height: field.height, band,
      digitHeight: fields.digitHeight, inkTop, inkBottom, inkLeft, inkRight
    };
  }

  /** Gives up the work for any font but `request`'s. Caller uses this to process only the latest request.*/
  keepOnly(request: DigitsRequest): void {
    if (fontKey(request) === this._key) return;
    this._fields?.then(fields => fields.cancellable.cancel(), () => { });
    this._fields = null;
    this._key = '';
  }

  // One of the fonts the extension ships with, or an installed one.
  private async _face(request: DigitsRequest): Promise<TextFace> {
    const file = bundledFontFile(request.extensionPath, request.font);
    if (!file) return pangoFace(request.font, request.size);
    const gfile = Gio.File.new_for_path(file);
    const bytes = await new Promise<Uint8Array>((resolve, reject) => {
      gfile.load_contents_async(this._cancellable, (_f, res) => {
        try {
          resolve(gfile.load_contents_finish(res)[1]);
        } catch (e) {
          reject(e);
        }
      });
    });
    const font = new TrueTypeFont(bytes);
    return mixedFace(font, fileFace(font, request.size), pangoFace(request.font, request.size));
  }

  destroy(): void {
    this._cancellable.cancel();
    this._fields?.then(fields => fields.cancellable.cancel(), () => { });
    this._fields = null;
  }
}
