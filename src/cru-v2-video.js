import { dipHalfBrightness, filmTimelineDuration, filmTimelineShotStarts, sampleFilmTimeline } from './film-timeline.js';

// Multi-shot .cru v2 video evaluator: extends timeline.shots with per-shot 2D/3D/hybrid mode,
// camera transitions, stage lighting/look overrides, node visibility overrides, and structured overlays.

export const VALID_SHOT_MODES = Object.freeze(['3d', '2d', 'hybrid']);
export const VALID_TRANSITIONS = Object.freeze(['cut', 'crossfade', 'dip']);
export const ASPECT_RATIOS = Object.freeze({
  '16:9': Object.freeze({ width: 1280, height: 720, ratio: 16 / 9 }),
  '9:16': Object.freeze({ width: 720, height: 1280, ratio: 9 / 16 }),
  '1:1': Object.freeze({ width: 1080, height: 1080, ratio: 1 }),
});

function isFiniteTriple(value) {
  return Array.isArray(value) && value.length === 3 && value.every(item => typeof item === 'number' && Number.isFinite(item));
}

function clamp(value, lower, upper) {
  return Math.max(lower, Math.min(upper, value));
}

function smoothstep(edge0, edge1, value) {
  if (edge1 <= edge0) return 1;
  const normalized = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return normalized * normalized * (3 - 2 * normalized);
}

function mixNumber(first, second, weight) {
  return first + (second - first) * weight;
}

function mixTriple(first, second, weight) {
  return [
    mixNumber(first[0], second[0], weight),
    mixNumber(first[1], second[1], weight),
    mixNumber(first[2], second[2], weight),
  ];
}

function interpolateCamera(firstCamera, secondCamera, weight) {
  const blendedFov = mixNumber(firstCamera.fov ?? 42, secondCamera.fov ?? 42, weight);
  return {
    ...firstCamera,
    ...secondCamera,
    eye: mixTriple(firstCamera.eye, secondCamera.eye, weight),
    target: mixTriple(firstCamera.target, secondCamera.target, weight),
    up: mixTriple(firstCamera.up ?? [0, 1, 0], secondCamera.up ?? [0, 1, 0], weight),
    fov: blendedFov,
  };
}

export function resolveCruVideoAspect(recipe) {
  const aspectKey = recipe?.timeline?.aspect;
  if (aspectKey && Object.hasOwn(ASPECT_RATIOS, aspectKey)) return ASPECT_RATIOS[aspectKey];
  return ASPECT_RATIOS['16:9'];
}

export function validateCruVideo(recipe) {
  const problems = [];
  if (!recipe || typeof recipe !== 'object') {
    return { ok: false, problems: [{ path: 'recipe', message: 'Recipe must be an object.' }] };
  }
  const timeline = recipe.timeline;
  if (!timeline || !Array.isArray(timeline.shots) || timeline.shots.length === 0) {
    return { ok: false, problems: [{ path: 'timeline.shots', message: 'Video timeline requires at least one shot.' }] };
  }
  if (timeline.aspect !== undefined && !Object.hasOwn(ASPECT_RATIOS, timeline.aspect)) {
    problems.push({ path: 'timeline.aspect', message: 'timeline.aspect must be 16:9, 9:16, or 1:1.' });
  }
  const nodeIds = new Set((recipe.nodes ?? []).map(node => node.id));
  timeline.shots.forEach((shot, index) => {
    const duration = Number(shot?.duration);
    if (!Number.isFinite(duration) || duration <= 0) {
      problems.push({ path: `timeline.shots[${index}].duration`, message: `Shot ${index + 1} duration must be a positive number.` });
    }
    if (shot?.mode !== undefined && !VALID_SHOT_MODES.includes(shot.mode)) {
      problems.push({ path: `timeline.shots[${index}].mode`, message: `Shot ${index + 1} mode must be 3d, 2d, or hybrid.` });
    }
    if (shot?.transition !== undefined && !VALID_TRANSITIONS.includes(shot.transition)) {
      problems.push({ path: `timeline.shots[${index}].transition`, message: `Shot ${index + 1} transition must be cut, crossfade, or dip.` });
    }
    const camera = shot?.camera ?? recipe.camera;
    if (!camera || !isFiniteTriple(camera.eye) || !isFiniteTriple(camera.target)) {
      problems.push({ path: `timeline.shots[${index}].camera`, message: `Shot ${index + 1} needs valid eye and target [x, y, z] triples.` });
    }
    for (const hiddenId of shot?.stageOverride?.hiddenNodes ?? []) {
      if (nodeIds.size > 0 && !nodeIds.has(hiddenId)) {
        problems.push({ path: `timeline.shots[${index}].stageOverride.hiddenNodes`, message: `Unknown node "${hiddenId}" in hiddenNodes.` });
      }
    }
  });
  return { ok: problems.length === 0, problems };
}

function resolveTransitionDuration(shot, shotIndex) {
  const transitionKind = shot.transition ?? 'cut';
  if (transitionKind === 'cut' || shotIndex === 0) return 0;
  const shotDuration = Math.max(1e-4, Number(shot.duration ?? 0));
  return clamp(Number(shot.transitionDuration ?? 0.25), 0, shotDuration * 0.48);
}

function incomingDipBrightness(transitionKind, transitionDuration, shotTime) {
  if (transitionKind !== 'dip' || transitionDuration <= 0) return 1;
  return dipHalfBrightness(shotTime, transitionDuration);
}

// The fade-out half is half the dip window, but never longer than the outgoing shot itself.
function outgoingDipBrightness(nextShot, nextShotIndex, secondsUntilCut, outgoingDuration) {
  if (!nextShot || nextShot.transition !== 'dip') return 1;
  const nextDuration = resolveTransitionDuration(nextShot, nextShotIndex);
  if (nextDuration <= 0) return 1;
  return dipHalfBrightness(secondsUntilCut, Math.min(nextDuration, outgoingDuration * 2));
}

export function sampleCruVideo(recipe, requestedTime = 0) {
  const timeline = recipe?.timeline;
  if (!timeline?.shots?.length) {
    throw new RangeError('sampleCruVideo requires recipe.timeline.shots.');
  }
  const totalDuration = filmTimelineDuration(timeline);
  const clampedTime = clamp(Number(requestedTime) || 0, 0, totalDuration);
  const starts = filmTimelineShotStarts(timeline);
  const baseSample = sampleFilmTimeline(timeline, recipe, clampedTime);
  const shotIndex = baseSample.shotIndex;
  const shot = timeline.shots[shotIndex];
  const shotStart = starts[shotIndex].start;
  const shotDuration = Math.max(1e-4, Number(shot.duration ?? 0));
  const shotTime = baseSample.shotTime;
  const localProgress = shotTime / shotDuration;

  const transitionKind = shot.transition ?? 'cut';
  const transitionDuration = resolveTransitionDuration(shot, shotIndex);
  const transitionMix = transitionDuration > 0 && shotTime < transitionDuration
    ? smoothstep(0, transitionDuration, shotTime)
    : 1;

  const previousShot = shotIndex > 0 ? timeline.shots[shotIndex - 1] : null;
  const targetCamera = { ...recipe.camera, ...(baseSample.camera ?? {}), ...(shot.camera ?? {}) };
  const previousCamera = previousShot
    ? { ...recipe.camera, ...(previousShot.camera ?? {}) }
    : targetCamera;
  const resolvedCamera = transitionKind === 'crossfade' && transitionMix < 1
    ? interpolateCamera(previousCamera, targetCamera, transitionMix)
    : targetCamera;

  const override = shot.stageOverride ?? {};
  const environment = {
    ...(recipe.environment ?? {}),
    ...(override.look ? { look: override.look } : {}),
    ...(override.background ? { background: override.background } : {}),
  };
  const dipFade = Math.min(
    baseSample.brightness,
    incomingDipBrightness(transitionKind, transitionDuration, shotTime),
    outgoingDipBrightness(timeline.shots[shotIndex + 1], shotIndex + 1, shotDuration - shotTime, shotDuration),
  );

  return {
    time: clampedTime,
    duration: totalDuration,
    aspect: resolveCruVideoAspect(recipe),
    shotIndex,
    shotStart,
    shotTime,
    shotDuration,
    localProgress,
    shot,
    mode: shot.mode ?? 'hybrid',
    motionTime: baseSample.motionTime,
    camera: resolvedCamera,
    environment,
    background: override.background ?? recipe.environment?.background ?? '#111114',
    exposure: override.exposure ?? recipe.environment?.exposure ?? 1,
    opacityMultiplier: clamp(dipFade, 0, 1),
    transition: {
      kind: transitionKind,
      mix: transitionMix,
      fromShotIndex: transitionMix < 1 ? shotIndex - 1 : shotIndex,
    },
    hiddenNodes: new Set(override.hiddenNodes ?? []),
    nodeOverrides: override.nodeOverrides ?? {},
    overlays: shot.overlays ?? [],
  };
}
