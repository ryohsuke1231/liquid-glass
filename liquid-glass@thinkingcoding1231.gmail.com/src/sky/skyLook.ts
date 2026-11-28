// How the glass looks under the sky outside: the direction of its rim light
// from the sun, its tint from the sky's colour, and its surface from the
// weather. Pure functions, so the numbers can be tested without a shell.

import type { SunPosition } from './sun.js';
import { tintSky } from './skyColor.js';

export type WeatherKind = 'clear' | 'cloudy' | 'rain' | 'snow';

export const WEATHER_KINDS: readonly WeatherKind[] = ['clear', 'cloudy', 'rain', 'snow'];

export interface Conditions {
  kind: WeatherKind;
  // The share of the sky covered, 0 to 1.
  cloud: number;
  // How hard it rains or snows, 0 to 1; 0 when it does not.
  intensity: number;
}

/** What the glass changes: values that replace a uniform, and factors that scale it. */
export interface Look {
  set: Record<string, number>;
  scale: Record<string, number>;
}

// Weather codes of the WMO, as Open-Meteo gives them, by the precipitation they stand for.
const DRIZZLE = [51, 53, 55, 56, 57];
const RAIN = [61, 63, 65, 66, 67, 80, 81, 82];
const SNOW = [71, 73, 75, 77, 85, 86];
const STORM = [95, 96, 99];

// How hard each code rains or snows, 0 to 1.
const HARDNESS: Record<number, number> = {
  51: 0.3, 53: 0.4, 55: 0.5, 56: 0.35, 57: 0.5, 61: 0.5, 63: 0.7, 65: 1.0, 66: 0.5, 67: 0.9, 71: 0.5, 73: 0.7,
  75: 1.0, 77: 0.4, 80: 0.6, 81: 0.8, 82: 1.0, 85: 0.6, 86: 1.0, 95: 0.9, 96: 1.0, 99: 1.0,
};

/** The conditions a WMO weather code and a cloud cover in percent stand for. */
export function conditionsFromWmo(code: number, cloudPercent: number): Conditions {
  const cloud = Math.min(Math.max(cloudPercent / 100, 0), 1);
  const hardness = HARDNESS[code] ?? 0.6;
  if (SNOW.includes(code)) return { kind: 'snow', cloud: Math.max(cloud, 0.8), intensity: hardness };
  if (DRIZZLE.includes(code) || RAIN.includes(code) || STORM.includes(code))
    return { kind: 'rain', cloud: Math.max(cloud, 0.8), intensity: hardness };
  // Fog and overcast skies are grey; anything with a good part of the sky open is clear.
  if (code === 45 || code === 48 || code === 3 || cloud >= 0.6) return { kind: 'cloudy', cloud: Math.max(cloud, 0.7), intensity: 0 };
  return { kind: 'clear', cloud, intensity: 0 };
}

/** The conditions of a kind chosen by hand, for when no weather data is used or wanted. */
export function conditionsOf(kind: WeatherKind): Conditions {
  switch (kind) {
    case 'clear': return { kind, cloud: 0.05, intensity: 0 };
    case 'cloudy': return { kind, cloud: 0.85, intensity: 0 };
    case 'rain': return { kind, cloud: 0.9, intensity: 0.7 };
    case 'snow': return { kind, cloud: 0.9, intensity: 0.7 };
  }
}

function smoothstep(lo: number, hi: number, x: number): number {
  const t = Math.min(Math.max((x - lo) / (hi - lo), 0), 1);
  return t * t * (3 - 2 * t);
}

/**
 * The angle (degrees, as light_angle_deg: 0 from the right, 90 from above) the
 * sun shines on the screen from, for someone facing the equator: a morning sun
 * is at the left, noon's overhead and an evening sun is at the right.
 */
export function lightAngle(sun: SunPosition, lat: number): number {
  const facing = lat >= 0 ? 180 : 0;
  const across = Math.sin((sun.azimuth - facing) * Math.PI / 180) * Math.cos(sun.altitude * Math.PI / 180);
  // A sun below the horizon still lights from its direction: from underneath.
  const up = Math.sin(sun.altitude * Math.PI / 180);
  const degrees = Math.atan2(up, across) * 180 / Math.PI;
  return (degrees + 360) % 360;
}

// Snow's white tint when none is chosen, and how much of it the haze over the glass adds.
export const DEFAULT_SNOW_TINT = 0.07;
// The grey of cloud when none is chosen. The setting runs 0 to 1; at this middle the look is as designed, and 0 is the
// glass as it is with the weather off.
export const DEFAULT_CLOUD_GREY = 0.5;
const HAZE_PER_WHITE = 0.36;

export type DropShape = 'bead' | 'half' | 'shallow';

export const DROP_SHAPES: readonly DropShape[] = ['bead', 'half', 'shallow'];

// The contact angle (degrees) of the drop each shape is: over 90 it touches the glass over less than its widest part.
const CONTACT_ANGLE: Record<DropShape, number> = { bead: 125, half: 90, shallow: 55 };

export interface LookOptions {
  sunlight: boolean;
  tint: boolean;
  weather: boolean;
  dropShape?: DropShape;
  // How white the frost makes the glass under snow.
  snowTint?: number;
  // How grey the cloud makes the glass, 0 to 1.
  cloudGrey?: number;
  // The rain's dome over the whole glass: its height and the exponent of its rings.
  dropDome?: number;
  dropRoundness?: number;
  dropCount?: number;
  dropSize?: number;
}

// How the weather changes the surface: factors on the user's own settings, so a
// glass made brighter or more saturated still is.
const SURFACE: Record<WeatherKind, Record<string, number>> = {
  clear: { brightness: 1.05, saturation: 1.3, contrast: 1.04 },
  cloudy: { brightness: 0.97, saturation: 0.55, contrast: 0.9 },
  rain: { brightness: 0.97, saturation: 0.95, contrast: 1.0 },
  snow: { brightness: 1.08, saturation: 0.6, contrast: 0.92 },
};

// How much the weather blurs the backdrop: not much through rain, as the drop is clear water, and more under cloud.
const BLUR: Record<WeatherKind, number> = { clear: 1, cloudy: 1.6, rain: 0.4, snow: 1 };

/** What the glass looks like with the sun at `sun`, under `conditions`, at `lat`. */
export function lookFor(sun: SunPosition, lat: number, conditions: Conditions, options: LookOptions): Look {
  const set: Record<string, number> = {};
  const scale: Record<string, number> = {};
  if (options.sunlight) {
    set.light_angle_deg = lightAngle(sun, lat);
  }
  // How much of snow's whitening is wanted, 0 (none: as with the weather off) to 1 (the default amount, or more).
  const snowShare = Math.min(Math.max((options.snowTint ?? DEFAULT_SNOW_TINT) / DEFAULT_SNOW_TINT, 0), 1);
  // The same for cloud, which can go past the designed look, up to twice as grey.
  const cloudShare = Math.min(Math.max((options.cloudGrey ?? DEFAULT_CLOUD_GREY) / DEFAULT_CLOUD_GREY, 0), 2);
  // How much of the weather's own whitening or greying shows, 0 (as with the weather off) to 1 (as designed).
  const shown = conditions.kind === 'snow' ? snowShare : conditions.kind === 'cloudy' ? Math.min(cloudShare, 1) : 1;
  if (options.tint) {
    if (options.weather) {
      const [r, g, b] = tintSky(sun.altitude, conditions.cloud);
      // The tint is the sky's: the user's own strength does not apply. Snow's is lighter, as it is whitened already,
      // and goes over to the plain white tint of the weather being off as the white tint slider goes to 0.
      set.tint_r = 1 + (r - 1) * shown;
      set.tint_g = 1 + (g - 1) * shown;
      set.tint_b = 1 + (b - 1) * shown;
      set.tint_strength = conditions.kind === 'snow' ? 0.1 + 0.1 * shown : conditions.kind === 'cloudy' ? 0.1 + 0.2 * shown : 0.3;
    } else {
      // Without the weather the glass takes a plain white tint.
      set.tint_r = set.tint_g = set.tint_b = 1;
      set.tint_strength = 0.1;
    }
  }
  if (options.weather) {
    Object.assign(scale, SURFACE[conditions.kind]);
    if (conditions.kind === 'snow' || conditions.kind === 'cloudy') {
      // The surface of snow and of cloud fades out with the slider, to the user's own at 0, and cloud goes on past the design.
      const amount = conditions.kind === 'snow' ? snowShare : cloudShare;
      for (const key of Object.keys(SURFACE[conditions.kind])) scale[key] = Math.max(1 + (scale[key] - 1) * amount, 0.1);
    }
    // Cloud blurs the more the greyer it is; rain keeps some blur, at full resolution.
    const blur = conditions.kind === 'cloudy' ? 1 + (BLUR.cloudy - 1) * shown : BLUR[conditions.kind];
    if (blur !== 1) scale.blur_radius = blur;
    if (conditions.kind === 'rain') scale.blur_full_res = 1;
    set.weather_mode = conditions.kind === 'rain' ? 3 : conditions.kind === 'snow' ? 4 : conditions.kind === 'cloudy' ? 2 : 1;
    set.weather_amount = conditions.kind === 'rain' || conditions.kind === 'snow' ? 0.35 + 0.65 * conditions.intensity : 0;
    // A grey veil for clouds, a milky frost for snow.
    const white = options.snowTint ?? DEFAULT_SNOW_TINT;
    set.weather_haze = conditions.kind === 'cloudy' ? Math.min(0.22 * conditions.cloud * cloudShare, 0.6) : conditions.kind === 'snow' ? white * HAZE_PER_WHITE : 0;
    if (conditions.kind === 'snow') set.frost_white = white;
    if (conditions.kind === 'rain') {
      scale.tint_strength = 0.6;
      set.drop_contact_deg = CONTACT_ANGLE[options.dropShape ?? 'bead'];
      set.drop_dome = options.dropDome ?? 0.5;
      set.drop_dome_n = options.dropRoundness ?? 4;
      set.drop_count = options.dropCount ?? 3;
      set.drop_size = options.dropSize ?? 1;
    }
  }
  return { set, scale };
}
