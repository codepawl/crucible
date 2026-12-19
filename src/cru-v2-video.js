import { FILM_OVERLAY_LIMITS } from './film-overlays.js';
import { FILM_LOOK_PRESET_IDS } from './film-look-presets.js';
import { FILM_SHOT_MODES, FILM_TIMELINE_ASPECTS, FILM_TIMELINE_LIMITS, FILM_TRANSITION_KINDS, filmTimelineDuration, filmTimelineMarkers, filmTimelineShotStarts, normalizeFilmTimeline, sampleFilmTimeline } from './film-timeline.js';

// Studio layer over the one timeline standard (film-timeline.js): the shot list, transitions, aspect, camera, dip timing, per-shot
// mode and stage override (look, background, exposure, hidden nodes) are normalized and sampled there. This file adds what only
// the Studio editor owns: structured overlays, the fps field and the tolerance an old .cru file needs.

export const VALID_SHOT_MODES = FILM_SHOT_MODES;
export const VALID_TRANSITIONS = FILM_TRANSITION_KINDS;
export const ASPECT_RATIOS = Object.freeze({
  '16:9': Object.freeze({ width: 1280, height: 720, ratio: 16 / 9 }),
  '9:16': Object.freeze({ width: 720, height: 1280, ratio: 9 / 16 }),
  '1:1': Object.freeze({ width: 1080, height: 1080, ratio: 1 }),
});

const STUDIO_TIMELINE_FIELDS = ['fps'];
// An app keeps its own shot data (a label, a media slot, its own timing) under this one field. The shared check never sees it, so a
// misspelled standard field still fails, and the sample hands the shot back with it.
const SHOT_APP_FIELD = 'app';
const UNKNOWN_SHOT_FIELD = /^Shot \d+ has unsupported field /;

function isFiniteTriple(value) {
  return Array.isArray(value) && value.length === 3 && value.every(item => typeof item === 'number' && Number.isFinite(item));
}

function clamp(value, lower, upper) {
  return Math.max(lower, Math.min(upper, value));
}

function withoutFields(source, fields) {
  return Object.fromEntries(Object.entries(source).filter(([key]) => !fields.includes(key)));
}

// Studio recipes were never held to the shared overlay limits: before the shared standard, the adapter left every overlay out of
// validation, so no .cru recipe was ever refused for its overlays. That stays a hard property. The validation copy of each overlay
// is made lenient (control characters to spaces, text cut to the limit, empty text to a space, the window moved inside the resolved
// shot, at most eight per shot) and an entry the shared schema still cannot express is left out of the copy. The overlays the
// painter reads are never touched. The strict checks live in normalizeFilmTimeline for MCP and render-job timelines.
// eslint-disable-next-line no-control-regex
const CONTROL_RUN = /[\u0000-\u001f\u007f]+/g;
// eslint-disable-next-line no-control-regex
const HAS_CONTROL = /[\u0000-\u001f\u007f]/;
const SHARED_OVERLAY_TYPES = ['title', 'caption', 'callout'];

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function lenientText(value) {
  if (typeof value !== 'string') return ' ';
  const cleaned = Array.from(value.slice(0, FILM_OVERLAY_LIMITS.maxTextCharacters * 2).replace(CONTROL_RUN, ' ')).slice(0, FILM_OVERLAY_LIMITS.maxTextCharacters).join('');
  return cleaned === '' ? ' ' : cleaned;
}

// An empty subtitle was drawn as nothing, so it has none in the copy; only a title takes one.
function lenientSubtitle(overlay) {
  if (overlay.type !== 'title' || typeof overlay.subtitle !== 'string') return undefined;
  const cleaned = lenientText(overlay.subtitle);
  return cleaned.trim() === '' ? undefined : cleaned;
}

function lenientTarget(overlay) {
  const limit = FILM_OVERLAY_LIMITS.maxTargetCoordinate;
  for (const candidate of [overlay.point3d, overlay.target]) {
    if (isFiniteTriple(candidate)) return candidate.map(coordinate => clamp(coordinate, -limit, limit));
  }
  const { target } = overlay;
  const usableId = typeof target === 'string' && target.length >= 1 && target.length <= FILM_OVERLAY_LIMITS.maxTargetIdCharacters && !HAS_CONTROL.test(target);
  return usableId ? target : undefined;
}

// A start the shared window would refuse is moved inside the shot (the old painter only compared times); a length is cut to what is
// left. `end` is the older Studio key: a shot time, not a length.
function lenientWindow(overlay, shotSeconds) {
  const minimum = FILM_OVERLAY_LIMITS.minSeconds;
  const start = finiteNumber(overlay.start) ? clamp(overlay.start, 0, Math.max(shotSeconds - minimum, 0)) : 0;
  const remaining = shotSeconds - start;
  const window = { start };
  const requested = finiteNumber(overlay.duration) ? overlay.duration : (finiteNumber(overlay.end) ? overlay.end - start : undefined);
  if (requested !== undefined) window.duration = Math.max(Math.min(requested, remaining), minimum);
  return window;
}

function lenientOverlay(overlay, shotSeconds) {
  if (!isObject(overlay) || !SHARED_OVERLAY_TYPES.includes(overlay.type)) return undefined;
  if (!finiteNumber(shotSeconds) || shotSeconds < FILM_OVERLAY_LIMITS.minSeconds) return undefined;
  const shared = { type: overlay.type, text: lenientText(overlay.text), ...lenientWindow(overlay, shotSeconds) };
  const subtitle = lenientSubtitle(overlay);
  if (subtitle !== undefined) shared.subtitle = subtitle;
  if (overlay.type === 'callout') {
    const target = lenientTarget(overlay);
    if (target === undefined) return undefined;
    shared.target = target;
  }
  return shared;
}

function lenientOverlays(overlays, shotSeconds) {
  const kept = [];
  for (const overlay of overlays) {
    if (kept.length >= FILM_OVERLAY_LIMITS.maxPerShot) break;
    try {
      const shared = lenientOverlay(overlay, shotSeconds);
      if (shared) kept.push(shared);
    } catch {
      // An entry that cannot even be read is left out of the copy, as the old adapter left all of them out.
    }
  }
  return kept;
}

// The length each shot has once its marker is resolved, the way normalizeFilmTimeline resolves it, so an overlay is bounded by the
// same number the shared check uses. A shot that does not resolve fails the shared check for its own reason.
function resolvedShotSeconds(timeline) {
  let markers;
  try {
    markers = filmTimelineMarkers(timeline);
  } catch {
    markers = new Map();
  }
  let startSeconds = 0;
  return timeline.shots.map(shot => {
    const markerTime = isObject(shot) && shot.endAt !== undefined ? markers.get(shot.endAt) : undefined;
    const seconds = finiteNumber(markerTime) ? markerTime - startSeconds : Number(shot?.duration);
    if (Number.isFinite(seconds)) startSeconds += seconds;
    return seconds;
  });
}

const HEX_BACKGROUND = /^#[0-9a-fA-F]{6}$/;

function lenientHiddenNodes(list, nodeIds) {
  if (!Array.isArray(list)) return undefined;
  const kept = [];
  for (const id of list) {
    const usable = typeof id === 'string' && id.length >= 1 && id.length <= FILM_OVERLAY_LIMITS.maxTargetIdCharacters && !kept.includes(id) && (nodeIds.size === 0 || nodeIds.has(id));
    if (usable && kept.length < FILM_TIMELINE_LIMITS.maxHiddenNodesPerShot) kept.push(id);
  }
  return kept;
}

// Studio kept any stage override it was handed (an unknown look, a bad colour, nodeOverrides it never drew). The validation copy keeps
// only the parts the shared standard can express; validateCruVideo reports the mode and unknown hidden nodes it always did.
function lenientStageOverride(override, nodeIds) {
  if (!isObject(override)) return undefined;
  const kept = {};
  if (FILM_LOOK_PRESET_IDS.includes(override.look)) kept.look = override.look;
  if (typeof override.background === 'string' && HEX_BACKGROUND.test(override.background)) kept.background = override.background;
  if (finiteNumber(override.exposure)) kept.exposure = clamp(override.exposure, FILM_TIMELINE_LIMITS.minExposure, FILM_TIMELINE_LIMITS.maxExposure);
  const hiddenNodes = lenientHiddenNodes(override.hiddenNodes, nodeIds);
  if (hiddenNodes) kept.hiddenNodes = hiddenNodes;
  return kept;
}

function sharedShot(shot, shotSeconds, nodeIds) {
  const kept = withoutFields(shot, ['mode', 'stageOverride', SHOT_APP_FIELD]);
  // A field that is not a list was never read by the old adapter either, so it is left out of the copy instead of reaching the strict check.
  if (Array.isArray(shot.overlays)) kept.overlays = lenientOverlays(shot.overlays, shotSeconds);
  else delete kept.overlays;
  if (VALID_SHOT_MODES.includes(shot.mode)) kept.mode = shot.mode;
  const stageOverride = lenientStageOverride(shot.stageOverride, nodeIds);
  if (stageOverride) kept.stageOverride = stageOverride;
  return kept;
}

// The part of a Studio timeline the shared standard owns.
function sharedTimeline(timeline, recipe) {
  const seconds = resolvedShotSeconds(timeline);
  const nodeIds = new Set((recipe?.nodes ?? []).map(node => node.id));
  return { ...withoutFields(timeline, STUDIO_TIMELINE_FIELDS), shots: timeline.shots.map((shot, index) => sharedShot(shot, seconds[index], nodeIds)) };
}

function normalizeSharedTimeline(timeline, recipe) {
  try {
    return normalizeFilmTimeline(sharedTimeline(timeline, recipe), recipe);
  } catch (error) {
    if (!UNKNOWN_SHOT_FIELD.test(error.message)) throw error;
    throw new TypeError(`${error.message} Keep your own data under the shot's "${SHOT_APP_FIELD}" object.`);
  }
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
  if (timeline.aspect !== undefined && !FILM_TIMELINE_ASPECTS.includes(timeline.aspect)) {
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
    const camera = shot?.camera ?? recipe.camera;
    if (!camera || !isFiniteTriple(camera.eye) || !isFiniteTriple(camera.target)) {
      problems.push({ path: `timeline.shots[${index}].camera`, message: `Shot ${index + 1} needs valid eye and target [x, y, z] triples.` });
    }
    for (const hiddenId of shot?.stageOverride?.hiddenNodes ?? []) {
      if (nodeIds.size > 0 && !nodeIds.has(hiddenId)) {
        problems.push({ path: `timeline.shots[${index}].stageOverride.hiddenNodes`, message: `Unknown node "${hiddenId}" in hiddenNodes.` });
      }
    }
    if (shot?.[SHOT_APP_FIELD] !== undefined && !isObject(shot[SHOT_APP_FIELD])) {
      problems.push({ path: `timeline.shots[${index}].${SHOT_APP_FIELD}`, message: `Shot ${index + 1} ${SHOT_APP_FIELD} must be an object of your own fields.` });
    }
  });
  if (problems.length === 0) {
    try {
      normalizeSharedTimeline(timeline, recipe);
    } catch (error) {
      problems.push({ path: 'timeline', message: error.message });
    }
  }
  return { ok: problems.length === 0, problems };
}

function transitionSummary(shot, sample) {
  const kind = shot.transition?.kind ?? (shot.dip === undefined ? 'cut' : 'dip');
  if (sample.blend) return { kind, mix: sample.blend.mix, fromShotIndex: sample.blend.shotIndex };
  return { kind, mix: 1, fromShotIndex: sample.shotIndex };
}

export function sampleCruVideo(recipe, requestedTime = 0) {
  const studioTimeline = recipe?.timeline;
  if (!studioTimeline?.shots?.length) {
    throw new RangeError('sampleCruVideo requires recipe.timeline.shots.');
  }
  const timeline = normalizeSharedTimeline(studioTimeline, recipe);
  const totalDuration = filmTimelineDuration(timeline);
  const clampedTime = clamp(Number(requestedTime) || 0, 0, totalDuration);
  const baseSample = sampleFilmTimeline(timeline, recipe, clampedTime);
  const shotIndex = baseSample.shotIndex;
  const shotDuration = timeline.shots[shotIndex].duration;
  const studioShot = studioTimeline.shots[shotIndex];

  // The fields Studio reads stay the raw shot values it always read; only `stage` is the shared standard's resolved answer.
  const stage = baseSample.stage ?? null;
  const override = studioShot.stageOverride ?? {};
  const environment = {
    ...(recipe.environment ?? {}),
    ...(override.look ? { look: override.look } : {}),
    ...(override.background ? { background: override.background } : {}),
  };

  return {
    time: clampedTime,
    duration: totalDuration,
    aspect: resolveCruVideoAspect(recipe),
    shotIndex,
    shotStart: filmTimelineShotStarts(timeline)[shotIndex].start,
    shotTime: baseSample.shotTime,
    shotDuration,
    localProgress: baseSample.shotTime / shotDuration,
    shot: studioShot,
    mode: studioShot.mode ?? 'hybrid',
    motionTime: baseSample.motionTime,
    camera: { ...recipe.camera, ...(baseSample.camera ?? {}) },
    blend: baseSample.blend ?? null,
    dipColor: baseSample.dipColor ?? null,
    environment,
    background: override.background ?? recipe.environment?.background ?? '#111114',
    exposure: override.exposure ?? recipe.environment?.exposure ?? 1,
    opacityMultiplier: clamp(baseSample.brightness, 0, 1),
    transition: transitionSummary(timeline.shots[shotIndex], baseSample),
    // Studio hides parts by part name, which need not be a recipe node id, so the set is the raw list.
    hiddenNodes: new Set(override.hiddenNodes ?? []),
    // Studio keeps nodeOverrides in its files but nothing draws them, and the shared standard refuses them, so they pass through unread.
    nodeOverrides: override.nodeOverrides ?? {},
    // The shot as the shared standard resolves it, with the outgoing shot of a crossfade under `blend.stage`: what a renderer draws.
    stage,
    overlays: studioShot.overlays ?? [],
    // The shared standard's overlays at this time, each with its fade opacity: what a renderer draws.
    activeOverlays: baseSample.overlays ?? [],
  };
}
