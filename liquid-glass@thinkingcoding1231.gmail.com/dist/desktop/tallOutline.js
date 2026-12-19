// Px between the points a curve is drawn with.
const STEP = 1;
// A turn this sharp (radians) at a point of the outline is a corner.
const CORNER = 0.21;
// A curve this short, as a part of the em, is a rounding on a corner.
const ROUNDING = 0.035;
// Straight pieces shorter than this many pens are a flat spot on a join.
const SHORT = 0.6;
// How far (pens) the smoothing along a curve reaches.
const SMOOTH = 0.25;

const turn = (a, b) => Math.abs(Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]));

/**
 * The outline of `glyph` at `scale` px per font unit, `stretch` times as wide,
 * the line's top left at the origin and its baseline `ascent` px down.
 */
export function glyphOutline(glyph, scale, stretch, ascent, unitsPerEm) {
    const rounding = ROUNDING * unitsPerEm * scale;
    const loops = [];
    for (const contour of glyph.contours) {
        if (contour.length < 2)
            continue;
        // The points, with the ones TrueType leaves out between two off-curve points put back.
        const seq = [];
        contour.forEach((q, i) => {
            const next = contour[(i + 1) % contour.length];
            seq.push({ x: q.x * scale * stretch, y: ascent - q.y * scale, on: q.on });
            if (!q.on && !next.on) {
                seq.push({ x: (q.x + next.x) / 2 * scale * stretch, y: ascent - (q.y + next.y) / 2 * scale, on: true, implied: true });
            }
        });
        const m = seq.length;
        const ons = seq.map((q, i) => q.on ? i : -1).filter(i => i >= 0);
        if (!ons.length)
            continue;
        const nodes = [];
        ons.forEach((i0, k) => {
            const i1 = ons[(k + 1) % ons.length], i2 = ons[(k + 2) % ons.length];
            const p0 = seq[i0], p1 = seq[i1];
            const ctrl = (i1 - i0 + m) % m === 2 ? seq[(i0 + 1) % m] : null;
            const after = (i2 - i1 + m) % m === 2 ? seq[(i1 + 1) % m] : seq[i2];
            const into = ctrl ? [p1.x - ctrl.x, p1.y - ctrl.y] : [p1.x - p0.x, p1.y - p0.y];
            const corner = !p1.implied && turn(into, [after.x - p1.x, after.y - p1.y]) > CORNER;
            if (!ctrl) {
                nodes.push({ x: p1.x, y: p1.y, corner, line: true });
                return;
            }
            const chordLen = Math.hypot(p1.x - p0.x, p1.y - p0.y) || 1;
            const bulge = Math.abs((ctrl.x - p0.x) * (p1.y - p0.y) - (ctrl.y - p0.y) * (p1.x - p0.x)) / chordLen;
            const len = Math.hypot(ctrl.x - p0.x, ctrl.y - p0.y) + Math.hypot(p1.x - ctrl.x, p1.y - ctrl.y);
            if (bulge < 0.05) {
                nodes.push({ x: p1.x, y: p1.y, corner, line: true });
            }
            else if (len < rounding) {
                // Taken as the corner it rounds off.
                const sharp = turn([ctrl.x - p0.x, ctrl.y - p0.y], [p1.x - ctrl.x, p1.y - ctrl.y]) > CORNER;
                nodes.push({ x: ctrl.x, y: ctrl.y, corner: sharp, line: true });
                nodes.push({ x: p1.x, y: p1.y, corner, line: true });
            }
            else {
                const steps = Math.max(2, Math.ceil(len / STEP));
                for (let t = 1; t <= steps; t++) {
                    const u = t / steps, v = 1 - u;
                    nodes.push({
                        x: v * v * p0.x + 2 * u * v * ctrl.x + u * u * p1.x,
                        y: v * v * p0.y + 2 * u * v * ctrl.y + u * u * p1.y,
                        corner: t === steps && corner, line: false,
                    });
                }
            }
        });
        // Two straight pieces in a row with no corner between them are one.
        loops.push(nodes.filter((p, i) => !(p.line && !p.corner && nodes[(i + 1) % nodes.length].line)));
    }
    return loops;
}

// Solves a tridiagonal system; lower[0] and upper[m - 1] are not used.
function solveTridiagonal(lower, diag, upper, r) {
    const m = diag.length, c = new Float64Array(m), x = new Float64Array(m);
    let d = diag[0];
    x[0] = r[0] / d;
    for (let j = 1; j < m; j++) {
        c[j - 1] = upper[j - 1] / d;
        d = diag[j] - lower[j] * c[j - 1];
        x[j] = (r[j] - lower[j] * x[j - 1]) / d;
    }
    for (let j = m - 2; j >= 0; j--)
        x[j] -= c[j] * x[j + 1];
    return x;
}

// The same with lower[0] and upper[m - 1] joining the two ends (Sherman-Morrison).
function solveCyclic(lower, diag, upper, r) {
    const m = diag.length;
    if (m < 3)
        return solveTridiagonal(lower, diag, upper, r);
    const alpha = upper[m - 1], beta = lower[0], gamma = -diag[0];
    const bb = Float64Array.from(diag);
    bb[0] -= gamma;
    bb[m - 1] -= alpha * beta / gamma;
    const x = solveTridiagonal(lower, bb, upper, r);
    const u = new Float64Array(m);
    u[0] = gamma;
    u[m - 1] = alpha;
    const z = solveTridiagonal(lower, bb, upper, u);
    const f = (x[0] + beta * x[m - 1] / gamma) / (1 + z[0] + beta * z[m - 1] / gamma);
    return x.map((v, j) => v - f * z[j]);
}

// Whether the pieces of loop `li` from point `from` to point `to` (wrapping) cross any other piece.
function crossesOther(loops, li, from, to) {
    const own = loops[li], n = own.length;
    const pieces = [];
    for (let i = from; i !== to; i = (i + 1) % n)
        pieces.push([own[i], own[(i + 1) % n]]);
    const side = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const cut = ([a, b], c, d) => side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
    return loops.some((loop, lj) => loop.some((c, j) => {
        const k = (j + 1) % loop.length;
        if (lj === li) {
            // The pieces being tested and the two next to them.
            const span = (from - 1 + n) % n;
            const inside = (x) => (x - span + n) % n <= (to - span + n) % n;
            if (inside(j) && inside(k))
                return false;
        }
        return pieces.some(piece => cut(piece, c, loop[k]));
    }));
}

/**
 * `loops` (see glyphOutline(), px in the frame of coverage `alpha`, `w` x `h`)
 * made taller by `rows`, every stroke keeping its width. `pens` are the
 * widths of the upright and of the flat strokes, px. The outlines come back
 * as fillOutlines() takes them.
 */
export function growOutline(loops, alpha, w, h, pens, rows) {
    const [upPen, pen] = pens;
    const work = loops.map(loop => loop.map(p => ({ ...p, data: [0, 0], conf: 0, d: [0, 0], fixed: false, flat: false })));
    const inside = (x, y) => {
        const xi = Math.floor(x), yi = Math.floor(y);
        return xi >= 0 && yi >= 0 && xi < w && yi < h && alpha[yi * w + xi] >= 128;
    };
    const coverage = (x, y) => {
        const fx = x - 0.5, fy = y - 0.5;
        const x0 = Math.floor(fx), y0 = Math.floor(fy), u = fx - x0, v = fy - y0;
        const at = (i, j) => i >= 0 && j >= 0 && i < w && j < h ? alpha[j * w + i] : 0;
        return (at(x0, y0) * (1 - u) + at(x0 + 1, y0) * u) * (1 - v) + (at(x0, y0 + 1) * (1 - u) + at(x0 + 1, y0 + 1) * u) * v;
    };
    const cap = 2.5 * pen;
    // How far the ink goes from (sx, sy) on the outline along (dx, dy), to where the coverage falls through
    // half; null past a stroke's width.
    const across = (sx, sy, dx, dy) => {
        let t = 0.3;
        while (t < cap && inside(sx + dx * (t + 0.25), sy + dy * (t + 0.25)))
            t += 0.25;
        if (t >= cap)
            return null;
        const a = coverage(sx + dx * t, sy + dy * t), b = coverage(sx + dx * (t + 0.5), sy + dy * (t + 0.5));
        return a > 127.5 && b < 127.5 ? t + 0.5 * (a - 127.5) / (a - b) : t;
    };
    const inward = (x, y, n) => inside(x + n[0] * 0.8, y + n[1] * 0.8) || !inside(x - n[0] * 0.8, y - n[1] * 0.8) ? n : [-n[0], -n[1]];
    // How a point of a stroke `t` wide, `n` into it, moves.
    const place = (x, y, n, t) => {
        const cx = x + n[0] * t / 2, cy = y + n[1] * t / 2;
        const k = rows.slope(cy);
        const l = Math.hypot(k * n[0], n[1]);
        return [cx - k * n[0] / l * t / 2 - x, rows.at(cy) - n[1] / l * t / 2 - y];
    };
    // How sure a width `t` across `n` is to be one stroke, not a join of several.
    const trust = (t, n) => {
        const nominal = upPen * n[0] * n[0] + pen * n[1] * n[1];
        return Math.exp(-(((t - nominal) / (0.35 * nominal)) ** 2));
    };
    const isFlat = (a, p) => p.line && Math.abs(p.y - a.y) < 0.035 * Math.abs(p.x - a.x);
    for (const loop of work) {
        const n = loop.length;
        loop.forEach((p, i) => {
            const a = loop[(i - 1 + n) % n], b = loop[(i + 1) % n];
            const e1 = [p.x - a.x, p.y - a.y], e2 = [b.x - p.x, b.y - p.y];
            const l1 = Math.hypot(...e1) || 1, l2 = Math.hypot(...e2) || 1;
            let normal = [-(e1[1] / l1 + e2[1] / l2), e1[0] / l1 + e2[0] / l2];
            const nl = Math.hypot(...normal);
            normal = nl < 1e-6 ? [-e1[1] / l1, e1[0] / l1] : [normal[0] / nl, normal[1] / nl];
            let best = null;
            // A corner follows the surer of its two strokes, each measured from a little along its side.
            const sides = p.corner
                ? [[-1, l1, e1], [1, l2, e2]].map(([sign, l, e]) => {
                    const v = e, len = l, off = Math.min(1.5, len / 2) * sign;
                    return [p.x + v[0] / len * off, p.y + v[1] / len * off, [-v[1] / len, v[0] / len]];
                })
                : [[p.x, p.y, normal]];
            for (const [sx, sy, raw] of sides) {
                const dir = inward(sx, sy, raw);
                const t = across(sx, sy, dir[0], dir[1]);
                if (t === null)
                    continue;
                const conf = trust(t, dir);
                if (!best || conf > best.conf)
                    best = { t, n: dir, conf };
            }
            // With no stroke to follow, the point moves with its own height.
            p.data = best ? place(p.x, p.y, best.n, best.t) : [0, rows.at(p.y) - p.y];
            p.conf = best?.conf ?? 0;
        });
    }
    // A straight piece is placed by its stroke as measured along its middle (near its ends it runs into a
    // join), so both edges of a bar or a diagonal move alike.
    for (const loop of work) {
        const n = loop.length;
        const best = new Map();
        loop.forEach((p, i) => {
            const a = loop[(i - 1 + n) % n];
            const len = Math.hypot(p.x - a.x, p.y - a.y);
            if (!p.line || len < SHORT * pen)
                return;
            const dir = inward((a.x + p.x) / 2, (a.y + p.y) / 2, [-(p.y - a.y) / len, (p.x - a.x) / len]);
            const widths = [];
            for (let f = 0.15; f < 0.86; f += 0.05) {
                const t = across(a.x + (p.x - a.x) * f, a.y + (p.y - a.y) * f, dir[0], dir[1]);
                if (t !== null)
                    widths.push(t);
            }
            if (widths.length < 5)
                return;
            const t = widths.sort((u, v) => u - v)[widths.length >> 1];
            const conf = trust(t, dir);
            if (conf < 0.5)
                return;
            p.move = q => place(q.x, q.y, dir, t);
            p.width = t;
            for (const q of [a, p]) {
                if (!best.has(q) || best.get(q).conf < conf)
                    best.set(q, { conf, d: p.move(q) });
            }
        });
        for (const [q, { conf, d }] of best) {
            if (q.corner)
                continue;
            q.data = d;
            q.conf = conf;
        }
    }
    // A flat piece stays flat. With no flat stroke under or over it (the end of an upright one) it is taken
    // as a pen wide, so that the ends of stems line up with the bars.
    for (const loop of work) {
        const n = loop.length;
        loop.forEach((p, i) => {
            const a = loop[(i - 1 + n) % n];
            if (!isFlat(a, p))
                return;
            const down = [0, inside((a.x + p.x) / 2, p.y + 0.8) ? 1 : -1];
            const width = p.width ?? pen;
            const dy = place(p.x, p.y, down, width)[1];
            for (const q of [a, p]) {
                q.data = [q.corner ? 0 : q.data[0], dy];
                q.conf = 1;
                q.flat = true;
            }
            p.move ??= q => place(q.x, q.y, down, width);
        });
    }
    // Sure corners and flat pieces hold their place. A run of short straight pieces (the rounding of a
    // stroke's end, a flat spot on a join) moves as one with the flat piece it ends, or else with its surest
    // end that holds.
    for (const loop of work) {
        const n = loop.length;
        for (const p of loop) {
            // A corner in a join of several strokes (the waist of an 8) has no one stroke to follow; it moves
            // with its own height, as the whole glyph would when drawn taller.
            if (p.corner && !p.flat && p.conf <= 0.5) {
                p.data = [0, rows.at(p.y) - p.y];
                p.conf = 1;
            }
            p.fixed = p.flat || p.corner;
        }
        const isShort = (i) => {
            const p = loop[i], a = loop[(i - 1 + n) % n];
            return p.line && Math.hypot(p.x - a.x, p.y - a.y) < SHORT * pen;
        };
        const tied = new Set(loop.filter(p => p.flat));
        for (let changed = true; changed;) {
            changed = false;
            loop.forEach((p, i) => {
                const a = loop[(i - 1 + n) % n];
                if (!isShort(i) || tied.has(p) === tied.has(a))
                    return;
                const [from, to] = tied.has(p) ? [p, a] : [a, p];
                to.data = [...from.data];
                to.conf = 1;
                to.fixed = true;
                tied.add(to);
                changed = true;
            });
        }
        loop.forEach((p, i) => {
            const a = loop[(i - 1 + n) % n];
            if (!isShort(i) || tied.has(p) || tied.has(a) || !(p.fixed || a.fixed))
                return;
            const f = !a.fixed || p.fixed && p.conf > a.conf ? p : a;
            for (const q of [p, a]) {
                q.data = [...f.data];
                q.conf = f.conf;
                q.fixed = true;
            }
        });
    }
    // Between the points that hold, each run of the outline is smoothed: a point is pulled to its own measure
    // as far as that is trusted, and to its neighbours by how close they are.
    for (const loop of work) {
        const n = loop.length;
        const weight = (i) => {
            const p = loop[i], a = loop[(i - 1 + n) % n];
            const dist = Math.max(Math.hypot(p.x - a.x, p.y - a.y), 0.5);
            return p.line && dist < SHORT * pen ? 1e4 : (SMOOTH * pen) ** 2 / dist;
        };
        for (const p of loop)
            p.d = [...p.data];
        const runs = [];
        const first = loop.findIndex(p => p.fixed);
        if (first < 0) {
            runs.push({ idx: loop.map((_, i) => i), start: -1, end: -1 });
        }
        else {
            let start = first;
            do {
                let end = (start + 1) % n;
                while (end !== first && !loop[end].fixed)
                    end = (end + 1) % n;
                const m = (end - start - 1 + n) % n;
                if (m > 0)
                    runs.push({ idx: Array.from({ length: m }, (_, j) => (start + 1 + j) % n), start, end });
                start = end;
            } while (start !== first);
        }
        for (const { idx, start, end } of runs) {
            const m = idx.length;
            const lower = new Float64Array(m), diag = new Float64Array(m), upper = new Float64Array(m);
            const rx = new Float64Array(m), ry = new Float64Array(m);
            idx.forEach((i, j) => {
                const p = loop[i], c = Math.max(p.conf, 0.02);
                lower[j] = -weight(i);
                upper[j] = -weight((i + 1) % n);
                diag[j] = c - lower[j] - upper[j];
                rx[j] = c * p.data[0];
                ry[j] = c * p.data[1];
            });
            let dx, dy;
            if (start < 0) {
                dx = solveCyclic(lower, diag, upper, rx);
                dy = solveCyclic(lower, diag, upper, ry);
            }
            else {
                rx[0] -= lower[0] * loop[start].d[0];
                ry[0] -= lower[0] * loop[start].d[1];
                rx[m - 1] -= upper[m - 1] * loop[end].d[0];
                ry[m - 1] -= upper[m - 1] * loop[end].d[1];
                dx = solveTridiagonal(lower, diag, upper, rx);
                dy = solveTridiagonal(lower, diag, upper, ry);
            }
            idx.forEach((i, j) => {
                loop[i].d = [dx[j], dy[j]];
            });
        }
    }
    const result = work.map(loop => loop.map(p => [p.x + p.d[0], p.y + p.d[1]]));
    // Where two pieces meet at a corner, perhaps through a few short straight ones (a flat spot, a rounding),
    // the short ones keep their shape and the corner goes where the two moved pieces meet: a straight piece
    // as its stroke moves it, a curve along its moved tangent.
    work.forEach((loop, li) => {
        const n = loop.length;
        const at = (i) => (i % n + n) % n;
        const len = (i) => Math.hypot(loop[at(i)].x - loop[at(i - 1)].x, loop[at(i)].y - loop[at(i - 1)].y);
        const isShort = (i) => loop[at(i)].line && len(i) < SHORT * pen;
        const side = (i, dir) => {
            const piece = dir < 0 ? at(i) : at(i + 1);
            if (loop[piece].line && len(piece) >= SHORT * pen) {
                const move = loop[piece].move ?? ((q) => q.d);
                const q0 = loop[at(piece - 1)], q1 = loop[piece];
                const m0 = move(q0), m1 = move(q1);
                return [[q0.x + m0[0], q0.y + m0[1]], [q1.x + m1[0] - q0.x - m0[0], q1.y + m1[1] - q0.y - m0[1]]];
            }
            if (loop[piece].line)
                return null;
            let j = i, run = 0;
            while (run < 0.3 * pen && Math.abs(j - i) < n / 4) {
                const next = j + dir;
                if (dir < 0 ? loop[at(j)].line : loop[at(next)].line)
                    break;
                run += len(dir < 0 ? j : next);
                j = next;
            }
            if (run < 0.1 * pen)
                return null;
            const r0 = result[li][at(dir < 0 ? j : i)], r1 = result[li][at(dir < 0 ? i : j)];
            return [r0, [r1[0] - r0[0], r1[1] - r0[1]]];
        };
        for (let i = 0; i < n; i++) {
            if (isShort(i) || !(loop[i].corner || isShort(i + 1)))
                continue;
            let j = i + 1, run = 0, corner = loop[i].corner;
            while (isShort(j) && run < SHORT * pen && at(j) !== i) {
                run += len(j);
                corner ||= loop[at(j)].corner;
                j++;
            }
            if (run >= SHORT * pen || !corner)
                continue;
            const last = j - 1;
            const s1 = side(i, -1), s2 = side(last, 1);
            if (!s1 || !s2)
                continue;
            const [p, d1] = s1, [q0, d2] = s2;
            const e = loop[i], f = loop[at(last)];
            const q = [q0[0] - (f.x - e.x), q0[1] - (f.y - e.y)];
            const cross = d1[0] * d2[1] - d1[1] * d2[0];
            if (Math.abs(cross) < Math.sin(0.15) * Math.hypot(...d1) * Math.hypot(...d2))
                continue;
            const t = ((q[0] - p[0]) * d2[1] - (q[1] - p[1]) * d2[0]) / cross;
            const corner0 = [p[0] + d1[0] * t, p[1] + d1[1] * t];
            if (Math.hypot(corner0[0] - result[li][i][0], corner0[1] - result[li][i][1]) > (loop[i].line ? 5 : 1) * pen)
                continue;
            const before = result[li].slice(i, last + 1);
            for (let k = i; k <= last; k++)
                result[li][at(k)] = [corner0[0] + loop[at(k)].x - e.x, corner0[1] + loop[at(k)].y - e.y];
            // Not where the moved pieces would cut through another part of the glyph.
            if (crossesOther(result, li, at(i - 1), at(last + 1))) {
                for (let k = i; k <= last; k++)
                    result[li][at(k)] = before[k - i];
            }
        }
    });
    return result.map(loop => loop.flat());
}
