// Where an item on the desktop goes: a corner or the center of the primary
// monitor's work area, or where the user moved it, kept as the fraction of
// the work area its center is at so it survives a resolution change.
export const ANCHORS = ['top-left', 'top-right', 'bottom-left', 'bottom-right', 'center'];
// Room between an item and the edge of the work area, and between items.
export const EDGE_MARGIN = 32;
export const ITEM_GAP = 16;

export function sanitizeAnchor(value, fallback = 'top-right') {
    return ANCHORS.includes(value) ? value : fallback;
}

/**
 * Stacks items of the given sizes at `anchor` of `area`, the first nearest
 * the edge (or on top, at the center). Returns each item's top left corner.
 */
export function stackAt(anchor, area, sizes) {
    const total = sizes.reduce((sum, [, h]) => sum + h, 0) + ITEM_GAP * Math.max(sizes.length - 1, 0);
    const bottom = anchor === 'bottom-left' || anchor === 'bottom-right';
    let y = anchor === 'center'
        ? area.y + (area.height - total) / 2
        : bottom ? area.y + area.height - EDGE_MARGIN - total : area.y + EDGE_MARGIN;
    // Bottom stacks keep their first item nearest the edge.
    const order = bottom ? [...sizes.keys()].reverse() : [...sizes.keys()];
    const out = new Array(sizes.length);
    for (const i of order) {
        const [w, h] = sizes[i];
        const x = anchor === 'center'
            ? area.x + (area.width - w) / 2
            : anchor.endsWith('left') ? area.x + EDGE_MARGIN : area.x + area.width - EDGE_MARGIN - w;
        out[i] = [Math.round(x), Math.round(y)];
        y += h + ITEM_GAP;
    }
    return out;
}

// The lowest and highest the top left corner may be along one axis.
function cornerRange(lo, span, size, reach) {
    if (!reach)
        return [lo, lo + Math.max(span - size, 0)];
    const [start, length, px] = reach;
    return [lo + px - start - length, lo + span - px - start];
}

function axisReach(reach, axis) {
    return reach ? [reach.bounds[axis], reach.bounds[axis + 2], reach.px] : null;
}

/** The top left corner of an item of `size` whose center is at `fraction` of `area`, kept inside it. */
export function placeAtFraction(fraction, area, size, reach) {
    const [w, h] = size;
    const x = area.x + fraction[0] * area.width - w / 2;
    const y = area.y + fraction[1] * area.height - h / 2;
    const [x0, x1] = cornerRange(area.x, area.width, w, axisReach(reach, 0));
    const [y0, y1] = cornerRange(area.y, area.height, h, axisReach(reach, 1));
    return [Math.round(Math.min(Math.max(x, x0), x1)), Math.round(Math.min(Math.max(y, y0), y1))];
}

/** The lowest and highest top edge of an item of height `height` in `area`. */
export function verticalRange(area, height, reach) {
    return cornerRange(area.y, area.height, height, axisReach(reach, 1));
}

/** The fraction of `area` the center of an item at `pos` of `size` is at; beyond 0..1 when it sticks out. */
export function fractionOf(pos, area, size, reach) {
    const [x0, x1] = cornerRange(area.x, area.width, size[0], axisReach(reach, 0));
    const [y0, y1] = cornerRange(area.y, area.height, size[1], axisReach(reach, 1));
    const x = Math.min(Math.max(pos[0], x0), x1), y = Math.min(Math.max(pos[1], y0), y1);
    return [(x + size[0] / 2 - area.x) / Math.max(area.width, 1), (y + size[1] / 2 - area.y) / Math.max(area.height, 1)];
}

/** `rect` with the edges a handle holds moved by (dx, dy), at least `min` px each way. */
export function resizeRect(rect, hx, hy, dx, dy, min) {
    const out = { ...rect };
    if (hx > 0)
        out.width = Math.max(rect.width + dx, min);
    if (hx < 0) {
        out.width = Math.max(rect.width - dx, min);
        out.x = rect.x + rect.width - out.width;
    }
    if (hy > 0)
        out.height = Math.max(rect.height + dy, min);
    if (hy < 0) {
        out.height = Math.max(rect.height - dy, min);
        out.y = rect.y + rect.height - out.height;
    }
    return out;
}

// How far an arrow key moves an item and how much longer or shorter it makes it (px), and how much it scales it.
const KEY_MOVE = 2;
const KEY_STRETCH = 4;
const KEY_SCALE = 1.02;

/**
 * `rect` after an arrow key towards (dx, dy). Moved that way; or stretched
 * about its center, taller with up and shorter with down, wider with right
 * and narrower with left; or (up and down only) made larger and smaller about
 * its center. Null when the key does nothing or the rect would get under
 * `min` px either way.
 */
export function keyEditRect(rect, dx, dy, edit, min) {
    if (edit === 'move')
        return { ...rect, x: rect.x + dx * KEY_MOVE, y: rect.y + dy * KEY_MOVE };
    if (edit === 'scale' && dy === 0)
        return null;
    const k = dy < 0 ? KEY_SCALE : 1 / KEY_SCALE;
    const width = edit === 'scale' ? rect.width * k : rect.width + dx * KEY_STRETCH;
    const height = edit === 'scale' ? rect.height * k : rect.height - dy * KEY_STRETCH;
    if (width < min || height < min)
        return null;
    return { x: rect.x + (rect.width - width) / 2, y: rect.y + (rect.height - height) / 2, width, height };
}

// The positions the user moved items to, by item id, as stored in the
// `desktop-item-positions` setting. Anything unreadable counts as none.
export function parsePositions(json) {
    let parsed;
    try {
        parsed = JSON.parse(json || '{}');
    }
    catch {
        return {};
    }
    const out = {};
    if (!parsed || typeof parsed !== 'object')
        return out;
    for (const [id, value] of Object.entries(parsed)) {
        if (Array.isArray(value) && (value.length === 2 || value.length === 3) &&
            value.every(v => typeof v === 'number' && Number.isFinite(v)))
            out[id] = value.length === 2 ? [value[0], value[1]] : [value[0], value[1], value[2]];
    }
    return out;
}

/** The JSON of desktop-widget-anchors as id → anchor, skipping anything that is not one. */
export function parseAnchors(json) {
    let parsed;
    try {
        parsed = JSON.parse(json || '{}');
    }
    catch {
        return {};
    }
    const out = {};
    if (!parsed || typeof parsed !== 'object')
        return out;
    for (const [id, value] of Object.entries(parsed)) {
        if (typeof value === 'string' && ANCHORS.includes(value))
            out[id] = value;
    }
    return out;
}

function overlaps(a, b) {
    return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/**
 * The top left corner of a button of `size` beside `frame`, `gap` px off it:
 * below, above, right or left of it, whichever comes first that is inside
 * `area` and clear of `obstacles`. Kept inside `area` when none is.
 */
export function placeBeside(frame, size, gap, area, obstacles) {
    const [w, h] = size;
    const clamp = (v, lo, span) => Math.min(Math.max(v, lo), lo + Math.max(span, 0));
    const cx = clamp(frame.x + (frame.width - w) / 2, area.x, area.width - w);
    const cy = clamp(frame.y + (frame.height - h) / 2, area.y, area.height - h);
    const candidates = [
        [cx, frame.y + frame.height + gap],
        [cx, frame.y - gap - h],
        [frame.x + frame.width + gap, cy],
        [frame.x - gap - w, cy],
    ];
    const fits = ([x, y]) => {
        const r = { x, y, width: w, height: h };
        return x >= area.x && y >= area.y && x + w <= area.x + area.width && y + h <= area.y + area.height &&
            !obstacles.some(o => overlaps(r, o));
    };
    const [x, y] = candidates.find(fits) ?? [cx, clamp(candidates[0][1], area.y, area.height - h)];
    return [Math.round(x), Math.round(y)];
}

// Items put one above the other stay a stack: the farthest apart two are
// still taken as neighbours.
const COLUMN_GAP = ITEM_GAP * 4;

function shareColumn(a, b) {
    const overlap = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
    return overlap >= Math.min(a.width, b.width) / 2;
}

/**
 * Where items the user moved go, given each one's rect as it was put and its
 * size now. Items that were put in a column are kept in one: the topmost shown
 * stays where it was and the rest follow it with the usual gap, so an item that
 * grows, shrinks or is hidden moves the ones below it instead of overlapping them
 * or leaving a hole. Returns each item's top left corner, in the order given;
 * a hidden item's is not used.
 */
export function stackColumns(items, area) {
    const order = items.map((_, i) => i).sort((a, b) => items[a].saved.y - items[b].saved.y);
    const columns = [];
    for (const i of order) {
        const r = items[i].saved;
        let best = null;
        for (const column of columns) {
            const last = items[column[column.length - 1]].saved;
            if (!shareColumn(last, r) || r.y - (last.y + last.height) > COLUMN_GAP)
                continue;
            if (!best || last.y > items[best[best.length - 1]].saved.y)
                best = column;
        }
        if (best)
            best.push(i);
        else
            columns.push([i]);
    }
    const out = new Array(items.length);
    for (const column of columns) {
        const shown = column.filter(i => items[i].shown);
        for (const i of column)
            out[i] = [Math.round(items[i].saved.x), Math.round(items[i].saved.y)];
        if (shown.length === 0)
            continue;
        const total = shown.reduce((sum, i) => sum + items[i].size[1], 0) + ITEM_GAP * (shown.length - 1);
        // An item allowed past the edge keeps its place at the head of its column; the ones below still fit on screen.
        const head = items[shown[0]];
        const fitting = area.y + area.height - total;
        const [lowest, limit] = head.reach ? verticalRange(area, head.size[1], head.reach) : [area.y, fitting];
        let y = Math.max(Math.min(head.saved.y, shown.length === 1 ? limit : Math.min(limit, fitting)), lowest);
        for (const i of shown) {
            out[i][1] = Math.round(y);
            y += items[i].size[1] + ITEM_GAP;
        }
    }
    return out;
}

// Lines up within this, px.
const EXACT = 0.5;

function span(r, horizontal) {
    const [lo, size, alo, asize] = horizontal ? [r.x, r.width, r.y, r.height] : [r.y, r.height, r.x, r.width];
    return { lo, hi: lo + size, mid: lo + size / 2, across: [alo, alo + asize] };
}

function overlap(a, b) {
    const lo = Math.max(a[0], b[0]), hi = Math.min(a[1], b[1]);
    return hi > lo ? [lo, hi] : null;
}

// The places along one axis for an item spanning `m`. The guides of an
// alignment are lines across the axis; those of a spacing run along it.
function stops(m, others, area, horizontal) {
    const size = m.hi - m.lo;
    const out = [];
    const line = (at, a, b) => ({ vertical: horizontal, at, from: Math.min(a[0], b[0]), to: Math.max(a[1], b[1]), kind: 'align' });
    const gap = (from, to, a, b) => {
        const shared = overlap(a, b) ?? a;
        return { vertical: !horizontal, at: (shared[0] + shared[1]) / 2, from, to, kind: 'spacing' };
    };
    // The moved item's span across, where it will be: unchanged by a move along this axis.
    const across = m.across;
    for (const o of others) {
        out.push({ lo: o.lo, guides: [line(o.lo, across, o.across)] });
        out.push({ lo: o.hi - size, guides: [line(o.hi, across, o.across)] });
        out.push({ lo: o.mid - size / 2, guides: [line(o.mid, across, o.across)] });
    }
    if (area)
        out.push({ lo: area.mid - size / 2, guides: [line(area.mid, area.across, area.across)] });
    // Equal gaps, among items in one row or column with the moved one.
    const inLine = others.filter(o => overlap(o.across, across));
    for (const p of inLine) {
        for (const q of inLine) {
            if (p === q || q.lo < p.hi)
                continue;
            const g = q.lo - p.hi;
            const pq = gap(p.hi, q.lo, p.across, q.across);
            out.push({ lo: q.hi + g, guides: [pq, gap(q.hi, q.hi + g, q.across, across)] });
            out.push({ lo: p.lo - g - size, guides: [pq, gap(p.lo - g, p.lo, across, p.across)] });
            // Between the two, as far from each.
            const half = (g - size) / 2;
            if (half >= 0) {
                out.push({ lo: p.hi + half, guides: [gap(p.hi, p.hi + half, p.across, across),
                        gap(q.lo - half, q.lo, across, q.across)] });
            }
        }
    }
    return out;
}

/**
 * Where an item at `rect` goes near the guides, within `reach` px each way,
 * and the guides it then lines up with. `area` is the work area.
 */
export function snapMove(rect, others, area, reach) {
    const axis = (horizontal, at) => {
        const m = span(at, horizontal);
        const list = stops(m, others.map(o => span(o, horizontal)), area ? span(area, horizontal) : null, horizontal);
        let best = null;
        for (const stop of list) {
            if (Math.abs(stop.lo - m.lo) <= reach && (!best || Math.abs(stop.lo - m.lo) < Math.abs(best.lo - m.lo)))
                best = stop;
        }
        return best ? best.lo - m.lo : 0;
    };
    const dx = axis(true, rect);
    const dy = axis(false, rect);
    const placed = { x: rect.x + dx, y: rect.y + dy, width: rect.width, height: rect.height };
    const guides = [];
    for (const horizontal of [true, false]) {
        const m = span(placed, horizontal);
        const list = stops(m, others.map(o => span(o, horizontal)), area ? span(area, horizontal) : null, horizontal);
        for (const stop of list) {
            if (Math.abs(stop.lo - m.lo) < EXACT)
                guides.push(...stop.guides);
        }
    }
    return { dx, dy, guides: merge(guides) };
}

// One line for guides on the same line, and none twice.
function merge(guides) {
    const out = [];
    for (const g of guides) {
        const same = out.find(o => o.kind === g.kind && o.vertical === g.vertical && Math.abs(o.at - g.at) < EXACT &&
            (g.kind === 'align' || (Math.abs(o.from - g.from) < EXACT && Math.abs(o.to - g.to) < EXACT)));
        if (!same) {
            out.push({ ...g });
        }
        else {
            same.from = Math.min(same.from, g.from);
            same.to = Math.max(same.to, g.to);
        }
    }
    return out;
}
