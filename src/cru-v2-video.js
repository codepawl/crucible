import { FILM_OVERLAY_LIMITS } from './film-overlays.js';
import { FILM_TIMELINE_ASPECTS, FILM_TRANSITION_KINDS, filmTimelineDuration, filmTimelineShotStarts, normalizeFilmTimeline, sampleFilmTimeline } from './film-timeline.js';

// Studio layer over the one timeline standard (film-timeline.js): the shot list, transitions, aspect, camera and dip timing
// are normalized and sampled there. This file adds what only the Studio editor owns: per-shot 2D/3D/hybrid mode, stage
// look overrides, node visibility overrides and structured overlays. MCP timelines refuse those fields.

export const VALID_SHOT_MODES = Object.freeze(['3d', '2d', 'hybrid']);
export const VALID_TRANSITIONS = FILM_TRANSITION_KINDS;
export const ASPECT_RATIOS = Object.freeze({
  '16:9': Object.freeze({ width: 1280, height: 720, ratio: 16 / 9 }),
  '9:16': Object.freeze({ width: 720, height: 1280, ratio: 9 / 16 }),
  '1:1': Object.freeze({ width: 1080, height: 1080, ratio: 1 }),
});

const STUDIO_SHOT_FIELDS = ['mode', 'stageOverride'];
const STUDIO_TIMELINE_FIELDS = ['fps'];
// A media frame is the one overlay the shared standard has no home for: MCP has no media input path.
const STUDIO_ONLY_OVERLAY_TYPES = ['frame2d'];

function isFiniteTriple(value) {
  return Array.isArray(value) && value.length === 3 && value.every(item => typeof item === 'number' && Number.isFinite(item));
}

function clamp(value, lower, upper) {
  return Math.max(lower, Math.min(upper, value));
}

function withoutFields(source, fields) {
  return Object.fromEntries(Object.entries(source).filter(([key]) => !fields.includes(key)));
}

// The Studio's older overlay keys: `end` (a shot time, not a length), `point3d`, and `anchor`, `x`, `y`, the width ratios, `color` and
// style names, which only the Studio painter reads. An overlay that uses any of them is checked in its shared shape (its end
// clamped to the shot, since the old recipes never had it checked), so an old recipe still validates.
const LEGACY_OVERLAY_KEYS = ['end', 'point3d', 'anchor', 'color', 'x', 'y', 'widthRatio', 'maxWidthRatio', 'heightRatio'];
function isLegacyOverlay(overlay) {
  return LEGACY_OVERLAY_KEYS.some(key => Object.hasOwn(overlay, key)) || typeof overlay.style === 'string';
}

// The old painter read line breaks and tabs as whitespace and never held text to a length, so the validation copy swaps each run
// of control characters for a space and cuts the text to the shared limit. The overlay the painter draws is not touched.
// eslint-disable-next-line no-control-regex
const LEGACY_CONTROL_RUN = /[\u0000-\u001f\u007f]+/g;
function legacyText(value) {
  if (typeof value !== 'string') return ' ';
  const cleaned = Array.from(value.replace(LEGACY_CONTROL_RUN, ' ')).slice(0, FILM_OVERLAY_LIMITS.maxTextCharacters).join('');
  return cleaned === '' ? ' ' : cleaned;
}

// The old painter drew an empty subtitle as nothing, so it has none in the validation copy; only a title takes one.
function legacySubtitle(overlay) {
  if (overlay.type !== 'title' || typeof overlay.subtitle !== 'string') return undefined;
  const cleaned = legacyText(overlay.subtitle);
  return cleaned.trim() === '' ? undefined : cleaned;
}

// A start the shared window would refuse (negative, past the shot, or leaving under the minimum) is moved inside the shot, as
// the old painter, which only compared times, showed it either way.
function legacyStart(overlay, shotDuration) {
  if (typeof overlay.start !== 'number' || !Number.isFinite(overlay.start) || typeof shotDuration !== 'number') return undefined;
  return clamp(overlay.start, 0, Math.max(shotDuration - FILM_OVERLAY_LIMITS.minSeconds, 0));
}

function legacyDuration(overlay, shotDuration, start) {
  if (typeof overlay.end !== 'number' || !Number.isFinite(overlay.end) || typeof shotDuration !== 'number') return undefined;
  const from = start ?? 0;
  const minimum = FILM_OVERLAY_LIMITS.minSeconds;
  return Math.min(Math.max(overlay.end - from, minimum), Math.max(shotDuration - from, minimum));
}

function legacyTarget(point) {
  const limit = FILM_OVERLAY_LIMITS.maxTargetCoordinate;
  return point.map(coordinate => clamp(coordinate, -limit, limit));
}

// Old recipes were never held to the text, count and unique id limits, and the old painter skipped a callout without a usable
// point3d. Legacy overlays keep that: the limits apply to the new shape only.
function legacyOverlayInSharedShape(overlay, shotDuration) {
  const shared = { type: overlay.type, text: legacyText(overlay.text) };
  const subtitle = legacySubtitle(overlay);
  if (subtitle !== undefined) shared.subtitle = subtitle;
  const start = legacyStart(overlay, shotDuration);
  if (start !== undefined) shared.start = start;
  const duration = legacyDuration(overlay, shotDuration, start);
  if (duration !== undefined) shared.duration = duration;
  if (overlay.type === 'callout') shared.target = legacyTarget(overlay.point3d);
  return shared;
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isSkippedLegacyCallout(overlay) {
  return isObject(overlay) && overlay.type === 'callout' && isLegacyOverlay(overlay) && !isFiniteTriple(overlay.point3d);
}

function sharedOverlay(overlay, shotDuration) {
  if (!isObject(overlay)) return overlay;
  return isLegacyOverlay(overlay) ? legacyOverlayInSharedShape(overlay, shotDuration) : overlay;
}

function sharedShot(shot) {
  const kept = withoutFields(shot, STUDIO_SHOT_FIELDS);
  if (Array.isArray(shot.overlays)) {
    const usable = shot.overlays.filter(overlay => !STUDIO_ONLY_OVERLAY_TYPES.includes(overlay?.type) && !isSkippedLegacyCallout(overlay));
    const mapped = usable.map(overlay => sharedOverlay(overlay, shot.duration));
    const everyLegacy = usable.every(overlay => isObject(overlay) && isLegacyOverlay(overlay));
    kept.overlays = everyLegacy ? mapped.slice(0, FILM_OVERLAY_LIMITS.maxPerShot) : mapped;
  }
  return kept;
}

// The part of a Studio timeline the shared standard owns: titles, captions and callouts are validated there too.
function sharedTimeline(timeline) {
  return { ...withoutFields(timeline, STUDIO_TIMELINE_FIELDS), shots: timeline.shots.map(sharedShot) };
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
  });
  if (problems.length === 0) {
    try {
      normalizeFilmTimeline(sharedTimeline(timeline), recipe);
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
  const timeline = normalizeFilmTimeline(sharedTimeline(studioTimeline), recipe);
  const totalDuration = filmTimelineDuration(timeline);
  const clampedTime = clamp(Number(requestedTime) || 0, 0, totalDuration);
  const baseSample = sampleFilmTimeline(timeline, recipe, clampedTime);
  const shotIndex = baseSample.shotIndex;
  const shotDuration = timeline.shots[shotIndex].duration;
  const studioShot = studioTimeline.shots[shotIndex];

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
    hiddenNodes: new Set(override.hiddenNodes ?? []),
    nodeOverrides: override.nodeOverrides ?? {},
    overlays: studioShot.overlays ?? [],
    // The shared standard's overlays at this time, each with its fade opacity: what a renderer draws.
    activeOverlays: baseSample.overlays ?? [],
  };
}
