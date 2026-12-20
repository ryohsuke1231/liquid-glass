// Px between the points a curve is drawn with.
const STEP = 1;
// A turn this sharp (radians) at a point of the outline is a corner.
const CORNER = 0.21;
// A curve this short, as a part of the em, is a rounding on a corner.
const ROUNDING = 0.035;
// Straight pieces shorter than this many pens are a flat spot on a join.
const SHORT = 0.6;
// Short pieces in a row that round off one corner reach this many pens at most.
const RUN = 1.5;
// How far (pens) the smoothing along a curve reaches.
const SMOOTH = 0.25;
// How far along a curve it comes round to a join that holds (see growOutline()), in pens.
const BLEND = 1.2;
// How many strokes wide a ball on a curve is taken at most (see growOutline()).
const JOIN = 1.3;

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
function crossesOther(loops, li, from, to, ignore) {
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
            if ((inside(j) && inside(k)) || ignore?.has(k))
                return false;
        }
        return pieces.some(piece => cut(piece, c, loop[k]));
    }));
}

// The pieces of `loops` sorted into square cells `cell` px wide, for how far a point is from the outline: the
// distance to the nearest piece (or `limit` if none is nearer) and that piece, by the node it ends at.
function edgeGrid(loops, w, h, cell) {
    const cols = Math.ceil(w / cell) + 1, rowsN = Math.ceil(h / cell) + 1;
    const cells = Array.from({ length: cols * rowsN }, () => []);
    const pieces = [];
    const ends = [];
    const clampCol = (v) => Math.min(Math.max(Math.floor(v / cell), 0), cols - 1);
    const clampRow = (v) => Math.min(Math.max(Math.floor(v / cell), 0), rowsN - 1);
    for (const loop of loops) {
        loop.forEach((b, i) => {
            const a = loop[(i - 1 + loop.length) % loop.length];
            const k = pieces.length / 4;
            pieces.push(a.x, a.y, b.x, b.y);
            ends.push(b);
            for (let cy = clampRow(Math.min(a.y, b.y)); cy <= clampRow(Math.max(a.y, b.y)); cy++) {
                for (let cx = clampCol(Math.min(a.x, b.x)); cx <= clampCol(Math.max(a.x, b.x)); cx++)
                    cells[cy * cols + cx].push(k);
            }
        });
    }
    const seen = new Int32Array(pieces.length / 4);
    let stamp = 0;
    return (x, y, limit) => {
        stamp++;
        let best2 = limit * limit, piece = null;
        for (let cy = clampRow(y - limit); cy <= clampRow(y + limit); cy++) {
            for (let cx = clampCol(x - limit); cx <= clampCol(x + limit); cx++) {
                for (const k of cells[cy * cols + cx]) {
                    if (seen[k] === stamp)
                        continue;
                    seen[k] = stamp;
                    const ax = pieces[4 * k], ay = pieces[4 * k + 1], dx = pieces[4 * k + 2] - ax, dy = pieces[4 * k + 3] - ay;
                    const t = Math.min(Math.max(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1), 0), 1);
                    const ex = ax + dx * t - x, ey = ay + dy * t - y;
                    if (ex * ex + ey * ey < best2)
                        [best2, piece] = [ex * ex + ey * ey, ends[k]];
                }
            }
        }
        return { dist: Math.sqrt(best2), piece };
    };
}

/**
 * `loops` (see glyphOutline(), px in the frame of coverage `alpha`, `w` x `h`)
 * made taller by `rows`, every stroke keeping its width. `pens` are the
 * widths of the upright and of the flat strokes, px. The outlines come back
 * as fillOutlines() takes them.
 */
export function growOutline(loops, alpha, w, h, pens, rows) {
    const [upPen, pen] = pens;
    const work = loops.map(loop => loop.map(p => ({
        ...p, data: [0, 0], conf: 0, d: [0, 0], fixed: false, flat: false, short: false,
    })));
    const inside = (x, y) => {
        const xi = Math.floor(x), yi = Math.floor(y);
        return xi >= 0 && yi >= 0 && xi < w && yi < h && alpha[yi * w + xi] >= 128;
    };
    const distance = edgeGrid(work, w, h, 6);
    // The node each piece starts from; a piece is named by the node it ends at.
    const start = new Map();
    for (const loop of work)
        loop.forEach((p, i) => start.set(p, loop[(i - 1 + loop.length) % loop.length]));
    // The radius of the largest ball in the ink that touches (x, y) from along `n`: its middle is the middle of
    // the stroke there, or of the join.
    const reach = 2 * Math.max(upPen, pen), slack = 0.1;
    const ball = (x, y, n) => {
        const fits = (r) => {
            const cx = x + n[0] * r, cy = y + n[1] * r;
            return inside(cx, cy) && distance(cx, cy, r).dist >= r - slack;
        };
        let r = 0;
        while (r < reach && fits(r + 0.5))
            r += 0.5;
        let hi = r + 0.5;
        for (let i = 0; i < 10; i++) {
            const m = (r + hi) / 2;
            if (fits(m))
                r = m;
            else
                hi = m;
        }
        return Math.max(r - slack / 2, 0);
    };
    // How far the ink reaches from (x, y) along `n`.
    const across = (x, y, n) => {
        let d = 0;
        while (d < reach && inside(x + n[0] * (d + 0.5), y + n[1] * (d + 0.5)))
            d += 0.5;
        let hi = d + 0.5;
        for (let i = 0; i < 8; i++) {
            const m = (d + hi) / 2;
            if (inside(x + n[0] * m, y + n[1] * m))
                d = m;
            else
                hi = m;
        }
        return d;
    };
    const inward = (x, y, n) => inside(x + n[0] * 0.8, y + n[1] * 0.8) || !inside(x - n[0] * 0.8, y - n[1] * 0.8) ? n : [-n[0], -n[1]];
    // How a point of a stroke `t` wide, `n` into it, moves.
    const place = (x, y, n, t) => {
        const cx = x + n[0] * t / 2, cy = y + n[1] * t / 2;
        const k = rows.slope(cy);
        const l = Math.hypot(k * n[0], n[1]);
        return [cx - k * n[0] / l * t / 2 - x, rows.at(cy) - n[1] / l * t / 2 - y];
    };
    // The move of `from` given to `to`: where the rows stretch, a point lower down moves further down by as much more.
    const lift = (d, from, to) => [d[0], d[1] + rows.at(to.y) - to.y - rows.at(from.y) + from.y];
    const nominal = (n) => upPen * n[0] * n[0] + pen * n[1] * n[1];
    // How sure a width `t` across `n` is to be one stroke, not a join of several.
    const trust = (t, n) => Math.exp(-(((t - nominal(n)) / (0.35 * nominal(n))) ** 2));
    // A ball cut short by the end of its stroke.
    const cutShort = (t, n) => t < 0.7 * nominal(n);
    // The radius of the bend of the outline of `loop` at `i` where it turns away from the ink, which lies along
    // `n` (Infinity where it turns towards it or runs straight).
    const bendAway = (loop, i, n) => {
        const m = loop.length, p = loop[i];
        let a = i, b = i, run = 0, pa = p, pb = p;
        while (run < 0.3 * pen && b - a < m / 2) {
            const la = loop[((a % m) + m) % m], rb = loop[(b + 1) % m];
            if (la.line || rb.line)
                break;
            pa = loop[((a - 1) % m + m) % m];
            pb = rb;
            a--;
            b++;
            run = Math.hypot(pa.x - p.x, pa.y - p.y);
        }
        const sag = ((pa.x + pb.x) / 2 - p.x) * n[0] + ((pa.y + pb.y) / 2 - p.y) * n[1];
        if (sag > -0.05)
            return Infinity;
        const chord = Math.hypot(pb.x - pa.x, pb.y - pa.y) / 2;
        return (chord * chord + sag * sag) / (2 * -sag);
    };
    // How a point on a curve moves with a stroke `t` wide along `dir`, its ball `r` in radius.
    const curveMove = (loop, i, dir, t, r) => {
        const p = loop[i], d = place(p.x, p.y, dir, t);
        // On the inside of a bend tighter than the stroke grows steep over (the end of a narrow counter), the
        // edge kept a stroke's width off the moved middle would draw the counter to a point; it moves across
        // only as far as the bend leaves room for.
        const bend = bendAway(loop, i, dir), k = rows.slope(p.y + dir[1] * r);
        if (bend < Infinity && k > 1)
            d[0] *= Math.min(bend / ((k - 1) * r), 1);
        return d;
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
            const dir = inward(p.x, p.y, normal);
            const r = ball(p.x, p.y, dir);
            if (!p.corner || r > 0.25 * pen) {
                // A point on a curve, or a corner turned into the ink (the inside of a join, the waist of an 8):
                // the ball's middle moves with the taller rows.
                // A ball much wider than a stroke is a join (the middle of a 3): what it holds past a stroke's width
                // grows with the rows, or the counter under it would be drawn up into a spike.
                const t = p.corner ? 2 * r : Math.min(2 * r, JOIN * nominal(dir));
                p.data = p.corner ? place(p.x, p.y, dir, t) : curveMove(loop, i, dir, t, r);
                // The ball stopped by the straight cut across the end of a stroke is not the stroke's: the point
                // follows its neighbours that have the whole stroke. A piece much shorter than a stroke (the step in
                // the waist of an 8) cuts nothing off.
                const stop = distance(p.x + dir[0] * (r + slack), p.y + dir[1] * (r + slack), r + 2 * slack).piece;
                const prev = stop && start.get(stop);
                const stopLen = stop && prev ? Math.hypot(stop.x - prev.x, stop.y - prev.y) : 0;
                const capped = !p.corner && !!stop && !!prev && stop.line && stop !== p && loop[(i + 1) % n] !== stop &&
                    stopLen > 0.25 * pen && Math.abs((stop.x - prev.x) * dir[0] + (stop.y - prev.y) * dir[1]) > 0.8 * stopLen;
                p.short = capped || !p.corner && cutShort(2 * r, dir);
                const touch = [stop, prev].find(q => q?.corner && Math.hypot(q.x - p.x - dir[0] * r, q.y - p.y - dir[1] * r) < r + 1);
                if (!p.corner && touch)
                    p.neck = touch;
                if (!p.corner) {
                    p.inward = dir;
                    p.stroke = t;
                }
                p.conf = p.short ? 0.05 : 1;
                return;
            }
            // A corner that points out of the ink follows the surer of its two strokes, each measured from a
            // little along its side.
            let best = null;
            for (const [sign, len, e] of [[-1, l1, e1], [1, l2, e2]]) {
                const off = Math.min(1.5, len / 2) * sign;
                const sx = p.x + e[0] / len * off, sy = p.y + e[1] / len * off;
                const side = inward(sx, sy, [-e[1] / len, e[0] / len]);
                const t = 2 * ball(sx, sy, side);
                const conf = trust(t, side);
                if (!best || conf > best.conf)
                    best = { t, n: side, conf };
            }
            p.data = best ? place(p.x, p.y, best.n, best.t) : [0, rows.at(p.y) - p.y];
            p.conf = best?.conf ?? 0;
            p.short = !best || cutShort(best.t, best.n);
        });
    }
    // A straight piece is placed by its stroke as measured along its middle (near its ends it runs into a
    // join), so both edges of a bar or a diagonal move alike.
    for (const loop of work) {
        const n = loop.length;
        loop.forEach((p, i) => {
            const a = loop[(i - 1 + n) % n];
            const len = Math.hypot(p.x - a.x, p.y - a.y);
            if (!p.line || len < SHORT * pen)
                return;
            const dir = inward((a.x + p.x) / 2, (a.y + p.y) / 2, [-(p.y - a.y) / len, (p.x - a.x) / len]);
            // Measured near the middle: near the ends a ball is cut short by the corners of the piece.
            const widths = [];
            for (let f = 0.4; f < 0.62; f += 0.05)
                widths.push(2 * ball(a.x + (p.x - a.x) * f, a.y + (p.y - a.y) * f, dir));
            let t = widths.sort((u, v) => u - v)[widths.length >> 1];
            // A short flat piece keeps its measured width for the flat pass and the cut across its end. A ball held in
            // by the piece's own ends (the end of a bar sticking out past a stem) is narrower than the bar, which is
            // as thick as the ink reaches across.
            if (isFlat(a, p) && len <= 1.3 * pen) {
                if (t > 0.8 * len) {
                    const reachAcross = across((a.x + p.x) / 2, (a.y + p.y) / 2, dir);
                    if (reachAcross > t && reachAcross < 1.6 * nominal(dir))
                        t = reachAcross;
                }
                p.width = t;
                p.across = dir;
            }
            // Ink past the far side of the ball from a piece about as long as the ball is wide: the piece is the cut
            // across the end of a stroke that runs along `dir`, not one edge of a stroke across it.
            const mx = (a.x + p.x) / 2, my = (a.y + p.y) / 2;
            if (cutShort(t, dir))
                return;
            const next = loop[(i + 1) % n];
            const cap = len < 1.2 * t && inside(mx + dir[0] * (t + 1.5), my + dir[1] * (t + 1.5));
            const prev = loop[(i - 2 + n) % n];
            const slant = (u, v) => Math.hypot(v.x - u.x, v.y - u.y) >= 0.5 * pen &&
                Math.abs(v.x - u.x) > 0.5 * Math.abs(v.y - u.y);
            // The upright cut between two slanted sides is the tip of a flag, which has no end to cut.
            const wedgeCut = Math.abs(p.y - a.y) > 2 * Math.abs(p.x - a.x) && slant(prev, a) && slant(p, next);
            if (cap) {
                // Ink beyond an end along the piece means it is a side of a stroke whose ball was pinched by a
                // nearby end, not the cut across the end of the stroke.
                const ex = (p.x - a.x) / len, ey = (p.y - a.y) / len, step = Math.max(1.5, 0.04 * pen);
                // A side between two short pieces (a corner chamfer) has ink turning away beyond its ends, so it
                // is a side of a stroke, not the cut across an end.
                const sideLen = (k) => {
                    const u = loop[(k + n) % n], v = loop[(k - 1 + n) % n];
                    return u.line ? Math.hypot(u.x - v.x, u.y - v.y) : Infinity;
                };
                const chamfered = sideLen(i - 1) < SHORT * pen || sideLen(i + 1) < SHORT * pen;
                if (!wedgeCut && !chamfered && !inside(a.x - ex * step, a.y - ey * step) && !inside(p.x + ex * step, p.y + ey * step))
                    return;
            }
            // A ball stopped by the piece next to an end of this one is cut short by the end, not by the far side
            // of the stroke: the stroke is as wide as the ink reaches across from the piece.
            const stop = distance(mx + dir[0] * (t + 0.3), my + dir[1] * (t + 0.3), t + 2).piece;
            if (cap || stop === a || stop === next) {
                const acrossWidths = [];
                for (let f = 0.4; f < 0.62; f += 0.05)
                    acrossWidths.push(across(a.x + (p.x - a.x) * f, a.y + (p.y - a.y) * f, dir));
                const at = acrossWidths.sort((u, v) => u - v)[acrossWidths.length >> 1];
                const exits = at < reach - 1 ? distance(mx + dir[0] * (at + 0.3), my + dir[1] * (at + 0.3), at + 2).piece : null;
                if (exits && exits !== a && exits !== next && at < 1.6 * nominal(dir) && at > 0.5 * nominal(dir))
                    t = at;
                else if (cap && !wedgeCut)
                    return;
            }
            p.move = q => place(q.x, q.y, dir, t);
            p.width = t;
            p.across = dir;
            for (const q of [a, p]) {
                if (q.corner)
                    continue;
                q.data = p.move(q);
                q.conf = 1;
                q.short = false;
            }
        });
    }
    // A flat piece stays flat. With no flat stroke under or over it (the end of an upright one) it is taken
    // as a pen wide, so that the ends of stems line up with the bars. A flat much shorter than a pen at the end of
    // a pointed stroke (the beak of a 3), with both its sides running back into the ink, is not the end of an
    // upright: it moves as its ends do, and a flat close beside it (the top of the notch under the beak) moves
    // with it, so the notch keeps its depth.
    for (const loop of work) {
        const n = loop.length;
        const flats = new Map();
        loop.forEach((p, i) => {
            const a = loop[(i - 1 + n) % n];
            if (!isFlat(a, p))
                return;
            const down = [0, inside((a.x + p.x) / 2, p.y + 0.8) ? 1 : -1];
            flats.set(i, place(p.x, p.y, down, p.width ?? pen)[1]);
        });
        const shift = new Map();
        for (const [i, dy] of flats) {
            const p = loop[i], a = loop[(i - 1 + n) % n];
            const down = inside((a.x + p.x) / 2, p.y + 0.8) ? 1 : -1;
            if (p.width !== undefined || Math.hypot(p.x - a.x, p.y - a.y) >= 0.25 * pen ||
                (loop[(i - 2 + n) % n].y - a.y) * down <= 0 || (loop[(i + 1) % n].y - p.y) * down <= 0)
                continue;
            const by = (a.data[1] + p.data[1]) / 2 - dy;
            shift.set(i, by);
            for (const step of [-1, 1]) {
                let run = 0;
                for (let j = step < 0 ? i - 1 : i; run < SHORT * pen && Math.abs(j - i) < n; j += step) {
                    const q = loop[(j + n) % n], r = loop[(j + step + n) % n];
                    run += Math.hypot(r.x - q.x, r.y - q.y);
                    const end = (step < 0 ? j : j + 1) + n;
                    if (flats.has(end % n) && !shift.has(end % n))
                        shift.set(end % n, by);
                }
            }
        }
        for (const [i, flatDy] of flats) {
            const p = loop[i], a = loop[(i - 1 + n) % n];
            const dy = flatDy + (shift.get(i) ?? 0);
            for (const q of [a, p]) {
                q.data = [q.corner ? 0 : q.data[0], dy];
                q.conf = 1;
                q.flat = true;
                q.short = false;
            }
            p.move ??= () => [0, dy];
        }
    }
    // The cut across the end of a stroke, where the straight piece was not measured as one edge of a stroke:
    // each end of the cut moves as the nearest moved straight piece beyond it does, so the cut stays with the
    // pieces it joins (a bar keeps its square end, a stroke its width). Those pieces are asked when the cut is
    // moved, as the strokes below still turn some of them.
    for (const loop of work) {
        const n = loop.length;
        const at = (i) => (i % n + n) % n;
        loop.forEach((p, i) => {
            if (!p.line || p.move)
                return;
            const a = loop[at(i - 1)];
            if (Math.hypot(p.x - a.x, p.y - a.y) < 0.2 * pen)
                return;
            const beyond = (from, dir) => {
                let j = from;
                for (let steps = 0; steps < n / 2; steps++, j += dir) {
                    const k = at(j), node = loop[k], prev = loop[at(k - 1)];
                    if (node.line && node.move)
                        return node;
                    if (!node.line || Math.hypot(node.x - prev.x, node.y - prev.y) >= SHORT * pen)
                        return null;
                }
                return null;
            };
            const m0 = beyond(i - 1, -1), m1 = beyond(i + 1, 1);
            if (!m0 || !m1)
                return;
            const ex = p.x - a.x, ey = p.y - a.y, l2 = ex * ex + ey * ey;
            // Past short pieces, the piece found carries the cut's end as it moves its own nearer end. A cut that
            // meets one of them directly and the other only past short pieces (the lower edge of a 3's beak) keeps
            // its slant and moves with the one it meets.
            const e1 = start.get(m1), near0 = m0 === a, near1 = e1 === p;
            p.move = q => {
                let d0 = m0.move(m0), d1 = m1.move(e1);
                if (near0 !== near1)
                    d0 = d1 = near0 ? d0 : d1;
                const q0 = [a.x + d0[0], a.y + d0[1]], q1 = [p.x + d1[0], p.y + d1[1]];
                const f = ((q.x - a.x) * ex + (q.y - a.y) * ey) / l2;
                return [q0[0] + (q1[0] - q0[0]) * f - q.x, q0[1] + (q1[1] - q0[1]) * f - q.y];
            };
        });
    }
    // Where a straight stroke comes into a bar, the inside corner of the join stays on the bar where it was, so
    // the join keeps its shape instead of the stroke running on along its new slope (into a sliver at the end of
    // the bar). The stroke turns about its other end to meet it, both its edges alike.
    const strokes = [];
    const pieces = work.flatMap(loop => loop.filter(p => p.move && p.across && !isFlat(start.get(p), p)));
    const axis = (p) => {
        const a = start.get(p), t = p.width, n = p.across;
        const len = Math.hypot(p.x - a.x, p.y - a.y);
        return [[(a.x + p.x) / 2 + n[0] * t / 2, (a.y + p.y) / 2 + n[1] * t / 2], [(p.x - a.x) / len, (p.y - a.y) / len], len];
    };
    const paired = new Set();
    for (const p of pieces) {
        if (paired.has(p))
            continue;
        const [c, u, len] = axis(p);
        let best = null, bestOff = Infinity;
        for (const q of pieces) {
            if (q === p || paired.has(q) || Math.abs(q.width - p.width) > 0.25 * p.width)
                continue;
            const [cq, uq, lq] = axis(q);
            const off = Math.abs((cq[0] - c[0]) * u[1] - (cq[1] - c[1]) * u[0]);
            const along = (cq[0] - c[0]) * u[0] + (cq[1] - c[1]) * u[1];
            if (Math.abs(u[0] * uq[1] - u[1] * uq[0]) > 0.15 || off > 0.2 * p.width || Math.abs(along) > (len + lq) / 2)
                continue;
            if (off < bestOff)
                [best, bestOff] = [q, off];
        }
        const group = best ? [p, best] : [p];
        group.forEach(q => paired.add(q));
        strokes.push({ pieces: group, ends: [] });
    }
    const inkAround = (x, y) => {
        let ink = 0;
        for (let k = 0; k < 16; k++)
            ink += inside(x + 2 * Math.cos(k * Math.PI / 8), y + 2 * Math.sin(k * Math.PI / 8)) ? 1 : 0;
        return ink / 16;
    };
    // The flat piece a corner of `loop` leads to going `dir`, past short pieces, and whether also past the cut
    // across the end of the bar it is.
    const flatBeyond = (loop, i, dir) => {
        const n = loop.length;
        let cut = false;
        for (let j = i, run = 0; run < SHORT * pen; j += dir) {
            const piece = loop[((dir < 0 ? j : j + 1) % n + n) % n], prev = start.get(piece);
            if (piece.flat && piece.line && Math.abs(piece.y - prev.y) < 1e-6)
                return { flat: piece, cut };
            const len = Math.hypot(piece.x - prev.x, piece.y - prev.y);
            // The cut across a bar's end turns out of the ink onto the bar; a side that turns into it there (the
            // inside of a stem under a bar) runs on past the bar.
            const far = dir < 0 ? prev : piece;
            if (!cut && piece.line && piece.corner && prev.corner && len < 2 * pen && inkAround(far.x, far.y) < 0.5) {
                cut = true;
                continue;
            }
            if (!piece.line || len >= SHORT * pen)
                return null;
            run += len;
        }
        return null;
    };
    for (const stroke of strokes) {
        const pair = stroke.pieces.length === 2;
        let c0, u;
        if (pair) {
            const [ca, ua] = axis(stroke.pieces[0]), [cb, ub] = axis(stroke.pieces[1]);
            const sgn = ua[0] * ub[0] + ua[1] * ub[1] < 0 ? -1 : 1;
            const vx = ua[0] + sgn * ub[0], vy = ua[1] + sgn * ub[1], vl = Math.hypot(vx, vy) || 1;
            u = [vx / vl, vy / vl];
            // The pair shares one middle line, the mean of the two edges' middle lines, so edges that lean
            // slightly towards each other still move along it without closing the gap between them.
            const proj = (cb[0] - ca[0]) * u[0] + (cb[1] - ca[1]) * u[1];
            c0 = [(ca[0] + cb[0] - proj * u[0]) / 2, (ca[1] + cb[1] - proj * u[1]) / 2];
        }
        else {
            [c0, u] = axis(stroke.pieces[0]);
        }
        const nAxi = [-u[1], u[0]];
        const along = (c) => (c[0] - c0[0]) * u[0] + (c[1] - c0[1]) * u[1];
        // The ends of the stroke along its middle line, and the corners at them.
        let lo = Infinity, hi = -Infinity;
        const ends = [];
        for (const piece of stroke.pieces) {
            const loop = work.find(l => l.includes(piece));
            const i = loop.indexOf(piece), n = loop.length;
            const t = piece.width, nrm = piece.across;
            for (const [e, dir] of [[loop[(i - 1 + n) % n], -1], [piece, 1]]) {
                const s = along([e.x + nrm[0] * t / 2, e.y + nrm[1] * t / 2]);
                lo = Math.min(lo, s);
                hi = Math.max(hi, s);
                if (e.corner)
                    ends.push({ piece, e, dir, s });
            }
        }
        // A slanted pair runs straight between its two ends where the rows take them, so both edges stay parallel
        // and the stroke straight where the rows tighten or stretch along it.
        const slant = pair && Math.abs(u[0]) > 0.2;
        const endA = [c0[0] + u[0] * lo, c0[1] + u[1] * lo], endB = [c0[0] + u[0] * hi, c0[1] + u[1] * hi];
        const mA = [endA[0], rows.at(endA[1])], mB = [endB[0], rows.at(endB[1])];
        const moved = (c) => {
            if (!slant)
                return [c[0], rows.at(c[1])];
            const f = (along(c) - lo) / (hi - lo || 1);
            return [mA[0] + (mB[0] - mA[0]) * f, mA[1] + (mB[1] - mA[1]) * f];
        };
        // The moved middle line's direction, per unit along the original one.
        const k0 = rows.slope(c0[1]);
        const base = slant ? [(mB[0] - mA[0]) / (hi - lo || 1), (mB[1] - mA[1]) / (hi - lo || 1)] : [u[0], u[1] * k0];
        // How an edge moves with the middle line turned by `slope` and shifted by `corr` along it.
        const edgeMove = (piece, slope, corr) => {
            const t = piece.width, nrm = piece.across;
            const du = [base[0] + slope[0], base[1] + slope[1]], dl = Math.hypot(...du);
            // The moved normal: across the moved middle line, on the side the piece's own normal is.
            let n2 = [-du[1] / dl, du[0] / dl];
            if (!pair && n2[0] * nrm[0] + n2[1] * nrm[1] < 0)
                n2 = [-n2[0], -n2[1]];
            const side = pair && n2[0] * nrm[0] + n2[1] * nrm[1] < 0 ? -1 : 1;
            return (q) => {
                let c, o;
                if (pair) {
                    // Each edge keeps its own distance from the shared middle line: two edges measured as strokes of
                    // different widths would otherwise both be moved to half of their own width from it.
                    const off = (q.x - c0[0]) * nAxi[0] + (q.y - c0[1]) * nAxi[1];
                    c = [q.x - off * nAxi[0], q.y - off * nAxi[1]];
                    o = side * Math.abs(off);
                }
                else {
                    c = [q.x + nrm[0] * t / 2, q.y + nrm[1] * t / 2];
                    o = t / 2;
                }
                const m = moved(c), d = corr(along(c));
                return [m[0] + d[0] - n2[0] * o - q.x, m[1] + d[1] - n2[1] * o - q.y];
            };
        };
        const anchors = [];
        const held = [];
        for (const { piece, e, dir, s } of ends) {
            // An inside corner on the bar itself, or the corner at the far end of the cut across the bar's end.
            const loop = work.find(l => l.includes(e));
            const at = loop.indexOf(e);
            const found = flatBeyond(loop, at, dir < 0 ? -1 : 1) ?? flatBeyond(loop, at, dir < 0 ? 1 : -1);
            if (!found || !found.cut && inkAround(e.x, e.y) < 0.55)
                continue;
            const def = edgeMove(piece, [0, 0], () => [0, 0])(e);
            // The stroke's middle has to move by as much again as the corner falls short of the bar.
            anchors.push([s, [-def[0], found.flat.data[1] - def[1]]]);
            held.push({ e, s, dy: found.flat.data[1], cut: found.cut });
        }
        if (slant && Math.abs(u[1]) > 0.5) {
            // A steep slanted pair is cut flat across at its ends (by bars, or flat at the baseline): it is moved
            // by height, its ends staying flat, and narrows across as it steepens so that it keeps its width. An end
            // that is held by a bar's end stays on the corner at the end of the cut, the other edge moving over.
            const sx = u[0] / u[1];
            const midX = (y) => c0[0] + (y - c0[1]) * sx;
            const pts = stroke.pieces.flatMap(pc => [start.get(pc), pc]);
            const endOf = (q) => {
                const s = along([q.x, q.y]);
                return Math.abs(s - lo) < Math.abs(s - hi) ? 0 : 1;
            };
            const y0 = [], y1 = [], pin = [null, null];
            for (const k of [0, 1]) {
                const at = pts.filter(q => endOf(q) === k);
                y0[k] = at.reduce((a, q) => a + q.y, 0) / at.length;
                const mine = held.filter(h => endOf(h.e) === k), cut = mine.find(h => h.cut);
                y1[k] = mine.length ? y0[k] + mine.reduce((a, h) => a + h.dy, 0) / mine.length : rows.at(y0[k]);
                pin[k] = cut?.e ?? null;
                if (cut)
                    [y0[k], y1[k]] = [cut.e.y, cut.e.y + cut.dy];
            }
            const x1 = [midX(y0[0]), midX(y0[1])];
            let s1 = sx, wide = 1;
            for (let it = 0; it < 3; it++) {
                s1 = (x1[1] - x1[0]) / (y1[1] - y1[0] || 1);
                wide = Math.hypot(1, s1) / Math.hypot(1, sx);
                for (const k of [0, 1]) {
                    const e = pin[k];
                    if (e)
                        x1[k] = e.x - (e.x - midX(e.y)) * wide;
                }
            }
            const yMove = (q) => {
                const y = y1[0] + (q.y - y0[0]) * (y1[1] - y1[0]) / (y0[1] - y0[0] || 1);
                return [x1[0] + (y - y1[0]) * s1 + (q.x - midX(q.y)) * wide - q.x, y - q.y];
            };
            for (const piece of stroke.pieces) {
                piece.move = yMove;
                for (const q of [start.get(piece), piece]) {
                    if (!q.corner)
                        q.data = yMove(q);
                }
            }
            continue;
        }
        if (!anchors.length && !pair)
            continue;
        // Corrections at the anchored ends, nothing at an end that is not.
        const near = (end) => anchors.filter(([s]) => Math.abs(s - end) < Math.abs(s - (end === lo ? hi : lo)));
        const mean = (list) => list.length ?
            [list.reduce((a, [, v]) => a + v[0], 0) / list.length, list.reduce((a, [, v]) => a + v[1], 0) / list.length] : null;
        const atLo = mean(near(lo)) ?? [0, 0], atHi = mean(near(hi)) ?? [0, 0];
        const corr = (s) => {
            const f = (s - lo) / (hi - lo || 1);
            return [atLo[0] + (atHi[0] - atLo[0]) * f, atLo[1] + (atHi[1] - atLo[1]) * f];
        };
        const slope = [(atHi[0] - atLo[0]) / (hi - lo || 1), (atHi[1] - atLo[1]) / (hi - lo || 1)];
        for (const piece of stroke.pieces) {
            piece.move = edgeMove(piece, slope, corr);
            for (const q of [start.get(piece), piece]) {
                if (!q.corner)
                    q.data = piece.move(q);
            }
        }
    }
    // Near the end of a stroke the ball is cut short by the end, and its middle is not the stroke's: those
    // points take the stroke's width from the nearest point along the same side that has the whole stroke, so
    // the end keeps its shape on the moved stroke instead of opening out with the rows. Each keeps its own way
    // across the stroke, which turns along a curved end.
    for (const loop of work) {
        const n = loop.length;
        const at = (i) => (i % n + n) % n;
        const found = new Map();
        loop.forEach((p, i) => {
            if (!p.short || p.flat)
                return;
            let best = null, cut = null;
            for (const dir of [-1, 1]) {
                let dist = 0;
                for (let j = i; dist < 2.5 * pen && Math.abs(j - i) < n;) {
                    const next = j + dir;
                    const piece = loop[at(dir < 0 ? j : next)];
                    const q = loop[at(next)];
                    // A moved straight piece is as far as its nearer end.
                    if (piece.line && piece.move) {
                        if (!best || dist < best.dist)
                            best = { dist, d: piece.move(p) };
                        break;
                    }
                    dist += Math.hypot(q.x - loop[at(j)].x, q.y - loop[at(j)].y);
                    if (q.corner) {
                        if (q.flat && (!cut || dist < cut.dist))
                            cut = { dist, dy: q.data[1] };
                        break;
                    }
                    if (!q.short) {
                        const d = p.inward && q.stroke ? curveMove(loop, i, p.inward, q.stroke, q.stroke / 2) : lift(q.data, q, p);
                        if (!best || dist < best.dist)
                            best = { dist, d };
                        break;
                    }
                    j = next;
                }
            }
            // Between the whole stroke and the flat cut across its end, the height comes round from one to the other,
            // so the side meets the cut where the cut was put.
            if (best && cut) {
                const f = best.dist / (best.dist + cut.dist || 1);
                best.d = [best.d[0], best.d[1] + (cut.dy - best.d[1]) * f];
            }
            if (best)
                found.set(p, best.d);
        });
        for (const [p, d] of found) {
            p.data = [...d];
            p.conf = 1;
            p.short = false;
        }
        // A cut across the end moves with its two ends, or as one with the end of a moved straight side of the stroke
        // when its other end comes round into a curve; either way it keeps the slant the font gives the end.
        const sided = new Set(loop.filter(q => q.line && q.move));
        loop.forEach((p, i) => {
            const a = loop[at(i - 1)];
            if (!p.line || p.move || !p.corner || !a.corner || p.short || a.short)
                return;
            const ha = sided.has(loop[at(i - 1)]), hp = sided.has(loop[at(i + 1)]);
            const d = ha !== hp ? [...(ha ? a : p).data] : [(a.data[0] + p.data[0]) / 2, (a.data[1] + p.data[1]) / 2];
            p.move = () => d;
        });
    }
    // Where curves come into a corner from strokes that move apart (the slot at the waist of an 8), the corner and
    // the short pieces at it move as one with their middle, as the whole glyph would there; the curves come round
    // to it over a pen's length, so the join keeps its shape and its strokes keep theirs past it.
    for (const loop of work) {
        const n = loop.length;
        const at = (i) => (i % n + n) % n;
        const len = (i) => Math.hypot(loop[at(i)].x - loop[at(i - 1)].x, loop[at(i)].y - loop[at(i - 1)].y);
        const isShort = (i) => loop[at(i)].line && len(i) < SHORT * pen;
        const done = new Set();
        for (let i = 0; i < n; i++) {
            if (!loop[i].corner || loop[i].flat || done.has(i) || isShort(i))
                continue;
            let last = i;
            while (isShort(last + 1) && at(last + 1) !== i)
                last++;
            // The points of the curve beyond each end of the corner, as far as BLEND pens along it, and how far each is.
            const reachOf = (from, dir) => {
                const out = [];
                let dist = 0;
                for (let j = from + dir; dist < BLEND * pen && out.length < n / 4; j += dir) {
                    const piece = dir < 0 ? j + 1 : j;
                    if (loop[at(piece)].line || loop[at(j)].corner || loop[at(j)].flat)
                        break;
                    dist += len(piece);
                    out.push([at(j), dist]);
                }
                return out;
            };
            const sides = [reachOf(i, -1), reachOf(last, 1)];
            if (sides.some(r => !r.length || r[r.length - 1][1] < 0.5 * BLEND * pen))
                continue;
            const far = (r) => loop[r[Math.min(2, r.length - 1)][0]].data[1];
            if (Math.abs(far(sides[0]) - far(sides[1])) < 0.25 * pen)
                continue;
            const run = [];
            for (let j = i; j <= last; j++)
                run.push(at(j));
            const mid = run.reduce((sum, j) => sum + loop[j].y, 0) / run.length;
            const d = [0, rows.at(mid) - mid];
            for (const j of run) {
                loop[j].data = [...d];
                loop[j].conf = 1;
                loop[j].flat = true;
                done.add(j);
            }
            for (const side of sides) {
                for (const [j, dist] of side) {
                    const p = loop[j], f = Math.min(dist / (BLEND * pen), 1), ease = f * f * (3 - 2 * f);
                    p.data = [d[0] + (p.data[0] - d[0]) * ease, d[1] + (p.data[1] - d[1]) * ease];
                    p.conf = 1;
                }
            }
        }
    }
    // Sure corners and flat pieces hold their place. A run of short straight pieces (the rounding of a
    // stroke's end, a flat spot on a join) moves as one with the flat piece it ends, or else with its surest
    // end that holds.
    for (const loop of work) {
        const n = loop.length;
        for (const p of loop) {
            // A corner with no one stroke to follow moves with its own height, as the whole glyph would when
            // drawn taller.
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
                // A curve point at the join keeps its own place; only the straight run follows the flat piece.
                if (!to.line && !to.corner)
                    return;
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
            if (!a.line && !a.corner)
                return;
            const f = !a.fixed || p.fixed && p.conf > a.conf ? p : a;
            const d = f.data;
            for (const q of [p, a]) {
                q.data = lift(d, f, q);
                q.conf = f.conf;
                q.fixed = true;
            }
        });
    }
    for (const loop of work)
        for (const p of loop)
            p.d = [...p.data];
    let result = work.map(loop => loop.map(p => [p.x + p.d[0], p.y + p.d[1]]));
    // Where two pieces meet at a corner, perhaps through a few short straight ones (a flat spot, a rounding),
    // the short ones keep their shape and the corner goes where the two moved pieces meet: a straight piece
    // as its stroke moves it, a curve along its measured tangent. Corners are placed before the curves between
    // them are smoothed, so the curves come round to the corners where they end up.
    work.forEach((loop, li) => {
        const n = loop.length;
        const at = (i) => (i % n + n) % n;
        const len = (i) => Math.hypot(loop[at(i)].x - loop[at(i - 1)].x, loop[at(i)].y - loop[at(i - 1)].y);
        const isShort = (i) => loop[at(i)].line && len(i) < SHORT * pen && !isFlat(loop[at(i - 1)], loop[at(i)]);
        const side = (i, dir) => {
            const piece = dir < 0 ? at(i) : at(i + 1);
            if (loop[piece].line && (len(piece) >= SHORT * pen || isFlat(loop[at(piece - 1)], loop[piece]))) {
                const move = loop[piece].move ?? ((q) => q.d);
                const q0 = loop[at(piece - 1)], q1 = loop[piece];
                const m0 = move(q0), m1 = move(q1);
                return { p: [q0.x + m0[0], q0.y + m0[1]], d: [q1.x + m1[0] - q0.x - m0[0], q1.y + m1[1] - q0.y - m0[1]],
                    straight: true, dir, near: -1, far: -1, orig: [[q0.x, q0.y], [q1.x, q1.y]] };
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
            // Along the moved curve itself, not through the corner's own near guess, which can sit off it.
            const near = at(i + dir), far = at(j), end = far === near ? at(i) : far;
            const q0 = result[li][near], q1 = result[li][end];
            return { p: q0, d: [q1[0] - q0[0], q1[1] - q0[1]], straight: false, dir, near, far,
                orig: [[loop[near].x, loop[near].y], [loop[end].x, loop[end].y]] };
        };
        for (let i = 0; i < n; i++) {
            if (isShort(i) || !(loop[i].corner || isShort(i + 1)))
                continue;
            let j = i + 1, run = 0, corner = loop[i].corner;
            while (isShort(j) && run < RUN * pen && at(j) !== i) {
                run += len(j);
                corner ||= loop[at(j)].corner;
                j++;
            }
            if (run >= RUN * pen || !corner)
                continue;
            const last = j - 1;
            const s1 = side(i, -1), s2 = side(last, 1);
            if (!s1 || !s2)
                continue;
            const [p, d1] = [s1.p, s1.d], [q0, d2] = [s2.p, s2.d];
            const e = loop[i];
            const cross = d1[0] * d2[1] - d1[1] * d2[0];
            const l1 = Math.hypot(...d1), l2 = Math.hypot(...d2);
            const parallel = Math.abs(cross) < Math.sin(0.15) * l1 * l2;
            // Too near parallel to meet: the corner still stays on the straight piece beside it, if there is one.
            const keepOnPiece = () => {
                const straight = (k) => loop[at(k)].line && len(k) >= SHORT * pen;
                const [base, along, own] = straight(i) ? [p, d1, i] : straight(last + 1) ? [q0, d2, last] : [null, null, -1];
                if (!base || !along)
                    return false;
                const r = result[li][at(own)], l = along[0] ** 2 + along[1] ** 2;
                const f = ((r[0] - base[0]) * along[0] + (r[1] - base[1]) * along[1]) / l;
                const shift = [base[0] + along[0] * f - r[0], base[1] + along[1] * f - r[1]];
                for (let k = i; k <= last; k++) {
                    const node = loop[at(k)];
                    const moved = [node.x + node.d[0] + shift[0], node.y + node.d[1] + shift[1]];
                    result[li][at(k)] = moved;
                    node.d = [moved[0] - node.x, moved[1] - node.y];
                }
                return true;
            };
            let corner0 = null;
            // Where a straight piece meets a curve, the moved curve can start on the far side of the straight edge
            // (tucked into the other stroke) and come back across it. The corner is where it comes back, and the
            // tucked points fold onto the corner.
            let fold = [];
            const lin = s1.straight !== s2.straight ? (s1.straight ? s1 : s2) : null;
            const cur = lin ? (lin === s1 ? s2 : s1) : null;
            if (lin && cur && rows.affine !== false) {
                const base = cur.dir < 0 ? i : last;
                const sgn = (v) => lin.d[0] * (v[1] - lin.p[1]) - lin.d[1] * (v[0] - lin.p[0]);
                const near = result[li][at(base + cur.dir)];
                const s0 = sgn(near);
                if (cur.far !== cur.near && s0 * sgn(result[li][cur.far]) < 0) {
                    let prev = near, prevS = s0, dist = 0;
                    for (let k = 1; k < n / 4 && dist < 1.5 * pen; k++) {
                        const idx = at(base + cur.dir * (k + 1));
                        const got = result[li][idx];
                        const sg = sgn(got);
                        if (sg === 0 || sg * prevS < 0) {
                            const f2 = prevS === sg ? 0 : prevS / (prevS - sg);
                            corner0 = [prev[0] + (got[0] - prev[0]) * f2, prev[1] + (got[1] - prev[1]) * f2];
                            fold = Array.from({ length: k }, (_, m) => at(base + cur.dir * (m + 1)));
                            break;
                        }
                        dist += len(cur.dir < 0 ? at(base - k) : idx);
                        prev = got;
                        prevS = sg;
                    }
                }
            }
            if (!corner0) {
                if (Math.abs(cross) < 1e-9 * l1 * l2) {
                    keepOnPiece();
                    continue;
                }
                const t = ((q0[0] - p[0]) * d2[1] - (q0[1] - p[1]) * d2[0]) / cross;
                corner0 = [p[0] + d1[0] * t, p[1] + d1[1] * t];
            }
            // How far the corner may go grows with the rows there, as everything else around it moves that much further.
            const far = (loop[i].line ? 5 : 1) * pen * Math.max(rows.slope(loop[i].y), 1);
            if (Math.hypot(corner0[0] - result[li][i][0], corner0[1] - result[li][i][1]) > far) {
                if (parallel && keepOnPiece())
                    continue;
                continue;
            }
            const before = [...Array(last - i + 1)].map((_, k) => result[li][at(i + k)]);
            let anchor = e;
            for (let k = i; k <= last; k++) {
                if (loop[at(k)].corner) {
                    anchor = loop[at(k)];
                    break;
                }
            }
            // The corner the run rounds is where the two original sides meet, as the moved corner is where the moved
            // sides do; the run is kept around it.
            {
                const [a0, a1] = s1.orig, [b0, b1] = s2.orig;
                const ax = a1[0] - a0[0], ay = a1[1] - a0[1], bx = b1[0] - b0[0], by = b1[1] - b0[1];
                const cr = ax * by - ay * bx;
                if (Math.abs(cr) > 1e-9) {
                    const t = ((b0[0] - a0[0]) * by - (b0[1] - a0[1]) * bx) / cr;
                    const ox = a0[0] + ax * t, oy = a0[1] + ay * t;
                    if (Math.hypot(ox - anchor.x, oy - anchor.y) < pen)
                        anchor = { ...anchor, x: ox, y: oy };
                }
            }
            // A tucked curve has swallowed the rounding at the corner, so the whole corner run folds onto the crossing.
            // A run that keeps its shape still follows the taller rows, so a slanted short piece keeps its slope
            // with the rows stretched as its neighbours' are.
            for (let k = i; k <= last; k++) {
                const p = loop[at(k)];
                const dx = p.x - anchor.x, dy = p.y - anchor.y;
                result[li][at(k)] = fold.length ? corner0 : [corner0[0] + dx, corner0[1] + rows.at(anchor.y + dy) - rows.at(anchor.y)];
            }
            // Not where a piece beside it would turn round, nor where the moved pieces would cut through another part
            // of the glyph.
            const turned = [[i - 1, i], [last, last + 1]].some(([a, b]) => {
                if (!loop[at(b)].line)
                    return false;
                const o = [loop[at(b)].x - loop[at(a)].x, loop[at(b)].y - loop[at(a)].y];
                const m = [result[li][at(b)][0] - result[li][at(a)][0], result[li][at(b)][1] - result[li][at(a)][1]];
                return o[0] * m[0] + o[1] * m[1] <= 0;
            });
            // Curve points beside the corner that still lie on the other side of its straight edge are pulled to the
            // corner when the curve is smoothed, so crossings with them are not in the way.
            const tucked = new Set(fold);
            for (const [from, dir] of [[i, -1], [last, 1]]) {
                let j = from, run = 0;
                while (run < 0.5 * pen) {
                    const piece = at(dir < 0 ? j : j + 1);
                    if (loop[piece].line)
                        break;
                    run += len(piece);
                    tucked.add(piece);
                    j += dir;
                }
            }
            if (turned || crossesOther(result, li, at(i - 1), at(last + 1), tucked)) {
                for (let k = i; k <= last; k++)
                    result[li][at(k)] = before[k - i];
                continue;
            }
            // The whole run holds where it was put, its curve end too, or the smoothing would drag that end back to its
            // own measure through the stiff short piece beside it.
            for (let k = i; k <= last; k++) {
                const node = loop[at(k)];
                node.d = [result[li][at(k)][0] - node.x, result[li][at(k)][1] - node.y];
                node.fixed = true;
            }
            // Where the run's end and the curve beside it moved apart, the curve takes up the step over BLEND pens, so it
            // meets the run without a kink.
            for (const [from, dir] of [[i, -1], [last, 1]]) {
                const end = loop[at(from)], next = loop[at(from + dir)];
                if (loop[at(dir < 0 ? from : from + 1)].line || next.fixed)
                    continue;
                const own = lift(next.data, next, end), step = [end.d[0] - own[0], end.d[1] - own[1]];
                let dist = 0;
                for (let j = from + dir; dist < BLEND * pen && Math.abs(j - from) < n / 4; j += dir) {
                    const q = loop[at(j)];
                    if (loop[at(dir < 0 ? j + 1 : j)].line || q.fixed)
                        break;
                    dist += len(dir < 0 ? j + 1 : j);
                    const f = Math.min(dist / (BLEND * pen), 1), keep = 1 - f * f * (3 - 2 * f);
                    q.data = [q.data[0] + step[0] * keep, q.data[1] + step[1] * keep];
                }
            }
            for (const idx of fold) {
                const node = loop[idx];
                node.d = [corner0[0] - node.x, corner0[1] - node.y];
                node.data = [...node.d];
                node.conf = 1;
                node.fixed = true;
                result[li][idx] = corner0;
            }
        }
    });
    // The corner across a neck moves with its own pieces, not as the other edge of a stroke through the point, so
    // the point keeps at least the font's distance from where the corner ends up, moving only up or down as the
    // rows do.
    for (const p of work.flat()) {
        const c = p.neck;
        if (!c?.fixed || p.fixed)
            continue;
        const far = Math.hypot(p.x - c.x, p.y - c.y);
        const gx = p.x + p.data[0] - c.x - c.d[0], gy = p.y + p.data[1] - c.y - c.d[1];
        if (Math.hypot(gx, gy) < far && Math.abs(gx) < far) {
            p.data = [p.data[0], c.y + c.d[1] + Math.sign(p.y - c.y) * Math.sqrt(far * far - gx * gx) - p.y];
        }
    }
    // Between the points that hold, each run of the outline is smoothed: a point is pulled to its own measure
    // as far as that is trusted, and to its neighbours by how close they are.
    for (const loop of work) {
        const n = loop.length;
        const weight = (i) => {
            const p = loop[i], a = loop[(i - 1 + n) % n];
            const dist = Math.max(Math.hypot(p.x - a.x, p.y - a.y), 0.5);
            // A short straight piece at a corner moves whole; one between curves (a flat spot on a bowl) bends with them.
            return p.line && dist < SHORT * pen && (p.corner || a.corner) ? 1e4 : (SMOOTH * pen) ** 2 / dist;
        };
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
    // A curve that runs from a corner up to the top of a counter (or down to its bottom) within a pen, like the
    // shoulder in a 6, keeps the font's round shape: each point lies between the corner and the top as far, in
    // proportion, as in the font. Otherwise the step between the corner, placed with the rows, and the top, held by
    // the stroke, bends the shoulder in.
    for (const loop of work) {
        const n = loop.length;
        const at = (k) => loop[((k % n) + n) % n];
        const gx = (p) => p.x + p.d[0], gy = (p) => p.y + p.d[1];
        loop.forEach((corner, i) => {
            if (!corner.corner)
                return;
            for (const dir of [-1, 1]) {
                // Points held with the corner belong to it.
                let from = 0;
                while (from < n / 4 && at(i + dir * (from + 1)).fixed && !at(i + dir * (from + 1)).corner)
                    from++;
                const c = at(i + dir * from);
                // The curve on to where it turns back, as placed.
                const run = [];
                let way = 0, arc = 0, turned = false;
                for (let k = from + 1; k < n / 4 && !turned; k++) {
                    const q = at(i + dir * k), last = run[run.length - 1] ?? c;
                    arc += Math.hypot(q.x - last.x, q.y - last.y);
                    if (q.corner || q.fixed || arc > pen)
                        break;
                    way ||= Math.sign(gy(q) - gy(last));
                    turned = (gy(q) - gy(last)) * way < 0;
                    if (!turned)
                        run.push(q);
                }
                const top = run[run.length - 1];
                if (!turned || run.length < 3)
                    continue;
                // The font's curve from the corner to its own top, laid across from the corner to where the top now is.
                const peak = run.reduce((m, p) => (p.y - m.y) * way > 0 ? p : m, run[0]);
                const font = [c, ...run.slice(0, run.indexOf(peak) + 1)];
                const rise = peak.y - c.y, drop = gy(c) - gy(top), wide = gx(top) - gx(c);
                if (rise * way <= 0 || drop / -rise <= 1 || Math.abs(wide) < 1 || Math.abs(peak.x - c.x) < 1)
                    continue;
                for (const p of run.slice(0, -1)) {
                    const x = c.x + Math.min(Math.max((gx(p) - gx(c)) / wide, 0), 1) * (peak.x - c.x);
                    const k = font.findIndex((b, m) => m > 0 && (x - font[m - 1].x) * (x - b.x) <= 0 && font[m - 1].x !== b.x);
                    const a = font[k - 1], b = font[k];
                    const y = k > 0 ? a.y + (b.y - a.y) * (x - a.x) / (b.x - a.x) : peak.y;
                    p.d = [p.d[0], gy(top) + (peak.y - y) / rise * drop - p.y];
                }
            }
        });
    }
    // A steep straight piece that slants off an upright edge widens the stroke into a join (inside the bowl of
    // a 6 or a 9). It keeps its length from the join, as the join does, so the widening does not stretch down
    // the stem with the rows; the upright edge runs on straight to it.
    for (const loop of work) {
        const n = loop.length;
        // Whether the outline runs on upright from `from` going `dir`, turning only a little off the piece `into` it.
        const upright = (from, dir, into) => {
            const s = loop[from];
            for (let k = 1; k < n; k++) {
                const q = loop[(from + dir * k + n * k) % n];
                const on = [q.x - s.x, q.y - s.y];
                if (Math.hypot(...on) >= 0.5 * upPen)
                    return Math.abs(on[0]) < 0.06 * Math.abs(on[1]) && turn(into, on) < 2 * CORNER;
            }
            return false;
        };
        const moved = [];
        loop.forEach((p, i) => {
            const a = loop[(i - 1 + n) % n];
            const dx = p.x - a.x, dy = p.y - a.y;
            if (!p.line || Math.abs(dy) < 3 * Math.abs(dx) || Math.abs(dx) < 0.1 * upPen)
                return;
            const atA = upright((i - 1 + n) % n, -1, [-dx, -dy]), atP = upright(i, 1, [dx, dy]);
            if (atA === atP)
                return;
            // The other edge of the stroke stands upright, so the piece widens it (a slanted stroke has both edges slanted).
            const len = Math.hypot(dx, dy), mx = (a.x + p.x) / 2, my = (a.y + p.y) / 2;
            const into = inward(mx, my, [-dy / len, dx / len]), t = across(mx, my, into);
            const far = distance(mx + into[0] * (t + 0.5), my + into[1] * (t + 0.5), 2).piece, from = far && start.get(far);
            if (!far || !from || Math.abs(far.x - from.x) > 0.06 * Math.abs(far.y - from.y))
                return;
            const [s, c] = atP ? [p, a] : [a, p];
            const to = [c.x + c.d[0] + s.x - c.x, c.y + c.d[1] + s.y - c.y];
            if (Math.abs(to[1] - c.y - c.d[1]) < Math.abs(s.y + s.d[1] - c.y - c.d[1]))
                moved.push([s, [to[0] - s.x, to[1] - s.y]]);
        });
        for (const [s, d] of moved)
            s.d = d;
    }
    result = work.map(loop => loop.map(p => [p.x + p.d[0], p.y + p.d[1]]));
    return result.map(loop => loop.flat());
}
