import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import type { Logger } from '../logger.js';
import { sunPosition } from './sun.js';
import { skyLookStore } from './lookStore.js';
import { type Conditions, DROP_SHAPES, type DropShape, WEATHER_KINDS, type WeatherKind, conditionsFromWmo, conditionsOf, lightAngle, lookFor } from './skyLook.js';

// The sun moves and the look follows once a minute; the weather is asked for every half hour.
const UPDATE_S = 60;
const WEATHER_REFRESH_S = 30 * 60;
const CONTACT = 'https://github.com/ryohsuke1231/liquid-glass';
const USER_AGENT = `Liquid Glass GNOME Shell extension (${CONTACT})`;

const KEYS = ['sky-glass-enabled', 'sky-glass-sunlight', 'sky-glass-tint', 'sky-glass-weather', 'sky-glass-weather-source', 'sky-glass-drop-shape', 'sky-glass-snow-tint', 'sky-glass-cloud-grey',
  'sky-glass-drop-dome', 'sky-glass-drop-roundness',
  'sky-glass-drop-count', 'sky-glass-drop-size'];

interface Place { lat: number; lon: number; }

/**
 * Makes the glass of the whole shell follow the sky outside: the rim light
 * comes from the sun, the tint is the sky's colour, and the surface shows
 * the weather. The sun and the sky's colour are worked out here from the
 * place and the time; only the weather is asked of Open-Meteo, and only
 * while "sky glass" is on and its weather source is automatic.
 */
export class SkyGlass {
  private _settings: Gio.Settings;
  private _logger: Logger;
  private _settingsIds: number[] = [];
  private _timerId = 0;
  private _weatherTimerId = 0;
  private _session: any = null;
  private _cancellable: Gio.Cancellable | null = null;
  // The last weather asked of Open-Meteo, for the place it was asked for.
  private _fetched: { place: string, conditions: Conditions } | null = null;

  constructor(settings: Gio.Settings, logger: Logger) {
    this._settings = settings;
    this._logger = logger;
  }

  setup(): void {
    for (const key of [...KEYS, 'weather-place'])
      this._settingsIds.push(this._settings.connect(`changed::${key}`, () => this._restart()));
    this._restart();
  }

  cleanup(): void {
    this._stop();
    for (const id of this._settingsIds) this._settings.disconnect(id);
    this._settingsIds = [];
    skyLookStore.set(null);
  }

  // The time the look is worked out for.
  private _now(): number {
    return Date.now();
  }

  private _stop(): void {
    if (this._timerId) GLib.Source.remove(this._timerId);
    if (this._weatherTimerId) GLib.Source.remove(this._weatherTimerId);
    this._timerId = this._weatherTimerId = 0;
    this._cancellable?.cancel();
    this._cancellable = null;
    this._session?.abort();
    this._session = null;
  }

  private _restart(): void {
    this._stop();
    if (!this._settings.get_boolean('sky-glass-enabled')) {
      skyLookStore.set(null);
      return;
    }
    this._update();
    this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, UPDATE_S, () => {
      this._update();
      return GLib.SOURCE_CONTINUE;
    });
    if (this._wantsLiveWeather()) this._startWeather();
  }

  private _wantsLiveWeather(): boolean {
    return this._settings.get_boolean('sky-glass-weather') && this._settings.get_string('sky-glass-weather-source') === 'auto';
  }

  // The place chosen for the weather widget, or else the one GNOME Weather has; null with neither.
  private _place(): Place | null {
    const [name, lat, lon] = this._settings.get_value('weather-place').deepUnpack() as [string, number, number];
    if (name) return { lat, lon };
    const client = (Main.panel.statusArea as any).dateMenu._weatherItem._weatherClient;
    if (!client.available || !client.hasLocation) return null;
    const [lat2, lon2] = client.info.get_location().get_coords() as [number, number];
    return Number.isFinite(lat2) && Number.isFinite(lon2) ? { lat: lat2, lon: lon2 } : null;
  }

  private _conditions(place: Place | null): Conditions {
    const source = this._settings.get_string('sky-glass-weather-source');
    if ((WEATHER_KINDS as readonly string[]).includes(source)) return conditionsOf(source as WeatherKind);
    const key = place ? `${place.lat},${place.lon}` : '';
    return this._fetched && this._fetched.place === key ? this._fetched.conditions : conditionsOf('clear');
  }

  private _update(): void {
    const place = this._place();
    const s = this._settings;
    const sunlight = s.get_boolean('sky-glass-sunlight') && !!place;
    const tint = s.get_boolean('sky-glass-tint') && !!place;
    const weather = s.get_boolean('sky-glass-weather');
    const conditions = this._conditions(place);
    // Without a place there is no sun; the weather can still be shown.
    const sun = place ? sunPosition(this._now(), place.lat, place.lon) : { altitude: 45, azimuth: 180 };
    const shape = s.get_string('sky-glass-drop-shape');
    const dropShape = (DROP_SHAPES as readonly string[]).includes(shape) ? shape as DropShape : 'bead';
    skyLookStore.set(lookFor(sun, place?.lat ?? 0, conditions, { sunlight, tint, weather, dropShape, snowTint: s.get_double('sky-glass-snow-tint'), cloudGrey: s.get_double('sky-glass-cloud-grey'),
      dropDome: s.get_double('sky-glass-drop-dome'), dropRoundness: s.get_double('sky-glass-drop-roundness'),
      dropCount: s.get_double('sky-glass-drop-count'), dropSize: s.get_double('sky-glass-drop-size') }));
    if (this._logger.enabled) {
      this._logger.log(`[Liquid Glass] Sky: sun ${sun.altitude.toFixed(1)} deg up at ${sun.azimuth.toFixed(0)} deg, ` +
        `light from ${lightAngle(sun, place?.lat ?? 0).toFixed(0)} deg, ${conditions.kind}, cloud ${conditions.cloud.toFixed(2)}`);
    }
  }

  private _startWeather(): void {
    this._session = new Soup.Session({ user_agent: USER_AGENT, timeout: 20 });
    this._cancellable = new Gio.Cancellable();
    this._fetchWeather();
    this._weatherTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, WEATHER_REFRESH_S, () => {
      this._fetchWeather();
      return GLib.SOURCE_CONTINUE;
    });
  }

  private _fetchWeather(): void {
    const place = this._place();
    const session = this._session;
    const cancellable = this._cancellable;
    if (!place || !session || !cancellable) return;
    const message = Soup.Message.new('GET', 'https://api.open-meteo.com/v1/forecast' +
      `?latitude=${place.lat}&longitude=${place.lon}&current=cloud_cover,weather_code`);
    session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable, (_session: any, res: any) => {
      try {
        const bytes = session.send_and_read_finish(res);
        if (message.get_status() !== Soup.Status.OK) throw new Error(`HTTP ${message.get_status()}`);
        const current = JSON.parse(new TextDecoder().decode(bytes.get_data()!)).current;
        this._fetched = {
          place: `${place.lat},${place.lon}`,
          conditions: conditionsFromWmo(current.weather_code, current.cloud_cover),
        };
        this._update();
      } catch (e) {
        if (e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) return;
        this._logger.log(`[Liquid Glass] The weather for the sky glass could not be fetched: ${e}`);
      }
    });
  }
}
