// Shared configuration, validation, intensity sampling and deterministic seeds for rain (#3230, #4363).
// Kept free of WebGL2 and WebGPU imports so both renderers share the exact validation and seed streams.

export const RAIN_LIMITS = Object.freeze({
  minDensity: 100,
  maxDensity: 6000,
  minSplashCount: 0,
  maxSplashCount: 1200,
  minVolume: 2,
  maxVolume: 120,
  minSpeed: 2,
  maxSpeed: 40,
  minLength: 0.05,
  maxLength: 2,
  minWidth: 0.002,
  maxWidth: 0.06,
  maxWind: 20,
  maxColor: 2,
  maxCurveKeys: 64,
});

export const RAIN_DEFAULTS = Object.freeze({
  intensity: 0.6,
  density: 2400,
  volume: Object.freeze([24, 18, 28]),
  speed: 16,
  streakLength: 0.45,
  streakWidth: 0.014,
  wind: Object.freeze([1.2, 0.4]),
  color: Object.freeze([0.78, 0.85, 0.94]),
  opacity: 0.42,
  splashes: true,
  splashCount: 400,
  groundHeight: 0,
  wetness: null,
  seed: 1,
});

const RAIN_FIELDS = new Set([
  'intensity',
  'intensityCurve',
  'density',
  'volume',
  'speed',
  'streakLength',
  'streakWidth',
  'wind',
  'color',
  'opacity',
  'splashes',
  'splashCount',
  'groundHeight',
  'wetness',
  'seed',
]);

function requireRangeNumber(name, value, minimum, maximum) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw new RangeError(`${name} must be a finite number from ${minimum} to ${maximum}, got ${value}.`);
  }
  return value;
}

function requireRangeInteger(name, value, minimum, maximum) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new RangeError(`${name} must be an integer from ${minimum} to ${maximum}, got ${value}.`);
  }
  return value;
}

function requireVector(name, value, length, minimum, maximum) {
  if (!Array.isArray(value) || value.length !== length) {
    throw new TypeError(`${name} must be an array of ${length} numbers.`);
  }
  return Object.freeze(value.map((component, index) => requireRangeNumber(`${name}[${index}]`, component, minimum, maximum)));
}

function resolveIntensityCurve(curve) {
  if (curve === undefined || curve === null) return null;
  if (!Array.isArray(curve) || curve.length < 2 || curve.length > RAIN_LIMITS.maxCurveKeys) {
    throw new RangeError(`rain.intensityCurve must contain 2 to ${RAIN_LIMITS.maxCurveKeys} keyframes.`);
  }
  let previousTime = -Infinity;
  return Object.freeze(curve.map((entry, index) => {
    if (!entry || typeof entry !== 'object') {
      throw new TypeError(`rain.intensityCurve[${index}] must be an object with time and value.`);
    }
    const time = requireRangeNumber(`rain.intensityCurve[${index}].time`, entry.time, 0, 1e6);
    if (time < previousTime) {
      throw new RangeError(`rain.intensityCurve[${index}].time (${time}) must not decrease before ${previousTime}.`);
    }
    previousTime = time;
    const value = requireRangeNumber(`rain.intensityCurve[${index}].value`, entry.value, 0, 1);
    return Object.freeze({ time, value });
  }));
}

/**
 * Validates and freezes a camera-local rain configuration.
 * All defaults come from `RAIN_DEFAULTS`. Throws explicit errors on out-of-range fields.
 */
export function resolveRain(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('rain must be a plain configuration object.');
  }
  for (const key of Object.keys(input)) {
    if (!RAIN_FIELDS.has(key)) {
      throw new TypeError(`Unknown rain field "${key}". Allowed fields: ${[...RAIN_FIELDS].join(', ')}.`);
    }
  }
  const splashes = input.splashes ?? RAIN_DEFAULTS.splashes;
  if (typeof splashes !== 'boolean') {
    throw new TypeError(`rain.splashes must be true or false, got ${JSON.stringify(splashes)}.`);
  }
  const wetness = input.wetness === undefined || input.wetness === null
    ? null
    : requireRangeNumber('rain.wetness', input.wetness, 0, 1);

  return Object.freeze({
    intensity: requireRangeNumber('rain.intensity', input.intensity ?? RAIN_DEFAULTS.intensity, 0, 1),
    intensityCurve: resolveIntensityCurve(input.intensityCurve),
    density: requireRangeInteger('rain.density', input.density ?? RAIN_DEFAULTS.density, RAIN_LIMITS.minDensity, RAIN_LIMITS.maxDensity),
    volume: input.volume === undefined ? RAIN_DEFAULTS.volume : requireVector('rain.volume', input.volume, 3, RAIN_LIMITS.minVolume, RAIN_LIMITS.maxVolume),
    speed: requireRangeNumber('rain.speed', input.speed ?? RAIN_DEFAULTS.speed, RAIN_LIMITS.minSpeed, RAIN_LIMITS.maxSpeed),
    streakLength: requireRangeNumber('rain.streakLength', input.streakLength ?? RAIN_DEFAULTS.streakLength, RAIN_LIMITS.minLength, RAIN_LIMITS.maxLength),
    streakWidth: requireRangeNumber('rain.streakWidth', input.streakWidth ?? RAIN_DEFAULTS.streakWidth, RAIN_LIMITS.minWidth, RAIN_LIMITS.maxWidth),
    wind: input.wind === undefined ? RAIN_DEFAULTS.wind : requireVector('rain.wind', input.wind, 2, -RAIN_LIMITS.maxWind, RAIN_LIMITS.maxWind),
    color: input.color === undefined ? RAIN_DEFAULTS.color : requireVector('rain.color', input.color, 3, 0, RAIN_LIMITS.maxColor),
    opacity: requireRangeNumber('rain.opacity', input.opacity ?? RAIN_DEFAULTS.opacity, 0, 1),
    splashes,
    splashCount: requireRangeInteger('rain.splashCount', input.splashCount ?? RAIN_DEFAULTS.splashCount, RAIN_LIMITS.minSplashCount, RAIN_LIMITS.maxSplashCount),
    groundHeight: requireRangeNumber('rain.groundHeight', input.groundHeight ?? RAIN_DEFAULTS.groundHeight, -1e4, 1e4),
    wetness,
    seed: requireRangeInteger('rain.seed', input.seed ?? RAIN_DEFAULTS.seed, -2147483647, 2147483647),
  });
}

/** Evaluates rain intensity cleanly at any time, including backward time seeks. */
export function sampleRainIntensity(rain, time = 0) {
  const curve = rain.intensityCurve;
  if (!curve) return rain.intensity;
  const safeTime = Number.isFinite(time) ? time : 0;
  if (safeTime <= curve[0].time) return curve[0].value;
  const last = curve[curve.length - 1];
  if (safeTime >= last.time) return last.value;
  for (let index = 1; index < curve.length; index++) {
    const previous = curve[index - 1];
    const current = curve[index];
    if (safeTime <= current.time) {
      const span = current.time - previous.time;
      const fraction = span > 0 ? (safeTime - previous.time) / span : 0;
      return previous.value + (current.value - previous.value) * fraction;
    }
  }
  return last.value;
}

function nextSeededRandom(state) {
  let mixed = (state + 0x6d2b79f5) | 0;
  mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
  mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
}

/** Deterministic seeded streak buffer (`density * 4` floats in `[0, 1)`). */
export function generateRainSeedData(density, seed) {
  const values = new Float32Array(density * 4);
  let state = (seed | 0) ^ 0x9e3779b9;
  for (let index = 0; index < values.length; index++) {
    state = (state + 0x6d2b79f5) | 0;
    values[index] = nextSeededRandom(state);
  }
  return values;
}

/** Deterministic seeded ground splash buffer (`splashCount * 3` floats in `[0, 1)`). */
export function generateSplashSeedData(splashCount, seed) {
  const values = new Float32Array(splashCount * 3);
  let state = ((seed | 0) + 17) ^ 0x85ebca6b;
  for (let index = 0; index < values.length; index++) {
    state = (state + 0x6d2b79f5) | 0;
    values[index] = nextSeededRandom(state);
  }
  return values;
}

/** Resolves the active rain config from a frame or merged environment, or returns null when absent. */
export function resolveRainConfig(raw) {
  if (!raw) return null;
  return Object.isFrozen(raw) && typeof raw.streakLength === 'number' ? raw : resolveRain(raw);
}
