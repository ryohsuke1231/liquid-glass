const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadModule } = require('./helpers/load-module.cjs');
const { dist } = require('./helpers/gpu.cjs');

const { sunPosition } = loadModule(path.join(dist, 'sky/sun.js'), {});
const { tintSky } = loadModule(path.join(dist, 'sky/skyColor.js'), {});
const look = loadModule(path.join(dist, 'sky/skyLook.js'), {});

const TOKYO = [35.68, 139.69];

test('the sun at noon in Tokyo in midsummer is high in the south', () => {
  const sun = sunPosition(Date.UTC(2026, 5, 21, 2, 56), ...TOKYO);
  assert.ok(sun.altitude > 76 && sun.altitude < 80, `altitude ${sun.altitude}`);
  assert.ok(sun.azimuth > 150 && sun.azimuth < 210, `azimuth ${sun.azimuth}`);
});

test('the sun is in the east in the morning and the west in the evening', () => {
  const morning = sunPosition(Date.UTC(2026, 2, 20, 21, 0), ...TOKYO);
  const evening = sunPosition(Date.UTC(2026, 2, 20, 8, 0), ...TOKYO);
  assert.ok(morning.azimuth > 60 && morning.azimuth < 120, `morning ${morning.azimuth}`);
  assert.ok(evening.azimuth > 240 && evening.azimuth < 300, `evening ${evening.azimuth}`);
});

test('the sun is below the horizon at midnight and the night side of the world', () => {
  assert.ok(sunPosition(Date.UTC(2026, 5, 21, 15, 0), ...TOKYO).altitude < -20);
});

test('the rim light is from the left in the morning, above at noon and from the right in the evening', () => {
  const at = (hour, minute) => look.lightAngle(sunPosition(Date.UTC(2026, 2, 20, hour, minute), ...TOKYO), TOKYO[0]);
  assert.ok(at(22, 0) > 120, 'morning');
  const noon = at(3, 0);
  assert.ok(noon > 75 && noon < 105, `noon ${noon}`);
  assert.ok(at(7, 30) < 60, 'evening');
});

test('a sun below the horizon still lights the rim, from underneath and from its side', () => {
  // Kitakata at 20:36 in late November: the sun is far below the horizon, in the north-west.
  const sun = sunPosition(Date.UTC(2026, 10, 27, 11, 36), 37.65, 139.87);
  assert.ok(sun.altitude < -40, `altitude ${sun.altitude}`);
  const angle = look.lightAngle(sun, 37.65);
  assert.ok(angle > 250 && angle < 340, `angle ${angle}`);
});

test('the sky is blue at noon, orange at sunset, dark at night, and grey under cloud', () => {
  const [r, , b] = tintSky(60, 0);
  assert.ok(b > r + 0.2, 'blue');
  const [sr, , sb] = tintSky(2, 0);
  assert.ok(sr > sb + 0.3, 'orange');
  assert.ok(Math.max(...tintSky(-30, 0)) < 0.25, 'night');
  const [gr, gg, gb] = tintSky(60, 1);
  assert.ok(Math.max(gr, gg, gb) - Math.min(gr, gg, gb) < 0.02, 'grey');
});

test('weather codes map to conditions', () => {
  assert.equal(look.conditionsFromWmo(0, 5).kind, 'clear');
  assert.equal(look.conditionsFromWmo(3, 100).kind, 'cloudy');
  assert.equal(look.conditionsFromWmo(45, 100).kind, 'cloudy');
  assert.equal(look.conditionsFromWmo(2, 30).kind, 'clear');
  assert.equal(look.conditionsFromWmo(2, 80).kind, 'cloudy');
  assert.equal(look.conditionsFromWmo(63, 100).kind, 'rain');
  assert.equal(look.conditionsFromWmo(95, 100).kind, 'rain');
  const snow = look.conditionsFromWmo(75, 100);
  assert.equal(snow.kind, 'snow');
  assert.equal(snow.intensity, 1);
});

test('the look follows the options', () => {
  const sun = { altitude: 30, azimuth: 180 };
  const rain = look.conditionsOf('rain');
  const none = look.lookFor(sun, 35, rain, { sunlight: false, tint: false, weather: false });
  assert.deepEqual(none, { set: {}, scale: {} });
  const all = look.lookFor(sun, 35, rain, { sunlight: true, tint: true, weather: true });
  assert.ok('light_angle_deg' in all.set && 'tint_r' in all.set);
  assert.equal(all.set.weather_mode, 3);
  assert.ok(all.set.weather_amount > 0.5);
  const clear = look.lookFor(sun, 35, look.conditionsOf('clear'), { sunlight: false, tint: false, weather: true });
  assert.equal(clear.set.weather_amount, 0);
  assert.ok(clear.scale.saturation > 1);
});

test('without the weather the tint is plain white, and the light angle is the sun\'s only while sunlight is on', () => {
  const sun = { altitude: 30, azimuth: 180 };
  const rain = look.conditionsOf('rain');
  const plain = look.lookFor(sun, 35, rain, { sunlight: false, tint: true, weather: false });
  assert.deepEqual([plain.set.tint_r, plain.set.tint_g, plain.set.tint_b, plain.set.tint_strength], [1, 1, 1, 0.1]);
  assert.ok(!('light_angle_deg' in plain.set));
  assert.ok(!('weather_mode' in plain.set));
  const lit = look.lookFor(sun, 35, rain, { sunlight: true, tint: false, weather: true });
  assert.ok('light_angle_deg' in lit.set);
  assert.ok(!('tint_r' in lit.set));
  assert.equal(lit.scale.rim_intensity, undefined);
});

test('rain clears the glass, cloud blurs it more, and each drop shape has its contact angle', () => {
  const sun = { altitude: 30, azimuth: 180 };
  const on = { sunlight: false, tint: false, weather: true };
  const rain = look.lookFor(sun, 35, look.conditionsOf('rain'), on).scale;
  assert.ok(rain.blur_radius > 0 && rain.blur_radius < 1);
  assert.equal(rain.blur_full_res, 1);
  assert.ok(look.lookFor(sun, 35, look.conditionsOf('cloudy'), on).scale.blur_radius > 1);
  assert.equal(look.lookFor(sun, 35, look.conditionsOf('clear'), on).scale.blur_radius, undefined);
  const angle = shape => look.lookFor(sun, 35, look.conditionsOf('rain'), { ...on, dropShape: shape }).set.drop_contact_deg;
  assert.ok(angle('bead') > 90 && angle('half') === 90 && angle('shallow') < 90);
  assert.equal(angle(undefined), angle('bead'));
});

test('snow\'s white tint follows the setting, and only snow sets it', () => {
  const sun = { altitude: 30, azimuth: 180 };
  const on = { sunlight: false, tint: false, weather: true };
  const snow = tint => look.lookFor(sun, 35, look.conditionsOf('snow'), { ...on, snowTint: tint }).set;
  assert.equal(snow(0.2).frost_white, 0.2);
  assert.ok(snow(0.2).weather_haze > snow(0.05).weather_haze);
  assert.equal(snow(0).frost_white, 0);
  assert.equal(look.lookFor(sun, 35, look.conditionsOf('snow'), on).set.frost_white, look.DEFAULT_SNOW_TINT);
  assert.ok(!('frost_white' in look.lookFor(sun, 35, look.conditionsOf('rain'), on).set));
});

test('with the snow white tint at 0 the glass is as with the weather off', () => {
  const sun = { altitude: 30, azimuth: 180 };
  const snow = look.lookFor(sun, 35, look.conditionsOf('snow'), { sunlight: false, tint: true, weather: true, snowTint: 0 });
  assert.deepEqual([snow.set.tint_r, snow.set.tint_g, snow.set.tint_b, snow.set.tint_strength], [1, 1, 1, 0.1]);
  assert.equal(snow.scale.brightness, 1);
  assert.equal(snow.scale.saturation, 1);
  assert.equal(snow.scale.contrast, 1);
  const normal = look.lookFor(sun, 35, look.conditionsOf('snow'), { sunlight: false, tint: true, weather: true });
  assert.ok(normal.scale.brightness > 1 && normal.scale.saturation < 1);
});

test('the cloud grey slider goes from the weather off, through the design, to greyer', () => {
  const sun = { altitude: 30, azimuth: 180 };
  const cloudy = grey => look.lookFor(sun, 35, look.conditionsOf('cloudy'), { sunlight: false, tint: true, weather: true, cloudGrey: grey });
  const none = cloudy(0);
  assert.deepEqual([none.set.tint_r, none.set.tint_g, none.set.tint_b, none.set.tint_strength], [1, 1, 1, 0.1]);
  assert.equal(none.set.weather_haze, 0);
  assert.equal(none.scale.saturation, 1);
  assert.equal(none.scale.blur_radius, undefined);
  const designed = cloudy(0.5), greyest = cloudy(1);
  assert.ok(designed.scale.saturation < 1 && greyest.scale.saturation < designed.scale.saturation);
  assert.ok(greyest.set.weather_haze > designed.set.weather_haze);
  assert.ok(look.lookFor(sun, 35, look.conditionsOf('cloudy'), { sunlight: false, tint: true, weather: true }).scale.saturation === designed.scale.saturation);
});

test('the rain\'s dome follows the settings, and only rain sets it', () => {
  const sun = { altitude: 30, azimuth: 180 };
  const on = { sunlight: false, tint: false, weather: true };
  const rain = look.lookFor(sun, 35, look.conditionsOf('rain'), { ...on, dropDome: 0.9, dropRoundness: 6 }).set;
  assert.equal(rain.drop_dome, 0.9);
  assert.equal(rain.drop_dome_n, 6);
  assert.equal(rain.drop_count, 3);
  assert.equal(look.lookFor(sun, 35, look.conditionsOf('rain'), { ...on, dropCount: 7, dropSize: 1.5 }).set.drop_count, 7);
  assert.equal(look.lookFor(sun, 35, look.conditionsOf('rain'), on).set.drop_dome, 0.5);
  assert.ok(!('drop_dome' in look.lookFor(sun, 35, look.conditionsOf('snow'), on).set));
});
