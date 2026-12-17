import { invalidField } from './field-error.js';
import { rasterizeUvTriangles } from './material-vertex-group-map.js';
import {
  blendOver, expandSymmetry, facingFactor, readBlendMode, readStrokeProjection, readSymmetryAxes,
} from './paint-stroke-modes.js';

// Strokes painted into UV space for the material graph `paint` node (#3727):
//
//   {"paint": {"strokes": [{"points": [[0, 1, 0], [1, 1, 0]], "radius": 0.2, "strength": 1, "hardness": 0.5, "color": "#ff3300"}],
//              "output": "mask", "space": "object"}}
//
// The strokes live in the node, so the mesh needs no attribute and a topology edit cannot break them. Every texel's 3D
// position is the barycentric blend of its triangle's corners; a texel is painted by a stroke when that position lies
// within `radius` of the stroke's polyline (a capsule around it). That is a distance in 3D, not along the surface, so a
// stroke also paints the far side of a thin part inside its radius. Inside the radius the coverage is `strength`
// up to `hardness` of the way out, then eases to 0 at the radius. Strokes combine as "over": the mask is the union
// coverage, the colour composites in stroke order (blended in sRGB, unpainted texels read black). A stroke may name
// `symmetry` axes and is then replayed with mirrored copies. A stroke with a `blend` other than normal, or a node with a
// `base` colour (a hex colour the strokes are laid over), is drawn with paint-stroke-modes.js's `blendOver`, so this node and
// `flattenPaintStrokes` give the same colour; strokes with neither draw "over" as they always did.

export const PAINT_LIMITS = Object.freeze({ maxStrokes: 64, maxPoints: 32, maxWork: 64 * 1024 * 1024, maxCoordinate: 1e6, maxRadius: 1e4 });
export const PAINT_OUTPUTS = Object.freeze(['mask', 'color']);
export const PAINT_SPACES = Object.freeze(['object', 'world']);
const PAINT_KEY_PREFIX = 'paint:';
const STROKE_FIELDS = ['points', 'radius', 'strength', 'hardness', 'color', 'blend', 'symmetry', 'projection', 'direction'];
const NODE_FIELDS = ['strokes', 'output', 'space', 'base'];
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const PAINT_EXAMPLE = '{"paint":{"strokes":[{"points":[[0,1,0]],"radius":0.3,"color":"#ff3300"}],"output":"mask"}}';

function paintError(message) {
  return new TypeError(`Material graph: ${message}`);
}

function numberIn(value, minimum, maximum, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw paintError(`paint ${label} must be a number from ${minimum} to ${maximum}, such as ${PAINT_EXAMPLE}.`);
  }
  return value;
}

function readPoints(points, label) {
  const valid = Array.isArray(points) && points.length >= 1 && points.length <= PAINT_LIMITS.maxPoints;
  if (!valid) throw paintError(`paint ${label} points must be a list of 1 to ${PAINT_LIMITS.maxPoints} [x, y, z] positions, such as ${PAINT_EXAMPLE}.`);
  return points.map((point, index) => {
    if (!Array.isArray(point) || point.length !== 3) throw paintError(`paint ${label} point ${index} must be [x, y, z].`);
    return point.map(coordinate => numberIn(coordinate, -PAINT_LIMITS.maxCoordinate, PAINT_LIMITS.maxCoordinate, `${label} point ${index} coordinate`));
  });
}

function readStroke(stroke, index) {
  const label = `stroke ${index}`;
  if (!stroke || typeof stroke !== 'object' || Array.isArray(stroke)) throw paintError(`paint ${label} must be an object with points and radius, such as ${PAINT_EXAMPLE}.`);
  for (const key of Object.keys(stroke)) {
    if (!STROKE_FIELDS.includes(key)) throw paintError(`paint ${label} does not take ${JSON.stringify(key)}; fields: ${STROKE_FIELDS.join(', ')}.`);
  }
  const color = stroke.color ?? '#ffffff';
  if (typeof color !== 'string' || !HEX_COLOR.test(color)) throw paintError(`paint ${label} color must be a hex colour such as "#ff3300".`);
  const read = {
    points: readPoints(stroke.points, label),
    radius: numberIn(stroke.radius, Number.MIN_VALUE, PAINT_LIMITS.maxRadius, `${label} radius`),
    strength: numberIn(stroke.strength ?? 1, 0, 1, `${label} strength`),
    hardness: numberIn(stroke.hardness ?? 0.5, 0, 1, `${label} hardness`),
    color: color.toLowerCase(),
  };
  if (stroke.blend !== undefined) read.blend = readBlendMode(stroke.blend, `paint ${label}`, paintError);
  if (stroke.symmetry !== undefined) read.symmetry = readSymmetryAxes(stroke.symmetry, `paint ${label}`, paintError);
  Object.assign(read, readStrokeProjection(stroke, `paint ${label}`, paintError));
  return read;
}

/** A stroke list checked and normalised as a `paint` node does, for callers that draw strokes without a node (0 to 64 strokes). */
export function readPaintStrokes(strokes) {
  if (!Array.isArray(strokes) || strokes.length > PAINT_LIMITS.maxStrokes) {
    throw paintError(`paint strokes must be a list of 0 to ${PAINT_LIMITS.maxStrokes} strokes, such as ${PAINT_EXAMPLE}.`);
  }
  return strokes.map(readStroke);
}

/** The settings of a `paint` node body `{ strokes, output, space }`, with defaults filled in, or a TypeError saying what to pass. */
export function readPaintSettings(settings) {
  for (const key of Object.keys(settings)) {
    if (!NODE_FIELDS.includes(key)) throw paintError(`paint does not take ${JSON.stringify(key)}; fields: ${NODE_FIELDS.join(', ')}.`);
  }
  const { strokes } = settings;
  if (!Array.isArray(strokes) || strokes.length < 1 || strokes.length > PAINT_LIMITS.maxStrokes) {
    throw paintError(`paint strokes must be a list of 1 to ${PAINT_LIMITS.maxStrokes} strokes, such as ${PAINT_EXAMPLE}.`);
  }
  const output = settings.output ?? 'mask';
  if (!PAINT_OUTPUTS.includes(output)) throw paintError(`paint output must be one of ${PAINT_OUTPUTS.join(', ')}, got ${JSON.stringify(String(output))}.`);
  const space = settings.space ?? 'object';
  if (!PAINT_SPACES.includes(space)) throw paintError(`paint space must be one of ${PAINT_SPACES.join(', ')}, got ${JSON.stringify(String(space))}.`);
  const read = { strokes: strokes.map(readStroke), output, space };
  if (settings.base !== undefined) {
    if (typeof settings.base !== 'string' || !HEX_COLOR.test(settings.base)) throw paintError(`paint base must be a hex colour such as "#808080", got ${JSON.stringify(settings.base)}.`);
    read.base = settings.base.toLowerCase();
  }
  return read;
}

/** The key a baked paint map is handed to the graph under: one per output, space and stroke list. */
export function paintMapKey({ strokes, output, space, base }) {
  return `${PAINT_KEY_PREFIX}${output}|${space}|${JSON.stringify(strokes)}${base ? `|${base}` : ''}`;
}

/** Texels times strokes over all distinct paint maps of a graph at `resolution` (a colour map is three passes). */
export function paintWork(allSettings, resolution) {
  return allSettings.reduce((total, settings) => total + resolution * resolution * settings.strokes.length * (settings.output === 'color' ? 3 : 1), 0);
}

export function checkPaintWork(allSettings, resolution) {
  const work = paintWork(allSettings, resolution);
  if (work > PAINT_LIMITS.maxWork) {
    throw paintError(`the paint nodes ask for ${work} texel-stroke steps at resolution ${resolution} (at most ${PAINT_LIMITS.maxWork}; colour output counts three). Use fewer strokes, a lower pattern resolution or the mask output.`);
  }
}

export function requirePaintUvs(geometry, nodeId) {
  if (!geometry.uvs) {
    throw invalidField('paint', 'strokes', `a mesh with UVs (node ${nodeId} has none); add UVs with a uv_project edit before painting`);
  }
}

// The mesh positions placed by a column-major 4 by 4 matrix.
function placedPositions(positions, matrix) {
  const placed = new Float32Array(positions.length);
  for (let offset = 0; offset < positions.length; offset += 3) {
    for (let axis = 0; axis < 3; axis++) {
      placed[offset + axis] = matrix[axis] * positions[offset] + matrix[4 + axis] * positions[offset + 1] + matrix[8 + axis] * positions[offset + 2] + matrix[12 + axis];
    }
  }
  return placed;
}

function strokeBounds(stroke) {
  // Camera projection reaches front-facing surfaces at any depth along its ray, so it skips the 3D AABB cull.
  if (stroke.projection === 'camera') {
    return { low: [-Infinity, -Infinity, -Infinity], high: [Infinity, Infinity, Infinity] };
  }
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (const point of stroke.points) {
    for (let axis = 0; axis < 3; axis++) {
      low[axis] = Math.min(low[axis], point[axis] - stroke.radius);
      high[axis] = Math.max(high[axis], point[axis] + stroke.radius);
    }
  }
  return { low, high };
}

function distanceToSegment(point, start, end) {
  const along = [end[0] - start[0], end[1] - start[1], end[2] - start[2]];
  const offset = [point[0] - start[0], point[1] - start[1], point[2] - start[2]];
  const lengthSquared = along[0] * along[0] + along[1] * along[1] + along[2] * along[2];
  const dot = offset[0] * along[0] + offset[1] * along[1] + offset[2] * along[2];
  const share = lengthSquared > 0 ? Math.min(1, Math.max(0, dot / lengthSquared)) : 0;
  return Math.hypot(offset[0] - share * along[0], offset[1] - share * along[1], offset[2] - share * along[2]);
}

// Distance in the plane orthogonal to `direction`, so a camera-projected stroke acts like a beam along the view axis.
function distanceToProjectedSegment(point, start, end, direction) {
  const alongX = end[0] - start[0];
  const alongY = end[1] - start[1];
  const alongZ = end[2] - start[2];
  const alongDepth = alongX * direction[0] + alongY * direction[1] + alongZ * direction[2];
  const perpAlongX = alongX - alongDepth * direction[0];
  const perpAlongY = alongY - alongDepth * direction[1];
  const perpAlongZ = alongZ - alongDepth * direction[2];
  const offsetX = point[0] - start[0];
  const offsetY = point[1] - start[1];
  const offsetZ = point[2] - start[2];
  const offsetDepth = offsetX * direction[0] + offsetY * direction[1] + offsetZ * direction[2];
  const perpOffsetX = offsetX - offsetDepth * direction[0];
  const perpOffsetY = offsetY - offsetDepth * direction[1];
  const perpOffsetZ = offsetZ - offsetDepth * direction[2];
  const lengthSquared = perpAlongX * perpAlongX + perpAlongY * perpAlongY + perpAlongZ * perpAlongZ;
  const dot = perpOffsetX * perpAlongX + perpOffsetY * perpAlongY + perpOffsetZ * perpAlongZ;
  const share = lengthSquared > 0 ? Math.min(1, Math.max(0, dot / lengthSquared)) : 0;
  return Math.hypot(perpOffsetX - share * perpAlongX, perpOffsetY - share * perpAlongY, perpOffsetZ - share * perpAlongZ);
}

/** Outward geometric normal of a triangle from its three corner positions, or null if degenerate. */
export function triangleNormalOf(positions, corners) {
  const ax = positions[corners[0] * 3];
  const ay = positions[corners[0] * 3 + 1];
  const az = positions[corners[0] * 3 + 2];
  const edgeBx = positions[corners[1] * 3] - ax;
  const edgeBy = positions[corners[1] * 3 + 1] - ay;
  const edgeBz = positions[corners[1] * 3 + 2] - az;
  const edgeCx = positions[corners[2] * 3] - ax;
  const edgeCy = positions[corners[2] * 3 + 1] - ay;
  const edgeCz = positions[corners[2] * 3 + 2] - az;
  const nx = edgeBy * edgeCz - edgeBz * edgeCy;
  const ny = edgeBz * edgeCx - edgeBx * edgeCz;
  const nz = edgeBx * edgeCy - edgeBy * edgeCx;
  const length = Math.hypot(nx, ny, nz);
  return length > 1e-12 ? [nx / length, ny / length, nz / length] : null;
}

export function strokeCoverage(stroke, point, normal = null) {
  const directional = stroke.projection === 'surface' || stroke.projection === 'camera';
  const facing = directional ? facingFactor(normal, stroke.direction) : 1;
  if (facing <= 0) return 0;
  const { points } = stroke;
  const measure = stroke.projection === 'camera'
    ? (start, end) => distanceToProjectedSegment(point, start, end, stroke.direction)
    : (start, end) => distanceToSegment(point, start, end);
  let distance = measure(points[0], points[0]);
  for (let index = 0; index + 1 < points.length; index++) {
    distance = Math.min(distance, measure(points[index], points[index + 1]));
  }
  if (distance > stroke.radius) return 0;
  const reach = distance / stroke.radius;
  if (reach <= stroke.hardness) return stroke.strength * facing;
  const fade = (reach - stroke.hardness) / (1 - stroke.hardness);
  return stroke.strength * facing * (1 - fade * fade * (3 - 2 * fade));
}

function colorChannels(hex) {
  return [1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16) / 255);
}

// Strokes over one another in order: the coverage is the union, the colour an un-premultiplied "over" blend.
function paintTexel(strokes, colors, candidates, point, normal) {
  let alpha = 0;
  const premultiplied = [0, 0, 0];
  for (const index of candidates) {
    const coverage = strokeCoverage(strokes[index], point, normal);
    if (coverage <= 0) continue;
    for (let channel = 0; channel < 3; channel++) premultiplied[channel] = colors[index][channel] * coverage + premultiplied[channel] * (1 - coverage);
    alpha = coverage + alpha * (1 - coverage);
  }
  return { alpha, color: alpha > 0 ? premultiplied.map(channel => channel / alpha) : premultiplied };
}

// The strokes whose reach overlaps the box of one triangle (and whose projection faces it), so a texel only tests relevant strokes.
function strokesNearTriangle(scene, positions, corners, normal) {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (const corner of corners) {
    for (let axis = 0; axis < 3; axis++) {
      low[axis] = Math.min(low[axis], positions[corner * 3 + axis]);
      high[axis] = Math.max(high[axis], positions[corner * 3 + axis]);
    }
  }
  const near = [];
  scene.bounds.forEach((reach, index) => {
    const stroke = scene.strokes[index];
    if ((stroke.projection === 'surface' || stroke.projection === 'camera') && facingFactor(normal, stroke.direction) <= 0) return;
    if ([0, 1, 2].every(axis => reach.low[axis] <= high[axis] && reach.high[axis] >= low[axis])) near.push(index);
  });
  return near;
}

function replayStrokes(scene, candidates, point, texel, normal) {
  for (const index of candidates) {
    const coverage = strokeCoverage(scene.strokes[index], point, normal);
    if (coverage > 0) blendOver(texel, scene.colors[index], coverage, scene.strokes[index].blend ?? 'normal');
  }
  return texel;
}

// The layer that reads this map mixes its base towards the colour by the coverage, so with a `base` the colour is the one
// that mix must reach: base + (result over base - base) / coverage. Without that the coverage would apply twice at a soft
// edge, and a first non-normal stroke would shrink the strokes before it.
function blendedTexel(scene, candidates, point, base, normal) {
  const covered = replayStrokes(scene, candidates, point, [0, 0, 0, 0], normal);
  if (!base) return covered;
  const baseColor = colorChannels(base);
  const alpha = covered[3];
  const overBase = replayStrokes(scene, candidates, point, [...baseColor, 1], normal);
  if (alpha >= 1) return overBase;
  const color = baseColor.map((channel, index) => (alpha <= 0 ? channel : Math.min(1, Math.max(0, channel + (overBase[index] - channel) / alpha))));
  return [...color, alpha];
}

// `channel` is -1 for the coverage, or 0, 1, 2 for a colour channel.
function bakeChannel(mesh, scene, positions, resolution, channel, base) {
  let cullCorners;
  let candidates = [];
  let normal = null;
  const point = [0, 0, 0];
  return rasterizeUvTriangles(mesh, resolution, positions.length / 3, (corners, weightA, weightB, weightC) => {
    if (corners !== cullCorners) {
      cullCorners = corners;
      normal = scene.projected ? triangleNormalOf(positions, corners) : null;
      candidates = strokesNearTriangle(scene, positions, corners, normal);
    }
    const blended = scene.blended;
    if (candidates.length === 0 && !(blended && base && channel >= 0)) return 0;
    for (let axis = 0; axis < 3; axis++) {
      point[axis] = weightA * positions[corners[0] * 3 + axis] + weightB * positions[corners[1] * 3 + axis] + weightC * positions[corners[2] * 3 + axis];
    }
    if (blended) {
      const texel = blendedTexel(scene, candidates, point, base, normal);
      return channel < 0 ? texel[3] : texel[channel];
    }
    const texel = paintTexel(scene.strokes, scene.colors, candidates, point, normal);
    return channel < 0 ? texel.alpha : texel.color[channel];
  });
}

/**
 * Bakes one paint output from plain data: `mesh` is `{ positions, indices, uvs }`, `settings` is the result of
 * `readPaintSettings` and `matrix` the 16 numbers that place the mesh in world space (used when `space` is "world").
 * Returns a frozen `{ width, height, data }` RGBA map: the mask in the red channel, or the colour in red, green and blue
 * (sRGB bytes). The same input gives the same bytes.
 */
export function bakePaintMap(mesh, settings, resolution, matrix) {
  const positions = settings.space === 'world' && matrix ? placedPositions(mesh.positions, matrix) : mesh.positions;
  const strokes = settings.strokes.flatMap(expandSymmetry);
  const blended = Boolean(settings.base) || strokes.some(stroke => stroke.blend && stroke.blend !== 'normal');
  const projected = strokes.some(stroke => stroke.projection === 'surface' || stroke.projection === 'camera');
  const scene = { strokes, blended, projected, bounds: strokes.map(strokeBounds), colors: strokes.map(stroke => colorChannels(stroke.color)) };
  if (settings.output === 'mask') return bakeChannel(mesh, scene, positions, resolution, -1);
  const channels = [0, 1, 2].map(channel => bakeChannel(mesh, scene, positions, resolution, channel, settings.base));
  const data = new Uint8ClampedArray(resolution * resolution * 4);
  for (let pixel = 0; pixel < resolution * resolution; pixel++) {
    for (let channel = 0; channel < 3; channel++) data[pixel * 4 + channel] = channels[channel].data[pixel * 4];
    data[pixel * 4 + 3] = 255;
  }
  return Object.freeze({ width: resolution, height: resolution, data });
}

const mapsByGeometry = new WeakMap();

/**
 * One paint output of a render geometry as `{ width, height, data }` RGBA bytes. Cached per geometry, settings and (for
 * world space) placement, so a part keeps the same map between rebuilds. Throws, with what to pass instead, when the mesh has no UVs.
 */
export function paintMap(geometry, settings, resolution, nodeId, worldMatrix) {
  requirePaintUvs(geometry, nodeId);
  const matrix = settings.space === 'world' ? worldMatrix : undefined;
  let maps = mapsByGeometry.get(geometry);
  if (!maps) {
    maps = new Map();
    mapsByGeometry.set(geometry, maps);
  }
  const key = `${paintMapKey(settings)}|${resolution}|${matrix ? Array.from(matrix).join(',') : ''}`;
  const remembered = maps.get(key);
  if (remembered) return remembered;
  const map = bakePaintMap({ positions: geometry.positions, indices: geometry.indices, uvs: geometry.uvs }, settings, resolution, matrix);
  maps.set(key, map);
  return map;
}
