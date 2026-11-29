// Drops of water on one glass: they are born small and grow, now and then one gets heavy enough to slide down in
// a few runs, runs into the drops below it and takes them in, and leaves tiny ones behind. Positions are in pixels
// from the middle of the glass, y growing downwards, as glass.frag's local_pos.
export const MAX_DROPS = 96;
// How many drops there are per 10,000 square pixels once the glass is full.
const DENSITY = 3;
// Falls per second on a glass of this many square pixels (a calendar menu has about two falls in three seconds).
const FALLS_PER_PX2 = 2.8e-6;
const MIN_FALL_RATE = 0.06;
const MAX_FALL_RATE = 1.5;
const FILL_TIME = 3;
const GROW_TIME = 4;
const MERGE_TIME = 0.2;
const GRAVITY = 260;
const BRAKE = 520;
const MIN_RADIUS = 3;
const MAX_RADIUS = 17;
const SLIDER_RATIO = 0.72;

export function emptyArrays() {
    return { x: [], y: [], a: [], b: [], t: [], k: [] };
}

// How far a drop reaches along its long axis.
function reach(d) {
    return d.r / Math.sqrt(d.ratio);
}

export class RainField {
    _rng;
    _drops = [];
    _boxes = [];
    _boxKey = '';
    _cap;

    constructor(_rng = Math.random, cap = MAX_DROPS) {
        this._rng = _rng;
        this._cap = Math.min(cap, MAX_DROPS);
    }

    get count() {
        return this._drops.length;
    }

    /** One glass centred on the origin, as the tests and a lone glass have it. */
    setBox(halfW, halfH, corner) {
        this.setBoxes([{ x: 0, y: 0, hw: halfW, hh: halfH, corner }]);
    }

    /** Sets the pieces of glass the water lies on; a drop that no longer fits on one runs off. */
    setBoxes(boxes) {
        const key = boxes.map(b => `${b.x},${b.y},${b.hw},${b.hh},${b.corner}`).join(';');
        if (key === this._boxKey)
            return false;
        this._boxKey = key;
        this._boxes = boxes.filter(b => b.hw >= 6 && b.hh >= 6);
        for (const d of this._drops)
            if (d.mode !== 3 && !this._fits(d.x, d.y, reach(d)))
                d.dying = true;
        return true;
    }

    _area() {
        let area = 0;
        for (const b of this._boxes)
            area += 4 * b.hw * b.hh;
        return area;
    }

    _target() {
        return Math.min(Math.round(DENSITY * this._area() / 1e4), this._cap - 6);
    }

    // Whether a drop of radius r at (x, y) is wholly on one piece of glass, with a pixel or two to spare.
    _fits(x, y, r) {
        const m = r + 2;
        for (const b of this._boxes) {
            const bx = b.hw - m;
            const by = b.hh - m;
            if (bx <= 0 || by <= 0)
                continue;
            const c = Math.min(Math.max(b.corner - m, 0), bx, by);
            const dx = Math.abs(x - b.x) - (bx - c);
            const dy = Math.abs(y - b.y) - (by - c);
            if (dx <= 0 || dy <= 0 ? Math.abs(x - b.x) <= bx && Math.abs(y - b.y) <= by : dx * dx + dy * dy <= c * c)
                return true;
        }
        return false;
    }

    // Whether any of a drop is still over some glass.
    _touches(x, y, r) {
        for (const b of this._boxes)
            if (Math.abs(x - b.x) < b.hw + r && Math.abs(y - b.y) < b.hh + r)
                return true;
        return false;
    }

    _randomPoint() {
        let pick = this._rng() * this._area();
        for (const b of this._boxes) {
            pick -= 4 * b.hw * b.hh;
            if (pick <= 0)
                return [b.x + (this._rng() * 2 - 1) * b.hw, b.y + (this._rng() * 2 - 1) * b.hh];
        }
        const b = this._boxes[this._boxes.length - 1];
        return [b.x + (this._rng() * 2 - 1) * b.hw, b.y + (this._rng() * 2 - 1) * b.hh];
    }

    _radius() {
        // Many small drops and a few large ones.
        return MIN_RADIUS + (MAX_RADIUS - MIN_RADIUS) * Math.pow(this._rng(), 2.2);
    }

    _free(x, y, r) {
        for (const o of this._drops) {
            if (o.dying)
                continue;
            const gap = reach(o) + r + 2;
            const dx = o.x - x;
            const dy = o.y - y;
            if (dx * dx + dy * dy < gap * gap)
                return false;
        }
        return true;
    }

    _spawn(grown) {
        const target = this._radius();
        const ratio = 0.5 + 0.5 * this._rng();
        const wide = target / Math.sqrt(ratio);
        for (let attempt = 0; attempt < 8; attempt++) {
            const [x, y] = this._randomPoint();
            if (!this._fits(x, y, wide) || !this._free(x, y, wide))
                continue;
            this._drops.push({
                x, y, r: grown ? target : 0.6, target, growTime: GROW_TIME, ratio, angle: this._rng() * Math.PI,
                contact: 45 + 55 * this._rng(), vy: 0, mode: 0, runLeft: 0, wait: 0, runs: 0, trail: 0, into: null, merge: 0, dying: false,
            });
            return true;
        }
        return false;
    }

    _live() {
        let n = 0;
        for (const d of this._drops)
            if (!d.dying && !d.into)
                n++;
        return n;
    }

    /** Steps the water by `dt` seconds; returns true while anything moves quickly, so that it wants frames. */
    update(dt) {
        if (!this._boxes.length) {
            this._drops.length = 0;
            return false;
        }
        dt = Math.min(dt, 0.1);
        const target = this._target();
        // A glass that has just grown, or just appeared, is wet at once; otherwise new drops form at random, more of
        // them the emptier the glass is.
        let deficit = target - this._live();
        if (deficit > Math.max(6, target * 0.25)) {
            for (let i = 0; i < target * 3 && this._live() < target * 0.95; i++)
                this._spawn(true);
            deficit = target - this._live();
        }
        if (deficit > 0) {
            const expected = deficit / FILL_TIME * dt;
            for (let i = Math.floor(expected) + (this._rng() < expected % 1 ? 1 : 0); i > 0 && this._drops.length < this._cap; i--)
                this._spawn(false);
        }
        const rate = Math.min(Math.max(this._area() * FALLS_PER_PX2, MIN_FALL_RATE), MAX_FALL_RATE);
        if (this._rng() < 1 - Math.exp(-rate * dt))
            this._startFall();
        let moving = false;
        for (const d of this._drops) {
            if (d.dying) {
                d.r -= dt * 30;
                continue;
            }
            if (d.into) {
                d.merge += dt / MERGE_TIME;
                const k = Math.min(d.merge, 1);
                d.x += (d.into.x - d.x) * Math.min(k * 0.6 + 0.1, 1);
                d.y += (d.into.y - d.y) * Math.min(k * 0.6 + 0.1, 1);
                moving = true;
                continue;
            }
            if (d.r < d.target) {
                d.r = Math.min(d.target, d.r + (d.target - d.r + 0.3) * dt / d.growTime);
            }
            if (d.mode === 3) {
                moving = true;
                d.y += d.vy * dt;
            }
            else if (d.mode === 1) {
                moving = true;
                this._run(d, dt);
            }
            else if (d.mode === 2) {
                d.wait -= dt;
                if (d.wait <= 0)
                    this._beginRun(d);
            }
        }
        this._absorb();
        this._drops = this._drops.filter(d => !(d.dying && d.r <= 0) && !(d.into && d.merge >= 1) && !(d.mode === 3 && !this._touches(d.x, d.y, reach(d))));
        return moving;
    }

    _startFall() {
        let total = 0;
        const pool = [];
        for (const d of this._drops) {
            if (d.mode === 0 && !d.dying && !d.into && d.r >= 6 && d.r >= d.target - 0.5) {
                pool.push(d);
                total += d.r * d.r;
            }
        }
        let pick = this._rng() * total;
        for (const d of pool) {
            pick -= d.r * d.r;
            if (pick <= 0) {
                this._beginRun(d);
                return;
            }
        }
    }

    _beginRun(d) {
        d.mode = 1;
        d.runLeft = 25 + 90 * this._rng();
        d.vy = Math.max(d.vy, 6);
    }

    _run(d, dt) {
        // Long and narrow along its way down; the turn eases round to the vertical by the shortest way.
        const quarter = Math.PI / 2;
        let turn = (quarter - d.angle) % Math.PI;
        if (turn > quarter)
            turn -= Math.PI;
        if (turn < -quarter)
            turn += Math.PI;
        d.angle += turn * Math.min(dt * 8, 1);
        d.ratio += (SLIDER_RATIO - d.ratio) * Math.min(dt * 6, 1);
        const terminal = 40 + 6 * d.r;
        const braking = d.vy * d.vy / (2 * BRAKE) >= d.runLeft;
        if (braking)
            d.vy = Math.max(d.vy - BRAKE * dt, 0);
        else
            d.vy += GRAVITY * (1 - d.vy / terminal) * dt;
        const step = d.vy * dt;
        d.y += step;
        d.runLeft -= step;
        d.trail += step;
        if (!this._fits(d.x, d.y, reach(d))) {
            // It runs on, at the speed it had, off the edge of the glass.
            d.mode = 3;
            d.vy = Math.max(d.vy, 30);
            return;
        }
        if (d.trail > 26 && d.r > 5) {
            d.trail = 0;
            this._leaveBead(d);
        }
        if (d.runLeft <= 0 || d.vy <= 0.5) {
            d.vy = 0;
            d.runs++;
            // Often it stops; sometimes it waits a moment and goes on, and it is likelier to when it is big.
            if (this._rng() < 0.3 + d.r / 60 && d.runs < 4) {
                d.mode = 2;
                d.wait = 0.15 + 0.6 * this._rng();
            }
            else {
                d.mode = 0;
            }
        }
    }

    // A tiny drop stays where the big one has been; it is the water the big one lost.
    _leaveBead(d) {
        if (this._drops.length >= this._cap)
            return;
        const r = 1.4 + 1.6 * this._rng();
        const x = d.x + (this._rng() - 0.5) * d.r * 0.8;
        const y = d.y - d.r * 0.9;
        if (!this._fits(x, y, r * 1.3))
            return;
        // Clear of every drop but the one leaving it.
        for (const o of this._drops) {
            if (o === d || o.dying)
                continue;
            const gap = reach(o) + r * 1.3;
            if ((o.x - x) ** 2 + (o.y - y) ** 2 < gap * gap)
                return;
        }
        const lost = Math.pow(d.r ** 3 - r ** 3, 1 / 3);
        d.r = Math.max(lost, 1);
        d.target = d.r;
        this._drops.push({
            x, y, r, target: r, growTime: GROW_TIME, ratio: 0.7 + 0.3 * this._rng(), angle: this._rng() * Math.PI, contact: 55 + 30 * this._rng(),
            vy: 0, mode: 0, runLeft: 0, wait: 0, runs: 0, trail: 0, into: null, merge: 0, dying: false,
        });
    }

    // A running drop takes in the one it touches, whatever the other is doing: their water becomes one drop.
    _absorb() {
        for (const s of this._drops) {
            if ((s.mode !== 1 && s.mode !== 3) || s.dying || s.into)
                continue;
            for (const o of this._drops) {
                if (o === s || o.dying || o.into)
                    continue;
                const dx = o.x - s.x;
                const dy = o.y - s.y;
                const touch = (reach(s) + reach(o)) * 0.92;
                if (dx * dx + dy * dy > touch * touch)
                    continue;
                const ms = s.r ** 3;
                const mo = o.r ** 3;
                const merged = Math.cbrt(ms + mo);
                // Momentum is kept, so the heavier drop is the slower for it; a drop that grows big enough runs on.
                s.vy = (s.vy * ms) / (ms + mo);
                s.target = merged;
                s.growTime = MERGE_TIME;
                if (merged > 11 && s.runLeft < 30)
                    s.runLeft = 30 + 40 * this._rng();
                s.vy = Math.max(s.vy, 8);
                o.into = s;
                o.merge = 0;
            }
        }
    }

    /** Writes the drops (at most `cap`) into `out`, as glass.frag's uniform arrays; returns how many. */
    write(out) {
        let n = 0;
        for (const d of this._drops) {
            if (n >= this._cap)
                break;
            const r = d.into ? d.r * (1 - Math.min(d.merge, 1)) : d.r;
            if (r < 0.5)
                continue;
            // The radius is that of the circle of the same area.
            const root = Math.sqrt(d.ratio);
            out.x[n] = d.x;
            out.y[n] = d.y;
            out.a[n] = r / root;
            out.b[n] = r * root;
            out.t[n] = d.angle;
            out.k[n] = d.contact;
            n++;
        }
        out.x.length = out.y.length = out.a.length = out.b.length = out.t.length = out.k.length = n;
        return n;
    }
}
