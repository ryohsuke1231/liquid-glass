// The sun's place in the sky for a point on Earth, after NOAA's solar
// position equations (good to a fraction of a degree, plenty for lighting).

export interface SunPosition {
  // Degrees above the horizon, negative below it.
  altitude: number;
  // Degrees clockwise from north.
  azimuth: number;
}

const RAD = Math.PI / 180;

function wrap360(degrees: number): number {
  return ((degrees % 360) + 360) % 360;
}

/** Where the sun is at `timeMs` (ms since the epoch) for `lat` and `lon` in degrees, east positive. */
export function sunPosition(timeMs: number, lat: number, lon: number): SunPosition {
  const julianDay = timeMs / 86400000 + 2440587.5;
  const t = (julianDay - 2451545.0) / 36525.0;

  const meanLongitude = wrap360(280.46646 + t * (36000.76983 + t * 0.0003032));
  const meanAnomaly = 357.52911 + t * (35999.05029 - 0.0001537 * t);
  const eccentricity = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const m = meanAnomaly * RAD;
  const center = Math.sin(m) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
    Math.sin(2 * m) * (0.019993 - 0.000101 * t) + Math.sin(3 * m) * 0.000289;
  const trueLongitude = meanLongitude + center;
  const apparentLongitude = trueLongitude - 0.00569 - 0.00478 * Math.sin((125.04 - 1934.136 * t) * RAD);

  const obliquity = 23.0 + (26.0 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60.0) / 60.0 +
    0.00256 * Math.cos((125.04 - 1934.136 * t) * RAD);
  const declination = Math.asin(Math.sin(obliquity * RAD) * Math.sin(apparentLongitude * RAD));

  const y = Math.tan((obliquity / 2) * RAD) ** 2;
  const l0 = meanLongitude * RAD;
  const equationOfTime = 4 * (y * Math.sin(2 * l0) - 2 * eccentricity * Math.sin(m) +
    4 * eccentricity * y * Math.sin(m) * Math.cos(2 * l0) - 0.5 * y * y * Math.sin(4 * l0) -
    1.25 * eccentricity * eccentricity * Math.sin(2 * m)) / RAD;

  const minutesUtc = ((timeMs / 60000) % 1440 + 1440) % 1440;
  const solarMinutes = (minutesUtc + equationOfTime + 4 * lon + 1440) % 1440;
  const hourAngle = (solarMinutes / 4 - 180) * RAD;

  const latR = lat * RAD;
  const cosZenith = Math.sin(latR) * Math.sin(declination) + Math.cos(latR) * Math.cos(declination) * Math.cos(hourAngle);
  const zenith = Math.acos(Math.min(Math.max(cosZenith, -1), 1));
  const altitude = 90 - zenith / RAD;

  const sinZenith = Math.max(Math.sin(zenith), 1e-6);
  const cosAzimuth = (Math.sin(latR) * cosZenith - Math.sin(declination)) / (Math.cos(latR) * sinZenith);
  const fromSouth = Math.acos(Math.min(Math.max(cosAzimuth, -1), 1)) / RAD;
  // The angle measured from north, clockwise: the afternoon sun is in the west.
  const azimuth = hourAngle > 0 ? wrap360(fromSouth + 180) : wrap360(540 - fromSouth);
  return { altitude, azimuth };
}
