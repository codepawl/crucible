// Pure constants, validation, node-table packing and polyline math shared by WebGL2 (src/line-art.js) and
// WebGPU (src/glaze-webgpu-line-art.js). Zero WebGL or shader-registry imports.

export const LINE_ART_DEFAULTS = Object.freeze({
  width: 1.5,
  color: Object.freeze([0.02, 0.02, 0.02]),
  boundaries: true,
  creaseAngle: 35,
  depthJump: 0.08,
  toon: 0,
  colorMode: 'solid',
  darkenFactor: 0.54,
  silhouetteSide: 'both',
  convexHighlight: 0,
});

export const LINE_ART_LIMITS = Object.freeze({
  width: Object.freeze([0.25, 16]),
  color: Object.freeze([0, 4]),
  creaseAngle: Object.freeze([0, 180]),
  depthJump: Object.freeze([0, 10]),
  toon: Object.freeze([0, 8]),
  darkenFactor: Object.freeze([0, 1]),
  convexHighlight: Object.freeze([0, 4]),
  maxPolylines: 64,
  minPolylinePoints: 2,
  maxPolylinePoints: 256,
  maxPolylineSegments: 4096,
  dashLength: Object.freeze([0.5, 256]),
  gapLength: Object.freeze([0.5, 256]),
  dashOffset: Object.freeze([-1e5, 1e5]),
  coordinate: 1e6,
  maxNodes: 64,
  nodeNameLength: 256,
});

export const LINE_HATCH_DEFAULTS = Object.freeze({ density: 14, angle: 45, width: 1, cross: true, threshold: 0.5 });
export const LINE_HATCH_LIMITS = Object.freeze({
  density: Object.freeze([2, 60]),
  angle: Object.freeze([-180, 180]),
  width: Object.freeze([0.25, 4]),
  threshold: Object.freeze([0.05, 1]),
});
const LINE_HATCH_FIELDS = Object.keys(LINE_HATCH_DEFAULTS);

export const LINE_COLOR_MODES = Object.freeze(['solid', 'darken']);
export const LINE_SILHOUETTE_SIDES = Object.freeze(['both', 'front']);
export const POLYLINE_STYLES = Object.freeze(['solid', 'dashed', 'dotted', 'double']);
export const POLYLINE_STYLE_CODE = Object.freeze({ solid: 0, dashed: 1, dotted: 2, double: 3 });
export const COPLANAR_DEPTH = 0.02;
export const COPLANAR_NORMAL_COSINE = 0.996;
export const NEARER_DEPTH_MARGIN = 0.005;

const LINE_ART_FIELDS = [...Object.keys(LINE_ART_DEFAULTS), 'polylines', 'nodes', 'hatch'];
const POLYLINE_FIELDS = ['points', 'color', 'width', 'depthTest', 'closed', 'style', 'dashLength', 'gapLength', 'dashOffset'];
const NODE_LINE_FIELDS = ['lines', 'silhouetteOnly', 'color'];
export const NODE_MODE = Object.freeze({ normal: 0, off: 1, silhouette: 2 });
export const NODE_TABLE_WIDTH = 1024;
export const OUTLINE_RING_LIMIT = Math.ceil(LINE_ART_LIMITS.width[1] / 2);
export const MAX_BEVEL_SPAN = 10;
export const BEVEL_MONOTONIC_MARGIN = 0.05;

function plainObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${label} must be a JSON object.`);
}

function onlyKeys(value, allowed, label) {
  const unknown = Object.keys(value).filter(key => !allowed.includes(key));
  if (unknown.length > 0) throw new RangeError(`${label} has unknown ${unknown.length === 1 ? 'field' : 'fields'}: ${unknown.join(', ')}. Allowed: ${allowed.join(', ')}.`);
}

function numberWithin(value, [minimum, maximum], label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw new RangeError(`${label} must be a number between ${minimum} and ${maximum}.`);
  }
  return value;
}

function booleanValue(value, label) {
  if (typeof value !== 'boolean') throw new TypeError(`${label} must be true or false.`);
  return value;
}

function choiceValue(value, choices, label) {
  if (!choices.includes(value)) {
    const listed = choices.map(choice => `"${choice}"`).join(' or ');
    throw new RangeError(`${label} must be ${listed}.`);
  }
  return value;
}

function colorValue(value, label) {
  if (!Array.isArray(value) || value.length !== 3) throw new TypeError(`${label} must be three linear RGB numbers [red, green, blue].`);
  return value.map((component, index) => numberWithin(component, LINE_ART_LIMITS.color, `${label}[${index}]`));
}

function pointValue(value, label) {
  if (!Array.isArray(value) || value.length !== 3) throw new TypeError(`${label} must be a point [x, y, z].`);
  const limit = LINE_ART_LIMITS.coordinate;
  return value.map((component, index) => numberWithin(component, [-limit, limit], `${label}[${index}]`));
}

function polylineStyleFields(input, style, width, label) {
  if (style === 'solid') {
    const extra = ['dashLength', 'gapLength', 'dashOffset'].find(field => input[field] !== undefined);
    if (extra) {
      throw new RangeError(`${label} sets ${extra} on a solid polyline. Fix: set style to "dashed", "dotted" or "double", or drop ${extra}.`);
    }
    return {};
  }
  if (style === 'dotted' && input.dashLength !== undefined) {
    throw new RangeError(`${label} sets dashLength with style "dotted". Fix: use width for dot size and gapLength for spacing, or set style to "dashed".`);
  }
  if (style === 'double') {
    const extra = ['dashLength', 'dashOffset'].find(field => input[field] !== undefined);
    if (extra) {
      throw new RangeError(`${label} sets ${extra} with style "double". Fix: use gapLength for the gap between rails, or set style to "dashed" or "dotted".`);
    }
    const defaultRailGap = Math.max(LINE_ART_LIMITS.gapLength[0], width * 1.5);
    return {
      style,
      gapLength: numberWithin(input.gapLength ?? defaultRailGap, LINE_ART_LIMITS.gapLength, `${label}.gapLength`),
    };
  }
  const defaultGap = Math.max(LINE_ART_LIMITS.gapLength[0], width * 2);
  const gapLength = numberWithin(input.gapLength ?? defaultGap, LINE_ART_LIMITS.gapLength, `${label}.gapLength`);
  const dashOffset = numberWithin(input.dashOffset ?? 0, LINE_ART_LIMITS.dashOffset, `${label}.dashOffset`);
  if (style === 'dotted') return { style, gapLength, dashOffset };
  const defaultDash = Math.max(LINE_ART_LIMITS.dashLength[0], width * 4);
  return {
    style,
    dashLength: numberWithin(input.dashLength ?? defaultDash, LINE_ART_LIMITS.dashLength, `${label}.dashLength`),
    gapLength,
    dashOffset,
  };
}

function polylineFrom(input, index, defaults) {
  const label = `lines.polylines[${index}]`;
  plainObject(input, label);
  onlyKeys(input, POLYLINE_FIELDS, label);
  const count = Array.isArray(input.points) ? input.points.length : 0;
  if (count < LINE_ART_LIMITS.minPolylinePoints || count > LINE_ART_LIMITS.maxPolylinePoints) {
    throw new RangeError(`${label}.points needs ${LINE_ART_LIMITS.minPolylinePoints} to ${LINE_ART_LIMITS.maxPolylinePoints} points.`);
  }
  const width = numberWithin(input.width ?? defaults.width, LINE_ART_LIMITS.width, `${label}.width`);
  const style = choiceValue(input.style ?? 'solid', POLYLINE_STYLES, `${label}.style`);
  return {
    points: input.points.map((point, pointIndex) => pointValue(point, `${label}.points[${pointIndex}]`)),
    color: colorValue(input.color ?? defaults.color, `${label}.color`),
    width,
    depthTest: booleanValue(input.depthTest ?? true, `${label}.depthTest`),
    closed: booleanValue(input.closed ?? false, `${label}.closed`),
    ...polylineStyleFields(input, style, width, label),
  };
}

function nodeLinesFrom(input, name, defaultColor) {
  const label = `lines.nodes["${name}"]`;
  plainObject(input, label);
  onlyKeys(input, NODE_LINE_FIELDS, label);
  const drawn = booleanValue(input.lines ?? true, `${label}.lines`);
  const silhouetteOnly = booleanValue(input.silhouetteOnly ?? false, `${label}.silhouetteOnly`);
  if (!drawn && (silhouetteOnly || input.color !== undefined)) {
    throw new RangeError(`${label} sets lines false together with ${silhouetteOnly ? 'silhouetteOnly' : 'color'}. Fix: drop lines:false, or drop the other field.`);
  }
  const color = colorValue(input.color ?? defaultColor, `${label}.color`);
  return drawn ? { lines: true, silhouetteOnly, color } : { lines: false, silhouetteOnly: false };
}

function nodesFrom(input, defaultColor) {
  plainObject(input, 'lines.nodes');
  const names = Object.keys(input);
  if (names.length > LINE_ART_LIMITS.maxNodes) {
    throw new RangeError(`lines.nodes names ${names.length} nodes; the limit is ${LINE_ART_LIMITS.maxNodes}. Fix: list only the nodes that differ from the rest.`);
  }
  const empty = names.find(name => name.length === 0 || name.length > LINE_ART_LIMITS.nodeNameLength);
  if (empty !== undefined) throw new RangeError(`lines.nodes keys are node IDs of 1 to ${LINE_ART_LIMITS.nodeNameLength} characters, such as "basket".`);
  return Object.fromEntries(names.map(name => [name, nodeLinesFrom(input[name], name, defaultColor)]));
}

function hatchFrom(input) {
  if (input === true) return { ...LINE_HATCH_DEFAULTS };
  if (input === false || input === null || input === undefined) return null;
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('lines.hatch must be true, false or an object such as { "density": 14, "angle": 45 }.');
  }
  onlyKeys(input, LINE_HATCH_FIELDS, 'lines.hatch');
  return {
    density: numberWithin(input.density ?? LINE_HATCH_DEFAULTS.density, LINE_HATCH_LIMITS.density, 'lines.hatch.density'),
    angle: numberWithin(input.angle ?? LINE_HATCH_DEFAULTS.angle, LINE_HATCH_LIMITS.angle, 'lines.hatch.angle'),
    width: numberWithin(input.width ?? LINE_HATCH_DEFAULTS.width, LINE_HATCH_LIMITS.width, 'lines.hatch.width'),
    cross: booleanValue(input.cross ?? LINE_HATCH_DEFAULTS.cross, 'lines.hatch.cross'),
    threshold: numberWithin(input.threshold ?? LINE_HATCH_DEFAULTS.threshold, LINE_HATCH_LIMITS.threshold, 'lines.hatch.threshold'),
  };
}

export function segmentCount(polyline) {
  return polyline.points.length - 1 + (polyline.closed ? 1 : 0);
}

/** Checks `environment.lines` and returns it with every default filled in. */
export function resolveLineArt(input = {}) {
  plainObject(input, 'lines');
  onlyKeys(input, LINE_ART_FIELDS, 'lines');
  const resolved = {
    width: numberWithin(input.width ?? LINE_ART_DEFAULTS.width, LINE_ART_LIMITS.width, 'lines.width'),
    color: colorValue(input.color ?? LINE_ART_DEFAULTS.color, 'lines.color'),
    boundaries: booleanValue(input.boundaries ?? LINE_ART_DEFAULTS.boundaries, 'lines.boundaries'),
    creaseAngle: numberWithin(input.creaseAngle ?? LINE_ART_DEFAULTS.creaseAngle, LINE_ART_LIMITS.creaseAngle, 'lines.creaseAngle'),
    depthJump: numberWithin(input.depthJump ?? LINE_ART_DEFAULTS.depthJump, LINE_ART_LIMITS.depthJump, 'lines.depthJump'),
    toon: numberWithin(input.toon ?? LINE_ART_DEFAULTS.toon, LINE_ART_LIMITS.toon, 'lines.toon'),
    colorMode: choiceValue(input.colorMode ?? LINE_ART_DEFAULTS.colorMode, LINE_COLOR_MODES, 'lines.colorMode'),
    darkenFactor: numberWithin(input.darkenFactor ?? LINE_ART_DEFAULTS.darkenFactor, LINE_ART_LIMITS.darkenFactor, 'lines.darkenFactor'),
    silhouetteSide: choiceValue(input.silhouetteSide ?? LINE_ART_DEFAULTS.silhouetteSide, LINE_SILHOUETTE_SIDES, 'lines.silhouetteSide'),
    convexHighlight: numberWithin(input.convexHighlight ?? LINE_ART_DEFAULTS.convexHighlight, LINE_ART_LIMITS.convexHighlight, 'lines.convexHighlight'),
  };
  if (input.polylines !== undefined) {
    if (!Array.isArray(input.polylines) || input.polylines.length > LINE_ART_LIMITS.maxPolylines) {
      throw new RangeError(`lines.polylines must be a list of at most ${LINE_ART_LIMITS.maxPolylines} polylines.`);
    }
    resolved.polylines = input.polylines.map((polyline, index) => polylineFrom(polyline, index, resolved));
    const segments = resolved.polylines.reduce((total, polyline) => total + segmentCount(polyline), 0);
    if (segments > LINE_ART_LIMITS.maxPolylineSegments) {
      throw new RangeError(`lines.polylines hold ${segments} segments; the limit is ${LINE_ART_LIMITS.maxPolylineSegments}.`);
    }
  }
  const hatch = hatchFrom(input.hatch);
  if (hatch) resolved.hatch = hatch;
  if (input.nodes !== undefined && input.nodes !== null) resolved.nodes = nodesFrom(input.nodes, resolved.color);
  return resolved;
}

/** Per-ID RGBA float table for per-node line settings. */
export function lineNodeTable(lines, groups) {
  if (!lines.nodes || Object.keys(lines.nodes).length === 0) return { count: 0, data: null, width: 0, height: 0 };
  const names = Object.keys(groups);
  let highestIdentifier = 0;
  for (const name of names) {
    for (const identifier of groups[name]) highestIdentifier = Math.max(highestIdentifier, identifier);
  }
  const count = highestIdentifier + 1;
  const height = Math.ceil(count / NODE_TABLE_WIDTH);
  const data = new Float32Array(NODE_TABLE_WIDTH * height * 4);
  names.forEach((name, nodeIndex) => {
    const setting = Object.hasOwn(lines.nodes, name) ? lines.nodes[name] : undefined;
    const mode = !setting ? NODE_MODE.normal : !setting.lines ? NODE_MODE.off : setting.silhouetteOnly ? NODE_MODE.silhouette : NODE_MODE.normal;
    const color = setting?.color ?? lines.color;
    for (const identifier of groups[name]) {
      data.set([...color, mode + 4 * (nodeIndex + 1)], identifier * 4);
    }
  });
  return { count, data, width: NODE_TABLE_WIDTH, height };
}

/** Names in `lines.nodes` that are not the ID of any node of the recipe. */
export function unknownLineNodeNames(lines, recipeNodes) {
  if (!lines?.nodes) return [];
  const known = new Set((recipeNodes ?? []).map(node => node.id));
  return Object.keys(lines.nodes).filter(name => !known.has(name));
}

export function drawsOutlines(lines) {
  return lines.boundaries || lines.creaseAngle > 0 || lines.depthJump > 0 || Boolean(lines.hatch);
}

export function needsNormalGuide(lines) {
  return lines.creaseAngle > 0 || (lines.silhouetteSide === 'front' && lines.boundaries);
}

function projectClipPoint(point, viewProjection) {
  const [pointX, pointY, pointZ] = point;
  return [
    viewProjection[0] * pointX + viewProjection[4] * pointY + viewProjection[8] * pointZ + viewProjection[12],
    viewProjection[1] * pointX + viewProjection[5] * pointY + viewProjection[9] * pointZ + viewProjection[13],
    viewProjection[2] * pointX + viewProjection[6] * pointY + viewProjection[10] * pointZ + viewProjection[14],
    viewProjection[3] * pointX + viewProjection[7] * pointY + viewProjection[11] * pointZ + viewProjection[15],
  ];
}

function segmentScreenPixels(startClip, endClip, viewportWidth, viewportHeight) {
  const nearW = 0.001;
  if (startClip[3] < nearW && endClip[3] < nearW) return 0;
  let clippedStart = startClip;
  let clippedEnd = endClip;
  if (startClip[3] < nearW) {
    const ratio = (nearW - startClip[3]) / (endClip[3] - startClip[3]);
    clippedStart = startClip.map((component, index) => component + (endClip[index] - component) * ratio);
  }
  if (endClip[3] < nearW) {
    const ratio = (nearW - endClip[3]) / (startClip[3] - endClip[3]);
    clippedEnd = endClip.map((component, index) => component + (startClip[index] - component) * ratio);
  }
  const halfWidth = viewportWidth * 0.5;
  const halfHeight = viewportHeight * 0.5;
  const deltaX = clippedEnd[0] / clippedEnd[3] * halfWidth - clippedStart[0] / clippedStart[3] * halfWidth;
  const deltaY = clippedEnd[1] / clippedEnd[3] * halfHeight - clippedStart[1] / clippedStart[3] * halfHeight;
  return Math.hypot(deltaX, deltaY);
}

/** Cumulative screen-pixel distance at the start of each polyline segment so dashes and dots flow around corners. */
export function polylineSegmentOffsets(polyline, viewProjection, viewportWidth, viewportHeight) {
  const count = segmentCount(polyline);
  const offsets = new Float32Array(count);
  const style = polyline.style ?? 'solid';
  if (style !== 'dashed' && style !== 'dotted') return offsets;
  const points = polyline.points;
  const projected = points.map(point => projectClipPoint(point, viewProjection));
  let cumulative = 0;
  for (let index = 0; index < count; index++) {
    offsets[index] = cumulative;
    cumulative += segmentScreenPixels(projected[index], projected[(index + 1) % points.length], viewportWidth, viewportHeight);
  }
  return offsets;
}

export function polylineSegments(polyline) {
  const points = polyline.points;
  const segments = new Float32Array(segmentCount(polyline) * 6);
  for (let index = 0; index < segmentCount(polyline); index++) {
    segments.set(points[index], index * 6);
    segments.set(points[(index + 1) % points.length], index * 6 + 3);
  }
  return segments;
}
