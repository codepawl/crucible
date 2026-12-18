// The overlays of a timeline shot: titles, captions and callouts drawn over the finished frame (#4355). Plain data and plain
// functions with no engine imports, so the timeline standard, the render job and canvas2d-overlay.js share one definition.
// Nothing is drawn unless a shot lists overlays. No media overlay exists here: the MCP tools have no input path for pictures.

export const FILM_OVERLAY_TYPES = Object.freeze(['title', 'caption', 'callout']);
export const FILM_OVERLAY_PLACEMENTS = Object.freeze(['top', 'center', 'bottom']);
export const FILM_OVERLAY_WEIGHTS = Object.freeze(['regular', 'bold']);
export const FILM_OVERLAY_ALIGNMENTS = Object.freeze(['left', 'center', 'right']);
export const FILM_OVERLAY_LIMITS = Object.freeze({
  maxPerShot: 8, maxTextCharacters: 200, minSeconds: 0.05, maxFadeSeconds: 5, minSize: 0.02, maxSize: 0.3, maxTargetCoordinate: 1e6, maxTargetIdCharacters: 64,
});
// Fractions of the frame height, chosen so a title leads, a caption reads at a glance and a callout stays small.
export const FILM_OVERLAY_DEFAULT_SIZE = Object.freeze({ title: 0.08, caption: 0.045, callout: 0.04 });
// What the picture shows when the overlay names no fade: it appears and disappears on the frame, with no ramp.
export const FILM_OVERLAY_DEFAULT_FADE_SECONDS = 0;

const MEDIA_TYPES = ['frame2d', 'image', 'video', 'media'];
const OVERLAY_FIELDS = ['id', 'type', 'text', 'subtitle', 'start', 'duration', 'fadeIn', 'fadeOut', 'placement', 'position', 'style', 'target', 'lineColor'];
const STYLE_FIELDS = ['size', 'color', 'background', 'weight', 'align'];
const ID_PATTERN = /^[A-Za-z0-9_-]{1,24}$/;
const HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
// A window may end a float hair past the shot, as a running sum of shot lengths does.
const WINDOW_TOLERANCE = 1e-9;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function requirePlain(value, label) {
  if (!isPlainObject(value)) throw new TypeError(`${label} must be a plain object.`);
}

function rejectUnknown(value, allowed, label) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new TypeError(`${label} has unsupported field ${JSON.stringify(key.slice(0, 48))}. Allowed: ${allowed.join(', ')}.`);
  }
}

function numberBetween(value, minimum, maximum, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw new RangeError(`${label} must be a number from ${minimum} to ${maximum}.`);
  }
  return value;
}

function oneOf(value, allowed, label) {
  if (!allowed.includes(value)) throw new TypeError(`${label} must be one of ${allowed.join(', ')}.`);
  return value;
}

function checkedText(value, label) {
  if (typeof value !== 'string') throw new TypeError(`${label} must be a string of 1 to ${FILM_OVERLAY_LIMITS.maxTextCharacters} characters.`);
  const characters = Array.from(value).length;
  if (characters < 1 || characters > FILM_OVERLAY_LIMITS.maxTextCharacters) {
    throw new RangeError(`${label} is ${characters} characters; it must be 1 to ${FILM_OVERLAY_LIMITS.maxTextCharacters}.`);
  }
  if (CONTROL_CHARACTER_PATTERN.test(value)) throw new TypeError(`${label} has a control character such as a line break. Lines wrap by themselves; remove it.`);
  return value;
}

/** An sRGB colour as `#rrggbb`: a hex string (#rgb or #rrggbb) or [r, g, b] in 0 to 1. This is display colour, not the linear colour a transition takes. */
export function overlayColourHex(color, label) {
  if (typeof color === 'string' && HEX_COLOR_PATTERN.test(color)) {
    const digits = color.slice(1).toLowerCase();
    return `#${digits.length === 3 ? [...digits].map(digit => digit + digit).join('') : digits}`;
  }
  if (Array.isArray(color) && color.length === 3) {
    const channels = color.map((channel, index) => Math.round(numberBetween(channel, 0, 1, `${label}[${index}]`) * 255));
    return `#${channels.map(channel => channel.toString(16).padStart(2, '0')).join('')}`;
  }
  throw new TypeError(`${label} must be an sRGB hex string such as "#ffffff" or [r, g, b] with each channel 0 to 1.`);
}

function checkedBackground(background, label) {
  if (background === 'none') return 'none';
  if (!isPlainObject(background)) throw new TypeError(`${label} must be "none" or { color, opacity }.`);
  rejectUnknown(background, ['color', 'opacity'], label);
  return {
    color: overlayColourHex(background.color ?? '#111114', `${label} color`),
    opacity: background.opacity === undefined ? 0.86 : numberBetween(background.opacity, 0, 1, `${label} opacity`),
  };
}

function checkedStyle(style, label) {
  requirePlain(style, label);
  rejectUnknown(style, STYLE_FIELDS, label);
  const result = {};
  if (style.size !== undefined) result.size = numberBetween(style.size, FILM_OVERLAY_LIMITS.minSize, FILM_OVERLAY_LIMITS.maxSize, `${label} size (a fraction of the frame height)`);
  if (style.color !== undefined) result.color = overlayColourHex(style.color, `${label} color`);
  if (style.background !== undefined) result.background = checkedBackground(style.background, `${label} background`);
  if (style.weight !== undefined) result.weight = oneOf(style.weight, FILM_OVERLAY_WEIGHTS, `${label} weight`);
  if (style.align !== undefined) result.align = oneOf(style.align, FILM_OVERLAY_ALIGNMENTS, `${label} align`);
  return result;
}

function checkedTarget(target, label) {
  if (typeof target === 'string') {
    if (target.length < 1 || target.length > FILM_OVERLAY_LIMITS.maxTargetIdCharacters || CONTROL_CHARACTER_PATTERN.test(target)) {
      throw new RangeError(`${label} node id must be 1 to ${FILM_OVERLAY_LIMITS.maxTargetIdCharacters} characters.`);
    }
    return target;
  }
  if (Array.isArray(target) && target.length === 3) {
    const limit = FILM_OVERLAY_LIMITS.maxTargetCoordinate;
    return target.map((coordinate, index) => numberBetween(coordinate, -limit, limit, `${label} point[${index}]`));
  }
  throw new TypeError(`${label} must be a node id string or a world point [x, y, z].`);
}

function checkedPosition(position, label) {
  if (!Array.isArray(position) || position.length !== 2) throw new TypeError(`${label} must be [x, y], each 0 to 1 across the frame (the centre of the text).`);
  return position.map((coordinate, index) => numberBetween(coordinate, 0, 1, `${label}[${index}]`));
}

function checkedWindow(entry, label, shotDuration) {
  const start = entry.start === undefined ? 0 : numberBetween(entry.start, 0, shotDuration, `${label} start`);
  const remaining = shotDuration - start;
  if (remaining < FILM_OVERLAY_LIMITS.minSeconds - WINDOW_TOLERANCE) {
    throw new RangeError(`${label} starts at ${start} s, with under ${FILM_OVERLAY_LIMITS.minSeconds} s of the ${shotDuration} s shot left. Start it earlier.`);
  }
  // The default is clamped up to the minimum: a start within tolerance of the end leaves a hair under it, which the next pass would refuse.
  const duration = entry.duration === undefined ? Math.max(remaining, FILM_OVERLAY_LIMITS.minSeconds) : numberBetween(entry.duration, FILM_OVERLAY_LIMITS.minSeconds, remaining + WINDOW_TOLERANCE, `${label} duration (the shot has ${remaining} s left after start)`);
  const fadeIn = entry.fadeIn === undefined ? FILM_OVERLAY_DEFAULT_FADE_SECONDS : numberBetween(entry.fadeIn, 0, FILM_OVERLAY_LIMITS.maxFadeSeconds, `${label} fadeIn`);
  const fadeOut = entry.fadeOut === undefined ? FILM_OVERLAY_DEFAULT_FADE_SECONDS : numberBetween(entry.fadeOut, 0, FILM_OVERLAY_LIMITS.maxFadeSeconds, `${label} fadeOut`);
  if (fadeIn + fadeOut > duration + WINDOW_TOLERANCE) {
    throw new RangeError(`${label} fades (${fadeIn} s in and ${fadeOut} s out) do not fit its ${duration} s. Shorten the fades or lengthen the overlay.`);
  }
  return { start, duration, fadeIn, fadeOut };
}

function checkedKind(entry, label) {
  if (MEDIA_TYPES.includes(entry.type)) {
    throw new TypeError(`${label} type ${JSON.stringify(entry.type)} draws media, and MCP and render-job timelines have no media input path. Use ${FILM_OVERLAY_TYPES.join(', ')}.`);
  }
  return oneOf(entry.type, FILM_OVERLAY_TYPES, `${label} type`);
}

function checkedPlacement(entry, label) {
  if (entry.type === 'callout' && (entry.placement !== undefined || entry.position !== undefined)) {
    throw new TypeError(`${label} is a callout, which sits beside its target; remove placement and position.`);
  }
  if (entry.placement !== undefined && entry.position !== undefined) throw new TypeError(`${label} sets both placement and position. Keep one.`);
  const result = {};
  if (entry.placement !== undefined) result.placement = oneOf(entry.placement, FILM_OVERLAY_PLACEMENTS, `${label} placement`);
  if (entry.position !== undefined) result.position = checkedPosition(entry.position, `${label} position`);
  return result;
}

function checkedCalloutFields(entry, label) {
  if (entry.type !== 'callout') {
    if (entry.target !== undefined || entry.lineColor !== undefined) throw new TypeError(`${label} sets target or lineColor, which only a callout takes.`);
    return {};
  }
  if (entry.target === undefined) throw new TypeError(`${label} is a callout and needs a target: a node id string or a world point [x, y, z].`);
  const result = { target: checkedTarget(entry.target, `${label} target`) };
  if (entry.lineColor !== undefined) result.lineColor = overlayColourHex(entry.lineColor, `${label} lineColor`);
  return result;
}

function checkedOverlay(entry, index, shotLabel, shotDuration) {
  const label = `${shotLabel} overlay ${index}`;
  requirePlain(entry, label);
  const type = checkedKind(entry, label);
  rejectUnknown(entry, OVERLAY_FIELDS, label);
  if (entry.id !== undefined && (typeof entry.id !== 'string' || !ID_PATTERN.test(entry.id))) throw new TypeError(`${label} id must be 1 to 24 letters, digits, - or _.`);
  if (entry.subtitle !== undefined && type !== 'title') throw new TypeError(`${label} sets a subtitle, which only a title takes.`);
  const result = { id: entry.id ?? `${type}-${index}`, type, text: checkedText(entry.text, `${label} text`) };
  if (entry.subtitle !== undefined) result.subtitle = checkedText(entry.subtitle, `${label} subtitle`);
  Object.assign(result, checkedWindow(entry, label, shotDuration), checkedPlacement(entry, label));
  result.style = entry.style === undefined ? {} : checkedStyle(entry.style, `${label} style`);
  return Object.assign(result, checkedCalloutFields(entry, label));
}

/** The canonical overlays of one shot, or undefined when it lists none. `shotLabel` names the shot in errors. */
export function normalizeShotOverlays(overlays, shotLabel, shotDuration) {
  if (overlays === undefined) return undefined;
  if (!Array.isArray(overlays)) throw new TypeError(`${shotLabel} overlays must be a list of titles, captions and callouts.`);
  if (overlays.length > FILM_OVERLAY_LIMITS.maxPerShot) {
    throw new RangeError(`${shotLabel} lists ${overlays.length} overlays; the most is ${FILM_OVERLAY_LIMITS.maxPerShot}. Split the text across shots.`);
  }
  if (overlays.length === 0) return undefined;
  const normalized = overlays.map((entry, index) => checkedOverlay(entry, index, shotLabel, shotDuration));
  const seen = new Set();
  for (const entry of normalized) {
    if (seen.has(entry.id)) throw new RangeError(`${shotLabel} uses overlay id ${entry.id} twice.`);
    seen.add(entry.id);
  }
  return normalized;
}

/** Callout targets that name a node (not a world point) which `nodeIds` does not hold, as { shot, overlay, target }. */
export function unknownCalloutTargets(shots, nodeIds) {
  const known = new Set(nodeIds);
  const unknown = [];
  for (const shot of shots) {
    for (const overlay of shot.overlays ?? []) {
      if (typeof overlay.target === 'string' && !known.has(overlay.target)) unknown.push({ shot: shot.name, overlay: overlay.id, target: overlay.target });
    }
  }
  return unknown;
}

function smoothstep(progress) {
  const clamped = Math.max(0, Math.min(1, progress));
  return clamped * clamped * (3 - 2 * clamped);
}

function opacityAt(entry, shotTime) {
  const end = entry.start + entry.duration;
  const rampIn = entry.fadeIn > 0 ? smoothstep((shotTime - entry.start) / entry.fadeIn) : 1;
  const rampOut = entry.fadeOut > 0 ? smoothstep((end - shotTime) / entry.fadeOut) : 1;
  return Math.min(rampIn, rampOut);
}

/**
 * The overlays showing at `shotTime`, each with its `opacity` (0 to 1, smoothstep fades). The window is open at its end, except
 * for an overlay that runs to the end of the shot, which stays on for the shot's last instant.
 */
export function activeOverlaysAt(overlays, shotTime, shotDuration) {
  const active = [];
  for (const entry of overlays ?? []) {
    const end = entry.start + entry.duration;
    const runsToShotEnd = end >= shotDuration - WINDOW_TOLERANCE;
    if (shotTime < entry.start || !(shotTime < end || (runsToShotEnd && shotTime <= shotDuration + WINDOW_TOLERANCE))) continue;
    active.push({ ...entry, opacity: opacityAt(entry, shotTime) });
  }
  return active;
}

/**
 * The centre of the combined bounds of the visible mesh parts of `nodeId` and every node below it, or null when none shows.
 * `nodes` are the recipe nodes ({ id, parent }); `partBounds` are the visible parts as { name, min, max }, so a group aims
 * at what it holds and a hidden or empty node has no centre.
 */
export function calloutTargetCentre(nodeId, nodes, partBounds) {
  const subtree = subtreeIdsOf(nodeId, nodes);
  const parts = partBounds.filter(bounds => subtree.has(bounds.name));
  if (parts.length === 0) return null;
  return [0, 1, 2].map(axis => (Math.min(...parts.map(part => part.min[axis])) + Math.max(...parts.map(part => part.max[axis]))) / 2);
}

/** `nodeId` and every node below it. */
export function subtreeIdsOf(nodeId, nodes) {
  const childrenByParent = new Map();
  for (const node of nodes) {
    if (node.parent === null || node.parent === undefined) continue;
    if (!childrenByParent.has(node.parent)) childrenByParent.set(node.parent, []);
    childrenByParent.get(node.parent).push(node.id);
  }
  const subtree = new Set([nodeId]);
  const pending = [nodeId];
  while (pending.length > 0) {
    for (const childId of childrenByParent.get(pending.pop()) ?? []) {
      if (subtree.has(childId)) continue;
      subtree.add(childId);
      pending.push(childId);
    }
  }
  return subtree;
}

/**
 * The callout centres of one frame. `measureParts(names)` returns the part bounds of those node ids and runs at most once, the
 * first time a node target is read, with the nodes of every node target of the frame; a frame of world points never measures.
 */
export function createCalloutCentres({ nodes, targets, measureParts }) {
  let measured = null;
  return nodeId => {
    if (!measured) {
      const names = new Set();
      for (const target of targets) {
        if (typeof target === 'string') for (const id of subtreeIdsOf(target, nodes)) names.add(id);
      }
      measured = measureParts(names);
    }
    return calloutTargetCentre(nodeId, nodes, measured);
  };
}
