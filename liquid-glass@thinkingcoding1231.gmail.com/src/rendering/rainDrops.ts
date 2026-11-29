// Runs the water on one glass (RainField) and hands it to glass.frag as uniform arrays. While a drop runs it steps
// with the frames; otherwise it only looks in a couple of times a second, as the water grows slowly.

import GLib from 'gi://GLib';

import { addFrameTicker, removeFrameTicker } from '../animation.js';
import { MAX_DROPS, RainField, emptyArrays, type Box } from '../sky/rainField.js';
import { SHELL_MAJOR } from '../shellVersion.js';
import type { UniformState } from './glassRenderer.js';

const FAST_MS = 33;
const IDLE_MS = 400;
// Before GNOME 48 an array is set one element at a time, so the glass gets fewer drops there.
const CAP = SHELL_MAJOR >= 48 ? MAX_DROPS : 32;

export class RainDrops {
  private _field = new RainField(Math.random, CAP);
  private _arrays = emptyArrays();
  private _tickerId = 0;
  private _timerId = 0;
  private _last = 0;
  private _on = false;

  constructor(private _uniforms: UniformState, private _repaint: () => void) {}

  /** Starts or stops the rain on this glass. */
  setActive(on: boolean): void {
    if (on === this._on) return;
    this._on = on;
    if (on) {
      this._last = GLib.get_monotonic_time();
      // The glass is wet from its first frame.
      if (this._step()) this._fast();
      else this._idle();
      return;
    }
    this._stop();
    this._uniforms.set('drop_n', 0);
  }

  /** The glass's geometry has changed: its water follows at once, not at the next tick. */
  refresh(): void {
    if (!this._on || !this._field.setBoxes(this._boxes())) return;
    if (this._step()) this._fast();
  }

  cleanup(): void {
    this._on = false;
    this._stop();
  }

  private _stop(): void {
    if (this._tickerId) removeFrameTicker(this._tickerId);
    this._tickerId = 0;
    if (this._timerId) GLib.Source.remove(this._timerId);
    this._timerId = 0;
  }

  private _idle(): void {
    if (this._timerId) GLib.Source.remove(this._timerId);
    this._timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, IDLE_MS, () => {
      this._timerId = 0;
      if (this._step()) this._fast();
      else this._idle();
      return GLib.SOURCE_REMOVE;
    });
  }

  private _fast(): void {
    if (this._tickerId) removeFrameTicker(this._tickerId);
    this._tickerId = addFrameTicker(() => {
      if (this._step()) return true;
      this._tickerId = 0;
      this._idle();
      return false;
    }, FAST_MS);
  }

  // The pieces of glass, in the pixels glass.frag's pixel_coord counts.
  private _boxes(): Box[] {
    const v = this._uniforms.values;
    const pad = v.get('padding') ?? 0;
    const corner = v.get('corner_radius') ?? 0;
    const box = (x: number, y: number, w: number, h: number): Box =>
      ({ x: x + w / 2, y: y + h / 2, hw: (w - 2 * pad) / 2, hh: (h - 2 * pad) / 2, corner });
    if ((v.get('multi_region_mode') ?? 0) < 0.5)
      return [box(v.get('dock_x') ?? 0, v.get('dock_y') ?? 0, v.get('dock_w') ?? 0, v.get('dock_h') ?? 0)];
    const [rx, ry, rw, rh] = ['region_x', 'region_y', 'region_w', 'region_h'].map(k => this._uniforms.arrayValues.get(k) ?? []);
    const n = Math.min(v.get('region_count') ?? 0, rx.length);
    const out: Box[] = [];
    for (let i = 0; i < n; i++) out.push(box(rx[i] ?? 0, ry[i] ?? 0, rw[i] ?? 0, rh[i] ?? 0));
    return out;
  }

  private _step(): boolean {
    const now = GLib.get_monotonic_time();
    const dt = (now - this._last) / 1e6;
    this._last = now;
    this._field.setBoxes(this._boxes());
    const moving = this._field.update(dt);
    const n = this._field.write(this._arrays);
    this._uniforms.set('drop_n', n);
    if (n > 0) {
      const a = this._arrays;
      this._uniforms.setArray('drop_x', a.x);
      this._uniforms.setArray('drop_y', a.y);
      this._uniforms.setArray('drop_a', a.a);
      this._uniforms.setArray('drop_b', a.b);
      this._uniforms.setArray('drop_t', a.t);
      this._uniforms.setArray('drop_k', a.k);
    }
    if (this._uniforms.takeDirty()) this._repaint();
    return moving;
  }
}
