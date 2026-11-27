// The colour of the sky overhead, from a single-scattering model of the
// atmosphere: Rayleigh scattering (blue light scatters most) seen through
// the air the sunlight and the view cross, which reddens a low sun. Clouds
// pull the result towards grey. Fast enough to run every minute on the CPU.

export type Rgb = [number, number, number];

// Rayleigh scattering at 680, 550 and 440 nm, per unit of the vertical air column (arbitrary scale).
const RAYLEIGH: Rgb = [0.0058, 0.0135, 0.0331];
// How thick the atmosphere is for the extinction below, in those units.
const OPTICAL_DEPTH = 8.0;
const RAD = Math.PI / 180;

// Relative air mass along a path `altitude` degrees above the horizon (Kasten and Young).
function airMass(altitude: number): number {
  const a = Math.max(altitude, 0);
  return 1 / (Math.sin(a * RAD) + 0.50572 * Math.pow(a + 6.07995, -1.6364));
}

function smoothstep(lo: number, hi: number, x: number): number {
  const t = Math.min(Math.max((x - lo) / (hi - lo), 0), 1);
  return t * t * (3 - 2 * t);
}

function toSrgb(linear: number): number {
  const c = Math.min(Math.max(linear, 0), 1);
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

/**
 * The sky's colour looking `viewAltitude` degrees up, `separation` degrees
 * from the sun, with the sun `sunAltitude` degrees up. `cloud` is the share of
 * the sky covered, 0 to 1. Returns sRGB, each 0 to 1.
 */
export function skyColor(sunAltitude: number, viewAltitude: number, separation: number, cloud = 0): Rgb {
  // Below the horizon the light left is twilight, fading out by astronomical twilight.
  const twilight = smoothstep(-18, -2, sunAltitude);
  const lit = Math.max(sunAltitude, -2);
  const sunPath = airMass(lit);
  const viewPath = airMass(Math.max(viewAltitude, 3));
  const cosGamma = Math.cos(separation * RAD);
  const phase = 0.75 * (1 + cosGamma * cosGamma);

  const out: Rgb = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const beta = RAYLEIGH[c] * OPTICAL_DEPTH;
    const reaching = Math.exp(-beta * sunPath);
    const scattered = 1 - Math.exp(-beta * viewPath);
    out[c] = RAYLEIGH[c] / RAYLEIGH[1] * phase * reaching * scattered;
  }
  // Light the sun gives the sky once it is up, tapering off with the twilight.
  const brightness = 2.6 * Math.pow(twilight, 2.2) * (0.35 + 0.65 * smoothstep(-2, 30, sunAltitude));
  const mapped = out.map(v => 1 - Math.exp(-v * brightness)) as Rgb;

  // A night sky is not black on a screen: a dim blue stays.
  const night: Rgb = [0.015, 0.025, 0.06];
  const clear = mapped.map((v, i) => Math.max(v, night[i] * (1 - twilight))) as Rgb;

  // Clouds spread the light about evenly, so they are grey, a little darker than a clear blue sky is bright.
  const luma = 0.2126 * clear[0] + 0.7152 * clear[1] + 0.0722 * clear[2];
  const grey = Math.min(luma * 1.15 + 0.12 * twilight, 1);
  const k = Math.min(Math.max(cloud, 0), 1);
  return clear.map(v => toSrgb(v * (1 - k) + grey * k)) as Rgb;
}

// What a clear sky looks like towards the sun as it rises or sets, which a single-scattering model gets too dark and
// green: [sun altitude, sRGB]. The glow runs orange at the horizon, through pink, to a deep blue.
const GLOW: [number, Rgb][] = [
  [-20, [0.05, 0.07, 0.15]], [-14, [0.10, 0.12, 0.28]], [-8, [0.25, 0.22, 0.45]], [-4, [0.60, 0.30, 0.45]],
  [-1, [0.95, 0.40, 0.30]], [2, [1.00, 0.55, 0.30]], [6, [0.98, 0.72, 0.50]], [10, [0.55, 0.68, 0.88]],
  [20, [0.28, 0.52, 0.80]],
];

function glow(altitude: number): Rgb {
  if (altitude <= GLOW[0][0]) return GLOW[0][1];
  for (let i = 1; i < GLOW.length; i++) {
    const [hi, high] = GLOW[i];
    if (altitude > hi) continue;
    const [lo, low] = GLOW[i - 1];
    const t = (altitude - lo) / (hi - lo);
    return low.map((v, c) => v + (high[c] - v) * t) as Rgb;
  }
  return GLOW[GLOW.length - 1][1];
}

/**
 * The colour the glass is tinted with, for a clear sky and then for `cloud`
 * (0 to 1) of it covered: the glow towards the sun while it is low, and the
 * blue overhead once it is high.
 */
export function tintSky(sunAltitude: number, cloud: number): Rgb {
  const zenith = skyColor(sunAltitude, 85, 90 - Math.min(Math.max(sunAltitude, 0), 90), 0);
  const high = smoothstep(20, 40, sunAltitude);
  const clear = glow(sunAltitude).map((v, i) => v * (1 - high) + zenith[i] * high) as Rgb;
  // Cloud turns it grey, and a little darker.
  const luma = 0.2126 * clear[0] + 0.7152 * clear[1] + 0.0722 * clear[2];
  const k = Math.min(Math.max(cloud, 0), 1);
  const grey = luma * 0.95 + 0.04;
  return clear.map(v => v * (1 - k) + grey * k) as Rgb;
}
