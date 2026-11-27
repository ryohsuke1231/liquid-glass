// The sky's look, shared by every glass: the sky manager sets it, and each
// glass's uniforms apply it on top of the user's own settings.
export class LookStore {
    _look = null;
    _listeners = new Set();

    get look() {
        return this._look;
    }

    set(look) {
        this._look = look;
        for (const listener of [...this._listeners])
            listener();
    }

    /** Calls `listener` when the look changes; returns what stops it. */
    subscribe(listener) {
        this._listeners.add(listener);
        return () => this._listeners.delete(listener);
    }
}

export const skyLookStore = new LookStore();
