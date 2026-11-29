// The sky's look, shared by every glass: the sky manager sets it, and each
// glass's uniforms apply it on top of the user's own settings.

import type { Look } from './skyLook.js';

type Listener = () => void;

export class LookStore {
  private _look: Look | null = null;
  private _listeners = new Set<Listener>();

  get look(): Look | null {
    return this._look;
  }

  set(look: Look | null): void {
    this._look = look;
    for (const listener of [...this._listeners]) listener();
  }

  /** Calls `listener` when the look changes; returns what stops it. */
  subscribe(listener: Listener): () => void {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }
}

export const skyLookStore = new LookStore();
