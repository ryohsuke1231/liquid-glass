const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const NAMES = ['Clutter', 'Gio', 'Graphene', 'St', 'GLib', 'Pango', 'Shell', 'GWeather', 'Soup', 'Cairo', 'Main', 'formatTime',
  'BackdropGlass', 'ensureGlassAllocated', 'isActorValid', 'hexToColorArray', 'addFrameTicker', 'removeFrameTicker',
  'AdaptiveTextColor', 'sanitizeColorPreference', 'verticalBoxParams', 'ContentLens'];

// The weather card without its actors: a fake clock for GLib's timeouts and a network monitor the test drives.
function fixture() {
  const timers = new Map();
  let next = 1;
  const GLib = {
    PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false, SOURCE_CONTINUE: true,
    timeout_add_seconds: (_p, seconds, fn) => { timers.set(next, { seconds, fn }); return next++; },
    Source: { remove: id => { assert.ok(timers.delete(id), `source ${id} removed twice`); } },
  };
  const network = { handler: null, connect(_s, fn) { this.handler = fn; return 7; }, disconnect() { this.handler = null; } };
  const Gio = { NetworkMonitor: { get_default: () => network } };
  const bindings = Object.fromEntries(NAMES.map(name => [name, {}]));
  Object.assign(bindings, { GLib, Gio });
  const code = fs.readFileSync(path.join(__dirname, '../liquid-glass@thinkingcoding1231.gmail.com/dist/desktop/widgets.js'), 'utf8')
    .replace(/^import[\s\S]*?;\n/gm, '').replace(/^export /gm, '')
    // GStreamer is imported with a top-level await, for the media card only.
    .replace(/\(await import\([^)]*\)\)\.default/, 'null');
  const Weather = new Function(...Object.keys(bindings), `${code}; return WeatherWidget;`)(...Object.values(bindings));
  const widget = Object.create(Weather.prototype);
  const shown = [];
  let fetches = 0;
  Object.assign(widget, {
    _retryId: 0, _retryS: 15, _failed: false, _timerId: 0, _fetch: () => fetches++,
    _show: report => shown.push(report),
  });
  // What the constructor connects, without building the card.
  widget._networkId = network.connect('network-changed', (_m, available) => {
    if (available && widget._failed) widget._retryNow();
  });
  const fire = () => {
    const [[id, { seconds, fn }]] = [...timers].filter(([id]) => id === widget._retryId);
    timers.delete(id);
    fn();
    return seconds;
  };
  return { widget, timers, network, shown, fire, fetches: () => fetches };
}

test('a failed forecast is asked for again soon, then less often', () => {
  const { widget, fire, fetches } = fixture();
  const waits = [];
  for (let i = 0; i < 9; i++) {
    widget._fail('Weather is not available right now');
    waits.push(fire());
  }
  assert.deepEqual(waits, [15, 30, 60, 120, 240, 480, 960, 1800, 1800]);
  assert.equal(fetches(), 9);
});

test('repeated reports of the same failure keep one retry', () => {
  const { widget, timers } = fixture();
  for (let i = 0; i < 5; i++) widget._fail('Weather is not available right now');
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].seconds, 15);
});

test('the network coming up asks at once after a failure, and a forecast resets the wait', () => {
  const { widget, timers, network, fetches } = fixture();
  network.handler(null, true);
  assert.equal(fetches(), 0);
  widget._fail('Weather is not available right now');
  widget._fail('Weather is not available right now');
  network.handler(null, false);
  assert.equal(fetches(), 0);
  network.handler(null, true);
  assert.equal(fetches(), 1);
  assert.equal(timers.size, 0);
  widget._succeed({ place: 'Here' });
  assert.equal(widget._failed, false);
  widget._fail('Weather is not available right now');
  assert.equal([...timers.values()][0].seconds, 15);
});

test('asked again from its button, the card keeps the forecast it shows until the new one comes', () => {
  const { widget, shown } = fixture();
  const spins = [];
  Object.assign(widget, {
    _stopSources: () => { }, _spin: on => spins.push(on), _shellClient: () => null,
    env: { settings: { get_value: () => ({ deepUnpack: () => ['Here', 1, 2] }) } },
  });
  let started = 0;
  widget._startOpenMeteo = () => { started++; widget._loading(); };
  widget._showsReport = true;
  widget._refresh(true);
  assert.equal(started, 1);
  assert.deepEqual(shown, [], 'no Loading… over the forecast');
  assert.deepEqual(spins, [true]);
  // A new place has nothing to keep.
  widget._refresh();
  assert.deepEqual(shown, ['Loading…']);
});
