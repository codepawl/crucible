// Live Time of Day, Weather, Wetness, Color Look, Camera Viewpoints and VFX presets for the web Showcase stage (#3796, #3810).

export const WEATHER_MODES = Object.freeze(['clear', 'mist', 'rain']);

export const BLOOM_RANGE = Object.freeze({ min: 0, max: 150, step: 10, defaultPercent: 100 });

export const VFX_TOGGLES = Object.freeze([
  { id: 'sunRays', label: 'Sun rays' },
  { id: 'glare', label: 'Lens glare' },
  { id: 'puddles', label: 'Puddles' },
  { id: 'grain', label: 'Film grain' },
  { id: 'turntable', label: 'Turntable' },
]);

export const SCENE_VIEWPOINTS = Object.freeze({
  pagoda: [
    { id: 'overview', label: 'Overview', useHome: true },
    { id: 'walkin', label: 'Walk-in', eye: [0.1, 1.7, -1], target: [0, 2, -35], maximumPullback: 1 },
    { id: 'closeup', label: 'Close-up', eye: [0.05, 1.75, -3.2], target: [-1.4, 3.15, -10.7], maximumPullback: 1 },
  ],
  garden: [
    { id: 'overview', label: 'Overview', useHome: true },
    { id: 'walkin', label: 'Walk-in', eye: [-0.39, 2.63, 3.42], target: [0.53, 3.52, -6.8], maximumPullback: 1 },
    { id: 'closeup', label: 'Close-up', eye: [0.19, 3.25, -0.45], target: [0.49, 3.43, -6.8], maximumPullback: 1 },
  ],
  tea: [
    { id: 'overview', label: 'Overview', useHome: true },
    { id: 'walkin', label: 'Walk-in', eye: [-0.13, 0.37, 0.74], target: [-0.01, 0.081, 0.04], maximumPullback: 1 },
    { id: 'closeup', label: 'Close-up', eye: [0.21, 0.32, 0.51], target: [0.04, 0.091, 0], maximumPullback: 1 },
  ],
  hillside: [
    { id: 'overview', label: 'Overview', useHome: true },
    { id: 'walkin', label: 'Walk-in', eye: [0.4, -0.55, -3.6], target: [0, -2.1, -24], maximumPullback: 1 },
    { id: 'closeup', label: 'Close-up', eye: [-0.51, -0.32, -2.2], target: [0.92, -0.87, -9.2], maximumPullback: 1 },
  ],
  koi: [
    { id: 'overview', label: 'Overview', useHome: true },
    { id: 'walkin', label: 'Walk-in', eye: [-0.85, 1.59, -1.37], target: [0, 0.41, -10.1], maximumPullback: 1 },
    { id: 'closeup', label: 'Close-up', eye: [0.48, 1.36, -2.8], target: [0.41, 0.015, -6.45], maximumPullback: 1 },
  ],
  kyoto: [
    { id: 'overview', label: 'Overview', useHome: true },
    { id: 'walkin', label: 'Walk-in', eye: [0.36, 1.68, -4.9], target: [-0.32, 1.86, -19], maximumPullback: 1 },
    { id: 'closeup', label: 'Close-up', eye: [-0.24, 1.53, -5.75], target: [-1.39, 1.74, -8.6], maximumPullback: 1 },
  ],
  airport: [
    { id: 'overview', label: 'Overview', useHome: true },
    { id: 'walkin', label: 'Walk-in', eye: [34, 2.4, 24], target: [0, 3.2, -6] },
    // Far enough back that the engine, gear and livery read together; nearer, the nozzle edge looked like a torn mesh.
    { id: 'closeup', label: 'Close-up', eye: [28.5, 5.0, -6], target: [6, 4.4, -12] },
  ],
  hydro: [
    { id: 'overview', label: 'Overview', useHome: true },
    // Standing on the crest road with the gantry in the middle distance and the reservoir and intake tower to the left:
    // backing away would put the eye out over the basin, so this one never moves.
    { id: 'walkin', label: 'Walk-in', eye: [-75, 40.5, 0], target: [40, 34, 10], maximumPullback: 1 },
    { id: 'closeup', label: 'Close-up', eye: [-22, 5.8, 72], target: [10, 12, 18] },
  ],
  port: [
    { id: 'overview', label: 'Overview', useHome: true },
    { id: 'walkin', label: 'Walk-in', eye: [12, 5.8, -56], target: [52, 6.0, -52] },
    { id: 'closeup', label: 'Close-up', eye: [120, 18, 120], target: [-20, 12, 24] },
  ],
});

// The viewpoints are framed for the wide desktop canvas. The field of view is vertical, so a narrow
// canvas sees less from side to side; the eye backs away along its line of sight until the frame is
// about as wide as the one the shot was framed for, up to a limit. A pose that stands on something
// sets its own lower limit.
export const VIEWPOINT_FRAMED_ASPECT = 1.6;
export const VIEWPOINT_MAXIMUM_PULLBACK = 2.2;

export function fitViewpointToAspect(eye, target, aspect, maximumPullback = VIEWPOINT_MAXIMUM_PULLBACK) {
  if (!Number.isFinite(aspect) || aspect <= 0) {
    throw new TypeError(`fitViewpointToAspect needs the canvas width divided by its height as a positive number, got ${aspect}.`);
  }
  const pullback = Math.min(maximumPullback, Math.max(1, VIEWPOINT_FRAMED_ASPECT / aspect));
  if (pullback === 1) return [...eye];
  return eye.map((value, axis) => target[axis] + (value - target[axis]) * pullback);
}

export const LOOK_PRESETS = Object.freeze([
  { id: '', label: 'Default' },
  { id: 'warm', label: 'Warm' },
  { id: 'cool', label: 'Cool' },
  { id: 'contrast', label: 'Contrast' },
  { id: 'faded', label: 'Faded' },
]);

export const DEFAULT_SCENE_HOURS = Object.freeze({
  pagoda: 16.75,
  garden: 14,
  tea: 10,
  hillside: 17,
  koi: 16,
  kyoto: 16.75,
  airport: 17.75,
  hydro: 16.5,
  port: 18.5,
});

export const TIME_RANGE = Object.freeze({ min: 5, max: 23, step: 0.25 });

const SOLAR_KEYFRAMES = Object.freeze([
  {
    hour: 5.5,
    elevationDegrees: 8,
    azimuthRadians: 1.05,
    keyColor: [2.8, 1.4, 0.8],
    keyIntensity: 1.05,
    fillIntensity: 0.4,
    ambientIntensity: 0.65,
    environmentIntensity: 0.72,
    fogColor: [0.35, 0.28, 0.34],
    fogDensity: 0.00055,
    ambientSky: [0.48, 0.36, 0.44],
    ambientGround: [0.16, 0.14, 0.14],
    ambientMix: 0.55,
    daylight: 0.35,
  },
  {
    hour: 9.0,
    elevationDegrees: 38,
    azimuthRadians: 0.65,
    keyColor: [2.6, 2.5, 2.35],
    keyIntensity: 2.1,
    fillIntensity: 0.65,
    ambientIntensity: 0.9,
    environmentIntensity: 1.05,
    fogColor: [0.62, 0.73, 0.85],
    fogDensity: 0.00035,
    ambientSky: [0.55, 0.72, 0.96],
    ambientGround: [0.24, 0.27, 0.21],
    ambientMix: 0.85,
    daylight: 0.9,
  },
  {
    hour: 13.0,
    elevationDegrees: 64,
    azimuthRadians: 0.15,
    keyColor: [2.7, 2.68, 2.6],
    keyIntensity: 2.35,
    fillIntensity: 0.72,
    ambientIntensity: 1.0,
    environmentIntensity: 1.12,
    fogColor: [0.68, 0.78, 0.88],
    fogDensity: 0.00025,
    ambientSky: [0.62, 0.78, 1.0],
    ambientGround: [0.26, 0.29, 0.23],
    ambientMix: 0.92,
    daylight: 1.0,
  },
  {
    hour: 17.75,
    elevationDegrees: 14,
    azimuthRadians: -0.78,
    keyColor: [3.6, 1.75, 0.75],
    keyIntensity: 1.45,
    fillIntensity: 0.45,
    ambientIntensity: 0.65,
    environmentIntensity: 0.9,
    fogColor: [0.46, 0.3, 0.22],
    fogDensity: 0.00032,
    ambientSky: [0.46, 0.42, 0.55],
    ambientGround: [0.18, 0.14, 0.12],
    ambientMix: 0.45,
    daylight: 0.4,
  },
  {
    hour: 19.5,
    elevationDegrees: 4,
    azimuthRadians: -1.15,
    keyColor: [1.55, 1.9, 2.8],
    keyIntensity: 0.85,
    fillIntensity: 0.52,
    ambientIntensity: 0.68,
    environmentIntensity: 0.75,
    fogColor: [0.14, 0.19, 0.28],
    fogDensity: 0.00055,
    ambientSky: [0.14, 0.2, 0.34],
    ambientGround: [0.06, 0.07, 0.1],
    ambientMix: 0.35,
    daylight: 0.12,
  },
  {
    hour: 22.5,
    elevationDegrees: 22,
    azimuthRadians: -2.1,
    keyColor: [0.9, 1.25, 2.1],
    keyIntensity: 0.45,
    fillIntensity: 0.28,
    ambientIntensity: 0.38,
    environmentIntensity: 0.42,
    fogColor: [0.06, 0.08, 0.14],
    fogDensity: 0.00045,
    ambientSky: [0.06, 0.09, 0.18],
    ambientGround: [0.03, 0.03, 0.05],
    ambientMix: 0.2,
    daylight: 0.04,
  },
]);

const NEUTRAL_FILL_COLOR = Object.freeze([[0.58, 0.72, 0.98], [0.55, 0.65, 0.82]]);

function lerpNumber(startValue, endValue, factor) {
  return startValue + (endValue - startValue) * factor;
}

function lerpRgb(startColor, endColor, factor) {
  return [
    lerpNumber(startColor[0], endColor[0], factor),
    lerpNumber(startColor[1], endColor[1], factor),
    lerpNumber(startColor[2], endColor[2], factor),
  ];
}

function sampleSolarKeyframe(hour) {
  const clampedHour = Math.min(TIME_RANGE.max, Math.max(TIME_RANGE.min, hour));
  for (let frameIndex = 0; frameIndex < SOLAR_KEYFRAMES.length - 1; frameIndex++) {
    const startFrame = SOLAR_KEYFRAMES[frameIndex];
    const endFrame = SOLAR_KEYFRAMES[frameIndex + 1];
    if (clampedHour <= endFrame.hour) {
      const span = endFrame.hour - startFrame.hour;
      const factor = span > 0 ? (clampedHour - startFrame.hour) / span : 0;
      const elevationRadians = (lerpNumber(startFrame.elevationDegrees, endFrame.elevationDegrees, factor) * Math.PI) / 180;
      const azimuthRadians = lerpNumber(startFrame.azimuthRadians, endFrame.azimuthRadians, factor);
      const horizontalRadius = Math.cos(elevationRadians);
      return {
        lightDirection: [
          Number((horizontalRadius * Math.sin(azimuthRadians)).toFixed(4)),
          Number(Math.sin(elevationRadians).toFixed(4)),
          Number((horizontalRadius * Math.cos(azimuthRadians)).toFixed(4)),
        ],
        keyColor: lerpRgb(startFrame.keyColor, endFrame.keyColor, factor),
        keyIntensity: Number(lerpNumber(startFrame.keyIntensity, endFrame.keyIntensity, factor).toFixed(3)),
        fillIntensity: Number(lerpNumber(startFrame.fillIntensity, endFrame.fillIntensity, factor).toFixed(3)),
        ambientIntensity: Number(lerpNumber(startFrame.ambientIntensity, endFrame.ambientIntensity, factor).toFixed(3)),
        environmentIntensity: Number(lerpNumber(startFrame.environmentIntensity, endFrame.environmentIntensity, factor).toFixed(3)),
        fogColor: lerpRgb(startFrame.fogColor, endFrame.fogColor, factor),
        fogDensity: Number(lerpNumber(startFrame.fogDensity, endFrame.fogDensity, factor).toFixed(6)),
        ambientSky: lerpRgb(startFrame.ambientSky, endFrame.ambientSky, factor),
        ambientGround: lerpRgb(startFrame.ambientGround, endFrame.ambientGround, factor),
        ambientMix: Number(lerpNumber(startFrame.ambientMix, endFrame.ambientMix, factor).toFixed(3)),
        daylight: Number(lerpNumber(startFrame.daylight, endFrame.daylight, factor).toFixed(3)),
      };
    }
  }
  const lastFrame = SOLAR_KEYFRAMES[SOLAR_KEYFRAMES.length - 1];
  const elevationRadians = (lastFrame.elevationDegrees * Math.PI) / 180;
  const horizontalRadius = Math.cos(elevationRadians);
  return {
    lightDirection: [
      Number((horizontalRadius * Math.sin(lastFrame.azimuthRadians)).toFixed(4)),
      Number(Math.sin(elevationRadians).toFixed(4)),
      Number((horizontalRadius * Math.cos(lastFrame.azimuthRadians)).toFixed(4)),
    ],
    keyColor: [...lastFrame.keyColor],
    keyIntensity: lastFrame.keyIntensity,
    fillIntensity: lastFrame.fillIntensity,
    ambientIntensity: lastFrame.ambientIntensity,
    environmentIntensity: lastFrame.environmentIntensity,
    fogColor: [...lastFrame.fogColor],
    fogDensity: lastFrame.fogDensity,
    ambientSky: [...lastFrame.ambientSky],
    ambientGround: [...lastFrame.ambientGround],
    ambientMix: lastFrame.ambientMix,
    daylight: lastFrame.daylight,
  };
}

/** Formats a decimal hour in [0, 24] into a 24-hour clock label such as "17:45". */
export function formatClockHour(hours) {
  if (typeof hours !== 'number' || !Number.isFinite(hours) || hours < 0 || hours > 24) {
    throw new RangeError(`formatClockHour expects a finite hour from 0 to 24, got ${JSON.stringify(hours)}.`);
  }
  const totalMinutes = Math.round(hours * 60);
  const wholeHours = Math.floor(totalMinutes / 60) % 24;
  const remainderMinutes = totalMinutes % 60;
  return `${String(wholeHours).padStart(2, '0')}:${String(remainderMinutes).padStart(2, '0')}`;
}

const POST_STEP_KEYS = Object.freeze([
  'distortion',
  'flash',
  'colorBalance',
  'colorCorrection',
  'sunRays',
  'glare',
  'lensDistortion',
  'stylize',
  'composite',
  'localToneMapping',
  'autoExposure',
  'chromaticAberration',
  'scanlines',
]);

function hasPostStepEffects(effects) {
  return Boolean(effects) && POST_STEP_KEYS.some(key => effects[key] !== undefined);
}

function hasCameraEffects(effects) {
  return Number(effects?.depthOfField?.blur ?? 0) > 0;
}

/** Creates the default atmosphere and VFX state for a showcase scene identifier. */
export function createAtmosphereState(sceneId, baseEffects = {}) {
  return {
    useSceneTime: true,
    hour: DEFAULT_SCENE_HOURS[sceneId] ?? 16,
    weather: 'clear',
    wetness: 0,
    look: '',
    bloom: BLOOM_RANGE.defaultPercent,
    sunRays: Boolean(baseEffects?.sunRays),
    glare: Boolean(baseEffects?.glare),
    puddles: false,
    grain: false,
    turntable: false,
  };
}

/** Resolves live Crucible environment, post effects, and addon flags from base scene data and controls. */
export function resolveShowcaseAtmosphere(baseEnvironment = {}, baseMap = null, state = {}, baseEffects = {}) {
  const weather = WEATHER_MODES.includes(state.weather) ? state.weather : 'clear';
  const wetness = typeof state.wetness === 'number' && Number.isFinite(state.wetness)
    ? Math.min(1, Math.max(0, state.wetness))
    : 0;
  const look = typeof state.look === 'string' && state.look ? state.look : null;
  const useSceneTime = state.useSceneTime !== false;
  const bloom = typeof state.bloom === 'number' && Number.isFinite(state.bloom)
    ? Math.min(BLOOM_RANGE.max, Math.max(BLOOM_RANGE.min, state.bloom))
    : BLOOM_RANGE.defaultPercent;
  const sunRays = state.sunRays === true;
  const glare = state.glare === true;
  const puddles = state.puddles === true;
  const grain = state.grain === true;
  const turntable = state.turntable === true;

  const baseSunRays = Boolean(baseEffects?.sunRays);
  const baseGlare = Boolean(baseEffects?.glare);
  const isUntouchedDefault = (
    useSceneTime
    && weather === 'clear'
    && wetness === 0
    && !look
    && bloom === BLOOM_RANGE.defaultPercent
    && sunRays === baseSunRays
    && glare === baseGlare
    && !puddles
    && !grain
    && !turntable
  );
  if (isUntouchedDefault) {
    return {
      environment: { ...baseEnvironment, ...(baseMap ? { map: baseMap } : {}) },
      effects: { ...(baseEffects ?? {}) },
      needsAnimation: false,
      needsRainAddon: false,
      needsLookAddon: Boolean(baseEnvironment.look),
      needsCameraEffectsAddon: hasCameraEffects(baseEffects),
      needsPostStepsAddon: hasPostStepEffects(baseEffects),
    };
  }

  const nextEnvironment = { ...baseEnvironment };
  let nextMap = baseMap;

  if (!useSceneTime && typeof state.hour === 'number' && Number.isFinite(state.hour)) {
    const solar = sampleSolarKeyframe(state.hour);
    nextEnvironment.lightDirection = solar.lightDirection;
    nextEnvironment.keyColor = solar.keyColor;
    nextEnvironment.keyIntensity = solar.keyIntensity;
    nextEnvironment.fillColor = NEUTRAL_FILL_COLOR.map(channel => [...channel]);
    nextEnvironment.fillIntensity = solar.fillIntensity;
    nextEnvironment.ambientIntensity = solar.ambientIntensity;
    nextEnvironment.ambientColor = { sky: solar.ambientSky, ground: solar.ambientGround };
    nextEnvironment.ambientMix = solar.ambientMix;
    nextEnvironment.skyTop = solar.ambientSky;
    nextEnvironment.skyBottom = solar.fogColor;
    nextEnvironment.daylight = solar.daylight;
    nextEnvironment.fogColor = solar.fogColor;
    nextEnvironment.fogDensity = solar.fogDensity;
    if (Array.isArray(nextEnvironment.spotLights) && solar.daylight > 0.45) {
      nextEnvironment.spotLights = nextEnvironment.spotLights.map(spot => ({
        ...spot,
        intensity: (spot.intensity ?? 0) * 0.1,
      }));
    }
    if (baseMap) {
      nextMap = { ...baseMap, intensity: solar.environmentIntensity };
    }
  }

  const baseFogDensity = nextEnvironment.fogDensity ?? 0.00025;
  if (weather === 'mist') {
    nextEnvironment.fogDensity = Number(Math.max(baseFogDensity * 2.6, 0.0014).toFixed(6));
    nextEnvironment.fogColor = lerpRgb(nextEnvironment.fogColor ?? [0.55, 0.62, 0.72], [0.68, 0.74, 0.82], 0.45);
    nextEnvironment.rain = null;
  } else if (weather === 'rain') {
    const effectiveWetness = Math.max(wetness, 0.75);
    nextEnvironment.fogDensity = Number(Math.max(baseFogDensity * 1.9, 0.00085).toFixed(6));
    nextEnvironment.fogColor = lerpRgb(nextEnvironment.fogColor ?? [0.22, 0.28, 0.36], [0.18, 0.23, 0.32], 0.45);
    nextEnvironment.wetness = effectiveWetness;
    nextEnvironment.rain = { intensity: 0.8, wetness: effectiveWetness };
  } else {
    nextEnvironment.rain = null;
  }

  if (puddles) {
    nextEnvironment.puddles = { coverage: 0.8, from: 'height' };
    nextEnvironment.wetness = Math.max(nextEnvironment.wetness ?? 0, wetness, 0.72);
  } else {
    nextEnvironment.puddles = null;
    if (wetness > 0) {
      nextEnvironment.wetness = Math.max(nextEnvironment.wetness ?? 0, wetness);
    } else if (weather !== 'rain') {
      nextEnvironment.wetness = 0;
    }
  }

  nextEnvironment.look = look;
  if (nextMap) nextEnvironment.map = nextMap;

  const nextEffects = { ...(baseEffects ?? {}) };
  delete nextEffects.sunRays;
  delete nextEffects.glare;

  if (bloom !== BLOOM_RANGE.defaultPercent) {
    const baseBloom = (baseEffects && typeof baseEffects.bloom === 'object' && baseEffects.bloom !== null)
      ? baseEffects.bloom
      : { strength: 0.25, threshold: 1.0, radius: 1.1 };
    nextEffects.bloom = {
      ...baseBloom,
      strength: Number(((baseBloom.strength ?? 0.25) * (bloom / 100)).toFixed(3)),
    };
  }
  if (sunRays) {
    nextEffects.sunRays = baseEffects?.sunRays ? { ...baseEffects.sunRays } : { intensity: 0.45, spread: 0.72 };
  }
  if (glare) {
    nextEffects.glare = baseEffects?.glare ? { ...baseEffects.glare } : { streaks: 0.85, count: 6, angle: 15, fogGlow: 0.35, threshold: 0.9, size: 0.3 };
  }
  if (grain) {
    nextEffects.grain = Math.max(baseEffects?.grain ?? 0, 0.05);
    nextEffects.vignette = Math.max(baseEffects?.vignette ?? 0, 0.34);
  }

  return {
    environment: nextEnvironment,
    effects: nextEffects,
    needsAnimation: weather === 'rain' || grain || turntable,
    needsRainAddon: weather === 'rain',
    needsLookAddon: Boolean(look || baseEnvironment.look),
    needsCameraEffectsAddon: hasCameraEffects(nextEffects),
    needsPostStepsAddon: sunRays || glare || hasPostStepEffects(nextEffects),
  };
}
