// A recipe timeline: shots played one after another over the recipe's motion clock. Plain data and plain functions with
// no engine imports, so the MCP server (render jobs) and the scene (recipe validation) share one definition.
// Not a video sequence editor: no layers and no clip trimming. A shot starts with a hard cut unless it names a transition:
// a dip through a colour (black by default) or a crossfade from the live outgoing shot.

import { volumeMoves } from './motion-hint.js';
import { FILM_OVERLAY_LIMITS, activeOverlaysAt, normalizeShotOverlays } from './film-overlays.js';
import { FILM_LOOK_PRESET_IDS, filmLookPreset } from './film-look-presets.js';

export const FILM_TIMELINE_LIMITS = Object.freeze({
  maxShots: 64, maxTotalSeconds: 60, minShotSeconds: 0.1, maxShotSeconds: 30, maxDipSeconds: 4, maxMotionStart: 3600,
  minTransitionSeconds: 0.05, maxCrossfadeSeconds: 4, defaultTransitionSeconds: 0.5,
  maxMarkers: 256, maxBeatsPerMinute: 400,
  maxHiddenNodesPerShot: 64, minExposure: 0.01, maxExposure: 16,
});

const SHOT_NAME_PATTERN = /^[A-Za-z0-9_-]{1,24}$/;
// A running sum of shot lengths can overshoot the motion by float rounding, as agent-motion-bake.js allows.
const MOTION_END_TOLERANCE = 1e-9;
// A frame time such as 9 / 30 = 0.3 can sit a hair below the running sum 0.1 + 0.2; it still belongs to the later shot, as
// videoFrameCount counts it.
const SHOT_BOUNDARY_TOLERANCE = 1e-9;
const SHOT_FIELDS = ['name', 'duration', 'endAt', 'motionStart', 'camera', 'dip', 'transition', 'focusDistance', 'blur', 'overlays', 'mode', 'stageOverride'];
const STAGE_OVERRIDE_FIELDS = ['look', 'background', 'exposure', 'hiddenNodes'];
const BACKGROUND_PATTERN = /^#[0-9a-fA-F]{6}$/;
export const FILM_SHOT_MODES = Object.freeze(['3d', '2d', 'hybrid']);
const DEFAULT_SHOT_MODE = 'hybrid';
export const FILM_TIMELINE_ASPECTS = Object.freeze(['16:9', '9:16', '1:1']);
export const FILM_TRANSITION_KINDS = Object.freeze(['cut', 'dip', 'crossfade']);
export const FILM_TRANSITION_EASINGS = Object.freeze(['linear', 'smooth']);
// A dip has always ramped linearly, so linear stays its default and a dip written as `dip: n` keeps its bytes.
const DEFAULT_EASING = Object.freeze({ dip: 'linear', crossfade: 'smooth' });
const MAX_FOCUS_DISTANCE = 100000;
const MARKER_NAME_PATTERN = SHOT_NAME_PATTERN;
// A shot written with both `duration` and `endAt` (an exported recipe keeps both) must agree to a microsecond.
const END_AT_AGREEMENT_TOLERANCE = 1e-6;

function plainObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new TypeError(`${label} must be a plain object.`);
  }
}

function rejectUnknownKeys(value, allowed, label) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new TypeError(`${label} has unsupported field ${JSON.stringify(key.slice(0, 48))}. Use ${allowed.join(', ')}.`);
  }
}

function numberBetween(value, minimum, maximum, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw new RangeError(`${label} must be a number from ${minimum} to ${maximum}.`);
  }
  return value;
}

function hasAnimatedScene(recipe) {
  return Boolean(recipe?.motion || recipe?.physics || recipe?.cloth || recipe?.environment?.localVolumes?.some(volumeMoves));
}

function checkedMarkerList(markers) {
  if (!Array.isArray(markers)) throw new TypeError('timeline.markers must be a list of { name, time }.');
  return markers.map((marker, index) => {
    plainObject(marker, `Marker ${index}`);
    rejectUnknownKeys(marker, ['name', 'time'], `Marker ${index}`);
    if (typeof marker.name !== 'string' || !MARKER_NAME_PATTERN.test(marker.name)) {
      throw new TypeError(`Marker ${index} name must be 1 to 24 letters, digits, - or _.`);
    }
    return { name: marker.name, time: numberBetween(marker.time, 0, FILM_TIMELINE_LIMITS.maxTotalSeconds, `Marker ${marker.name} time`) };
  });
}

/** The markers a beat grid stands for: `beat-0`, `beat-1` ... at offset + index * 60 / bpm seconds. */
export function beatGridMarkers(beatGrid) {
  plainObject(beatGrid, 'timeline.beatGrid');
  rejectUnknownKeys(beatGrid, ['bpm', 'offset', 'count'], 'timeline.beatGrid');
  const bpm = numberBetween(beatGrid.bpm, 1, FILM_TIMELINE_LIMITS.maxBeatsPerMinute, 'timeline.beatGrid bpm');
  const offset = beatGrid.offset === undefined ? 0 : numberBetween(beatGrid.offset, 0, FILM_TIMELINE_LIMITS.maxTotalSeconds, 'timeline.beatGrid offset');
  const count = numberBetween(beatGrid.count, 1, FILM_TIMELINE_LIMITS.maxMarkers, 'timeline.beatGrid count');
  if (!Number.isInteger(count)) throw new RangeError('timeline.beatGrid count must be a whole number.');
  const beats = [];
  for (let index = 0; index < count; index += 1) beats.push({ name: `beat-${index}`, time: offset + index * 60 / bpm });
  return beats.filter(beat => beat.time <= FILM_TIMELINE_LIMITS.maxTotalSeconds);
}

/** Named cue times: the listed `markers` and the beats of `beatGrid`, by name, sorted by time. */
export function filmTimelineMarkers(timeline) {
  const listed = timeline.markers ? checkedMarkerList(timeline.markers) : [];
  const beats = timeline.beatGrid ? beatGridMarkers(timeline.beatGrid) : [];
  const all = [...listed, ...beats];
  if (all.length > FILM_TIMELINE_LIMITS.maxMarkers) {
    throw new RangeError(`The timeline has ${all.length} markers; the most is ${FILM_TIMELINE_LIMITS.maxMarkers}.`);
  }
  const byName = new Map();
  for (const marker of all) {
    if (byName.has(marker.name)) throw new RangeError(`Marker name ${marker.name} is used twice.`);
    byName.set(marker.name, marker.time);
  }
  return byName;
}

function shotDuration(shot, markers, startSeconds) {
  if (shot.endAt === undefined) return numberBetween(shot.duration, FILM_TIMELINE_LIMITS.minShotSeconds, FILM_TIMELINE_LIMITS.maxShotSeconds, `Shot ${shot.name} duration`);
  if (!markers.has(shot.endAt)) {
    const known = [...markers.keys()].slice(0, 8).join(', ') || 'none; add timeline.markers or timeline.beatGrid';
    throw new RangeError(`Shot ${shot.name} endAt names marker ${JSON.stringify(String(shot.endAt).slice(0, 48))}, which does not exist. Known markers: ${known}.`);
  }
  const duration = markers.get(shot.endAt) - startSeconds;
  if (shot.duration !== undefined && !(Math.abs(shot.duration - duration) <= END_AT_AGREEMENT_TOLERANCE)) {
    throw new RangeError(`Shot ${shot.name} sets duration ${shot.duration} but endAt ${shot.endAt} makes it ${duration}. Give one of them.`);
  }
  return numberBetween(duration, FILM_TIMELINE_LIMITS.minShotSeconds, FILM_TIMELINE_LIMITS.maxShotSeconds, `Shot ${shot.name} duration up to marker ${shot.endAt}`);
}

function checkedMode(shot) {
  if (!FILM_SHOT_MODES.includes(shot.mode)) {
    throw new TypeError(`Shot ${shot.name} mode must be one of ${FILM_SHOT_MODES.join(', ')}. It only says which layers the editor shows; the 3D frame renders the same.`);
  }
  return shot.mode;
}

function checkedHiddenNodes(list, label, recipe) {
  const limit = FILM_TIMELINE_LIMITS.maxHiddenNodesPerShot;
  if (!Array.isArray(list) || list.length > limit) throw new TypeError(`${label} hiddenNodes must be a list of at most ${limit} node ids.`);
  const knownIds = (recipe?.nodes ?? []).map(node => node.id);
  const known = new Set(knownIds);
  const seen = new Set();
  for (const id of list) {
    if (typeof id !== 'string' || id.length < 1 || id.length > FILM_OVERLAY_LIMITS.maxTargetIdCharacters) {
      throw new TypeError(`${label} hiddenNodes holds node ids of 1 to ${FILM_OVERLAY_LIMITS.maxTargetIdCharacters} characters.`);
    }
    if (seen.has(id)) throw new RangeError(`${label} hiddenNodes lists node ${JSON.stringify(id)} twice. List each node once.`);
    seen.add(id);
    if (known.size > 0 && !known.has(id)) {
      throw new RangeError(`${label} hiddenNodes names node ${JSON.stringify(id.slice(0, 48))}, which the scene does not have. Use a node id from scene_inspect${knownIds.length ? `, such as ${knownIds.slice(0, 8).join(', ')}` : ''}.`);
    }
  }
  return [...list];
}

function isEmptyPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0;
}

/** The canonical { look?, background?, exposure?, hiddenNodes? } of a shot's `stageOverride`, or null when it sets nothing. */
function checkedStageOverride(shot, recipe) {
  const label = `Shot ${shot.name} stageOverride`;
  const given = shot.stageOverride;
  plainObject(given, label);
  // Studio saves an empty nodeOverrides object beside the fields it uses; an empty one says nothing, so it is read as absent.
  const emptyNodeOverrides = isEmptyPlainObject(given.nodeOverrides);
  if (Object.hasOwn(given, 'nodeOverrides') && !emptyNodeOverrides) {
    throw new TypeError(`${label} nodeOverrides is not supported: nothing renders it. Use ${STAGE_OVERRIDE_FIELDS.join(', ')}.`);
  }
  for (const key of Object.keys(given)) {
    if (key === 'nodeOverrides' && emptyNodeOverrides) continue;
    if (!STAGE_OVERRIDE_FIELDS.includes(key)) throw new TypeError(`${label} has unsupported field ${JSON.stringify(key.slice(0, 48))}. Use ${STAGE_OVERRIDE_FIELDS.join(', ')}.`);
  }
  const canonical = {};
  if (given.look !== undefined) {
    if (!FILM_LOOK_PRESET_IDS.includes(given.look)) throw new RangeError(`${label} look must be one of ${FILM_LOOK_PRESET_IDS.join(', ')}.`);
    canonical.look = given.look;
  }
  if (given.background !== undefined) {
    if (typeof given.background !== 'string' || !BACKGROUND_PATTERN.test(given.background)) throw new TypeError(`${label} background must be a colour written #rrggbb.`);
    canonical.background = given.background.toLowerCase();
  }
  if (given.exposure !== undefined) {
    canonical.exposure = numberBetween(given.exposure, FILM_TIMELINE_LIMITS.minExposure, FILM_TIMELINE_LIMITS.maxExposure, `${label} exposure`);
  }
  if (given.hiddenNodes !== undefined) {
    const hiddenNodes = checkedHiddenNodes(given.hiddenNodes, label, recipe);
    if (hiddenNodes.length > 0) canonical.hiddenNodes = hiddenNodes;
  }
  return Object.keys(canonical).length > 0 ? canonical : null;
}

function transitionColour(color, label) {
  if (!Array.isArray(color) || color.length !== 3) throw new TypeError(`${label} color must be linear RGB [r, g, b], each 0 to 1.`);
  return color.map((channel, channelIndex) => numberBetween(channel, 0, 1, `${label} color[${channelIndex}]`));
}

/** The canonical { kind, duration, easing, color? } of a shot's `transition`, or null for a hard cut. */
function checkedTransition(shot, index) {
  if (shot.transition === undefined) return null;
  const label = `Shot ${shot.name} transition`;
  if (shot.dip !== undefined) {
    throw new RangeError(`Shot ${shot.name} sets both dip and transition. Keep one: dip: ${shot.dip} or transition: { kind: "dip", duration: ${shot.dip} }.`);
  }
  const given = typeof shot.transition === 'string' ? { kind: shot.transition } : shot.transition;
  plainObject(given, label);
  rejectUnknownKeys(given, ['kind', 'duration', 'easing', 'color'], label);
  if (!FILM_TRANSITION_KINDS.includes(given.kind)) throw new TypeError(`${label} kind must be one of ${FILM_TRANSITION_KINDS.join(', ')}.`);
  if (given.kind === 'cut') {
    if (Object.keys(given).length > 1) throw new TypeError(`${label} cut takes no duration, easing or color; leave the transition out for a cut.`);
    return null;
  }
  if (given.kind === 'crossfade' && index === 0) {
    throw new RangeError(`Shot ${shot.name} is the first shot, so a crossfade has nothing to fade from. Use dip to fade in, or leave the transition out.`);
  }
  const maximum = given.kind === 'dip' ? FILM_TIMELINE_LIMITS.maxDipSeconds : FILM_TIMELINE_LIMITS.maxCrossfadeSeconds;
  const duration = given.duration === undefined ? FILM_TIMELINE_LIMITS.defaultTransitionSeconds
    : numberBetween(given.duration, FILM_TIMELINE_LIMITS.minTransitionSeconds, maximum, `${label} duration`);
  const easing = given.easing === undefined ? DEFAULT_EASING[given.kind] : given.easing;
  if (!FILM_TRANSITION_EASINGS.includes(easing)) throw new TypeError(`${label} easing must be one of ${FILM_TRANSITION_EASINGS.join(', ')}.`);
  const canonical = { kind: given.kind, duration, easing };
  if (given.color !== undefined) {
    if (given.kind !== 'dip') throw new TypeError(`${label} color applies to a dip only.`);
    const color = transitionColour(given.color, label);
    if (color.some(channel => channel !== 0)) canonical.color = color;
  }
  return canonical;
}

/** The dip of a shot as { duration, easing, color } (color null for black), whether it was written as `dip: n` or as a dip transition; null when it has none. */
export function dipOf(shot) {
  if (shot.dip !== undefined) return { duration: shot.dip, easing: 'linear', color: null };
  if (shot.transition?.kind === 'dip') return { duration: shot.transition.duration, easing: shot.transition.easing, color: shot.transition.color ?? null };
  return null;
}

function crossfadeOf(shot) {
  return shot.transition?.kind === 'crossfade' ? shot.transition : null;
}

function checkCrossfadeFits(result, duration, previousMotionEnd, recipe) {
  const { duration: fadeSeconds } = result.transition;
  if (fadeSeconds > duration) {
    throw new RangeError(`Shot ${result.name} crossfade lasts ${fadeSeconds} s but the shot lasts ${duration} s. Shorten the crossfade or lengthen the shot.`);
  }
  const motion = recipe?.motion;
  if (hasAnimatedScene(recipe) && motion && !motion.loop && previousMotionEnd + fadeSeconds > motion.duration + MOTION_END_TOLERANCE) {
    throw new RangeError(`Shot ${result.name} crossfade keeps the shot before it running to ${previousMotionEnd + fadeSeconds} s but the motion lasts ${motion.duration} s. Shorten the crossfade, or make the motion longer or loop.`);
  }
}

function checkCrossfadesBeforeDips(shots) {
  shots.forEach((shot, index) => {
    const fade = crossfadeOf(shot);
    const nextDip = shots[index + 1] ? dipOf(shots[index + 1]) : null;
    if (fade && nextDip && fade.duration + nextDip.duration / 2 > shot.duration) {
      throw new RangeError(`Shot ${shot.name} crossfade (${fade.duration} s) and the dip into the next shot (half of ${nextDip.duration} s) do not both fit in its ${shot.duration} s.`);
    }
  });
}

/** Whether any shot of a normalized timeline draws overlays. */
export function filmTimelineHasOverlays(timeline) {
  return timeline.shots.some(shot => shot.overlays?.length > 0);
}

/** What a timeline needs from the page compositor: a crossfade, or a dip through a colour other than black. */
export function filmTimelineComposites(timeline) {
  return {
    crossfade: timeline.shots.some(shot => crossfadeOf(shot)),
    dipColor: timeline.shots.some(shot => dipOf(shot)?.color),
  };
}

/**
 * Validates and copies a timeline against its recipe. `checkCamera(cameraOverrides)` lets the caller reject camera
 * fields with the engine's own rules and return the cleaned copy; without it the camera is only checked for shape.
 */
export function normalizeFilmTimeline(timeline, recipe, { checkCamera } = {}) {
  plainObject(timeline, 'timeline');
  rejectUnknownKeys(timeline, ['shots', 'markers', 'beatGrid', 'aspect'], 'timeline');
  if (timeline.aspect !== undefined && !FILM_TIMELINE_ASPECTS.includes(timeline.aspect)) {
    throw new RangeError(`timeline.aspect must be one of ${FILM_TIMELINE_ASPECTS.join(', ')}.`);
  }
  const markers = filmTimelineMarkers(timeline);
  const { shots } = timeline;
  if (!Array.isArray(shots) || shots.length < 1 || shots.length > FILM_TIMELINE_LIMITS.maxShots) {
    throw new RangeError(`timeline.shots must list 1 to ${FILM_TIMELINE_LIMITS.maxShots} shots.`);
  }
  const animated = hasAnimatedScene(recipe);
  const seenNames = new Set();
  let startSeconds = 0;
  let previousShotDuration = Infinity;
  let previousMotionEnd = 0;
  const normalized = shots.map((shot, index) => {
    plainObject(shot, `Shot ${index}`);
    rejectUnknownKeys(shot, SHOT_FIELDS, `Shot ${index}`);
    if (typeof shot.name !== 'string' || !SHOT_NAME_PATTERN.test(shot.name)) {
      throw new TypeError(`Shot ${index} name must be 1 to 24 letters, digits, - or _.`);
    }
    if (seenNames.has(shot.name)) throw new RangeError(`Shot name ${shot.name} is used twice.`);
    seenNames.add(shot.name);
    const duration = shotDuration(shot, markers, startSeconds);
    const result = { name: shot.name, duration };
    if (shot.endAt !== undefined) result.endAt = shot.endAt;
    if (shot.motionStart !== undefined) {
      if (!animated) throw new RangeError(`Shot ${shot.name} sets motionStart but the recipe has no motion, physics or cloth.`);
      result.motionStart = numberBetween(shot.motionStart, 0, FILM_TIMELINE_LIMITS.maxMotionStart, `Shot ${shot.name} motionStart`);
    }
    if (animated && recipe.motion && !recipe.motion.loop) {
      const motionStart = result.motionStart ?? startSeconds;
      if (motionStart + duration > recipe.motion.duration + MOTION_END_TOLERANCE) {
        throw new RangeError(`Shot ${shot.name} reads motion up to ${motionStart + duration} s but the motion lasts ${recipe.motion.duration} s. Set motionStart, or make the motion loop.`);
      }
    }
    if (shot.dip !== undefined) {
      result.dip = numberBetween(shot.dip, 0.05, FILM_TIMELINE_LIMITS.maxDipSeconds, `Shot ${shot.name} dip`);
    }
    const transition = checkedTransition(shot, index);
    if (transition) result.transition = transition;
    const dip = dipOf(result);
    if (dip) {
      const previousDuration = index === 0 ? Infinity : previousShotDuration;
      if (dip.duration / 2 > duration || dip.duration / 2 > previousDuration) {
        throw new RangeError(`Shot ${shot.name} dip is longer than twice the shots on either side of the cut.`);
      }
    }
    if (transition?.kind === 'crossfade') {
      checkCrossfadeFits(result, duration, previousMotionEnd, recipe);
    }
    if (shot.camera !== undefined) {
      plainObject(shot.camera, `Shot ${shot.name} camera`);
      result.camera = checkCamera ? checkCamera(shot.camera) : { ...shot.camera };
    }
    if (shot.focusDistance !== undefined) {
      result.focusDistance = numberBetween(shot.focusDistance, 0.01, MAX_FOCUS_DISTANCE, `Shot ${shot.name} focusDistance`);
    }
    if (shot.blur !== undefined) {
      result.blur = numberBetween(shot.blur, 0, 1, `Shot ${shot.name} blur`);
    }
    const overlays = normalizeShotOverlays(shot.overlays, `Shot ${shot.name}`, duration);
    if (overlays) result.overlays = overlays;
    if (shot.mode !== undefined) result.mode = checkedMode(shot);
    if (shot.stageOverride !== undefined) {
      const stageOverride = checkedStageOverride(shot, recipe);
      if (stageOverride) result.stageOverride = stageOverride;
    }
    previousMotionEnd = (result.motionStart ?? startSeconds) + duration;
    startSeconds += duration;
    previousShotDuration = duration;
    return result;
  });
  checkCrossfadesBeforeDips(normalized);
  if (startSeconds > FILM_TIMELINE_LIMITS.maxTotalSeconds) {
    throw new RangeError(`The timeline lasts ${startSeconds} s; the most is ${FILM_TIMELINE_LIMITS.maxTotalSeconds} s.`);
  }
  const result = { shots: normalized };
  if (timeline.aspect !== undefined) result.aspect = timeline.aspect;
  if (timeline.markers) result.markers = checkedMarkerList(timeline.markers);
  if (timeline.beatGrid) result.beatGrid = { ...timeline.beatGrid };
  return result;
}

/** Frames needed for a duration. A sum such as 0.1 + 0.2 lands a hair above its exact value and must not gain a whole frame. */
export function videoFrameCount(fps, durationSeconds) {
  if (!Number.isFinite(fps) || fps <= 0) throw new RangeError(`fps must be a number above 0, got ${String(fps)}.`);
  if (!Number.isFinite(durationSeconds) || durationSeconds < 0) throw new RangeError(`duration must be a number of seconds from 0, got ${String(durationSeconds)}.`);
  return Math.ceil(fps * durationSeconds - 1e-9);
}

export function filmTimelineDuration(timeline) {
  let total = 0;
  for (const shot of timeline.shots) total += shot.duration;
  return total;
}

/** Shots with their start times, summed in order so the same time always lands in the same shot. */
export function filmTimelineShotStarts(timeline) {
  let startSeconds = 0;
  return timeline.shots.map(shot => {
    const entry = { name: shot.name, start: startSeconds, duration: shot.duration };
    startSeconds += shot.duration;
    return entry;
  });
}

/** Brightness on one side of a dip through black: 0 at the cut, 1 once half of the dip window has passed. */
export function dipHalfBrightness(secondsFromCut, dipSeconds) {
  return Math.max(0, Math.min(1, secondsFromCut / (dipSeconds / 2)));
}

/** Eases a 0 to 1 progress: linear leaves it, smooth is the smoothstep curve. */
export function easeTransition(progress, easing) {
  const clamped = Math.max(0, Math.min(1, progress));
  return easing === 'smooth' ? clamped * clamped * (3 - 2 * clamped) : clamped;
}

function dipSideBrightness(secondsFromCut, dip) {
  return easeTransition(dipHalfBrightness(secondsFromCut, dip.duration), dip.easing);
}

// The brightness of the frame and the colour it dips toward (null: black). Where both sides of a cut dip, the deeper one decides.
function dipAt(timeline, starts, index, shotTime) {
  let brightness = 1;
  let color = null;
  const own = dipOf(timeline.shots[index]);
  if (own) {
    brightness = dipSideBrightness(shotTime, own);
    color = own.color;
  }
  const next = timeline.shots[index + 1] ? dipOf(timeline.shots[index + 1]) : null;
  if (next) {
    const outgoing = dipSideBrightness(starts[index].duration - shotTime, next);
    if (outgoing < brightness) {
      brightness = outgoing;
      color = next.color;
    }
  }
  return { brightness: Math.max(0, Math.min(1, brightness)), color };
}

function crossfadeBlend(timeline, starts, recipe, index, shotTime) {
  const fade = crossfadeOf(timeline.shots[index]);
  if (!fade || shotTime >= fade.duration) return null;
  const outgoing = timeline.shots[index - 1];
  const outgoingStart = starts[index - 1];
  const mix = easeTransition(shotTime / fade.duration, fade.easing);
  const motionTime = hasAnimatedScene(recipe) ? (outgoing.motionStart ?? outgoingStart.start) + outgoingStart.duration + shotTime : null;
  const blend = { shotIndex: index - 1, shotName: outgoing.name, motionTime, camera: outgoing.camera ?? null, depthOfField: depthOfFieldOverrides(outgoing), mix };
  const stage = resolveShotStage(outgoing);
  if (stage) blend.stage = stage;
  return blend;
}

/** A `#rrggbb` stage colour as encoded [red, green, blue], each 0 to 1. */
export function encodedColour(hex) {
  return [1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16) / 255);
}

/**
 * What a shot's `mode` and `stageOverride` resolve to, or null when it sets neither: { mode, hiddenNodes, look?, foreground?,
 * environment?, background?, exposure? }. A look preset fills `environment` ({ setup, look, skyTop, skyBottom }), `background`,
 * `exposure` and `foreground`; a `background` or `exposure` the shot sets itself wins, and a `background` makes the sky one flat colour unless it is the look's own background (which Studio always writes beside a look), when the preset's sky gradient stays.
 */
export function resolveShotStage(shot) {
  if (shot.mode === undefined && shot.stageOverride === undefined) return null;
  const override = shot.stageOverride ?? {};
  const preset = override.look === undefined ? null : filmLookPreset(override.look);
  const stage = { mode: shot.mode ?? DEFAULT_SHOT_MODE, hiddenNodes: [...(override.hiddenNodes ?? [])] };
  if (preset) {
    stage.look = preset.id;
    stage.foreground = preset.foreground;
    stage.environment = { setup: preset.setup, look: preset.look, skyTop: [...preset.skyTop], skyBottom: [...preset.skyBottom] };
  }
  const background = override.background ?? preset?.background;
  if (background !== undefined) stage.background = background;
  // Studio always writes a look together with that preset's own background, which must keep the preset's sky gradient.
  const backgroundRecolorsSky = override.background !== undefined && override.background !== preset?.background;
  if (backgroundRecolorsSky) {
    stage.environment = { ...stage.environment, skyTop: encodedColour(override.background), skyBottom: encodedColour(override.background) };
    // The backdrop is drawn as that colour on screen, not as a sky the lighting, exposure and tone map change.
    stage.flatBackground = encodedColour(override.background);
  }
  const exposure = override.exposure ?? preset?.exposure;
  if (exposure !== undefined) stage.exposure = exposure;
  return stage;
}

/** Whether a resolved stage changes the drawn frame (the mode alone does not). */
export function filmStageChangesFrame(stage) {
  return Boolean(stage && (stage.environment || stage.exposure !== undefined || stage.hiddenNodes.length > 0));
}

function depthOfFieldOverrides(shot) {
  const overrides = {};
  if (shot.focusDistance !== undefined) overrides.focusDistance = shot.focusDistance;
  if (shot.blur !== undefined) overrides.blur = shot.blur;
  return Object.keys(overrides).length > 0 ? overrides : null;
}

/**
 * Everything one frame needs at timeline time `time`: the shot, the motion clock (null for a static recipe), the
 * camera overrides, the depth of field overrides (null keeps the recipe's) and the brightness of a dip. A dip through a colour other than black adds `dipColor`; the first frames of a crossfade add `blend`: the live outgoing shot ({ shotIndex, motionTime, camera, depthOfField, mix }), where mix 0 is all outgoing and 1 all incoming. A shot with a `mode` or `stageOverride` adds `stage` (see resolveShotStage), and so does `blend` for the outgoing shot. A frame with overlays showing adds `overlays`: each with its `opacity` and, for a callout, the `target` to project. It keeps no state, so any seek gives the same answer.
 */
export function sampleFilmTimeline(timeline, recipe, time) {
  const starts = filmTimelineShotStarts(timeline);
  const total = filmTimelineDuration(timeline);
  if (!Number.isFinite(time) || time < 0 || time > total) {
    throw new RangeError(`Timeline time ${time} is outside 0 to ${total} s.`);
  }
  let index = starts.length - 1;
  for (let candidate = 0; candidate < starts.length; candidate++) {
    if (time < starts[candidate].start + starts[candidate].duration - SHOT_BOUNDARY_TOLERANCE) {
      index = candidate;
      break;
    }
  }
  const shot = timeline.shots[index];
  const shotTime = Math.max(0, time - starts[index].start);
  const motionTime = hasAnimatedScene(recipe) ? (shot.motionStart ?? starts[index].start) + shotTime : null;
  const dip = dipAt(timeline, starts, index, shotTime);
  const sample = {
    shotIndex: index, shotName: shot.name, shotTime, motionTime,
    camera: shot.camera ?? null, depthOfField: depthOfFieldOverrides(shot), brightness: dip.brightness,
  };
  const stage = resolveShotStage(shot);
  if (stage) sample.stage = stage;
  if (dip.color && dip.brightness < 1) sample.dipColor = dip.color;
  const blend = crossfadeBlend(timeline, starts, recipe, index, shotTime);
  if (blend) sample.blend = blend;
  const overlays = activeOverlaysAt(shot.overlays, shotTime, starts[index].duration);
  if (overlays.length > 0) sample.overlays = overlays;
  return sample;
}
